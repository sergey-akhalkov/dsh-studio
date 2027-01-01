import { type ChildProcess, spawn } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { acquireOwner, OwnershipError } from '../../lib/ownership.js'

const moduleUrl = pathToFileURL(join(import.meta.dirname, '../../lib/ownership.js')).href
const FORMER_STALE_WINDOW_MS = 30_000

const children: ChildProcess[] = []

afterEach(() => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) child.kill()
  }
})

interface RunningChild {
  readonly child: ChildProcess
  output(): string
  waitFor(pattern: RegExp): Promise<RegExpMatchArray>
  closed: Promise<number | null>
}

function startChild(script: string, args: string[], ipc = false): RunningChild {
  const child = spawn(process.execPath, ['--input-type=module', '-e', script, ...args], {
    stdio: ipc ? ['ignore', 'pipe', 'pipe', 'ipc'] : ['ignore', 'pipe', 'pipe'],
  })
  children.push(child)
  let output = ''
  const waiters: Array<{
    pattern: RegExp
    resolve: (match: RegExpMatchArray) => void
    reject: (error: Error) => void
  }> = []
  const check = (): void => {
    for (let index = waiters.length - 1; index >= 0; index -= 1) {
      const waiter = waiters[index]
      if (waiter === undefined) continue
      const match = waiter.pattern.exec(output)
      if (match !== null) {
        waiters.splice(index, 1)
        waiter.resolve(match)
      }
    }
  }
  const append = (chunk: Buffer): void => {
    output += chunk.toString()
    check()
  }
  child.stdout?.on('data', append)
  child.stderr?.on('data', append)
  const closed = new Promise<number | null>((resolve) => {
    child.on('close', (code) => {
      for (const waiter of waiters.splice(0)) {
        waiter.reject(new Error(`child exited with ${String(code)} before match: ${output}`))
      }
      resolve(code)
    })
  })
  return {
    child,
    output: () => output,
    waitFor: (pattern) =>
      new Promise((resolve, reject) => {
        const match = pattern.exec(output)
        if (match !== null) {
          resolve(match)
          return
        }
        waiters.push({ pattern, resolve, reject })
      }),
    closed,
  }
}

const holdScript = [
  `import { acquireOwner } from ${JSON.stringify(moduleUrl)}`,
  'const [dir, ownerId] = process.argv.slice(1)',
  'const lease = await acquireOwner(dir, { ownerId })',
  "process.on('message', (message) => { if (message === 'release') { lease.release(); process.exit(0) } })",
  'setInterval(() => undefined, 60_000)',
  "console.log('WIN:' + lease.epoch)",
].join('\n')

const exitScript = [
  `import { acquireOwner } from ${JSON.stringify(moduleUrl)}`,
  'const [dir, ownerId] = process.argv.slice(1)',
  'const lease = await acquireOwner(dir, { ownerId })',
  "console.log('WIN:' + lease.epoch)",
].join('\n')

const raceScript = [
  `import { acquireOwner } from ${JSON.stringify(moduleUrl)}`,
  'const [dir, ownerId] = process.argv.slice(1)',
  "process.on('message', async (message) => {",
  "  if (message !== 'go') return",
  '  try {',
  '    const lease = await acquireOwner(dir, { ownerId })',
  "    process.on('message', (next) => { if (next === 'release') { lease.release(); process.exit(0) } })",
  "    console.log('WIN:' + lease.epoch + ':' + ownerId)",
  '  } catch (error) {',
  "    console.log('LOSE:' + ownerId + ':' + (error && error.code ? error.code : String(error)))",
  '    process.exit(0)',
  '  }',
  '})',
  'setInterval(() => undefined, 60_000)',
  "console.log('READY')",
].join('\n')

describe('openspec issues local coordinator ownership', () => {
  it('allows one live coordinator and advances the epoch on reacquisition', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'openspec-issues-owner-'))
    const first = await acquireOwner(dir, { ownerId: 'first' })
    expect(first.epoch).toBe(1)
    await expect(acquireOwner(dir, { ownerId: 'second' })).rejects.toBeInstanceOf(OwnershipError)
    first.assertCurrent()
    first.release()
    expect(first.released).toBe(true)
    expect(() => first.assertCurrent()).toThrow(/stale|released/)
    const second = await acquireOwner(dir, { ownerId: 'second' })
    expect(second.epoch).toBe(2)
    expect(() => first.assertCurrent()).toThrow(/stale|released/)
    second.assertCurrent()
    second.release()
  })

  it('fences async continuations and late release after reacquisition', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'openspec-issues-owner-'))
    const old = await acquireOwner(dir, { ownerId: 'old' })
    let committed = false
    const work = (async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
      await old.guard(() => {
        committed = true
      })
    })()
    old.release()
    await expect(work).rejects.toThrow(/stale|released|owner/)
    expect(committed).toBe(false)

    const replacement = await acquireOwner(dir, { ownerId: 'new' })
    expect(replacement.epoch).toBeGreaterThan(old.epoch)
    const oldRelease = old.release.bind(old)
    oldRelease()
    await expect(
      old.guard(() => {
        committed = true
      }),
    ).rejects.toThrow(/stale|released|owner/)
    expect(committed).toBe(false)
    replacement.assertCurrent()
    expect(JSON.parse(readFileSync(join(dir, 'owner.lock'), 'utf8'))).toMatchObject({
      ownerId: 'new',
      epoch: replacement.epoch,
    })
    expect(JSON.parse(readFileSync(join(dir, 'owner.epoch.json'), 'utf8'))).toEqual({
      epoch: replacement.epoch,
    })
    replacement.release()
  })

  it('normalizes state directory aliases and case to one kernel lease', async () => {
    const base = mkdtempSync(join(tmpdir(), 'openspec-issues-owner-alias-'))
    const dir = join(base, 'state')
    const link = join(base, 'alias')
    mkdirSync(dir)
    symlinkSync(dir, link, process.platform === 'win32' ? 'junction' : 'dir')
    const lease = await acquireOwner(link, { ownerId: 'canonical' })
    const aliases = [dir, join(base, 'state', '..', 'state'), `${dir}${sep}`, link]
    if (process.platform === 'win32') aliases.push(dir.toUpperCase(), link.toUpperCase())
    for (const alias of aliases) {
      await expect(acquireOwner(alias, { ownerId: 'alias' })).rejects.toMatchObject({
        code: 'coordinator-active',
      })
    }
    lease.release()
    const next = await acquireOwner(dir, { ownerId: 'after' })
    expect(next.epoch).toBe(2)
    next.assertCurrent()
    next.release()
  })

  it('advances the epoch beyond both the epoch file and an existing lock', async () => {
    const lockHigher = mkdtempSync(join(tmpdir(), 'openspec-issues-owner-'))
    writeFileSync(
      join(lockHigher, 'owner.lock'),
      JSON.stringify({
        ownerId: 'crashed',
        pid: 424242,
        epoch: 9,
        acquiredAt: '2027-01-01T00:00:00.000Z',
      }),
      'utf8',
    )
    writeFileSync(join(lockHigher, 'owner.epoch.json'), '{"epoch":5}\n', 'utf8')
    const first = await acquireOwner(lockHigher, { ownerId: 'next' })
    expect(first.epoch).toBe(10)
    first.release()

    const epochHigher = mkdtempSync(join(tmpdir(), 'openspec-issues-owner-'))
    writeFileSync(
      join(epochHigher, 'owner.lock'),
      JSON.stringify({ ownerId: 'old', pid: 1, epoch: 2, acquiredAt: '2027-01-01T00:00:00.000Z' }),
      'utf8',
    )
    writeFileSync(join(epochHigher, 'owner.epoch.json'), '{"epoch":8}\n', 'utf8')
    const second = await acquireOwner(epochHigher, { ownerId: 'next' })
    expect(second.epoch).toBe(9)
    second.release()
  })

  it('fails closed on corrupt epoch or lock state and releases the listener', async () => {
    const epochDir = mkdtempSync(join(tmpdir(), 'openspec-issues-owner-'))
    const epochPath = join(epochDir, 'owner.epoch.json')
    writeFileSync(epochPath, '{"epoch":"bad"}\n', 'utf8')
    await expect(acquireOwner(epochDir, { ownerId: 'owner' })).rejects.toThrow(/epoch/i)
    await expect(acquireOwner(epochDir, { ownerId: 'owner' })).rejects.toThrow(/epoch/i)
    expect(readFileSync(epochPath, 'utf8')).toBe('{"epoch":"bad"}\n')
    expect(existsSync(join(epochDir, 'owner.lock'))).toBe(false)
    unlinkSync(epochPath)
    const recovered = await acquireOwner(epochDir, { ownerId: 'owner' })
    expect(recovered.epoch).toBe(1)
    recovered.release()

    const lockDir = mkdtempSync(join(tmpdir(), 'openspec-issues-owner-'))
    const lockPath = join(lockDir, 'owner.lock')
    writeFileSync(lockPath, '{not-json', 'utf8')
    writeFileSync(join(lockDir, 'owner.epoch.json'), '{"epoch":3}\n', 'utf8')
    await expect(acquireOwner(lockDir, { ownerId: 'owner' })).rejects.toThrow(/lock/i)
    expect(readFileSync(lockPath, 'utf8')).toBe('{not-json')
    expect(readFileSync(join(lockDir, 'owner.epoch.json'), 'utf8')).toBe('{"epoch":3}\n')
    unlinkSync(lockPath)
    const recoveredLock = await acquireOwner(lockDir, { ownerId: 'owner' })
    expect(recoveredLock.epoch).toBe(4)
    recoveredLock.release()
  })

  it('preserves the old epoch and keeps the higher lock as a high-water mark when epoch writing fails', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'openspec-issues-owner-'))
    writeFileSync(join(dir, 'owner.epoch.json'), '{"epoch":5}\n', 'utf8')
    await expect(
      acquireOwner(dir, {
        ownerId: 'owner',
        renameSync: (from, to) => {
          if (to.endsWith('owner.epoch.json')) throw new Error('rename failed')
          renameSync(from, to)
        },
      }),
    ).rejects.toThrow(/rename failed/)
    expect(readFileSync(join(dir, 'owner.epoch.json'), 'utf8')).toBe('{"epoch":5}\n')
    expect(JSON.parse(readFileSync(join(dir, 'owner.lock'), 'utf8'))).toMatchObject({ epoch: 6 })
    expect(readdirSync(dir).filter((name) => name.endsWith('.tmp'))).toEqual([])
    const lease = await acquireOwner(dir, { ownerId: 'owner' })
    expect(lease.epoch).toBe(7)
    lease.release()
  })

  it('preserves a lock epoch higher than the epoch file across an epoch-write failure', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'openspec-issues-owner-'))
    writeFileSync(
      join(dir, 'owner.lock'),
      JSON.stringify({ ownerId: 'old', pid: 1, epoch: 9, acquiredAt: '2027-01-01T00:00:00.000Z' }),
      'utf8',
    )
    writeFileSync(join(dir, 'owner.epoch.json'), '{"epoch":5}\n', 'utf8')
    await expect(
      acquireOwner(dir, {
        ownerId: 'owner',
        renameSync: (from, to) => {
          if (to.endsWith('owner.epoch.json')) throw new Error('rename failed')
          renameSync(from, to)
        },
      }),
    ).rejects.toThrow(/rename failed/)
    const lease = await acquireOwner(dir, { ownerId: 'owner' })
    expect(lease.epoch).toBe(11)
    lease.release()
  })

  it('rejects unsafe integer epochs and refuses to increment an exhausted epoch', async () => {
    const unsafe = mkdtempSync(join(tmpdir(), 'openspec-issues-owner-'))
    writeFileSync(join(unsafe, 'owner.epoch.json'), '{"epoch":9007199254740992}\n', 'utf8')
    await expect(acquireOwner(unsafe, { ownerId: 'owner' })).rejects.toThrow(/epoch/i)
    expect(existsSync(join(unsafe, 'owner.lock'))).toBe(false)

    const exhausted = mkdtempSync(join(tmpdir(), 'openspec-issues-owner-'))
    writeFileSync(
      join(exhausted, 'owner.epoch.json'),
      '{"epoch":9007199254740991}\n',
      'utf8',
    )
    await expect(acquireOwner(exhausted, { ownerId: 'owner' })).rejects.toThrow(/epoch/i)
    expect(existsSync(join(exhausted, 'owner.lock'))).toBe(false)
  })

  it('releases the lease when the owning child process is killed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'openspec-issues-owner-crash-'))
    const holder = startChild(holdScript, [dir, 'child'], true)
    const match = await holder.waitFor(/WIN:(\d+)/)
    expect(match[1]).toBe('1')
    await expect(acquireOwner(dir, { ownerId: 'parent' })).rejects.toMatchObject({
      code: 'coordinator-active',
    })
    holder.child.kill()
    await holder.closed
    const lease = await acquireOwner(dir, { ownerId: 'parent' })
    expect(lease.epoch).toBe(2)
    lease.assertCurrent()
    lease.release()
    expect(readdirSync(dir).sort()).toEqual(['owner.epoch.json'])
  }, 20_000)

  it('does not keep the child process alive and releases the lease on exit', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'openspec-issues-owner-exit-'))
    const child = startChild(exitScript, [dir, 'exiting'])
    await child.waitFor(/WIN:1/)
    expect(await child.closed).toBe(0)
    const lease = await acquireOwner(dir, { ownerId: 'parent' })
    expect(lease.epoch).toBe(2)
    lease.assertCurrent()
    lease.release()
  }, 15_000)

  it('elects exactly one winner among concurrent child processes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'openspec-issues-owner-race-'))
    const names = ['alpha', 'beta', 'gamma', 'delta', 'epsilon']
    const contenders = names.map((name) => startChild(raceScript, [dir, name], true))
    await Promise.all(contenders.map((contender) => contender.waitFor(/READY/)))
    for (const contender of contenders) contender.child.send('go')
    await Promise.all(contenders.map((contender) => contender.waitFor(/(WIN|LOSE):/)))
    const winners = contenders.filter((contender) => /WIN:/.test(contender.output()))
    const losers = contenders.filter((contender) => /LOSE:/.test(contender.output()))
    expect(winners).toHaveLength(1)
    expect(losers).toHaveLength(names.length - 1)
    expect(winners[0]?.output()).toMatch(/WIN:1:/)
    for (const loser of losers) expect(loser.output()).toMatch(/coordinator-active/)
    for (const loser of losers) expect(await loser.closed).toBe(0)
    const winner = winners[0]
    if (winner === undefined) throw new Error('missing winner')
    winner.child.send('release')
    expect(await winner.closed).toBe(0)
    const lease = await acquireOwner(dir, { ownerId: 'after' })
    expect(lease.epoch).toBe(2)
    lease.assertCurrent()
    lease.release()
  }, 30_000)

  it('keeps a live owner authoritative past the former stale windows', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'openspec-issues-owner-held-'))
    const holder = startChild(holdScript, [dir, 'long-lived'], true)
    await holder.waitFor(/WIN:1/)
    await new Promise((resolve) => setTimeout(resolve, FORMER_STALE_WINDOW_MS + 1_000))
    expect(holder.child.exitCode).toBeNull()
    await expect(acquireOwner(dir, { ownerId: 'contender' })).rejects.toMatchObject({
      code: 'coordinator-active',
    })
    holder.child.send('release')
    expect(await holder.closed).toBe(0)
    const next = await acquireOwner(dir, { ownerId: 'next' })
    expect(next.epoch).toBe(2)
    next.assertCurrent()
    next.release()
  }, 60_000)
})
