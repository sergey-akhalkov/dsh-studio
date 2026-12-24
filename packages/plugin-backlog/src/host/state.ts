import { createHash, randomUUID } from 'node:crypto'
import type { FileHandle } from 'node:fs/promises'
import { mkdir, open, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { readCheckoutHead } from './checkout.js'
import type { CommandRunner } from './command.js'

/**
 * The run state under the automation checkout's git-ignored `.dsh/backlog/`:
 * one lease per job, the checkout lock, presentations, approvals, identities,
 * claims, publications, the durable journal, issue dispatches, and run reports.
 * Every write is atomic; a lease, dispatch, or lock that expired is recovered,
 * while persisted records are never silently reset.
 *
 * A record's stable owner is the (job, runId) pair; every acquisition mints a
 * fresh `attempt` beside it, so a late release or renewal of an earlier attempt
 * never touches the record a newer acquisition installed.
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

/**
 * Compare-and-set one JSON state file under its exclusive state lock. The
 * expected value's own fields must equal the stored document (passing
 * `{ owner, attempt }` checks just that token; `undefined` requires absence).
 * Writes atomically only on a match and reports whether it wrote.
 */
export async function compareAndSwapJsonFile<T>(
  file: string,
  expected: unknown,
  next: T,
): Promise<boolean> {
  return withStateLock(file, async () => {
    const current = await readJsonFile<unknown>(file)
    if (expected === undefined) {
      if (current !== undefined) return false
    } else if (current === undefined) {
      return false
    } else if (typeof expected === 'object' && expected !== null && !Array.isArray(expected)) {
      const currentRecord = current as Record<string, unknown>
      for (const [key, value] of Object.entries(expected as Record<string, unknown>)) {
        if (JSON.stringify(currentRecord[key]) !== JSON.stringify(value)) return false
      }
    } else if (JSON.stringify(current) !== JSON.stringify(expected)) {
      return false
    }
    await writeJsonFile(file, next)
    return true
  })
}

/** Write one state file atomically (temp file + rename). */
export async function writeJsonFile(file: string, value: unknown): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rename(temporary, file)
      return
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (attempt >= 9 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) {
        await unlink(temporary).catch(() => undefined)
        throw error
      }
      // Windows can briefly refuse rename over a file another handle is reading.
      await new Promise((resolve) => setTimeout(resolve, 10 * (attempt + 1)))
    }
  }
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
    const code = (error as NodeJS.ErrnoException).code
    // Windows may report contention on a lock file created or deleted by a
    // competing writer as EPERM/EACCES instead of EEXIST; retry as busy.
    if (code === 'EEXIST' || code === 'EPERM' || code === 'EACCES') return false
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
export async function withStateLock<T>(
  file: string,
  action: () => Promise<T>,
  options: { readonly staleMs?: number; readonly waitMs?: number } = {},
): Promise<T> {
  const staleMs = options.staleMs ?? STATE_LOCK_STALE_MS
  const waitMs = options.waitMs ?? STATE_LOCK_TIMEOUT_MS
  const guard = `${file}.guard`
  const recovery = `${guard}.recovery`
  const token = `${process.pid}-${randomUUID()}`
  await mkdir(dirname(guard), { recursive: true })
  const deadline = Date.now() + waitMs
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

/** The ownership pair one fact or record belongs to. */
export interface Owner {
  readonly job: string
  readonly runId: string
}

export interface LeaseRecord {
  readonly job: string
  readonly runId: string
  readonly checkout: string
  /** Minted on every acquisition; a release names the exact attempt it owns. */
  readonly attempt: string
  readonly acquiredAt: number
  readonly expiresAt: number
}

export interface LeaseState {
  readonly active: boolean
  readonly lease: LeaseRecord
}

/** The full identity one lease fact carries into the journal. */
function leaseJournalData(lease: LeaseRecord): Record<string, JournalValue> {
  return {
    job: lease.job,
    runId: lease.runId,
    checkout: lease.checkout,
    attempt: lease.attempt,
    acquiredAt: lease.acquiredAt,
    expiresAt: lease.expiresAt,
  }
}

function leaseOwner(lease: LeaseRecord): Owner {
  return { job: lease.job, runId: lease.runId }
}

/** Persist an expired lease's full identity before anything replaces it. */
async function journalExpiredLease(root: string, lease: LeaseRecord): Promise<void> {
  await appendJournalEntry(root, {
    kind: 'lease',
    key: `${lease.job}/${lease.runId}`,
    phase: 'expired',
    runId: lease.runId,
    owner: leaseOwner(lease),
    attempt: lease.attempt,
    data: leaseJournalData(lease),
  })
}

/** The lease path of one job. */
export function leaseFile(root: string, job: string): string {
  return recordFile(root, 'leases', job)
}

/** Journal the granted lease and answer the acquisition. */
async function grantLease(
  root: string,
  lease: LeaseRecord,
): Promise<{ readonly acquired: true; readonly lease: LeaseRecord }> {
  await appendJournalEntry(root, {
    kind: 'lease',
    key: `${lease.job}/${lease.runId}`,
    phase: 'confirmed',
    runId: lease.runId,
    owner: leaseOwner(lease),
    attempt: lease.attempt,
    data: leaseJournalData(lease),
  })
  return { acquired: true, lease }
}

/**
 * Acquire or refresh one job lease; a live lease of another run is refused. An
 * expired lease is never replaced before its full identity is journaled and its
 * expiration is reconciled, so a dead run's unfinished claims are checked first.
 */
export async function acquireLease(input: {
  readonly root: string
  readonly job: string
  readonly runId: string
  readonly ttlMs: number
  readonly now?: () => number
}): Promise<{
  readonly acquired: boolean
  readonly lease: LeaseRecord
  /** Set when the expired previous attempt still waits for reconciliation. */
  readonly expired?: boolean
}> {
  const clock = input.now ?? Date.now
  const startedAt = clock()
  const file = leaseFile(input.root, input.job)
  const lease: LeaseRecord = {
    job: input.job,
    runId: input.runId,
    checkout: input.root,
    attempt: randomUUID(),
    acquiredAt: startedAt,
    expiresAt: startedAt + input.ttlMs,
  }
  // The first writer wins. Under the one exclusive operation, a run that lost
  // the create re-reads the winner's record, so two simultaneous starts of an
  // expired lease can never both acquire it.
  return withStateLock(file, async () => {
    if (await createJsonFile(file, lease)) return grantLease(input.root, lease)
    // A corrupt or vanished record is an ambiguous result: fail closed instead
    // of granting ownership over a record this run cannot read.
    const raw = await readJsonFile<unknown>(file)
    if (raw === undefined) {
      throw new Error(
        `backlog: the lease record "${file}" vanished while it was acquired; inspect it`,
      )
    }
    // A record written before attempts existed is read with its legacy attempt,
    // not refused: its expiry is journaled and reconciled like a current one.
    const stored = leaseRecord(raw)
    if (stored === undefined) {
      throw new Error(`backlog: the lease record "${file}" is unreadable; inspect or remove it`)
    }
    // Read the clock again after the state lock and the record read: a lease
    // that ran out during either must not be treated as live.
    const now = clock()
    if (stored.expiresAt > now && (stored.job !== input.job || stored.runId !== input.runId)) {
      return { acquired: false, lease: stored }
    }
    // An expired record is persisted with its full identity before its slot is
    // replaced, so a restart still reconciles the run it belonged to. Until
    // that reconciliation an expired lease authorizes no dependent work.
    if (stored.expiresAt <= now) {
      await journalExpiredLease(input.root, stored)
      if (!(await leaseReconciled(input.root, stored))) {
        return { acquired: false, lease: stored, expired: true }
      }
    }
    await writeJsonFile(file, lease)
    return grantLease(input.root, lease)
  })
}

/** Whether the journal records this exact lease attempt's expiry as reconciled. */
async function leaseReconciled(root: string, lease: LeaseRecord): Promise<boolean> {
  const journal = await readJournal(root)
  return (
    journal?.entries.some(
      (entry) =>
        entry.kind === 'lease' &&
        entry.phase === 'consumed' &&
        entry.key === `${lease.job}/${lease.runId}` &&
        (entry.owner?.job ?? '') === lease.job &&
        (entry.owner?.runId ?? entry.runId ?? '') === lease.runId &&
        (entry.attempt ?? '') === lease.attempt,
    ) === true
  )
}

/**
 * Release one job lease when this exact attempt owns it. An expired lease is
 * released only after its expiration was reconciled, so a late release never
 * drops the unfinished work its identity records.
 */
export async function releaseLease(
  root: string,
  job: string,
  runId: string,
  attempt: string,
  now: () => number = Date.now,
): Promise<boolean> {
  const file = leaseFile(root, job)
  return withStateLock(file, async () => {
    const lease = leaseRecord(await readEphemeral<unknown>(file))
    if (lease === undefined) return false
    if (lease.job !== job || lease.runId !== runId || lease.attempt !== attempt) return false
    if (lease.expiresAt <= now() && !(await leaseReconciled(root, lease))) return false
    await unlink(file)
    await appendJournalEntry(root, {
      kind: 'lease',
      key: `${job}/${runId}`,
      phase: 'released',
      runId,
      owner: leaseOwner(lease),
      attempt: lease.attempt,
      data: leaseJournalData(lease),
    })
    return true
  })
}

/** Read a job lease and whether it is still live. */
export async function readLease(
  root: string,
  job: string,
  now: () => number = Date.now,
): Promise<LeaseState | undefined> {
  const lease = leaseRecord(await readEphemeral<unknown>(leaseFile(root, job)))
  if (lease === undefined) return undefined
  return { active: lease.expiresAt > now(), lease }
}

export interface LockRecord {
  readonly job: string
  readonly runId: string
  readonly checkout: string
  /** Minted on every acquisition; a renewal or release names the exact attempt. */
  readonly attempt: string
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
  /** The revision the caller selected; a checkout another session moved is refused. */
  readonly expectedRevision?: string
  readonly now?: () => number
  readonly sleep?: (ms: number) => Promise<void>
  readonly signal?: AbortSignal
}

export type LockResult =
  | {
      readonly acquired: true
      readonly branch: string
      readonly revision?: string
      readonly lock: LockRecord
    }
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
  | {
      readonly acquired: false
      readonly reason: 'revision'
      readonly expected: string
      readonly revision: string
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

/** Whether a lock record belongs to this exact (job, runId, attempt) owner. */
function ownsLock(
  lock: LockRecord,
  job: string | undefined,
  runId: string,
  attempt?: string,
): boolean {
  return (
    lock.runId === runId &&
    (job === undefined || lock.job === job) &&
    (attempt === undefined || lock.attempt === attempt)
  )
}

async function tryAcquireLock(
  request: LockRequest,
  clock: () => number,
): Promise<
  | { readonly created: true; readonly lock: LockRecord }
  | { readonly created: false; readonly holder?: LockRecord }
> {
  const file = checkoutLockFile(request.root)
  const lock: LockRecord = {
    job: request.job,
    runId: request.runId,
    checkout: request.root,
    attempt: randomUUID(),
    acquiredAt: clock(),
    expiresAt: clock() + request.ttlMs,
    pid: process.pid,
  }
  return withStateLock(file, async () => {
    if (await createJsonFile(file, lock)) return { created: true, lock }
    // Re-read inside the exclusive operation: the lock another run installed
    // after our first check is live, so its owner is never replaced.
    const existing = await readEphemeral<LockRecord>(file)
    const now = clock()
    // A live lock of another run is refused; this run refreshes its own, so a
    // restarted Host resumes without waiting for its lease to expire. A same-run
    // refresh installs a new attempt, so the previous attempt can never renew
    // or release it.
    if (
      existing !== undefined &&
      existing.expiresAt > now &&
      !ownsLock(existing, request.job, request.runId)
    ) {
      return { created: false, holder: existing }
    }
    // An expired (or unreadable ephemeral) holder is gone by contract.
    await writeJsonFile(file, lock)
    return { created: true, lock }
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
    const attempt = await tryAcquireLock(request, now)
    if (attempt.created) {
      // A resumed operation verifies the branch and the revision it selected:
      // waiting for the owner released the lock, so another session may have
      // moved the shared checkout. The read pays for the revision only when the
      // caller asks to verify one.
      let branch: string
      let revision: string | undefined
      if (request.expectedRevision === undefined) {
        branch = await branchOf(request).catch(async (error: unknown) => {
          await releaseCheckoutLock(request.root, request.runId, request.job, attempt.lock.attempt)
          throw error
        })
      } else {
        const head = await readCheckoutHead({
          root: request.root,
          git: request.git,
          ...(request.signal === undefined ? {} : { signal: request.signal }),
        }).catch(async (error: unknown) => {
          await releaseCheckoutLock(request.root, request.runId, request.job, attempt.lock.attempt)
          throw error
        })
        branch = head.branch
        revision = head.revision
      }
      if (request.expectedBranch !== undefined && branch !== request.expectedBranch) {
        await releaseCheckoutLock(request.root, request.runId, request.job, attempt.lock.attempt)
        return { acquired: false, reason: 'branch', expected: request.expectedBranch, branch }
      }
      if (request.expectedRevision !== undefined && revision !== request.expectedRevision) {
        await releaseCheckoutLock(request.root, request.runId, request.job, attempt.lock.attempt)
        return {
          acquired: false,
          reason: 'revision',
          expected: request.expectedRevision,
          revision: revision ?? '',
        }
      }
      // The HEAD reads are slow: re-read the lock after them and refuse when it
      // is no longer this exact (job, runId) owner's or has expired, so a
      // protected action never starts on a lock that is already gone.
      const lock = await readEphemeral<LockRecord>(checkoutLockFile(request.root))
      if (
        lock === undefined ||
        !ownsLock(lock, request.job, request.runId, attempt.lock.attempt) ||
        lock.expiresAt <= now()
      ) {
        return {
          acquired: false,
          reason: 'busy',
          ...(lock === undefined ? {} : { holder: lock }),
        }
      }
      return {
        acquired: true,
        branch,
        ...(revision === undefined ? {} : { revision }),
        lock,
      }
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

/**
 * Extend a held checkout lock. False when the record is missing, belongs to
 * another (job, runId, attempt), or already expired: only a new acquisition
 * may grant an expired lock, never a renewal.
 */
export async function renewCheckoutLock(
  root: string,
  runId: string,
  job: string,
  attempt: string,
  ttlMs: number,
  now: () => number = Date.now,
): Promise<boolean> {
  const file = checkoutLockFile(root)
  return withStateLock(file, async () => {
    const lock = await readEphemeral<LockRecord>(file)
    if (lock === undefined || !ownsLock(lock, job, runId, attempt)) return false
    const at = now()
    if (lock.expiresAt <= at) return false
    await writeJsonFile(file, { ...lock, expiresAt: at + ttlMs })
    return true
  })
}

/**
 * Release the checkout lock when this exact attempt owns it. A late release
 * from an earlier attempt never removes the record a newer attempt installed.
 */
export async function releaseCheckoutLock(
  root: string,
  runId: string,
  job: string,
  attempt: string,
): Promise<boolean> {
  const file = checkoutLockFile(root)
  return withStateLock(file, async () => {
    const lock = await readEphemeral<LockRecord>(file)
    if (lock === undefined || !ownsLock(lock, job, runId, attempt)) return false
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
  job: string,
  attempt: string,
  ttlMs: number,
  now: () => number = Date.now,
  signal?: AbortSignal,
): () => void {
  const heartbeat = setInterval(
    () => {
      void renewCheckoutLock(root, runId, job, attempt, ttlMs, now)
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
  | {
      readonly acquired: false
      readonly reason: 'revision'
      readonly expected: string
      readonly revision: string
      /** Absent: the mismatch released the lock before any action ran. */
      readonly holder?: LockRecord
    }
> {
  const result = await acquireCheckoutLock(request)
  if (!result.acquired) {
    if (result.reason === 'branch') {
      return { acquired: false, reason: 'branch', expected: result.expected, branch: result.branch }
    }
    if (result.reason === 'revision') {
      return {
        acquired: false,
        reason: 'revision',
        expected: result.expected,
        revision: result.revision,
      }
    }
    return {
      acquired: false,
      reason: 'busy',
      ...(result.holder === undefined ? {} : { holder: result.holder }),
    }
  }
  // Extend the lease for the whole action: a running owner keeps the lock past
  // its ttl, while a crashed owner's lease still expires and is recovered.
  const now = request.now ?? Date.now
  const stopHeartbeat = holdCheckoutLock(
    request.root,
    request.runId,
    request.job,
    result.lock.attempt,
    request.ttlMs,
    now,
  )
  try {
    return { acquired: true, value: await action(result.branch, result.lock) }
  } finally {
    stopHeartbeat()
    await releaseCheckoutLock(request.root, request.runId, request.job, result.lock.attempt)
  }
}

/** What one run's lock verification found. */
export type LockOwnership =
  | {
      readonly owned: true
      readonly lock: LockRecord
      readonly branch?: string
      readonly revision?: string
    }
  | {
      readonly owned: false
      readonly reason: 'missing' | 'foreign' | 'expired' | 'branch' | 'revision'
      readonly holder?: LockRecord
      readonly expected?: string
      readonly actual?: string
    }

export interface LockVerifyRequest {
  readonly root: string
  /** The checkout whose branch and revision are checked; defaults to the root. */
  readonly checkout?: string
  readonly runId: string
  /** The job that acquired the lock; omitted, the run id alone names the owner. */
  readonly job?: string
  /** The attempt this caller acquired; omitted, any live attempt of the run owns it. */
  readonly attempt?: string
  readonly git: CommandRunner
  readonly expectedBranch?: string
  readonly expectedRevision?: string
  /** A clock read again after the slow HEAD read. */
  readonly now?: () => number
  readonly signal?: AbortSignal
}

/**
 * Verify a run still owns the checkout lock before a dependent operation, and
 * optionally that HEAD is on the branch and revision it selected. A run that
 * lost the lock stops before it changes the checkout or publishes its result.
 */
export async function verifyCheckoutLock(request: LockVerifyRequest): Promise<LockOwnership> {
  const clock = request.now ?? Date.now
  const lock = await readCheckoutLock(request.root)
  if (lock === undefined) return { owned: false, reason: 'missing' }
  if (!ownsLock(lock, request.job, request.runId, request.attempt)) {
    return { owned: false, reason: 'foreign', holder: lock }
  }
  if (lock.expiresAt <= clock()) {
    return { owned: false, reason: 'expired', holder: lock }
  }
  if (request.expectedBranch === undefined && request.expectedRevision === undefined) {
    return { owned: true, lock }
  }
  const head = await readCheckoutHead({
    root: request.checkout ?? request.root,
    git: request.git,
    ...(request.signal === undefined ? {} : { signal: request.signal }),
  })
  // The HEAD reads can outlast the ttl and another run may have recovered the
  // lock inside them: re-read the record and its owner against fresh time
  // before claiming the protected action is still ours.
  const current = await readCheckoutLock(request.root)
  if (current === undefined) return { owned: false, reason: 'missing' }
  if (!ownsLock(current, request.job, request.runId, request.attempt)) {
    return { owned: false, reason: 'foreign', holder: current }
  }
  if (current.expiresAt <= clock()) {
    return { owned: false, reason: 'expired', holder: current }
  }
  if (request.expectedBranch !== undefined && head.branch !== request.expectedBranch) {
    return {
      owned: false,
      reason: 'branch',
      holder: current,
      expected: request.expectedBranch,
      actual: head.branch,
    }
  }
  if (request.expectedRevision !== undefined && head.revision !== request.expectedRevision) {
    return {
      owned: false,
      reason: 'revision',
      holder: current,
      expected: request.expectedRevision,
      actual: head.revision,
    }
  }
  return { owned: true, lock: current, branch: head.branch, revision: head.revision }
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
  /** The GraphQL review node id of the same review, when both are known. */
  readonly nodeId?: string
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
  /** Legacy recorded successor; `h2` is the only archive head a merge may accept. */
  readonly branchHead?: string
  readonly archivedAt: string
  /** The owner's standing H1 review identity retained across the archive cycle. */
  readonly reviewId?: number | string
  /** The H1 adoption receipt digest retained across the archive cycle. */
  readonly digest?: string
  /** Set once owner feedback interrupts the archive cycle; only restoration clears it. */
  readonly interruptedAt?: string
  readonly interruption?: string
  /** Set once the monitor verified the archive-only H1 successor and its plan receipt. */
  readonly verified?: true
  readonly planDigest?: string
  readonly archivePath?: string
}

/** The per-pull-request monitor record: processed reviews and one escalation. */
export interface MonitorRecord {
  /** Owner reviews already handled; a review is never processed twice. */
  readonly processedReviews?: readonly (number | string)[]
  /** Legacy single-escalation timestamp; conflict evidence is keyed by conflictEscalation. */
  readonly escalatedAt?: string
  /** The conflict pair whose escalation was sent; untouched by CI result changes. */
  readonly conflictEscalation?: {
    readonly baseHead: string
    readonly branchHead: string
  }
  /** When the repeated check-failure notification was sent; cleared on green recovery. */
  readonly checkNotificationAt?: string
  /** When the owner-review stall notification was sent; cleared by a new presentation. */
  readonly stallEscalatedAt?: string
  /** Consecutive red or failed observations behind the repeated-failure escalation. */
  readonly failures?: number
  /** The newest owner remark already handled; an older remark never re-triggers. */
  readonly remarksProcessedAt?: string
  /** Processed owner remark revisions by GitHub event identity. */
  readonly processedRemarks?: Readonly<Record<string, string>>
  /** The check attempt identity of the last counted failed attempt. */
  readonly failureKey?: string
  /** When a tracked pull request was confirmed merged by reconciliation. */
  readonly mergedAt?: string
  /** When a tracked pull request was confirmed closed without merging. */
  readonly closedAt?: string
  /** Issue transitions completed for a tracked merged pull request. */
  readonly completedIssueTransitions?: readonly number[]
  /** The archive commit state of an implementation pull request. */
  readonly archive?: ArchiveRecord
  /** When the merge itself was confirmed; issue label transitions settle separately. */
  readonly mergeConfirmedAt?: string
  readonly mergeSha?: string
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

/** All tracked per-pull-request monitor records, ordered by pull request number. */
export async function listMonitorRecords(
  root: string,
): Promise<readonly { readonly pullRequest: number; readonly record: MonitorRecord }[]> {
  let names: string[]
  try {
    names = await readdir(join(stateDirectory(root), 'monitor'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  const records: Array<{ readonly pullRequest: number; readonly record: MonitorRecord }> = []
  for (const name of names.sort()) {
    if (!name.endsWith('.json')) continue
    const pullRequest = Number(name.slice(0, -5))
    if (!Number.isSafeInteger(pullRequest) || pullRequest <= 0) continue
    const record = await readJsonFile<MonitorRecord>(join(stateDirectory(root), 'monitor', name))
    if (record !== undefined) records.push({ pullRequest, record })
  }
  return records.sort((left, right) => left.pullRequest - right.pullRequest)
}

export interface IdentityRecord {
  readonly appLogin: string
  readonly appAccountId?: number | string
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
  /** Explicit owner-request stage per issue, recorded with the selection. */
  readonly requests?: Readonly<Record<string, string>>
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
  /** The main checkout whose registry and evidence the scheduled jobs are bound to. */
  readonly mainRoot?: string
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
  /** Minted on every claim grant; a takeover installs a new attempt. */
  readonly attempt: string
  readonly acquiredAt: number
  readonly expiresAt: number
  /** The lease duration renewed while the owner still holds the claim. */
  readonly ttlMs?: number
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

/**
 * Remove a released claim record only while it is still the exact (run, attempt)
 * observed. A late clear from an earlier attempt never removes a newer record.
 */
export async function clearClaimRecord(
  root: string,
  change: string,
  runId: string,
  attempt: string,
): Promise<boolean> {
  const record = await readClaimRecord(root, change)
  if (record === undefined || record.runId !== runId || record.attempt !== attempt) return false
  await unlink(recordFile(root, 'claims', change)).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  })
  return true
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
    // A concurrent observer waits through the same slow-search/create bound
    // before re-reading the marker, so deduplication stays serialized.
    waitMs: PUBLICATION_LOCK_STALE_MS,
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

/**
 * The durable Host journal: one append-only record of what a run attempted,
 * confirmed, and published. Recovery and reconciliation read these facts
 * instead of inferring state from the shape of the resources; the review
 * engine's own records stay authoritative for verdicts.
 */

/** The journal's record version; an unknown or malformed version fails closed. */
export const JOURNAL_VERSION = 1

/** The fact kinds the journal retains. */
export type JournalKind =
  | 'reservation'
  | 'delivery'
  | 'participation'
  | 'publication'
  | 'claim'
  | 'batch'
  | 'assignment'
  | 'review'
  | 'archive'
  | 'merge'
  | 'release'
  | 'incident'
  | 'lease'
  | 'dispatch'

/** Where one fact sits on the attempted -> confirmed -> published spine. */
export type JournalPhase =
  | 'attempted'
  | 'confirmed'
  | 'published'
  | 'consumed'
  | 'released'
  | 'expired'
  | 'refused'

/** One JSON value a fact may carry. */
export type JournalValue =
  | string
  | number
  | boolean
  | null
  | readonly JournalValue[]
  | { readonly [key: string]: JournalValue }

/**
 * One recorded fact. Its kind, key, phase, owner pair, and attempt are its
 * dedup identity: a re-delivery under the same stable key with a new attempt is
 * a new fact, while `owner` and `attempt` stay absent on entries written before
 * they existed.
 */
export interface JournalEntry {
  readonly seq: number
  readonly at: string
  readonly kind: JournalKind
  readonly key: string
  readonly phase: JournalPhase
  readonly runId?: string
  readonly issue?: number
  readonly change?: string
  readonly owner?: Owner
  readonly attempt?: string
  readonly data?: Readonly<Record<string, JournalValue>>
}

/** The one journal document; its version is checked before any entry is used. */
export interface JournalRecord {
  readonly version: number
  readonly entries: readonly JournalEntry[]
}

/** The fields a caller supplies; the journal stamps the sequence and time. */
export interface JournalInput {
  readonly kind: JournalKind
  readonly key: string
  readonly phase: JournalPhase
  readonly runId?: string
  readonly issue?: number
  readonly change?: string
  readonly owner?: Owner
  readonly attempt?: string
  readonly data?: Readonly<Record<string, JournalValue>>
  /** The time the fact happened; defaults to now. */
  readonly at?: string
}

export type JournalAppend =
  | { readonly appended: true; readonly entry: JournalEntry }
  | { readonly appended: false; readonly entry: JournalEntry }

const JOURNAL_KINDS: ReadonlySet<string> = new Set<JournalKind>([
  'reservation',
  'delivery',
  'participation',
  'publication',
  'claim',
  'batch',
  'assignment',
  'review',
  'archive',
  'merge',
  'release',
  'incident',
  'lease',
  'dispatch',
])

const JOURNAL_PHASES: ReadonlySet<string> = new Set<JournalPhase>([
  'attempted',
  'confirmed',
  'published',
  'consumed',
  'released',
  'expired',
  'refused',
])

const JOURNAL_FILE_KEYS: ReadonlySet<string> = new Set(['version', 'entries'])
const JOURNAL_ENTRY_KEYS: ReadonlySet<string> = new Set([
  'seq',
  'at',
  'kind',
  'key',
  'phase',
  'runId',
  'issue',
  'change',
  'owner',
  'attempt',
  'data',
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The path of the one journal under the automation checkout's state. */
export function journalFile(root: string): string {
  return join(stateDirectory(root), 'journal.json')
}

/** The first reason one owner pair is unusable, or undefined when it is valid. */
function journalOwnerError(owner: unknown, label: string): string | undefined {
  if (!isRecord(owner)) return `${label} owner is not an object`
  for (const key of Object.keys(owner)) {
    if (key !== 'job' && key !== 'runId') return `${label} owner has the unknown field "${key}"`
  }
  if (typeof owner.job !== 'string' || owner.job.trim() === '') {
    return `${label} owner job is not a non-empty string`
  }
  if (typeof owner.runId !== 'string' || owner.runId.trim() === '') {
    return `${label} owner run id is not a non-empty string`
  }
  return undefined
}

/** The first reason one journal entry is unusable, or undefined when it is valid. */
function journalEntryError(value: unknown, previousSeq: number): string | undefined {
  if (!isRecord(value)) return 'a journal entry is not a JSON object'
  for (const key of Object.keys(value)) {
    if (!JOURNAL_ENTRY_KEYS.has(key)) return `a journal entry has the unknown field "${key}"`
  }
  if (
    typeof value.seq !== 'number' ||
    !Number.isSafeInteger(value.seq) ||
    value.seq <= previousSeq
  ) {
    return 'the journal entry sequences are not strictly increasing'
  }
  if (typeof value.at !== 'string' || Number.isNaN(Date.parse(value.at))) {
    return 'a journal entry time is not an ISO date'
  }
  if (typeof value.kind !== 'string' || !JOURNAL_KINDS.has(value.kind)) {
    return `the journal entry kind "${String(value.kind)}" is unknown`
  }
  if (typeof value.key !== 'string' || value.key.trim() === '')
    return 'a journal entry key is empty'
  if (typeof value.phase !== 'string' || !JOURNAL_PHASES.has(value.phase)) {
    return `the journal entry phase "${String(value.phase)}" is unknown`
  }
  if (value.runId !== undefined && (typeof value.runId !== 'string' || value.runId.trim() === '')) {
    return 'a journal entry run id is not a non-empty string'
  }
  if (
    value.issue !== undefined &&
    (typeof value.issue !== 'number' || !Number.isSafeInteger(value.issue) || value.issue <= 0)
  ) {
    return 'a journal entry issue is not a positive integer'
  }
  if (
    value.change !== undefined &&
    (typeof value.change !== 'string' || value.change.trim() === '')
  ) {
    return 'a journal entry change is not a non-empty string'
  }
  if (value.owner !== undefined) {
    const error = journalOwnerError(value.owner, 'a journal entry')
    if (error !== undefined) return error
  }
  if (value.attempt !== undefined && (typeof value.attempt !== 'string' || value.attempt === '')) {
    return 'a journal entry attempt is not a non-empty string'
  }
  if (value.data !== undefined && !isRecord(value.data))
    return 'a journal entry data is not an object'
  return undefined
}

/** The first reason the journal document is unusable, or undefined when it is valid. */
function journalError(value: unknown): string | undefined {
  if (!isRecord(value)) return 'the journal is not a JSON object'
  for (const key of Object.keys(value)) {
    if (!JOURNAL_FILE_KEYS.has(key)) return `the journal has the unknown field "${key}"`
  }
  if (value.version !== JOURNAL_VERSION) {
    return `the journal version is ${JSON.stringify(value.version)}, not ${String(JOURNAL_VERSION)}`
  }
  if (!Array.isArray(value.entries)) return 'the journal entries are not an array'
  let previous = 0
  for (const entry of value.entries as unknown[]) {
    const error = journalEntryError(entry, previous)
    if (error !== undefined) return error
    previous = (entry as { readonly seq: number }).seq
  }
  return undefined
}

/** Read the journal; a missing file is the empty journal, an unusable one fails closed. */
export async function readJournal(root: string): Promise<JournalRecord | undefined> {
  const file = journalFile(root)
  const value = await readJsonFile<unknown>(file)
  if (value === undefined) return undefined
  const error = journalError(value)
  if (error !== undefined) {
    throw new Error(
      `backlog: the journal at "${file}" is unusable: ${error}; it is never reset automatically`,
    )
  }
  return value as JournalRecord
}

/** The first reason one caller-supplied entry is unusable, or undefined. */
function journalInputError(input: JournalInput): string | undefined {
  if (!JOURNAL_KINDS.has(input.kind)) return `the kind "${String(input.kind)}" is unknown`
  if (typeof input.key !== 'string' || input.key.trim() === '') return 'the key is empty'
  if (!JOURNAL_PHASES.has(input.phase)) return `the phase "${String(input.phase)}" is unknown`
  if (input.runId !== undefined && (typeof input.runId !== 'string' || input.runId.trim() === '')) {
    return 'the run id is empty'
  }
  if (input.issue !== undefined && (!Number.isSafeInteger(input.issue) || input.issue <= 0)) {
    return 'the issue is not a positive integer'
  }
  if (
    input.change !== undefined &&
    (typeof input.change !== 'string' || input.change.trim() === '')
  ) {
    return 'the change name is empty'
  }
  if (input.owner !== undefined) {
    const error = journalOwnerError(input.owner, 'the')
    if (error !== undefined) return error
  }
  if (input.attempt !== undefined && (typeof input.attempt !== 'string' || input.attempt === '')) {
    return 'the attempt is empty'
  }
  if (
    input.at !== undefined &&
    (typeof input.at !== 'string' || Number.isNaN(Date.parse(input.at)))
  ) {
    return 'the time is not an ISO date'
  }
  return undefined
}

/** The key of one fact without its phase: kind, key, owner pair, and attempt. */
function journalFactKey(fact: {
  readonly kind: JournalKind
  readonly key: string
  readonly owner?: Owner
  readonly attempt?: string
}): string {
  const owner = fact.owner
  return [fact.kind, fact.key, owner?.job ?? '', owner?.runId ?? '', fact.attempt ?? ''].join(
    '\u0000',
  )
}

/** The dedup identity of one fact: its key and its phase. */
function journalIdentity(fact: {
  readonly kind: JournalKind
  readonly key: string
  readonly phase: JournalPhase
  readonly owner?: Owner
  readonly attempt?: string
}): string {
  return `${fact.phase}\u0000${journalFactKey(fact)}`
}

/**
 * Append one fact. The same kind, key, phase, owner pair, and attempt is one
 * fact: a retried append returns the recovered entry instead of recording it
 * twice, while the same stable key under a new attempt is a new fact. An
 * unusable journal fails; it is never replaced.
 */
export async function appendJournalEntry(
  root: string,
  input: JournalInput,
): Promise<JournalAppend> {
  const invalid = journalInputError(input)
  if (invalid !== undefined) throw new Error(`backlog: the journal entry is invalid: ${invalid}`)
  const file = journalFile(root)
  return withStateLock(file, async () => {
    const record = (await readJournal(root)) ?? { version: JOURNAL_VERSION, entries: [] }
    const identity = journalIdentity(input)
    const existing = record.entries.find((entry) => journalIdentity(entry) === identity)
    if (existing !== undefined) return { appended: false, entry: existing }
    const entry: JournalEntry = {
      seq: (record.entries[record.entries.length - 1]?.seq ?? 0) + 1,
      at: input.at ?? new Date().toISOString(),
      kind: input.kind,
      key: input.key,
      phase: input.phase,
      ...(input.runId === undefined ? {} : { runId: input.runId }),
      ...(input.issue === undefined ? {} : { issue: input.issue }),
      ...(input.change === undefined ? {} : { change: input.change }),
      ...(input.owner === undefined ? {} : { owner: input.owner }),
      ...(input.attempt === undefined ? {} : { attempt: input.attempt }),
      ...(input.data === undefined ? {} : { data: input.data }),
    }
    // shortcut: one atomically rewritten JSON file; rotate it once a checkout's
    // journal passes a few thousand entries.
    await writeJsonFile(file, { version: JOURNAL_VERSION, entries: [...record.entries, entry] })
    return { appended: true, entry }
  })
}

/**
 * The one active dispatch of an issue: its persistent conversation has one run
 * working on it at a time, while different issues proceed in parallel. An
 * expired dispatch permits recovery after reconciliation.
 */
export interface DispatchRecord {
  readonly issue: number
  /** The stable identity of the request that started this delivery. */
  readonly delivery: string
  readonly runId: string
  readonly stage: string
  readonly checkout: string
  /** Minted on every grant; a released dispatch names the exact attempt. */
  readonly attempt: string
  readonly startedAt: number
  readonly expiresAt: number
  readonly taskId?: string
  readonly sessionId?: string
}

export interface DispatchState {
  readonly active: boolean
  readonly dispatch: DispatchRecord
}

export interface DispatchRequest {
  readonly root: string
  readonly issue: number
  /** The stable identity of the request; a retry passes the same value. */
  readonly delivery: string
  readonly runId: string
  readonly stage: string
  readonly ttlMs: number
  readonly taskId?: string
  readonly sessionId?: string
  readonly now?: () => number
}

export interface DispatchAcquisition {
  readonly acquired: boolean
  readonly dispatch: DispatchRecord
  /** Set when an expired previous delivery still needs its reconciliation. */
  readonly expired?: boolean
}

/** The dispatch path of one issue. */
export function dispatchFile(root: string, issue: number): string {
  return recordFile(root, 'dispatches', String(issue))
}

function assertIssueNumber(issue: number): void {
  if (!Number.isSafeInteger(issue) || issue <= 0) {
    throw new Error('backlog: an issue dispatch needs a positive issue number')
  }
}

/** The stable journal key of one delivery: its issue and request identity. */
function dispatchKey(issue: number, delivery: string): string {
  return `${String(issue)}/${delivery}`
}

/** The full identity one dispatch fact carries into the journal. */
function dispatchJournalData(dispatch: DispatchRecord): Record<string, JournalValue> {
  return {
    issue: dispatch.issue,
    delivery: dispatch.delivery,
    runId: dispatch.runId,
    stage: dispatch.stage,
    checkout: dispatch.checkout,
    attempt: dispatch.attempt,
    startedAt: dispatch.startedAt,
    expiresAt: dispatch.expiresAt,
    ...(dispatch.taskId === undefined ? {} : { taskId: dispatch.taskId }),
    ...(dispatch.sessionId === undefined ? {} : { sessionId: dispatch.sessionId }),
  }
}

function dispatchOwner(dispatch: DispatchRecord): Owner {
  return { job: dispatch.stage, runId: dispatch.runId }
}

/** Persist an expired delivery's full identity before anything replaces it. */
async function journalExpiredDispatch(root: string, dispatch: DispatchRecord): Promise<void> {
  await appendJournalEntry(root, {
    kind: 'dispatch',
    key: dispatchKey(dispatch.issue, dispatch.delivery),
    phase: 'expired',
    runId: dispatch.runId,
    issue: dispatch.issue,
    owner: dispatchOwner(dispatch),
    attempt: dispatch.attempt,
    data: dispatchJournalData(dispatch),
  })
}

/** Journal the granted delivery and answer the acquisition. */
async function grantDispatch(root: string, dispatch: DispatchRecord): Promise<DispatchAcquisition> {
  await appendJournalEntry(root, {
    kind: 'dispatch',
    key: dispatchKey(dispatch.issue, dispatch.delivery),
    phase: 'confirmed',
    runId: dispatch.runId,
    issue: dispatch.issue,
    owner: dispatchOwner(dispatch),
    attempt: dispatch.attempt,
    data: dispatchJournalData(dispatch),
  })
  return { acquired: true, dispatch }
}

/** Whether the journal records this exact delivery attempt's expiry as reconciled. */
async function dispatchReconciled(root: string, dispatch: DispatchRecord): Promise<boolean> {
  const owner = dispatchOwner(dispatch)
  const journal = await readJournal(root)
  return (
    journal?.entries.some(
      (entry) =>
        entry.kind === 'dispatch' &&
        entry.phase === 'consumed' &&
        entry.key === dispatchKey(dispatch.issue, dispatch.delivery) &&
        (entry.owner?.job ?? '') === owner.job &&
        (entry.owner?.runId ?? entry.runId ?? '') === owner.runId &&
        (entry.attempt ?? '') === dispatch.attempt,
    ) === true
  )
}

/** Take the issue's one dispatch; a live dispatch of another run is refused. */
export async function acquireIssueDispatch(request: DispatchRequest): Promise<DispatchAcquisition> {
  assertIssueNumber(request.issue)
  if (request.runId.trim() === '') throw new Error('backlog: an issue dispatch needs a run id')
  if (request.stage.trim() === '') throw new Error('backlog: an issue dispatch needs a stage')
  if (request.delivery.trim() === '') {
    throw new Error('backlog: an issue dispatch needs a delivery identity')
  }
  const clock = request.now ?? Date.now
  const startedAt = clock()
  const file = dispatchFile(request.root, request.issue)
  const dispatch: DispatchRecord = {
    issue: request.issue,
    delivery: request.delivery,
    runId: request.runId,
    stage: request.stage,
    checkout: request.root,
    attempt: randomUUID(),
    startedAt,
    expiresAt: startedAt + request.ttlMs,
    ...(request.taskId === undefined ? {} : { taskId: request.taskId }),
    ...(request.sessionId === undefined ? {} : { sessionId: request.sessionId }),
  }
  // The first writer wins. Under the one exclusive operation, a run that lost
  // the create re-reads the winner, so two simultaneous starts of an expired
  // dispatch can never both acquire it.
  return withStateLock(file, async () => {
    if (await createJsonFile(file, dispatch)) return grantDispatch(request.root, dispatch)
    // A corrupt or vanished record is an ambiguous result: fail closed instead
    // of granting ownership over a record this run cannot read.
    const raw = await readJsonFile<unknown>(file)
    if (raw === undefined) {
      throw new Error(
        `backlog: the dispatch record "${file}" vanished while it was acquired; inspect it`,
      )
    }
    const stored = dispatchRecord(raw)
    if (stored === undefined) {
      throw new Error(`backlog: the dispatch record "${file}" is unreadable; inspect or remove it`)
    }
    // The clock is read again after the lock and the record read.
    const now = clock()
    if (stored.expiresAt > now) {
      // One active delivery per issue: only the same delivery and stage may
      // repeat, and that repeat keeps the stage, task, and session it recorded
      // while it installs a new attempt.
      if (
        stored.delivery === request.delivery &&
        stored.runId === request.runId &&
        stored.stage === request.stage
      ) {
        const renewed: DispatchRecord = {
          ...stored,
          attempt: randomUUID(),
          expiresAt: clock() + request.ttlMs,
        }
        await writeJsonFile(file, renewed)
        return grantDispatch(request.root, renewed)
      }
      return { acquired: false, dispatch: stored }
    }
    // An expired binding is never replaced before its full identity is
    // persisted and its unfinished work is reconciled: a new delivery is
    // refused while the previous one is only expired.
    await journalExpiredDispatch(request.root, stored)
    if (!(await dispatchReconciled(request.root, stored))) {
      return { acquired: false, dispatch: stored, expired: true }
    }
    await writeJsonFile(file, dispatch)
    return grantDispatch(request.root, dispatch)
  })
}

/**
 * Release one issue dispatch by its owner pair and attempt; an expired one
 * waits for its reconciliation, and a late release of an earlier attempt never
 * removes the delivery a newer attempt installed.
 */
export async function releaseIssueDispatch(
  root: string,
  issue: number,
  delivery: string,
  runId: string,
  attempt: string,
  now: () => number = Date.now,
): Promise<boolean> {
  assertIssueNumber(issue)
  const file = dispatchFile(root, issue)
  return withStateLock(file, async () => {
    const dispatch = dispatchRecord(await readEphemeral<unknown>(file))
    if (dispatch === undefined) return false
    if (
      dispatch.delivery !== delivery ||
      dispatch.runId !== runId ||
      dispatch.attempt !== attempt
    ) {
      return false
    }
    if (dispatch.expiresAt <= now() && !(await dispatchReconciled(root, dispatch))) {
      return false
    }
    await unlink(file)
    await appendJournalEntry(root, {
      kind: 'dispatch',
      key: dispatchKey(issue, dispatch.delivery),
      phase: 'released',
      runId: dispatch.runId,
      issue,
      owner: dispatchOwner(dispatch),
      attempt: dispatch.attempt,
      data: dispatchJournalData(dispatch),
    })
    return true
  })
}

/** Read an issue's dispatch and whether it is still live. */
export async function readIssueDispatch(
  root: string,
  issue: number,
  now: () => number = Date.now,
): Promise<DispatchState | undefined> {
  assertIssueNumber(issue)
  const dispatch = dispatchRecord(await readEphemeral<unknown>(dispatchFile(root, issue)))
  if (dispatch === undefined) return undefined
  return { active: dispatch.expiresAt > now(), dispatch }
}

/**
 * The attempt a record written before attempts existed carries. It is derived
 * from the owner, so the migration read is deterministic and the expiry is
 * journaled (and reconciled) exactly like a current one.
 */
function legacyAttempt(runId: string): string {
  return `${runId}@legacy`
}

/**
 * The lease a stored value describes, or undefined when it is unreadable. A
 * record written by an older version has no attempt and is read with its
 * deterministic legacy attempt instead of being refused as corrupt.
 */
function leaseRecord(value: unknown): LeaseRecord | undefined {
  if (!isRecord(value)) return undefined
  if (
    typeof value.job !== 'string' ||
    typeof value.runId !== 'string' ||
    typeof value.checkout !== 'string' ||
    (value.attempt !== undefined && typeof value.attempt !== 'string') ||
    typeof value.acquiredAt !== 'number' ||
    typeof value.expiresAt !== 'number'
  ) {
    return undefined
  }
  return {
    job: value.job,
    runId: value.runId,
    checkout: value.checkout,
    attempt: typeof value.attempt === 'string' ? value.attempt : legacyAttempt(value.runId),
    acquiredAt: value.acquiredAt,
    expiresAt: value.expiresAt,
  }
}

/**
 * The dispatch a stored value describes, with the same legacy-attempt migration
 * as {@link leaseRecord}.
 */
function dispatchRecord(value: unknown): DispatchRecord | undefined {
  if (!isRecord(value)) return undefined
  if (
    typeof value.issue !== 'number' ||
    typeof value.delivery !== 'string' ||
    value.delivery.trim() === '' ||
    typeof value.runId !== 'string' ||
    typeof value.stage !== 'string' ||
    typeof value.checkout !== 'string' ||
    (value.attempt !== undefined && typeof value.attempt !== 'string') ||
    typeof value.startedAt !== 'number' ||
    (value.taskId !== undefined && typeof value.taskId !== 'string') ||
    (value.sessionId !== undefined && typeof value.sessionId !== 'string') ||
    typeof value.expiresAt !== 'number'
  ) {
    return undefined
  }
  return {
    issue: value.issue,
    delivery: value.delivery,
    runId: value.runId,
    stage: value.stage,
    checkout: value.checkout,
    attempt: typeof value.attempt === 'string' ? value.attempt : legacyAttempt(value.runId),
    startedAt: value.startedAt,
    expiresAt: value.expiresAt,
    ...(value.taskId === undefined ? {} : { taskId: value.taskId }),
    ...(value.sessionId === undefined ? {} : { sessionId: value.sessionId }),
  }
}

/** The full lease identity one expired journal fact recorded, or undefined. */
function leaseFromJournal(entry: JournalEntry): LeaseRecord | undefined {
  const data = entry.data
  if (data === undefined) return undefined
  const candidate = {
    job: data['job'],
    runId: data['runId'],
    checkout: data['checkout'],
    attempt: data['attempt'],
    acquiredAt: data['acquiredAt'],
    expiresAt: data['expiresAt'],
  }
  return leaseRecord(candidate)
}

/** The full dispatch identity one expired journal fact recorded, or undefined. */
function dispatchFromJournal(entry: JournalEntry): DispatchRecord | undefined {
  const data = entry.data
  if (data === undefined) return undefined
  const candidate = {
    issue: data['issue'] ?? entry.issue,
    delivery: data['delivery'],
    runId: data['runId'] ?? entry.runId,
    stage: data['stage'],
    checkout: data['checkout'],
    attempt: data['attempt'],
    startedAt: data['startedAt'],
    expiresAt: data['expiresAt'],
    ...(data['taskId'] === undefined ? {} : { taskId: data['taskId'] }),
    ...(data['sessionId'] === undefined ? {} : { sessionId: data['sessionId'] }),
  }
  return dispatchRecord(candidate)
}

/** Every readable record of one ephemeral kind; a corrupt record reads as absent. */
async function listEphemeralRecords<T>(
  root: string,
  kind: string,
  parse: (value: unknown) => T | undefined,
): Promise<T[]> {
  let names: string[]
  try {
    names = await readdir(join(stateDirectory(root), kind))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  const records: T[] = []
  for (const name of names.sort()) {
    if (!name.endsWith('.json')) continue
    const record = await readEphemeral<unknown>(join(stateDirectory(root), kind, name))
    const parsed = record === undefined ? undefined : parse(record)
    if (parsed !== undefined) records.push(parsed)
  }
  return records
}

/**
 * One piece of a dead run's work whose external state an expiry must reconcile
 * before a new attempt may replace it.
 */
export interface UnfinishedWork {
  readonly kind: 'claim' | 'dispatch' | 'publication'
  readonly key: string
  readonly change?: string
  readonly issue?: number
  readonly owner?: Owner
  readonly attempt?: string
  /** The journal fact, when one recorded this work. */
  readonly entry?: JournalEntry
  /** The persisted claim record, when one survived a lost response. */
  readonly claim?: ClaimRecord
}

/** One expired fact whose unfinished work the caller did not confirm settled. */
export interface UnreconciledExpiration {
  readonly kind: 'lease' | 'dispatch'
  readonly fact: JournalEntry
  readonly unfinished: readonly UnfinishedWork[]
}

/** What one restart reconciled; every returned record is now journaled as expired. */
export interface ExpirationReconciliation {
  readonly leases: readonly LeaseRecord[]
  readonly dispatches: readonly DispatchRecord[]
  /** Expired facts left unconsumed because their external state was not confirmed. */
  readonly unreconciled: readonly UnreconciledExpiration[]
}

export interface ExpirationReconcileOptions {
  readonly clock?: () => number
  /**
   * Check the external state of one expired fact's unfinished work. The fact is
   * consumed only when this answers true; without it nothing is consumed.
   */
  readonly confirm?: (fact: JournalEntry, unfinished: readonly UnfinishedWork[]) => Promise<boolean>
}

function journalRunId(entry: JournalEntry): string | undefined {
  return entry.owner?.runId ?? entry.runId
}

/** Whether `other` settles the work `entry` recorded, at the same identity. */
function settlesWork(entry: JournalEntry, other: JournalEntry): boolean {
  if (other === entry) return false
  if (other.kind !== entry.kind || other.key !== entry.key) return false
  if ((other.owner?.job ?? '') !== (entry.owner?.job ?? '')) return false
  if ((other.owner?.runId ?? other.runId ?? '') !== (entry.owner?.runId ?? entry.runId ?? '')) {
    return false
  }
  if ((other.attempt ?? '') !== (entry.attempt ?? '')) return false
  if (entry.kind === 'publication') {
    return other.phase === 'confirmed' || other.phase === 'published' || other.phase === 'refused'
  }
  if (entry.kind === 'dispatch') {
    return other.phase === 'released' || other.phase === 'refused' || other.phase === 'expired'
  }
  return other.phase === 'released' || other.phase === 'refused' || other.phase === 'consumed'
}

/** The unfinished work one dead run left in the journal and in its claim records. */
async function unfinishedWork(
  root: string,
  entries: readonly JournalEntry[],
  runId: string | undefined,
): Promise<UnfinishedWork[]> {
  if (runId === undefined) return []
  const work: UnfinishedWork[] = []
  const seen = new Set<string>()
  for (const entry of entries) {
    if (entry.kind !== 'claim' && entry.kind !== 'dispatch' && entry.kind !== 'publication') {
      continue
    }
    if (journalRunId(entry) !== runId) continue
    if (entry.phase === 'expired' || entry.phase === 'consumed') continue
    if (entries.some((other) => settlesWork(entry, other))) continue
    const identity = journalIdentity(entry)
    if (seen.has(identity)) continue
    seen.add(identity)
    work.push({
      kind: entry.kind,
      key: entry.key,
      ...(entry.change === undefined ? {} : { change: entry.change }),
      ...(entry.issue === undefined ? {} : { issue: entry.issue }),
      ...(entry.owner === undefined ? {} : { owner: entry.owner }),
      ...(entry.attempt === undefined ? {} : { attempt: entry.attempt }),
      entry,
    })
  }
  // A persisted claim record outlives its lost Create Reference response: the
  // journal may hold no claim fact for it at all.
  for (const record of await listClaimRecords(root)) {
    if (record.runId !== runId) continue
    const known = work.some(
      (fact) =>
        fact.kind === 'claim' &&
        fact.change === record.change &&
        (fact.attempt ?? '') === record.attempt,
    )
    if (known) continue
    const settled = entries.some(
      (entry) =>
        entry.kind === 'claim' &&
        entry.change === record.change &&
        journalRunId(entry) === record.runId &&
        (entry.attempt ?? '') === record.attempt &&
        (entry.phase === 'released' || entry.phase === 'refused' || entry.phase === 'consumed'),
    )
    if (settled) continue
    work.push({
      kind: 'claim',
      key: `${record.change}/${record.runId}`,
      change: record.change,
      owner: { job: 'implementation', runId: record.runId },
      attempt: record.attempt,
      claim: record,
    })
  }
  return work
}

/**
 * Reconcile every expired lease and issue dispatch once. An expired record is
 * first journaled with its full identity — even when a later acquisition has
 * already replaced its file — then its unfinished work is computed from the
 * journal, and only a caller that confirmed that external state lets the fact
 * be consumed. Without a confirmation nothing is consumed (fail closed), so a
 * new attempt never replaces an expiry whose work was not checked.
 */
export async function reconcileExpiration(
  root: string,
  options: ExpirationReconcileOptions = {},
): Promise<ExpirationReconciliation> {
  const clock = options.clock ?? Date.now
  // Persist every expiry the owning operation did not record before it died.
  for (const lease of await listEphemeralRecords(root, 'leases', leaseRecord)) {
    if (lease.expiresAt <= clock()) await journalExpiredLease(root, lease)
  }
  for (const dispatch of await listEphemeralRecords(root, 'dispatches', dispatchRecord)) {
    if (dispatch.expiresAt <= clock()) await journalExpiredDispatch(root, dispatch)
  }
  // Every recorded expiry is reconciled exactly once per attempt, including a
  // lease whose record a later acquisition already replaced.
  const journal = await readJournal(root)
  const entries = journal?.entries ?? []
  const consumed = new Set(
    entries.filter((entry) => entry.phase === 'consumed').map(journalFactKey),
  )
  const leases: LeaseRecord[] = []
  const dispatches: DispatchRecord[] = []
  const unreconciled: UnreconciledExpiration[] = []
  for (const entry of entries) {
    if (entry.phase !== 'expired' || (entry.kind !== 'lease' && entry.kind !== 'dispatch')) continue
    if (consumed.has(journalFactKey(entry))) continue
    let lease: LeaseRecord | undefined
    let dispatch: DispatchRecord | undefined
    if (entry.kind === 'lease') {
      lease = leaseFromJournal(entry)
      if (lease === undefined) {
        throw new Error(
          `backlog: the journal's expired lease "${entry.key}" carries no full identity; inspect it`,
        )
      }
    } else {
      dispatch = dispatchFromJournal(entry)
      if (dispatch === undefined) {
        throw new Error(
          `backlog: the journal's expired dispatch "${entry.key}" carries no full identity; inspect it`,
        )
      }
    }
    const unfinished = await unfinishedWork(root, entries, journalRunId(entry))
    // Without a caller that can check the external state nothing is consumed.
    if (options.confirm === undefined) {
      unreconciled.push({ kind: entry.kind, fact: entry, unfinished })
      continue
    }
    if (unfinished.length > 0 && !(await options.confirm(entry, unfinished))) {
      unreconciled.push({ kind: entry.kind, fact: entry, unfinished })
      continue
    }
    await appendJournalEntry(root, {
      kind: entry.kind,
      key: entry.key,
      phase: 'consumed',
      ...(entry.runId === undefined ? {} : { runId: entry.runId }),
      ...(entry.issue === undefined ? {} : { issue: entry.issue }),
      ...(entry.change === undefined ? {} : { change: entry.change }),
      ...(entry.owner === undefined ? {} : { owner: entry.owner }),
      ...(entry.attempt === undefined ? {} : { attempt: entry.attempt }),
      data: { reconciledAt: clock() },
    })
    if (lease !== undefined) leases.push(lease)
    if (dispatch !== undefined) dispatches.push(dispatch)
  }
  return { leases, dispatches, unreconciled }
}

/** The tasks one recorded assignment dispatched, or undefined without a task list. */
function assignmentTasks(entry: JournalEntry): string[] | undefined {
  const tasks = entry.data?.['tasks']
  if (!Array.isArray(tasks)) return undefined
  const ids: string[] = []
  for (const task of tasks) {
    if (typeof task !== 'string') return undefined
    ids.push(task)
  }
  return ids
}

export interface ReviewEvidenceInput {
  readonly runId: string
  readonly reviewId: string
  /** The journal key of the assignment the verdict was started for. */
  readonly assignment: string
  /** The task ids the review engine's result covers. */
  readonly coverage: readonly string[]
  readonly result: string
  readonly at?: string
}

export type ReviewEvidenceConsumption =
  | { readonly consumed: true; readonly entry: JournalEntry }
  | {
      readonly consumed: false
      readonly reason: 'assignment' | 'owner' | 'result' | 'coverage' | 'review'
      readonly detail: string
    }

/**
 * Consume one review verdict for the assignment it was started for. The
 * verdict must be a PASS for a confirmed assignment of this run, cover every
 * task that assignment dispatched, and not have been consumed before: an
 * earlier PASS can never complete a new assignment.
 */
export async function consumeReviewEvidence(
  root: string,
  input: ReviewEvidenceInput,
): Promise<ReviewEvidenceConsumption> {
  const journal = await readJournal(root)
  const assignment = journal?.entries.find(
    (entry) =>
      entry.kind === 'assignment' && entry.phase === 'confirmed' && entry.key === input.assignment,
  )
  if (assignment === undefined) {
    return {
      consumed: false,
      reason: 'assignment',
      detail: `no confirmed assignment "${input.assignment}" is recorded`,
    }
  }
  if (assignment.runId !== input.runId) {
    return {
      consumed: false,
      reason: 'owner',
      detail: `the assignment belongs to run "${assignment.runId ?? ''}", not "${input.runId}"`,
    }
  }
  if (input.result !== 'PASS') {
    return {
      consumed: false,
      reason: 'result',
      detail: `the review result is "${input.result}"; only a PASS consumes a lane`,
    }
  }
  const tasks = assignmentTasks(assignment)
  if (tasks === undefined) {
    return {
      consumed: false,
      reason: 'coverage',
      detail: `the assignment "${input.assignment}" records no task list`,
    }
  }
  const covered = new Set(input.coverage)
  const missing = tasks.filter((task) => !covered.has(task))
  if (missing.length > 0) {
    return {
      consumed: false,
      reason: 'coverage',
      detail: `the review omits the dispatched task${missing.length === 1 ? '' : 's'} ${missing.join(', ')}`,
    }
  }
  // A consumed review id is bound to the assignment and its dispatched revision:
  // a later assignment can never reuse it, and a repeat names the earlier binding.
  const revision = assignment.data?.['revision']
  const boundRevision = typeof revision === 'string' ? revision : undefined
  const consumedBefore = journal?.entries.find(
    (entry) =>
      entry.kind === 'review' && entry.phase === 'consumed' && entry.key === input.reviewId,
  )
  if (consumedBefore !== undefined) {
    const boundAssignment = consumedBefore.data?.['assignment']
    const earlierRevision = consumedBefore.data?.['revision']
    const binding = [
      typeof boundAssignment === 'string' ? `assignment "${boundAssignment}"` : '',
      typeof earlierRevision === 'string' ? `revision ${earlierRevision}` : '',
    ]
      .filter((part) => part !== '')
      .join(' at ')
    return {
      consumed: false,
      reason: 'review',
      detail: `the review "${input.reviewId}" was already consumed${binding === '' ? '' : ` for ${binding}`} by run "${consumedBefore.runId ?? ''}"`,
    }
  }
  const appended = await appendJournalEntry(root, {
    kind: 'review',
    key: input.reviewId,
    phase: 'consumed',
    runId: input.runId,
    ...(assignment.change === undefined ? {} : { change: assignment.change }),
    data: {
      assignment: input.assignment,
      ...(boundRevision === undefined ? {} : { revision: boundRevision }),
      coverage: input.coverage,
      result: input.result,
    },
    ...(input.at === undefined ? {} : { at: input.at }),
  })
  if (!appended.appended) {
    return {
      consumed: false,
      reason: 'review',
      detail: `the review "${input.reviewId}" was already consumed by run "${appended.entry.runId ?? ''}"`,
    }
  }
  return { consumed: true, entry: appended.entry }
}

// ---------------------------------------------------------------------------
// Persistent issue bindings, stage participation, and queued deliveries
// ---------------------------------------------------------------------------

/** One queued or completed delivery to an issue's persistent session. */
export interface IssueDeliveryRecord {
  readonly id: string
  readonly stage: string
  readonly event: string
  readonly attempt: string
  readonly status: 'queued' | 'delivered' | 'confirmed' | 'failed' | 'suspended'
  readonly prompt: string
  readonly createdAt: string
  readonly updatedAt: string
  readonly sessionId?: string
}

/** One stage fact retained for the issue's history and the owner board. */
export interface IssueStageRecord {
  readonly stage: string
  readonly event: string
  readonly status: string
  readonly at: string
  readonly change?: string
  readonly pullRequest?: number
  readonly report?: string
}

/**
 * The unique repository/issue/task/session binding. The local record is
 * authoritative; a public issue marker is only a routing hint verified against
 * this record before any delivery.
 */
export interface IssueBinding {
  readonly version: 1
  readonly repository: string
  readonly issue: number
  readonly checkout: string
  readonly taskId?: string
  readonly sessionId?: string
  readonly coordinator?: string
  readonly change?: string
  readonly stage?: string
  readonly participation?: string
  readonly status: 'reserved' | 'active' | 'completed' | 'suspended'
  readonly blockedReason?: string
  readonly marker?: string
  readonly stageHistory: readonly IssueStageRecord[]
  readonly deliveries: readonly IssueDeliveryRecord[]
  readonly pendingWrites: readonly {
    readonly intentId: string
    readonly destination: string
    readonly revision: string
    readonly marker: string
  }[]
  readonly replies: readonly { readonly threadId: string; readonly appReplyId: string }[]
  readonly createdAt: string
  readonly updatedAt: string
}

export function issueBindingFile(root: string, issue: number): string {
  assertIssueNumber(issue)
  return recordFile(root, 'issues', String(issue))
}

function issueBindingRecord(value: unknown, file: string): IssueBinding {
  if (!isRecord(value)) {
    throw new Error(
      `backlog: the issue binding "${file}" is unreadable; inspect or repair it, it is never replaced automatically`,
    )
  }
  if (
    value.version !== 1 ||
    typeof value.repository !== 'string' ||
    value.repository.trim() === '' ||
    typeof value.issue !== 'number' ||
    !Number.isSafeInteger(value.issue) ||
    value.issue <= 0 ||
    typeof value.checkout !== 'string' ||
    typeof value.status !== 'string' ||
    !['reserved', 'active', 'completed', 'suspended'].includes(value.status) ||
    !Array.isArray(value.stageHistory) ||
    !Array.isArray(value.deliveries) ||
    !Array.isArray(value.pendingWrites) ||
    !Array.isArray(value.replies) ||
    typeof value.createdAt !== 'string' ||
    typeof value.updatedAt !== 'string'
  ) {
    throw new Error(
      `backlog: the issue binding "${file}" is unreadable; inspect or repair it, it is never replaced automatically`,
    )
  }
  return value as unknown as IssueBinding
}

export async function readIssueBinding(
  root: string,
  issue: number,
): Promise<IssueBinding | undefined> {
  const file = issueBindingFile(root, issue)
  // A binding is durable state: only ENOENT means absent, while a read, parse,
  // or structure failure must stop recovery without overwriting the record.
  const value = await readJsonFile<unknown>(file)
  if (value === undefined) return undefined
  return issueBindingRecord(value, file)
}

export async function listIssueBindings(root: string): Promise<IssueBinding[]> {
  let names: string[]
  try {
    names = await readdir(join(stateDirectory(root), 'issues'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  const bindings: IssueBinding[] = []
  for (const name of names.sort()) {
    if (!name.endsWith('.json')) continue
    const file = join(stateDirectory(root), 'issues', name)
    const value = await readJsonFile<unknown>(file)
    if (value === undefined) continue
    bindings.push(issueBindingRecord(value, file))
  }
  return bindings
}

export async function writeIssueBinding(root: string, binding: IssueBinding): Promise<void> {
  await writeJsonFile(issueBindingFile(root, binding.issue), binding)
}

/**
 * Mutate one binding under its own state lock. A missing or unreadable record
 * fails closed instead of installing a fresh conversation.
 */
export async function updateIssueBinding(
  root: string,
  issue: number,
  update: (binding: IssueBinding) => IssueBinding | Promise<IssueBinding>,
): Promise<IssueBinding> {
  const file = issueBindingFile(root, issue)
  return withStateLock(file, async () => {
    const stored = await readIssueBinding(root, issue)
    if (stored === undefined) {
      throw new Error(`backlog: issue #${String(issue)} has no readable binding; inspect the state`)
    }
    const next = await update(stored)
    await writeIssueBinding(root, next)
    return next
  })
}

export interface IssueReservationInput {
  readonly root: string
  readonly repository: string
  readonly issue: number
  readonly checkout: string
  readonly now?: () => number
}

/**
 * Reserve one issue before creating a task. The reservation is unique in both
 * directions: one issue has one conversation, and a session belongs to one issue.
 */
export async function reserveIssueBinding(input: IssueReservationInput): Promise<{
  readonly binding: IssueBinding
  readonly created: boolean
}> {
  assertIssueNumber(input.issue)
  const file = issueBindingFile(input.root, input.issue)
  return withStateLock(file, async () => {
    const existing = await readIssueBinding(input.root, input.issue)
    const at = new Date((input.now ?? Date.now)()).toISOString()
    if (existing !== undefined) {
      if (existing.repository !== input.repository) {
        throw new Error(
          `backlog: issue #${String(input.issue)} is bound to repository ${existing.repository}, not ${input.repository}`,
        )
      }
      if (existing.checkout !== input.checkout) {
        throw new Error(
          `backlog: issue #${String(input.issue)} is bound to checkout ${existing.checkout}, not ${input.checkout}`,
        )
      }
      return { binding: existing, created: false }
    }
    const binding: IssueBinding = {
      version: 1,
      repository: input.repository,
      issue: input.issue,
      checkout: input.checkout,
      status: 'reserved',
      stageHistory: [],
      deliveries: [],
      pendingWrites: [],
      replies: [],
      createdAt: at,
      updatedAt: at,
    }
    await writeIssueBinding(input.root, binding)
    await appendJournalEntry(input.root, {
      kind: 'reservation',
      key: `${input.repository}#${String(input.issue)}`,
      phase: 'confirmed',
      issue: input.issue,
      data: {
        repository: input.repository,
        issue: input.issue,
        checkout: input.checkout,
      },
      at,
    })
    return { binding, created: true }
  })
}

/** Bind the dedicated task and then the first established session to one issue. */
export async function bindIssueTask(
  root: string,
  issue: number,
  taskId: string,
): Promise<IssueBinding> {
  if (taskId.trim() === '') throw new Error('backlog: an issue task id is required')
  return updateIssueBinding(root, issue, (binding) => {
    if (binding.taskId !== undefined && binding.taskId !== taskId) {
      throw new Error(
        `backlog: issue #${String(issue)} already has task ${binding.taskId}; refusing task ${taskId}`,
      )
    }
    return {
      ...binding,
      taskId,
      updatedAt: new Date().toISOString(),
    }
  })
}

export async function recordIssueSession(
  root: string,
  issue: number,
  sessionId: string,
  now: () => number = Date.now,
): Promise<IssueBinding> {
  if (sessionId.trim() === '') throw new Error('backlog: an issue session id is required')
  for (const other of await listIssueBindings(root)) {
    if (other.issue !== issue && other.sessionId === sessionId) {
      throw new Error(
        `backlog: session "${sessionId}" is already bound to issue #${String(other.issue)}; refusing the conflict`,
      )
    }
  }
  const updated = await updateIssueBinding(root, issue, (binding) => {
    if (binding.sessionId !== undefined && binding.sessionId !== sessionId) {
      throw new Error(
        `backlog: issue #${String(issue)} already has session "${binding.sessionId}"; refusing replacement session "${sessionId}"`,
      )
    }
    return {
      ...binding,
      sessionId,
      status:
        binding.status === 'suspended'
          ? 'active'
          : binding.status === 'reserved'
            ? 'active'
            : binding.status,
      updatedAt: new Date(now()).toISOString(),
    }
  })
  await appendJournalEntry(root, {
    kind: 'participation',
    key: `${updated.repository}#${String(issue)}/session`,
    phase: 'confirmed',
    issue,
    data: { sessionId, taskId: updated.taskId ?? null },
    at: updated.updatedAt,
  })
  return updated
}

export async function suspendIssueBinding(
  root: string,
  issue: number,
  reason: string,
): Promise<IssueBinding> {
  return updateIssueBinding(root, issue, (binding) => ({
    ...binding,
    status: 'suspended',
    blockedReason: reason,
    updatedAt: new Date().toISOString(),
  }))
}

/** Mark an issue completed while retaining its task/session binding for reopening. */
export async function completeIssueBinding(root: string, issue: number): Promise<IssueBinding> {
  return updateIssueBinding(root, issue, (binding) => ({
    ...binding,
    status: 'completed',
    updatedAt: new Date().toISOString(),
  }))
}
