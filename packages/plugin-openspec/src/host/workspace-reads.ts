import type { WorkspaceChangeRow } from './change-list.js'

/**
 * Shared reads per canonical workspace.
 *
 * Two sessions that confirm the same workspace share one successful CLI read;
 * a read already in flight for the current data version is joined instead of
 * started again. Every successful value carries the version it describes, and a
 * write advances that version so an older completion can never populate the
 * store. Retention is bounded per workspace and across workspaces, because the
 * store lives for the Host process lifetime.
 */

/** The CLI-reported active and archived rows of one workspace. */
export interface WorkspaceChangeRows {
  readonly changes: readonly WorkspaceChangeRow[]
  readonly archived: readonly WorkspaceChangeRow[]
}

/** One successful read and the workspace version it describes. */
export interface VersionedRead<T> {
  readonly version: number
  readonly value: T
}

/**
 * Run a derived read at one stable workspace version. A version advance while
 * the read runs makes the value unpaintable, so rerun against the new version
 * instead of labelling stale data with a newer version.
 */
export async function readStable<T>(
  reads: WorkspaceReads,
  workspace: string,
  run: (fresh: boolean) => Promise<T>,
  fresh: boolean,
  maxAttempts = 5,
): Promise<VersionedRead<T>> {
  let useFresh = fresh
  for (let attempt = 0; ; attempt += 1) {
    const version = reads.versionOf(workspace)
    const value = await run(useFresh)
    if (reads.versionOf(workspace) === version) return { version, value }
    if (attempt >= maxAttempts - 1) {
      throw new Error('The workspace kept changing while the read was being refreshed.')
    }
    useFresh = false
  }
}

/** A stored value; only the current version is ever returned. */
interface RetainedValue {
  readonly version: number
  readonly value: unknown
}

/** A read in flight; `token` identifies the run that owns publication. */
interface RunningRead {
  readonly version: number
  readonly token: object
  readonly promise: Promise<unknown>
}

/** One workspace's version, retained values, and reads in flight. */
interface WorkspaceState {
  version: number
  readonly retained: Map<string, RetainedValue>
  readonly running: Map<string, RunningRead>
  readonly previewRunning: Map<string, RunningRead>
  readonly lastSuccess: Map<string, unknown>
  readonly kept: Set<string>
  readonly recentTokens: string[]
  readonly appliedParts: Map<string, true>
  lastObservation?: string
}

/** Most workspaces whose reads stay retained; the least recently used is dropped. */
export const WORKSPACE_READ_MAX = 32

/** Most named reads retained per workspace; every name keeps one current value. */
export const WORKSPACE_READ_ENTRIES_MAX = 16

/** Most observation tokens remembered for duplicate/reordered notifications. */
const RECENT_OBSERVATION_TOKENS_MAX = 64

/** Most individual `path@version` observation parts retained per workspace. */
const APPLIED_OBSERVATION_PARTS_MAX = 256

/** Only membership reads may retain a last-confirmed value for known-file saves. */
const LAST_CONFIRMED_READS = new Set(['rows', 'activeRows'])

/** Shares named workspace reads by canonical workspace and data version. */
export class WorkspaceReads {
  private readonly states = new Map<string, WorkspaceState>()

  /** The current version of one workspace; zero until the first write. */
  versionOf(workspace: string): number {
    return this.state(workspace).version
  }

  /** The retained version of one named read; absent when nothing is retained. */
  retainedVersion(workspace: string, name: string): number | undefined {
    return this.state(workspace).retained.get(name)?.version
  }

  /** Whether a retained read was carried across an invalidation instead of re-read. */
  isKept(workspace: string, name: string): boolean {
    const state = this.state(workspace)
    return state.kept.has(name) && state.retained.get(name)?.version === state.version
  }

  /** One retained current value, for a route that only needs a known total. */
  retained<T>(workspace: string, name: string): VersionedRead<T> | undefined {
    const state = this.state(workspace)
    const retained = state.retained.get(name)
    if (retained === undefined || retained.version !== state.version) return undefined
    return { version: retained.version, value: retained.value as T }
  }

  /**
   * The last successful value of one named read, even after a version advance.
   * Used only to authorize an already-confirmed item's known files; it is never
   * served as current data.
   */
  lastConfirmed<T>(workspace: string, name: string): T | undefined {
    return this.state(workspace).lastSuccess.get(name) as T | undefined
  }

  /** How many workspace states stay retained; diagnostics and tests only. */
  get size(): number {
    return this.states.size
  }

  /**
   * Read one named value for the workspace's current version.
   *
   * A retained current value answers immediately; a read already in flight for
   * that version is joined. Only a success publishes, and only while it still
   * describes the current version. A forced read skips the retained value but
   * still joins work already running for this version.
   */
  read<T>(
    workspace: string,
    name: string,
    run: () => Promise<T>,
    options: { readonly fresh?: boolean; readonly retry?: () => Promise<T> } = {},
  ): Promise<VersionedRead<T>> {
    const state = this.state(workspace)
    const version = state.version
    const retained = state.retained.get(name)
    if (options.fresh !== true && retained !== undefined && retained.version === version) {
      return Promise.resolve({ version, value: retained.value as T })
    }
    const running = state.running.get(name)
    if (running !== undefined && running.version === version) {
      return running.promise as Promise<VersionedRead<T>>
    }
    const token = {}
    const promise: Promise<VersionedRead<T>> = run().then(
      (value) => {
        if (
          this.states.get(workspace) === state &&
          state.version === version &&
          state.running.get(name)?.token === token
        ) {
          state.running.delete(name)
          state.retained.set(name, { version, value })
          state.kept.delete(name)
          if (LAST_CONFIRMED_READS.has(name)) {
            state.lastSuccess.set(name, value)
            if (name === 'rows') {
              // One confirmed all-changes list is also the newest confirmed active
              // selection; an older active-only confirmation must not outrank it.
              const active = (value as { readonly changes?: unknown } | null)?.changes
              if (Array.isArray(active)) {
                state.lastSuccess.set('activeRows', [...active])
                const retained = state.retained.get('activeRows')
                if (retained !== undefined && retained.version === version) {
                  state.retained.set('activeRows', { version, value: [...active] })
                }
              }
            }
          }
          trimRetained(state)
        }
        // A write advanced the version while this read ran, so the value
        // describes a state no caller may paint any more. Re-read what is
        // current (joining its read or retained value) instead of handing an
        // obsolete value back to a caller.
        if (this.states.get(workspace) !== state || state.version !== version) {
          return options.retry === undefined
            ? this.read<T>(workspace, name, run)
            : this.read<T>(workspace, name, options.retry, {
                fresh: false,
                retry: options.retry,
              })
        }
        return { version, value }
      },
      (error: unknown) => {
        if (state.running.get(name)?.token === token) state.running.delete(name)
        if (this.states.get(workspace) !== state || state.version !== version) {
          return options.retry === undefined
            ? this.read<T>(workspace, name, run)
            : this.read<T>(workspace, name, options.retry, {
                fresh: false,
                retry: options.retry,
              })
        }
        throw error
      },
    )
    state.running.set(name, { version, token, promise })
    return promise
  }

  /**
   * Join or start a provisional read without retaining its value. Two sessions
   * reporting the same save share the running read by name and version; its
   * result is never published into the confirmed cache, and a state or version
   * change re-runs it against the current state.
   */
  preview<T>(
    workspace: string,
    name: string,
    run: () => Promise<T>,
    retry: () => Promise<T> = run,
  ): Promise<VersionedRead<T>> {
    const state = this.state(workspace)
    const version = state.version
    const retained = state.retained.get(name)
    if (retained !== undefined && retained.version === version) {
      return Promise.resolve({ version, value: retained.value as T })
    }
    const running = state.previewRunning.get(name) ?? state.running.get(name)
    if (running !== undefined && running.version === version) {
      return running.promise as Promise<VersionedRead<T>>
    }
    const token = {}
    const promise: Promise<VersionedRead<T>> = run().then(
      (value) => {
        if (state.previewRunning.get(name)?.token === token) state.previewRunning.delete(name)
        if (this.states.get(workspace) !== state || state.version !== version) {
          return this.preview(workspace, name, retry, retry)
        }
        return { version, value }
      },
      (error: unknown) => {
        if (state.previewRunning.get(name)?.token === token) state.previewRunning.delete(name)
        if (this.states.get(workspace) !== state || state.version !== version) {
          return this.preview(workspace, name, retry, retry)
        }
        throw error
      },
    )
    state.previewRunning.set(name, { version, token, promise })
    return promise
  }

  /**
   * A write: advance the workspace version so retained and in-flight values
   * stop being current. A named value the write cannot have changed is carried
   * into the new version, so an unrelated save never repeats its read.
   */
  invalidate(workspace: string, keep: readonly string[] = []): number {
    const state = this.state(workspace)
    const kept = keep.flatMap((name) => {
      const retained = state.retained.get(name)
      return retained === undefined ? [] : [{ name, value: retained.value }]
    })
    state.version += 1
    state.retained.clear()
    state.kept.clear()
    for (const entry of kept) {
      state.retained.set(entry.name, { version: state.version, value: entry.value })
      state.kept.add(entry.name)
    }
    return state.version
  }

  /** A runtime selection change: invalidate every workspace's retained and in-flight reads. */
  invalidateAll(): void {
    for (const workspace of [...this.states.keys()]) this.invalidate(workspace)
  }

  /** Touch one workspace state, creating it and evicting the least recently used. */
  /**
   * Record one observation token. Returns true for a token not applied before,
   * so a new save advances the version once while a duplicate notification of
   * the same save from another session can join the current post-write read.
   */
  applyObservation(workspace: string, token: string): boolean {
    const state = this.state(workspace)
    if (state.recentTokens.includes(token)) return false
    const parts = token.split('\n').filter((part) => part.length > 0)
    if (parts.length > 0 && parts.every((part) => state.appliedParts.has(part))) {
      rememberObservation(state, token, parts)
      return false
    }
    rememberObservation(state, token, parts)
    return true
  }

  /** Touch one workspace state, creating it and evicting the least recently used. */
  private state(workspace: string): WorkspaceState {
    const existing = this.states.get(workspace)
    if (existing !== undefined) {
      this.states.delete(workspace)
      this.states.set(workspace, existing)
      return existing
    }
    const created: WorkspaceState = {
      version: 0,
      retained: new Map(),
      running: new Map(),
      previewRunning: new Map(),
      lastSuccess: new Map(),
      kept: new Set(),
      recentTokens: [],
      appliedParts: new Map(),
    }
    this.states.set(workspace, created)
    while (this.states.size > WORKSPACE_READ_MAX) {
      const oldest = this.states.keys().next().value
      if (oldest === undefined) break
      this.states.delete(oldest)
    }
    return created
  }
}

/** Keep each workspace's retained names within the fixed bound. */
function trimRetained(state: WorkspaceState): void {
  while (state.retained.size > WORKSPACE_READ_ENTRIES_MAX) {
    const oldest = state.retained.keys().next().value
    if (oldest === undefined) break
    state.retained.delete(oldest)
  }
}

function rememberObservation(state: WorkspaceState, token: string, parts: readonly string[]): void {
  if (!state.recentTokens.includes(token)) state.recentTokens.push(token)
  while (state.recentTokens.length > RECENT_OBSERVATION_TOKENS_MAX) state.recentTokens.shift()
  state.lastObservation = token
  for (const part of parts) {
    state.appliedParts.delete(part)
    state.appliedParts.set(part, true)
  }
  while (state.appliedParts.size > APPLIED_OBSERVATION_PARTS_MAX) {
    const oldest = state.appliedParts.keys().next().value
    if (oldest === undefined) break
    state.appliedParts.delete(oldest)
  }
}
