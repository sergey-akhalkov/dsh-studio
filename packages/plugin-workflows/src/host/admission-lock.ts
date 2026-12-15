import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

/**
 * Cross-process advisory file lock in one workspace's `.dsh/workflows` store.
 * The lock directory is published atomically together with its owner token;
 * only the token's owner releases it, and a dead owner is reclaimed only when
 * the OS proves its process is gone. Acquisition is bounded and honors a stop.
 */

export class AdmissionLockError extends Error {
  override readonly name = 'AdmissionLockError'
}

export interface FileLockOptions {
  readonly timeoutMs?: number
  readonly pollMs?: number
  /** A lock older than this is reclaimed even when its owner PID is still alive. */
  readonly staleMs?: number
  readonly signal?: AbortSignal
  readonly stopped?: () => boolean
}

const DEFAULT_TIMEOUT_MS = 5_000
const DEFAULT_POLL_MS = 20
const DEFAULT_STALE_MS = 120_000

const sleep = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds))

export function fileLockPath(workspace: string, name: string): string {
  if (!/^[A-Za-z0-9._-]+$/u.test(name)) throw new AdmissionLockError('invalid lock name')
  return join(workspace, '.dsh', 'workflows', 'locks', `${name}.lock`)
}

async function ownerInfo(
  lock: string,
): Promise<{ readonly pid: number; readonly at?: number } | undefined> {
  try {
    const parsed: unknown = JSON.parse(await readFile(join(lock, 'owner.json'), 'utf8'))
    if (typeof parsed !== 'object' || parsed === null) return undefined
    const record = parsed as { pid?: unknown; at?: unknown }
    const pid = record.pid
    if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return undefined
    return {
      pid,
      ...(typeof record.at === 'number' && Number.isFinite(record.at) ? { at: record.at } : {}),
    }
  } catch {
    return undefined
  }
}

/** True only when the recorded owner process is proven dead. */
async function ownerIsDead(lock: string, staleMs: number): Promise<boolean> {
  const owner = await ownerInfo(lock)
  if (owner === undefined) return false
  if (owner.at !== undefined && Date.now() - owner.at >= staleMs) return true
  try {
    process.kill(owner.pid, 0)
    return false
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH'
  }
}

export async function acquireFileLock(
  workspace: string,
  name: string,
  options: FileLockOptions = {},
): Promise<() => Promise<void>> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS
  const staleMs = options.staleMs ?? DEFAULT_STALE_MS
  const lock = fileLockPath(workspace, name)
  const token = `${String(process.pid)}-${randomUUID()}`
  const staged = `${lock}.${token}.tmp`
  const deadline = Date.now() + timeoutMs
  await mkdir(dirname(lock), { recursive: true })
  await mkdir(staged)
  try {
    await writeFile(
      join(staged, 'owner.json'),
      JSON.stringify({ token, pid: process.pid, at: Date.now() }),
    )
  } catch (error) {
    await rm(staged, { recursive: true, force: true })
    throw new AdmissionLockError(`the workflow lock owner could not be written: ${String(error)}`)
  }
  const cancelled = (): boolean => options.signal?.aborted === true || options.stopped?.() === true
  const release = async (): Promise<void> => {
    let owner: unknown
    try {
      owner = JSON.parse(await readFile(join(lock, 'owner.json'), 'utf8'))
    } catch {
      return
    }
    if (
      typeof owner !== 'object' ||
      owner === null ||
      (owner as { token?: unknown }).token !== token
    ) {
      return
    }
    const released = `${lock}.released.${token}`
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try {
        await rename(lock, released)
        await rm(released, { recursive: true, force: true })
        return
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES' || code === 'ENOTEMPTY') {
          // A concurrent attempt on the same directory is transient on Windows.
          await sleep(5)
          continue
        }
        // A successor already replaced the lock or the store moved; never remove it.
        return
      }
    }
  }
  for (;;) {
    if (cancelled()) {
      await rm(staged, { recursive: true, force: true })
      throw new AdmissionLockError('the lock wait was stopped')
    }
    try {
      await rename(staged, lock)
      return release
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'EEXIST' && code !== 'EPERM' && code !== 'ENOTEMPTY' && code !== 'EACCES') {
        await rm(staged, { recursive: true, force: true })
        throw new AdmissionLockError(`the workflow lock could not be taken: ${String(error)}`)
      }
      if (await ownerIsDead(lock, staleMs)) {
        // Move the dead lock aside atomically so a concurrent reclaimer never
        // deletes the live lock another process just published.
        const dead = `${lock}.dead.${token}`
        try {
          await rename(lock, dead)
          await rm(dead, { recursive: true, force: true })
          continue
        } catch {
          // Another process reclaimed or the owner changed; retry under bounds.
        }
      }
      if (Date.now() >= deadline) {
        await rm(staged, { recursive: true, force: true })
        throw new AdmissionLockError('the workflow lock is held by another process')
      }
      await sleep(pollMs)
    }
  }
}
