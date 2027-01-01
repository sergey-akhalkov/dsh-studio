import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { acquireOwner, OwnershipError } from '../../lib/ownership.js'

function tokenClaimPath(dir: string, token: string): string {
  const identity = createHash('sha256').update(`token\0${token}`).digest('hex')
  return join(dir, `.owner.guard.claim.${identity}`)
}

describe('openspec issues local coordinator ownership', () => {
  it('allows one live coordinator and advances the epoch on reacquisition', () => {
    const dir = mkdtempSync(join(tmpdir(), 'openspec-issues-owner-'))
    const first = acquireOwner(dir, { ownerId: 'first' })
    expect(first.epoch).toBe(1)
    expect(() => acquireOwner(dir, { ownerId: 'second' })).toThrow(OwnershipError)
    first.assertCurrent()
    const old = first
    first.release()
    expect(() => old.assertCurrent()).toThrow(/stale|released/)
    const second = acquireOwner(dir, { ownerId: 'second' })
    expect(second.epoch).toBe(2)
    expect(() => old.assertCurrent()).toThrow(/stale|released/)
    second.release()
  })

  it('takes over a dead owner lock only after proving the process is gone', () => {
    const dir = mkdtempSync(join(tmpdir(), 'openspec-issues-owner-'))
    const lock = join(dir, 'owner.lock')
    writeFileSync(
      lock,
      JSON.stringify({
        ownerId: 'dead',
        pid: 424242,
        epoch: 4,
        acquiredAt: '2027-01-01T00:00:00.000Z',
      }),
      'utf8',
    )
    expect(() =>
      acquireOwner(dir, { ownerId: 'live-check', pid: 100, isAlive: () => true }),
    ).toThrow(/coordinator/i)
    const leased = acquireOwner(dir, {
      ownerId: 'replacement',
      pid: 101,
      isAlive: (pid) => pid !== 424242,
    })
    expect(leased.epoch).toBe(5)
    leased.release()
  })

  it('rejects an async continuation after unload or replacement', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'openspec-issues-owner-'))
    const lease = acquireOwner(dir, { ownerId: 'first' })
    let committed = false
    const work = (async () => {
      await new Promise((r) => setTimeout(r, 10))
      await lease.guard(() => {
        committed = true
      })
    })()
    lease.release()
    await expect(work).rejects.toThrow(/stale|released|owner/)
    expect(committed).toBe(false)
  })

  it('does not let a late release overwrite a newer owner or epoch', () => {
    const dir = mkdtempSync(join(tmpdir(), 'openspec-issues-owner-'))
    const old = acquireOwner(dir, { ownerId: 'old' })
    const lock = join(dir, 'owner.lock')
    const replacement = {
      ownerId: 'new',
      pid: process.pid,
      epoch: 9,
      acquiredAt: '2027-01-01T00:00:00.000Z',
    }
    writeFileSync(lock, `${JSON.stringify(replacement)}\n`, 'utf8')
    writeFileSync(join(dir, 'owner.epoch.json'), '{"epoch":9}\n', 'utf8')
    old.release()
    expect(JSON.parse(readFileSync(lock, 'utf8'))).toMatchObject({ ownerId: 'new', epoch: 9 })
    expect(JSON.parse(readFileSync(join(dir, 'owner.epoch.json'), 'utf8'))).toEqual({ epoch: 9 })
    expect(() => old.assertCurrent()).toThrow(/stale|released|owner/)
  })

  it('fails closed on a corrupt epoch and preserves the old epoch when writing fails', () => {
    const corrupt = mkdtempSync(join(tmpdir(), 'openspec-issues-owner-'))
    writeFileSync(join(corrupt, 'owner.epoch.json'), '{"epoch":"bad"}\n', 'utf8')
    expect(() => acquireOwner(corrupt, { ownerId: 'owner' })).toThrow(/epoch/i)
    expect(() => acquireOwner(corrupt, { ownerId: 'owner' })).toThrow(/epoch/i)

    const failing = mkdtempSync(join(tmpdir(), 'openspec-issues-owner-'))
    writeFileSync(join(failing, 'owner.epoch.json'), '{"epoch":5}\n', 'utf8')
    expect(() =>
      acquireOwner(failing, {
        ownerId: 'owner',
        renameSync: () => {
          throw new Error('rename failed')
        },
      }),
    ).toThrow(/rename failed/)
    expect(readFileSync(join(failing, 'owner.epoch.json'), 'utf8')).toContain('5')
    expect(() => readFileSync(join(failing, 'owner.lock'), 'utf8')).toThrow()
  })

  it('allows exactly one winner when two processes race for a dead owner lock', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'openspec-issues-owner-race-'))
    writeFileSync(
      join(dir, 'owner.lock'),
      JSON.stringify({
        ownerId: 'dead',
        pid: 424242,
        epoch: 4,
        acquiredAt: '2027-01-01T00:00:00.000Z',
      }),
      'utf8',
    )
    writeFileSync(join(dir, 'owner.epoch.json'), '{"epoch":4}\n', 'utf8')
    const moduleUrl = pathToFileURL(join(import.meta.dirname, '../../lib/ownership.js')).href
    const script = [
      `import { acquireOwner } from ${JSON.stringify(moduleUrl)}`,
      'const [dir, ownerId] = process.argv.slice(1)',
      'const lease = acquireOwner(dir, { ownerId, pid: process.pid, isAlive: (pid) => pid !== 424242 })',
      "console.log('WIN:' + lease.epoch)",
      'await new Promise((resolve) => setTimeout(resolve, 150))',
      'lease.release()',
    ].join('; ')
    const children = ['alpha', 'beta'].map(
      (name) =>
        new Promise<{ code: number | null; output: string }>((resolve) => {
          const child = spawn(process.execPath, ['--input-type=module', '-e', script, dir, name], {
            stdio: ['ignore', 'pipe', 'pipe'],
          })
          let output = ''
          child.stdout.on('data', (chunk: Buffer) => {
            output += chunk.toString()
          })
          child.stderr.on('data', (chunk: Buffer) => {
            output += chunk.toString()
          })
          child.on('close', (code) => resolve({ code, output }))
        }),
    )
    const results = await Promise.all(children)
    expect(results.filter((entry) => entry.code === 0)).toHaveLength(1)
    expect(results.map((entry) => entry.output).join(' ')).toMatch(/WIN:5/)
    expect(
      results
        .filter((entry) => entry.code !== 0)
        .map((entry) => entry.output)
        .join(' '),
    ).toMatch(/coordinator/i)
  })

  it('recovers a stale incomplete guard and keeps a fresh one busy until stale', () => {
    const dir = mkdtempSync(join(tmpdir(), 'openspec-issues-owner-'))
    const guard = join(dir, 'owner.guard')
    mkdirSync(guard)
    expect(() =>
      acquireOwner(dir, { ownerId: 'blocked', guardTimeoutMs: 25, guardStaleMs: 2000 }),
    ).toThrow(/busy|coordinator/i)
    expect(existsSync(join(dir, 'owner.lock'))).toBe(false)
    expect(existsSync(join(dir, 'owner.epoch.json'))).toBe(false)
    expect(existsSync(`${dir}.lock`)).toBe(false)

    const stale = new Date(Date.now() - 60_000)
    utimesSync(guard, stale, stale)
    const lease = acquireOwner(dir, {
      ownerId: 'recovered',
      guardTimeoutMs: 500,
      guardStaleMs: 2000,
    })
    expect(lease.epoch).toBe(1)
    lease.assertCurrent()
    lease.release()
    expect(existsSync(guard)).toBe(false)
  })

  it('allows exactly one winner when two processes race to recover a stale guard', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'openspec-issues-owner-stale-race-'))
    const guard = join(dir, 'owner.guard')
    mkdirSync(guard)
    const stale = new Date(Date.now() - 60_000)
    utimesSync(guard, stale, stale)
    writeFileSync(
      join(dir, 'owner.lock'),
      JSON.stringify({
        ownerId: 'dead',
        pid: 424242,
        epoch: 4,
        acquiredAt: '2027-01-01T00:00:00.000Z',
      }),
      'utf8',
    )
    writeFileSync(join(dir, 'owner.epoch.json'), '{"epoch":4}\n', 'utf8')
    const moduleUrl = pathToFileURL(join(import.meta.dirname, '../../lib/ownership.js')).href
    const script = [
      `import { acquireOwner } from ${JSON.stringify(moduleUrl)}`,
      'const [dir, ownerId] = process.argv.slice(1)',
      'const lease = acquireOwner(dir, { ownerId, pid: process.pid, isAlive: (pid) => pid !== 424242, guardTimeoutMs: 3000 })',
      "console.log('WIN:' + lease.epoch)",
      'await new Promise((resolve) => setTimeout(resolve, 150))',
      'lease.release()',
    ].join('; ')
    const children = ['alpha', 'beta'].map(
      (name) =>
        new Promise<{ code: number | null; output: string }>((resolve) => {
          const child = spawn(process.execPath, ['--input-type=module', '-e', script, dir, name], {
            stdio: ['ignore', 'pipe', 'pipe'],
          })
          let output = ''
          child.stdout.on('data', (chunk: Buffer) => {
            output += chunk.toString()
          })
          child.stderr.on('data', (chunk: Buffer) => {
            output += chunk.toString()
          })
          child.on('close', (code) => resolve({ code, output }))
        }),
    )
    const results = await Promise.all(children)
    expect(results.filter((entry) => entry.code === 0)).toHaveLength(1)
    expect(results.map((entry) => entry.output).join(' ')).toMatch(/WIN:5/)
    expect(
      results
        .filter((entry) => entry.code !== 0)
        .map((entry) => entry.output)
        .join(' '),
    ).toMatch(/coordinator/i)
  })

  it('yields exactly one lease when two contenders recover a stale guard and dead lock', () => {
    const dir = mkdtempSync(join(tmpdir(), 'openspec-issues-owner-stale-hook-'))
    const guard = join(dir, 'owner.guard')
    mkdirSync(guard)
    writeFileSync(join(guard, 'token'), 'old-token', 'utf8')
    const stale = new Date(Date.now() - 60_000)
    utimesSync(guard, stale, stale)
    writeFileSync(
      join(dir, 'owner.lock'),
      JSON.stringify({
        ownerId: 'dead',
        pid: 424242,
        epoch: 4,
        acquiredAt: '2027-01-01T00:00:00.000Z',
      }),
      'utf8',
    )
    writeFileSync(join(dir, 'owner.epoch.json'), '{"epoch":4}\n', 'utf8')

    let winner: ReturnType<typeof acquireOwner> | undefined
    let interleaved = false
    expect(() =>
      acquireOwner(dir, {
        ownerId: 'late',
        pid: 102,
        isAlive: (pid) => pid !== 424242,
        guardTimeoutMs: 100,
        guardStaleMs: 2000,
        onGuardStale: () => {
          if (interleaved) return
          interleaved = true
          winner = acquireOwner(dir, {
            ownerId: 'winner',
            pid: 101,
            isAlive: (pid) => pid !== 424242,
            guardTimeoutMs: 500,
          })
        },
      }),
    ).toThrow(/another live coordinator/i)

    if (winner === undefined) throw new Error('missing interleaved winner')
    expect(winner.epoch).toBe(5)
    winner.assertCurrent()
    const lock = join(dir, 'owner.lock')
    expect(JSON.parse(readFileSync(lock, 'utf8'))).toMatchObject({ ownerId: 'winner', epoch: 5 })
    expect(JSON.parse(readFileSync(join(dir, 'owner.epoch.json'), 'utf8'))).toEqual({ epoch: 5 })
    winner.release()
    expect(existsSync(guard)).toBe(false)
  })

  it('does not let a late recovery claim for an old token remove a fresh guard', () => {
    const dir = mkdtempSync(join(tmpdir(), 'openspec-issues-owner-late-'))
    const guard = join(dir, 'owner.guard')
    mkdirSync(guard)
    writeFileSync(join(guard, 'token'), 'old-token', 'utf8')
    const stale = new Date(Date.now() - 60_000)
    utimesSync(guard, stale, stale)

    let replaced = false
    expect(() =>
      acquireOwner(dir, {
        ownerId: 'late',
        pid: 102,
        guardTimeoutMs: 40,
        guardStaleMs: 2000,
        onGuardStale: () => {
          if (replaced) return
          replaced = true
          unlinkSync(join(guard, 'token'))
          rmdirSync(guard)
          mkdirSync(guard)
          writeFileSync(join(guard, 'token'), 'fresh-token', 'utf8')
        },
      }),
    ).toThrow(/busy|coordinator/i)

    expect(readFileSync(join(guard, 'token'), 'utf8')).toBe('fresh-token')
    expect(existsSync(join(dir, 'owner.lock'))).toBe(false)
    expect(existsSync(join(dir, 'owner.epoch.json'))).toBe(false)
    expect(readdirSync(dir).sort()).toEqual(['owner.guard'])
  })

  it('recovers an orphaned claim from a crashed process and yields exactly one lease', () => {
    const dir = mkdtempSync(join(tmpdir(), 'openspec-issues-owner-orphan-'))
    const guard = join(dir, 'owner.guard')
    mkdirSync(guard)
    writeFileSync(join(guard, 'token'), 'old-token', 'utf8')
    const stale = new Date(Date.now() - 60_000)
    utimesSync(guard, stale, stale)
    writeFileSync(
      join(dir, 'owner.lock'),
      JSON.stringify({
        ownerId: 'dead',
        pid: 424242,
        epoch: 4,
        acquiredAt: '2027-01-01T00:00:00.000Z',
      }),
      'utf8',
    )
    writeFileSync(join(dir, 'owner.epoch.json'), '{"epoch":4}\n', 'utf8')
    const orphanClaim = tokenClaimPath(dir, 'old-token')
    writeFileSync(
      orphanClaim,
      `${JSON.stringify({ id: 'orphan', pid: 424242, createdAt: stale.getTime() })}\n`,
      'utf8',
    )
    utimesSync(orphanClaim, stale, stale)

    let winner: ReturnType<typeof acquireOwner> | undefined
    let interleaved = false
    expect(() =>
      acquireOwner(dir, {
        ownerId: 'late',
        pid: 102,
        isAlive: (pid) => pid !== 424242,
        guardTimeoutMs: 100,
        guardStaleMs: 2000,
        claimStaleMs: 2000,
        onGuardStale: () => {
          if (interleaved) return
          interleaved = true
          winner = acquireOwner(dir, {
            ownerId: 'winner',
            pid: 101,
            isAlive: (pid) => pid !== 424242,
            guardTimeoutMs: 500,
            guardStaleMs: 2000,
            claimStaleMs: 2000,
          })
        },
      }),
    ).toThrow(/another live coordinator/i)

    if (winner === undefined) throw new Error('missing crash recovery winner')
    expect(winner.epoch).toBe(5)
    winner.assertCurrent()
    expect(JSON.parse(readFileSync(join(dir, 'owner.lock'), 'utf8'))).toMatchObject({
      ownerId: 'winner',
      epoch: 5,
    })
    expect(existsSync(orphanClaim)).toBe(false)
    expect(readdirSync(dir).filter((name) => name.startsWith('.owner.guard.'))).toEqual([])
    winner.release()
    expect(existsSync(guard)).toBe(false)
  })

  it('recovers a zero-length orphan claim once it is stale', () => {
    const dir = mkdtempSync(join(tmpdir(), 'openspec-issues-owner-empty-claim-'))
    const guard = join(dir, 'owner.guard')
    mkdirSync(guard)
    writeFileSync(join(guard, 'token'), 'old-token', 'utf8')
    const stale = new Date(Date.now() - 60_000)
    utimesSync(guard, stale, stale)
    const orphanClaim = tokenClaimPath(dir, 'old-token')
    writeFileSync(orphanClaim, '', 'utf8')
    utimesSync(orphanClaim, stale, stale)

    const lease = acquireOwner(dir, {
      ownerId: 'recovered',
      pid: 101,
      guardTimeoutMs: 500,
      guardStaleMs: 2000,
      claimStaleMs: 2000,
    })
    expect(lease.epoch).toBe(1)
    lease.assertCurrent()
    expect(existsSync(orphanClaim)).toBe(false)
    expect(readdirSync(dir).filter((name) => name.startsWith('.owner.guard.'))).toEqual([])
    lease.release()
    expect(existsSync(guard)).toBe(false)
  })

  it('keeps a fresh guard when its delayed token publication fails after recovery', () => {
    const dir = mkdtempSync(join(tmpdir(), 'openspec-issues-owner-delayed-'))
    const guard = join(dir, 'owner.guard')
    let replaced = false
    expect(() =>
      acquireOwner(dir, {
        ownerId: 'delayed',
        pid: 102,
        guardTimeoutMs: 60,
        guardStaleMs: 2000,
        claimStaleMs: 2000,
        afterGuardCreated: ({ path }) => {
          if (replaced) return
          replaced = true
          rmdirSync(path)
          mkdirSync(path)
          writeFileSync(join(path, 'token'), 'fresh-token', 'utf8')
        },
      }),
    ).toThrow(/busy|coordinator/i)

    expect(existsSync(guard)).toBe(true)
    expect(readFileSync(join(guard, 'token'), 'utf8')).toBe('fresh-token')
    expect(existsSync(join(dir, 'owner.lock'))).toBe(false)
    expect(existsSync(join(dir, 'owner.epoch.json'))).toBe(false)
    expect(readdirSync(dir).sort()).toEqual(['owner.guard'])
  })
})
