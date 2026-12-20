import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { PreparedProjectionDelta, ProjectionStore } from './projections.js'

export const PROJECTION_EXCHANGE_VERSION = 1
export const PROJECTION_EXCHANGE_FILE = 'projection.json'
const PROJECTION_DOMAIN = 'workflows/runtime/projection-exchange/v1'
const HEX_SIGNATURE = /^[a-f0-9]{64}$/u
const MAX_ID_LENGTH = 1024
const MAX_FRONTIERS = 1024
const RENAME_RETRY_MS = 5
const RENAME_ATTEMPTS = 10

export interface ProducerFrontier {
  readonly producerId: string
  readonly producerEpoch: number
  readonly sequence: number
}

/** Minimum durable/applied frontier for one producer required by an operation. */
export type RequiredProducerFrontier = ProducerFrontier

export interface ProjectionExchangeBody {
  readonly v: typeof PROJECTION_EXCHANGE_VERSION
  readonly workspaceId: string
  readonly publisherId: string
  readonly publisherEpoch: number
  readonly generation: number
  readonly publishedAt: number
  /** Full snapshot: replaces local decisions even when the delta generation skips one or more. */
  readonly fullSync: boolean
  readonly frontiers: readonly ProducerFrontier[]
  readonly delta: PreparedProjectionDelta
}

export interface SignedProjectionDocument extends ProjectionExchangeBody {
  readonly hmac: string
}

export interface FrontierValidation {
  readonly ok: boolean
  readonly gaps: readonly string[]
}

export class ProjectionIntegrityError extends Error {
  override readonly name = 'ProjectionIntegrityError'
}

export class ProjectionStaleError extends Error {
  override readonly name = 'ProjectionStaleError'
}

export class ProjectionFrontierError extends Error {
  override readonly name = 'ProjectionFrontierError'
  readonly gaps: readonly string[]

  constructor(gaps: readonly string[]) {
    super(`projection frontier blocked: ${gaps.join(', ')}`)
    this.gaps = gaps
  }
}

export interface ProjectionExchangeOptions {
  readonly directory: string
  readonly workspaceId: string
  readonly hmacKey: Buffer
}

export interface PublishProjectionInput {
  readonly publisherId: string
  readonly publisherEpoch: number
  readonly generation: number
  readonly frontiers: readonly ProducerFrontier[]
  readonly delta: PreparedProjectionDelta
  readonly publishedAt?: number
  /** Publisher declares this projection a complete state replacing all earlier local decisions. */
  readonly fullSync?: boolean
}

export interface AcceptProjectionOptions {
  readonly projections: ProjectionStore
  readonly requiredFrontiers?: readonly RequiredProducerFrontier[]
  readonly minimumPublisherEpoch?: number
  readonly expectedPublisherId?: string
}

/**
 * Checks required durable/applied producer frontiers and rejects gap, stale-epoch, or regressed
 * frontiers. A missing producer is an unconfirmed frontier and blocks dependent authority.
 */
export function validateProducerFrontiers(
  frontiers: readonly ProducerFrontier[],
  required: readonly RequiredProducerFrontier[],
  previous?: ReadonlyMap<string, ProducerFrontier>,
): FrontierValidation {
  const gaps: string[] = []
  const byProducer = new Map<string, ProducerFrontier>()
  for (const frontier of frontiers) {
    if (byProducer.has(frontier.producerId)) {
      gaps.push(`duplicate-producer:${frontier.producerId}`)
      continue
    }
    byProducer.set(frontier.producerId, frontier)
  }
  for (const requirement of required) {
    const known = byProducer.get(requirement.producerId)
    if (known === undefined) {
      gaps.push(`${requirement.producerId}:missing`)
      continue
    }
    if (known.producerEpoch < requirement.producerEpoch) {
      gaps.push(`${requirement.producerId}:stale-epoch`)
      continue
    }
    if (known.producerEpoch > requirement.producerEpoch) {
      gaps.push(`${requirement.producerId}:epoch-unconfirmed`)
      continue
    }
    if (known.sequence < requirement.sequence) {
      gaps.push(`${requirement.producerId}:sequence-gap`)
    }
  }
  if (previous !== undefined) {
    for (const [producerId, prior] of previous) {
      const known = byProducer.get(producerId)
      if (known === undefined) continue
      if (known.producerEpoch < prior.producerEpoch) {
        gaps.push(`${producerId}:epoch-regression`)
      } else if (known.producerEpoch === prior.producerEpoch && known.sequence < prior.sequence) {
        gaps.push(`${producerId}:sequence-regression`)
      }
    }
  }
  return { ok: gaps.length === 0, gaps }
}

/** Signs a projection body with the shared runtime HMAC key. */
export function signProjection(
  body: ProjectionExchangeBody,
  hmacKey: Buffer,
): SignedProjectionDocument {
  assertKey(hmacKey)
  const normalized = normalizeBody(body)
  return {
    ...normalized,
    hmac: signBody(normalized, hmacKey),
  }
}

/** Rejects unsigned, malformed, or tampered projection documents. */
export function verifySignedProjection(value: unknown, hmacKey: Buffer): ProjectionExchangeBody {
  assertKey(hmacKey)
  if (!isPlainRecord(value) || !hasExactKeys(value, ENVELOPE_KEYS)) {
    throw new ProjectionIntegrityError('projection document is unsigned or malformed')
  }
  const hmac = value.hmac
  if (typeof hmac !== 'string' || !HEX_SIGNATURE.test(hmac)) {
    throw new ProjectionIntegrityError('projection signature is missing or malformed')
  }
  const body = normalizeBody({
    v: value.v,
    workspaceId: value.workspaceId,
    publisherId: value.publisherId,
    publisherEpoch: value.publisherEpoch,
    generation: value.generation,
    publishedAt: value.publishedAt,
    fullSync: value.fullSync,
    frontiers: value.frontiers,
    delta: value.delta,
  })
  const expected = Buffer.from(signBody(body, hmacKey), 'hex')
  const actual = Buffer.from(hmac, 'hex')
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    throw new ProjectionIntegrityError('projection signature mismatch')
  }
  return body
}

/**
 * File-backed signed projection exchange. Followers accept only verified projections whose
 * publisher epoch advances with a full sync, generation advances contiguously (or skips with a
 * full sync that clears prior decisions), and required producer frontiers are confirmed; every
 * rejection invalidates local protected authority for the workspace.
 */
export class ProjectionExchange {
  readonly directory: string
  readonly workspaceId: string
  readonly path: string
  private readonly hmacKey: Buffer
  private lastAccepted: ProjectionExchangeBody | undefined
  private lastFrontiers = new Map<string, ProducerFrontier>()

  constructor(options: ProjectionExchangeOptions) {
    if (typeof options.directory !== 'string' || options.directory.trim() === '') {
      throw new TypeError('projection exchange directory must be a non-empty path')
    }
    if (typeof options.workspaceId !== 'string' || options.workspaceId.length === 0) {
      throw new TypeError('projection exchange workspaceId is required')
    }
    assertKey(options.hmacKey)
    this.directory = options.directory
    this.workspaceId = options.workspaceId
    this.path = join(options.directory, PROJECTION_EXCHANGE_FILE)
    this.hmacKey = Buffer.from(options.hmacKey)
  }

  get accepted(): ProjectionExchangeBody | undefined {
    return this.lastAccepted
  }

  /** Verifies the exchange file without accepting it into the local projection store. */
  async read(): Promise<ProjectionExchangeBody | undefined> {
    let content: string
    try {
      content = await readFile(this.path, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw error
    }
    let raw: unknown
    try {
      raw = JSON.parse(content)
    } catch {
      throw new ProjectionIntegrityError('invalid projection JSON')
    }
    const body = verifySignedProjection(raw, this.hmacKey)
    if (body.workspaceId !== this.workspaceId) {
      throw new ProjectionIntegrityError('projection workspace does not match the exchange')
    }
    return body
  }

  async publish(input: PublishProjectionInput): Promise<SignedProjectionDocument> {
    const body: ProjectionExchangeBody = {
      v: PROJECTION_EXCHANGE_VERSION,
      workspaceId: this.workspaceId,
      publisherId: input.publisherId,
      publisherEpoch: input.publisherEpoch,
      generation: input.generation,
      publishedAt: input.publishedAt ?? Date.now(),
      fullSync: input.fullSync ?? false,
      frontiers: input.frontiers,
      delta: input.delta,
    }
    const signed = signProjection(body, this.hmacKey)
    await writeJsonAtomic(this.path, signed)
    return signed
  }

  /**
   * Verifies, checks monotonic publisher epoch/generation and required producer frontiers, then
   * applies the signed delta to the local projection store. Any failure invalidates authority.
   */
  async accept(options: AcceptProjectionOptions): Promise<ProjectionExchangeBody> {
    try {
      const document = await this.read()
      if (document === undefined) {
        throw new ProjectionIntegrityError('projection is unavailable')
      }
      if (
        options.minimumPublisherEpoch !== undefined &&
        document.publisherEpoch < options.minimumPublisherEpoch
      ) {
        throw new ProjectionStaleError('projection publisher epoch is stale')
      }
      if (
        options.expectedPublisherId !== undefined &&
        document.publisherId !== options.expectedPublisherId
      ) {
        throw new ProjectionStaleError('projection publisher does not match the current owner')
      }
      const existingGeneration = options.projections.snapshot(this.workspaceId).generation
      const last = this.lastAccepted
      if (last === undefined && existingGeneration > 0 && !document.fullSync) {
        throw new ProjectionStaleError('existing projection store requires full synchronization')
      }
      if (last !== undefined) {
        if (document.publisherEpoch < last.publisherEpoch) {
          throw new ProjectionStaleError('projection publisher epoch regressed')
        }
        if (document.publisherEpoch === last.publisherEpoch) {
          if (document.publisherId !== last.publisherId) {
            throw new ProjectionStaleError('projection publisher changed within one epoch')
          }
          if (document.generation <= last.generation) {
            throw new ProjectionStaleError('projection generation is stale or replayed')
          }
          if (!document.fullSync && document.generation !== last.generation + 1) {
            throw new ProjectionStaleError(
              'projection generation gap requires full synchronization',
            )
          }
        } else if (!document.fullSync) {
          throw new ProjectionStaleError('new publisher epoch requires full synchronization')
        }
      }
      const validation = validateProducerFrontiers(
        document.frontiers,
        options.requiredFrontiers ?? [],
        this.lastFrontiers,
      )
      if (!validation.ok) throw new ProjectionFrontierError(validation.gaps)
      const nextFrontiers = new Map(this.lastFrontiers)
      for (const frontier of document.frontiers) {
        nextFrontiers.set(frontier.producerId, frontier)
      }
      // A full snapshot makes omitted decisions disappear; clear them before applying its delta.
      let effectiveDelta = document.delta
      if (document.fullSync && existingGeneration > 0) {
        options.projections.invalidateScope(this.workspaceId, '*')
        const clearedGeneration =
          options.projections.snapshot(this.workspaceId).generation - existingGeneration
        if (clearedGeneration !== 0 && effectiveDelta.generation !== undefined) {
          // Compensate the local generation bump from clearing decisions so a correct full
          // snapshot delta keeps the same monotonicity result it would have had beforehand.
          effectiveDelta = {
            ...effectiveDelta,
            generation: effectiveDelta.generation + clearedGeneration,
          }
        }
      }
      if (!options.projections.applyDelta(effectiveDelta)) {
        throw new ProjectionStaleError('projection delta is stale for the local store')
      }
      this.lastAccepted = document
      this.lastFrontiers = nextFrontiers
      return document
    } catch (error) {
      if (options.projections.snapshot(this.workspaceId).generation > 0) {
        options.projections.invalidateScope(this.workspaceId, '*')
      }
      throw error
    }
  }

  /** Validates new operation requirements against the last accepted frontiers. */
  checkRequiredFrontiers(required: readonly RequiredProducerFrontier[]): FrontierValidation {
    return validateProducerFrontiers(this.lastAccepted?.frontiers ?? [], required)
  }
}

const BODY_KEYS = [
  'v',
  'workspaceId',
  'publisherId',
  'publisherEpoch',
  'generation',
  'publishedAt',
  'fullSync',
  'frontiers',
  'delta',
] as const
const ENVELOPE_KEYS = [...BODY_KEYS, 'hmac'] as const
const FRONTIER_KEYS = ['producerId', 'producerEpoch', 'sequence'] as const

function assertKey(hmacKey: Buffer): void {
  if (!Buffer.isBuffer(hmacKey) || hmacKey.length < 32) {
    throw new TypeError('projection HMAC key must be a Buffer of at least 32 bytes')
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasExactKeys(record: Record<string, unknown>, keys: readonly string[]): boolean {
  return (
    Object.keys(record).length === keys.length && keys.every((key) => Object.hasOwn(record, key))
  )
}

function isBoundedId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_ID_LENGTH
}

function isSafeIntegerAtLeast(value: unknown, minimum: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum
}

function normalizeFrontier(value: unknown): ProducerFrontier {
  if (!isPlainRecord(value) || !hasExactKeys(value, FRONTIER_KEYS)) {
    throw new ProjectionIntegrityError('projection producer frontier is malformed')
  }
  if (
    !isBoundedId(value.producerId) ||
    !isSafeIntegerAtLeast(value.producerEpoch, 0) ||
    !isSafeIntegerAtLeast(value.sequence, 0)
  ) {
    throw new ProjectionIntegrityError('projection producer frontier is invalid')
  }
  return {
    producerId: value.producerId,
    producerEpoch: value.producerEpoch,
    sequence: value.sequence,
  }
}

function normalizeBody(raw: unknown): ProjectionExchangeBody {
  if (!isPlainRecord(raw) || !hasExactKeys(raw, BODY_KEYS)) {
    throw new ProjectionIntegrityError('projection body is malformed')
  }
  if (raw.v !== PROJECTION_EXCHANGE_VERSION) {
    throw new ProjectionIntegrityError('projection version is unsupported')
  }
  if (!isBoundedId(raw.workspaceId) || !isBoundedId(raw.publisherId)) {
    throw new ProjectionIntegrityError('projection workspace or publisher id is invalid')
  }
  if (
    !isSafeIntegerAtLeast(raw.publisherEpoch, 1) ||
    !isSafeIntegerAtLeast(raw.generation, 0) ||
    typeof raw.publishedAt !== 'number' ||
    !Number.isFinite(raw.publishedAt) ||
    typeof raw.fullSync !== 'boolean'
  ) {
    throw new ProjectionIntegrityError('projection counters or timestamp are invalid')
  }
  if (!Array.isArray(raw.frontiers) || raw.frontiers.length > MAX_FRONTIERS) {
    throw new ProjectionIntegrityError('projection frontiers are invalid')
  }
  const frontiers: ProducerFrontier[] = []
  const seen = new Set<string>()
  for (const entry of raw.frontiers) {
    const frontier = normalizeFrontier(entry)
    if (seen.has(frontier.producerId)) {
      throw new ProjectionIntegrityError('projection contains duplicate producer frontiers')
    }
    seen.add(frontier.producerId)
    frontiers.push(frontier)
  }
  if (!isPlainRecord(raw.delta)) {
    throw new ProjectionIntegrityError('projection delta is missing')
  }
  if (raw.delta.workspaceId !== raw.workspaceId) {
    throw new ProjectionIntegrityError('projection delta workspace does not match its envelope')
  }
  if (!isSafeIntegerAtLeast(raw.delta.runtimeEpoch, 0)) {
    throw new ProjectionIntegrityError('projection delta runtimeEpoch is invalid')
  }
  return {
    v: PROJECTION_EXCHANGE_VERSION,
    workspaceId: raw.workspaceId,
    publisherId: raw.publisherId,
    publisherEpoch: raw.publisherEpoch,
    generation: raw.generation,
    publishedAt: raw.publishedAt,
    fullSync: raw.fullSync,
    frontiers,
    delta: raw.delta as unknown as PreparedProjectionDelta,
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

function signBody(body: ProjectionExchangeBody, hmacKey: Buffer): string {
  return createHmac('sha256', hmacKey)
    .update(`${PROJECTION_DOMAIN}\n${canonicalJson(body)}`)
    .digest('hex')
}

async function writeJsonAtomic(path: string, document: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const temporary = `${path}.${String(process.pid)}.${randomUUID()}.tmp`
  const handle = await open(temporary, 'w', 0o600)
  try {
    await handle.writeFile(`${JSON.stringify(document)}\n`, 'utf8')
    await handle.sync()
  } catch (error) {
    await handle.close().catch(() => undefined)
    await rm(temporary, { force: true }).catch(() => undefined)
    throw error
  }
  await handle.close()
  try {
    for (let attempt = 0; ; attempt += 1) {
      try {
        await rename(temporary, path)
        return
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (
          attempt >= RENAME_ATTEMPTS - 1 ||
          (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')
        ) {
          throw error
        }
        await new Promise((resolve) => setTimeout(resolve, RENAME_RETRY_MS))
      }
    }
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined)
    throw error
  }
}
