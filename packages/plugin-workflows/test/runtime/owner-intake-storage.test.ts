import { type ChildProcess, spawn } from 'node:child_process'
import { access, mkdir, mkdtemp, readdir, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  OwnerIntakeRetry,
  ownerIntakeWorkspaceKey,
  type StoredOwnerIntakeRecord,
} from '../../src/host/runtime/owner-intake.ts'
import {
  OwnerIntakeIncomingJournal,
  ownerIntakeIncomingFile,
} from '../../src/host/runtime/owner-intake-incoming.ts'
import {
  OwnerIntakeFileStorage,
  ownerIntakeStateFile,
} from '../../src/host/runtime/owner-intake-storage.ts'
import { ProjectionStore } from '../../src/host/runtime/projections.ts'

const fsFaults = vi.hoisted(() => ({
  beforeOwnerRead: undefined as ((path: string) => Promise<void> | void) | undefined,
  afterOwnerReadError: undefined as
    | ((path: string, error: unknown) => Promise<void> | void)
    | undefined,
  holdStateRead: undefined as Promise<void> | undefined,
  onStateRead: undefined as (() => void) | undefined,
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    readFile: (async (...args: Parameters<typeof actual.readFile>) => {
      const target = String(args[0]).replaceAll('\\', '/')
      if (target.endsWith('/owner.json')) {
        await fsFaults.beforeOwnerRead?.(target)
        try {
          return await actual.readFile(...args)
        } catch (error) {
          await fsFaults.afterOwnerReadError?.(target, error)
          throw error
        }
      }
      if (target.endsWith('/runtime/owner-intake/state.json')) {
        const hold = fsFaults.holdStateRead
        if (hold !== undefined) {
          fsFaults.onStateRead?.()
          await hold
        }
      }
      return actual.readFile(...args)
    }) as typeof actual.readFile,
  }
})

const KEY = Buffer.alloc(32, 0x5a)
const KEY_HEX = KEY.toString('hex')
const cleanups: Array<() => Promise<void> | void> = []
const childProcesses: ChildProcess[] = []
const tempDirectories: string[] = []

afterEach(async () => {
  fsFaults.beforeOwnerRead = undefined
  fsFaults.afterOwnerReadError = undefined
  fsFaults.holdStateRead = undefined
  fsFaults.onStateRead = undefined
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  for (const child of childProcesses.splice(0)) {
    if (child.exitCode !== null || child.signalCode !== null) continue
    try {
      child.kill()
    } catch {
      // Already exited.
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 1_000)
      child.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
    })
  }
  for (const directory of tempDirectories.splice(0)) {
    await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }).catch(
      () => undefined,
    )
  }
})

async function tempDirectory(prefix = 'workflows-owner-intake-'): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), prefix))
  tempDirectories.push(directory)
  return directory
}

function storageFor(
  workspace: string,
  workspaceId: string = ownerIntakeWorkspaceKey(workspace),
): OwnerIntakeFileStorage {
  return new OwnerIntakeFileStorage({
    workspaceId,
    file: ownerIntakeStateFile(workspace),
    key: () => KEY,
  })
}

function pendingRecord(eventId: string, scopeId = `scope-${eventId}`): StoredOwnerIntakeRecord {
  return {
    eventId,
    scopeId,
    status: 'pending',
    attempts: 0,
    nextAttemptAt: Date.now() + 600_000,
  }
}

function payload(eventId: string): Record<string, unknown> {
  return {
    eventId,
    nested: { list: [1, 2, 3], flag: true, label: `payload-${eventId}` },
  }
}

async function seedRecords(
  workspace: string,
  records: readonly StoredOwnerIntakeRecord[],
  payloads: Readonly<Record<string, unknown>> = {},
): Promise<void> {
  const storage = storageFor(workspace)
  for (const [eventId, value] of Object.entries(payloads)) storage.remember(eventId, value)
  await storage.save(records)
  await storage.release()
}

async function deadPid(): Promise<number> {
  const child = spawn(process.execPath, ['-e', 'process.exit(0)'], {
    stdio: 'ignore',
    windowsHide: true,
  })
  const pid = child.pid
  await new Promise<void>((resolve) => child.once('exit', () => resolve()))
  if (pid === undefined) throw new Error('could not allocate a dead process id')
  return pid
}

async function absent(path: string): Promise<boolean> {
  try {
    await access(path)
    return false
  } catch {
    return true
  }
}

interface ChildMessage {
  readonly type: string
  readonly [key: string]: unknown
}

interface ChildHandle {
  readonly child: ChildProcess
  waitFor(type: string, timeoutMs?: number): Promise<ChildMessage>
  send(message: Record<string, unknown>): void
  waitExit(): Promise<void>
  kill(): void
}

async function buildBundle(source: string): Promise<string> {
  const directory = await tempDirectory('workflows-owner-intake-bundle-')
  const outfile = join(directory, 'child.mjs')
  buildSync({
    stdin: {
      contents: source,
      resolveDir: dirname(fileURLToPath(import.meta.url)),
      loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    outfile,
    logLevel: 'silent',
  })
  return outfile
}

function spawnChild(bundle: string, args: readonly string[]): ChildHandle {
  const child = spawn(process.execPath, [bundle, ...args], {
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    windowsHide: true,
  })
  childProcesses.push(child)
  const messages: ChildMessage[] = []
  const waiters: Array<{
    readonly type: string
    readonly resolve: (message: ChildMessage) => void
    readonly reject: (error: Error) => void
    readonly timer: ReturnType<typeof setTimeout>
  }> = []
  let stderr = ''
  let exited = false
  let resolveExit: (() => void) | undefined
  const exitPromise = new Promise<void>((resolve) => {
    resolveExit = resolve
  })
  child.stderr?.setEncoding('utf8')
  child.stderr?.on('data', (chunk: string) => {
    stderr += chunk
  })
  child.once('exit', () => {
    exited = true
    for (const waiter of waiters.splice(0)) {
      clearTimeout(waiter.timer)
      waiter.reject(new Error(`child exited before ${waiter.type}: ${stderr}`))
    }
    resolveExit?.()
  })
  child.on('message', (raw: unknown) => {
    if (typeof raw !== 'object' || raw === null) return
    const message = raw as ChildMessage
    messages.push(message)
    for (let index = waiters.length - 1; index >= 0; index -= 1) {
      const waiter = waiters[index]
      if (waiter === undefined || waiter.type !== message.type) continue
      waiters.splice(index, 1)
      clearTimeout(waiter.timer)
      waiter.resolve(message)
    }
  })
  return {
    child,
    waitFor(type, timeoutMs = 30_000) {
      const existing = messages.find((message) => message.type === type)
      if (existing !== undefined) return Promise.resolve(existing)
      if (exited) {
        return Promise.reject(new Error(`child already exited before ${type}: ${stderr}`))
      }
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const index = waiters.findIndex((entry) => entry.timer === timer)
          if (index >= 0) waiters.splice(index, 1)
          reject(new Error(`timed out waiting for child message ${type}: ${stderr}`))
        }, timeoutMs)
        waiters.push({ type, resolve, reject, timer })
      })
    },
    send(message) {
      if (!child.connected) throw new Error(`child is not connected: ${stderr}`)
      child.send(message)
    },
    waitExit() {
      return exitPromise
    },
    kill() {
      if (child.exitCode === null && child.signalCode === null) child.kill()
    },
  }
}

describe('OwnerIntakeFileStorage', () => {
  it('canonicalizes workspace keys for case-insensitive Windows paths', () => {
    const drive = `${String.fromCharCode(67)}:`
    const upper = ownerIntakeWorkspaceKey(`${drive}\\Work\\Project\\`)
    const lower = ownerIntakeWorkspaceKey(`${drive.toLowerCase()}/work/project`)
    expect(upper).toBe(lower)
    if (process.platform === 'win32') expect(upper).toBe(`${drive.toLowerCase()}/work/project`)
  })

  it('persists signed records with payloads and keeps remembered payloads across an in-flight load', async () => {
    const workspace = await tempDirectory()
    const first = storageFor(workspace)
    first.remember('evt-old', payload('evt-old'))
    await first.save([pendingRecord('evt-old')])
    await first.release()

    let releaseRead: (() => void) | undefined
    let readStartedResolve: (() => void) | undefined
    const readStarted = new Promise<void>((resolve) => {
      readStartedResolve = resolve
    })
    fsFaults.holdStateRead = new Promise<void>((resolve) => {
      releaseRead = resolve
    })
    fsFaults.onStateRead = () => readStartedResolve?.()
    const second = storageFor(workspace)
    const loading = second.load()
    await readStarted
    second.remember('evt-local', payload('evt-local'))
    fsFaults.holdStateRead = undefined
    fsFaults.onStateRead = undefined
    releaseRead?.()
    const records = await loading
    expect(records.map((record) => record.eventId)).toEqual(['evt-old'])
    expect(second.payloadOf('evt-old')).toEqual(payload('evt-old'))
    expect(second.payloadOf('evt-local')).toEqual(payload('evt-local'))

    second.remember('evt-stale', payload('evt-stale'))
    await second.save([...records, pendingRecord('evt-local')])
    await second.release()
    const third = storageFor(workspace)
    const reloaded = await third.load()
    expect(reloaded.map((record) => record.eventId).sort()).toEqual(['evt-local', 'evt-old'])
    expect(third.payloadOf('evt-old')).toEqual(payload('evt-old'))
    expect(third.payloadOf('evt-local')).toEqual(payload('evt-local'))
    expect(third.payloadOf('evt-stale')).toBeUndefined()
    await third.release()
  })

  it('keeps durable payloads over locally remembered duplicates while preserving new local payloads', async () => {
    const workspace = await tempDirectory()
    const durable = storageFor(workspace)
    durable.remember('evt-shared', payload('disk-shared'))
    await durable.save([pendingRecord('evt-shared')])
    await durable.release()

    const next = storageFor(workspace)
    next.remember('evt-shared', payload('local-duplicate'))
    next.remember('evt-local-only', payload('local-only'))
    const records = await next.load()
    expect(records.map((record) => record.eventId)).toEqual(['evt-shared'])
    expect(next.payloadOf('evt-shared')).toEqual(payload('disk-shared'))
    expect(next.payloadOf('evt-local-only')).toEqual(payload('local-only'))
    await next.save([...records, pendingRecord('evt-local-only')])
    await next.release()

    const verify = storageFor(workspace)
    const reloaded = await verify.load()
    expect(reloaded.map((record) => record.eventId).sort()).toEqual([
      'evt-local-only',
      'evt-shared',
    ])
    expect(verify.payloadOf('evt-shared')).toEqual(payload('disk-shared'))
    expect(verify.payloadOf('evt-local-only')).toEqual(payload('local-only'))
    await verify.release()
  })

  it('supports legacy owner.json markers without evicting a live PID and reclaims dead markers cleanly', async () => {
    const workspace = await tempDirectory()
    const file = ownerIntakeStateFile(workspace)
    const ownerDir = `${file}.owner`
    await mkdir(ownerDir, { recursive: true })
    const legacyPath = join(ownerDir, 'owner.json')
    const liveLegacy = `${JSON.stringify({ token: 'legacy-live', pid: process.pid, at: Date.now() })}\n`
    await writeFile(legacyPath, liveLegacy, 'utf8')
    const storage = storageFor(workspace)
    await expect(storage.load()).rejects.toMatchObject({
      name: 'OwnerIntakeOwnershipBusyError',
      retryable: true,
    })
    expect(await readFile(legacyPath, 'utf8')).toBe(liveLegacy)

    const dead = await deadPid()
    await writeFile(
      legacyPath,
      `${JSON.stringify({ token: 'legacy-dead', pid: dead, at: Date.now() })}\n`,
      'utf8',
    )
    expect(await storage.load()).toEqual([])
    const markers = await readdir(ownerDir)
    expect(markers).toHaveLength(1)
    expect(markers[0]).toMatch(/^owner\.[A-Za-z0-9_-]+\.json$/u)
    storage.remember('evt-after-legacy', payload('evt-after-legacy'))
    await storage.save([pendingRecord('evt-after-legacy')])
    await storage.release()
    expect(await absent(ownerDir)).toBe(true)

    await mkdir(ownerDir, { recursive: true })
    await writeFile(legacyPath, `${JSON.stringify({ pid: await deadPid() })}\n`, 'utf8')
    const next = storageFor(workspace)
    const records = await next.load()
    expect(records.map((record) => record.eventId)).toEqual(['evt-after-legacy'])
    expect(next.payloadOf('evt-after-legacy')).toEqual(payload('evt-after-legacy'))
    await next.release()
    expect(await absent(ownerDir)).toBe(true)
  })

  it('maps a marker read ENOENT race during load to retryable busy instead of unreadable', async () => {
    const workspace = await tempDirectory()
    const file = ownerIntakeStateFile(workspace)
    const ownerDir = `${file}.owner`
    await mkdir(ownerDir, { recursive: true })
    const legacyPath = join(ownerDir, 'owner.json')
    const deadMarker = `${JSON.stringify({ token: 'legacy-dead', pid: await deadPid(), at: Date.now() })}\n`
    await writeFile(legacyPath, deadMarker, 'utf8')
    fsFaults.beforeOwnerRead = async (path) => {
      await unlink(path).catch(() => undefined)
    }
    fsFaults.afterOwnerReadError = async (path, error) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        await writeFile(path, deadMarker, 'utf8')
      }
    }
    const storage = storageFor(workspace)
    await expect(storage.load()).rejects.toMatchObject({
      name: 'OwnerIntakeOwnershipBusyError',
      retryable: true,
    })
    fsFaults.beforeOwnerRead = undefined
    fsFaults.afterOwnerReadError = undefined
    await rm(ownerDir, { recursive: true, force: true })
  })

  it('rejects tampered or malformed signed state as non-retryable corruption', async () => {
    const workspace = await tempDirectory()
    const file = ownerIntakeStateFile(workspace)
    await seedRecords(workspace, [pendingRecord('evt-signed')], {
      'evt-signed': payload('evt-signed'),
    })
    const document = JSON.parse(await readFile(file, 'utf8')) as {
      hmac: string
      records: Array<Record<string, unknown>>
    }
    document.records[0] = { ...document.records[0], attempts: 9 }
    await writeFile(file, `${JSON.stringify(document)}\n`, 'utf8')
    const tampered = storageFor(workspace)
    await expect(tampered.load()).rejects.toMatchObject({
      message: 'owner-intake state failed integrity validation',
    })
    await expect(tampered.load()).rejects.not.toMatchObject({ retryable: true })
    await tampered.release()

    await writeFile(file, '{not valid json\n', 'utf8')
    const malformed = storageFor(workspace)
    await expect(malformed.load()).rejects.toThrow('owner-intake state is not valid JSON')
    await malformed.release()
  })

  it('retries ownership in a second process and applies its queued event after the first exits', async () => {
    const workspace = await tempDirectory()
    const bundle = await buildBundle(`
import { OwnerIntakeFileStorage } from '../../src/host/runtime/owner-intake-storage.ts'
import { OwnerIntakeRetry } from '../../src/host/runtime/owner-intake.ts'
import { ProjectionStore } from '../../src/host/runtime/projections.ts'
const [mode, file, workspaceId, keyHex, eventId, scopeId] = process.argv.slice(2)
const send = (message) => process.send === undefined ? undefined : new Promise((resolve) => process.send(message, () => resolve(undefined)))
const payload = (id) => ({ eventId: id, nested: { list: [1, 2, 3], flag: true, label: 'payload-' + id } })
const storage = new OwnerIntakeFileStorage({ workspaceId, file, key: () => Buffer.from(keyHex ?? '', 'hex') })
if (mode === 'owner') {
  await storage.load()
  storage.remember('evt-owner-first', payload('evt-owner-first'))
  await storage.save([{ eventId: 'evt-owner-first', scopeId: 'scope-owner', status: 'pending', attempts: 0, nextAttemptAt: Date.now() + 600000 }])
  await send({ type: 'ready', pid: process.pid })
  process.on('message', async (message) => {
    if (message?.type === 'release') {
      await storage.release()
      await send({ type: 'released' })
      process.exit(0)
    }
  })
  setInterval(() => {}, 1000)
} else {
  let intake
  intake = new OwnerIntakeRetry({
    workspaceId,
    projections: new ProjectionStore(),
    storage,
    baseDelayMs: 20,
    maxDelayMs: 40,
    random: () => 0,
    apply: (observation) => {
      const eventId = observation.eventId
      const timer = setInterval(() => {
        if (intake.inspect(eventId) !== undefined) return
        clearInterval(timer)
        void send({ type: 'applied', eventId })
      }, 5)
      return { status: 'applied' }
    },
  })
  void intake.start()
  await send({ type: 'waiting', blocked: intake.checkProtected(scopeId) })
  const result = await intake.submit({ eventId, scopeId })
  await send({ type: 'submitted', result })
  process.on('message', async (message) => {
    if (message?.type === 'finish') {
      await intake.dispose()
      await storage.release()
      await send({ type: 'released' })
      process.exit(0)
    }
  })
}
`)
    const args = [
      ownerIntakeStateFile(workspace),
      ownerIntakeWorkspaceKey(workspace),
      KEY_HEX,
      'evt-second',
      'scope-second',
    ]
    const owner = spawnChild(bundle, ['owner', ...args])
    await owner.waitFor('ready')
    const waiting = spawnChild(bundle, ['waiting', ...args])
    const blocked = await waiting.waitFor('waiting')
    expect(blocked.blocked).toEqual({
      allowed: false,
      reason: 'owner_intake_unavailable',
      eventIds: [],
      retryable: true,
    })
    const submitted = await waiting.waitFor('submitted')
    expect(submitted.result).toEqual({
      ok: true,
      duplicate: false,
      status: 'pending',
      durable: true,
    })
    owner.send({ type: 'release' })
    await owner.waitFor('released')
    await owner.waitExit()
    const applied = await waiting.waitFor('applied', 30_000)
    expect(applied.eventId).toBe('evt-second')
    waiting.send({ type: 'finish' })
    await waiting.waitFor('released')
    await waiting.waitExit()
    const verify = storageFor(workspace)
    const records = await verify.load()
    expect(records.map((record) => record.eventId)).toEqual(['evt-owner-first'])
    expect(verify.payloadOf('evt-owner-first')).toEqual(payload('evt-owner-first'))
    expect(verify.payloadOf('evt-second')).toBeUndefined()
    await verify.release()
  }, 60_000)

  it('lets only one contender take over a dead owner queue', async () => {
    const bundle = await buildBundle(`
import { OwnerIntakeFileStorage } from '../../src/host/runtime/owner-intake-storage.ts'
const [mode, file, workspaceId, keyHex, eventId, scopeId] = process.argv.slice(2)
const send = (message) => process.send === undefined ? undefined : new Promise((resolve) => process.send(message, () => resolve(undefined)))
const payload = (id) => ({ eventId: id, nested: { label: 'payload-' + id } })
const storage = new OwnerIntakeFileStorage({ workspaceId, file, key: () => Buffer.from(keyHex ?? '', 'hex') })
if (mode === 'owner') {
  await storage.load()
  storage.remember('evt-owner', payload('evt-owner'))
  await storage.save([{ eventId: 'evt-owner', scopeId: 'scope-owner', status: 'pending', attempts: 0, nextAttemptAt: Date.now() + 600000 }])
  await send({ type: 'ready', pid: process.pid })
  setInterval(() => {}, 1000)
} else {
  process.on('message', async (message) => {
    if (message?.type !== 'go') return
    try {
      const records = await storage.load()
      storage.remember(eventId, payload(eventId))
      await storage.save([...records, { eventId, scopeId, status: 'pending', attempts: 0, nextAttemptAt: Date.now() + 600000 }])
      await send({ type: 'result', won: true })
      process.on('message', async (next) => {
        if (next?.type === 'release') {
          await storage.release()
          await send({ type: 'released' })
          process.exit(0)
        }
      })
    } catch (error) {
      await send({
        type: 'result',
        won: false,
        retryable: error?.retryable === true,
        name: error?.name,
        message: error instanceof Error ? error.message : String(error),
      })
    }
  })
  await send({ type: 'ready' })
  setInterval(() => {}, 1000)
}
`)
    for (let round = 0; round < 2; round += 1) {
      const workspace = await tempDirectory()
      const args = [ownerIntakeStateFile(workspace), ownerIntakeWorkspaceKey(workspace), KEY_HEX]
      const owner = spawnChild(bundle, ['owner', ...args, 'evt-owner', 'scope-owner'])
      await owner.waitFor('ready')
      owner.kill()
      await owner.waitExit()
      const first = spawnChild(bundle, ['contend', ...args, 'evt-a', 'scope-a'])
      const second = spawnChild(bundle, ['contend', ...args, 'evt-b', 'scope-b'])
      await Promise.all([first.waitFor('ready'), second.waitFor('ready')])
      first.send({ type: 'go' })
      second.send({ type: 'go' })
      const results = await Promise.all([first.waitFor('result'), second.waitFor('result')])
      const winners = results.filter((result) => result.won === true)
      const losers = results.filter((result) => result.won === false)
      expect(winners).toHaveLength(1)
      expect(losers).toHaveLength(1)
      expect(losers[0]?.retryable).toBe(true)
      expect(losers[0]?.name).toBe('OwnerIntakeOwnershipBusyError')
      const winner = results[0]?.won === true ? first : second
      const loser = winner === first ? second : first
      const winnerEventId = winner === first ? 'evt-a' : 'evt-b'
      winner.send({ type: 'release' })
      await winner.waitFor('released')
      await winner.waitExit()
      loser.kill()
      await loser.waitExit()
      const verify = storageFor(workspace)
      const records = await verify.load()
      expect(records.map((record) => record.eventId).sort()).toEqual(
        ['evt-owner', winnerEventId].sort(),
      )
      const contenderPayload = (id: string): Record<string, unknown> => ({
        eventId: id,
        nested: { label: `payload-${id}` },
      })
      expect(verify.payloadOf('evt-owner')).toEqual(contenderPayload('evt-owner'))
      expect(verify.payloadOf(winnerEventId)).toEqual(contenderPayload(winnerEventId))
      await verify.release()
    }
  }, 70_000)

  it('reclaims a dead legacy owner.json marker through background retry without leaving a dangling owner directory', async () => {
    const workspace = await tempDirectory()
    const bundle = await buildBundle(`
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { OwnerIntakeFileStorage } from '../../src/host/runtime/owner-intake-storage.ts'
import { OwnerIntakeRetry } from '../../src/host/runtime/owner-intake.ts'
import { ProjectionStore } from '../../src/host/runtime/projections.ts'
const [mode, file, workspaceId, keyHex, eventId, scopeId] = process.argv.slice(2)
const send = (message) => process.send === undefined ? undefined : new Promise((resolve) => process.send(message, () => resolve(undefined)))
const storage = new OwnerIntakeFileStorage({ workspaceId, file, key: () => Buffer.from(keyHex ?? '', 'hex') })
if (mode === 'legacy-owner') {
  const ownerDir = file + '.owner'
  await mkdir(dirname(file), { recursive: true })
  await mkdir(ownerDir, { recursive: true })
  await writeFile(join(ownerDir, 'owner.json'), JSON.stringify({ token: 'legacy-token', pid: process.pid, at: Date.now() }) + '\\n')
  await send({ type: 'ready', pid: process.pid })
  setInterval(() => {}, 1000)
} else {
  try {
    await storage.load()
    await send({ type: 'probe', blocked: false })
  } catch (error) {
    await send({ type: 'probe', blocked: true, retryable: error?.retryable === true, name: error?.name, message: error instanceof Error ? error.message : String(error) })
  }
  let intake
  intake = new OwnerIntakeRetry({
    workspaceId,
    projections: new ProjectionStore(),
    storage,
    baseDelayMs: 20,
    maxDelayMs: 40,
    random: () => 0,
    apply: (observation) => {
      const eventId = observation.eventId
      const timer = setInterval(() => {
        if (intake.inspect(eventId) !== undefined) return
        clearInterval(timer)
        void send({ type: 'applied', eventId })
      }, 5)
      return { status: 'applied' }
    },
  })
  void intake.start()
  const result = await intake.submit({ eventId, scopeId })
  await send({ type: 'submitted', result })
  process.on('message', async (message) => {
    if (message?.type === 'finish') {
      await intake.dispose()
      await storage.release()
      await send({ type: 'released' })
      process.exit(0)
    }
  })
}
`)
    const file = ownerIntakeStateFile(workspace)
    const ownerDir = `${file}.owner`
    const args = [file, ownerIntakeWorkspaceKey(workspace), KEY_HEX, 'evt-legacy', 'scope-legacy']
    const owner = spawnChild(bundle, ['legacy-owner', ...args])
    await owner.waitFor('ready')
    const contender = spawnChild(bundle, ['contender', ...args])
    const probe = await contender.waitFor('probe', 30_000)
    expect(probe).toMatchObject({
      blocked: true,
      retryable: true,
      name: 'OwnerIntakeOwnershipBusyError',
    })
    const submitted = await contender.waitFor('submitted', 30_000)
    expect(submitted.result).toEqual({
      ok: true,
      duplicate: false,
      status: 'pending',
      durable: true,
    })
    expect((await readdir(ownerDir)).includes('owner.json')).toBe(true)
    owner.kill()
    await owner.waitExit()
    const applied = await contender.waitFor('applied', 30_000)
    expect(applied.eventId).toBe('evt-legacy')
    contender.send({ type: 'finish' })
    await contender.waitFor('released')
    await contender.waitExit()
    expect(await absent(ownerDir)).toBe(true)
    const verify = storageFor(workspace)
    expect(await verify.load()).toEqual([])
    expect(verify.payloadOf('evt-legacy')).toBeUndefined()
    await verify.release()
  }, 60_000)

  it('fails save closed with retryable busy when the owner marker disappears before publish', async () => {
    const workspace = await tempDirectory()
    const bundle = await buildBundle(`
import { OwnerIntakeFileStorage } from '../../src/host/runtime/owner-intake-storage.ts'
const [file, workspaceId, keyHex] = process.argv.slice(2)
const send = (message) => process.send === undefined ? undefined : new Promise((resolve) => process.send(message, () => resolve(undefined)))
let hooked = false
let releaseGo
const go = new Promise((resolve) => { releaseGo = resolve })
const storage = new OwnerIntakeFileStorage({
  workspaceId,
  file,
  key: async () => {
    if (hooked) {
      hooked = false
      await send({ type: 'hooked' })
      await go
    }
    return Buffer.from(keyHex ?? '', 'hex')
  },
})
const firstRecord = { eventId: 'evt-first', scopeId: 'scope-first', status: 'pending', attempts: 0, nextAttemptAt: Date.now() + 600000 }
await storage.load()
storage.remember('evt-first', { eventId: 'evt-first', nested: { label: 'payload-evt-first' } })
await storage.save([firstRecord])
await send({ type: 'seeded' })
process.on('message', (message) => {
  if (message?.type === 'go') releaseGo()
})
hooked = true
storage.remember('evt-second', { eventId: 'evt-second' })
try {
  await storage.save([firstRecord, { eventId: 'evt-second', scopeId: 'scope-second', status: 'pending', attempts: 0, nextAttemptAt: firstRecord.nextAttemptAt }])
  await send({ type: 'saved' })
} catch (error) {
  await send({ type: 'failed', retryable: error?.retryable === true, name: error?.name, message: error instanceof Error ? error.message : String(error) })
}
setInterval(() => {}, 1000)
`)
    const file = ownerIntakeStateFile(workspace)
    const ownerDir = `${file}.owner`
    const child = spawnChild(bundle, [file, ownerIntakeWorkspaceKey(workspace), KEY_HEX])
    await child.waitFor('seeded')
    await child.waitFor('hooked')
    const before = await readFile(file, 'utf8')
    const markers = await readdir(ownerDir)
    expect(markers).toHaveLength(1)
    for (const marker of markers) await unlink(join(ownerDir, marker))
    child.send({ type: 'go' })
    const failed = await child.waitFor('failed')
    expect(failed).toMatchObject({
      retryable: true,
      name: 'OwnerIntakeOwnershipBusyError',
    })
    expect(await readFile(file, 'utf8')).toBe(before)
    const stateFiles = await readdir(dirname(file))
    expect(stateFiles.filter((entry) => entry.endsWith('.tmp'))).toEqual([])
    child.kill()
    await child.waitExit()
    const verify = storageFor(workspace)
    const records = await verify.load()
    expect(records.map((record) => record.eventId)).toEqual(['evt-first'])
    expect(verify.payloadOf('evt-first')).toEqual({
      eventId: 'evt-first',
      nested: { label: 'payload-evt-first' },
    })
    expect(verify.payloadOf('evt-second')).toBeUndefined()
    await verify.release()
  }, 50_000)

  it('shares one queue across differently-cased Windows workspace paths with payload preservation', async () => {
    if (process.platform !== 'win32') return
    const workspace = await tempDirectory('Workflows-Owner-Intake-')
    const variant = workspace.toUpperCase()
    expect(variant).not.toBe(workspace)
    const bundle = await buildBundle(`
import { OwnerIntakeFileStorage } from '../../src/host/runtime/owner-intake-storage.ts'
const [mode, file, workspaceId, keyHex, eventId, payloadJson] = process.argv.slice(2)
const send = (message) => process.send === undefined ? undefined : new Promise((resolve) => process.send(message, () => resolve(undefined)))
const storage = new OwnerIntakeFileStorage({ workspaceId, file, key: () => Buffer.from(keyHex ?? '', 'hex') })
if (mode === 'hold') {
  await storage.load()
  storage.remember(eventId, JSON.parse(payloadJson))
  await storage.save([{ eventId, scopeId: 'scope-' + eventId, status: 'pending', attempts: 0, nextAttemptAt: Date.now() + 600000 }])
  await send({ type: 'ready', pid: process.pid })
  process.on('message', async (message) => {
    if (message?.type === 'release') {
      await storage.release()
      await send({ type: 'released' })
      process.exit(0)
    }
  })
  setInterval(() => {}, 1000)
} else {
  try {
    await storage.load()
    await send({ type: 'busy', blocked: false })
  } catch (error) {
    await send({ type: 'busy', blocked: true, retryable: error?.retryable === true, name: error?.name, message: error instanceof Error ? error.message : String(error) })
  }
  await send({ type: 'waiting' })
  process.on('message', async (message) => {
    if (message?.type !== 'go') return
    try {
      const records = await storage.load()
      const firstPayload = storage.payloadOf(records[0]?.eventId ?? '')
      storage.remember(eventId, JSON.parse(payloadJson))
      await storage.save([...records, { eventId, scopeId: 'scope-' + eventId, status: 'pending', attempts: 0, nextAttemptAt: Date.now() + 600000 }])
      await send({ type: 'saved', recordIds: records.map((record) => record.eventId), firstPayload, ownPayload: storage.payloadOf(eventId) })
      await storage.release()
      await send({ type: 'released' })
      process.exit(0)
    } catch (error) {
      await send({ type: 'error', retryable: error?.retryable === true, name: error?.name, message: error instanceof Error ? error.message : String(error) })
      process.exit(1)
    }
  })
}
`)
    const first = spawnChild(bundle, [
      'hold',
      ownerIntakeStateFile(workspace),
      workspace,
      KEY_HEX,
      'evt-first',
      JSON.stringify(payload('evt-first')),
    ])
    await first.waitFor('ready')
    const second = spawnChild(bundle, [
      'load-save',
      ownerIntakeStateFile(variant),
      `${variant}\\`,
      KEY_HEX,
      'evt-second',
      JSON.stringify(payload('evt-second')),
    ])
    const busy = await second.waitFor('busy')
    expect(busy).toMatchObject({
      blocked: true,
      retryable: true,
      name: 'OwnerIntakeOwnershipBusyError',
    })
    await second.waitFor('waiting')
    first.send({ type: 'release' })
    await first.waitFor('released')
    await first.waitExit()
    second.send({ type: 'go' })
    const saved = await second.waitFor('saved', 30_000)
    expect(saved.recordIds).toEqual(['evt-first'])
    expect(saved.firstPayload).toEqual(payload('evt-first'))
    expect(saved.ownPayload).toEqual(payload('evt-second'))
    await second.waitFor('released')
    await second.waitExit()
    const verify = storageFor(workspace)
    const records = await verify.load()
    expect(records.map((record) => record.eventId).sort()).toEqual(['evt-first', 'evt-second'])
    expect(verify.payloadOf('evt-first')).toEqual(payload('evt-first'))
    expect(verify.payloadOf('evt-second')).toEqual(payload('evt-second'))
    await verify.release()
  }, 60_000)

  it('fails closed without retrying or rewriting corrupted state in a real process', async () => {
    const workspace = await tempDirectory()
    const file = ownerIntakeStateFile(workspace)
    await seedRecords(workspace, [pendingRecord('evt-signed', 'scope-1')], {
      'evt-signed': payload('evt-signed'),
    })
    const document = JSON.parse(await readFile(file, 'utf8')) as {
      hmac: string
      records: Array<Record<string, unknown>>
    }
    document.hmac = `${document.hmac[0] === 'a' ? 'b' : 'a'}${document.hmac.slice(1)}`
    const corrupted = `${JSON.stringify(document)}\n`
    await writeFile(file, corrupted, 'utf8')
    const bundle = await buildBundle(`
import { OwnerIntakeFileStorage } from '../../src/host/runtime/owner-intake-storage.ts'
import { OwnerIntakeRetry } from '../../src/host/runtime/owner-intake.ts'
import { ProjectionStore } from '../../src/host/runtime/projections.ts'
const [file, workspaceId, keyHex] = process.argv.slice(2)
const send = (message) => process.send === undefined ? undefined : new Promise((resolve) => process.send(message, () => resolve(undefined)))
const storage = new OwnerIntakeFileStorage({ workspaceId, file, key: () => Buffer.from(keyHex ?? '', 'hex') })
const projections = new ProjectionStore()
const intake = new OwnerIntakeRetry({
  workspaceId,
  projections,
  storage,
  baseDelayMs: 20,
  maxDelayMs: 40,
  apply: () => ({ status: 'applied' }),
})
await intake.start()
const gate = intake.checkProtected('scope-1')
const poisoned = projections.isPoisoned(workspaceId, 'owner-intake-unavailable')
const submitResult = await intake.submit({ eventId: 'evt-x', scopeId: 'scope-1' })
const records = intake.records()
await intake.dispose()
await send({ type: 'result', gate, poisoned, submitResult, records })
process.exit(0)
`)
    const child = spawnChild(bundle, [file, ownerIntakeWorkspaceKey(workspace), KEY_HEX])
    const result = await child.waitFor('result', 30_000)
    expect(result.gate).toEqual({
      allowed: false,
      reason: 'owner_intake_unavailable',
      eventIds: [],
      retryable: true,
    })
    expect(result.poisoned).toBe(true)
    expect(result.submitResult).toEqual({
      ok: false,
      reason: 'owner_intake_unavailable',
      retryable: true,
    })
    expect(result.records).toEqual([])
    await child.waitExit()
    expect(await readFile(file, 'utf8')).toBe(corrupted)
    expect(await absent(`${file}.owner`)).toBe(true)
  }, 50_000)

  it('keeps a saved unresolved record over a conflicting local duplicate across ownership change and restart', async () => {
    const workspace = await tempDirectory()
    const file = ownerIntakeStateFile(workspace)
    const bundle = await buildBundle(`
import { OwnerIntakeFileStorage } from '../../src/host/runtime/owner-intake-storage.ts'
import { OwnerIntakeRetry } from '../../src/host/runtime/owner-intake.ts'
import { ProjectionStore } from '../../src/host/runtime/projections.ts'
const [mode, file, workspaceId, keyHex] = process.argv.slice(2)
const send = (message) => process.send === undefined ? undefined : new Promise((resolve) => process.send(message, () => resolve(undefined)))
const storage = new OwnerIntakeFileStorage({ workspaceId, file, key: () => Buffer.from(keyHex ?? '', 'hex') })
if (mode === 'owner') {
  await storage.load()
  storage.remember('evt-dup', { eventId: 'evt-dup', nested: { label: 'disk-payload' } })
  await storage.save([{ eventId: 'evt-dup', scopeId: 'scope-disk', status: 'unresolved', attempts: 2, nextAttemptAt: 0, lastError: 'invalid owner evidence: repository mismatch' }])
  await send({ type: 'ready', pid: process.pid })
  process.on('message', async (message) => {
    if (message?.type === 'release') {
      await storage.release()
      await send({ type: 'released' })
      process.exit(0)
    }
  })
  setInterval(() => {}, 1000)
} else {
  const applied = []
  const intake = new OwnerIntakeRetry({
    workspaceId,
    projections: new ProjectionStore(),
    storage,
    baseDelayMs: 20,
    maxDelayMs: 40,
    random: () => 0,
    apply: async (observation) => {
      applied.push(observation.eventId)
      await send({ type: 'applied', eventId: observation.eventId })
      return { status: 'applied' }
    },
  })
  void intake.start()
  storage.remember('evt-dup', { eventId: 'evt-dup', nested: { label: 'local-duplicate-payload' } })
  const dupResult = await intake.submit({ eventId: 'evt-dup', scopeId: 'scope-local' })
  storage.remember('evt-other', { eventId: 'evt-other', nested: { label: 'other-payload' } })
  const otherResult = await intake.submit({ eventId: 'evt-other', scopeId: 'scope-other' })
  await send({ type: 'submitted', dupResult, otherResult })
  const poll = setInterval(async () => {
    const dup = intake.inspect('evt-dup')
    if (dup?.durable !== true || dup.scopeId !== 'scope-disk' || intake.inspect('evt-other') !== undefined) return
    clearInterval(poll)
    await send({
      type: 'merged',
      dup,
      diskGate: intake.checkProtected('scope-disk'),
      localGate: intake.checkProtected('scope-local'),
      otherGate: intake.checkProtected('scope-other'),
      applied: [...applied],
    })
  }, 10)
  process.on('message', async (message) => {
    if (message?.type === 'finish') {
      clearInterval(poll)
      await intake.dispose()
      await storage.release()
      await send({ type: 'released' })
      process.exit(0)
    }
  })
}
`)
    const args = [file, ownerIntakeWorkspaceKey(workspace), KEY_HEX]
    const owner = spawnChild(bundle, ['owner', ...args])
    await owner.waitFor('ready')
    const contender = spawnChild(bundle, ['contender', ...args])
    const submitted = await contender.waitFor('submitted')
    expect(submitted.dupResult).toEqual({
      ok: true,
      duplicate: false,
      status: 'pending',
      durable: true,
    })
    expect(submitted.otherResult).toEqual({
      ok: true,
      duplicate: false,
      status: 'pending',
      durable: true,
    })
    owner.send({ type: 'release' })
    await owner.waitFor('released')
    await owner.waitExit()
    const merged = await contender.waitFor('merged', 30_000)
    expect(merged.dup).toEqual({
      eventId: 'evt-dup',
      scopeId: 'scope-disk',
      status: 'unresolved',
      attempts: 2,
      nextAttemptAt: 0,
      durable: true,
      lastError: 'invalid owner evidence: repository mismatch',
      conflictScopes: ['scope-local'],
    })
    const blocked = {
      allowed: false,
      reason: 'owner_intake_unresolved',
      eventIds: ['evt-dup'],
      retryable: false,
    }
    expect(merged.diskGate).toEqual(blocked)
    expect(merged.localGate).toEqual(blocked)
    expect(merged.otherGate).toEqual({ allowed: true })
    expect(merged.applied).toEqual(['evt-other'])
    contender.send({ type: 'finish' })
    await contender.waitFor('released')
    await contender.waitExit()

    const restartedStorage = storageFor(workspace)
    const restarted = new OwnerIntakeRetry({
      workspaceId: ownerIntakeWorkspaceKey(workspace),
      projections: new ProjectionStore(),
      storage: restartedStorage,
      apply: () => ({ status: 'applied' }),
    })
    await restarted.start()
    expect(restarted.inspect('evt-dup')).toEqual({
      eventId: 'evt-dup',
      scopeId: 'scope-disk',
      status: 'unresolved',
      attempts: 2,
      nextAttemptAt: 0,
      durable: true,
      lastError: 'invalid owner evidence: repository mismatch',
      conflictScopes: ['scope-local'],
    })
    expect(restarted.checkProtected('scope-disk')).toEqual(blocked)
    expect(restarted.checkProtected('scope-local')).toEqual(blocked)
    expect(restartedStorage.payloadOf('evt-dup')).toEqual({
      eventId: 'evt-dup',
      nested: { label: 'disk-payload' },
    })
    expect(restartedStorage.payloadOf('evt-other')).toBeUndefined()
    await restarted.dispose()

    const verify = storageFor(workspace)
    expect(await verify.load()).toEqual([
      {
        eventId: 'evt-dup',
        scopeId: 'scope-disk',
        status: 'unresolved',
        attempts: 2,
        nextAttemptAt: 0,
        lastError: 'invalid owner evidence: repository mismatch',
        conflictScopes: ['scope-local'],
      },
    ])
    expect(verify.payloadOf('evt-dup')).toEqual({
      eventId: 'evt-dup',
      nested: { label: 'disk-payload' },
    })
    await verify.release()
    expect(await absent(`${file}.owner`)).toBe(true)
  }, 60_000)

  it('durably journals a second-process past-turn event and replays it after that process restarts and ownership changes', async () => {
    const workspace = await tempDirectory()
    const file = ownerIntakeStateFile(workspace)
    const pastPayload = {
      eventId: 'evt-past',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'scope-past',
      originTurn: 1,
      workspaceId: workspace,
      repositoryId: workspace,
      text: 'past turn request',
      nested: { label: 'past-payload' },
    }
    const bundle = await buildBundle(`
import { OwnerIntakeFileStorage } from '../../src/host/runtime/owner-intake-storage.ts'
import { OwnerIntakeRetry } from '../../src/host/runtime/owner-intake.ts'
import { ProjectionStore } from '../../src/host/runtime/projections.ts'
const [mode, file, workspaceId, keyHex, eventId, scopeId, payloadJson] = process.argv.slice(2)
const send = (message) => process.send === undefined ? undefined : new Promise((resolve) => process.send(message, () => resolve(undefined)))
const storage = new OwnerIntakeFileStorage({ workspaceId, file, key: () => Buffer.from(keyHex ?? '', 'hex') })
if (mode === 'owner') {
  await storage.load()
  storage.remember('evt-owner-existing', { eventId: 'evt-owner-existing' })
  await storage.save([{ eventId: 'evt-owner-existing', scopeId: 'scope-owner', status: 'pending', attempts: 0, nextAttemptAt: Date.now() + 600000 }])
  await send({ type: 'ready', pid: process.pid })
  process.on('message', async (message) => {
    if (message?.type === 'release') {
      await storage.release()
      await send({ type: 'released' })
      process.exit(0)
    }
  })
  setInterval(() => {}, 1000)
} else if (mode === 'submitter') {
  const intake = new OwnerIntakeRetry({
    workspaceId,
    projections: new ProjectionStore(),
    storage,
    baseDelayMs: 20,
    maxDelayMs: 40,
    random: () => 0,
    apply: async () => ({ status: 'applied' }),
  })
  const input = JSON.parse(payloadJson)
  const result = await intake.rememberAndSubmit({ eventId, scopeId }, input)
  const duplicate = await intake.rememberAndSubmit({ eventId, scopeId }, input)
  await send({ type: 'submitted', result, duplicate })
  process.exit(0)
} else {
  let applied = 0
  let intake
  intake = new OwnerIntakeRetry({
    workspaceId,
    projections: new ProjectionStore(),
    storage,
    baseDelayMs: 20,
    maxDelayMs: 40,
    random: () => 0,
    apply: (observation) => {
      applied += 1
      const payload = storage.payloadOf(observation.eventId)
      const timer = setInterval(() => {
        if (intake.inspect(observation.eventId) !== undefined) return
        clearInterval(timer)
        void send({ type: 'applied', eventId: observation.eventId, scopeId: observation.scopeId, payload, applied })
      }, 5)
      return { status: 'applied' }
    },
  })
  await intake.start()
  await send({ type: 'waiting', blocked: intake.checkProtected(scopeId) })
  process.on('message', async (message) => {
    if (message?.type === 'finish') {
      await intake.dispose()
      await storage.release()
      await send({ type: 'released', applied })
      process.exit(0)
    }
  })
  setInterval(() => {}, 1000)
}
`)
    const args = [
      file,
      ownerIntakeWorkspaceKey(workspace),
      KEY_HEX,
      'evt-past',
      'scope-past',
      JSON.stringify(pastPayload),
    ]
    const journal = new OwnerIntakeIncomingJournal({
      workspaceId: ownerIntakeWorkspaceKey(workspace),
      file: ownerIntakeIncomingFile(workspace),
      key: () => KEY,
    })
    const owner = spawnChild(bundle, ['owner', ...args])
    await owner.waitFor('ready')
    const submitter = spawnChild(bundle, ['submitter', ...args])
    const submitted = await submitter.waitFor('submitted', 30_000)
    expect(submitted.result).toEqual({
      ok: true,
      duplicate: false,
      status: 'pending',
      durable: true,
    })
    expect(submitted.duplicate).toEqual({
      ok: true,
      duplicate: true,
      status: 'pending',
      durable: true,
    })
    await submitter.waitExit()
    const pending = await journal.pending()
    expect(pending).toEqual([
      {
        eventId: 'evt-past',
        scopeId: 'scope-past',
        payload: pastPayload,
        enqueuedAt: expect.any(Number),
      },
    ])

    const restarted = spawnChild(bundle, ['restart', ...args])
    const waiting = await restarted.waitFor('waiting', 30_000)
    expect(waiting.blocked).toEqual({
      allowed: false,
      reason: 'owner_intake_unavailable',
      eventIds: [],
      retryable: true,
    })
    owner.send({ type: 'release' })
    await owner.waitFor('released')
    await owner.waitExit()
    const applied = await restarted.waitFor('applied', 30_000)
    expect(applied).toEqual({
      type: 'applied',
      eventId: 'evt-past',
      scopeId: 'scope-past',
      payload: pastPayload,
      applied: 1,
    })
    restarted.send({ type: 'finish' })
    const released = await restarted.waitFor('released', 30_000)
    expect(released.applied).toBe(1)
    await restarted.waitExit()
    expect(await journal.pending()).toEqual([])

    const verify = storageFor(workspace)
    const records = await verify.load()
    expect(records).toEqual([
      {
        eventId: 'evt-owner-existing',
        scopeId: 'scope-owner',
        status: 'pending',
        attempts: 0,
        nextAttemptAt: expect.any(Number),
      },
    ])
    expect(verify.payloadOf('evt-owner-existing')).toEqual({ eventId: 'evt-owner-existing' })
    expect(verify.payloadOf('evt-past')).toBeUndefined()
    await verify.release()
    expect(await absent(`${file}.owner`)).toBe(true)
    expect(await absent(`${ownerIntakeIncomingFile(workspace)}.lock`)).toBe(true)
  }, 60_000)
})
