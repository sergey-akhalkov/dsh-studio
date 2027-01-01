import { createHash, randomUUID } from 'node:crypto'
import {
  type BigIntStats,
  linkSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'

export class OwnershipError extends Error {
  constructor(
    readonly code: 'coordinator-active' | 'stale-owner' | 'invalid-lock' | 'invalid-epoch',
    message: string,
  ) {
    super(message)
    this.name = 'OwnershipError'
  }
}

export interface OwnerLease {
  readonly ownerId: string
  readonly epoch: number
  assertCurrent(): void
  guard<T>(run: () => Promise<T> | T): Promise<T>
  release(): void
  readonly released: boolean
}

interface LockRecord {
  readonly ownerId: string
  readonly pid: number
  readonly epoch: number
  readonly acquiredAt: string
}

export interface AcquireOwnerOptions {
  ownerId?: string
  pid?: number
  isAlive?: (pid: number) => boolean
  now?: () => string
  renameSync?: (from: string, to: string) => void
  guardTimeoutMs?: number
  guardStaleMs?: number
  claimStaleMs?: number
  /** Test seam: runs after observing a stale guard and before creating its recovery claim. */
  onGuardStale?: (guard: { identity: string; token?: string }) => void
  /** Test seam: runs after creating the guard directory and before publishing its token. */
  afterGuardCreated?: (guard: { identity: string; path: string }) => void
}

function defaultIsAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

function readLock(lockPath: string): LockRecord | undefined {
  let text: string
  try {
    text = readFileSync(lockPath, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw new OwnershipError('invalid-lock', 'openspec-issues: owner lock cannot be read')
  }
  try {
    const value = JSON.parse(text) as Partial<LockRecord>
    if (
      typeof value.ownerId !== 'string' ||
      value.ownerId === '' ||
      typeof value.pid !== 'number' ||
      !Number.isInteger(value.pid) ||
      typeof value.epoch !== 'number' ||
      !Number.isInteger(value.epoch) ||
      value.epoch < 0
    ) {
      throw new Error('invalid')
    }
    return {
      ownerId: value.ownerId,
      pid: value.pid,
      epoch: value.epoch,
      acquiredAt: typeof value.acquiredAt === 'string' ? value.acquiredAt : '',
    }
  } catch {
    throw new OwnershipError(
      'invalid-lock',
      'openspec-issues: owner lock is unreadable; refusing to reset it',
    )
  }
}

function readEpoch(epochPath: string): number {
  let text: string
  try {
    text = readFileSync(epochPath, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0
    throw new OwnershipError('invalid-epoch', 'openspec-issues: owner epoch cannot be read')
  }
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    throw new OwnershipError('invalid-epoch', 'openspec-issues: owner epoch is corrupt')
  }
  const epoch =
    typeof value === 'object' && value !== null ? (value as { epoch?: unknown }).epoch : undefined
  if (typeof epoch !== 'number' || !Number.isInteger(epoch) || epoch < 0) {
    throw new OwnershipError('invalid-epoch', 'openspec-issues: owner epoch is invalid')
  }
  return epoch
}

const GUARD_DIR = 'owner.guard'
const GUARD_TOKEN = 'token'

type GuardObservation =
  | { state: 'absent' }
  | { state: 'complete'; identity: string; token: string; mtimeMs: number }
  | { state: 'incomplete'; identity: string; mtimeMs: number }

interface GuardClaim {
  readonly path: string
  readonly id: string
  readonly inode: string
}

interface ClaimRecord {
  readonly id: string
  readonly pid: number
  readonly createdAt: number
}

type ClaimObservation =
  | { state: 'absent' }
  | {
      state: 'complete'
      inode: string
      mtimeMs: number
      id: string
      pid: number
      createdAt: number
    }
  | { state: 'incomplete'; inode: string; mtimeMs: number }

function hashIdentity(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

function tokenIdentity(token: string): string {
  return hashIdentity(`token\0${token}`)
}

function inodeIdentity(stat: BigIntStats): string {
  return hashIdentity(`inode\0${stat.dev}\0${stat.ino}\0${stat.birthtimeNs}`)
}

function statGuard(guardPath: string): BigIntStats | undefined {
  try {
    const stat = statSync(guardPath, { bigint: true })
    if (!stat.isDirectory()) {
      throw new OwnershipError('invalid-lock', 'openspec-issues: owner guard is not a directory')
    }
    return stat
  } catch (error) {
    if (error instanceof OwnershipError) throw error
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw new OwnershipError('invalid-lock', 'openspec-issues: owner guard cannot be inspected')
  }
}

function statClaimFile(path: string): BigIntStats | undefined {
  try {
    const stat = statSync(path, { bigint: true })
    if (!stat.isFile()) {
      throw new OwnershipError('invalid-lock', 'openspec-issues: owner guard claim is not a file')
    }
    return stat
  } catch (error) {
    if (error instanceof OwnershipError) throw error
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw new OwnershipError(
      'invalid-lock',
      'openspec-issues: owner guard claim cannot be inspected',
    )
  }
}

function observeGuard(root: string): GuardObservation {
  const guardPath = join(root, GUARD_DIR)
  const tokenPath = join(guardPath, GUARD_TOKEN)
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const before = statGuard(guardPath)
    if (before === undefined) return { state: 'absent' }
    let token: string | undefined
    try {
      const text = readFileSync(tokenPath, 'utf8').trim()
      if (text !== '') token = text
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw new OwnershipError(
          'invalid-lock',
          'openspec-issues: owner guard token cannot be read',
        )
      }
    }
    const after = statGuard(guardPath)
    if (after === undefined) continue
    if (
      after.dev !== before.dev ||
      after.ino !== before.ino ||
      after.birthtimeNs !== before.birthtimeNs
    ) {
      continue
    }
    const mtimeMs = Number(after.mtimeNs) / 1_000_000
    if (token !== undefined) {
      return { state: 'complete', identity: tokenIdentity(token), token, mtimeMs }
    }
    return { state: 'incomplete', identity: inodeIdentity(after), mtimeMs }
  }
  throw new OwnershipError('coordinator-active', 'openspec-issues: owner guard is changing')
}

function observeClaim(path: string): ClaimObservation {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const before = statClaimFile(path)
    if (before === undefined) return { state: 'absent' }
    let text: string
    try {
      text = readFileSync(path, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
      throw new OwnershipError('invalid-lock', 'openspec-issues: owner guard claim cannot be read')
    }
    const after = statClaimFile(path)
    if (after === undefined) continue
    if (
      after.dev !== before.dev ||
      after.ino !== before.ino ||
      after.birthtimeNs !== before.birthtimeNs
    ) {
      continue
    }
    const inode = inodeIdentity(after)
    const mtimeMs = Number(after.mtimeNs) / 1_000_000
    try {
      const value = JSON.parse(text) as Partial<ClaimRecord>
      if (
        typeof value.id === 'string' &&
        value.id !== '' &&
        typeof value.pid === 'number' &&
        Number.isInteger(value.pid) &&
        value.pid > 0 &&
        typeof value.createdAt === 'number' &&
        Number.isFinite(value.createdAt)
      ) {
        return {
          state: 'complete',
          inode,
          mtimeMs,
          id: value.id,
          pid: value.pid,
          createdAt: value.createdAt,
        }
      }
    } catch {
      // A zero-length or partially written claim is recoverable once stale.
    }
    return { state: 'incomplete', inode, mtimeMs }
  }
  throw new OwnershipError('coordinator-active', 'openspec-issues: owner guard claim is changing')
}

function isStaleGuard(guard: GuardObservation, staleMs: number): boolean {
  return guard.state !== 'absent' && Date.now() - guard.mtimeMs >= staleMs
}

function isStaleClaim(
  claim: ClaimObservation,
  staleMs: number,
  isAlive: (pid: number) => boolean,
): boolean {
  if (claim.state === 'absent') return false
  const now = Date.now()
  if (claim.state === 'complete') {
    if (!isAlive(claim.pid)) return true
    return Math.max(now - claim.mtimeMs, now - claim.createdAt) >= staleMs
  }
  return now - claim.mtimeMs >= staleMs
}

function claimPath(root: string, identity: string): string {
  return join(root, `.owner.guard.claim.${identity}`)
}

function publishClaimFile(root: string, path: string): GuardClaim | undefined {
  const id = randomUUID()
  const temporary = join(root, `.owner.guard.claim-tmp.${randomUUID()}`)
  const record: ClaimRecord = { id, pid: process.pid, createdAt: Date.now() }
  try {
    writeFileSync(temporary, `${JSON.stringify(record)}\n`, { encoding: 'utf8', flag: 'wx' })
    const stat = statSync(temporary, { bigint: true })
    try {
      linkSync(temporary, path)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return undefined
      throw error
    }
    return { path, id, inode: inodeIdentity(stat) }
  } finally {
    try {
      unlinkSync(temporary)
    } catch {
      // The unique temporary name is harmless if cleanup loses a race or crashes.
    }
  }
}

function removeFileInstance(root: string, path: string, expectedInode: string): boolean {
  const trash = join(root, `.owner.guard.reclaimed.${randomUUID()}`)
  try {
    renameSync(path, trash)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
  let moved: BigIntStats
  try {
    moved = statSync(trash, { bigint: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
  if (inodeIdentity(moved) !== expectedInode) {
    // A fresh file replaced the observed one; restore that exact instance when the path is free.
    try {
      linkSync(trash, path)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
    try {
      unlinkSync(trash)
    } catch {
      // The path already holds another claim; the displaced instance is no longer authoritative.
    }
    return false
  }
  try {
    unlinkSync(trash)
  } catch {
    // The exact removed instance is already gone from the live path.
  }
  return true
}

function isClaimHeld(claim: GuardClaim): boolean {
  try {
    const current = observeClaim(claim.path)
    return current.state === 'complete' && current.inode === claim.inode && current.id === claim.id
  } catch (error) {
    if (error instanceof OwnershipError) return false
    throw error
  }
}

function releaseGuardClaim(root: string, claim: GuardClaim): void {
  try {
    const current = observeClaim(claim.path)
    if (current.state !== 'complete' || current.inode !== claim.inode || current.id !== claim.id) {
      return
    }
    removeFileInstance(root, claim.path, claim.inode)
  } catch (error) {
    if (!(error instanceof OwnershipError)) throw error
  }
}

function acquireGuardClaim(
  root: string,
  identity: string,
  options: AcquireOwnerOptions,
): GuardClaim | undefined {
  const path = claimPath(root, identity)
  const staleMs = options.claimStaleMs ?? options.guardStaleMs ?? 30_000
  const isAlive = options.isAlive ?? defaultIsAlive
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const created = publishClaimFile(root, path)
    if (created !== undefined) return created
    const observed = observeClaim(path)
    if (observed.state === 'absent') continue
    if (!isStaleClaim(observed, staleMs, isAlive)) return undefined
    // Single-flight recovery keyed to the exact stale claim inode.
    const recoveryPath = `${path}.reclaim.${observed.inode}`
    const recovery = publishClaimFile(root, recoveryPath)
    if (recovery === undefined) {
      const marker = observeClaim(recoveryPath)
      if (marker.state === 'absent') continue
      if (!isStaleClaim(marker, staleMs, isAlive)) return undefined
      removeFileInstance(root, recoveryPath, marker.inode)
      continue
    }
    try {
      const current = observeClaim(path)
      if (
        current.state !== 'absent' &&
        current.inode === observed.inode &&
        isStaleClaim(current, staleMs, isAlive)
      ) {
        removeFileInstance(root, path, current.inode)
      }
    } finally {
      releaseGuardClaim(root, recovery)
    }
  }
  return undefined
}

function removeCompleteGuard(root: string, expected: GuardObservation, claim: GuardClaim): boolean {
  const guardPath = join(root, GUARD_DIR)
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (!isClaimHeld(claim)) return false
    const current = observeGuard(root)
    if (
      current.state !== 'complete' ||
      expected.state !== 'complete' ||
      current.identity !== expected.identity ||
      current.token !== expected.token
    ) {
      return false
    }
    const trash = join(root, `.owner.guard.reclaimed.${randomUUID()}`)
    try {
      renameSync(guardPath, trash)
      try {
        rmSync(trash, { recursive: true, force: true })
      } catch {
        // The unique trash path is harmless; the guard path is already free.
      }
      return true
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT') return false
      if (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY') throw error
      sleepSync(5)
    }
  }
  throw new OwnershipError('coordinator-active', 'openspec-issues: owner guard cannot be removed')
}

function removeIncompleteGuard(
  root: string,
  expected: GuardObservation,
  claim: GuardClaim,
): boolean {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (!isClaimHeld(claim)) return false
    const current = observeGuard(root)
    if (
      current.state !== 'incomplete' ||
      expected.state !== 'incomplete' ||
      current.identity !== expected.identity
    ) {
      return false
    }
    try {
      rmdirSync(join(root, GUARD_DIR))
      return true
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT' || code === 'ENOTEMPTY' || code === 'EEXIST') return false
      if (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY') throw error
      sleepSync(5)
    }
  }
  throw new OwnershipError('coordinator-active', 'openspec-issues: owner guard cannot be removed')
}

function removeGuardUnderClaim(
  root: string,
  expected: GuardObservation,
  claim: GuardClaim,
): boolean {
  return expected.state === 'complete'
    ? removeCompleteGuard(root, expected, claim)
    : removeIncompleteGuard(root, expected, claim)
}

function recoverStaleGuard(
  root: string,
  observed: GuardObservation,
  staleMs: number,
  options: AcquireOwnerOptions,
): boolean {
  if (observed.state === 'absent') return false
  const claim = acquireGuardClaim(root, observed.identity, options)
  if (claim === undefined) return false
  try {
    if (!isClaimHeld(claim)) return false
    const current = observeGuard(root)
    if (
      current.state === 'absent' ||
      current.state !== observed.state ||
      current.identity !== observed.identity ||
      !isStaleGuard(current, staleMs)
    ) {
      return false
    }
    return removeGuardUnderClaim(root, current, claim)
  } finally {
    releaseGuardClaim(root, claim)
  }
}

function removeOwnGuard(root: string, token: string, options: AcquireOwnerOptions): void {
  const observed = observeGuard(root)
  if (observed.state !== 'complete' || observed.token !== token) return
  const claim = acquireGuardClaim(root, observed.identity, options)
  if (claim === undefined) return
  try {
    if (!isClaimHeld(claim)) return
    const current = observeGuard(root)
    if (
      current.state !== 'complete' ||
      current.identity !== observed.identity ||
      current.token !== token
    ) {
      return
    }
    removeCompleteGuard(root, current, claim)
  } finally {
    releaseGuardClaim(root, claim)
  }
}

function removeIncompleteGuardUnderClaim(root: string, identity: string, claim: GuardClaim): void {
  try {
    if (!isClaimHeld(claim)) return
    const current = observeGuard(root)
    if (current.state !== 'incomplete' || current.identity !== identity) return
    rmdirSync(join(root, GUARD_DIR))
  } catch {
    // A leftover incomplete guard is recovered by staleness; never remove a different instance.
  }
}

function publishGuardToken(
  root: string,
  options: AcquireOwnerOptions,
): { token: string } | undefined {
  const guardPath = join(root, GUARD_DIR)
  const tokenPath = join(guardPath, GUARD_TOKEN)
  const incomplete = observeGuard(root)
  if (incomplete.state !== 'incomplete') return undefined
  const identity = incomplete.identity
  options.afterGuardCreated?.({ identity, path: guardPath })
  const claim = acquireGuardClaim(root, identity, options)
  if (claim === undefined) return undefined
  let published = false
  let temporary: string | undefined
  try {
    if (!isClaimHeld(claim)) return undefined
    const current = observeGuard(root)
    if (current.state !== 'incomplete' || current.identity !== identity) return undefined
    const token = randomUUID()
    temporary = join(guardPath, `.token.${randomUUID()}.tmp`)
    writeFileSync(temporary, token, { encoding: 'utf8', flag: 'wx' })
    if (!isClaimHeld(claim)) return undefined
    const before = observeGuard(root)
    if (before.state !== 'incomplete' || before.identity !== identity) return undefined
    try {
      linkSync(temporary, tokenPath)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return undefined
      throw error
    }
    published = true
    return { token }
  } finally {
    if (temporary !== undefined) {
      try {
        unlinkSync(temporary)
      } catch {
        // The unique temporary name is harmless and the owning guard is checked below.
      }
    }
    if (!published) removeIncompleteGuardUnderClaim(root, identity, claim)
    releaseGuardClaim(root, claim)
  }
}

function acquireGuard(root: string, options: AcquireOwnerOptions): { token: string } {
  const guardPath = join(root, GUARD_DIR)
  const timeout = options.guardTimeoutMs ?? 5000
  const staleMs = options.guardStaleMs ?? 30_000
  const started = Date.now()
  while (true) {
    let created = false
    try {
      mkdirSync(guardPath)
      created = true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
    if (created) {
      const guard = publishGuardToken(root, options)
      if (guard !== undefined) return guard
    }
    const observed = observeGuard(root)
    if (observed.state === 'absent') continue
    if (isStaleGuard(observed, staleMs)) {
      options.onGuardStale?.({
        identity: observed.identity,
        ...(observed.state === 'complete' ? { token: observed.token } : {}),
      })
      if (recoverStaleGuard(root, observed, staleMs, options)) continue
    }
    if (Date.now() - started >= timeout) {
      throw new OwnershipError(
        'coordinator-active',
        'openspec-issues: ownership transition is busy',
      )
    }
    sleepSync(5)
  }
}

/** Serialize the short ownership transition itself. The guard is never held across provider work. */
function withOwnershipGuard<T>(root: string, options: AcquireOwnerOptions, run: () => T): T {
  const guard = acquireGuard(root, options)
  try {
    return run()
  } finally {
    removeOwnGuard(root, guard.token, options)
  }
}

function writeEpochAtomic(
  root: string,
  epochPath: string,
  epoch: number,
  rename: (from: string, to: string) => void,
): void {
  const temporary = join(root, `owner.epoch.${randomUUID()}.tmp`)
  writeFileSync(temporary, `${JSON.stringify({ epoch })}\n`, 'utf8')
  try {
    rename(temporary, epochPath)
  } catch (error) {
    try {
      unlinkSync(temporary)
    } catch {
      // Existing epoch remains authoritative.
    }
    throw error
  }
}

/** Acquire the one local writer lock and fence later work by a monotonic epoch. */
export function acquireOwner(root: string, options: AcquireOwnerOptions = {}): OwnerLease {
  mkdirSync(root, { recursive: true })
  const lockPath = join(root, 'owner.lock')
  const epochPath = join(root, 'owner.epoch.json')
  const ownerId = options.ownerId ?? randomUUID()
  const pid = options.pid ?? process.pid
  const isAlive = options.isAlive ?? defaultIsAlive
  const now = options.now ?? (() => new Date().toISOString())
  const rename = options.renameSync ?? renameSync

  const epoch = withOwnershipGuard(root, options, () => {
    const existing = readLock(lockPath)
    const persisted = readEpoch(epochPath)
    if (existing !== undefined) {
      if (isAlive(existing.pid)) {
        throw new OwnershipError(
          'coordinator-active',
          'openspec-issues: another live coordinator owns this state directory',
        )
      }
      try {
        unlinkSync(lockPath)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
    }
    const next = Math.max(persisted, existing?.epoch ?? 0) + 1
    const lock: LockRecord = { ownerId, pid, epoch: next, acquiredAt: now() }
    try {
      writeFileSync(lockPath, `${JSON.stringify(lock)}\n`, { flag: 'wx', encoding: 'utf8' })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new OwnershipError(
          'coordinator-active',
          'openspec-issues: another live coordinator owns this state directory',
        )
      }
      throw error
    }
    try {
      writeEpochAtomic(root, epochPath, next, rename)
    } catch (error) {
      try {
        const current = readLock(lockPath)
        if (current?.ownerId === ownerId && current.pid === pid && current.epoch === next) {
          unlinkSync(lockPath)
        }
      } catch {
        // Preserve the epoch write failure; the owned lock already fences this lease.
      }
      throw error
    }
    return next
  })

  let active = true
  const assertCurrent = (): void => {
    if (!active) {
      throw new OwnershipError(
        'stale-owner',
        'openspec-issues: this owner lease was released or superseded',
      )
    }
    const current = readLock(lockPath)
    if (
      current === undefined ||
      current.ownerId !== ownerId ||
      current.pid !== pid ||
      current.epoch !== epoch
    ) {
      active = false
      throw new OwnershipError('stale-owner', 'openspec-issues: this owner lease was superseded')
    }
  }
  return {
    ownerId,
    epoch,
    assertCurrent,
    async guard<T>(run: () => Promise<T> | T): Promise<T> {
      assertCurrent()
      return await run()
    },
    release(): void {
      if (!active) return
      active = false
      withOwnershipGuard(root, options, () => {
        const current = readLock(lockPath)
        if (current?.ownerId === ownerId && current.pid === pid && current.epoch === epoch) {
          unlinkSync(lockPath)
        }
      })
    },
    get released(): boolean {
      return !active
    },
  }
}
