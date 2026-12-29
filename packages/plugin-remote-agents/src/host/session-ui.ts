/**
 * Addressed owning-Host Forge/worktree status for bridged remote sessions.
 * The Host resolves its own DSH services and session resource; the Client
 * never sends a composite remote id to local Filesystem-backed services.
 */
export type RemoteSessionUiKind = 'forge' | 'worktree'

export interface RemoteSessionUiSnapshot {
  readonly available: boolean
  readonly state: unknown | null
  readonly error?: { readonly code: string; readonly message: string }
}

export interface SessionUiStreamService {
  follow?(session: unknown, signal: AbortSignal): AsyncIterable<unknown>
  revisit?(session: unknown, signal?: AbortSignal): Promise<unknown>
}

export interface SessionUiHostSurfaces {
  readonly sessions?: { get(sessionId: string): unknown }
  readonly agents?: { get(sessionId: string): { readonly session?: unknown } | undefined }
  readonly sessionController?: {
    resolveAgent?(sessionId: string): Promise<unknown>
  }
  readonly forgePanel?: SessionUiStreamService
  readonly worktreeUi?: SessionUiStreamService
}

interface Watch {
  readonly controller: AbortController
  readonly waiters: (() => void)[]
  state: unknown | null
  error?: { readonly code: string; readonly message: string }
  ready: boolean
  timer: ReturnType<typeof setTimeout> | undefined
}

function sessionOfResolved(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as Record<string, unknown>
  if ('error' in record) return undefined
  const agent = record.agent
  if (typeof agent === 'object' && agent !== null && 'session' in agent) {
    return (agent as { session?: unknown }).session
  }
  if ('session' in record) return record.session
  if ('snapshotEvents' in record) return value
  return undefined
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export class RemoteSessionUiReader {
  private readonly watches = new Map<string, Watch>()
  private disposed = false

  constructor(private readonly surfaces: SessionUiHostSurfaces) {}

  async read(kind: RemoteSessionUiKind, sessionId: string): Promise<RemoteSessionUiSnapshot> {
    if (this.disposed) return { available: false, state: null }
    const service = kind === 'forge' ? this.surfaces.forgePanel : this.surfaces.worktreeUi
    if (service?.follow === undefined) return { available: false, state: null }
    const key = `${kind}\u0000${sessionId}`
    let watch = this.watches.get(key)
    if (watch === undefined) {
      const session = await this.resolveSession(sessionId)
      if (session === undefined) {
        return {
          available: false,
          state: null,
          error: {
            code: 'session-unavailable',
            message: 'the session is not available on this PC',
          },
        }
      }
      if (this.disposed) return { available: false, state: null }
      watch = this.startWatch(key, service, session)
    }
    this.touch(key, watch)
    if (!watch.ready) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 3_000)
        watch?.waiters.push(() => {
          clearTimeout(timer)
          resolve()
        })
      })
    }
    const current = this.watches.get(key)
    if (current === undefined) return { available: false, state: null }
    return {
      available: true,
      state: current.state,
      ...(current.error === undefined ? {} : { error: current.error }),
    }
  }

  async revisit(kind: RemoteSessionUiKind, sessionId: string): Promise<RemoteSessionUiSnapshot> {
    if (this.disposed) return { available: false, state: null }
    const service = kind === 'forge' ? this.surfaces.forgePanel : this.surfaces.worktreeUi
    if (service?.revisit !== undefined) {
      const session = await this.resolveSession(sessionId)
      if (session !== undefined) {
        try {
          const state = await service.revisit(session, AbortSignal.timeout(8_000))
          const key = `${kind}\u0000${sessionId}`
          const watch = this.watches.get(key)
          if (state !== null && state !== undefined && watch !== undefined) watch.state = state
        } catch {
          // A failed revisit keeps the last known state; the next read reports availability.
        }
      }
    }
    return await this.read(kind, sessionId)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const watch of this.watches.values()) {
      if (watch.timer !== undefined) clearTimeout(watch.timer)
      watch.controller.abort()
    }
    this.watches.clear()
  }

  private async resolveSession(sessionId: string): Promise<unknown> {
    const live = this.surfaces.sessions?.get(sessionId)
    if (live !== undefined) return live
    const agent = this.surfaces.agents?.get(sessionId)
    if (agent?.session !== undefined) return agent.session
    const controller = this.surfaces.sessionController
    if (controller?.resolveAgent === undefined) return undefined
    try {
      return sessionOfResolved(await controller.resolveAgent(sessionId))
    } catch {
      return undefined
    }
  }

  private startWatch(key: string, service: SessionUiStreamService, session: unknown): Watch {
    const controller = new AbortController()
    const watch: Watch = { controller, waiters: [], state: null, ready: false, timer: undefined }
    this.watches.set(key, watch)
    const ready = (): void => {
      if (watch.ready) return
      watch.ready = true
      for (const waiter of watch.waiters.splice(0)) waiter()
    }
    void (async () => {
      try {
        const stream = service.follow?.(session, controller.signal)
        if (stream === undefined) return
        for await (const state of stream) {
          if (this.watches.get(key) !== watch) return
          watch.state = state
          ready()
        }
      } catch (error) {
        if (this.watches.get(key) === watch) {
          watch.error = { code: 'ui-status-unavailable', message: messageOf(error) }
        }
      } finally {
        ready()
      }
    })()
    return watch
  }

  private touch(key: string, watch: Watch): void {
    if (watch.timer !== undefined) clearTimeout(watch.timer)
    watch.timer = setTimeout(() => {
      if (this.watches.get(key) !== watch) return
      this.watches.delete(key)
      watch.controller.abort()
    }, 60_000)
    watch.timer.unref?.()
  }
}
