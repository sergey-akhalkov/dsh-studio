import { createHash, randomUUID } from 'node:crypto'
import {
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { createServer, type Server } from 'node:net'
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
  now?: () => string
  renameSync?: (from: string, to: string) => void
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
      !Number.isSafeInteger(value.pid) ||
      typeof value.epoch !== 'number' ||
      !Number.isSafeInteger(value.epoch) ||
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
  if (typeof epoch !== 'number' || !Number.isSafeInteger(epoch) || epoch < 0) {
    throw new OwnershipError('invalid-epoch', 'openspec-issues: owner epoch is invalid')
  }
  return epoch
}

type LeaseTarget = { kind: 'path'; path: string } | { kind: 'port'; port: number }

function leaseTarget(canonicalRoot: string): LeaseTarget {
  const id = createHash('sha256').update(canonicalRoot).digest('hex')
  if (process.platform === 'win32') {
    return { kind: 'path', path: `\\\\.\\pipe\\dsh-openspec-issues-${id}` }
  }
  if (process.platform === 'linux') {
    return { kind: 'path', path: `\0dsh-openspec-issues-${id}` }
  }
  return {
    kind: 'port',
    port: 49_152 + (Number.parseInt(id.slice(0, 8), 16) % (65_535 - 49_152 + 1)),
  }
}

function listenLease(target: LeaseTarget): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = createServer((socket) => socket.destroy())
    let settled = false
    const onError = (error: NodeJS.ErrnoException): void => {
      if (settled) return
      settled = true
      reject(
        error.code === 'EADDRINUSE' || error.code === 'EEXIST'
          ? new OwnershipError(
              'coordinator-active',
              'openspec-issues: another live coordinator owns this state directory',
            )
          : error,
      )
    }
    server.once('error', onError)
    const onListening = (): void => {
      if (settled) return
      settled = true
      server.off('error', onError)
      server.on('error', () => undefined)
      server.unref()
      resolve(server)
    }
    if (target.kind === 'path') server.listen({ path: target.path }, onListening)
    else server.listen({ port: target.port, host: '127.0.0.1' }, onListening)
  })
}

function writeJsonAtomic(
  root: string,
  target: string,
  value: unknown,
  rename: (from: string, to: string) => void,
): void {
  const temporary = join(root, `.owner.${randomUUID()}.tmp`)
  writeFileSync(temporary, `${JSON.stringify(value)}\n`, 'utf8')
  try {
    rename(temporary, target)
  } catch (error) {
    try {
      unlinkSync(temporary)
    } catch {
      // Existing durable state remains authoritative.
    }
    throw error
  }
}

/** Acquire the one local writer lease and fence later work by a monotonic epoch. */
export async function acquireOwner(
  root: string,
  options: AcquireOwnerOptions = {},
): Promise<OwnerLease> {
  mkdirSync(root, { recursive: true })
  const canonical = realpathSync.native(root)
  const key = process.platform === 'win32' ? canonical.toLowerCase() : canonical
  const listener = await listenLease(leaseTarget(key))
  const lockPath = join(canonical, 'owner.lock')
  const epochPath = join(canonical, 'owner.epoch.json')
  const ownerId = options.ownerId ?? randomUUID()
  const pid = options.pid ?? process.pid
  const now = options.now ?? (() => new Date().toISOString())
  const rename = options.renameSync ?? renameSync
  let epoch: number
  try {
    const existing = readLock(lockPath)
    const persisted = readEpoch(epochPath)
    const highest = Math.max(persisted, existing?.epoch ?? 0)
    if (!Number.isSafeInteger(highest) || highest >= Number.MAX_SAFE_INTEGER) {
      throw new OwnershipError('invalid-epoch', 'openspec-issues: owner epoch is exhausted')
    }
    epoch = highest + 1
    const lock: LockRecord = { ownerId, pid, epoch, acquiredAt: now() }
    writeJsonAtomic(canonical, lockPath, lock, rename)
    // Keep the new advisory lock on epoch-write failure so its higher epoch
    // remains the durable high-water mark for the next acquisition.
    writeJsonAtomic(canonical, epochPath, { epoch }, rename)
  } catch (error) {
    if (listener.listening) listener.close()
    throw error
  }

  let active = true
  const assertCurrent = (): void => {
    if (!active || !listener.listening) {
      active = false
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
        try {
          const current = readLock(lockPath)
          if (current?.ownerId === ownerId && current.pid === pid && current.epoch === epoch) {
            unlinkSync(lockPath)
          }
        } catch {
          // The advisory lock is unusable; closing the kernel lease releases ownership.
        }
      } finally {
        if (listener.listening) listener.close()
      }
    },
    get released(): boolean {
      return !active
    },
  }
}
