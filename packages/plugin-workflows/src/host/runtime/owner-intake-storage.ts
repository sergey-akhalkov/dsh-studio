import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { OwnerIntakeStorage, StoredOwnerIntakeRecord } from './owner-intake.js'

const DOMAIN = 'workflows/runtime/owner-intake/v1'
const VERSION = 1
const HEX_SIGNATURE = /^[a-f0-9]{64}$/u

export interface OwnerIntakeFileStorageOptions {
  readonly workspaceId: string
  readonly file: string
  /** Resolves a host-key-derived Buffer; a missing key rejects and fails closed. */
  readonly key: () => Buffer | Promise<Buffer>
}

/** Signed retry metadata plus the owner input needed to replay a pending attempt. */
export function ownerIntakeStateFile(workspace: string): string {
  return join(workspace, '.dsh', 'workflows', 'runtime', 'owner-intake', 'state.json')
}

export class OwnerIntakeFileStorage implements OwnerIntakeStorage {
  private readonly workspaceId: string
  private readonly file: string
  private readonly key: () => Buffer | Promise<Buffer>
  private readonly payloads = new Map<string, unknown>()

  constructor(options: OwnerIntakeFileStorageOptions) {
    if (!boundedText(options.workspaceId) || !boundedText(options.file)) {
      throw new TypeError('owner-intake storage needs a bounded workspaceId and file')
    }
    this.workspaceId = options.workspaceId
    this.file = options.file
    this.key = options.key
  }

  remember(eventId: string, payload: unknown): void {
    if (!boundedText(eventId)) throw new TypeError('owner-intake eventId must be a bounded string')
    this.payloads.set(eventId, payload)
  }

  payloadOf(eventId: string): unknown {
    return this.payloads.get(eventId)
  }

  forget(eventId: string): void {
    this.payloads.delete(eventId)
  }

  async load(): Promise<readonly StoredOwnerIntakeRecord[]> {
    const key = await this.resolveKey()
    let content: string
    try {
      content = await readFile(this.file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
    let raw: unknown
    try {
      raw = JSON.parse(content)
    } catch (error) {
      throw new Error('owner-intake state is not valid JSON', { cause: error })
    }
    if (
      !isPlainRecord(raw) ||
      !hasExactKeys(raw, ['v', 'workspaceId', 'records', 'payloads', 'hmac']) ||
      raw.v !== VERSION ||
      raw.workspaceId !== this.workspaceId ||
      !Array.isArray(raw.records) ||
      !isPlainRecord(raw.payloads) ||
      !this.verify(key, raw)
    ) {
      throw new Error('owner-intake state failed integrity validation')
    }
    const next = new Map<string, unknown>()
    for (const [eventId, payload] of Object.entries(raw.payloads)) {
      if (!boundedText(eventId) || !isPlainRecord(payload)) {
        throw new Error('owner-intake state carries an invalid payload')
      }
      next.set(eventId, payload)
    }
    this.payloads.clear()
    for (const [eventId, payload] of next) this.payloads.set(eventId, payload)
    return raw.records as StoredOwnerIntakeRecord[]
  }

  async save(records: readonly StoredOwnerIntakeRecord[]): Promise<void> {
    const key = await this.resolveKey()
    const ids = new Set(records.map((record) => record.eventId))
    const payloads: Record<string, unknown> = {}
    for (const [eventId, payload] of this.payloads) {
      if (ids.has(eventId)) payloads[eventId] = payload
    }
    const signed = {
      v: VERSION,
      workspaceId: this.workspaceId,
      records,
      payloads,
    }
    const document = {
      ...signed,
      hmac: createHmac('sha256', key)
        .update(`${DOMAIN}\n${canonicalJson(signed)}`)
        .digest('hex'),
    }
    await mkdir(dirname(this.file), { recursive: true, mode: 0o700 })
    const temporary = `${this.file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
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
      await rename(temporary, this.file)
    } catch (error) {
      await unlink(temporary).catch(() => undefined)
      throw error
    }
  }

  private async resolveKey(): Promise<Buffer> {
    const key = await this.key()
    if (!Buffer.isBuffer(key) || key.length < 32) {
      throw new Error('owner-intake storage key is unavailable')
    }
    return key
  }

  private verify(key: Buffer, document: Record<string, unknown>): boolean {
    if (typeof document.hmac !== 'string' || !HEX_SIGNATURE.test(document.hmac)) return false
    const signed = {
      v: document.v,
      workspaceId: document.workspaceId,
      records: document.records,
      payloads: document.payloads,
    }
    const expected = createHmac('sha256', key)
      .update(`${DOMAIN}\n${canonicalJson(signed)}`)
      .digest()
    const actual = Buffer.from(document.hmac, 'hex')
    return expected.length === actual.length && timingSafeEqual(expected, actual)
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
  return typeof value === 'string' && value.length > 0 && value.length <= 1024
}
