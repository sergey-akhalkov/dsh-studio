import { resolve } from 'node:path'
import { defaultGit, type GitRunner, invalidateWorktreeDigest } from '../git.js'
import {
  WorktreeIndex,
  type WorktreeIndexEntry,
  type WorktreeIndexRefreshOptions,
  type WorktreeSnapshotKeyInputs,
} from './worktree-index.js'

/**
 * Integrated review-preparation view over one incremental WorktreeIndex per
 * worktree. The canonical `worktreeDigest` in git.ts remains the digest of
 * record; this helper supplies the dirty/untracked inputs and invalidations
 * without rewalking or rehashing every file for each review.
 */

export interface PreparedReviewInputs {
  readonly root: string
  readonly index: WorktreeIndex
  readonly completeness: boolean
  readonly headOid: string | undefined
  readonly repositoryIdentity: string
  readonly worktreeIdentity: string
  /** Verified canonical index digest over tracked, dirty and untracked inputs. */
  readonly verifiedInputsDigest: string
  readonly generation: number
  /** Changed or new repository-relative paths, including rename sources. */
  readonly changedPaths: readonly string[]
  readonly changed: readonly WorktreeIndexEntry[]
  readonly snapshotKeyInputs: WorktreeSnapshotKeyInputs
}

const runnerIds = new WeakMap<GitRunner, number>()
let nextRunnerId = 1

function runnerIdOf(runGit: GitRunner): number {
  let id = runnerIds.get(runGit)
  if (id === undefined) {
    id = nextRunnerId
    nextRunnerId += 1
    runnerIds.set(runGit, id)
  }
  return id
}

const reviewInputIndexes = new Map<string, WorktreeIndex>()

/** Default period for full background reconciliation of tracked worktrees. */
export const WORKTREE_RECONCILIATION_INTERVAL_MS = 60_000

export interface WorktreeReconciliationOptions {
  readonly intervalMs?: number
  readonly signal?: AbortSignal
  readonly onError?: (error: unknown) => void
}

interface ReconciliationSubscriber {
  readonly onError?: (error: unknown) => void
  readonly signal?: AbortSignal
}

interface ReconciliationEntry {
  readonly timer: NodeJS.Timeout
  readonly controller: AbortController
  readonly worktree: string
  readonly runGit: GitRunner
  readonly subscribers: Set<ReconciliationSubscriber>
  running: boolean
  stopped: boolean
}

const reconciliationEntries = new Map<string, ReconciliationEntry>()

function indexKey(worktree: string, runGit: GitRunner): string {
  return `${worktree}\u0000${String(runnerIdOf(runGit))}`
}

/** The shared incremental index for one worktree (and Git runner). */
export function worktreeIndexFor(worktree: string, runGit: GitRunner = defaultGit): WorktreeIndex {
  const root = resolve(worktree)
  return cachedIndex(root, runGit)
}

function cachedIndex(root: string, runGit: GitRunner): WorktreeIndex {
  const key = indexKey(root, runGit)
  let index = reviewInputIndexes.get(key)
  if (index === undefined) {
    index = new WorktreeIndex(root, runGit)
    reviewInputIndexes.set(key, index)
  }
  return index
}

function isHarnessPath(path: string): boolean {
  return path.split('/').some((segment) => {
    const lowered = segment.toLowerCase()
    return lowered === '.dsh' || lowered === '.tmp' || lowered === '.tmp-workspace'
  })
}

/**
 * Refresh the shared index and report its changed/dirty inputs. `full` forces
 * re-reading every dirty/untracked entry (periodic background reconciliation).
 */
export async function prepareReviewInputs(
  worktree: string,
  runGit: GitRunner = defaultGit,
  options: WorktreeIndexRefreshOptions = {},
): Promise<PreparedReviewInputs> {
  const index = worktreeIndexFor(worktree, runGit)
  await index.refresh(options)
  const changed = [...index.dirtyEntries.values(), ...index.untrackedEntries.values()]
    .filter((entry) => !isHarnessPath(entry.path))
    .sort((left, right) => compareText(left.path, right.path))
  const changedPaths = new Set<string>()
  for (const entry of changed) {
    changedPaths.add(entry.path)
    if (entry.originalPath !== undefined && !isHarnessPath(entry.originalPath)) {
      changedPaths.add(entry.originalPath)
    }
  }
  return {
    root: index.root,
    index,
    completeness: index.completeness,
    headOid: index.headOid,
    repositoryIdentity: index.repositoryIdentity,
    worktreeIdentity: index.worktreeIdentity,
    verifiedInputsDigest: index.canonicalDigest(),
    generation: index.generation,
    changedPaths: [...changedPaths].sort(compareText),
    changed,
    snapshotKeyInputs: index.snapshotKeyInputs(),
  }
}

/**
 * Explicit watcher/tool invalidation: mark index entries for rehash and also
 * invalidate the canonical git.ts digest cache so both views verify the edit.
 */
export function invalidatePreparedReviewInputs(worktree: string, paths?: readonly string[]): void {
  const root = resolve(worktree)
  for (const index of reviewInputIndexes.values()) {
    if (index.root !== root) continue
    if (paths === undefined || paths.length === 0) index.invalidate(['.'])
    else index.invalidate(paths)
  }
  invalidateWorktreeDigest(worktree, paths)
}

/** Drop cached indexes (all worktrees, or one) without touching working trees. */
export function clearPreparedReviewInputs(worktree?: string): void {
  if (worktree === undefined) {
    reviewInputIndexes.clear()
    return
  }
  const root = resolve(worktree)
  for (const [key, index] of [...reviewInputIndexes.entries()]) {
    if (index.root === root) reviewInputIndexes.delete(key)
  }
}

/**
 * Background periodic full reconciliation: re-reads dirty/untracked inputs and
 * re-runs the Git status walk even without a watcher/tool invalidation signal.
 * Consumers sharing the same worktree/runner/period share one timer. Returns an
 * idempotent stop function; the last stop aborts an in-flight refresh.
 */
export function startWorktreeReconciliation(
  worktree: string,
  runGit: GitRunner = defaultGit,
  options: WorktreeReconciliationOptions = {},
): () => void {
  const root = resolve(worktree)
  const intervalMs = options.intervalMs ?? WORKTREE_RECONCILIATION_INTERVAL_MS
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
    throw new RangeError('worktree reconciliation interval must be a positive finite number')
  }
  const key = `${indexKey(root, runGit)}\u0000${String(intervalMs)}`
  const existing = reconciliationEntries.get(key)
  const entry: ReconciliationEntry =
    existing ??
    (() => {
      const controller = new AbortController()
      const created: ReconciliationEntry = {
        controller,
        worktree: root,
        runGit,
        subscribers: new Set(),
        running: false,
        stopped: false,
        timer: setInterval(() => {
          if (created.running || created.stopped) return
          created.running = true
          void prepareReviewInputs(root, runGit, {
            full: true,
            signal: controller.signal,
          })
            .catch((error: unknown) => {
              if (created.stopped || controller.signal.aborted) return
              for (const subscriber of [...created.subscribers]) subscriber.onError?.(error)
            })
            .finally(() => {
              created.running = false
            })
        }, intervalMs),
      }
      created.timer.unref?.()
      reconciliationEntries.set(key, created)
      return created
    })()
  const subscriber: ReconciliationSubscriber = {
    ...(options.onError === undefined ? {} : { onError: options.onError }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  }
  entry.subscribers.add(subscriber)
  let released = false
  const stop = (): void => {
    if (released) return
    released = true
    subscriber.signal?.removeEventListener('abort', stop)
    const current = reconciliationEntries.get(key)
    if (current !== entry) return
    current.subscribers.delete(subscriber)
    if (current.subscribers.size > 0) return
    current.stopped = true
    clearInterval(current.timer)
    current.controller.abort(new DOMException('worktree reconciliation stopped', 'AbortError'))
    reconciliationEntries.delete(key)
  }
  if (options.signal !== undefined) {
    if (options.signal.aborted) {
      stop()
      return stop
    }
    options.signal.addEventListener('abort', stop, { once: true })
  }
  return stop
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}
