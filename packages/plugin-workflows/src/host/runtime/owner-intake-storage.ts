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
import {
  type OwnerIntakeObservation,
  type OwnerIntakeStorage,
  ownerIntakeWorkspaceKey,
  type StoredOwnerIntakeRecord,
} from './owner-intake.js'
import {
  type OwnerIntakeIncomingEntry,
  OwnerIntakeIncomingJournal,
} from './owner-intake-incoming.js'

const DOMAIN = 'workflows/runtime/owner-intake/v1'
const VERSION = 1
const HEX_SIGNATURE = /^[a-f0-9]{64}$/u
const LEGACY_OWNER_FILE = 'owner.json'
const OWNER_MARKER = /^owner\.([A-Za-z0-9_-]+)\.json$/u
const TOKEN_PATTERN = /^[A-Za-z0-9_-]+$/u
const SLEEP = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds))

/** Another live host owns this workspace queue, or its marker raced with release. */
export class OwnerIntakeOwnershipBusyError extends Error {
  override readonly name = 'OwnerIntakeOwnershipBusyError'
  readonly retryable = true

  constructor(message = 'owner-intake queue is owned by another live host process') {
    super(message)
  }
}

export interface OwnerIntakeFileStorageOptions {
  readonly workspaceId: string
  readonly file: string
  /** Resolves a host-key-derived Buffer; a missing key rejects and fails closed. */
  readonly key: () => Buffer | Promise<Buffer>
  /** Optional signed incoming outbox path; defaults beside the main state file. */
  readonly incomingFile?: string
}

/** Signed retry metadata plus the owner input needed to replay a pending attempt. */
export function ownerIntakeStateFile(workspace: string): string {
  return join(workspace, '.dsh', 'workflows', 'runtime', 'owner-intake', 'state.json')
}

interface OwnerInspection {
  readonly kind: 'missing' | 'empty' | 'vanished' | 'unreadable' | 'owner'
  readonly entry?: string
  readonly token?: string
  readonly pid?: number
}

type MarkerStatus = 'owned' | 'missing' | 'foreign' | 'unreadable'

export class OwnerIntakeFileStorage implements OwnerIntakeStorage {
  private readonly workspaceId: string
  private readonly file: string
  private readonly ownerDir: string
  private readonly key: () => Buffer | Promise<Buffer>
  private readonly incoming: OwnerIntakeIncomingJournal
  private payloads = new Map<string, unknown>()
  private ownerToken: string | undefined
  private tail: Promise<void> = Promise.resolve()

  constructor(options: OwnerIntakeFileStorageOptions) {
    if (
      !boundedText(options.workspaceId) ||
      typeof options.file !== 'string' ||
      options.file === ''
    ) {
      throw new TypeError('owner-intake storage needs a bounded workspaceId and file')
    }
    this.workspaceId = ownerIntakeWorkspaceKey(options.workspaceId)
    this.file = options.file
    this.ownerDir = `${options.file}.owner`
    this.key = options.key
    this.incoming = new OwnerIntakeIncomingJournal({
      workspaceId: this.workspaceId,
      file: options.incomingFile ?? join(dirname(options.file), 'incoming.json'),
      key: options.key,
    })
  }

  remember(eventId: string, payload: unknown): void {
    if (!boundedText(eventId)) throw new TypeError('owner-intake eventId must be a bounded string')
    // Durable or already-journaled payload state wins over a duplicate local observation.
    if (!this.payloads.has(eventId)) this.payloads.set(eventId, payload)
  }

  payloadOf(eventId: string): unknown {
    return this.payloads.get(eventId)
  }

  forget(eventId: string): void {
    this.payloads.delete(eventId)
  }

  enqueueIncoming(
    observation: OwnerIntakeObservation,
    payload: unknown,
  ): Promise<OwnerIntakeIncomingEntry> {
    return this.incoming.enqueue(observation, payload)
  }

  pendingIncoming(): Promise<readonly OwnerIntakeIncomingEntry[]> {
    return this.incoming.pending()
  }

  ackIncoming(eventIds: readonly string[]): Promise<void> {
    return this.incoming.acknowledge(eventIds)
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
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT') return []
      if (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES') {
        throw new OwnerIntakeOwnershipBusyError('owner-intake state is temporarily busy')
      }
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
      typeof raw.workspaceId !== 'string' ||
      ownerIntakeWorkspaceKey(raw.workspaceId) !== this.workspaceId ||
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
    // Durable records and payloads win on conflict; local remembered payloads fill only new ids.
    const durableIds = new Set<string>()
    for (const record of raw.records) {
      if (isPlainRecord(record) && typeof record.eventId === 'string') {
        durableIds.add(record.eventId)
      }
    }
    for (const [eventId, payload] of this.payloads) {
      if (!next.has(eventId) && !durableIds.has(eventId)) next.set(eventId, payload)
    }
    this.payloads = next
    return raw.records as StoredOwnerIntakeRecord[]
  }

  save(records: readonly StoredOwnerIntakeRecord[]): Promise<void> {
    return this.serialize(() => this.saveLocked(records))
  }

  private async saveLocked(records: readonly StoredOwnerIntakeRecord[]): Promise<void> {
    await this.ensureOwnership()
    const token = this.ownerToken
    if (token === undefined) {
      throw new OwnerIntakeOwnershipBusyError('owner-intake queue ownership is unavailable')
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
      if (!(await this.requireOwnedMarker(token))) {
        throw new OwnerIntakeOwnershipBusyError(
          'owner-intake queue ownership was lost before publish',
        )
      }
      await this.renameWithOwnershipCheck(temporary, token)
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
      const status = await this.markerStatus(token)
      if (status === 'missing' || status === 'foreign' || status === 'unreadable') return
      const markerPath = join(this.ownerDir, markerName(token))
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
        if ((await this.markerStatus(token)) !== 'owned') return
        const released = `${this.ownerDir}.released.${token}`
        try {
          await rename(this.ownerDir, released)
        } catch {
          return
        }
        await rm(released, { recursive: true, force: true }).catch(() => undefined)
        return
      }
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
    if (this.ownerToken !== undefined) {
      const status = await this.markerStatus(this.ownerToken)
      if (status === 'owned') return
      if (status === 'unreadable') {
        throw new OwnerIntakeOwnershipBusyError(
          'owner-intake queue ownership marker is temporarily unreadable',
        )
      }
      this.ownerToken = undefined
    }
    await mkdir(dirname(this.file), { recursive: true, mode: 0o700 })
    const token = `${String(process.pid)}-${randomUUID()}`
    const entry = markerName(token)
    const staged = `${this.ownerDir}.staged.${token}`
    await mkdir(staged, { recursive: true, mode: 0o700 })
    try {
      await writeFile(
        join(staged, entry),
        `${JSON.stringify({ token, pid: process.pid, at: Date.now() })}\n`,
        { encoding: 'utf8', mode: 0o600 },
      )
      for (let attempt = 0; attempt < 8; attempt += 1) {
        try {
          await rename(staged, this.ownerDir)
          this.ownerToken = token
          return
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
              throw new OwnerIntakeOwnershipBusyError(
                'owner-intake queue ownership raced with release',
              )
            }
            throw error
          }
          const inspection = await this.inspectOwner()
          if (
            inspection.kind === 'missing' ||
            inspection.kind === 'empty' ||
            inspection.kind === 'vanished'
          ) {
            if (inspection.kind === 'empty') {
              await rmdir(this.ownerDir).catch(() => undefined)
            }
            await SLEEP(2)
            continue
          }
          if (inspection.kind === 'unreadable') {
            throw new Error('owner-intake queue ownership record is unreadable')
          }
          const pid = inspection.pid
          const ownerEntry = inspection.entry
          if (pid === undefined || ownerEntry === undefined) {
            throw new Error('owner-intake queue ownership record is unreadable')
          }
          // A live owner is never evicted, including another storage instance in this PID.
          if (processAlive(pid)) {
            throw new OwnerIntakeOwnershipBusyError(
              'owner-intake queue is owned by another live host process',
            )
          }
          // Unlink only the exact dead marker inspected. A concurrent winner publishes a
          // uniquely token-named marker, so this cannot remove a successor's marker.
          try {
            await unlink(join(this.ownerDir, ownerEntry))
          } catch (unlinkError) {
            const unlinkCode = (unlinkError as NodeJS.ErrnoException).code
            if (unlinkCode !== 'ENOENT') {
              throw new OwnerIntakeOwnershipBusyError(
                'owner-intake queue ownership is temporarily busy',
              )
            }
          }
          await rmdir(this.ownerDir).catch(() => undefined)
          await SLEEP(2)
        }
      }
      throw new OwnerIntakeOwnershipBusyError('owner-intake queue ownership is contended')
    } finally {
      await rm(staged, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  private async markerStatus(token: string): Promise<MarkerStatus> {
    let content: string
    try {
      content = await readFile(join(this.ownerDir, markerName(token)), 'utf8')
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT') return 'missing'
      return 'unreadable'
    }
    let raw: unknown
    try {
      raw = JSON.parse(content)
    } catch {
      return 'unreadable'
    }
    if (
      !isPlainRecord(raw) ||
      typeof raw.token !== 'string' ||
      !TOKEN_PATTERN.test(raw.token) ||
      typeof raw.pid !== 'number' ||
      !Number.isSafeInteger(raw.pid) ||
      raw.pid <= 0
    ) {
      return 'unreadable'
    }
    if (raw.token !== token) return 'foreign'
    return raw.pid === process.pid ? 'owned' : 'foreign'
  }

  private async requireOwnedMarker(token: string): Promise<boolean> {
    const status = await this.markerStatus(token)
    if (status === 'owned') return true
    if (status === 'missing' || status === 'foreign') {
      this.ownerToken = undefined
      return false
    }
    throw new OwnerIntakeOwnershipBusyError(
      'owner-intake queue ownership marker is temporarily unreadable',
    )
  }

  private async inspectOwner(): Promise<OwnerInspection> {
    let entries: string[]
    try {
      entries = await readdir(this.ownerDir)
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT'
        ? { kind: 'missing' }
        : { kind: 'unreadable' }
    }
    if (entries.length === 0) return { kind: 'empty' }
    if (entries.length !== 1) return { kind: 'unreadable' }
    const entry = entries[0]
    if (entry === undefined) return { kind: 'empty' }
    const tokenMatch = entry === LEGACY_OWNER_FILE ? undefined : OWNER_MARKER.exec(entry)
    if (entry !== LEGACY_OWNER_FILE && tokenMatch === null) return { kind: 'unreadable' }
    let content: string
    try {
      content = await readFile(join(this.ownerDir, entry), 'utf8')
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT'
        ? { kind: 'vanished' }
        : { kind: 'unreadable' }
    }
    let raw: unknown
    try {
      raw = JSON.parse(content)
    } catch {
      return { kind: 'unreadable' }
    }
    if (!isPlainRecord(raw)) return { kind: 'unreadable' }
    const pid = raw.pid
    if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0) {
      return { kind: 'unreadable' }
    }
    if (entry === LEGACY_OWNER_FILE) {
      if (raw.token !== undefined) {
        if (typeof raw.token !== 'string' || !TOKEN_PATTERN.test(raw.token)) {
          return { kind: 'unreadable' }
        }
        return { kind: 'owner', entry, token: raw.token, pid }
      }
      return { kind: 'owner', entry, pid }
    }
    const expectedToken = tokenMatch?.[1]
    if (
      expectedToken === undefined ||
      typeof raw.token !== 'string' ||
      raw.token !== expectedToken ||
      !TOKEN_PATTERN.test(raw.token)
    ) {
      return { kind: 'unreadable' }
    }
    return { kind: 'owner', entry, token: raw.token, pid }
  }

  private async renameWithOwnershipCheck(from: string, token: string): Promise<void> {
    for (let attempt = 0; ; attempt += 1) {
      if (!(await this.requireOwnedMarker(token))) {
        throw new OwnerIntakeOwnershipBusyError(
          'owner-intake queue ownership was lost before publish',
        )
      }
      try {
        await rename(from, this.file)
        return
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code === 'ENOENT') {
          throw new OwnerIntakeOwnershipBusyError(
            'owner-intake state storage vanished before publish',
          )
        }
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
