import { createHash, randomUUID } from 'node:crypto'
import type { FileHandle } from 'node:fs/promises'
import { mkdir, open, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { CommandRunner } from './command.js'

/**
 * The run state under the automation checkout's git-ignored `.dsh/backlog/`:
 * one lease per job, the checkout lock, presentations, approvals, identities,
 * claims, publications, and run reports. Every write is atomic; a lease or lock
 * that expired is recovered, while persisted records are never silently reset.
 */

/** State directory of one checkout. */
export function stateDirectory(root: string): string {
  return join(root, '.dsh', 'backlog')
}

function recordFile(root: string, kind: string, id: string): string {
  return join(stateDirectory(root), kind, `${id}.json`)
}

/** Create the state directory and a self-ignoring `.dsh` marker; returns its path. */
export async function ensureStateDirectory(root: string): Promise<string> {
  const directory = stateDirectory(root)
  await mkdir(directory, { recursive: true })
  // shortcut: an existing `.dsh/.gitignore` is left as-is; a repository that
  // tracks files under `.dsh/` must ignore the backlog copy itself.
  try {
    await writeFile(join(root, '.dsh', '.gitignore'), '*\n', { flag: 'wx' })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
  return directory
}

async function readJsonFile<T>(file: string): Promise<T | undefined> {
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
  try {
    return JSON.parse(text) as T
  } catch {
    throw new Error(`backlog: the state file "${file}" is not valid JSON; inspect or remove it`)
  }
}

/** Write one state file atomically (temp file + rename). */
export async function writeJsonFile(file: string, value: unknown): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  await rename(temporary, file)
}

/** Create one JSON file only when it does not exist; false when it already exists. */
async function createJsonFile(file: string, value: unknown): Promise<boolean> {
  await mkdir(dirname(file), { recursive: true })
  let handle: FileHandle
  try {
    handle = await open(file, 'wx')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
    throw error
  }
  try {
    await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`, 'utf8')
  } finally {
    await handle.close()
  }
  return true
}

/** Read an ephemeral lease/lock record; a corrupt one is treated as absent (recoverable). */
async function readEphemeral<T>(file: string): Promise<T | undefined> {
  try {
    return await readJsonFile<T>(file)
  } catch {
    return undefined
  }
}

/** How long one read-check-write state operation waits for another process. */
const STATE_LOCK_TIMEOUT_MS = 10_000
/** A guard left by a dead process is dropped after this long. */
const STATE_LOCK_STALE_MS = 5_000
/** A recovery guard left by a dead process is dropped after this longer bound. */
const RECOVERY_STALE_MS = 30_000
/** A publication guard covers tracker calls, so its owner is presumed alive this long. */
const PUBLICATION_LOCK_STALE_MS = 15 * 60_000

function sleepFor(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

interface GuardInstance {
  readonly token: string
  readonly ageMs: number
}

/** The token and age of one guard file, or undefined when it is gone. */
async function readGuard(guard: string): Promise<GuardInstance | undefined> {
  let token: string
  try {
    token = (await readFile(guard, 'utf8')).trim()
  } catch {
    return undefined
  }
  let mtimeMs: number
  try {
    mtimeMs = (await stat(guard)).mtimeMs
  } catch {
    return undefined
  }
  return { token, ageMs: Date.now() - mtimeMs }
}

/** Create one guard with an owner token; false when another run already owns it. */
async function createGuard(guard: string, token: string): Promise<boolean> {
  await mkdir(dirname(guard), { recursive: true })
  let handle: FileHandle
  try {
    handle = await open(guard, 'wx')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
    throw error
  }
  try {
    await handle.writeFile(token, 'utf8')
  } finally {
    await handle.close()
  }
  return true
}

/** Remove a guard only while it still carries the token the caller created. */
async function removeOwnGuard(guard: string, token: string): Promise<void> {
  const current = await readGuard(guard)
  if (current === undefined || current.token !== token) return
  await unlink(guard).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  })
}

/**
 * Delete one stale guard instance. The caller holds the recovery guard, so no
 * other recovery deletes it at the same time, and a guard that another run
 * installed between the observation and this call is left untouched.
 */
async function removeStaleGuard(
  guard: string,
  observed: GuardInstance,
  staleMs: number = STATE_LOCK_STALE_MS,
): Promise<void> {
  const current = await readGuard(guard)
  if (current === undefined) return
  if (current.token !== observed.token) return
  if (current.ageMs <= staleMs) return
  await unlink(guard).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  })
}

/**
 * Run one read-check-write state operation exclusively. The guard file is
 * created with `wx`, so two runs can never both recover the same lease or
 * checkout lock. Recovering a stale guard is itself exclusive through a
 * recovery guard, and it re-checks the exact instance it removes; the release
 * removes only the guard instance this operation created. A long operation
 * passes a longer stale bound so its live guard is never recovered as dead.
 */
async function withStateLock<T>(
  file: string,
  action: () => Promise<T>,
  options: { readonly staleMs?: number } = {},
): Promise<T> {
  const staleMs = options.staleMs ?? STATE_LOCK_STALE_MS
  const guard = `${file}.guard`
  const recovery = `${guard}.recovery`
  const token = `${process.pid}-${randomUUID()}`
  await mkdir(dirname(guard), { recursive: true })
  const deadline = Date.now() + STATE_LOCK_TIMEOUT_MS
  for (;;) {
    if (await createGuard(guard, token)) break
    const observed = await readGuard(guard)
    if (observed === undefined) {
      // The guard disappeared between the open and the read: retry at once.
      continue
    }
    if (observed.ageMs > staleMs) {
      if (await createGuard(recovery, token)) {
        try {
          await removeStaleGuard(guard, observed, staleMs)
        } finally {
          await removeOwnGuard(recovery, token)
        }
        continue
      }
      // shortcut: a recovery guard is held across two file operations only;
      // a dead one is dropped after a much longer bound with an instance check.
      const recoverer = await readGuard(recovery)
      if (recoverer !== undefined) await removeStaleGuard(recovery, recoverer, RECOVERY_STALE_MS)
    }
    if (Date.now() >= deadline) {
      throw new Error(
        `backlog: the state operation on "${file}" stayed busy; remove "${guard}" if no run is active`,
      )
    }
    await sleepFor(5)
  }
  try {
    return await action()
  } finally {
    await removeOwnGuard(guard, token)
  }
}

export interface LeaseRecord {
  readonly job: string
  readonly runId: string
  readonly checkout: string
  readonly acquiredAt: number
  readonly expiresAt: number
}

export interface LeaseState {
  readonly active: boolean
  readonly lease: LeaseRecord
}

/** The lease path of one job. */
export function leaseFile(root: string, job: string): string {
  return recordFile(root, 'leases', job)
}

/** Acquire or refresh one job lease; a live lease of another run is refused. */
export async function acquireLease(input: {
  readonly root: string
  readonly job: string
  readonly runId: string
  readonly ttlMs: number
  readonly now?: number
}): Promise<{ readonly acquired: boolean; readonly lease: LeaseRecord }> {
  const now = input.now ?? Date.now()
  const file = leaseFile(input.root, input.job)
  const lease: LeaseRecord = {
    job: input.job,
    runId: input.runId,
    checkout: input.root,
    acquiredAt: now,
    expiresAt: now + input.ttlMs,
  }
  // The first writer wins. Under the one exclusive operation, a run that lost
  // the create re-reads the winner's record, so two simultaneous starts of an
  // expired lease can never both acquire it.
  return withStateLock(file, async () => {
    if (await createJsonFile(file, lease)) return { acquired: true, lease }
    const existing = await readEphemeral<LeaseRecord>(file)
    if (existing !== undefined && existing.runId !== input.runId && existing.expiresAt > now) {
      return { acquired: false, lease: existing }
    }
    await writeJsonFile(file, lease)
    return { acquired: true, lease }
  })
}

/** Release one job lease when this run owns it. */
export async function releaseLease(root: string, job: string, runId: string): Promise<boolean> {
  const file = leaseFile(root, job)
  return withStateLock(file, async () => {
    const lease = await readEphemeral<LeaseRecord>(file)
    if (lease === undefined || lease.runId !== runId) return false
    await unlink(file)
    return true
  })
}

/** Read a job lease and whether it is still live. */
export async function readLease(
  root: string,
  job: string,
  now: number = Date.now(),
): Promise<LeaseState | undefined> {
  const lease = await readEphemeral<LeaseRecord>(leaseFile(root, job))
  if (lease === undefined) return undefined
  return { active: lease.expiresAt > now, lease }
}

export interface LockRecord {
  readonly job: string
  readonly runId: string
  readonly checkout: string
  readonly acquiredAt: number
  readonly expiresAt: number
  readonly pid: number
}

/** The one checkout lock file. */
export function checkoutLockFile(root: string): string {
  return join(stateDirectory(root), 'checkout.lock')
}

/** The current checkout lock record, when one exists; a corrupt record reads as absent. */
export function readCheckoutLock(root: string): Promise<LockRecord | undefined> {
  return readEphemeral<LockRecord>(checkoutLockFile(root))
}

export interface LockRequest {
  readonly root: string
  readonly job: string
  readonly runId: string
  readonly git: CommandRunner
  readonly ttlMs: number
  readonly waitMs: number
  readonly pollMs?: number
  readonly expectedBranch?: string
  readonly now?: () => number
  readonly sleep?: (ms: number) => Promise<void>
  readonly signal?: AbortSignal
}

export type LockResult =
  | { readonly acquired: true; readonly branch: string; readonly lock: LockRecord }
  | {
      readonly acquired: false
      readonly reason: 'busy'
      readonly holder?: LockRecord
    }
  | {
      readonly acquired: false
      readonly reason: 'branch'
      readonly expected: string
      readonly branch: string
    }

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms)
  })

async function branchOf(request: LockRequest): Promise<string> {
  const result = await request.git.run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
    cwd: request.root,
    ...(request.signal === undefined ? {} : { signal: request.signal }),
  })
  if (result.exitCode !== 0) {
    throw new Error(
      `backlog: cannot read the automation checkout branch (exit ${String(result.exitCode)}): ${result.stderr.trim().slice(0, 300)}`,
    )
  }
  return result.stdout.trim()
}

async function tryAcquireLock(
  request: LockRequest,
  now: number,
): Promise<{ readonly created: boolean; readonly holder?: LockRecord }> {
  const file = checkoutLockFile(request.root)
  const lock: LockRecord = {
    job: request.job,
    runId: request.runId,
    checkout: request.root,
    acquiredAt: now,
    expiresAt: now + request.ttlMs,
    pid: process.pid,
  }
  return withStateLock(file, async () => {
    if (await createJsonFile(file, lock)) return { created: true }
    // Re-read inside the exclusive operation: the lock another run installed
    // after our first check is live, so its owner is never replaced.
    const existing = await readEphemeral<LockRecord>(file)
    if (existing !== undefined && existing.expiresAt > now) {
      return { created: false, holder: existing }
    }
    // An expired (or unreadable ephemeral) holder is gone by contract.
    await writeJsonFile(file, lock)
    return { created: true }
  })
}

/**
 * Acquire the one checkout lock, then read the branch it protects. A waiting
 * caller polls until its window ends; a branch mismatch releases the lock
 * instead of letting a job write on the wrong branch. The lock is advisory: it
 * covers HEAD and index work, and lane worktrees never take it.
 */
export async function acquireCheckoutLock(request: LockRequest): Promise<LockResult> {
  const now = request.now ?? Date.now
  const sleep = request.sleep ?? defaultSleep
  const pollMs = request.pollMs ?? 500
  const deadline = now() + request.waitMs
  for (;;) {
    request.signal?.throwIfAborted()
    const attempt = await tryAcquireLock(request, now())
    if (attempt.created) {
      const branch = await branchOf(request).catch(async (error: unknown) => {
        await releaseCheckoutLock(request.root, request.runId)
        throw error
      })
      if (request.expectedBranch !== undefined && branch !== request.expectedBranch) {
        await releaseCheckoutLock(request.root, request.runId)
        return { acquired: false, reason: 'branch', expected: request.expectedBranch, branch }
      }
      const lock = await readEphemeral<LockRecord>(checkoutLockFile(request.root))
      if (lock === undefined || lock.runId !== request.runId) {
        // Our lock expired and another run recovered it while the branch was
        // read; this caller must not proceed as an owner.
        return {
          acquired: false,
          reason: 'busy',
          ...(lock === undefined ? {} : { holder: lock }),
        }
      }
      return { acquired: true, branch, lock }
    }
    const remaining = deadline - now()
    if (remaining <= 0) {
      return {
        acquired: false,
        reason: 'busy',
        ...(attempt.holder === undefined ? {} : { holder: attempt.holder }),
      }
    }
    await sleep(Math.min(pollMs, remaining))
  }
}

/** Extend a held checkout lock; false when this run no longer owns it. */
export async function renewCheckoutLock(
  root: string,
  runId: string,
  ttlMs: number,
  now: number = Date.now(),
): Promise<boolean> {
  const file = checkoutLockFile(root)
  return withStateLock(file, async () => {
    const lock = await readEphemeral<LockRecord>(file)
    if (lock === undefined || lock.runId !== runId) return false
    await writeJsonFile(file, { ...lock, expiresAt: now + ttlMs })
    return true
  })
}

/** Release the checkout lock when this run owns it. */
export async function releaseCheckoutLock(root: string, runId: string): Promise<boolean> {
  const file = checkoutLockFile(root)
  return withStateLock(file, async () => {
    const lock = await readEphemeral<LockRecord>(file)
    if (lock === undefined || lock.runId !== runId) return false
    await unlink(file)
    return true
  })
}

/**
 * Renew a held checkout lock until the protected operation ends. A run that
 * lost the lock stops renewing, and a cancelled run stops at once; the timer
 * never keeps the process alive, so a crashed owner still leaves an expiring
 * lock.
 */
export function holdCheckoutLock(
  root: string,
  runId: string,
  ttlMs: number,
  now: () => number = Date.now,
  signal?: AbortSignal,
): () => void {
  const heartbeat = setInterval(
    () => {
      void renewCheckoutLock(root, runId, ttlMs, now())
        .then((owned) => {
          if (!owned) clearInterval(heartbeat)
        })
        .catch(() => undefined)
    },
    Math.max(25, Math.floor(ttlMs / 3)),
  )
  heartbeat.unref()
  const stop = (): void => {
    clearInterval(heartbeat)
    signal?.removeEventListener('abort', stop)
  }
  signal?.addEventListener('abort', stop, { once: true })
  return stop
}

/** Run one HEAD/index action while holding the checkout lock and always release it. */
export async function withCheckoutLock<T>(
  request: LockRequest,
  action: (branch: string, lock: LockRecord) => Promise<T>,
): Promise<
  | { readonly acquired: true; readonly value: T }
  | { readonly acquired: false; readonly reason: 'busy'; readonly holder?: LockRecord }
  | {
      readonly acquired: false
      readonly reason: 'branch'
      readonly expected: string
      readonly branch: string
    }
> {
  const result = await acquireCheckoutLock(request)
  if (!result.acquired) {
    return result.reason === 'branch'
      ? { acquired: false, reason: 'branch', expected: result.expected, branch: result.branch }
      : {
          acquired: false,
          reason: 'busy',
          ...(result.holder === undefined ? {} : { holder: result.holder }),
        }
  }
  // Extend the lease for the whole action: a running owner keeps the lock past
  // its ttl, while a crashed owner's lease still expires and is recovered.
  const now = request.now ?? Date.now
  const stopHeartbeat = holdCheckoutLock(request.root, request.runId, request.ttlMs, now)
  try {
    return { acquired: true, value: await action(result.branch, result.lock) }
  } finally {
    stopHeartbeat()
    await releaseCheckoutLock(request.root, request.runId)
  }
}

export interface PresentationRecord {
  readonly headSha: string
  readonly presentedAt: string
  readonly commentId?: number
}

/** Store the head a monitor presented to the owner. */
export async function writePresentation(
  root: string,
  pullRequest: number,
  record: PresentationRecord,
): Promise<void> {
  await writeJsonFile(recordFile(root, 'presentations', String(pullRequest)), record)
}

export function readPresentation(
  root: string,
  pullRequest: number,
): Promise<PresentationRecord | undefined> {
  return readJsonFile<PresentationRecord>(recordFile(root, 'presentations', String(pullRequest)))
}

export interface ApprovalRecord {
  /** The GitHub review id: the REST API numbers it, the CLI may report a string. */
  readonly reviewId: number | string
  readonly commitSha: string
  readonly approvedAt: string
}

/** Store the owner's accepted review for one pull request. */
export async function writeApproval(
  root: string,
  pullRequest: number,
  record: ApprovalRecord,
): Promise<void> {
  await writeJsonFile(recordFile(root, 'approvals', String(pullRequest)), record)
}

export function readApproval(
  root: string,
  pullRequest: number,
): Promise<ApprovalRecord | undefined> {
  return readJsonFile<ApprovalRecord>(recordFile(root, 'approvals', String(pullRequest)))
}

/** The archive commit a monitor recorded for an implementation pull request. */
export interface ArchiveRecord {
  readonly change: string
  readonly pullRequest: number
  /** The owner-approved pre-archive head the archive commit was made on. */
  readonly h1: string
  /** The archive commit the owner reviews before the merge; a base merge never rewrites it. */
  readonly h2: string
  /** The branch head awaiting the owner's approval after a base merge; `h2` stays the archive commit. */
  readonly branchHead?: string
  readonly archivedAt: string
}

/** The per-pull-request monitor record: processed reviews and one escalation. */
export interface MonitorRecord {
  /** Owner reviews already handled; a review is never processed twice. */
  readonly processedReviews?: readonly (number | string)[]
  /** When the one escalation was sent, so a stall or repeat failure escalates once. */
  readonly escalatedAt?: string
  /** Consecutive red or failed observations behind the repeated-failure escalation. */
  readonly failures?: number
  /** The newest owner remark already handled; an older remark never re-triggers. */
  readonly remarksProcessedAt?: string
  /** The archive commit state of an implementation pull request. */
  readonly archive?: ArchiveRecord
}

export function readMonitorRecord(
  root: string,
  pullRequest: number,
): Promise<MonitorRecord | undefined> {
  return readJsonFile<MonitorRecord>(recordFile(root, 'monitor', String(pullRequest)))
}

export function writeMonitorRecord(
  root: string,
  pullRequest: number,
  record: MonitorRecord,
): Promise<void> {
  return writeJsonFile(recordFile(root, 'monitor', String(pullRequest)), record)
}

export interface IdentityRecord {
  readonly appLogin: string
  readonly ownerLogin: string
  readonly monitorLogin: string
}

/**
 * The approved issues one proposal run selected. `open` only accepts issue
 * numbers this record names, so a selection that excluded an issue cannot be
 * bypassed by passing that issue to `open`.
 */
export interface SelectionRecord {
  readonly runId: string
  readonly candidates: readonly number[]
}

/** The one selection record; the checkout lock serializes proposal runs. */
export function selectionFile(root: string): string {
  return join(stateDirectory(root), 'proposal-selection.json')
}

export function readSelection(root: string): Promise<SelectionRecord | undefined> {
  return readJsonFile<SelectionRecord>(selectionFile(root))
}

export async function writeSelection(root: string, record: SelectionRecord): Promise<void> {
  await writeJsonFile(selectionFile(root), record)
}

/**
 * The pull-request create one proposal run journaled but has not confirmed yet.
 * It is written before the create and cleared after the read-back, so a retry
 * resolves the same pull request instead of creating a second one.
 */
export interface PendingProposalPublication {
  readonly change: string
  readonly branch: string
  readonly issues: readonly number[]
  /** The journal before the create, so the retry counts the publication once. */
  readonly usedBefore: readonly number[]
  readonly publishedBefore: number
  readonly startedAt: number
}

/** What one proposal run has already published; the registry cap is per run. */
export interface ProposalRunRecord {
  readonly runId: string
  /** Every issue a proposal pull request of this run already named. */
  readonly used: readonly number[]
  /** Proposal pull requests this run already opened. */
  readonly published: number
  /** An unfinished publication of this run, resolved by the next `open`. */
  readonly pending?: PendingProposalPublication
}

/**
 * The cap record of one run. A later run's selection and the one selection
 * file never erase it, so a repeated select or open still answers to what this
 * run already published.
 */
export function proposalRunFile(root: string, runId: string): string {
  return recordFile(root, 'proposal-runs', createHash('sha256').update(runId).digest('hex'))
}

export async function readProposalRun(
  root: string,
  runId: string,
): Promise<ProposalRunRecord | undefined> {
  const record = await readJsonFile<ProposalRunRecord>(proposalRunFile(root, runId))
  return record?.runId === runId ? record : undefined
}

export async function writeProposalRun(root: string, record: ProposalRunRecord): Promise<void> {
  await writeJsonFile(proposalRunFile(root, record.runId), record)
}

/** Store the identities the approval filter and read-back compare. */
export async function writeIdentity(root: string, record: IdentityRecord): Promise<void> {
  await writeJsonFile(join(stateDirectory(root), 'identity.json'), record)
}

export function readIdentity(root: string): Promise<IdentityRecord | undefined> {
  return readJsonFile<IdentityRecord>(join(stateDirectory(root), 'identity.json'))
}

export interface BatchRecord {
  readonly id: string
  readonly runId: string
  readonly changes: readonly string[]
  readonly lanes: readonly string[]
  readonly startedAt: string
  readonly updatedAt: string
}

/** The scheduled tasks one main checkout owns, keyed by registry job id. */
export interface TaskBinding {
  readonly checkout: string
  readonly jobs: Readonly<Record<string, string>>
}

/** The persisted task binding of the main checkout that ran bootstrap or sync. */
export function taskBindingFile(root: string): string {
  return join(stateDirectory(root), 'tasks.json')
}

export function readTaskBinding(root: string): Promise<TaskBinding | undefined> {
  return readJsonFile<TaskBinding>(taskBindingFile(root))
}

export async function writeTaskBinding(root: string, binding: TaskBinding): Promise<void> {
  await writeJsonFile(taskBindingFile(root), binding)
}

/** Store one batch journal entry. */
export async function writeBatch(root: string, record: BatchRecord): Promise<void> {
  await writeJsonFile(recordFile(root, 'batches', record.id), record)
}

export function readBatch(root: string, id: string): Promise<BatchRecord | undefined> {
  return readJsonFile<BatchRecord>(recordFile(root, 'batches', id))
}

export interface ClaimRecord {
  readonly change: string
  readonly ref: string
  readonly sha: string
  readonly runId: string
  readonly acquiredAt: number
  readonly expiresAt: number
  /** Set after the GitHub Create Reference response was read back. */
  readonly refSha?: string
}

/** Record a claim before its Create Reference call. */
export async function writeClaimRecord(root: string, record: ClaimRecord): Promise<void> {
  await writeJsonFile(recordFile(root, 'claims', record.change), record)
}

export function readClaimRecord(root: string, change: string): Promise<ClaimRecord | undefined> {
  return readJsonFile<ClaimRecord>(recordFile(root, 'claims', change))
}

/** Every persisted claim record, for the read-only owner board. */
export async function listClaimRecords(root: string): Promise<ClaimRecord[]> {
  let names: string[]
  try {
    names = await readdir(join(stateDirectory(root), 'claims'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  const records: ClaimRecord[] = []
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    const record = await readJsonFile<ClaimRecord>(join(stateDirectory(root), 'claims', name))
    if (record !== undefined) records.push(record)
  }
  return records
}

/** Remove a released claim record. */
export async function clearClaimRecord(root: string, change: string): Promise<void> {
  await unlink(recordFile(root, 'claims', change)).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  })
}

/** One create that reached the tracker but whose read-back has not confirmed it yet. */
export interface PendingPublication {
  readonly runId: string
  readonly occurrence: string
  readonly startedAt: string
  /**
   * The primary label the create used, the first entry of `labels`. A retry
   * searches that label, so a note whose label differs from the current one is
   * never mistaken for proof of absence. Absent on an older note.
   */
  readonly label?: string
  /**
   * The issue number the create returned, saved before its read-back. A retry
   * reconciles that issue even when the issue lost the label the search uses.
   */
  readonly issue?: number
  /**
   * The exact title and labels the create sent. A retry confirms that create
   * with its own expected values, never with the new event's. Absent on an
   * older note.
   */
  readonly title?: string
  readonly labels?: readonly string[]
}

/**
 * One occurrence comment journaled before it was sent. It stays until a later
 * read or write confirms the comment, the issue state, and the labels, so an
 * uncertain update is never silently forgotten.
 */
export interface PendingEvent {
  readonly fingerprint: string
  readonly occurrence: string
  readonly startedAt: string
  /**
   * The exact labels the update required. A later read confirms the event only
   * when every one is present; absent on an older note, which no other event's
   * read may confirm.
   */
  readonly labels?: readonly string[]
}

export interface PublicationFinding {
  readonly issue: number
  readonly lastOccurrence: string
  readonly updatedAt: string
  /** Every confirmed event id; absent on a record written before the field existed. */
  readonly occurrences?: readonly string[]
}

/** What one job has already published, keyed by the stable finding fingerprint. */
export interface PublicationRecord {
  readonly findings: Record<string, PublicationFinding>
  readonly runs: Record<string, number>
  /** An unfinished create per fingerprint; recovered on the retry that finds its issue. */
  readonly pending?: Readonly<Record<string, PendingPublication>>
  /** Occurrence comments journaled before they were sent, until their read-back confirms them. */
  readonly pendingEvents?: readonly PendingEvent[]
}

const EMPTY_PUBLICATION: PublicationRecord = { findings: {}, runs: {} }

/** The one publication record file of a job; also the state lock that serializes its writes. */
export function publicationFile(root: string, job: string): string {
  return recordFile(root, 'publications', job)
}

export function readPublication(root: string, job: string): Promise<PublicationRecord | undefined> {
  return readJsonFile<PublicationRecord>(publicationFile(root, job))
}

/**
 * Run one job's publication exclusively: from reading its record through
 * confirming the tracker write and saving the result, no second publication of
 * the same job can read or overwrite the record in between.
 */
export function withPublicationLock<T>(
  root: string,
  job: string,
  action: () => Promise<T>,
): Promise<T> {
  // A publication holds the record across its tracker reads and writes, so its
  // live guard must outlive a slow command and never be recovered as dead.
  // shortcut: a crashed publisher blocks its job for this bound; upgrade to a
  // guard heartbeat if a run can legitimately outlive it.
  return withStateLock(publicationFile(root, job), action, {
    staleMs: PUBLICATION_LOCK_STALE_MS,
  })
}

/** Update one job's publication record atomically. */
export async function writePublication(
  root: string,
  job: string,
  record: PublicationRecord,
): Promise<void> {
  await writeJsonFile(publicationFile(root, job), record)
}

export function emptyPublication(): PublicationRecord {
  return { findings: { ...EMPTY_PUBLICATION.findings }, runs: { ...EMPTY_PUBLICATION.runs } }
}

export interface RunReport {
  readonly runId: string
  readonly job: string
  readonly startedAt: string
  readonly finishedAt?: string
  readonly outcome?: string
  readonly summary?: string
  readonly overflow?: readonly string[]
}

/** Store one job run report. */
export async function writeRunReport(root: string, report: RunReport): Promise<void> {
  await writeJsonFile(recordFile(root, 'runs', report.runId), report)
}

export function readRunReport(root: string, runId: string): Promise<RunReport | undefined> {
  return readJsonFile<RunReport>(recordFile(root, 'runs', runId))
}
