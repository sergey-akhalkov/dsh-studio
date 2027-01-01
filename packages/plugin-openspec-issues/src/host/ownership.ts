import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export class OwnershipError extends Error {
  constructor(
    readonly code: 'coordinator-active' | 'stale-owner' | 'invalid-lock',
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
  ownerId: string
  pid: number
  epoch: number
  acquiredAt: string
}

export interface AcquireOwnerOptions {
  ownerId?: string
  pid?: number
  isAlive?: (pid: number) => boolean
  now?: () => string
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

function readLock(lockPath: string): LockRecord | undefined {
  let text: string
  try {
    text = readFileSync(lockPath, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
  try {
    const value = JSON.parse(text) as Partial<LockRecord>
    if (
      typeof value.ownerId !== 'string' ||
      typeof value.pid !== 'number' ||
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
  try {
    const value = JSON.parse(readFileSync(epochPath, 'utf8')) as { epoch?: unknown }
    return typeof value.epoch === 'number' && Number.isInteger(value.epoch) && value.epoch >= 0
      ? value.epoch
      : 0
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0
    return 0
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
  let existing = readLock(lockPath)
  let persisted = readEpoch(epochPath)
  if (existing !== undefined) {
    if (isAlive(existing.pid)) {
      throw new OwnershipError(
        'coordinator-active',
        'openspec-issues: another live coordinator owns this state directory',
      )
    }
    unlinkSync(lockPath)
    persisted = Math.max(persisted, existing.epoch)
    existing = undefined
  }
  const epoch = persisted + 1
  const lock: LockRecord = { ownerId, pid, epoch, acquiredAt: now() }
  try {
    writeFileSync(lockPath, `${JSON.stringify(lock)}\n`, { flag: 'wx', encoding: 'utf8' })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new OwnershipError(
        'coordinator-active',
        'openspec-issues: another coordinator acquired this state directory',
      )
    }
    throw error
  }
  writeFileSync(epochPath, `${JSON.stringify({ epoch })}\n`, 'utf8')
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
      try {
        const current = readLock(lockPath)
        if (current?.ownerId === ownerId && current.epoch === epoch) unlinkSync(lockPath)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
      writeFileSync(epochPath, `${JSON.stringify({ epoch })}\n`, 'utf8')
    },
    get released(): boolean {
      return !active
    },
  }
}
