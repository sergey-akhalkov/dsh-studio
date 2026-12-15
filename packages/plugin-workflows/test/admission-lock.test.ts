import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { AdmissionLockError, acquireFileLock, fileLockPath } from '../src/host/admission-lock.ts'

const roots: string[] = []

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function workspace(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'workflows-admission-lock-'))
  roots.push(root)
  return root
}

describe('workspace admission file lock', () => {
  it('serializes two concurrent holders and releases only the owned lock', async () => {
    const root = await workspace()
    const order: string[] = []
    const first = await acquireFileLock(root, 'race')
    const secondPromise = acquireFileLock(root, 'race', { timeoutMs: 1_000, pollMs: 5 }).then(
      async (release) => {
        order.push('second')
        await release()
      },
    )
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(order).toEqual([])
    order.push('first')
    await first()
    await secondPromise
    expect(order).toEqual(['first', 'second'])
    await expect(stat(fileLockPath(root, 'race'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('reclaims only a provably dead owner and never releases another owner token', async () => {
    const root = await workspace()
    const stale = fileLockPath(root, 'stale')
    await mkdir(stale, { recursive: true })
    await writeFile(join(stale, 'owner.json'), JSON.stringify({ token: 'dead', pid: 2147483647 }))
    const release = await acquireFileLock(root, 'stale', { timeoutMs: 500, pollMs: 5 })
    await release()
    await expect(stat(stale)).rejects.toMatchObject({ code: 'ENOENT' })

    const live = fileLockPath(root, 'live')
    await mkdir(live, { recursive: true })
    await writeFile(
      join(live, 'owner.json'),
      JSON.stringify({ token: 'other-live', pid: process.pid }),
    )
    await expect(
      acquireFileLock(root, 'live', { timeoutMs: 60, pollMs: 5 }),
    ).rejects.toBeInstanceOf(AdmissionLockError)
    const kept = await acquireFileLock(root, 'own')
    await rm(live, { recursive: true, force: true })
    const ownPath = fileLockPath(root, 'own')
    await writeFile(
      join(ownPath, 'owner.json'),
      JSON.stringify({ token: 'successor', pid: process.pid }),
    )
    await kept()
    const owner = JSON.parse(await readFile(join(ownPath, 'owner.json'), 'utf8')) as {
      token: string
    }
    expect(owner.token).toBe('successor')
    await rm(ownPath, { recursive: true, force: true })
  })

  it('stops waiting promptly when the turn is cancelled', async () => {
    const root = await workspace()
    const lock = fileLockPath(root, 'stopped')
    await mkdir(lock, { recursive: true })
    await writeFile(join(lock, 'owner.json'), JSON.stringify({ token: 'live', pid: process.pid }))
    const controller = new AbortController()
    const started = Date.now()
    setTimeout(() => controller.abort(), 25)
    await expect(
      acquireFileLock(root, 'stopped', {
        timeoutMs: 2_000,
        pollMs: 5,
        signal: controller.signal,
      }),
    ).rejects.toBeInstanceOf(AdmissionLockError)
    expect(Date.now() - started).toBeLessThan(500)
  })

  it('reclaims a hung owner lock after its stale bound even when the PID is alive', async () => {
    const root = await workspace()
    const stale = fileLockPath(root, 'hung')
    await mkdir(stale, { recursive: true })
    await writeFile(
      join(stale, 'owner.json'),
      JSON.stringify({ token: 'hung-owner', pid: process.pid, at: Date.now() - 60_000 }),
    )
    // A fresh live lock with the same PID must not be reclaimed.
    const live = fileLockPath(root, 'fresh')
    await mkdir(live, { recursive: true })
    await writeFile(
      join(live, 'owner.json'),
      JSON.stringify({ token: 'fresh-owner', pid: process.pid, at: Date.now() }),
    )
    await expect(
      acquireFileLock(root, 'fresh', { timeoutMs: 40, pollMs: 5, staleMs: 120_000 }),
    ).rejects.toBeInstanceOf(AdmissionLockError)
    const release = await acquireFileLock(root, 'hung', {
      timeoutMs: 500,
      pollMs: 5,
      staleMs: 30_000,
    })
    await release()
    await expect(stat(stale)).rejects.toMatchObject({ code: 'ENOENT' })
    await rm(live, { recursive: true, force: true })
  })

  it('serializes two independent OS processes on one workspace', async () => {
    const root = await workspace()
    const child = fileURLToPath(new URL('./admission-lock-child.mjs', import.meta.url))
    const run = promisify(execFile)
    const outputs = await Promise.all([
      run(process.execPath, [child, root, 'a'], { cwd: process.cwd() }),
      run(process.execPath, [child, root, 'b'], { cwd: process.cwd() }),
    ])
    const intervals = outputs
      .map(
        ({ stdout }) =>
          JSON.parse(stdout.trim()) as {
            id: string
            acquiredAt: number
            releasedAt: number
          },
      )
      .sort((left, right) => left.acquiredAt - right.acquiredAt)
    expect(intervals).toHaveLength(2)
    expect(intervals[0]?.releasedAt).toBeLessThanOrEqual(intervals[1]?.acquiredAt ?? 0)
    expect(await readFile(join(root, 'count'), 'utf8')).toBe('2')
  })

  it('lets two OS processes reserve one review run and one activation under the shared hold', async () => {
    const root = await workspace()
    const key = randomBytes(32).toString('hex')
    const child = fileURLToPath(new URL('./review-race-child.mjs', import.meta.url))
    const run = promisify(execFile)
    const outputs = await Promise.all([
      run(process.execPath, [child, root, key, 'a'], { cwd: process.cwd() }),
      run(process.execPath, [child, root, key, 'b'], { cwd: process.cwd() }),
    ])
    const results = outputs.map(
      ({ stdout }) =>
        JSON.parse(stdout.trim()) as { created: boolean; runId: string; files?: number },
    )
    expect(results.filter((entry) => entry.created)).toHaveLength(1)
    expect(new Set(results.map((entry) => entry.runId)).size).toBe(1)
    expect((await readFile(join(root, 'activations.log'), 'utf8')).trim().split('\n')).toHaveLength(
      1,
    )
    expect(results.find((entry) => entry.created)?.files).toBe(1)
  })
})
