import { createHash, randomUUID } from 'node:crypto'
import {
  access,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  rmdir,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { RuntimeLease } from './contracts.js'

export class LeaseFenceError extends Error {
  override readonly name: string = 'LeaseFenceError'
}

/** The internal lease lock is held elsewhere; retry outside the host handler path. */
export class LeaseBusyError extends LeaseFenceError {
  override readonly name = 'LeaseBusyError'
  readonly retryable = true
}

export interface LeaseManagerOptions {
  readonly ttlMs?: number
  readonly now?: () => number
  /** Supplies the store revision bound into the lease; a moved revision fails the fence. */
  readonly fence?: () => string | Promise<string>
  /** Wait for the internal lease lock on renew/release/verify/withFence; lower it for off-host retries. */
  readonly lockWaitMs?: number
}

const DEFAULT_TTL_MS = 30_000
const LOCK_RETRY_MS = 5
const LOCK_WAIT_MS = 200
const LOCK_STALE_MS = 120_000
const LEASE_FILE = 'lease.json'
const EPOCH_FILE = 'epoch.json'
const LOCK_DIR = 'lease.lock'

const sleep = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds))

function errno(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException).code
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

function leaseDigest(lease: RuntimeLease): string {
  return sha256(JSON.stringify([lease.ownerId, lease.epoch, lease.expiresAt, lease.storeRevision]))
}

function epochDigest(epoch: number): string {
  return sha256(`epoch:${String(epoch)}`)
}

function validLease(value: unknown): RuntimeLease | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const raw = value as Record<string, unknown>
  if (typeof raw.ownerId !== 'string' || raw.ownerId.length === 0) return undefined
  if (typeof raw.epoch !== 'number' || !Number.isInteger(raw.epoch) || raw.epoch < 1)
    return undefined
  if (typeof raw.expiresAt !== 'number' || !Number.isFinite(raw.expiresAt)) return undefined
  if (typeof raw.storeRevision !== 'string') return undefined
  return {
    ownerId: raw.ownerId,
    epoch: raw.epoch,
    expiresAt: raw.expiresAt,
    storeRevision: raw.storeRevision,
  }
}

function sameLease(left: RuntimeLease, right: RuntimeLease): boolean {
  return (
    left.ownerId === right.ownerId &&
    left.epoch === right.epoch &&
    left.expiresAt === right.expiresAt &&
    left.storeRevision === right.storeRevision
  )
}

async function syncDir(directory: string): Promise<void> {
  try {
    const handle = await open(directory, 'r')
    try {
      await handle.sync()
    } finally {
      await handle.close()
    }
  } catch {
    // Directory fsync is unavailable on Windows and some filesystems.
  }
}

async function writeFileAtomic(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const temporary = `${path}.${String(process.pid)}.${randomUUID()}.tmp`
  const handle = await open(temporary, 'w')
  try {
    await handle.writeFile(content, 'utf8')
    await handle.sync()
  } catch (error) {
    await handle.close().catch(() => undefined)
    await rm(temporary, { force: true }).catch(() => undefined)
    throw error
  }
  await handle.close()
  try {
    for (let attempt = 0; ; attempt += 1) {
      try {
        await rename(temporary, path)
        break
      } catch (error) {
        const code = errno(error)
        if (attempt >= 9 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) {
          throw error
        }
        await sleep(LOCK_RETRY_MS)
      }
    }
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined)
    throw error
  }
  await syncDir(dirname(path))
}

async function removeEmptyLockDir(lockDir: string): Promise<boolean> {
  try {
    await rmdir(lockDir)
    return true
  } catch (error) {
    return errno(error) === 'ENOENT'
  }
}

async function markerExists(marker: string): Promise<boolean> {
  try {
    await access(marker)
    return true
  } catch {
    return false
  }
}

/** Remove only the exact dead owner file; a successor's owner file is never touched. */
async function reclaimLock(lockDir: string): Promise<boolean> {
  let entries: string[]
  try {
    entries = await readdir(lockDir)
  } catch (error) {
    return errno(error) === 'ENOENT'
  }
  if (entries.length === 0) return removeEmptyLockDir(lockDir)
  const owners = entries.filter((entry) => /^owner\..+\.json$/u.test(entry))
  if (owners.length !== 1) return false
  const entry = owners[0]
  if (entry === undefined) return false
  let owner: { pid?: unknown; token?: unknown }
  try {
    const parsed: unknown = JSON.parse(await readFile(join(lockDir, entry), 'utf8'))
    if (typeof parsed !== 'object' || parsed === null) return false
    owner = parsed as { pid?: unknown; token?: unknown }
  } catch {
    return false
  }
  const pid = owner.pid
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return false
  const token = typeof owner.token === 'string' ? owner.token : undefined
  const marker = token === undefined ? undefined : `${lockDir}.released.${token}`
  let dead = marker !== undefined && (await markerExists(marker))
  if (!dead) {
    try {
      process.kill(pid, 0)
    } catch (error) {
      dead = errno(error) === 'ESRCH'
    }
  }
  if (!dead) {
    try {
      const info = await stat(join(lockDir, entry))
      if (Date.now() - info.mtimeMs >= LOCK_STALE_MS) dead = true
    } catch {
      return false
    }
  }
  if (!dead) return false
  try {
    await unlink(join(lockDir, entry))
  } catch (error) {
    if (errno(error) !== 'ENOENT') return false
  }
  const removed = await removeEmptyLockDir(lockDir)
  if (removed && marker !== undefined) await rm(marker, { force: true }).catch(() => undefined)
  return removed
}

interface LockHandle {
  readonly release: () => Promise<void>
}

async function releaseLock(lockDir: string, token: string, ownerEntry: string): Promise<void> {
  const ownerPath = join(lockDir, ownerEntry)
  let removed = false
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      await unlink(ownerPath)
      removed = true
      break
    } catch (error) {
      const code = errno(error)
      if (code === 'ENOENT') return
      if (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES' || code === 'ENOTEMPTY') {
        await sleep(5)
        continue
      }
      return
    }
  }
  if (!removed) {
    await writeFile(`${lockDir}.released.${token}`, '').catch(() => undefined)
    return
  }
  await removeEmptyLockDir(lockDir)
}

async function acquireLock(leaseDir: string, waitMs: number): Promise<LockHandle | undefined> {
  const lockDir = join(leaseDir, LOCK_DIR)
  const token = `${String(process.pid)}-${randomUUID()}`
  const ownerEntry = `owner.${token}.json`
  const staged = join(leaseDir, `.lease-lock.${token}.tmp`)
  await mkdir(leaseDir, { recursive: true })
  await mkdir(staged)
  try {
    await writeFile(
      join(staged, ownerEntry),
      JSON.stringify({ token, pid: process.pid, at: Date.now() }),
    )
  } catch (error) {
    await rm(staged, { recursive: true, force: true }).catch(() => undefined)
    throw error
  }
  const deadline = Date.now() + waitMs
  try {
    for (;;) {
      try {
        await rename(staged, lockDir)
        return { release: () => releaseLock(lockDir, token, ownerEntry) }
      } catch (error) {
        const code = errno(error)
        if (code !== 'EEXIST' && code !== 'EPERM' && code !== 'ENOTEMPTY' && code !== 'EACCES') {
          throw error
        }
        if (await reclaimLock(lockDir)) continue
        if (Date.now() >= deadline) {
          await rm(staged, { recursive: true, force: true }).catch(() => undefined)
          return undefined
        }
        await sleep(LOCK_RETRY_MS)
      }
    }
  } catch (error) {
    await rm(staged, { recursive: true, force: true }).catch(() => undefined)
    throw error
  }
}

export class LeaseManager {
  readonly leaseDir: string
  readonly ownerId: string
  private readonly ttlMs: number
  private readonly now: () => number
  private readonly fence: (() => string | Promise<string>) | undefined
  private readonly lockWaitMs: number

  constructor(leaseDir: string, ownerId: string, options: LeaseManagerOptions = {}) {
    if (leaseDir.length === 0) throw new Error('leaseDir is required')
    if (ownerId.length === 0) throw new Error('ownerId is required')
    const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) throw new Error('ttlMs must be positive')
    const lockWaitMs = options.lockWaitMs ?? LOCK_WAIT_MS
    if (!Number.isFinite(lockWaitMs) || lockWaitMs < 0) {
      throw new Error('lockWaitMs must be non-negative')
    }
    this.leaseDir = leaseDir
    this.ownerId = ownerId
    this.ttlMs = ttlMs
    this.now = options.now ?? Date.now
    this.fence = options.fence
    this.lockWaitMs = lockWaitMs
  }

  private get leasePath(): string {
    return join(this.leaseDir, LEASE_FILE)
  }

  private get epochPath(): string {
    return join(this.leaseDir, EPOCH_FILE)
  }

  private owns(lease: RuntimeLease): RuntimeLease | undefined {
    const candidate = validLease(lease)
    return candidate !== undefined && candidate.ownerId === this.ownerId ? candidate : undefined
  }

  private async readLeaseFile(): Promise<RuntimeLease | undefined> {
    let text: string
    try {
      text = await readFile(this.leasePath, 'utf8')
    } catch {
      return undefined
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      return undefined
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined
    const record = parsed as Record<string, unknown>
    if (record.v !== 1) return undefined
    const lease = validLease(record.lease)
    if (lease === undefined) return undefined
    if (typeof record.checksum !== 'string' || record.checksum !== leaseDigest(lease)) {
      return undefined
    }
    return lease
  }

  private async writeLease(lease: RuntimeLease): Promise<void> {
    await writeFileAtomic(
      this.leasePath,
      JSON.stringify({ v: 1, lease, checksum: leaseDigest(lease) }),
    )
  }

  private async readEpochFile(): Promise<number | undefined> {
    let text: string
    try {
      text = await readFile(this.epochPath, 'utf8')
    } catch {
      return undefined
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      return undefined
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined
    const record = parsed as Record<string, unknown>
    if (record.v !== 1) return undefined
    const epoch = record.epoch
    if (typeof epoch !== 'number' || !Number.isInteger(epoch) || epoch < 1) return undefined
    if (typeof record.checksum !== 'string' || record.checksum !== epochDigest(epoch)) {
      return undefined
    }
    return epoch
  }

  private async writeEpoch(epoch: number): Promise<void> {
    await writeFileAtomic(
      this.epochPath,
      JSON.stringify({ v: 1, epoch, checksum: epochDigest(epoch) }),
    )
  }

  private async readRevision(): Promise<string | undefined> {
    if (this.fence === undefined) return ''
    try {
      const revision = await this.fence()
      return typeof revision === 'string' ? revision : undefined
    } catch {
      return undefined
    }
  }

  private async checkFenceLocked(candidate: RuntimeLease): Promise<boolean> {
    const at = this.now()
    if (candidate.ownerId !== this.ownerId || candidate.expiresAt <= at) return false
    const current = await this.readLeaseFile()
    if (current === undefined || !sameLease(current, candidate)) return false
    if (current.expiresAt <= at || current.ownerId !== this.ownerId) return false
    // An epoch counter ahead of the lease file means the lease was superseded or rolled back.
    if ((await this.readEpochFile()) !== current.epoch) return false
    if (this.fence === undefined) return true
    try {
      return (await this.fence()) === current.storeRevision
    } catch {
      return false
    }
  }

  async read(): Promise<RuntimeLease | undefined> {
    return await this.readLeaseFile()
  }

  async acquire(expectedEpoch?: number): Promise<RuntimeLease | undefined> {
    // One lock attempt only: a busy internal lock must not delay the caller.
    const lock = await acquireLock(this.leaseDir, 0)
    if (lock === undefined) return undefined
    try {
      const at = this.now()
      const existing = await this.readLeaseFile()
      const counter = await this.readEpochFile()
      // shortcut: losing both epoch.json and lease.json resets the epoch to 1; upgrade to an append-only epoch log if that matters.
      const currentEpoch = Math.max(counter ?? 0, existing?.epoch ?? 0)
      if (expectedEpoch !== undefined && expectedEpoch !== currentEpoch) return undefined
      const leaseFileCurrent =
        existing !== undefined && counter !== undefined && counter === existing.epoch
      if (existing !== undefined && existing.expiresAt > at && leaseFileCurrent) {
        return existing.ownerId === this.ownerId ? existing : undefined
      }
      const storeRevision = await this.readRevision()
      if (storeRevision === undefined) return undefined
      const next: RuntimeLease = {
        ownerId: this.ownerId,
        epoch: currentEpoch + 1,
        expiresAt: at + this.ttlMs,
        storeRevision,
      }
      await this.writeEpoch(next.epoch)
      await this.writeLease(next)
      return next
    } finally {
      await lock.release()
    }
  }

  async renew(lease: RuntimeLease): Promise<RuntimeLease | undefined> {
    const candidate = this.owns(lease)
    if (candidate === undefined) return undefined
    const lock = await acquireLock(this.leaseDir, this.lockWaitMs)
    if (lock === undefined) return undefined
    try {
      const at = this.now()
      const current = await this.readLeaseFile()
      const counter = await this.readEpochFile()
      if (
        current === undefined ||
        !sameLease(current, candidate) ||
        current.ownerId !== this.ownerId ||
        current.epoch !== candidate.epoch ||
        current.expiresAt <= at ||
        counter !== current.epoch
      ) {
        return undefined
      }
      const storeRevision = await this.readRevision()
      if (storeRevision === undefined) return undefined
      const next: RuntimeLease = {
        ownerId: this.ownerId,
        epoch: current.epoch,
        expiresAt: at + this.ttlMs,
        storeRevision,
      }
      await this.writeLease(next)
      return next
    } finally {
      await lock.release()
    }
  }

  async release(lease: RuntimeLease): Promise<boolean> {
    const candidate = this.owns(lease)
    if (candidate === undefined) return false
    const lock = await acquireLock(this.leaseDir, this.lockWaitMs)
    if (lock === undefined) return false
    try {
      const current = await this.readLeaseFile()
      const counter = await this.readEpochFile()
      if (
        current === undefined ||
        !sameLease(current, candidate) ||
        current.ownerId !== candidate.ownerId ||
        current.epoch !== candidate.epoch ||
        counter !== current.epoch
      ) {
        return false
      }
      try {
        await unlink(this.leasePath)
      } catch (error) {
        if (errno(error) === 'ENOENT') return false
        throw error
      }
      await syncDir(this.leaseDir)
      return true
    } finally {
      await lock.release()
    }
  }

  async isCurrent(lease: RuntimeLease): Promise<boolean> {
    const candidate = this.owns(lease)
    if (candidate === undefined) return false
    const at = this.now()
    if (candidate.expiresAt <= at) return false
    const current = await this.readLeaseFile()
    if (
      current === undefined ||
      current.expiresAt <= at ||
      !sameLease(current, candidate) ||
      (await this.readEpochFile()) !== current.epoch
    ) {
      return false
    }
    if (this.fence === undefined) return true
    try {
      return (await this.fence()) === current.storeRevision
    } catch {
      return false
    }
  }

  async verifyFence(lease: RuntimeLease): Promise<boolean> {
    const candidate = this.owns(lease)
    if (candidate === undefined) return false
    const lock = await acquireLock(this.leaseDir, this.lockWaitMs)
    if (lock === undefined) return false
    try {
      return await this.checkFenceLocked(candidate)
    } finally {
      await lock.release()
    }
  }

  /** Runs fn under the exclusive lease lock; fn must not call lease mutators itself. */
  async withFence<T>(lease: RuntimeLease, fn: (lease: RuntimeLease) => T | Promise<T>): Promise<T> {
    const candidate = this.owns(lease)
    if (candidate === undefined) throw new LeaseFenceError('lease is not owned by this manager')
    const lock = await acquireLock(this.leaseDir, this.lockWaitMs)
    if (lock === undefined) throw new LeaseBusyError('lease lock is busy')
    try {
      if (!(await this.checkFenceLocked(candidate))) {
        throw new LeaseFenceError('lease is stale or fenced')
      }
      return await fn(candidate)
    } finally {
      await lock.release()
    }
  }
}
