import { randomUUID } from 'node:crypto'
import {
  mkdirSync,
  readFileSync,
  renameSync as nodeRenameSync,
  rmdirSync,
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

interface GuardRecord {
  readonly pid: number
  readonly token: string
  readonly acquiredAt: number
}

export interface AcquireOwnerOptions {
  ownerId?: string
  pid?: number
  isAlive?: (pid: number) => boolean
  now?: () => string
  renameSync?: (from: string, to: string) => void
  guardTimeoutMs?: number
  guardStaleMs?: number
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
    throw new OwnershipError('invalid-lock', 'openspec-issues: owner lock is unreadable; refusing to reset it')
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
  const epoch = typeof value === 'object' && value !== null ? (value as { epoch?: unknown }).epoch : undefined
  if (typeof epoch !== 'number' || !Number.isInteger(epoch) || epoch < 0) {
    throw new OwnershipError('invalid-epoch', 'openspec-issues: owner epoch is invalid')
  }
  return epoch
}

function readGuard(guardDir: string): GuardRecord | undefined {
  try {
    const value = JSON.parse(readFileSync(join(guardDir, 'guard.json'), 'utf8')) as Partial<GuardRecord>
    if (
      typeof value.pid !== 'number' ||
      !Number.isInteger(value.pid) ||
      typeof value.token !== 'string' ||
      typeof value.acquiredAt !== 'number'
    ) {
      return undefined
    }
    return { pid: value.pid, token: value.token, acquiredAt: value.acquiredAt }
  } catch {
    return undefined
  }
}

/** Serialize the short ownership transition itself. The guard is never held across provider work. */
function withOwnershipGuard<T>(
  root: string,
  options: AcquireOwnerOptions,
  run: () => T,
): T {
  const guardDir = join(root, 'owner.guard')
  const pid = options.pid ?? process.pid
  const isAlive = options.isAlive ?? defaultIsAlive
  const token = randomUUID()
  const timeout = options.guardTimeoutMs ?? 5000
  const staleMs = options.guardStaleMs ?? 30_000
  const started = Date.now()
  let acquired = false
  while (Date.now() - started <= timeout) {
    try {
      mkdirSync(guardDir)
      writeFileSync(join(guardDir, 'guard.json'), JSON.stringify({ pid, token, acquiredAt: Date.now() }), 'utf8')
      acquired = true
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      const guard = readGuard(guardDir)
      const age = guard === undefined ? Date.now() - (statSync(guardDir).mtimeMs || Date.now()) : Date.now() - guard.acquiredAt
      if (guard !== undefined && !isAlive(guard.pid) && age > staleMs) {
        try {
          const stale = join(root, `owner.guard.stale.${randomUUID()}`)
          nodeRenameSync(guardDir, stale)
          try {
            unlinkSync(join(stale, 'guard.json'))
          } catch {
            // A stale guard is already harmless once renamed out of the fixed path.
          }
          try {
            rmdirSync(stale)
          } catch {
            // Leave an unexpected foreign entry instead of deleting it.
          }
        } catch {
          // Another process moved it first; retry the atomic mkdir.
        }
        continue
      }
      sleepSync(5)
    }
  }
  if (!acquired) {
    throw new OwnershipError('coordinator-active', 'openspec-issues: ownership transition is busy')
  }
  try {
    return run()
  } finally {
    const guard = readGuard(guardDir)
    if (guard?.token === token) {
      try {
        unlinkSync(join(guardDir, 'guard.json'))
        rmdirSync(guardDir)
      } catch {
        // Never remove a guard owned by another token.
      }
    }
  }
}

function writeEpochAtomic(root: string, epochPath: string, epoch: number, rename: (from: string, to: string) => void): void {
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
  const rename = options.renameSync ?? nodeRenameSync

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
      unlinkSync(lockPath)
    }
    const next = Math.max(persisted, existing?.epoch ?? 0) + 1
    writeEpochAtomic(root, epochPath, next, rename)
    const lock: LockRecord = { ownerId, pid, epoch: next, acquiredAt: now() }
    writeFileSync(lockPath, `${JSON.stringify(lock)}\n`, { flag: 'wx', encoding: 'utf8' })
    return next
  })

  let active = true
  const assertCurrent = (): void => {
    if (!active) {
      throw new OwnershipError('stale-owner', 'openspec-issues: this owner lease was released or superseded')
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
