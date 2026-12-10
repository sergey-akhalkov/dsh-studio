import { lstat } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { resolveConfig, type WorktreesConfig } from './config.js'
import {
  type CheckoutEntry,
  type GitRunner,
  isInside,
  listCheckouts,
  type RepositoryFacts,
  type RepositoryIdentity,
  readCandidateWorktree,
  readRepository,
  readStatusSnapshot,
  removeCheckout,
  resolveRepositoryIdentity,
  samePath,
  WalkStaleError,
  type WorktreeFacts,
} from './git.js'
import { overviewPayload, workspaceId } from './overview.js'
import { planRepository } from './policy.js'
import { ReportStore, reportStoreId } from './report.js'
import {
  createWorktreeRoutes,
  type FetchRoute,
  type InventoryAnswer,
  type InventoryCacheState,
  type InventoryTarget,
  type ReportsPayload,
  rowConfirmable,
  type WireSize,
  type WorktreeRoutesHost,
  type WorktreeViews,
} from './routes.js'
import { type ScheduleClock, SweepSchedule } from './schedule.js'
import { measureWorkspace, SizeCache, type SizeMeasurement } from './sizes.js'
import { type SweepOutcome, type SweepTrigger, WorkspaceSweeper } from './sweep.js'

/**
 * Worktrees: a safe scheduled sweep over the workspace's linked Git worktrees
 * and the right-sidebar panel routes.
 *
 * A workspace becomes a sweep target when a live agent identifies it and stays
 * one for the Host lifetime. Targets are deduplicated by Git common directory,
 * so two session directories of one repository share one sweep, one schedule,
 * and one durable report root under the primary checkout.
 */

/** Cordis plugin name, equal to the package name. */
export const name = '@dsh-studio/plugin-worktrees'

/** The Host services the routes and the schedule need. */
const SERVICE_NAMES = ['connection', 'agents', 'workingDirectory'] as const

interface AgentLike {
  readonly status?: unknown
  readonly session: unknown
}

interface AgentsService {
  list(): readonly AgentLike[]
  get(id: string): AgentLike | undefined
}

interface WorkingDirectoryService {
  get(session: unknown): string
}

interface ConnectionService {
  readonly fetch: { register(route: FetchRoute): () => void }
}

interface HostServices {
  readonly agents: AgentsService
  readonly workingDirectory: WorkingDirectoryService
  readonly connection: ConnectionService
}

/** Probe every required service; `undefined` means this host registers nothing. */
function hostServices(ctx: Context): HostServices | undefined {
  const agents = ctx.get('agents') as AgentsService | undefined
  const workingDirectory = ctx.get('workingDirectory') as WorkingDirectoryService | undefined
  const connection = ctx.get('connection') as ConnectionService | undefined
  if (
    agents === undefined ||
    typeof agents.list !== 'function' ||
    typeof agents.get !== 'function' ||
    workingDirectory === undefined ||
    typeof workingDirectory.get !== 'function' ||
    connection === undefined ||
    typeof connection.fetch?.register !== 'function'
  ) {
    return undefined
  }
  return { agents, workingDirectory, connection }
}

const realClock: ScheduleClock = {
  now: () => Date.now(),
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: (handle) => {
    clearTimeout(handle as ReturnType<typeof setTimeout>)
  },
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Whether two path lists name the same set of paths; Windows folds case. */
function samePaths(left: readonly string[], right: readonly string[]): boolean {
  return (
    left.length === right.length &&
    left.every((path) => right.some((other) => samePath(other, path)))
  )
}

/** The path form a bounds key compares: platform-resolved, case-folded on Windows. */
function boundsPath(path: string): string {
  const absolute = resolve(path)
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute
}

/** One root's walk bounds and the registration version they were taken under. */
interface SizeBounds {
  readonly bounds: string
  readonly version: number
}

/** A display snapshot answers the list for this long before one background refresh. */
const DISPLAY_INVENTORY_MS = 30_000

/** Deep facts are re-read in the background this often. */
const DEEP_INVENTORY_MS = 300_000

/** One inventory read kept with the instant it finished. */
interface InventorySnapshot {
  readonly facts: RepositoryFacts
  readonly at: number
}

/** One workspace's two snapshots and at most one in-flight refresh per kind. */
interface InventoryEntry {
  readonly commonDir: string
  readonly commonId?: string
  display?: InventorySnapshot
  deep?: InventorySnapshot
  /**
   * List-snapshot paths a replacement dropped. Their old directories may still
   * hold unrelated content, so both walks exclude them until a registration
   * lists the path again or the repository cache retires.
   */
  readonly vanished: Set<string>
  /** Paths of the last registration list a walk verified, prunable included. */
  verified: Set<string>
  /** Paths prunable in the newest registration version; never a working tree. */
  prunable: Set<string>
  /**
   * Paths the last cleared display snapshot named. They reconfirm or vanish
   * against the next registration instead of retiring a root's measurement on
   * the reset itself.
   */
  cleared: Set<string>
  /** Bumped whenever a walk bound moves; an older walk discards its result. */
  walkEpoch: number
  /** A deep refresh whose walk used older bounds repeats after it settles. */
  repeatDeep?: boolean
  displayRefresh?: Promise<void>
  deepRefresh?: Promise<void>
}

/** One fresh registration entry; a `prunable` checkout is not registered. */
interface RegistrationEntry {
  readonly path: string
  readonly prunable?: string
}

/** A prunable registration owns no working tree, so its facts are never published. */
function withoutPrunable(facts: RepositoryFacts): RepositoryFacts {
  const worktrees = facts.worktrees.filter((entry) => entry.checkout.prunable === undefined)
  return worktrees.length === facts.worktrees.length ? facts : { ...facts, worktrees }
}

/** Everything one Host wiring needs; tests inject fakes. */
export interface WorktreeHostOptions {
  readonly config: WorktreesConfig
  readonly now?: () => number
  /** The workspace of a live session, or undefined when the session is not live. */
  readonly workspaceOf: (sessionId: string) => string | undefined
  /**
   * Re-prove the repository identity. The optional callback receives the one Git
   * listing the proof read, so a size walk can use that same registration for its
   * roots instead of letting a later listing disagree with the identity check.
   */
  readonly readIdentity: (
    workspace: string,
    onCheckouts?: (checkouts: readonly CheckoutEntry[]) => void,
  ) => Promise<RepositoryIdentity>
  /** One inventory read; `display` skips every deep safety read. */
  readonly readRepository: (
    workspace: string,
    depth: 'display' | 'full',
    expected?: { readonly commonDir: string; readonly commonId?: string },
    /** Paths an older snapshot knew; the fresh registration decides which vanished. */
    previousPaths?: readonly string[],
    /**
     * False aborts a deep walk whose registration bounds moved after its final
     * listing; the Host repeats it with the newer exclusions.
     */
    walkCurrent?: () => boolean,
  ) => Promise<RepositoryFacts>
  /** The repository's checkout paths; tests inject the fake repository's list. */
  readonly readCheckouts?: (primary: string) => Promise<readonly string[]>
  /** Agents executing a turn in the workspace right now. */
  readonly liveAgentCount: (workspace: string) => Promise<number>
  /**
   * The synchronous follow-up to {@link liveAgentCount}: unknown sessions count
   * as present, so it can run immediately before a removal without awaiting.
   */
  readonly liveAgentCountNow?: (workspace: string) => number
  readonly remove: (
    primary: string,
    path: string,
    force: boolean,
    signal?: AbortSignal,
  ) => Promise<void>
  /** Git seam for removals, so a test can record the exact arguments. */
  readonly runGit?: GitRunner
  /** Per-candidate deadline covering revalidation and removal. */
  readonly candidateTimeoutMs?: number
  /** Start one schedule per repository; tests turn this off. */
  /** Override the machine-local report root; tests use a throwaway directory. */
  readonly reportRoot?: string
  readonly startSchedules?: boolean
  readonly catchUpDelayMs?: number
  /** Retry a retained schedule whose identity re-read failed, for the Host lifetime. */
  readonly resumeRetryMs?: number
  /** Timer seam for the schedules; tests inject a fake clock. */
  readonly clock?: ScheduleClock
  /** Filesystem-identity seam; a test can force an unprovable repository identity. */
  readonly filesystemId?: (path: string) => Promise<string | undefined>
  readonly onError?: (error: unknown) => void
}

interface Target {
  /** The Host-issued opaque identifier derived from the Git common directory. */
  readonly id: string
  readonly identity: RepositoryIdentity
  /** The enrolled Git common directory's filesystem identity, when available. */
  readonly commonId?: string
  readonly workspace: string
  /** The checkout paths of the last successful inventory; size exclusions. */
  checkouts: readonly string[]
  /** Paths the last identity check's listing named, kept for the next walk. */
  knownPaths?: readonly string[]
  /**
   * Paths request identity checks listed, kept until a fresh registration
   * reconciles them. A later enrollment replaces {@link knownPaths}, so the
   * check's own registration version needs a record of its own.
   */
  checked: Set<string>
  readonly reports: ReportStore
  readonly sweeper: WorkspaceSweeper
  /** A live agent identified this repository, so it owns a schedule once possible. */
  discovered: boolean
  schedule?: SweepSchedule
}

/** The concrete Host wiring: routes, targets, schedules, and their disposal. */
export interface WorktreeHost {
  readonly routes: WorktreeRoutesHost & { readonly views: WorktreeViews }
  /** Make one workspace a sweep target and arm its schedule (idempotent per Git common directory). */
  identify(workspace: string): Promise<void>
  /** Register a known workspace for the overview without arming its sweep schedule. */
  enroll(workspace: string): Promise<void>
  /** Stop every timer for a lost provider; targets and catch-up progress stay. */
  pause(): void
  /** Verify each retained repository identity, then resume its schedule. */
  resume(): Promise<void>
  dispose(): void
  targetCount(): number
  scheduleCount(): number
}

/** Build the routes and the per-repository targets over injected Host seams. */
export function createWorktreeHost(options: WorktreeHostOptions): WorktreeHost {
  const now = options.now ?? Date.now
  // The full facts read walks every checkout (the nested-checkout scans dominate
  // a tool admission). The read-only guard and views reuse one read briefly;
  // every destructive path reads fresh on its own.
  const repositoryFactsTtlMs = 30_000
  const repositoryFactsCache = new Map<string, { facts: RepositoryFacts; at: number }>()
  const invalidateRepositoryFacts = (): void => {
    repositoryFactsCache.clear()
  }
  /** Remove one checkout; a checkout this plugin removed is never served cached. */
  const removeTrackedCheckout = async (
    primary: string,
    path: string,
    force: boolean,
    signal?: AbortSignal,
  ): Promise<void> => {
    await options.remove(primary, path, force, signal)
    invalidateRepositoryFacts()
  }
  const targets = new Map<string, Target>()
  const identities = new Map<string, Promise<RepositoryIdentity>>()
  const sizes = new SizeCache(now)
  /** The walk bounds each cached measurement was produced under, per repository. */
  const sizeBounds = new Map<string, SizeBounds>()
  let sizeVersion = 0
  /** One normalized key for creation, check, and deletion of a root's bounds. */
  const sizeKey = (scope: string, path: string): string =>
    `${boundsPath(scope)}\u0000${boundsPath(path)}`
  /** Retire one root's measurement and walk bounds: a queued walk skips it. */
  const retireSizeRoot = (scope: string, path: string): void => {
    sizes.delete(path, scope)
    sizeBounds.delete(sizeKey(scope, path))
  }
  /** Whether the root's current bounds already exclude the path, so they did not move. */
  const boundsHold = (key: string, path: string): boolean =>
    sizeBounds.get(key)?.bounds.split('\u0000').includes(boundsPath(path)) === true
  /**
   * A vanished path nested inside a retained root moves that root's walk bounds,
   * wherever the root is enrolled. A root that already excluded the path keeps
   * its measurement.
   */
  const retireContainingBounds = (path: string): void => {
    for (const key of [...sizeBounds.keys()]) {
      const separator = key.indexOf('\u0000')
      const scope = key.slice(0, separator)
      const root = key.slice(separator + 1)
      if (!isInside(root, path) || boundsHold(key, path)) continue
      sizeBounds.delete(key)
      sizes.delete(root, scope)
    }
  }
  /**
   * A newly registered path nested inside a retained root moves that root's
   * walk bounds: only such roots retire, so a neighboring registration keeps
   * both of its measurements.
   */
  const retireBoundsContaining = (paths: readonly string[]): void => {
    if (paths.length === 0) return
    for (const key of [...sizeBounds.keys()]) {
      const separator = key.indexOf('\u0000')
      const scope = key.slice(0, separator)
      const root = key.slice(separator + 1)
      if (!paths.some((path) => isInside(root, path) && !boundsHold(key, path))) continue
      sizeBounds.delete(key)
      sizes.delete(root, scope)
    }
  }
  /** Retire one repository's measurements; another repository at a shared path keeps its own. */
  const forgetRepositorySizes = (commonDir: string): void => {
    sizes.clearScope(commonDir)
    const prefix = `${boundsPath(commonDir)}\u0000`
    for (const key of [...sizeBounds.keys()]) {
      if (key.startsWith(prefix)) sizeBounds.delete(key)
    }
  }
  const inventories = new Map<string, InventoryEntry>()
  /** Keep one path out of every later walk: any queued walk of it is retired. */
  const rememberVanished = (entry: InventoryEntry, path: string): void => {
    if ([...entry.vanished].some((known) => samePath(known, path))) return
    entry.vanished.add(path)
    entry.walkEpoch += 1
    retireSizeRoot(entry.commonDir, path)
    // Another repository can hold a containing root that this tombstone moves.
    retireContainingBounds(path)
  }
  const gitOptions = options.runGit === undefined ? {} : { run: options.runGit }
  const readCheckouts =
    options.readCheckouts ??
    (async (primary: string): Promise<readonly string[]> =>
      (await listCheckouts(primary)).map((checkout) => checkout.path))
  /**
   * A fresh registration read: the paths Git still registers for the
   * repository, with a `prunable` entry never counted as registered.
   */
  const readRegistration = async (primary: string): Promise<readonly RegistrationEntry[]> => {
    if (options.readCheckouts !== undefined) {
      return (await options.readCheckouts(primary)).map((path) => ({ path }))
    }
    return (await listCheckouts(primary, gitOptions)).map((checkout) => ({
      path: checkout.path,
      ...(checkout.prunable === undefined ? {} : { prunable: checkout.prunable }),
    }))
  }
  const wireSize = (measurement: SizeMeasurement): WireSize => ({
    bytes: measurement.bytes,
    measuredAt: new Date(measurement.measuredAt).toISOString(),
    partial: measurement.partial,
    ...(measurement.reason === undefined ? {} : { reason: measurement.reason }),
  })
  const filesystemId =
    options.filesystemId ??
    (async (path: string): Promise<string | undefined> => {
      try {
        const stats = await lstat(path, { bigint: true })
        return stats.ino === 0n ? undefined : `${String(stats.dev)}:${String(stats.ino)}`
      } catch {
        return undefined
      }
    })
  const targetById = (id: string): Target | undefined => {
    for (const target of targets.values()) if (target.id === id) return target
    return undefined
  }
  // Every checkout path the Host has read, across known repositories. A size
  // scan of one workspace excludes all of them, so a nested linked checkout of
  // another known repository is counted once by the workspace that owns it.
  const knownCheckouts = new Set<string>()
  const trackedRepository = async (workspace: string): Promise<RepositoryFacts> => {
    const at = now()
    const cached = repositoryFactsCache.get(workspace)
    if (cached !== undefined && at - cached.at < repositoryFactsTtlMs) return cached.facts
    const facts = await options.readRepository(workspace, 'full')
    for (const worktree of facts.worktrees) knownCheckouts.add(worktree.checkout.path)
    repositoryFactsCache.set(workspace, { facts, at: now() })
    return facts
  }
  /**
   * Every path any saved record still associates with one repository: the
   * target's last read, its display and deep snapshots, and the last list a size
   * walk verified. A path in only one of them can still be on disk.
   */
  const lastKnownPaths = (target: Target, entry: InventoryEntry): readonly string[] => [
    ...target.checkouts,
    ...(target.knownPaths ?? []),
    ...target.checked,
    ...(entry.display?.facts.worktrees.map((facts) => facts.checkout.path) ?? []),
    ...entry.verified,
    ...entry.prunable,
    ...entry.cleared,
    ...(entry.deep?.facts.worktrees.map((facts) => facts.checkout.path) ?? []),
  ]

  /**
   * Persist the paths one identity check listed: its listing is a registration
   * version, so a path no saved record knew must stay out of every later walk
   * even when the check's own final read drops it. A deep snapshot read before
   * the check cannot claim facts under the newer bounds.
   */
  const recordCheckedPaths = (
    target: Target,
    entry: InventoryEntry,
    paths: readonly string[],
  ): void => {
    const known = lastKnownPaths(target, entry)
    let recorded = false
    for (const path of paths) {
      if (known.some((other) => samePath(other, path))) continue
      rememberVanished(entry, path)
      recorded = true
    }
    // The check's listing is kept as its own registration version until a fresh
    // registration reconciles it: a later enrollment may replace knownPaths
    // before this list reaches a walk.
    for (const path of paths) {
      if ([...target.checked].some((other) => samePath(other, path))) continue
      target.checked.add(path)
    }
    if (recorded) entry.deep = undefined
  }

  /**
   * Keep one identity check's listing as a walk-verified registration version:
   * the next walk's reconciliation decides which of its paths vanished and
   * keeps them excluded from both the deep and the size walk.
   */
  const rememberVerifiedListing = (entry: InventoryEntry, paths: readonly string[]): void => {
    for (const path of paths) {
      if ([...entry.verified].some((known) => samePath(known, path))) continue
      entry.verified.add(path)
    }
  }

  /**
   * Rebuild the size-exclusion set from every retained target's current
   * inventory. A failed read keeps that repository's last known paths; the
   * caller evicts only the measurements whose registration actually moved.
   */
  const refreshKnownCheckouts = async (): Promise<boolean> => {
    const previous = [...knownCheckouts]
    const next = new Set<string>()
    const appeared: string[] = []
    let changed = false
    for (const target of targets.values()) {
      try {
        // The registration keeps its prunable flag: a prunable path owns no
        // working tree, and its old directory must never be walked either.
        const entries = await readRegistration(target.identity.primary)
        const paths = entries.map((checkout) => checkout.path)
        // A path any saved record knew may still exist on disk: save it so the
        // parent walks of every repository it was nested in keep excluding its
        // old directory. The record is created here so an enrolled repository
        // without a list read still keeps its vanished paths.
        const entry =
          inventories.get(target.identity.commonDir) ??
          inventoryEntryFor(target.identity.commonDir, target.commonId)
        for (const path of lastKnownPaths(target, entry)) {
          if (!paths.some((other) => samePath(other, path))) rememberVanished(entry, path)
        }
        // The request-check listings are reconciled against this registration:
        // a path they named and this one dropped is already a tombstone, and the
        // rest are current registration roots.
        target.checked.clear()
        // Only a newer registration that lists a path as a working tree
        // re-confirms it; a path that merely disappeared stays hidden.
        for (const checkout of entries) {
          if (checkout.prunable !== undefined) continue
          for (const path of entry.prunable) {
            if (samePath(path, checkout.path)) entry.prunable.delete(path)
          }
        }
        for (const checkout of entries) {
          if (checkout.prunable === undefined) continue
          // A prunable path is never a working tree: keep it in the registration
          // version for both walks and for hiding its row, even though the deep
          // snapshot drops it.
          if (![...entry.prunable].some((path) => samePath(path, checkout.path))) {
            entry.prunable.add(checkout.path)
          }
          rememberVanished(entry, checkout.path)
        }
        // A successful reconciliation clears the temporary tombstone of every
        // path it re-confirms as a working tree; the current registration is a
        // walk root anyway.
        for (const path of [...entry.vanished]) {
          const confirmed = entries.some(
            (checkout) => checkout.prunable === undefined && samePath(checkout.path, path),
          )
          if (confirmed) entry.vanished.delete(path)
        }
        // The reset snapshot's paths are now reconciled against this registration.
        entry.cleared.clear()
        if (!samePaths(target.checkouts, paths)) {
          target.checkouts = paths
          changed = true
        }
        for (const path of paths) next.add(path)
      } catch {
        // A failed read cannot confirm the last known paths: keep the whole saved
        // set out of every parent walk (and its deep read false) until a read
        // succeeds.
        const entry =
          inventories.get(target.identity.commonDir) ??
          inventoryEntryFor(target.identity.commonDir, target.commonId)
        for (const path of lastKnownPaths(target, entry)) {
          next.add(path)
          rememberVanished(entry, path)
        }
      }
    }
    if (!samePaths(previous, [...next])) changed = true
    for (const path of next) {
      if (!previous.some((known) => samePath(known, path))) appeared.push(path)
    }
    knownCheckouts.clear()
    for (const path of next) knownCheckouts.add(path)
    if (changed) invalidateRepositoryFacts()
    // A new exclusion nested inside a retained root moves that root's bounds;
    // a registration in a neighboring directory moves none.
    retireBoundsContaining(appeared)
    return changed
  }
  // Provider availability: an identify that finishes after its provider left
  // stays retained, and only a later resume may arm its timer.
  let paused = false
  let disposed = false
  // Invalidates a resume that was overtaken by a pause or a newer resume.
  let generation = 0
  // Catalog enrolments started by `observe`; the overview waits for them so a
  // delayed identity lookup cannot omit a known workspace from the first read.
  const pendingEnrollments = new Set<Promise<unknown>>()

  /** A report store bound to the enrolled checkout and its Git common directory. */
  const storeFor = (
    identity: RepositoryIdentity,
    commonId: string | undefined,
    checkouts: readonly string[] = [],
  ): ReportStore =>
    new ReportStore(identity.primary, {
      ...(checkouts.length === 0 ? {} : { checkouts }),
      ...(options.reportRoot === undefined ? {} : { root: options.reportRoot }),
      ...(commonId === undefined
        ? { unavailable: true }
        : { repositoryId: reportStoreId(identity.commonDir, commonId) }),
      // The checkout boundaries can change after enrolment; every store access
      // re-reads them and refuses when that is not possible.
      refreshCheckouts: async () => readCheckouts(identity.primary),
      verify: async () => {
        const current = await options.readIdentity(identity.primary).catch(() => undefined)
        if (current === undefined) return false
        const currentId = await filesystemId(current.commonDir)
        // The common directory's filesystem identity, not only its pathname, is
        // part of the enrolled repository; an unverifiable ID refuses writes.
        return (
          current.commonDir === identity.commonDir &&
          current.bare === identity.bare &&
          (commonId === undefined || (currentId !== undefined && currentId === commonId))
        )
      },
    })

  const identityFor = (
    workspace: string,
    onCheckouts?: (checkouts: readonly CheckoutEntry[]) => void,
  ): Promise<RepositoryIdentity> => {
    // Cache only in-flight lookups: a session directory can be reused for a
    // different repository, so a completed identity is never authoritative.
    const cached = identities.get(workspace)
    if (cached !== undefined) return cached
    const pending = options.readIdentity(workspace, onCheckouts).finally(() => {
      identities.delete(workspace)
    })
    identities.set(workspace, pending)
    return pending
  }

  /** The cache entry for one repository; a provable replacement starts empty. */
  const inventoryEntryFor = (commonDir: string, commonId: string | undefined): InventoryEntry => {
    const existing = inventories.get(commonDir)
    if (existing !== undefined && existing.commonId === commonId) return existing
    // A different filesystem object at the same pathname is another repository;
    // only its own sizes and snapshot retire, a neighbor's stay warm.
    if (existing !== undefined) {
      inventories.delete(commonDir)
      forgetRepositorySizes(commonDir)
    }
    const created: InventoryEntry = {
      commonDir,
      ...(commonId === undefined ? {} : { commonId }),
      vanished: new Set<string>(),
      verified: new Set<string>(),
      prunable: new Set<string>(),
      cleared: new Set<string>(),
      walkEpoch: 0,
    }
    inventories.set(commonDir, created)
    return created
  }

  /**
   * Keep the prunable paths of one identity-check listing: an older registration
   * version can be the only one that saw the path prunable, and a later listing
   * that drops it entirely re-confirms nothing. Only a newer registration that
   * lists a path as a working tree clears the record.
   */
  const rememberPrunable = (
    commonDir: string,
    commonId: string | undefined,
    checkouts: readonly CheckoutEntry[],
  ): void => {
    const prunable = checkouts.filter((checkout) => checkout.prunable !== undefined)
    if (prunable.length === 0) return
    const entry = inventories.get(commonDir) ?? inventoryEntryFor(commonDir, commonId)
    for (const checkout of prunable) {
      if (![...entry.prunable].some((path) => samePath(path, checkout.path))) {
        entry.prunable.add(checkout.path)
      }
      rememberVanished(entry, checkout.path)
    }
  }

  /**
   * Resolve the cache entry of a workspace. A retained id carries the enrollment
   * it was just verified against; a session workspace is resolved here.
   */
  const inventoryCacheFor = async (
    workspace: string,
    expected: InventoryTarget,
  ): Promise<InventoryEntry> => {
    let commonDir: string
    let commonId: string | undefined
    if (expected.commonDir !== undefined && expected.commonId !== undefined) {
      commonDir = expected.commonDir
      commonId = expected.commonId
    } else {
      const identity = await identityFor(workspace)
      if (expected.commonDir !== undefined && identity.commonDir !== expected.commonDir) {
        throw new Error('the workspace no longer resolves to its enrolled repository')
      }
      commonDir = identity.commonDir
      commonId = await filesystemId(commonDir)
      if (
        expected.commonId !== undefined &&
        (commonId === undefined || commonId !== expected.commonId)
      ) {
        throw new Error('the workspace no longer resolves to its enrolled repository')
      }
    }
    return inventoryEntryFor(commonDir, commonId)
  }

  /** One inventory read, verified against the identity the cache is bound to. */
  const readSnapshot = async (
    workspace: string,
    entry: InventoryEntry,
    depth: 'display' | 'full',
    previousPaths?: readonly string[],
    walkCurrent?: () => boolean,
  ): Promise<RepositoryFacts> => {
    // The expected identity travels with the read, so a replacement is refused
    // before any checkout of it is read. A path from an older snapshot travels
    // too, so the read can refuse to walk where that registration no longer is.
    const facts = await options.readRepository(
      workspace,
      depth,
      {
        commonDir: entry.commonDir,
        ...(entry.commonId === undefined ? {} : { commonId: entry.commonId }),
      },
      previousPaths,
      walkCurrent,
    )
    if (facts.commonDir !== entry.commonDir) {
      throw new Error('the workspace now resolves to another repository')
    }
    if (
      entry.commonId !== undefined &&
      facts.commonId !== undefined &&
      facts.commonId !== entry.commonId
    ) {
      throw new Error('the repository identity changed during the inventory read')
    }
    return facts
  }

  /**
   * Retain the list-snapshot paths a replacement drops. The deep refresh and the
   * size walk can run after the list that named them is gone, so the cache keeps
   * the tombstones instead of relying on the snapshot that is currently served.
   */
  const rememberVanishedListPaths = (entry: InventoryEntry, next: RepositoryFacts): void => {
    const registered = next.worktrees.filter((facts) => facts.checkout.prunable === undefined)
    for (const facts of entry.display?.facts.worktrees ?? []) {
      const path = facts.checkout.path
      if (!registered.some((other) => samePath(other.checkout.path, path))) {
        rememberVanished(entry, path)
      }
    }
    // A display snapshot may have been read before a move the cache already
    // recorded, so it must never clear a tombstone: only a fresh registration
    // read that lists the path as a working tree re-confirms it.
  }

  /** Load (or join) the display snapshot; a failure is the caller's to report. */
  const loadDisplay = (workspace: string, entry: InventoryEntry): Promise<void> => {
    if (entry.displayRefresh !== undefined) return entry.displayRefresh
    const refresh = (async () => {
      try {
        const facts = await readSnapshot(workspace, entry, 'display')
        if (inventories.get(entry.commonDir) === entry) {
          rememberVanishedListPaths(entry, facts)
          entry.display = { facts, at: now() }
        }
      } finally {
        entry.displayRefresh = undefined
      }
    })()
    entry.displayRefresh = refresh
    return refresh
  }

  const refreshDisplay = (workspace: string, entry: InventoryEntry): void => {
    void loadDisplay(workspace, entry).catch((error: unknown) => {
      console.error(`[${name}] the display inventory refresh failed: ${errorText(error)}`)
    })
  }

  const refreshDeep = (workspace: string, entry: InventoryEntry): void => {
    if (entry.deepRefresh !== undefined) return
    const refresh = (async () => {
      try {
        // The deep read proves its own registration and identity before it
        // reads any checkout's facts, so a moved checkout is never walked.
        const shown: { checkouts?: readonly CheckoutEntry[] } = {}
        const identity = await options.readIdentity(workspace, (checkouts) => {
          shown.checkouts = checkouts
        })
        const commonId = await filesystemId(identity.commonDir)
        if (
          identity.commonDir !== entry.commonDir ||
          (entry.commonId !== undefined && (commonId === undefined || commonId !== entry.commonId))
        ) {
          throw new Error('the repository identity changed during the deep inventory refresh')
        }
        // A prunable registration this check saw is never a working tree, even
        // when the final listing drops it entirely.
        rememberPrunable(entry.commonDir, entry.commonId, shown.checkouts ?? [])
        // A display refresh can publish a newer registration while the identity
        // check runs. A path from either snapshot, or a tombstone the cache kept
        // when an earlier list replacement dropped it, is reconciled against the
        // fresh registration before the walk. Reconcile the other retained
        // repositories first: a nested checkout of another repository may have
        // moved since that repository's last list, and its old directory must
        // not be walked here either.
        await refreshKnownCheckouts()
        const latestPaths = entry.display?.facts.worktrees.map((facts) => facts.checkout.path) ?? []
        const foreignVanished = [...inventories.values()]
          .filter((other) => other !== entry)
          .flatMap((other) => [...other.vanished])
        // A path another repository's fresh registration confirms is a live
        // nested checkout: excluding it would withhold the parent's deep facts.
        // A physically absent path has nothing left to walk either.
        const ownListing = shown.checkouts?.map((checkout) => checkout.path) ?? []
        const foreignRegistered = [...targets.values()]
          .filter((target) => target.identity.commonDir !== entry.commonDir)
          .flatMap((target) => {
            const other = inventories.get(target.identity.commonDir)
            // A path the other record excludes is prunable or unconfirmed, not a
            // live nested checkout.
            return target.checkouts.filter(
              (path) => ![...(other?.vanished ?? [])].some((known) => samePath(known, path)),
            )
          })
        // An identity check whose listing arrived before this walk moves the
        // bounds; one that lands after it must discard the result below.
        const walkEpoch = entry.walkEpoch
        const excludes: string[] = []
        for (const path of [
          ...latestPaths,
          ...entry.vanished,
          ...entry.cleared,
          ...foreignVanished,
          // The identity check and the reconciliation just above are earlier
          // registration versions: a tree they named and the final one dropped
          // is still excluded.
          ...ownListing,
          ...entry.verified,
          ...knownCheckouts,
        ]) {
          const liveElsewhere =
            foreignRegistered.some((known) => samePath(known, path)) &&
            !ownListing.some((own) => samePath(own, path))
          if (liveElsewhere) continue
          try {
            await lstat(path)
          } catch (error) {
            // Only a confirmed absence drops the exclusion: any other error
            // still leaves a directory that may exist safely excluded.
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
          }
          excludes.push(path)
        }
        let facts: RepositoryFacts
        try {
          facts = await readSnapshot(workspace, entry, 'full', excludes, () => {
            return entry.walkEpoch === walkEpoch
          })
        } catch (error) {
          if (!(error instanceof WalkStaleError)) throw error
          // The bounds moved while the walk ran: the identity check's listing is
          // a registration version of its own, so save it before the repeat
          // reconciles it against the next one.
          rememberVerifiedListing(entry, ownListing)
          entry.repeatDeep = true
          return
        }
        if (entry.walkEpoch !== walkEpoch) {
          // The registration moved after this walk fixed its bounds: the facts
          // belong to an older version and a fresh walk repeats with them. The
          // identity check's listing goes with it, or a tree only it named is
          // lost and the repeat walks the old directory.
          rememberVerifiedListing(entry, ownListing)
          entry.repeatDeep = true
        } else if (inventories.get(entry.commonDir) === entry) {
          // The identity check is a registration version too: a tree it named
          // and this final read no longer has must stay excluded for the next
          // walk, not just for this one. Retire every queued walk of it before
          // the snapshot is published.
          const listed = facts.worktrees.map((worktree) => worktree.checkout.path)
          for (const path of [
            ...ownListing,
            ...latestPaths,
            ...entry.cleared,
            // A path any saved record still names and this final read dropped.
            ...entry.verified,
          ]) {
            if (!listed.some((other) => samePath(other, path))) rememberVanished(entry, path)
          }
          entry.cleared.clear()
          // A path first marked prunable in this read is never a working tree:
          // keep it before the UI filter drops the row, so the next walk still
          // excludes its old directory.
          for (const worktree of facts.worktrees) {
            if (worktree.checkout.prunable === undefined) continue
            entry.prunable.add(worktree.checkout.path)
            rememberVanished(entry, worktree.checkout.path)
          }
          entry.deep = { facts: withoutPrunable(facts), at: now() }
        }
      } finally {
        entry.deepRefresh = undefined
        if (entry.repeatDeep) {
          entry.repeatDeep = false
          if (!disposed && inventories.get(entry.commonDir) === entry) {
            refreshDeep(workspace, entry)
          }
        }
      }
    })()
    entry.deepRefresh = refresh
    refresh.catch((error: unknown) => {
      console.error(`[${name}] the deep inventory refresh failed: ${errorText(error)}`)
    })
  }

  /** The display snapshot; a missing one is stale, so the first read is inline. */
  const displaySnapshot = async (
    workspace: string,
    entry: InventoryEntry,
  ): Promise<InventorySnapshot> => {
    if (entry.display === undefined) await loadDisplay(workspace, entry)
    return entry.display as InventorySnapshot
  }

  /** Whether a deep row still describes the registration the display row holds. */
  function sameRegistration(displayFacts: WorktreeFacts, deepFacts: WorktreeFacts): boolean {
    return (
      displayFacts.checkout.head === deepFacts.checkout.head &&
      (displayFacts.checkout.branch ?? '') === (deepFacts.checkout.branch ?? '') &&
      (displayFacts.checkout.locked ?? '') === (deepFacts.checkout.locked ?? '') &&
      (displayFacts.checkout.prunable ?? '') === (deepFacts.checkout.prunable ?? '') &&
      displayFacts.contains.length === deepFacts.contains.length &&
      displayFacts.contains.every((path, index) => samePath(path, deepFacts.contains[index] ?? ''))
    )
  }

  /**
   * A deep row with the status facts of a newer display read. The deep read can
   * predate an edit the display refresh already detected; the newer status
   * keeps that edit visible without discarding the deep safety facts.
   */
  function withDisplayStatus(deepFacts: WorktreeFacts, displayFacts: WorktreeFacts): WorktreeFacts {
    return {
      ...deepFacts,
      changed: displayFacts.changed,
      statusComplete: displayFacts.statusComplete,
      statusIssue: displayFacts.statusIssue,
      lastActivityMs: Math.max(deepFacts.lastActivityMs, displayFacts.lastActivityMs),
    }
  }

  /** The display registration version with the newest deep facts merged onto it. */
  const mergedInventory = (entry: InventoryEntry): RepositoryFacts => {
    const display = entry.display as InventorySnapshot
    const deep = entry.deep
    // A prunable registration is a sweep-plan row only; the display and the
    // overview never show a checkout whose path is no longer a working tree,
    // even when an older display snapshot still carries the row.
    const hidden = (facts: RepositoryFacts): RepositoryFacts =>
      withoutPrunable({
        ...facts,
        worktrees: facts.worktrees.filter(
          (row) => ![...entry.prunable].some((path) => samePath(path, row.checkout.path)),
        ),
      })
    if (deep === undefined) return hidden(display.facts)
    const deepByPath = new Map(deep.facts.worktrees.map((facts) => [facts.checkout.path, facts]))
    const displayIsNewer = display.at > deep.at
    // Ancestry measured against another base cannot be merged onto this display
    // version: the row would claim a result the base never had.
    const baseMatched =
      deep.facts.base === display.facts.base && deep.facts.baseCommit === display.facts.baseCommit
    const worktrees = display.facts.worktrees.map((facts) => {
      const candidate = deepByPath.get(facts.checkout.path)
      // A registration that changed after the deep read makes its facts stale:
      // the current row is served deferred until a matching full read lands. A
      // deep row that carries no deep facts is a skipped read, so the display
      // row keeps the fresher status it covers.
      if (
        candidate === undefined ||
        !baseMatched ||
        candidate.deep === false ||
        !sameRegistration(facts, candidate)
      )
        return facts
      return displayIsNewer ? withDisplayStatus(candidate, facts) : candidate
    })
    return hidden({ ...display.facts, worktrees })
  }

  const inventoryFor = async (
    workspace: string,
    expected: InventoryTarget = {},
  ): Promise<InventoryAnswer> => {
    const entry = await inventoryCacheFor(workspace, expected)
    const cold = entry.display === undefined
    const display = await displaySnapshot(workspace, entry)
    if (!cold && now() - display.at >= DISPLAY_INVENTORY_MS) refreshDisplay(workspace, entry)
    if (entry.deep === undefined || now() - entry.deep.at >= DEEP_INVENTORY_MS) {
      // The paths an id-addressed request's identity check listed are already
      // stored on the record, so an active or fresh deep cache cannot lose them.
      refreshDeep(workspace, entry)
    }
    const refreshing = entry.displayRefresh !== undefined || entry.deepRefresh !== undefined
    return {
      facts: mergedInventory(entry),
      cache: {
        state: cold ? 'cold' : refreshing ? 'refreshing' : 'fresh',
        displayAt: display.at,
        deepAt: entry.deep?.at ?? null,
      } satisfies InventoryCacheState,
    }
  }

  const targetFor = async (workspace: string): Promise<Target> => {
    // The identity check's own listing is a registration version: a tree it
    // named must stay excluded even when the final listing no longer has it,
    // and a path it saw prunable never becomes a working tree again by omission.
    const seen: { checkouts?: readonly CheckoutEntry[] } = {}
    const identity = await identityFor(workspace, (checkouts) => {
      seen.checkouts = checkouts
    })
    if (disposed) throw new Error('the worktree host is disposed')
    const commonId = await filesystemId(identity.commonDir)
    rememberPrunable(identity.commonDir, commonId, seen.checkouts ?? [])
    const seenPaths = seen.checkouts?.map((checkout) => checkout.path)
    let replaced = false
    let existing = targets.get(identity.commonDir)
    if (existing !== undefined) {
      // A fresh discovery may be the only way to enroll a replacement at the
      // same pathname; retire the old target instead of returning it.
      if (commonId === undefined || existing.commonId === undefined) {
        if (commonId === undefined) {
          if (seenPaths !== undefined) existing.knownPaths = seenPaths
          return existing
        }
        replaced = true
      } else if (commonId === existing.commonId) {
        if (seenPaths !== undefined) existing.knownPaths = seenPaths
        return existing
      } else {
        replaced = true
      }
      existing.schedule?.dispose()
      existing.sweeper.dispose()
      targets.delete(identity.commonDir)
      const predecessor = existing
      existing = undefined
      if (replaced) {
        // The path now holds another repository; only the predecessor's own
        // snapshot and measurements retire, so a neighbor stays warm.
        inventories.delete(predecessor.identity.commonDir)
        forgetRepositorySizes(predecessor.identity.commonDir)
      }
    }
    const primary = identity.primary
    const checkouts = await readCheckouts(primary).catch(() => [])
    for (const path of checkouts) knownCheckouts.add(path)
    const reports = storeFor(identity, commonId, checkouts)
    const liveAgentsNow = options.liveAgentCountNow
    const sweeper = new WorkspaceSweeper({
      config: options.config,
      now,
      // A retained target always reads the canonical primary checkout, never
      // the session directory that first identified it.
      readRepository: async () => {
        const current = await options.readIdentity(primary)
        const currentId = await filesystemId(current.commonDir)
        if (
          current.commonDir !== identity.commonDir ||
          target.commonId === undefined ||
          currentId !== target.commonId
        ) {
          throw new Error('the primary checkout no longer resolves to this repository')
        }
        // The sweep plans removal candidates: a cached listing could keep a
        // removed or just-cleaned checkout, so this path always reads fresh.
        const facts = await options.readRepository(primary, 'full')
        for (const worktree of facts.worktrees) knownCheckouts.add(worktree.checkout.path)
        return facts
      },
      liveAgentCount: () => options.liveAgentCount(primary),
      ...(liveAgentsNow === undefined ? {} : { liveAgentCountNow: () => liveAgentsNow(primary) }),
      refreshCandidate: async (path, signal) => {
        const refreshed = await readCandidateWorktree(
          primary,
          path,
          gitOptions,
          signal,
          identity.commonDir,
          commonId,
        )
        // Only a confirmed absent registration is undefined; a failed or
        // foreign read is a Git failure the sweep reports with its message.
        if (refreshed === undefined) return undefined
        // A registration that changed during the read is kept with its reason.
        if (refreshed.changedReason !== undefined) {
          return {
            primary: refreshed.identity.primary,
            ...(refreshed.identity.base === undefined ? {} : { base: refreshed.identity.base }),
            facts: refreshed.facts,
            changedReason: refreshed.changedReason,
          }
        }
        if (refreshed.identity.commonDir !== identity.commonDir) {
          throw new Error('the checkout no longer resolves to this repository')
        }
        const refreshedId = await filesystemId(refreshed.identity.commonDir)
        if (
          target.commonId === undefined ||
          refreshedId === undefined ||
          refreshedId !== target.commonId
        ) {
          throw new Error('the repository identity changed during the focused read')
        }
        return {
          primary: refreshed.identity.primary,
          ...(refreshed.identity.base === undefined ? {} : { base: refreshed.identity.base }),
          facts: refreshed.facts,
        }
      },
      remove: (pathPrimary, path, signal) =>
        removeTrackedCheckout(pathPrimary, path, false, signal),
      writeReport: async (report) => {
        const written = await reports.write(report)
        if (!written) {
          console.error(
            `[${name}] ${reports.failure?.message ?? 'the sweep report could not be written'}`,
          )
        }
        return written
      },
      candidateTimeoutMs: options.candidateTimeoutMs,
    })
    const raced = targets.get(identity.commonDir)
    if (raced !== undefined) {
      sweeper.dispose()
      return raced
    }
    const target: Target = {
      // The filesystem identity is part of every id: a replacement repository
      // at the same pathname must never inherit the predecessor's workspace id.
      id: workspaceId(
        commonId === undefined ? identity.commonDir : `${identity.commonDir}\0${commonId}`,
      ),
      identity,
      ...(commonId === undefined ? {} : { commonId }),
      workspace: primary,
      checkouts,
      ...(seenPaths === undefined ? {} : { knownPaths: seenPaths }),
      checked: new Set<string>(),
      reports,
      sweeper,
      discovered: false,
    }
    targets.set(identity.commonDir, target)
    return target
  }

  /** Arm (or re-arm after a provider loss) the target's catch-up and daily timer. */
  const startSchedule = (target: Target): void => {
    if (disposed || options.startSchedules === false) return
    if (target.schedule === undefined) {
      target.schedule = new SweepSchedule({
        sweepAt: options.config.sweepAt,
        clock: options.clock ?? realClock,
        run: (trigger) => (disposed ? Promise.resolve() : target.sweeper.sweep(trigger)),
        catchUpDelayMs: options.catchUpDelayMs,
        onError: options.onError,
      })
    }
    target.schedule.resume()
  }

  const views: WorktreeViews = {
    async workspaceById(id) {
      const target = targetById(id)
      if (target === undefined) return undefined
      // The identity check's own listing is a registration version: the later
      // measurement compares it with its final read, so a tree it named and
      // that read no longer has stays excluded. A path it saw prunable is
      // recorded before a later listing can drop it by omission.
      const seen: { checkouts?: readonly CheckoutEntry[] } = {}
      const current = await options
        .readIdentity(target.identity.primary, (checkouts) => {
          seen.checkouts = checkouts
        })
        .catch(() => undefined)
      // A retained id is bound to the Git common directory it was enrolled
      // with: a path reused by another repository is refused before any
      // listing, review, sweep, or removal can target the replacement.
      if (current === undefined || current.commonDir !== target.identity.commonDir) return undefined
      const currentId = await filesystemId(current.commonDir)
      if (target.commonId === undefined || currentId !== target.commonId) return undefined
      rememberPrunable(target.identity.commonDir, target.commonId, seen.checkouts ?? [])
      const knownPaths = seen.checkouts?.map((checkout) => checkout.path)
      if (knownPaths !== undefined) {
        // Store the check's listing on the record right away: a background deep
        // read that is already active, or a fresh deep snapshot, must still take
        // these paths into account.
        recordCheckedPaths(
          target,
          inventoryEntryFor(target.identity.commonDir, target.commonId),
          knownPaths,
        )
      }
      return {
        workspace: target.identity.primary,
        commonDir: target.identity.commonDir,
        commonId: target.commonId,
        ...(knownPaths === undefined ? {} : { knownPaths }),
      }
    },
    async inventory(workspace, expected) {
      return inventoryFor(workspace, expected)
    },
    invalidateDisplay(commonDir, removedPath) {
      // A successful removal retires the removed root's bounds and measurement
      // immediately: a queued walk of it must not open the ordinary directory
      // its old path now names. Every other cleared path waits for the next
      // registration reconciliation.
      if (removedPath !== undefined) retireSizeRoot(commonDir, removedPath)
      const entry = inventories.get(commonDir)
      if (entry === undefined) return
      // The reset must not forget the paths the cleared snapshot named: the next
      // reconciliation compares them with a fresh registration, and only a
      // confirmed disappearance retires the root's measurement.
      for (const facts of entry.display?.facts.worktrees ?? []) {
        entry.cleared.add(facts.checkout.path)
      }
      entry.display = undefined
    },
    async overview(currentWorkspace) {
      // A delayed enrollment from the session catalog must land before the
      // enumeration; otherwise the first overview omits a known workspace.
      await Promise.all([...pendingEnrollments])
      // The current session's workspace is always part of the overview; an
      // unreadable retained workspace is left out instead of failing the list.
      const currentTarget =
        currentWorkspace === undefined ? undefined : await targetFor(currentWorkspace)
      const rows: Array<{
        id: string
        plan: ReturnType<typeof planRepository>
        sizeOf: (path: string) => SizeMeasurement | undefined
        isConfirmable: (row: ReturnType<typeof planRepository>['worktrees'][number]) => boolean
      }> = []
      for (const target of targets.values()) {
        try {
          const current = await options.readIdentity(target.identity.primary)
          const currentId = await filesystemId(current.commonDir)
          if (
            current.commonDir !== target.identity.commonDir ||
            target.commonId === undefined ||
            currentId !== target.commonId
          ) {
            continue
          }
          // The counts come from the workspace's cached snapshots, never from a
          // second inventory read.
          const facts = (
            await inventoryFor(target.identity.primary, {
              commonDir: target.identity.commonDir,
              commonId: target.commonId,
            })
          ).facts
          const plan = planRepository(
            facts,
            options.config,
            now(),
            await options.liveAgentCount(target.identity.primary),
          )
          rows.push({
            id: target.id,
            plan,
            sizeOf: (path) => sizes.get(path, target.identity.commonDir),
            // A row without deep facts is reviewable, exactly as the list places
            // it: the removal route re-reads the checkout before it acts.
            isConfirmable: (row) =>
              !row.deep ||
              rowConfirmable(
                row,
                facts.worktrees.find((entry) => entry.checkout.path === row.path),
                facts.baseCommit,
                plan.liveAgents,
              ),
          })
        } catch (error) {
          if (target === currentTarget) throw error
        }
      }
      return overviewPayload(rows, currentTarget?.id ?? null)
    },
    async measure(workspace, rescan, expectedCommonDir, expectedCommonId, routePaths) {
      const target = await targetFor(workspace)
      if (expectedCommonDir !== undefined && target.identity.commonDir !== expectedCommonDir) {
        throw new Error('the workspace no longer resolves to its enrolled repository')
      }
      // The id proved at request resolution must still describe this repository;
      // a replacement at the same path must not answer for it.
      if (expectedCommonId !== undefined && target.commonId !== expectedCommonId) {
        throw new Error('the workspace now resolves to another repository')
      }
      // The checkout list comes from the cached display snapshot; a missing one
      // is read inline. The deep snapshot keeps refreshing on its own.
      const entry = await inventoryCacheFor(target.identity.primary, {
        commonDir: target.identity.commonDir,
        ...(target.commonId === undefined ? {} : { commonId: target.commonId }),
      })
      if (entry.commonDir !== target.identity.commonDir) {
        throw new Error('the workspace no longer resolves to its enrolled repository')
      }
      const display = await displaySnapshot(target.identity.primary, entry)
      // Current registrations own the exclusions; the bounds below evict only
      // the measurements whose walk bounds changed.
      await refreshKnownCheckouts()
      // The identity proof and the walk roots share one final Git listing: a move
      // the check sees therefore also supplies the registration the walk uses.
      const proof: { checkouts?: readonly CheckoutEntry[] } = {}
      const current = await options.readIdentity(target.identity.primary, (checkouts) => {
        proof.checkouts = checkouts
      })
      // A Host whose identity seam cannot hand back its listing keeps the
      // separate final registration read. The final listing's allowed roots and
      // its prunable paths stay apart: a prunable registration is never measured,
      // but its old directory may still exist and must never be walked.
      let final: readonly { readonly path: string; readonly prunable?: string }[]
      if (proof.checkouts === undefined) {
        final = await readRegistration(target.identity.primary)
      } else {
        final = proof.checkouts.map((checkout) => ({
          path: checkout.path,
          ...(checkout.prunable === undefined ? {} : { prunable: checkout.prunable }),
        }))
      }
      const registered = final.filter((checkout) => checkout.prunable === undefined)
      const prunable = final
        .filter((checkout) => checkout.prunable !== undefined)
        .map((checkout) => checkout.path)
      const currentId = await filesystemId(current.commonDir)
      if (
        current.commonDir !== target.identity.commonDir ||
        target.commonId === undefined ||
        currentId === undefined ||
        currentId !== target.commonId
      ) {
        throw new Error('the workspace now resolves to another repository')
      }
      const isRegistered = (facts: WorktreeFacts): boolean =>
        registered.some((checkout) => samePath(checkout.path, facts.checkout.path))
      // Remember the last verified registration list: the next measurement keeps
      // excluding a path that vanishes without a list snapshot or reconciliation
      // naming it, and a prunable path is excluded from its first appearance.
      const verified = final.map((checkout) => checkout.path)
      for (const path of entry.verified) {
        if (!verified.some((other) => samePath(other, path))) rememberVanished(entry, path)
      }
      // The identity check at request start and the reconciliation just above are
      // earlier registration versions: a tree they named and this final listing
      // dropped is still excluded.
      for (const path of [
        ...(target.knownPaths ?? []),
        ...target.checkouts,
        ...(routePaths ?? []),
        ...entry.cleared,
      ]) {
        if (!verified.some((other) => samePath(other, path))) rememberVanished(entry, path)
      }
      entry.cleared.clear()
      for (const checkout of registered) {
        for (const path of entry.prunable) {
          if (samePath(path, checkout.path)) entry.prunable.delete(path)
        }
      }
      for (const path of prunable) {
        entry.prunable.add(path)
        rememberVanished(entry, path)
      }
      entry.verified = new Set(verified)
      const checkouts = display.facts.worktrees
        .filter(isRegistered)
        .map((facts) => ({ path: facts.checkout.path }))
      // A display row the fresh registration no longer lists names a vanished
      // checkout: its old directory may now hold unrelated content, so a parent
      // walk stops there instead of descending into it. A tombstone an earlier
      // list replacement retained stays excluded until a registration lists that
      // path again.
      const vanished = [
        ...display.facts.worktrees
          .filter((facts) => !isRegistered(facts))
          .map((facts) => facts.checkout.path),
        ...[...entry.vanished].filter(
          (path) => !registered.some((checkout) => samePath(checkout.path, path)),
        ),
      ]
      // A queued request that already captured one of these roots' bounds must
      // not walk it: another request just confirmed the move.
      for (const path of vanished) retireSizeRoot(target.identity.commonDir, path)
      // A checkout of another saved repository nested inside this parent may
      // have moved away; only that repository's cache remembers where it was.
      const foreignVanished = [...inventories.values()]
        .filter((other) => other !== entry)
        .flatMap((other) => [...other.vanished])
      const exclusions = [
        ...knownCheckouts,
        ...vanished,
        ...foreignVanished,
        // Every final-registration path is another checkout's root: one that
        // moved into this parent after knownCheckouts was read must not be
        // counted twice.
        ...registered.map((checkout) => checkout.path),
        // A prunable registration owns no working tree, but the directory its
        // old path names may still hold unrelated content.
        ...prunable,
      ]
      // A cached measurement is reusable only under the walk bounds it was taken
      // with: reusing it after a nested root appeared or vanished undercounts or
      // double-counts that subtree. The key uses the platform's path form, so a
      // case-only respelling of the same path keeps the cache. Each bounds entry
      // carries a version: a root that left and came back under the same
      // exclusions still invalidates measurements taken before it left.
      const scope = target.identity.commonDir
      const boundsUsed = new Map<string, SizeBounds>()
      for (const checkout of checkouts) {
        const inside: string[] = []
        for (const path of exclusions) {
          if (samePath(path, checkout.path) || !isInside(checkout.path, path)) continue
          const normalized = boundsPath(path)
          if (!inside.includes(normalized)) inside.push(normalized)
        }
        const bounds = inside.sort().join('\u0000')
        const key = sizeKey(scope, checkout.path)
        const current = sizeBounds.get(key)
        let version: number
        if (current?.bounds === bounds) {
          version = current.version
        } else {
          version = sizeVersion += 1
          sizeBounds.set(key, { bounds, version })
          sizes.delete(checkout.path, scope)
        }
        boundsUsed.set(checkout.path, { bounds, version })
      }
      // The per-root version decides at start, write, and result time: a
      // registration change elsewhere leaves both roots' results intact.
      const boundsCurrent = (path: string): boolean => {
        const used = boundsUsed.get(path)
        if (used === undefined) return false
        const current = sizeBounds.get(sizeKey(scope, path))
        return (
          current !== undefined &&
          current.bounds === used.bounds &&
          current.version === used.version
        )
      }
      const measured = await measureWorkspace(checkouts, sizes, {
        now,
        scope,
        ...(rescan ? { rescan: true } : {}),
        extraRoots: exclusions,
        // Both run before their step: queued roots are skipped before a walk and
        // a finished walk is never written under outdated bounds.
        shouldMeasure: boundsCurrent,
        accept: boundsCurrent,
      })
      // The accept callback already refused a stale write; a mismatched bounds
      // version here never deletes a newer record.
      const result = new Map<string, WireSize>()
      for (const [path, measurement] of measured) {
        if (!boundsCurrent(path)) continue
        result.set(path, wireSize(measurement))
      }
      return result
    },
    cachedSizes(scope, paths) {
      const result = new Map<string, WireSize>()
      for (const path of paths) {
        const measurement = sizes.get(path, scope)
        if (measurement !== undefined) result.set(path, wireSize(measurement))
      }
      return result
    },
    retainedFailure(id) {
      return targetById(id)?.reports.failure
    },
  }

  // The extra synchronous count is available to a route that must recheck the
  // live set immediately before a confirmed removal.
  const routes: WorktreeRoutesHost & {
    readonly liveAgentCountNow?: (workspace: string) => number
    readonly views: WorktreeViews
  } = {
    config: options.config,
    now,
    workspaceOf: options.workspaceOf,
    readRepository: trackedRepository,
    readCandidate: async (workspace, path, expectedCommonDir, expectedCommonId) => {
      const candidate = await readCandidateWorktree(
        workspace,
        path,
        gitOptions,
        undefined,
        expectedCommonDir,
        expectedCommonId,
      )
      // A fresh destructive read also proves the topology changed or not.
      invalidateRepositoryFacts()
      return candidate
    },
    readStatus: (path) => readStatusSnapshot(path, gitOptions),
    liveAgentCount: options.liveAgentCount,
    ...(options.runGit === undefined ? {} : { git: gitOptions }),
    ...(options.liveAgentCountNow === undefined
      ? {}
      : { liveAgentCountNow: options.liveAgentCountNow }),
    views,
    sweep: async (
      workspace: string,
      trigger: SweepTrigger,
      expectedCommonDir?: string,
      expectedCommonId?: string,
    ): Promise<SweepOutcome> => {
      // A request never makes the workspace a target: it uses the repository's
      // shared sweeper, and only live-agent discovery arms a schedule.
      const target = await targetFor(workspace)
      if (
        target.commonId === undefined ||
        (expectedCommonDir !== undefined && target.identity.commonDir !== expectedCommonDir) ||
        (expectedCommonId !== undefined && target.commonId !== expectedCommonId)
      ) {
        throw new Error('the workspace no longer resolves to its enrolled repository')
      }
      const outcome = await target.sweeper.sweep(trigger)
      // A sweep may have removed rows: reset the cached registration through the
      // same path that retains the cleared snapshot's vanished paths.
      if (outcome.status === 'ran') views.invalidateDisplay?.(target.identity.commonDir)
      // A manual sweep is not owned by the timer, so recompute its next time —
      // but only after it actually ran; a refused trigger changes nothing.
      if (trigger === 'manual' && outcome.status === 'ran') target.schedule?.rearm()
      return outcome
    },
    reports: async (
      workspace: string,
      expectedCommonDir?: string,
      expectedCommonId?: string,
    ): Promise<ReportsPayload> => {
      // Reading history never enrolls a workspace: a new target would start a
      // catch-up sweep for a repository no live agent has identified.
      const identity = await identityFor(workspace)
      const commonId = await filesystemId(identity.commonDir)
      if (expectedCommonDir !== undefined && identity.commonDir !== expectedCommonDir) {
        throw new Error('the workspace no longer resolves to its enrolled repository')
      }
      const target = targets.get(identity.commonDir)
      if (
        target !== undefined &&
        (target.commonId === undefined ||
          commonId !== target.commonId ||
          (expectedCommonId !== undefined && target.commonId !== expectedCommonId))
      ) {
        return {
          reports: [],
          ...(target.reports.failure === undefined ? {} : { failure: target.reports.failure }),
        }
      }
      if (target === undefined && expectedCommonId !== undefined) {
        throw new Error('the workspace no longer resolves to its enrolled repository')
      }
      if (target === undefined) {
        const store = storeFor(identity, commonId)
        const reports = await store.list()
        return {
          reports,
          ...(store.failure === undefined ? {} : { failure: store.failure }),
        }
      }
      const reports = await target.reports.list()
      return {
        reports,
        ...(target.reports.failure === undefined ? {} : { failure: target.reports.failure }),
      }
    },
    remove: removeTrackedCheckout,
  }

  const trackEnrollment = <T>(task: Promise<T>): Promise<T> => {
    pendingEnrollments.add(task)
    void task.then(
      () => pendingEnrollments.delete(task),
      () => pendingEnrollments.delete(task),
    )
    return task
  }
  const identifyNow = async (workspace: string): Promise<void> => {
    if (disposed) return
    const target = await targetFor(workspace)
    target.discovered = true
    // A discovery that finishes after its provider left stays retained; only
    // a resume that verifies the retained identity may arm its timer.
    if (paused) return
    startSchedule(target)
  }
  const enrollNow = async (workspace: string): Promise<void> => {
    if (disposed) return
    // Known for the overview, but only a running turn may arm a schedule.
    await targetFor(workspace)
  }
  // A transient identity failure must not leave a retained target without a
  // timer for the rest of the Host lifetime: retry the verification on a fixed
  // interval, and every scheduled sweep also re-verifies the identity.
  const clock = options.clock ?? realClock
  const resumeRetryMs = options.resumeRetryMs ?? 60_000
  let resumeRetry: unknown
  const clearResumeRetry = (): void => {
    if (resumeRetry === undefined) return
    clock.clearTimeout(resumeRetry)
    resumeRetry = undefined
  }
  const resumeNow = async (): Promise<void> => {
    if (disposed) return
    const token = generation + 1
    generation = token
    const retained = [...targets.values()]
    const verified = new Set<Target>()
    let needsRetry = false
    await Promise.all(
      retained.map(async (target) => {
        let current: RepositoryIdentity
        try {
          current = await options.readIdentity(target.identity.primary)
          const currentId = await filesystemId(current.commonDir)
          if (current.commonDir !== target.identity.commonDir) {
            // The primary path now resolves to another repository: forget the
            // retained target instead of resuming a sweep for the wrong repo.
            if (targets.get(target.identity.commonDir) === target) {
              target.schedule?.dispose()
              targets.delete(target.identity.commonDir)
              inventories.delete(target.identity.commonDir)
            }
            return
          }
          if (
            target.commonId === undefined ||
            currentId === undefined ||
            currentId !== target.commonId
          ) {
            needsRetry = true
            return
          }
        } catch {
          // A failed re-read leaves the target paused; the retry below verifies
          // it again without waiting for another provider event.
          needsRetry = true
          return
        }
        // A pause or a newer resume that landed during this lookup wins; it
        // must not be overturned by an older mismatch below.
        if (disposed || token !== generation) return
        verified.add(target)
      }),
    )
    // A pause or a newer resume that landed during the verification wins.
    if (disposed || token !== generation) return
    paused = false
    // A provider restore may follow external topology changes; resume on fresh facts.
    invalidateRepositoryFacts()
    for (const target of targets.values()) {
      if (!target.discovered) continue
      // A retained target arms only after its identity verified; a target a
      // live agent discovered while paused is fresh evidence and may arm.
      if (retained.includes(target) && !verified.has(target)) continue
      startSchedule(target)
    }
    if (needsRetry && !paused) {
      if (resumeRetry === undefined) {
        resumeRetry = clock.setTimeout(() => {
          resumeRetry = undefined
          if (disposed || paused) return
          void resumeNow().catch((error: unknown) => options.onError?.(error))
        }, resumeRetryMs)
      }
    } else {
      clearResumeRetry()
    }
  }

  return {
    routes,
    identify(workspace) {
      return trackEnrollment(identifyNow(workspace))
    },
    enroll(workspace) {
      return trackEnrollment(enrollNow(workspace))
    },
    pause() {
      paused = true
      generation += 1
      clearResumeRetry()
      for (const target of targets.values()) target.schedule?.pause()
    },
    resume() {
      return resumeNow()
    },
    dispose() {
      disposed = true
      clearResumeRetry()
      for (const target of targets.values()) {
        target.schedule?.dispose()
        target.sweeper.dispose()
      }
      targets.clear()
      identities.clear()
      inventories.clear()
    },
    targetCount() {
      return targets.size
    },
    scheduleCount() {
      return [...targets.values()].filter((target) => target.schedule !== undefined).length
    },
  }
}

/** A stable key for one agent across `agents.list()` calls. */
function sessionKey(agent: AgentLike): unknown {
  const session = agent.session
  if (typeof session === 'object' && session !== null) {
    const id = (session as { id?: unknown }).id
    if (typeof id === 'string') return id
  }
  return session
}

/**
 * Live-agent counting for one Host. `resolve` learns each running session's
 * repository membership; `now` re-reads the running set synchronously and
 * counts every session not proven elsewhere, so a turn that starts during a
 * lookup (or immediately after it) still keeps the checkout.
 */
function createLiveAgentCounter(
  services: () => HostServices | undefined,
  commonDirOf: (directory: string) => Promise<string>,
): {
  resolve: (workspace: string) => Promise<number>
  now: (workspace: string) => number
} {
  let generation = 0
  let membership:
    | {
        readonly workspace: string
        readonly provider: HostServices
        readonly generation: number
        readonly elsewhere: ReadonlyMap<unknown, string>
        /** The running sessions the clearance was computed from. */
        readonly sessions: ReadonlySet<unknown>
      }
    | undefined
  const running = (bound: HostServices): AgentLike[] =>
    bound.agents.list().filter((agent) => agent.status === 'running')
  const current = (workspace: string, bound: HostServices): typeof membership =>
    membership !== undefined &&
    membership.workspace === workspace &&
    membership.provider === bound &&
    membership.generation === generation
      ? membership
      : undefined
  const now = (workspace: string): number => {
    const bound = services()
    if (bound === undefined) return 1
    const cached = current(workspace, bound)
    const elsewhere = cached?.elsewhere
    let count = 0
    for (const agent of running(bound)) {
      // A cached clearance is valid only for the session directory and the
      // provider generation it observed. A replacement provider mapping the
      // session back to this workspace makes the session potentially present.
      const observed = elsewhere?.get(sessionKey(agent))
      if (observed !== undefined) {
        let currentDirectory: string | undefined
        try {
          currentDirectory = bound.workingDirectory.get(agent.session)
        } catch {
          currentDirectory = undefined
        }
        if (currentDirectory === observed) continue
      }
      count += 1
    }
    return count
  }
  const resolve = async (workspace: string): Promise<number> => {
    const bound = services()
    if (bound === undefined) return 1
    const snapshot = running(bound)
    const cached = current(workspace, bound)
    // Reuse a clearance while the running set is unchanged: `now` re-reads the
    // directory of every cleared session synchronously and counts one that
    // moved, so a stable set needs no repository lookup. A new session has no
    // clearance and invalidates the cached set.
    if (cached !== undefined && snapshot.every((agent) => cached.sessions.has(sessionKey(agent)))) {
      return now(workspace)
    }
    // A failed or superseded lookup must not reuse or publish a clearance.
    const token = generation + 1
    generation = token
    membership = undefined
    const sessions = new Set(snapshot.map(sessionKey))
    const publish = (elsewhere: ReadonlyMap<unknown, string>): void => {
      if (services() !== bound || token !== generation) return
      membership = { workspace, provider: bound, generation: token, elsewhere, sessions }
    }
    if (snapshot.length === 0) {
      publish(new Map())
      return 0
    }
    const workspaceCommon = await commonDirOf(workspace).catch(() => undefined)
    // An unresolved workspace identity must keep the checkout, never free it.
    if (workspaceCommon === undefined) return 1
    const elsewhere = new Map<unknown, string>()
    for (const agent of snapshot) {
      let directory: string
      try {
        directory = bound.workingDirectory.get(agent.session)
      } catch {
        // An unreadable directory is unresolved, so `now` keeps the checkout.
        continue
      }
      const agentCommon = await commonDirOf(directory).catch(() => undefined)
      // Only a repository that resolved elsewhere proves the session is away.
      if (agentCommon !== undefined && agentCommon !== workspaceCommon) {
        elsewhere.set(sessionKey(agent), directory)
      }
    }
    publish(elsewhere)
    // Synchronous final check after every await: a turn that started during
    // the membership lookups is not in the snapshot and therefore counts.
    return now(workspace)
  }
  return { resolve, now }
}

/** The workspace of a live session, or undefined when the session is not live. */
function sessionWorkspace(
  services: HostServices | undefined,
  sessionId: string,
): string | undefined {
  if (services === undefined) return undefined
  const agent = services.agents.get(sessionId)
  if (agent === undefined) return undefined
  try {
    return services.workingDirectory.get(agent.session)
  } catch {
    return undefined
  }
}

/**
 * Register the Worktrees routes and schedule. The plain Web profile provides
 * `connection`, `agents`, and `workingDirectory` after this row mounts, so an
 * absent probe waits through cordis `inject` instead of silently registering
 * nothing. A host without those services registers nothing and stays inert.
 */
export function apply(ctx: Context, rawConfig?: unknown): void {
  const config = resolveConfig(rawConfig ?? {})
  let services: HostServices | undefined
  const commonDirs = new Map<string, Promise<string>>()
  const commonDirOf = (directory: string): Promise<string> => {
    // In-flight only: a reused directory can point at another repository.
    const cached = commonDirs.get(directory)
    if (cached !== undefined) return cached
    const pending = resolveRepositoryIdentity(directory)
      .then((identity) => identity.commonDir)
      .finally(() => commonDirs.delete(directory))
    commonDirs.set(directory, pending)
    return pending
  }

  // One Host per plugin fiber: a replaced service provider pauses and rebinds
  // the retained targets instead of restoring them from session directories.
  const liveAgents = createLiveAgentCounter(() => services, commonDirOf)
  const host = createWorktreeHost({
    config,
    workspaceOf: (sessionId) => sessionWorkspace(services, sessionId),
    readIdentity: async (workspace, onCheckouts) => {
      // One listing proves the identity and can supply a measure's walk roots.
      const checkouts = await listCheckouts(workspace)
      onCheckouts?.(checkouts)
      return resolveRepositoryIdentity(workspace, {}, checkouts)
    },
    readRepository: (workspace, depth, expected, previousPaths, walkCurrent) =>
      readRepository(workspace, {
        readDepth: depth,
        ...(expected === undefined
          ? {}
          : {
              expectCommonDir: expected.commonDir,
              ...(expected.commonId === undefined ? {} : { expectCommonId: expected.commonId }),
            }),
        ...(previousPaths === undefined ? {} : { excludeWalkPaths: previousPaths }),
        ...(walkCurrent === undefined ? {} : { isWalkCurrent: walkCurrent }),
      }),
    liveAgentCount: (workspace) => liveAgents.resolve(workspace),
    liveAgentCountNow: (workspace) => liveAgents.now(workspace),
    ...(process.env.DSH_SETUP_WORKTREE_REPORT_ROOT === undefined
      ? {}
      : { reportRoot: process.env.DSH_SETUP_WORKTREE_REPORT_ROOT }),
    remove: (primary, path, force, signal) => removeCheckout(primary, path, force, {}, signal),
    onError: (error) => {
      console.error(`[${name}] a sweep failed: ${errorText(error)}`)
    },
  })

  if (typeof ctx.effect === 'function') ctx.effect(() => () => host.dispose())

  const observe = (agent: AgentLike, force = false): void => {
    const bound = services
    if (bound === undefined) return
    const session =
      typeof agent.session === 'object' && agent.session !== null
        ? (agent.session as { id?: unknown })
        : undefined
    const id = typeof session?.id === 'string' ? session.id : undefined
    const current = id === undefined ? agent : (bound.agents.get(id) ?? agent)
    let directory: string
    try {
      directory = bound.workingDirectory.get(current.session)
    } catch {
      return
    }
    // Every cataloged session is a known workspace for the overview, but only
    // an agent executing a turn (or a forced pre-step) arms a sweep schedule.
    const running = force || current.status === 'running'
    void (running ? host.identify(directory) : host.enroll(directory)).catch((error: unknown) => {
      console.error(`[${name}] a workspace could not be read: ${errorText(error)}`)
    })
  }
  const identify = (agent: AgentLike, force = false): void => observe(agent, force)

  const register = (serviceCtx: Context): void => {
    const bound = services
    if (bound === undefined) return
    for (const route of createWorktreeRoutes(host.routes)) {
      if (typeof serviceCtx.effect === 'function') {
        serviceCtx.effect(() => bound.connection.fetch.register(route))
      } else {
        bound.connection.fetch.register(route)
      }
    }
    if (typeof serviceCtx.effect === 'function') {
      // Losing the provider stops the timers, drops the services reference, and
      // keeps the targets; a replacement re-verifies each identity first.
      serviceCtx.effect(() => () => {
        if (services !== bound) return
        services = undefined
        host.pause()
      })
    }
    void host.resume().catch((error: unknown) => {
      console.error(`[${name}] a retained workspace could not be verified: ${errorText(error)}`)
    })
    for (const agent of bound.agents.list()) {
      // All cataloged sessions become overview rows; a running turn also arms
      // the schedule through identify.
      identify(agent)
    }
    if (typeof serviceCtx.on === 'function') {
      // `agent/created` and `agent/pre-step` are augmented by
      // @deepseek-ai/dsh-agent, which this package does not depend on; the event
      // names are cast for the isolated build.
      const listen = serviceCtx.on.bind(serviceCtx) as unknown as (
        event: string,
        listener: (payload: { readonly agent?: AgentLike }) => undefined,
      ) => void
      listen('agent/created', (payload) => {
        if (payload.agent !== undefined) identify(payload.agent)
        return undefined
      })
      // `agent/pre-step` is a serial hook: the agent loop reads the decision this
      // chain returns, so a listener that drops `next()` crashes the turn.
      const listenStep = serviceCtx.on.bind(serviceCtx) as unknown as (
        event: string,
        listener: (payload: { readonly agent?: AgentLike }, next: () => unknown) => unknown,
      ) => void
      listenStep('agent/pre-step', (payload, next) => {
        if (payload.agent !== undefined) identify(payload.agent, true)
        return next()
      })
    }
  }

  if (typeof ctx.inject !== 'function') {
    const bound = hostServices(ctx)
    if (bound !== undefined) {
      services = bound
      register(ctx)
    }
    return
  }
  // Registration goes through the dependency lifecycle even when the services
  // already exist, so a replaced provider gets the routes back.
  ctx.inject([...SERVICE_NAMES], (serviceCtx) => {
    const bound = hostServices(serviceCtx)
    if (bound === undefined) return
    services = bound
    register(serviceCtx)
  })
}

// A `Config` export is Cordis's schema hook, so it is a Standard Schema.
export { Config, DEFAULT_CONFIG, resolveConfig } from './config.js'
