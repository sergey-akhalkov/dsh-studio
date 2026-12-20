import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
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
import type { OwnerIntakeStorage, StoredOwnerIntakeRecord } from './owner-intake.js'

const DOMAIN = 'workflows/runtime/owner-intake/v1'
const VERSION = 1
const HEX_SIGNATURE = /^[a-f0-9]{64}$/u
const OWNER_MARKER = /^owner\.[A-Za-z0-9_-]+\.json$/u
const SLEEP = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds))

/** Another live host owns this workspace queue; the caller may retry later. */
export class OwnerIntakeOwnershipBusyError extends Error {
  override readonly name = 'OwnerIntakeOwnershipBusyError'
  readonly retryable = true
}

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
  private readonly ownerDir: string
  private readonly key: () => Buffer | Promise<Buffer>
  private payloads = new Map<string, unknown>()
  private ownerToken: string | undefined
  private ownershipLost = false
  private tail: Promise<void> = Promise.resolve()

  constructor(options: OwnerIntakeFileStorageOptions) {
    if (
      !boundedText(options.workspaceId) ||
      typeof options.file !== 'string' ||
      options.file === ''
    ) {
      throw new TypeError('owner-intake storage needs a bounded workspaceId and file')
    }
    this.workspaceId = options.workspaceId
    this.file = options.file
    this.ownerDir = `${options.file}.owner`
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

  load(): Promise<readonly StoredOwnerIntakeRecord[]> {
    return this.serialize(() => this.loadLocked())
  }

  private async loadLocked(): Promise<readonly StoredOwnerIntakeRecord[]> {
    await this.ensureOwnership()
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
    // A remember() may arrive while the file load is in flight; keep it over loaded data.
    for (const [eventId, payload] of this.payloads) next.set(eventId, payload)
    this.payloads = next
    return raw.records as StoredOwnerIntakeRecord[]
  }

  save(records: readonly StoredOwnerIntakeRecord[]): Promise<void> {
    return this.serialize(() => this.saveLocked(records))
  }

  private async saveLocked(records: readonly StoredOwnerIntakeRecord[]): Promise<void> {
    if (this.ownerToken === undefined) {
      if (this.ownershipLost) {
        throw new Error('owner-intake storage no longer owns the workspace queue')
      }
      await this.ensureOwnership()
    }
    const token = this.ownerToken
    if (token === undefined || !(await this.hasMarker(token))) {
      this.ownerToken = undefined
      this.ownershipLost = true
      throw new Error('owner-intake storage no longer owns the workspace queue')
    }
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
      if (!(await this.hasMarker(token))) {
        this.ownerToken = undefined
        this.ownershipLost = true
        await unlink(temporary).catch(() => undefined)
        throw new Error('owner-intake storage no longer owns the workspace queue')
      }
      await this.renameWithRetry(temporary, this.file)
    } catch (error) {
      await unlink(temporary).catch(() => undefined)
      throw error
    }
  }

  /** Releases the workspace queue ownership; safe to call more than once. */
  release(): Promise<void> {
    return this.serialize(async () => {
      const token = this.ownerToken
      this.ownerToken = undefined
      if (token === undefined) return
      await unlink(join(this.ownerDir, markerName(token))).catch(() => undefined)
      await rmdir(this.ownerDir).catch(() => undefined)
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

  private async ensureOwnership(): Promise<void> {
    if (this.ownerToken !== undefined && (await this.hasMarker(this.ownerToken))) {
      return
    }
    this.ownerToken = undefined
    this.ownershipLost = false
    await mkdir(dirname(this.file), { recursive: true, mode: 0o700 })
    const token = `${String(process.pid)}-${randomUUID()}`
    const staged = `${this.ownerDir}.staged.${token}`
    await mkdir(staged, { recursive: true, mode: 0o700 })
    try {
      await writeFile(
        join(staged, markerName(token)),
        `${JSON.stringify({ token, pid: process.pid, at: Date.now() })}\n`,
        { encoding: 'utf8', mode: 0o600 },
      )
      for (let attempt = 0; attempt < 50; attempt += 1) {
        try {
          await rename(staged, this.ownerDir)
          this.ownerToken = token
          return
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code
          if (code !== 'EEXIST' && code !== 'ENOTEMPTY' && code !== 'EPERM' && code !== 'EACCES') {
            throw error
          }
          const inspection = await this.inspectOwner()
          if (inspection.kind === 'empty') {
            await rmdir(this.ownerDir).catch(() => undefined)
            await SLEEP(2)
            continue
          }
          if (inspection.kind === 'unreadable') {
            throw new Error('owner-intake queue ownership record is unreadable')
          }
          if (inspection.pid !== process.pid && processAlive(inspection.pid)) {
            throw new OwnerIntakeOwnershipBusyError(
              'owner-intake queue is owned by another live host process',
            )
          }
          // Remove only the stale marker that was inspected; never rename the
          // live owner's directory. A concurrent winner leaves a new marker,
          // so rmdir fails and the next loop sees that live owner as busy.
          try {
            await unlink(join(this.ownerDir, inspection.entry))
          } catch {
            // Another contender already removed the same stale marker.
          }
          try {
            await rmdir(this.ownerDir)
          } catch {
            // A new owner marker appeared; the next pass inspects it.
          }
          await SLEEP(2)
        }
      }
      throw new OwnerIntakeOwnershipBusyError('owner-intake queue ownership is contended')
    } finally {
      await rm(staged, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  private async hasMarker(token: string): Promise<boolean> {
    try {
      await readFile(join(this.ownerDir, markerName(token)), 'utf8')
      return true
    } catch {
      return false
    }
  }

  private async inspectOwner(): Promise<
    | { readonly kind: 'empty' }
    | { readonly kind: 'unreadable' }
    | {
        readonly kind: 'owner'
        readonly entry: string
        readonly token: string
        readonly pid: number
      }
  > {
    let entries: string[]
    try {
      entries = await readdir(this.ownerDir)
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT'
        ? { kind: 'empty' }
        : { kind: 'unreadable' }
    }
    if (entries.length === 0) return { kind: 'empty' }
    if (entries.length !== 1) return { kind: 'unreadable' }
    const entry = entries[0]
    if (entry === undefined || !OWNER_MARKER.test(entry)) return { kind: 'unreadable' }
    let raw: unknown
    try {
      raw = JSON.parse(await readFile(join(this.ownerDir, entry), 'utf8'))
    } catch {
      return { kind: 'unreadable' }
    }
    if (
      !isPlainRecord(raw) ||
      typeof raw.token !== 'string' ||
      markerName(raw.token) !== entry ||
      typeof raw.pid !== 'number' ||
      !Number.isSafeInteger(raw.pid) ||
      raw.pid <= 0
    ) {
      return { kind: 'unreadable' }
    }
    return { kind: 'owner', entry, token: raw.token, pid: raw.pid }
  }

  private async renameWithRetry(from: string, to: string): Promise<void> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        await rename(from, to)
        return
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (attempt >= 9 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) {
          throw error
        }
        await SLEEP(5)
      }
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
