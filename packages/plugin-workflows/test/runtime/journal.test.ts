import { mkdtemp, readdir, readFile, rm, stat, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { RUNTIME_CONTRACT_VERSION, type WorkflowEvent } from '../../src/host/runtime/contracts.ts'
import {
  JournalCorruptionError,
  JournalSequenceError,
  RUNTIME_DIRECTORIES,
  RuntimeJournal,
} from '../../src/host/runtime/journal.ts'

const KEY = Buffer.alloc(32, 0x5a)
const OTHER_KEY = Buffer.alloc(32, 0xa5)
const directories: string[] = []

afterEach(async () => {
  while (directories.length > 0) {
    const directory = directories.pop()
    if (directory !== undefined) await rm(directory, { recursive: true, force: true })
  }
})

async function areaDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-workflows-journal-'))
  directories.push(directory)
  return directory
}

async function openJournal(
  directory: string,
  options: { readonly maxSegmentBytes?: number } = {},
  key = KEY,
): Promise<RuntimeJournal> {
  const journal = new RuntimeJournal(directory, key, options)
  await journal.open()
  return journal
}

function event(overrides: Partial<WorkflowEvent> = {}): WorkflowEvent {
  return {
    v: RUNTIME_CONTRACT_VERSION,
    eventId: 'evt-1',
    producerId: 'host-1',
    producerEpoch: 1,
    sequence: 1,
    workspaceId: 'workspace-1',
    sessionId: 'session-1',
    kind: 'tool/requested',
    observedAt: 100,
    payload: { tool: 'read', isWrite: false },
    ...overrides,
  }
}

async function segmentFiles(directory: string): Promise<string[]> {
  const files = await readdir(join(directory, 'journal'))
  return files.filter((file) => file.endsWith('.jsonl')).sort()
}

describe('runtime journal', () => {
  it('creates the runtime layout, appends ordered records, and reloads them', async () => {
    const directory = await areaDir()
    const journal = new RuntimeJournal(directory, KEY)
    await expect(journal.records()).rejects.toThrow('not open')
    expect(await journal.open()).toBeUndefined()
    expect((await readdir(directory)).sort()).toEqual([...RUNTIME_DIRECTORIES].sort())
    for (const name of RUNTIME_DIRECTORIES) {
      expect((await stat(join(directory, name))).isDirectory()).toBe(true)
    }

    const first = event({ eventId: 'evt-1', sequence: 1 })
    const second = event({
      eventId: 'evt-2',
      sequence: 2,
      kind: 'tool/completed',
      mandatory: true,
      dedupeKey: 'tool:call-1',
      payload: { tool: 'read', isWrite: false, tags: ['a', 1, null, true] },
    })
    const third = event({
      eventId: 'other-1',
      producerId: 'host-2',
      sequence: 0,
      workspaceId: 'workspace-2',
    })
    const acceptedFirst = await journal.append(first)
    const acceptedSecond = await journal.append(second)
    const acceptedThird = await journal.append(third)
    expect(acceptedFirst.status).toBe('accepted')
    expect(acceptedSecond.status).toBe('accepted')
    expect(acceptedThird.status).toBe('accepted')
    if (
      acceptedFirst.status !== 'accepted' ||
      acceptedSecond.status !== 'accepted' ||
      acceptedThird.status !== 'accepted'
    ) {
      throw new Error('expected accepted records')
    }
    expect(acceptedFirst.record.position).toBe(1)
    expect(acceptedSecond.record.position).toBe(2)
    expect(acceptedThird.record.position).toBe(3)
    expect(acceptedFirst.record.checksum).toMatch(/^[a-f0-9]{64}$/u)
    expect(Number.isFinite(acceptedFirst.record.persistedAt)).toBe(true)

    const records = await journal.records()
    expect(records.map((record) => record.position)).toEqual([1, 2, 3])
    expect(records.map((record) => record.event.eventId)).toEqual(['evt-1', 'evt-2', 'other-1'])
    expect(records[1]?.event).toEqual(second)
    expect(records[1]?.event.mandatory).toBe(true)
    expect(await journal.readAll()).toEqual(records)
    expect(await segmentFiles(directory)).toHaveLength(1)

    const reloaded = await openJournal(directory)
    expect(await reloaded.records()).toEqual(records)
    const next = await reloaded.append(
      event({ eventId: 'evt-3', producerId: 'host-2', sequence: 1 }),
    )
    expect(next.status).toBe('accepted')
    if (next.status === 'accepted') expect(next.record.position).toBe(4)
  })

  it('treats exact duplicates as idempotent and rejects conflicting or out-of-order events', async () => {
    const directory = await areaDir()
    const journal = await openJournal(directory)
    const original = event()
    const first = await journal.append(original)
    const duplicate = await journal.append({
      ...original,
      payload: { isWrite: false, tool: 'read' },
    })
    expect(first.status).toBe('accepted')
    expect(duplicate.status).toBe('duplicate')
    if (first.status === 'accepted' && duplicate.status === 'duplicate') {
      expect(duplicate.record).toEqual(first.record)
    }
    expect(await journal.records()).toHaveLength(1)

    await expect(
      journal.append({ ...original, payload: { tool: 'edit', isWrite: true } }),
    ).rejects.toBeInstanceOf(JournalSequenceError)
    await expect(
      journal.append(event({ eventId: 'evt-reused', sequence: 1 })),
    ).rejects.toBeInstanceOf(JournalSequenceError)
    expect((await journal.append(event({ eventId: 'evt-2', sequence: 2 }))).status).toBe('accepted')
    await expect(journal.append(event({ eventId: 'evt-old', sequence: 1 }))).rejects.toBeInstanceOf(
      JournalSequenceError,
    )
    await expect(
      journal.append(event({ eventId: 'evt-stale', producerEpoch: 0, sequence: 10 })),
    ).rejects.toBeInstanceOf(JournalSequenceError)
    await expect(journal.append(event({ eventId: '' }))).rejects.toBeInstanceOf(TypeError)
    await expect(
      journal.append(
        event({
          eventId: 'evt-too-large',
          payload: {
            a: 'x'.repeat(1024),
            b: 'x'.repeat(1024),
            c: 'x'.repeat(1024),
            d: 'x'.repeat(1024),
            e: 'x'.repeat(1024),
          },
        }),
      ),
    ).rejects.toBeInstanceOf(TypeError)
    expect(await journal.records()).toHaveLength(2)
  })

  it('reports a gap without writing and accepts the missing sequence first', async () => {
    const directory = await areaDir()
    const journal = await openJournal(directory)
    expect((await journal.append(event({ eventId: 'e1', sequence: 1 }))).status).toBe('accepted')
    const gap = await journal.append(event({ eventId: 'e3', sequence: 3 }))
    expect(gap).toEqual({
      status: 'gap',
      producerId: 'host-1',
      expectedSequence: 2,
      receivedSequence: 3,
    })
    expect(await journal.records()).toHaveLength(1)
    expect((await journal.append(event({ eventId: 'e2', sequence: 2 }))).status).toBe('accepted')
    expect((await journal.append(event({ eventId: 'e3', sequence: 3 }))).status).toBe('accepted')
    expect((await journal.append(event({ eventId: 'e3', sequence: 3 }))).status).toBe('duplicate')
    expect(
      (await journal.append(event({ eventId: 'e-new-epoch', producerEpoch: 2, sequence: 1 })))
        .status,
    ).toBe('accepted')
    await expect(
      journal.append(event({ eventId: 'e-old-epoch', producerEpoch: 1, sequence: 4 })),
    ).rejects.toBeInstanceOf(JournalSequenceError)

    const reloaded = await openJournal(directory)
    expect((await reloaded.records()).map((record) => record.position)).toEqual([1, 2, 3, 4])
    expect(
      (await reloaded.append(event({ eventId: 'e-new-epoch-2', producerEpoch: 2, sequence: 2 })))
        .status,
    ).toBe('accepted')
  })

  it('rejects tampered, truncated, or wrong-key journal segments', async () => {
    const tamperedDir = await areaDir()
    const tampered = await openJournal(tamperedDir)
    await tampered.append(event({ eventId: 'evt-1', sequence: 1 }))
    await tampered.append(event({ eventId: 'evt-2', sequence: 2 }))
    const [tamperedSegment] = await segmentFiles(tamperedDir)
    if (tamperedSegment === undefined) throw new Error('missing segment')
    const segmentPath = join(tamperedDir, 'journal', tamperedSegment)
    const content = await readFile(segmentPath, 'utf8')
    const changed = content.replace('"tool":"read"', '"tool":"edit"')
    expect(changed).not.toBe(content)
    await writeFile(segmentPath, changed, 'utf8')
    await expect(tampered.records()).rejects.toBeInstanceOf(JournalCorruptionError)
    await expect(tampered.readAll()).rejects.toBeInstanceOf(JournalCorruptionError)
    await expect(openJournal(tamperedDir)).rejects.toBeInstanceOf(JournalCorruptionError)

    const truncatedDir = await areaDir()
    const truncated = await openJournal(truncatedDir)
    await truncated.append(event({ eventId: 'evt-1', sequence: 1 }))
    const [truncatedSegment] = await segmentFiles(truncatedDir)
    if (truncatedSegment === undefined) throw new Error('missing segment')
    const truncatedPath = join(truncatedDir, 'journal', truncatedSegment)
    await truncate(truncatedPath, (await stat(truncatedPath)).size - 4)
    await expect(truncated.records()).rejects.toBeInstanceOf(JournalCorruptionError)
    await expect(openJournal(truncatedDir)).rejects.toBeInstanceOf(JournalCorruptionError)

    const wrongKeyDir = await areaDir()
    const original = await openJournal(wrongKeyDir)
    await original.append(event())
    await expect(openJournal(wrongKeyDir, {}, OTHER_KEY)).rejects.toBeInstanceOf(
      JournalCorruptionError,
    )
  })

  it('persists checkpoints atomically across restarts and rejects tampered or ahead checkpoints', async () => {
    const directory = await areaDir()
    const journal = await openJournal(directory)
    await journal.append(event({ eventId: 'evt-1', sequence: 1 }))
    await journal.append(event({ eventId: 'evt-2', sequence: 2 }))
    const area = '../../escape/checkpoint-area'
    const checkpoint = {
      area,
      throughSequence: 2,
      position: 2,
      savedAt: 1000,
      appliedThrough: { 'other/area': 2 },
    }
    await journal.saveCheckpoint(checkpoint)
    expect(await journal.loadCheckpoint(area)).toEqual(checkpoint)
    expect(await journal.loadCheckpoint('missing-area')).toBeUndefined()
    const files = await readdir(join(directory, 'checkpoints'))
    expect(files).toHaveLength(1)
    expect(files[0]).toMatch(/^[a-f0-9]{64}\.json$/u)
    expect(files.some((file) => file.includes('..') || file.endsWith('.tmp'))).toBe(false)
    await expect(
      journal.saveCheckpoint({ ...checkpoint, area: 'ahead', position: 3, savedAt: 1001 }),
    ).rejects.toBeInstanceOf(RangeError)

    const second = {
      area: 'second/area',
      throughSequence: 2,
      position: 2,
      savedAt: 2000,
      appliedThrough: {},
    }
    await journal.saveCheckpoint(second)
    const reloaded = new RuntimeJournal(directory, KEY)
    expect(await reloaded.open()).toEqual(second)
    expect(await reloaded.loadCheckpoint(area)).toEqual(checkpoint)
    expect(await reloaded.loadCheckpoint()).toEqual(second)

    await reloaded.saveCheckpoint({ ...second, area: 'third', position: 1, savedAt: 3000 })
    const checkpointFiles = await readdir(join(directory, 'checkpoints'))
    expect(checkpointFiles).toHaveLength(3)
    let tamperedFile = ''
    for (const file of checkpointFiles) {
      const path = join(directory, 'checkpoints', file)
      const content = await readFile(path, 'utf8')
      if (content.includes(area)) tamperedFile = path
    }
    expect(tamperedFile).not.toBe('')
    await writeFile(
      tamperedFile,
      (await readFile(tamperedFile, 'utf8')).replace('"throughSequence":2', '"throughSequence":9'),
      'utf8',
    )
    await expect(reloaded.loadCheckpoint(area)).rejects.toBeInstanceOf(JournalCorruptionError)
    await expect(reloaded.loadCheckpoint()).rejects.toBeInstanceOf(JournalCorruptionError)
    await expect(openJournal(directory)).rejects.toBeInstanceOf(JournalCorruptionError)

    const truncatedCheckpointDir = await areaDir()
    const truncatedCheckpoint = await openJournal(truncatedCheckpointDir)
    await truncatedCheckpoint.saveCheckpoint({
      area: 'area',
      throughSequence: 0,
      position: 0,
      savedAt: 1,
      appliedThrough: {},
    })
    const [checkpointFile] = await readdir(join(truncatedCheckpointDir, 'checkpoints'))
    if (checkpointFile === undefined) throw new Error('missing checkpoint file')
    await writeFile(join(truncatedCheckpointDir, 'checkpoints', checkpointFile), '{"v":1', 'utf8')
    await expect(openJournal(truncatedCheckpointDir)).rejects.toBeInstanceOf(JournalCorruptionError)
  })

  it('rotates segments by size and on explicit rotation without losing order', async () => {
    const sizedDir = await areaDir()
    const sized = await openJournal(sizedDir, { maxSegmentBytes: 400 })
    for (let sequence = 1; sequence <= 5; sequence += 1) {
      const result = await sized.append(event({ eventId: `evt-${sequence}`, sequence }))
      expect(result.status).toBe('accepted')
    }
    const files = await segmentFiles(sizedDir)
    expect(files.length).toBeGreaterThan(1)
    const records = await sized.records()
    expect(records.map((record) => record.position)).toEqual([1, 2, 3, 4, 5])
    await expect(
      (await openJournal(sizedDir, { maxSegmentBytes: 400 })).records(),
    ).resolves.toEqual(records)

    const explicitDir = await areaDir()
    const explicit = await openJournal(explicitDir)
    expect((await explicit.append(event({ eventId: 'e1', sequence: 1 }))).status).toBe('accepted')
    await explicit.rotateSegment()
    await explicit.rotateSegment()
    expect((await explicit.append(event({ eventId: 'e2', sequence: 2 }))).status).toBe('accepted')
    const afterRotation = await segmentFiles(explicitDir)
    expect(afterRotation).toHaveLength(2)
    expect((await explicit.append(event({ eventId: 'e3', sequence: 3 }))).status).toBe('accepted')
    expect(await segmentFiles(explicitDir)).toHaveLength(2)
    const explicitRecords = await explicit.records()
    expect(explicitRecords.map((record) => record.position)).toEqual([1, 2, 3])
    await expect((await openJournal(explicitDir)).records()).resolves.toEqual(explicitRecords)
  })

  it('durably enqueues, verifies, reloads, and acknowledges outbox items', async () => {
    const directory = await areaDir()
    const journal = await openJournal(directory)
    const firstInput = {
      id: '../../escape/outbox-item',
      kind: 'owner-intake',
      payload: { eventId: 'evt-1', retry: 1 },
      createdAt: 100,
      attempts: 1,
      notBefore: 50,
      lastError: 'busy',
    }
    const first = await journal.enqueueOutbox(firstInput)
    expect(first).toEqual(firstInput)
    const second = await journal.enqueueOutbox({
      id: 'outbox-item-2',
      kind: 'deliver',
      payload: { flags: [true, null, 2] },
      createdAt: 200,
    })
    expect(second.attempts).toBe(0)
    expect(await journal.pendingOutbox()).toEqual([first, second])
    expect(await journal.enqueueOutbox({ ...firstInput })).toEqual(first)
    expect(
      await journal.enqueueOutbox({
        id: firstInput.id,
        kind: firstInput.kind,
        payload: firstInput.payload,
      }),
    ).toEqual(first)
    await expect(
      journal.enqueueOutbox({ id: firstInput.id, kind: 'other', payload: {} }),
    ).rejects.toBeInstanceOf(JournalSequenceError)
    await expect(
      journal.enqueueOutbox({ id: firstInput.id, kind: firstInput.kind, payload: { x: 1 } }),
    ).rejects.toBeInstanceOf(JournalSequenceError)
    const outboxFiles = await readdir(join(directory, 'outbox'))
    expect(outboxFiles).toHaveLength(2)
    expect(outboxFiles.every((file) => /^[a-f0-9]{64}\.json$/u.test(file))).toBe(true)

    const reloaded = await openJournal(directory)
    expect(await reloaded.pendingOutbox()).toEqual([first, second])
    expect(await reloaded.ackOutbox(first.id)).toBe(true)
    expect(await reloaded.ackOutbox(first.id)).toBe(false)
    expect(await reloaded.pendingOutbox()).toEqual([second])
    const afterAck = await openJournal(directory)
    expect(await afterAck.pendingOutbox()).toEqual([second])

    const remainingFile = (await readdir(join(directory, 'outbox')))[0]
    if (remainingFile === undefined) throw new Error('missing outbox file')
    const remainingPath = join(directory, 'outbox', remainingFile)
    const content = await readFile(remainingPath, 'utf8')
    await writeFile(remainingPath, content.replace('"deliver"', '"tampered"'), 'utf8')
    await expect(afterAck.pendingOutbox()).rejects.toBeInstanceOf(JournalCorruptionError)
    await expect(afterAck.ackOutbox(second.id)).rejects.toBeInstanceOf(JournalCorruptionError)
    await expect(
      openJournal(directory, {}, OTHER_KEY).then((j) => j.pendingOutbox()),
    ).rejects.toBeInstanceOf(JournalCorruptionError)
  })

  it('persists monotonic watermarks and rejects tampered watermark state', async () => {
    const directory = await areaDir()
    const journal = await openJournal(directory)
    expect(journal.watermarks()).toEqual({})
    await expect(journal.advanceWatermark('area/one', 'observed', 2)).rejects.toBeInstanceOf(
      RangeError,
    )
    expect(await journal.advanceWatermark('area/one', 'observed', 1)).toEqual({
      observedSequence: 1,
      persistedSequence: 0,
      appliedSequence: 0,
      settledSequence: 0,
    })
    expect(await journal.advanceWatermark('area/one', 'observed', 2)).toEqual({
      observedSequence: 2,
      persistedSequence: 0,
      appliedSequence: 0,
      settledSequence: 0,
    })
    await expect(journal.advanceWatermark('area/one', 'persisted', 2)).rejects.toBeInstanceOf(
      RangeError,
    )
    expect(await journal.advanceWatermark('area/one', 'persisted', 1)).toEqual({
      observedSequence: 2,
      persistedSequence: 1,
      appliedSequence: 0,
      settledSequence: 0,
    })
    expect(await journal.advanceWatermark('area/one', 'persisted', 2)).toEqual({
      observedSequence: 2,
      persistedSequence: 2,
      appliedSequence: 0,
      settledSequence: 0,
    })
    expect(await journal.advanceWatermark('area/one', 'observed', 2)).toEqual({
      observedSequence: 2,
      persistedSequence: 2,
      appliedSequence: 0,
      settledSequence: 0,
    })
    await expect(journal.advanceWatermark('area/one', 'observed', 1)).rejects.toBeInstanceOf(
      RangeError,
    )
    await expect(journal.advanceWatermark('area/two', 'applied', 1)).rejects.toBeInstanceOf(
      RangeError,
    )
    await journal.advanceWatermark('area/two', 'observed', 1)
    await journal.advanceWatermark('area/two', 'persisted', 1)
    expect(await journal.advanceWatermark('area/two', 'applied', 1)).toEqual({
      observedSequence: 1,
      persistedSequence: 1,
      appliedSequence: 1,
      settledSequence: 0,
    })
    const reloaded = await openJournal(directory)
    expect(reloaded.watermarks()).toEqual({
      'area/one': {
        observedSequence: 2,
        persistedSequence: 2,
        appliedSequence: 0,
        settledSequence: 0,
      },
      'area/two': {
        observedSequence: 1,
        persistedSequence: 1,
        appliedSequence: 1,
        settledSequence: 0,
      },
    })

    const watermarkPath = join(directory, 'checkpoints', 'watermarks.json')
    const content = await readFile(watermarkPath, 'utf8')
    await writeFile(
      watermarkPath,
      content.replace('"observedSequence":2', '"observedSequence":9'),
      'utf8',
    )
    await expect(openJournal(directory)).rejects.toBeInstanceOf(JournalCorruptionError)
  })

  it('never advances watermarks across a persisted sequence gap or lifecycle stage', async () => {
    const directory = await areaDir()
    const journal = await openJournal(directory)
    for (const sequence of [1, 2, 3]) {
      expect((await journal.append(event({ eventId: `gap-${sequence}`, sequence }))).status).toBe(
        'accepted',
      )
    }
    const area = 'workspace-1::session-1'
    await journal.advanceWatermark(area, 'observed', 1)
    await expect(journal.advanceWatermark(area, 'observed', 3)).rejects.toBeInstanceOf(RangeError)
    expect(journal.watermarks()[area]?.observedSequence).toBe(1)
    await journal.advanceWatermark(area, 'persisted', 1)
    await expect(journal.advanceWatermark(area, 'applied', 2)).rejects.toBeInstanceOf(RangeError)
    await expect(journal.advanceWatermark(area, 'settled', 1)).rejects.toBeInstanceOf(RangeError)
    await journal.advanceWatermark(area, 'applied', 1)
    await journal.advanceWatermark(area, 'settled', 1)
    await journal.advanceWatermark(area, 'observed', 2)
    await journal.advanceWatermark(area, 'persisted', 2)
    await journal.advanceWatermark(area, 'observed', 3)
    await journal.advanceWatermark(area, 'persisted', 3)
    await expect(journal.advanceWatermark(area, 'applied', 3)).rejects.toBeInstanceOf(RangeError)
    expect(journal.watermarks()[area]).toEqual({
      observedSequence: 3,
      persistedSequence: 3,
      appliedSequence: 1,
      settledSequence: 1,
    })
    await journal.advanceWatermark(area, 'applied', 2)
    await journal.advanceWatermark(area, 'settled', 2)
    await journal.advanceWatermark(area, 'applied', 3)
    await journal.advanceWatermark(area, 'settled', 3)
    const complete = {
      observedSequence: 3,
      persistedSequence: 3,
      appliedSequence: 3,
      settledSequence: 3,
    }
    expect(journal.watermarks()[area]).toEqual(complete)
    expect((await openJournal(directory)).watermarks()[area]).toEqual(complete)
  })

  it('serializes concurrent appends without sharing positions or losing records', async () => {
    const directory = await areaDir()
    const journal = await openJournal(directory)
    const results = await Promise.all(
      [1, 2, 3, 4, 5].map((sequence) =>
        journal.append(event({ eventId: `concurrent-${sequence}`, sequence })),
      ),
    )
    expect(results.map((result) => result.status)).toEqual([
      'accepted',
      'accepted',
      'accepted',
      'accepted',
      'accepted',
    ])
    const records = await journal.records()
    expect(records.map((record) => record.position)).toEqual([1, 2, 3, 4, 5])
    expect(records.map((record) => record.event.sequence)).toEqual([1, 2, 3, 4, 5])
  })

  it('validates constructor inputs', async () => {
    const directory = await areaDir()
    expect(() => new RuntimeJournal('', KEY)).toThrow(TypeError)
    expect(() => new RuntimeJournal(directory, Buffer.alloc(16))).toThrow(TypeError)
    expect(() => new RuntimeJournal(directory, KEY, { maxSegmentBytes: 0 })).toThrow(RangeError)
  })
})
