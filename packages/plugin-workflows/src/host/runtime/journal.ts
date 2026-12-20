import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdir, open, readdir, readFile, rename, stat, unlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import {
  type AreaWatermarks,
  type CompactPayload,
  type CompactPrimitive,
  type JournalCheckpoint,
  type JournalRecord,
  MAX_EVENT_PAYLOAD_BYTES,
  MAX_EVENT_TEXT_LENGTH,
  validateWorkflowEvent,
  type WorkflowEvent,
} from './contracts.js'
import { eventArea } from './event-intake.js'

/** Directories owned below one runtime area directory. */
export const RUNTIME_DIRECTORIES = [
  'inbox',
  'journal',
  'checkpoints',
  'leases',
  'outbox',
  'indexes',
  'snapshots',
] as const

export const DEFAULT_MAX_SEGMENT_BYTES = 1024 * 1024

export type WatermarkStage = 'observed' | 'persisted' | 'applied' | 'settled'

export type JournalAppendResult =
  | { readonly status: 'accepted'; readonly record: JournalRecord }
  | { readonly status: 'duplicate'; readonly record: JournalRecord }
  | {
      readonly status: 'gap'
      readonly producerId: string
      readonly expectedSequence: number
      readonly receivedSequence: number
    }

export interface OutboxEntryInput {
  readonly id: string
  readonly kind: string
  readonly payload?: CompactPayload
  readonly createdAt?: number
  readonly attempts?: number
  readonly notBefore?: number
  readonly lastError?: string
}

export interface OutboxEntry {
  readonly id: string
  readonly kind: string
  readonly payload: CompactPayload
  readonly createdAt: number
  readonly attempts: number
  readonly notBefore?: number
  readonly lastError?: string
}

/** Integrity failure in a journal segment, checkpoint, watermark file, or outbox item. */
export class JournalCorruptionError extends Error {
  override readonly name = 'JournalCorruptionError'
}

/** Caller violated per-producer ordering, epoch, or event identity. */
export class JournalSequenceError extends Error {
  override readonly name = 'JournalSequenceError'
}

const RECORD_DOMAIN = 'workflows/runtime/journal/v1/record'
const CHECKPOINT_DOMAIN = 'workflows/runtime/journal/v1/checkpoint'
const WATERMARK_DOMAIN = 'workflows/runtime/journal/v1/watermarks'
const OUTBOX_DOMAIN = 'workflows/runtime/journal/v1/outbox'
const HEX_SIGNATURE = /^[a-f0-9]{64}$/u
const SEGMENT_FILE = /^segment-(\d{12})\.jsonl$/u
const ID_FILE = /^[a-f0-9]{64}\.json$/u
const STAGES = {
  observed: 'observedSequence',
  persisted: 'persistedSequence',
  applied: 'appliedSequence',
  settled: 'settledSequence',
} as const
const WATERMARK_KEYS = [
  'observedSequence',
  'persistedSequence',
  'appliedSequence',
  'settledSequence',
] as const
const ZERO_WATERMARKS: AreaWatermarks = {
  observedSequence: 0,
  persistedSequence: 0,
  appliedSequence: 0,
  settledSequence: 0,
}

/**
 * Durable, HMAC-protected runtime storage for one runtime area. A single runtime owner writes
 * each area; every file is fsynced before its write is reported as durable.
 */
export class RuntimeJournal {
  private readonly areaDir: string
  private readonly journalDir: string
  private readonly checkpointsDir: string
  private readonly outboxDir: string
  private readonly hmacKey: Buffer
  private readonly maxSegmentBytes: number
  private readonly eventIndex = new Map<
    string,
    { readonly canonical: string; readonly record: JournalRecord }
  >()
  private readonly producers = new Map<
    string,
    { readonly epoch: number; readonly sequence: number }
  >()
  private watermarkState = new Map<string, AreaWatermarks>()
  private nextPosition = 1
  private nextSegmentNumber = 1
  private writableSegment: { readonly number: number; readonly size: number } | undefined
  private opened = false
  private latestCheckpoint: JournalCheckpoint | undefined
  private mutationTail: Promise<void> = Promise.resolve()

  constructor(
    areaDir: string,
    hmacKey: Buffer,
    options: { readonly maxSegmentBytes?: number } = {},
  ) {
    if (typeof areaDir !== 'string' || areaDir.trim() === '') {
      throw new TypeError('journal area directory must be a non-empty path')
    }
    if (!Buffer.isBuffer(hmacKey) || hmacKey.length < 32) {
      throw new TypeError('journal HMAC key must be a Buffer of at least 32 bytes')
    }
    const maxSegmentBytes = options.maxSegmentBytes ?? DEFAULT_MAX_SEGMENT_BYTES
    if (!Number.isSafeInteger(maxSegmentBytes) || maxSegmentBytes <= 0) {
      throw new RangeError('maxSegmentBytes must be a positive integer')
    }
    this.areaDir = resolve(areaDir)
    this.journalDir = join(this.areaDir, 'journal')
    this.checkpointsDir = join(this.areaDir, 'checkpoints')
    this.outboxDir = join(this.areaDir, 'outbox')
    this.hmacKey = Buffer.from(hmacKey)
    this.maxSegmentBytes = maxSegmentBytes
  }

  /** Creates the area layout, verifies existing segments, and loads the latest checkpoint. */
  async open(): Promise<JournalCheckpoint | undefined> {
    if (this.opened) return this.latestCheckpoint
    await mkdir(this.areaDir, { recursive: true })
    await Promise.all(
      RUNTIME_DIRECTORIES.map((directory) =>
        mkdir(join(this.areaDir, directory), { recursive: true }),
      ),
    )
    const records = await this.readJournal()
    await this.resetState(records)
    this.opened = true
    try {
      this.latestCheckpoint = await this.loadCheckpoint()
      this.watermarkState = await this.readWatermarks()
      return this.latestCheckpoint
    } catch (error) {
      this.opened = false
      this.watermarkState.clear()
      throw error
    }
  }

  /** Validates and persists one event; a gap is reported without writing anything. */
  append(input: WorkflowEvent): Promise<JournalAppendResult> {
    return this.serialize(() => this.appendLocked(input))
  }

  private async appendLocked(input: WorkflowEvent): Promise<JournalAppendResult> {
    this.assertOpen()
    const event = normalizeWorkflowEvent(input)
    if (event === undefined) throw new TypeError('workflow event is invalid or not compact')
    const canonical = canonicalJson(event)
    const known = this.eventIndex.get(event.eventId)
    if (known !== undefined) {
      if (known.canonical !== canonical) {
        throw new JournalSequenceError(
          `event ${event.eventId} conflicts with a previously accepted event`,
        )
      }
      return { status: 'duplicate', record: known.record }
    }
    const producer = this.producers.get(event.producerId)
    if (producer !== undefined) {
      if (event.producerEpoch < producer.epoch) {
        throw new JournalSequenceError(
          `producer ${event.producerId} epoch ${event.producerEpoch} is older than ${producer.epoch}`,
        )
      }
      if (event.producerEpoch === producer.epoch) {
        if (event.sequence > producer.sequence + 1) {
          return {
            status: 'gap',
            producerId: event.producerId,
            expectedSequence: producer.sequence + 1,
            receivedSequence: event.sequence,
          }
        }
        if (event.sequence <= producer.sequence) {
          throw new JournalSequenceError(
            `producer ${event.producerId} sequence ${event.sequence} is out of order; expected ${producer.sequence + 1}`,
          )
        }
      }
    }

    const position = this.nextPosition
    const persistedAt = Date.now()
    const checksum = this.sign(RECORD_DOMAIN, { position, event, persistedAt })
    const record: JournalRecord = { position, event, persistedAt, checksum }
    const line = `${JSON.stringify(record)}\n`
    const bytes = Buffer.byteLength(line, 'utf8')
    const writable = this.writableSegment
    let segmentNumber: number
    let priorSize: number
    let createNew: boolean
    if (
      writable === undefined ||
      (writable.size > 0 && writable.size + bytes > this.maxSegmentBytes)
    ) {
      segmentNumber = this.nextSegmentNumber
      priorSize = 0
      createNew = true
    } else {
      segmentNumber = writable.number
      priorSize = writable.size
      createNew = false
    }
    const file = join(this.journalDir, segmentFileName(segmentNumber))
    const handle = await open(file, createNew ? 'wx' : 'a', 0o600)
    try {
      await handle.writeFile(line, 'utf8')
      await handle.sync()
    } finally {
      await handle.close()
    }
    this.writableSegment = {
      number: segmentNumber,
      size: priorSize + bytes,
    }
    this.nextSegmentNumber = segmentNumber + 1
    this.nextPosition = position + 1
    this.eventIndex.set(event.eventId, { canonical, record })
    this.producers.set(event.producerId, {
      epoch: event.producerEpoch,
      sequence: event.sequence,
    })
    return { status: 'accepted', record }
  }

  /** Seals the active segment so the next accepted append starts a new one. */
  rotateSegment(): Promise<void> {
    return this.serialize(async () => {
      this.assertOpen()
      if (this.writableSegment !== undefined) {
        this.nextSegmentNumber = this.writableSegment.number + 1
        this.writableSegment = undefined
      }
    })
  }

  /** Re-verifies every segment and returns records in persisted position order. */
  async records(): Promise<JournalRecord[]> {
    await this.mutationTail
    this.assertOpen()
    return this.readJournal()
  }

  readAll(): Promise<JournalRecord[]> {
    return this.records()
  }

  /** Atomically and durably replaces one area's signed checkpoint. */
  saveCheckpoint(input: JournalCheckpoint): Promise<void> {
    return this.serialize(() => this.saveCheckpointLocked(input))
  }

  private async saveCheckpointLocked(input: JournalCheckpoint): Promise<void> {
    this.assertOpen()
    const checkpoint = normalizeCheckpoint(input)
    if (checkpoint === undefined) throw new TypeError('invalid journal checkpoint')
    const count = (await this.readJournal()).length
    if (checkpoint.position > count) {
      throw new RangeError('checkpoint position is beyond the end of the journal')
    }
    const document = {
      v: 1,
      checkpoint,
      hmac: this.sign(CHECKPOINT_DOMAIN, checkpoint),
    }
    await atomicWriteJson(this.checkpointsDir, idFileName(checkpoint.area), document)
    if (
      this.latestCheckpoint === undefined ||
      checkpoint.savedAt >= this.latestCheckpoint.savedAt
    ) {
      this.latestCheckpoint = checkpoint
    }
  }

  /** Loads one area's checkpoint, or the latest verified checkpoint across all areas. */
  async loadCheckpoint(area?: string): Promise<JournalCheckpoint | undefined> {
    await this.mutationTail
    this.assertOpen()
    if (area !== undefined && !boundedString(area)) {
      throw new TypeError('checkpoint area must be a non-empty bounded string')
    }
    const tip = (await this.readJournal()).length
    if (area !== undefined) {
      return this.readCheckpointFile(idFileName(area), tip)
    }
    const files = await this.listCheckpointFiles()
    const loaded: { readonly file: string; readonly checkpoint: JournalCheckpoint }[] = []
    for (const file of files) {
      const checkpoint = await this.readCheckpointFile(file, tip)
      if (checkpoint !== undefined) loaded.push({ file, checkpoint })
    }
    loaded.sort(
      (left, right) =>
        right.checkpoint.savedAt - left.checkpoint.savedAt || (left.file < right.file ? -1 : 1),
    )
    const latest = loaded[0]?.checkpoint
    if (latest !== undefined) this.latestCheckpoint = latest
    return latest
  }

  /** Returns a snapshot of all persisted area watermarks. */
  watermarks(): Readonly<Record<string, AreaWatermarks>> {
    return Object.fromEntries(
      [...this.watermarkState.entries()]
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([area, marks]) => [area, { ...marks }]),
    )
  }

  /** Advances one area stage monotonically and persists the signed watermark state. */
  advanceWatermark(area: string, stage: WatermarkStage, sequence: number): Promise<AreaWatermarks> {
    return this.serialize(() => this.advanceWatermarkLocked(area, stage, sequence))
  }

  private async advanceWatermarkLocked(
    area: string,
    stage: WatermarkStage,
    sequence: number,
  ): Promise<AreaWatermarks> {
    this.assertOpen()
    if (!boundedString(area))
      throw new TypeError('watermark area must be a non-empty bounded string')
    const key = STAGES[stage]
    if (key === undefined) throw new TypeError(`unknown watermark stage: ${String(stage)}`)
    if (!nonNegativeInteger(sequence)) {
      throw new RangeError('watermark sequence must be a non-negative safe integer')
    }
    const previous = this.watermarkState.get(area)
    const current = previous ?? ZERO_WATERMARKS
    if (sequence < current[key]) throw new RangeError('watermark cannot move backwards')
    if (sequence === current[key]) return { ...current }
    const previousStage =
      stage === 'persisted'
        ? 'observed'
        : stage === 'applied'
          ? 'persisted'
          : stage === 'settled'
            ? 'applied'
            : undefined
    if (previousStage !== undefined && sequence > current[STAGES[previousStage]]) {
      throw new RangeError(`watermark ${stage} cannot pass ${previousStage}`)
    }
    let nextPersisted: number | undefined
    for (const { record } of this.eventIndex.values()) {
      const event = record.event
      if (eventArea(event) !== area || event.sequence <= current[key]) continue
      if (nextPersisted === undefined || event.sequence < nextPersisted) {
        nextPersisted = event.sequence
      }
    }
    if (nextPersisted !== undefined) {
      if (sequence !== nextPersisted) {
        throw new RangeError('watermark cannot skip a persisted event')
      }
    } else if (sequence > current[key] + 1) {
      throw new RangeError('watermark sequence gap')
    }
    const next: AreaWatermarks = { ...current, [key]: sequence }
    this.watermarkState.set(area, next)
    try {
      await this.persistWatermarks()
    } catch (error) {
      if (previous === undefined) this.watermarkState.delete(area)
      else this.watermarkState.set(area, previous)
      throw error
    }
    return { ...next }
  }

  /** Durably enqueues an idempotent action; re-enqueueing the same content returns the existing item. */
  enqueueOutbox(input: OutboxEntryInput): Promise<OutboxEntry> {
    return this.serialize(() => this.enqueueOutboxLocked(input))
  }

  private async enqueueOutboxLocked(input: OutboxEntryInput): Promise<OutboxEntry> {
    this.assertOpen()
    const candidate = normalizeOutboxInput(input, Date.now())
    if (candidate === undefined) throw new TypeError('invalid outbox entry')
    const file = idFileName(candidate.id)
    const existing = await this.readOutboxFile(file)
    if (existing !== undefined) {
      if (!sameOutboxRequest(input, existing, candidate)) {
        throw new JournalSequenceError(
          `outbox item ${candidate.id} already exists with different content`,
        )
      }
      return existing
    }
    const document = {
      v: 1,
      item: candidate,
      hmac: this.sign(OUTBOX_DOMAIN, candidate),
    }
    await atomicWriteJson(this.outboxDir, file, document)
    return candidate
  }

  /** Verifies and returns every unacknowledged outbox item in deterministic order. */
  async pendingOutbox(): Promise<OutboxEntry[]> {
    await this.mutationTail
    this.assertOpen()
    const entries = await readdir(this.outboxDir, { withFileTypes: true })
    const files: string[] = []
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue
      if (!ID_FILE.test(entry.name)) {
        throw new JournalCorruptionError(`unexpected outbox file ${entry.name}`)
      }
      files.push(entry.name)
    }
    files.sort()
    const items: OutboxEntry[] = []
    for (const file of files) {
      const item = await this.readOutboxFile(file)
      if (item !== undefined) items.push(item)
    }
    return items.sort(
      (left, right) =>
        left.createdAt - right.createdAt || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
    )
  }

  /** Verifies then removes one outbox item; false means it was already acknowledged. */
  ackOutbox(id: string): Promise<boolean> {
    return this.serialize(() => this.ackOutboxLocked(id))
  }

  private async ackOutboxLocked(id: string): Promise<boolean> {
    this.assertOpen()
    if (!boundedString(id)) throw new TypeError('outbox id must be a non-empty bounded string')
    const file = idFileName(id)
    const existing = await this.readOutboxFile(file)
    if (existing === undefined) return false
    try {
      await unlink(join(this.outboxDir, file))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
      throw error
    }
    return true
  }

  private assertOpen(): void {
    if (!this.opened) throw new Error('runtime journal is not open')
  }

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const result = this.mutationTail.then(work)
    this.mutationTail = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }

  private sign(domain: string, payload: unknown): string {
    return createHmac('sha256', this.hmacKey)
      .update(`${domain}\n${canonicalJson(payload)}`)
      .digest('hex')
  }

  private verifySignature(domain: string, payload: unknown, signature: unknown): boolean {
    if (typeof signature !== 'string' || !HEX_SIGNATURE.test(signature)) return false
    const expected = Buffer.from(this.sign(domain, payload), 'hex')
    const actual = Buffer.from(signature, 'hex')
    return expected.length === actual.length && timingSafeEqual(expected, actual)
  }

  private async resetState(records: readonly JournalRecord[]): Promise<void> {
    this.eventIndex.clear()
    this.producers.clear()
    for (const record of records) {
      const { event } = record
      this.eventIndex.set(event.eventId, {
        canonical: canonicalJson(event),
        record,
      })
      const known = this.producers.get(event.producerId)
      if (known === undefined || event.producerEpoch > known.epoch) {
        this.producers.set(event.producerId, {
          epoch: event.producerEpoch,
          sequence: event.sequence,
        })
      } else if (event.producerEpoch === known.epoch) {
        this.producers.set(event.producerId, { epoch: known.epoch, sequence: event.sequence })
      }
    }
    this.nextPosition = records.length + 1
    const segments = await this.journalSegments()
    const last = segments[segments.length - 1]
    if (last === undefined) {
      this.writableSegment = undefined
      this.nextSegmentNumber = 1
      return
    }
    const size = (await stat(join(this.journalDir, last.name))).size
    this.writableSegment = { number: last.number, size }
    this.nextSegmentNumber = last.number + 1
  }

  private async journalSegments(): Promise<{ readonly number: number; readonly name: string }[]> {
    const entries = await readdir(this.journalDir, { withFileTypes: true })
    const segments: { readonly number: number; readonly name: string }[] = []
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue
      const match = SEGMENT_FILE.exec(entry.name)
      const digits = match?.[1]
      if (digits === undefined) {
        throw new JournalCorruptionError(`unexpected journal segment ${entry.name}`)
      }
      segments.push({ number: Number(digits), name: entry.name })
    }
    segments.sort((left, right) => left.number - right.number)
    // shortcut: deleting the newest segment without a checkpoint looks like an empty tail; reconciliation owns lost mandatory events.
    for (let index = 0; index < segments.length; index += 1) {
      if (segments[index]?.number !== index + 1) {
        throw new JournalCorruptionError('journal segment sequence is incomplete')
      }
    }
    return segments
  }

  private async readJournal(): Promise<JournalRecord[]> {
    const records: JournalRecord[] = []
    const eventIds = new Set<string>()
    const producers = new Map<string, { epoch: number; sequence: number }>()
    for (const segment of await this.journalSegments()) {
      const content = await readFile(join(this.journalDir, segment.name), 'utf8')
      if (content.length === 0 || !content.endsWith('\n')) {
        throw new JournalCorruptionError(`journal segment ${segment.name} is empty or truncated`)
      }
      const lines = content.slice(0, -1).split('\n')
      for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index]
        if (line === undefined || line.length === 0) {
          throw new JournalCorruptionError(`blank line in journal segment ${segment.name}`)
        }
        const record = this.parseRecord(line, segment.name, index + 1)
        if (record.position !== records.length + 1) {
          throw new JournalCorruptionError(
            `journal position ${record.position} is out of sequence in ${segment.name}`,
          )
        }
        const { event } = record
        if (eventIds.has(event.eventId)) {
          throw new JournalCorruptionError(`duplicate event id ${event.eventId} in journal`)
        }
        eventIds.add(event.eventId)
        const known = producers.get(event.producerId)
        if (known === undefined || event.producerEpoch > known.epoch) {
          producers.set(event.producerId, {
            epoch: event.producerEpoch,
            sequence: event.sequence,
          })
        } else if (event.producerEpoch < known.epoch) {
          throw new JournalCorruptionError(
            `producer ${event.producerId} epoch regressed in ${segment.name}`,
          )
        } else {
          if (event.sequence !== known.sequence + 1) {
            throw new JournalCorruptionError(
              `producer ${event.producerId} sequence is not contiguous in ${segment.name}`,
            )
          }
          known.sequence = event.sequence
        }
        records.push(record)
      }
    }
    return records
  }

  private parseRecord(line: string, segment: string, lineNumber: number): JournalRecord {
    const location = `${segment}:${lineNumber}`
    let raw: unknown
    try {
      raw = JSON.parse(line)
    } catch (error) {
      throw new JournalCorruptionError(`invalid journal JSON at ${location}`, { cause: error })
    }
    if (
      !isPlainRecord(raw) ||
      !hasExactKeys(raw, ['position', 'event', 'persistedAt', 'checksum'])
    ) {
      throw new JournalCorruptionError(`invalid journal record shape at ${location}`)
    }
    const { position, persistedAt, checksum } = raw
    if (!nonNegativeInteger(position) || position === 0) {
      throw new JournalCorruptionError(`invalid journal position at ${location}`)
    }
    if (typeof persistedAt !== 'number' || !Number.isFinite(persistedAt)) {
      throw new JournalCorruptionError(`invalid journal timestamp at ${location}`)
    }
    const event = normalizeWorkflowEvent(raw.event)
    if (event === undefined) {
      throw new JournalCorruptionError(`invalid workflow event at ${location}`)
    }
    if (
      typeof checksum !== 'string' ||
      !this.verifySignature(RECORD_DOMAIN, { position, event, persistedAt }, checksum)
    ) {
      throw new JournalCorruptionError(`journal checksum mismatch at ${location}`)
    }
    return { position, event, persistedAt, checksum }
  }

  private async listCheckpointFiles(): Promise<string[]> {
    const entries = await readdir(this.checkpointsDir, { withFileTypes: true })
    const files: string[] = []
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json') || entry.name === 'watermarks.json') {
        continue
      }
      if (!ID_FILE.test(entry.name)) {
        throw new JournalCorruptionError(`unexpected checkpoint file ${entry.name}`)
      }
      files.push(entry.name)
    }
    files.sort()
    return files
  }

  private async readCheckpointFile(
    file: string,
    tip: number,
  ): Promise<JournalCheckpoint | undefined> {
    let content: string
    try {
      content = await readFile(join(this.checkpointsDir, file), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw error
    }
    let raw: unknown
    try {
      raw = JSON.parse(content)
    } catch (error) {
      throw new JournalCorruptionError(`invalid checkpoint JSON in ${file}`, { cause: error })
    }
    if (!isPlainRecord(raw) || !hasExactKeys(raw, ['v', 'checkpoint', 'hmac']) || raw.v !== 1) {
      throw new JournalCorruptionError(`invalid checkpoint envelope in ${file}`)
    }
    const checkpoint = normalizeCheckpoint(raw.checkpoint)
    if (
      checkpoint === undefined ||
      !this.verifySignature(CHECKPOINT_DOMAIN, checkpoint, raw.hmac)
    ) {
      throw new JournalCorruptionError(`checkpoint signature mismatch in ${file}`)
    }
    if (file !== idFileName(checkpoint.area)) {
      throw new JournalCorruptionError(`checkpoint file name does not match its area in ${file}`)
    }
    if (checkpoint.position > tip) {
      throw new JournalCorruptionError(`checkpoint references missing journal records in ${file}`)
    }
    return checkpoint
  }

  private async persistWatermarks(): Promise<void> {
    const watermarks = Object.fromEntries(
      [...this.watermarkState.entries()]
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([area, marks]) => [area, { ...marks }]),
    )
    const document = {
      v: 1,
      watermarks,
      hmac: this.sign(WATERMARK_DOMAIN, watermarks),
    }
    await atomicWriteJson(this.checkpointsDir, 'watermarks.json', document)
  }

  private async readWatermarks(): Promise<Map<string, AreaWatermarks>> {
    let content: string
    try {
      content = await readFile(join(this.checkpointsDir, 'watermarks.json'), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new Map()
      throw error
    }
    let raw: unknown
    try {
      raw = JSON.parse(content)
    } catch (error) {
      throw new JournalCorruptionError('invalid watermarks JSON', { cause: error })
    }
    if (!isPlainRecord(raw) || !hasExactKeys(raw, ['v', 'watermarks', 'hmac']) || raw.v !== 1) {
      throw new JournalCorruptionError('invalid watermarks envelope')
    }
    const watermarks = normalizeWatermarksMap(raw.watermarks)
    if (
      watermarks === undefined ||
      !this.verifySignature(WATERMARK_DOMAIN, raw.watermarks, raw.hmac)
    ) {
      throw new JournalCorruptionError('watermarks signature mismatch')
    }
    return watermarks
  }

  private async readOutboxFile(file: string): Promise<OutboxEntry | undefined> {
    let content: string
    try {
      content = await readFile(join(this.outboxDir, file), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw error
    }
    let raw: unknown
    try {
      raw = JSON.parse(content)
    } catch (error) {
      throw new JournalCorruptionError(`invalid outbox JSON in ${file}`, { cause: error })
    }
    if (!isPlainRecord(raw) || !hasExactKeys(raw, ['v', 'item', 'hmac']) || raw.v !== 1) {
      throw new JournalCorruptionError(`invalid outbox envelope in ${file}`)
    }
    const item = normalizeStoredOutboxEntry(raw.item)
    if (
      item === undefined ||
      file !== idFileName(item.id) ||
      !this.verifySignature(OUTBOX_DOMAIN, item, raw.hmac)
    ) {
      throw new JournalCorruptionError(`outbox signature or identity mismatch in ${file}`)
    }
    return item
  }
}

async function atomicWriteJson(
  directory: string,
  fileName: string,
  document: unknown,
): Promise<void> {
  const target = join(directory, fileName)
  const temporary = join(
    directory,
    `.${fileName}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`,
  )
  const handle = await open(temporary, 'wx', 0o600)
  try {
    await handle.writeFile(`${JSON.stringify(document)}\n`, 'utf8')
    await handle.sync()
  } catch (error) {
    await handle.close().catch(() => undefined)
    await unlink(temporary).catch(() => undefined)
    throw error
  }
  try {
    await handle.close()
    await rename(temporary, target)
  } catch (error) {
    await unlink(temporary).catch(() => undefined)
    throw error
  }
}

function segmentFileName(segment: number): string {
  return `segment-${String(segment).padStart(12, '0')}.jsonl`
}

function idFileName(id: string): string {
  return `${createHash('sha256').update(id).digest('hex')}.json`
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key))
}

function boundedString(value: unknown, maximum = MAX_EVENT_TEXT_LENGTH): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= maximum
}

function nonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function compactPrimitive(value: unknown): value is CompactPrimitive {
  if (value === null) return true
  if (typeof value === 'boolean') return true
  if (typeof value === 'number') return Number.isFinite(value)
  return typeof value === 'string' && value.length <= MAX_EVENT_TEXT_LENGTH
}

function normalizePayload(value: unknown): CompactPayload | undefined {
  if (!isPlainRecord(value)) return undefined
  const entries: [string, CompactPrimitive | readonly CompactPrimitive[]][] = []
  for (const [key, entry] of Object.entries(value)) {
    if (key.length === 0 || key.length > 128) return undefined
    if (Array.isArray(entry)) {
      if (entry.length > 128) return undefined
      const values: CompactPrimitive[] = []
      for (const item of entry) {
        if (!compactPrimitive(item)) return undefined
        values.push(item)
      }
      entries.push([key, values])
    } else {
      if (!compactPrimitive(entry)) return undefined
      entries.push([key, entry])
    }
  }
  const payload = Object.fromEntries(entries) as CompactPayload
  if (Buffer.byteLength(JSON.stringify(payload), 'utf8') > MAX_EVENT_PAYLOAD_BYTES) return undefined
  return payload
}

function normalizeWorkflowEvent(value: unknown): WorkflowEvent | undefined {
  const event = validateWorkflowEvent(value)
  if (
    event === undefined ||
    !Number.isSafeInteger(event.producerEpoch) ||
    !Number.isSafeInteger(event.sequence)
  ) {
    return undefined
  }
  if (event.mandatory !== undefined && typeof event.mandatory !== 'boolean') return undefined
  const payload = normalizePayload(event.payload)
  if (payload === undefined) return undefined
  return {
    v: event.v,
    eventId: event.eventId,
    producerId: event.producerId,
    producerEpoch: event.producerEpoch,
    sequence: event.sequence,
    workspaceId: event.workspaceId,
    ...(event.sessionId === undefined ? {} : { sessionId: event.sessionId }),
    ...(event.turnId === undefined ? {} : { turnId: event.turnId }),
    ...(event.stepId === undefined ? {} : { stepId: event.stepId }),
    kind: event.kind,
    observedAt: event.observedAt,
    payload,
    ...(event.mandatory === undefined ? {} : { mandatory: event.mandatory }),
    ...(event.dedupeKey === undefined ? {} : { dedupeKey: event.dedupeKey }),
  }
}

function normalizeAreaWatermarks(value: unknown): AreaWatermarks | undefined {
  if (!isPlainRecord(value) || !hasExactKeys(value, WATERMARK_KEYS)) return undefined
  const { observedSequence, persistedSequence, appliedSequence, settledSequence } = value
  if (
    !nonNegativeInteger(observedSequence) ||
    !nonNegativeInteger(persistedSequence) ||
    !nonNegativeInteger(appliedSequence) ||
    !nonNegativeInteger(settledSequence)
  ) {
    return undefined
  }
  return { observedSequence, persistedSequence, appliedSequence, settledSequence }
}

function normalizeWatermarksMap(value: unknown): Map<string, AreaWatermarks> | undefined {
  if (!isPlainRecord(value)) return undefined
  const map = new Map<string, AreaWatermarks>()
  for (const [area, raw] of Object.entries(value)) {
    if (!boundedString(area)) return undefined
    const marks = normalizeAreaWatermarks(raw)
    if (marks === undefined) return undefined
    map.set(area, marks)
  }
  return map
}

function normalizeCheckpoint(value: unknown): JournalCheckpoint | undefined {
  if (
    !isPlainRecord(value) ||
    !hasExactKeys(value, ['area', 'throughSequence', 'position', 'savedAt', 'appliedThrough'])
  ) {
    return undefined
  }
  const { area, throughSequence, position, savedAt, appliedThrough } = value
  if (
    !boundedString(area) ||
    !nonNegativeInteger(throughSequence) ||
    !nonNegativeInteger(position) ||
    typeof savedAt !== 'number' ||
    !Number.isFinite(savedAt) ||
    !isPlainRecord(appliedThrough)
  ) {
    return undefined
  }
  const applied: [string, number][] = []
  for (const [key, sequence] of Object.entries(appliedThrough)) {
    if (!boundedString(key) || !nonNegativeInteger(sequence)) return undefined
    applied.push([key, sequence])
  }
  return {
    area,
    throughSequence,
    position,
    savedAt,
    appliedThrough: Object.fromEntries(applied),
  }
}

function normalizeOutboxInput(value: unknown, now: number): OutboxEntry | undefined {
  if (!isPlainRecord(value)) return undefined
  if (
    !Object.keys(value).every((key) =>
      ['id', 'kind', 'payload', 'createdAt', 'attempts', 'notBefore', 'lastError'].includes(key),
    )
  ) {
    return undefined
  }
  const { id, kind, createdAt, attempts, notBefore, lastError } = value
  if (!boundedString(id) || !boundedString(kind)) return undefined
  const payload =
    value.payload === undefined ? normalizePayload({}) : normalizePayload(value.payload)
  if (payload === undefined) return undefined
  const timestamp = createdAt === undefined ? now : createdAt
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp)) return undefined
  const tryCount = attempts === undefined ? 0 : attempts
  if (!nonNegativeInteger(tryCount)) return undefined
  if (notBefore !== undefined && (typeof notBefore !== 'number' || !Number.isFinite(notBefore))) {
    return undefined
  }
  if (lastError !== undefined && !boundedString(lastError, 4096)) return undefined
  return {
    id,
    kind,
    payload,
    createdAt: timestamp,
    attempts: tryCount,
    ...(notBefore === undefined ? {} : { notBefore }),
    ...(lastError === undefined ? {} : { lastError }),
  }
}

function normalizeStoredOutboxEntry(value: unknown): OutboxEntry | undefined {
  if (!isPlainRecord(value) || value.payload === undefined) return undefined
  if (
    !Object.keys(value).every((key) =>
      ['id', 'kind', 'payload', 'createdAt', 'attempts', 'notBefore', 'lastError'].includes(key),
    )
  ) {
    return undefined
  }
  const { id, kind, createdAt, attempts, notBefore, lastError } = value
  if (
    !boundedString(id) ||
    !boundedString(kind) ||
    typeof createdAt !== 'number' ||
    !Number.isFinite(createdAt) ||
    !nonNegativeInteger(attempts)
  ) {
    return undefined
  }
  const payload = normalizePayload(value.payload)
  if (payload === undefined) return undefined
  if (notBefore !== undefined && (typeof notBefore !== 'number' || !Number.isFinite(notBefore))) {
    return undefined
  }
  if (lastError !== undefined && !boundedString(lastError, 4096)) return undefined
  return {
    id,
    kind,
    payload,
    createdAt,
    attempts,
    ...(notBefore === undefined ? {} : { notBefore }),
    ...(lastError === undefined ? {} : { lastError }),
  }
}

function sameOutboxRequest(
  input: OutboxEntryInput,
  existing: OutboxEntry,
  candidate: OutboxEntry,
): boolean {
  if (
    existing.kind !== candidate.kind ||
    canonicalJson(existing.payload) !== canonicalJson(candidate.payload)
  ) {
    return false
  }
  if (input.createdAt !== undefined && existing.createdAt !== input.createdAt) return false
  if (input.attempts !== undefined && existing.attempts !== input.attempts) return false
  if (input.notBefore !== undefined && existing.notBefore !== input.notBefore) return false
  if (input.lastError !== undefined && existing.lastError !== input.lastError) return false
  return true
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map((entry) => canonicalJson(entry)).join(',')}]`
  const entries = Object.entries(value)
    .filter(([, entry]) => entry !== undefined)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
  return `{${entries
    .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`)
    .join(',')}}`
}
