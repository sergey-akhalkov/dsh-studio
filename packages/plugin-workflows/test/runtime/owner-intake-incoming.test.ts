import { access, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { OwnerIntakeRetry, ownerIntakeWorkspaceKey } from '../../src/host/runtime/owner-intake.ts'
import {
  OwnerIntakeIncomingConflictError,
  OwnerIntakeIncomingCorruptionError,
  OwnerIntakeIncomingFullError,
  OwnerIntakeIncomingJournal,
  ownerIntakeIncomingDecisionSync,
  ownerIntakeIncomingFile,
  ownerIntakeIncomingReadOnlyDecision,
  readOwnerIntakeIncomingStateReadOnlySync,
} from '../../src/host/runtime/owner-intake-incoming.ts'
import {
  OwnerIntakeFileStorage,
  ownerIntakeStateFile,
} from '../../src/host/runtime/owner-intake-storage.ts'
import { ProjectionStore } from '../../src/host/runtime/projections.ts'

const KEY = Buffer.alloc(32, 0x33)
const tempDirectories: string[] = []

afterEach(async () => {
  for (const directory of tempDirectories.splice(0)) {
    await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }).catch(
      () => undefined,
    )
  }
})

async function tempDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'workflows-owner-incoming-'))
  tempDirectories.push(directory)
  return directory
}

function journalFor(
  workspace: string,
  options: { readonly maxEntries?: number; readonly maxBytes?: number } = {},
): OwnerIntakeIncomingJournal {
  return new OwnerIntakeIncomingJournal({
    workspaceId: ownerIntakeWorkspaceKey(workspace),
    file: ownerIntakeIncomingFile(workspace),
    key: () => KEY,
    ...options,
  })
}

function payload(eventId: string): Record<string, unknown> {
  return { eventId, nested: { list: [1, 2, 3], label: `payload-${eventId}` } }
}

async function absent(path: string): Promise<boolean> {
  try {
    await access(path)
    return false
  } catch {
    return true
  }
}

async function waitUntil(
  check: () => boolean | Promise<boolean>,
  timeoutMs = 5_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error('condition did not settle in time')
}

describe('OwnerIntakeIncomingJournal', () => {
  it('signs, dedupes, bounds and acknowledges incoming observations with atomic replacement', async () => {
    const workspace = await tempDirectory()
    const file = ownerIntakeIncomingFile(workspace)
    const journal = journalFor(workspace, { maxEntries: 2, maxBytes: 4096 })
    expect(await journal.pending()).toEqual([])

    const first = await journal.enqueue({ eventId: 'evt-a', scopeId: 'scope-a' }, payload('evt-a'))
    expect(first).toMatchObject({
      eventId: 'evt-a',
      scopeId: 'scope-a',
      payload: payload('evt-a'),
    })
    expect(
      await journal.enqueue({ eventId: 'evt-a', scopeId: 'scope-a' }, payload('evt-a')),
    ).toEqual(first)
    await expect(
      journal.enqueue({ eventId: 'evt-a', scopeId: 'scope-b' }, payload('evt-a')),
    ).rejects.toBeInstanceOf(OwnerIntakeIncomingConflictError)
    await expect(
      journal.enqueue({ eventId: 'evt-a', scopeId: 'scope-a' }, payload('other')),
    ).rejects.toBeInstanceOf(OwnerIntakeIncomingConflictError)

    await journal.enqueue({ eventId: 'evt-b', scopeId: 'scope-b' }, payload('evt-b'))
    expect((await journal.pending()).map((entry) => entry.eventId)).toEqual(['evt-a', 'evt-b'])
    await expect(
      journal.enqueue({ eventId: 'evt-c', scopeId: 'scope-c' }, payload('evt-c')),
    ).rejects.toBeInstanceOf(OwnerIntakeIncomingFullError)

    const raw = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
    expect(Object.keys(raw).sort()).toEqual(['entries', 'hmac', 'v', 'workspaceId'])
    expect(raw.v).toBe(1)
    expect(raw.workspaceId).toBe(ownerIntakeWorkspaceKey(workspace))
    expect(raw.hmac).toMatch(/^[a-f0-9]{64}$/u)
    expect((raw.entries as Array<{ readonly payload: unknown }>)[0]?.payload).toEqual(
      payload('evt-a'),
    )
    expect(await readdir(dirname(file))).toEqual(['incoming.json'])
    expect(await absent(`${file}.lock`)).toBe(true)

    await journal.acknowledge(['evt-missing', 'evt-a'])
    expect(await journal.pending()).toEqual([
      {
        eventId: 'evt-b',
        scopeId: 'scope-b',
        payload: payload('evt-b'),
        enqueuedAt: expect.any(Number),
      },
    ])
    await journal.acknowledge(['evt-b'])
    expect(await journal.pending()).toEqual([])
    expect(await readdir(dirname(file))).toEqual(['incoming.json'])

    const sizedWorkspace = await tempDirectory()
    const sized = journalFor(sizedWorkspace, { maxBytes: 200 })
    await expect(
      sized.enqueue({ eventId: 'evt-large', scopeId: 'scope-large' }, payload('evt-large')),
    ).rejects.toBeInstanceOf(OwnerIntakeIncomingFullError)
    expect(await absent(ownerIntakeIncomingFile(sizedWorkspace))).toBe(true)

    const concurrentWorkspace = await tempDirectory()
    const concurrentFile = ownerIntakeIncomingFile(concurrentWorkspace)
    const left = new OwnerIntakeIncomingJournal({
      workspaceId: concurrentWorkspace,
      file: concurrentFile,
      key: () => KEY,
    })
    const right = new OwnerIntakeIncomingJournal({
      workspaceId: concurrentWorkspace,
      file: concurrentFile,
      key: () => KEY,
    })
    await Promise.all([
      left.enqueue({ eventId: 'evt-left', scopeId: 'scope-left' }, payload('evt-left')),
      right.enqueue({ eventId: 'evt-right', scopeId: 'scope-right' }, payload('evt-right')),
    ])
    const pending = await journalFor(concurrentWorkspace).pending()
    expect(pending.map((entry) => entry.eventId).sort()).toEqual(['evt-left', 'evt-right'])
    expect(pending.find((entry) => entry.eventId === 'evt-left')?.payload).toEqual(
      payload('evt-left'),
    )
    expect(pending.find((entry) => entry.eventId === 'evt-right')?.payload).toEqual(
      payload('evt-right'),
    )
  })

  it('fails closed on tampered or malformed incoming state without overwriting it', async () => {
    const workspace = await tempDirectory()
    const file = ownerIntakeIncomingFile(workspace)
    const journal = journalFor(workspace)
    await journal.enqueue({ eventId: 'evt-a', scopeId: 'scope-a' }, payload('evt-a'))
    const original = await readFile(file, 'utf8')
    const document = JSON.parse(original) as {
      entries: Array<{ payload: { nested: { label: string } } }>
    }
    const entry = document.entries[0]
    if (entry === undefined) throw new Error('seed entry missing')
    entry.payload.nested.label = 'tampered'
    const tampered = `${JSON.stringify(document)}\n`
    await writeFile(file, tampered, 'utf8')

    await expect(journal.pending()).rejects.toBeInstanceOf(OwnerIntakeIncomingCorruptionError)
    await expect(
      journal.enqueue({ eventId: 'evt-b', scopeId: 'scope-b' }, payload('evt-b')),
    ).rejects.toBeInstanceOf(OwnerIntakeIncomingCorruptionError)
    expect(await readFile(file, 'utf8')).toBe(tampered)

    await writeFile(file, '{not valid json\n', 'utf8')
    await expect(journal.pending()).rejects.toBeInstanceOf(OwnerIntakeIncomingCorruptionError)
    expect(await readFile(file, 'utf8')).toBe('{not valid json\n')
  })

  it('fails the queue closed when the incoming outbox is corrupt or tampered', async () => {
    const workspace = await tempDirectory()
    const file = ownerIntakeIncomingFile(workspace)
    const stateFile = ownerIntakeStateFile(workspace)
    const workspaceId = ownerIntakeWorkspaceKey(workspace)
    await journalFor(workspace).enqueue({ eventId: 'evt-a', scopeId: 'scope-a' }, payload('evt-a'))
    const document = JSON.parse(await readFile(file, 'utf8')) as {
      entries: Array<{ payload: { nested: { label: string } } }>
    }
    const entry = document.entries[0]
    if (entry === undefined) throw new Error('seed entry missing')
    entry.payload.nested.label = 'tampered'
    const tampered = `${JSON.stringify(document)}\n`
    await writeFile(file, tampered, 'utf8')

    const storage = new OwnerIntakeFileStorage({
      workspaceId,
      file: stateFile,
      key: () => KEY,
    })
    const projections = new ProjectionStore()
    const intake = new OwnerIntakeRetry({
      workspaceId,
      projections,
      storage,
      apply: () => ({ status: 'applied' }),
    })
    await intake.start()
    expect(projections.isPoisoned(workspaceId, 'owner-intake-unavailable')).toBe(true)
    expect(intake.checkProtected('scope-a')).toEqual({
      allowed: false,
      reason: 'owner_intake_unavailable',
      eventIds: [],
      retryable: true,
    })
    expect(await intake.submit({ eventId: 'evt-b', scopeId: 'scope-b' })).toEqual({
      ok: false,
      reason: 'owner_intake_unavailable',
      retryable: true,
    })
    await intake.dispose()
    expect(await readFile(file, 'utf8')).toBe(tampered)
    expect(await absent(`${stateFile}.owner`)).toBe(true)
  })

  it('replays a second-process outbox event into a live owner queue and dedupes duplicate submissions', async () => {
    const workspace = await tempDirectory()
    const stateFile = ownerIntakeStateFile(workspace)
    const workspaceId = ownerIntakeWorkspaceKey(workspace)
    const applied: Array<Record<string, unknown>> = []
    const ownerStorage = new OwnerIntakeFileStorage({
      workspaceId,
      file: stateFile,
      key: () => KEY,
    })
    const owner = new OwnerIntakeRetry({
      workspaceId,
      projections: new ProjectionStore(),
      storage: ownerStorage,
      baseDelayMs: 10,
      maxDelayMs: 20,
      random: () => 0,
      apply: (observation) => {
        applied.push({
          eventId: observation.eventId,
          scopeId: observation.scopeId,
          payload: ownerStorage.payloadOf(observation.eventId),
        })
        return { status: 'applied' }
      },
    })
    await owner.start()
    const submitterStorage = new OwnerIntakeFileStorage({
      workspaceId,
      file: stateFile,
      key: () => KEY,
    })
    const submitter = new OwnerIntakeRetry({
      workspaceId,
      projections: new ProjectionStore(),
      storage: submitterStorage,
      baseDelayMs: 10,
      maxDelayMs: 20,
      random: () => 0,
      apply: () => ({ status: 'applied' }),
    })
    await submitter.start()
    const first = await submitter.rememberAndSubmit(
      { eventId: 'evt-live', scopeId: 'scope-live' },
      payload('evt-live'),
    )
    const duplicate = await submitter.rememberAndSubmit(
      { eventId: 'evt-live', scopeId: 'scope-live' },
      payload('evt-live'),
    )
    expect(first).toEqual({
      ok: true,
      duplicate: false,
      status: 'pending',
      durable: true,
    })
    expect(duplicate).toEqual({
      ok: true,
      duplicate: true,
      status: 'pending',
      durable: true,
    })
    await waitUntil(() => applied.length >= 1)
    expect(applied).toEqual([
      {
        eventId: 'evt-live',
        scopeId: 'scope-live',
        payload: payload('evt-live'),
      },
    ])
    await waitUntil(async () => (await journalFor(workspace).pending()).length === 0)
    await submitter.dispose()
    await owner.dispose()
    expect(await journalFor(workspace).pending()).toEqual([])
  })

  it('blocks a scope synchronously while the incoming journal lock delays the durable write', async () => {
    const workspace = await tempDirectory()
    const stateFile = ownerIntakeStateFile(workspace)
    const workspaceId = ownerIntakeWorkspaceKey(workspace)
    const storage = new OwnerIntakeFileStorage({
      workspaceId,
      file: stateFile,
      key: () => KEY,
    })
    const intake = new OwnerIntakeRetry({
      workspaceId,
      projections: new ProjectionStore(),
      storage,
      baseDelayMs: 60_000,
      maxDelayMs: 60_000,
      random: () => 0,
      apply: () => ({ status: 'retry', reason: 'hold pending' }),
    })
    await intake.start()
    const lockDir = `${ownerIntakeIncomingFile(workspace)}.lock`
    await mkdir(lockDir, { recursive: true })
    await writeFile(
      join(lockDir, 'owner.lock-hold.json'),
      `${JSON.stringify({ token: 'lock-hold', pid: process.pid, at: Date.now() })}\n`,
      'utf8',
    )
    const submission = intake.rememberAndSubmit(
      { eventId: 'evt-blocked', scopeId: 'scope-blocked' },
      payload('evt-blocked'),
    )
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(intake.checkProtected('scope-blocked')).toEqual({
      allowed: false,
      reason: 'owner_intake_pending',
      eventIds: ['evt-blocked'],
      retryable: true,
    })
    expect(intake.checkProtected('scope-other')).toEqual({ allowed: true })
    await rm(lockDir, { recursive: true, force: true })
    expect(await submission).toEqual({
      ok: true,
      duplicate: false,
      status: 'pending',
      durable: true,
    })
    expect(intake.checkProtected('scope-blocked')).toEqual({
      allowed: false,
      reason: 'owner_intake_pending',
      eventIds: ['evt-blocked'],
      retryable: true,
    })
    await intake.dispose()
  })

  it('exposes a sync fail-closed read-only incoming decision for cross-process gates', async () => {
    const workspace = await tempDirectory()
    const file = ownerIntakeIncomingFile(workspace)
    const workspaceId = ownerIntakeWorkspaceKey(workspace)
    const missing = readOwnerIntakeIncomingStateReadOnlySync(file, workspaceId, KEY)
    expect(missing).toEqual({ kind: 'missing' })
    expect(ownerIntakeIncomingReadOnlyDecision(missing, 'scope-a')).toEqual({ allowed: true })
    expect(ownerIntakeIncomingDecisionSync(file, workspaceId, KEY, 'scope-a')).toEqual({
      allowed: true,
    })

    await journalFor(workspace).enqueue({ eventId: 'evt-a', scopeId: 'scope-a' }, payload('evt-a'))
    const pending = readOwnerIntakeIncomingStateReadOnlySync(file, workspaceId, KEY)
    expect(pending.kind).toBe('ok')
    expect(ownerIntakeIncomingReadOnlyDecision(pending, 'scope-a')).toEqual({
      allowed: false,
      reason: 'owner_intake_pending',
      eventIds: ['evt-a'],
      retryable: true,
    })
    expect(ownerIntakeIncomingDecisionSync(file, workspaceId, KEY, 'scope-a')).toEqual({
      allowed: false,
      reason: 'owner_intake_pending',
      eventIds: ['evt-a'],
      retryable: true,
    })
    expect(ownerIntakeIncomingDecisionSync(file, workspaceId, KEY, 'scope-b')).toEqual({
      allowed: true,
    })

    const document = JSON.parse(await readFile(file, 'utf8')) as {
      entries: Array<{ payload: { nested: { label: string } } }>
    }
    const entry = document.entries[0]
    if (entry === undefined) throw new Error('seed entry missing')
    entry.payload.nested.label = 'tampered'
    await writeFile(file, `${JSON.stringify(document)}\n`, 'utf8')
    const invalid = readOwnerIntakeIncomingStateReadOnlySync(file, workspaceId, KEY)
    expect(invalid).toEqual({ kind: 'invalid' })
    expect(ownerIntakeIncomingReadOnlyDecision(invalid, 'scope-a')).toEqual({
      allowed: false,
      reason: 'owner_intake_unavailable',
      eventIds: [],
      retryable: false,
    })
    expect(ownerIntakeIncomingDecisionSync(file, workspaceId, KEY, 'scope-a')).toEqual({
      allowed: false,
      reason: 'owner_intake_unavailable',
      eventIds: [],
      retryable: false,
    })
  })
})
