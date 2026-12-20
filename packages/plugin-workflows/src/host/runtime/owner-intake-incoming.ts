import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import {
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  rmdir,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { MAX_EVENT_TEXT_LENGTH } from './contracts.js'
import { type OwnerIntakeGateDecision, ownerIntakeWorkspaceKey } from './owner-intake.js'

const DOMAIN = 'workflows/runtime/owner-intake/incoming/v1'
const VERSION = 1
const HEX_SIGNATURE = /^[a-f0-9]{64}$/u
const OWNER_MARKER = /^owner\.([A-Za-z0-9_-]+)\.json$/u
const TOKEN_PATTERN = /^[A-Za-z0-9_-]+$/u
const LOCK_RETRY_MS = 10
const WRITE_RETRY_ATTEMPTS = 10
const READ_RETRY_ATTEMPTS = 10
const SLEEP = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds))

export const DEFAULT_OWNER_INTAKE_INCOMING_MAX_ENTRIES = 1024
export const DEFAULT_OWNER_INTAKE_INCOMING_MAX_BYTES = 4 * 1024 * 1024
export const DEFAULT_OWNER_INTAKE_INCOMING_LOCK_TIMEOUT_MS = 5_000

export class OwnerIntakeIncomingCorruptionError extends Error {
  override readonly name = 'OwnerIntakeIncomingCorruptionError'
  readonly code = 'owner_intake_incoming_corrupt'
}

export class OwnerIntakeIncomingBusyError extends Error {
  override readonly name = 'OwnerIntakeIncomingBusyError'
  readonly code = 'owner_intake_incoming_busy'
  readonly retryable = true
}

export class OwnerIntakeIncomingFullError extends Error {
  override readonly name = 'OwnerIntakeIncomingFullError'
  readonly code = 'owner_intake_incoming_full'
}

export class OwnerIntakeIncomingConflictError extends Error {
  override readonly name = 'OwnerIntakeIncomingConflictError'
  readonly code = 'owner_intake_incoming_conflict'

  constructor(eventId: string) {
    super(`owner-intake incoming event ${eventId} already exists with different content`)
  }
}

export interface OwnerIntakeIncomingEntry {
  readonly eventId: string
  readonly scopeId: string
  readonly payload: unknown
  readonly enqueuedAt: number
}

export interface OwnerIntakeIncomingJournalOptions {
  readonly workspaceId: string
  readonly file: string
  readonly key: () => Buffer | Promise<Buffer>
  readonly maxEntries?: number
  readonly maxBytes?: number
  readonly lockTimeoutMs?: number
}

/** Signed outbox shared by every host process, independent of main queue ownership. */
export function ownerIntakeIncomingFile(workspace: string): string {
  return join(workspace, '.dsh', 'workflows', 'runtime', 'owner-intake', 'incoming.json')
}

export class OwnerIntakeIncomingJournal {
  private readonly workspaceId: string
  private readonly file: string
  private readonly key: () => Buffer | Promise<Buffer>
  private readonly maxEntries: number
  private readonly maxBytes: number
  private readonly lockTimeoutMs: number
  private tail: Promise<void> = Promise.resolve()

  constructor(options: OwnerIntakeIncomingJournalOptions) {
    if (
      !boundedText(options.workspaceId) ||
      typeof options.file !== 'string' ||
      options.file === ''
    ) {
      throw new TypeError('owner-intake incoming journal needs a bounded workspaceId and file')
    }
    this.workspaceId = ownerIntakeWorkspaceKey(options.workspaceId)
    this.file = options.file
    this.key = options.key
    this.maxEntries = options.maxEntries ?? DEFAULT_OWNER_INTAKE_INCOMING_MAX_ENTRIES
    this.maxBytes = options.maxBytes ?? DEFAULT_OWNER_INTAKE_INCOMING_MAX_BYTES
    this.lockTimeoutMs = options.lockTimeoutMs ?? DEFAULT_OWNER_INTAKE_INCOMING_LOCK_TIMEOUT_MS
    if (!positiveInteger(this.maxEntries)) {
      throw new RangeError('maxEntries must be a positive integer')
    }
    if (!positiveInteger(this.maxBytes)) {
      throw new RangeError('maxBytes must be a positive integer')
    }
    if (!positiveInteger(this.lockTimeoutMs)) {
      throw new RangeError('lockTimeoutMs must be a positive integer')
    }
  }

  /** Atomically persists one unconfirmed observation and payload; identical duplicates are idempotent. */
  enqueue(
    observation: { readonly eventId: string; readonly scopeId: string },
    payload: unknown,
  ): Promise<OwnerIntakeIncomingEntry> {
    return this.serialize(async () => {
      if (!boundedText(observation.eventId) || !boundedText(observation.scopeId)) {
        throw new TypeError('owner-intake incoming observation needs bounded ids')
      }
      const normalizedPayload = normalizePayload(payload)
      const key = await this.resolveKey()
      return this.withLock(async () => {
        const existing = await this.readEntries(key)
        const duplicate = existing.find((entry) => entry.eventId === observation.eventId)
        if (duplicate !== undefined) {
          if (
            duplicate.scopeId === observation.scopeId &&
            canonicalJson(duplicate.payload) === canonicalJson(normalizedPayload)
          ) {
            return duplicate
          }
          throw new OwnerIntakeIncomingConflictError(observation.eventId)
        }
        if (existing.length >= this.maxEntries) {
          throw new OwnerIntakeIncomingFullError('owner-intake incoming journal is full')
        }
        const entry: OwnerIntakeIncomingEntry = Object.freeze({
          eventId: observation.eventId,
          scopeId: observation.scopeId,
          payload: normalizedPayload,
          enqueuedAt: Date.now(),
        })
        const entries = Object.freeze([...existing, entry])
        await this.writeDocument(key, entries)
        return entry
      })
    })
  }

  /** Verifies and returns every unconfirmed incoming entry in insertion order. */
  pending(): Promise<readonly OwnerIntakeIncomingEntry[]> {
    return this.serialize(async () => {
      const key = await this.resolveKey()
      return this.readEntries(key)
    })
  }

  /** Removes confirmed entries atomically; unknown ids are ignored. */
  acknowledge(eventIds: readonly string[]): Promise<void> {
    return this.serialize(async () => {
      const confirmed = new Set<string>()
      for (const eventId of eventIds) {
        if (!boundedText(eventId)) throw new TypeError('incoming event id must be bounded text')
        confirmed.add(eventId)
      }
      if (confirmed.size === 0) return
      const key = await this.resolveKey()
      await this.withLock(async () => {
        const existing = await this.readEntries(key)
        const remaining = existing.filter((entry) => !confirmed.has(entry.eventId))
        if (remaining.length === existing.length) return
        await this.writeDocument(key, Object.freeze(remaining))
      })
    })
  }

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const run = this.tail.then(work, work)
    this.tail = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  private async readEntries(key: Buffer): Promise<readonly OwnerIntakeIncomingEntry[]> {
    let content: string
    try {
      content = await this.readFileWithRetry()
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return Object.freeze([])
      throw error
    }
    return parseIncomingEntries(content, this.workspaceId, key, this.maxEntries, this.maxBytes)
  }

  private async writeDocument(
    key: Buffer,
    entries: readonly OwnerIntakeIncomingEntry[],
  ): Promise<void> {
    const signed = {
      v: VERSION,
      workspaceId: this.workspaceId,
      entries,
    }
    const document = {
      ...signed,
      hmac: createHmac('sha256', key)
        .update(`${DOMAIN}\n${canonicalJson(signed)}`)
        .digest('hex'),
    }
    const content = `${JSON.stringify(document)}\n`
    if (Buffer.byteLength(content, 'utf8') > this.maxBytes) {
      throw new OwnerIntakeIncomingFullError('owner-intake incoming journal exceeds size bound')
    }
    await mkdir(dirname(this.file), { recursive: true, mode: 0o700 })
    const temporary = `${this.file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
    const handle = await open(temporary, 'wx', 0o600)
    try {
      await handle.writeFile(content, 'utf8')
      await handle.sync()
    } catch (error) {
      await handle.close().catch(() => undefined)
      await unlink(temporary).catch(() => undefined)
      throw error
    }
    try {
      await handle.close()
      for (let attempt = 0; ; attempt += 1) {
        try {
          await rename(temporary, this.file)
          return
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code
          if (code === 'ENOENT' && attempt === 0) {
            await mkdir(dirname(this.file), { recursive: true, mode: 0o700 })
          }
          if (
            attempt >= WRITE_RETRY_ATTEMPTS - 1 ||
            (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES' && code !== 'ENOENT')
          ) {
            if (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES' || code === 'ENOENT') {
              throw new OwnerIntakeIncomingBusyError(
                'owner-intake incoming journal could not be published',
              )
            }
            throw error
          }
          await SLEEP(5)
        }
      }
    } catch (error) {
      await unlink(temporary).catch(() => undefined)
      throw error
    }
  }

  private async readFileWithRetry(): Promise<string> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await readFile(this.file, 'utf8')
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code === 'ENOENT') throw error
        if (
          attempt >= READ_RETRY_ATTEMPTS - 1 ||
          (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')
        ) {
          if (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES') {
            throw new OwnerIntakeIncomingBusyError(
              'owner-intake incoming journal could not be read',
            )
          }
          throw error
        }
        await SLEEP(5)
      }
    }
  }

  private async withLock<T>(work: () => Promise<T>): Promise<T> {
    const lockDir = `${this.file}.lock`
    const token = `${String(process.pid)}-${randomUUID()}`
    const marker = markerName(token)
    const staged = `${lockDir}.staged.${token}`
    await mkdir(dirname(this.file), { recursive: true, mode: 0o700 })
    await mkdir(staged, { recursive: true, mode: 0o700 })
    try {
      await writeFile(
        join(staged, marker),
        `${JSON.stringify({ token, pid: process.pid, at: Date.now() })}\n`,
        { encoding: 'utf8', mode: 0o600 },
      )
      const deadline = Date.now() + this.lockTimeoutMs
      for (;;) {
        try {
          await rename(staged, lockDir)
          break
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code
          if (
            code !== 'EEXIST' &&
            code !== 'ENOTEMPTY' &&
            code !== 'EPERM' &&
            code !== 'EACCES' &&
            code !== 'EBUSY'
          ) {
            if (code === 'ENOENT') {
              throw new OwnerIntakeIncomingBusyError(
                'owner-intake incoming journal lock raced with release',
              )
            }
            throw error
          }
          const inspected = await inspectLock(lockDir)
          if (inspected.kind === 'empty') {
            await rmdir(lockDir).catch(() => undefined)
          } else if (
            inspected.kind === 'owner' &&
            inspected.pid !== undefined &&
            inspected.entry !== undefined &&
            !processAlive(inspected.pid)
          ) {
            try {
              await unlink(join(lockDir, inspected.entry))
            } catch (unlinkError) {
              if ((unlinkError as NodeJS.ErrnoException).code !== 'ENOENT') {
                throw new OwnerIntakeIncomingBusyError(
                  'owner-intake incoming journal lock could not be reclaimed',
                )
              }
            }
            await rmdir(lockDir).catch(() => undefined)
          } else if (inspected.kind === 'unreadable') {
            throw new OwnerIntakeIncomingCorruptionError(
              'owner-intake incoming journal lock is unreadable',
            )
          }
          if (Date.now() >= deadline) {
            throw new OwnerIntakeIncomingBusyError('owner-intake incoming journal is busy')
          }
          await SLEEP(LOCK_RETRY_MS)
        }
      }
      try {
        return await work()
      } finally {
        await this.releaseLock(lockDir, marker, token)
      }
    } finally {
      await rm(staged, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  private async releaseLock(lockDir: string, marker: string, token: string): Promise<void> {
    const markerPath = join(lockDir, marker)
    let content: string
    try {
      content = await readFile(markerPath, 'utf8')
    } catch {
      return
    }
    let raw: unknown
    try {
      raw = JSON.parse(content)
    } catch {
      return
    }
    if (!isPlainRecord(raw) || raw.token !== token || raw.pid !== process.pid) return
    let removed = false
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try {
        await unlink(markerPath)
        removed = true
        break
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code === 'ENOENT') return
        if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES' && code !== 'ENOTEMPTY') {
          return
        }
        await SLEEP(5)
      }
    }
    if (!removed) {
      const released = `${lockDir}.released.${token}`
      try {
        await rename(lockDir, released)
      } catch {
        return
      }
      await rm(released, { recursive: true, force: true }).catch(() => undefined)
      return
    }
    await rmdir(lockDir).catch(() => undefined)
  }

  private async resolveKey(): Promise<Buffer> {
    const key = await this.key()
    if (!Buffer.isBuffer(key) || key.length < 32) {
      throw new Error('owner-intake incoming journal key is unavailable')
    }
    return key
  }
}

function parseIncomingEntries(
  content: string,
  workspaceId: string,
  key: Buffer,
  maxEntries: number,
  maxBytes: number,
): readonly OwnerIntakeIncomingEntry[] {
  if (Buffer.byteLength(content, 'utf8') > maxBytes) {
    throw new OwnerIntakeIncomingCorruptionError('owner-intake incoming journal is oversized')
  }
  let raw: unknown
  try {
    raw = JSON.parse(content)
  } catch (error) {
    throw new OwnerIntakeIncomingCorruptionError(
      `owner-intake incoming journal is not valid JSON: ${String(error)}`,
    )
  }
  if (
    !isPlainRecord(raw) ||
    !hasExactKeys(raw, ['v', 'workspaceId', 'entries', 'hmac']) ||
    raw.v !== VERSION ||
    typeof raw.workspaceId !== 'string' ||
    ownerIntakeWorkspaceKey(raw.workspaceId) !== workspaceId ||
    !Array.isArray(raw.entries) ||
    typeof raw.hmac !== 'string' ||
    !HEX_SIGNATURE.test(raw.hmac) ||
    !verifyIncomingSignature(key, raw)
  ) {
    throw new OwnerIntakeIncomingCorruptionError(
      'owner-intake incoming journal failed integrity validation',
    )
  }
  if (raw.entries.length > maxEntries) {
    throw new OwnerIntakeIncomingCorruptionError('owner-intake incoming journal exceeds bounds')
  }
  const entries: OwnerIntakeIncomingEntry[] = []
  const seen = new Set<string>()
  for (const candidate of raw.entries) {
    if (
      !isPlainRecord(candidate) ||
      !hasExactKeys(candidate, ['eventId', 'scopeId', 'payload', 'enqueuedAt'])
    ) {
      throw new OwnerIntakeIncomingCorruptionError('owner-intake incoming journal entry is invalid')
    }
    const { eventId, scopeId, payload, enqueuedAt } = candidate
    if (
      !boundedText(eventId) ||
      !boundedText(scopeId) ||
      typeof enqueuedAt !== 'number' ||
      !Number.isSafeInteger(enqueuedAt) ||
      enqueuedAt < 0 ||
      seen.has(eventId)
    ) {
      throw new OwnerIntakeIncomingCorruptionError('owner-intake incoming journal entry is invalid')
    }
    seen.add(eventId)
    entries.push(
      Object.freeze({
        eventId,
        scopeId,
        payload,
        enqueuedAt,
      }),
    )
  }
  return Object.freeze(entries)
}

function verifyIncomingSignature(key: Buffer, document: Record<string, unknown>): boolean {
  if (typeof document.hmac !== 'string' || !HEX_SIGNATURE.test(document.hmac)) return false
  const signed = {
    v: document.v,
    workspaceId: document.workspaceId,
    entries: document.entries,
  }
  const expected = createHmac('sha256', key)
    .update(`${DOMAIN}\n${canonicalJson(signed)}`)
    .digest()
  const actual = Buffer.from(document.hmac, 'hex')
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}

export type ReadOnlyOwnerIntakeIncomingState =
  | { readonly kind: 'missing' }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'ok'; readonly entries: readonly OwnerIntakeIncomingEntry[] }

/** Sync cross-process read of the signed incoming journal without taking queue or journal locks. */
export function readOwnerIntakeIncomingStateReadOnlySync(
  file: string,
  workspaceId: string,
  key: Buffer,
  options: { readonly maxEntries?: number; readonly maxBytes?: number } = {},
): ReadOnlyOwnerIntakeIncomingState {
  if (!boundedText(workspaceId) || !Buffer.isBuffer(key) || key.length < 32) {
    return { kind: 'invalid' }
  }
  const maxEntries = options.maxEntries ?? DEFAULT_OWNER_INTAKE_INCOMING_MAX_ENTRIES
  const maxBytes = options.maxBytes ?? DEFAULT_OWNER_INTAKE_INCOMING_MAX_BYTES
  if (!positiveInteger(maxEntries) || !positiveInteger(maxBytes)) return { kind: 'invalid' }
  let content: string
  try {
    content = readFileSync(file, 'utf8')
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return code === 'ENOENT' ? { kind: 'missing' } : { kind: 'invalid' }
  }
  try {
    return {
      kind: 'ok',
      entries: parseIncomingEntries(
        content,
        ownerIntakeWorkspaceKey(workspaceId),
        key,
        maxEntries,
        maxBytes,
      ),
    }
  } catch {
    return { kind: 'invalid' }
  }
}

/** Fail-closed gate decision for pending incoming observations of one scope. */
export function ownerIntakeIncomingReadOnlyDecision(
  state: ReadOnlyOwnerIntakeIncomingState,
  scopeId: string,
): OwnerIntakeGateDecision {
  if (state.kind === 'invalid') {
    return Object.freeze({
      allowed: false,
      reason: 'owner_intake_unavailable' as const,
      eventIds: Object.freeze([]),
      retryable: false,
    })
  }
  if (state.kind === 'missing') return Object.freeze({ allowed: true })
  if (!boundedText(scopeId)) {
    return Object.freeze({
      allowed: false,
      reason: 'owner_intake_unavailable' as const,
      eventIds: Object.freeze([]),
      retryable: false,
    })
  }
  const matched = state.entries.filter((entry) => entry.scopeId === scopeId)
  if (matched.length === 0) return Object.freeze({ allowed: true })
  return Object.freeze({
    allowed: false,
    reason: 'owner_intake_pending' as const,
    eventIds: Object.freeze(matched.map((entry) => entry.eventId)),
    retryable: true,
  })
}

/** One-call sync read + decision helper for cross-process protected gates. */
export function ownerIntakeIncomingDecisionSync(
  file: string,
  workspaceId: string,
  key: Buffer,
  scopeId: string,
  options: { readonly maxEntries?: number; readonly maxBytes?: number } = {},
): OwnerIntakeGateDecision {
  return ownerIntakeIncomingReadOnlyDecision(
    readOwnerIntakeIncomingStateReadOnlySync(file, workspaceId, key, options),
    scopeId,
  )
}

interface LockInspection {
  readonly kind: 'empty' | 'missing' | 'unreadable' | 'owner'
  readonly entry?: string
  readonly pid?: number
}

async function inspectLock(lockDir: string): Promise<LockInspection> {
  let entries: string[]
  try {
    entries = await readdir(lockDir)
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
      ? { kind: 'missing' }
      : { kind: 'unreadable' }
  }
  if (entries.length === 0) return { kind: 'empty' }
  if (entries.length !== 1) return { kind: 'unreadable' }
  const entry = entries[0]
  if (entry === undefined) return { kind: 'empty' }
  const tokenMatch = OWNER_MARKER.exec(entry)
  if (tokenMatch === null) return { kind: 'unreadable' }
  let content: string
  try {
    content = await readFile(join(lockDir, entry), 'utf8')
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
      ? { kind: 'missing' }
      : { kind: 'unreadable' }
  }
  let raw: unknown
  try {
    raw = JSON.parse(content)
  } catch {
    return { kind: 'unreadable' }
  }
  if (!isPlainRecord(raw)) return { kind: 'unreadable' }
  if (
    typeof raw.token !== 'string' ||
    !TOKEN_PATTERN.test(raw.token) ||
    raw.token !== tokenMatch[1] ||
    typeof raw.pid !== 'number' ||
    !Number.isSafeInteger(raw.pid) ||
    raw.pid <= 0
  ) {
    return { kind: 'unreadable' }
  }
  return { kind: 'owner', entry, pid: raw.pid }
}

function normalizePayload(value: unknown): unknown {
  const candidate = value === undefined ? null : value
  try {
    const text = JSON.stringify(candidate)
    if (text === undefined) return null
    const parsed: unknown = JSON.parse(text)
    return parsed
  } catch {
    throw new TypeError('owner-intake incoming payload must be JSON-serializable')
  }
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

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key))
}

function boundedText(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_EVENT_TEXT_LENGTH
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function processAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function markerName(token: string): string {
  return `owner.${token}.json`
}
