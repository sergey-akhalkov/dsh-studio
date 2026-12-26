import { createHash } from 'node:crypto'

/**
 * The durable workspace board: manager generations, topics, decisions, and
 * claims live in one Host storage domain, so a successor and a restarted Host
 * read the same records. The board is an in-memory mirror of one open domain;
 * every mutation persists before it becomes visible.
 *
 * Records are untrusted when they come back from storage: the declared table
 * schemas validate every field before a record enters the board.
 */

/** One table of an opened storage domain. */
export interface StorageTableLike<V> {
  get(key: string): V | undefined
  entries(): IterableIterator<[string, V]>
  put(key: string, value: V): Promise<void>
  delete(key: string): Promise<boolean>
}

/** One opened domain handle. */
export interface StorageDomainLike {
  table(name: string): StorageTableLike<unknown>
  close(): Promise<void>
}

/** A declared table schema, as the domain facility validates it. */
export interface StorageTableSpecLike {
  readonly valueSchema: { parse(value: unknown): unknown }
}

/** The storage-domain facility's open seam. */
export interface StorageServiceLike {
  open(spec: {
    readonly name: string
    readonly version: number
    readonly tables: Readonly<Record<string, StorageTableSpecLike>>
  }): Promise<StorageDomainLike>
}

/**
 * Stable identity of the board domain. The storage backend accepts a unit
 * name only when it matches `[a-z][a-z0-9_]*`, so the name uses underscores.
 */
export const BOARD_DOMAIN_NAME = 'dsh_studio_coordinator'
export const BOARD_DOMAIN_VERSION = 1

/**
 * The hyphenated readable base an earlier build used for its domains. The live
 * storage backend refuses these names, so they are migration probes only and
 * never name a new board.
 */
export const LEGACY_BOARD_DOMAIN_NAME = 'dsh-studio-coordinator'

/** Identity used when the launcher supplies no profile name. */
export const DEFAULT_HOST_ID = 'default'

/** The running profile name DSH supplies through `profileContext` at Host registration. */
export function profileHostId(profile: { readonly name?: unknown } | undefined): string {
  const name = typeof profile?.name === 'string' ? profile.name.trim() : ''
  return name === '' ? DEFAULT_HOST_ID : name
}

/** The readable part of a current domain name; the backend accepts only `[a-z0-9_]`. */
function readableHostId(hostId: string): string {
  return hostId
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64)
    .replace(/_+$/g, '')
}

/** The readable part of a legacy domain name, exactly as the earlier build normalized it. */
function legacyReadableHostId(hostId: string): string {
  return hostId
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
}

/** A short digest of the exact profile name; the readable part is never unique. */
function hostDigest(hostId: string): string {
  return createHash('sha256').update(hostId).digest('hex').slice(0, 12)
}

/**
 * One Host profile's domain: distinct Hosts sharing a Harness home never see
 * each other's managers, while the same Host profile recovers its board after
 * a restart. The exact profile name is part of the identity, so profiles whose
 * readable names coincide (`qa.web` and `qa-web`) never share a domain.
 */
export function boardDomainName(hostId: string): string {
  if (hostId === '') return BOARD_DOMAIN_NAME
  const safe = readableHostId(hostId)
  const digest = hostDigest(hostId)
  return safe === '' ? `${BOARD_DOMAIN_NAME}_${digest}` : `${BOARD_DOMAIN_NAME}_${safe}_${digest}`
}

/**
 * The domain an earlier build wrote for one identity: it used the readable
 * hyphenated name alone, so two profile names could collide there. The live
 * storage backend refuses that name as a unit name, so it is only a migration
 * probe, never a new board.
 */
export function legacyBoardDomainName(hostId: string): string {
  const safe = legacyReadableHostId(hostId)
  return safe === '' ? LEGACY_BOARD_DOMAIN_NAME : `${LEGACY_BOARD_DOMAIN_NAME}-${safe}`
}

/**
 * The Host identity the earlier build derived from `DSH_PROFILE`. Only a
 * migration may trust it: it is exactly what that build used to name a domain.
 */
export function legacyProfileHostId(env: { readonly DSH_PROFILE?: string }): string {
  const profile = env.DSH_PROFILE?.trim()
  return profile === undefined || profile === '' ? DEFAULT_HOST_ID : profile
}

/**
 * The named domains a previous build may have left for one Host profile: the
 * pre-profile legacy base, the earlier build's default identity, and the
 * readable names of the current profile and of the legacy environment identity.
 * Every name is hyphenated; a backend that refuses the name simply has no such
 * domain, and the probe treats it as absent.
 */
function predecessorDomains(hostId: string, legacyHostId: string): string[] {
  const own = boardDomainName(hostId)
  const names = [
    LEGACY_BOARD_DOMAIN_NAME,
    legacyBoardDomainName(DEFAULT_HOST_ID),
    legacyBoardDomainName(hostId),
    legacyBoardDomainName(legacyHostId),
  ]
  return names.filter((name, index) => name !== own && names.indexOf(name) === index)
}

/** Whether the storage backend refused a unit name outright. */
function isInvalidUnitName(error: unknown): boolean {
  return error instanceof Error && /invalid unit name/u.test(error.message)
}

export interface ManagerRecord {
  sessionId: string
  workspace: string
  number: number
  status: 'current' | 'retired'
  roots: string[]
  generation: number
  openedAt: number
  lastActivityAt: number
  failures: number
  rotationPending: boolean
}

export type TopicReason = 'decision' | 'timeout' | 'unavailable' | 'failure'

export interface TopicRecord {
  id: string
  workspace: string
  asker: string
  question: string
  resource?: string
  participants: string[]
  openedAt: number
  status: 'open' | 'closed'
  reason?: TopicReason
  outcome?: string
  holder?: string
  decidedBy?: string
  closedAt?: number
}

export interface DecisionRecord {
  id: string
  topicId: string
  workspace: string
  decidedBy: 'coordinator' | 'fallback'
  reason: TopicReason
  coordinator?: string
  holder?: string
  outcome: string
  at: number
}

export interface ClaimRecord {
  workspace: string
  resource: string
  claims: Array<{ root: string; at: number }>
  holder?: string
  leasedAt?: number
  state: 'held' | 'unassigned'
}

/** One board-domain marker: the owning Host profile, or an unfinished adoption. */
export interface MetaRecord {
  key: string
  value: string
}

/** One recipient's not-yet-delivered outcome; `deliveredAt` marks a completed send. */
export interface DeliveryRecord {
  topicId: string
  sessionId: string
  workspace: string
  at: number
  deliveredAt?: number
}

/** One persisted coordination message: the question or a published outcome. */
export interface MessageRecord {
  id: string
  topicId: string
  workspace: string
  author: string
  kind: 'question' | 'outcome'
  text: string
  at: number
}

/** A board record as it is read back from storage before validation. */
type Stored = Record<string, unknown>

function invalid(path: string, expected: string): never {
  throw new Error(`coordinator board record ${path} must be ${expected}`)
}

function stored(value: unknown, path: string): Stored {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    invalid(path, 'an object')
  }
  return value as Stored
}

function text(value: unknown, path: string): string {
  if (typeof value !== 'string' || value === '') invalid(path, 'a non-empty string')
  return value
}

function count(value: unknown, path: string, minimum: number, integer: boolean): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum) {
    invalid(path, `a number >= ${String(minimum)}`)
  }
  if (integer && !Number.isInteger(value)) invalid(path, 'an integer')
  return value
}

function flag(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') invalid(path, 'a boolean')
  return value
}

function stringList(value: unknown, path: string): string[] {
  if (!Array.isArray(value)) invalid(path, 'an array of strings')
  return value.map((entry, index) => text(entry, `${path}[${String(index)}]`))
}

function oneOf<T extends string>(value: unknown, path: string, allowed: readonly T[]): T {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    invalid(path, `one of ${allowed.join(', ')}`)
  }
  return value as T
}

const TOPIC_REASONS = ['decision', 'timeout', 'unavailable', 'failure'] as const

function parseManager(value: unknown): ManagerRecord {
  const record = stored(value, 'managers')
  return {
    sessionId: text(record.sessionId, 'managers.sessionId'),
    workspace: text(record.workspace, 'managers.workspace'),
    number: count(record.number, 'managers.number', 1, true),
    status: oneOf(record.status, 'managers.status', ['current', 'retired'] as const),
    roots: stringList(record.roots, 'managers.roots'),
    generation: count(record.generation, 'managers.generation', 1, true),
    openedAt: count(record.openedAt, 'managers.openedAt', 0, false),
    lastActivityAt: count(record.lastActivityAt, 'managers.lastActivityAt', 0, false),
    failures: count(record.failures, 'managers.failures', 0, true),
    rotationPending: flag(record.rotationPending, 'managers.rotationPending'),
  }
}

function parseTopic(value: unknown): TopicRecord {
  const record = stored(value, 'topics')
  return {
    id: text(record.id, 'topics.id'),
    workspace: text(record.workspace, 'topics.workspace'),
    asker: text(record.asker, 'topics.asker'),
    question: text(record.question, 'topics.question'),
    ...(record.resource === undefined
      ? {}
      : { resource: text(record.resource, 'topics.resource') }),
    participants: stringList(record.participants, 'topics.participants'),
    openedAt: count(record.openedAt, 'topics.openedAt', 0, false),
    status: oneOf(record.status, 'topics.status', ['open', 'closed'] as const),
    ...(record.reason === undefined
      ? {}
      : { reason: oneOf(record.reason, 'topics.reason', TOPIC_REASONS) }),
    ...(record.outcome === undefined ? {} : { outcome: text(record.outcome, 'topics.outcome') }),
    ...(record.holder === undefined ? {} : { holder: text(record.holder, 'topics.holder') }),
    ...(record.decidedBy === undefined
      ? {}
      : { decidedBy: text(record.decidedBy, 'topics.decidedBy') }),
    ...(record.closedAt === undefined
      ? {}
      : { closedAt: count(record.closedAt, 'topics.closedAt', 0, false) }),
  }
}

function parseDecision(value: unknown): DecisionRecord {
  const record = stored(value, 'decisions')
  return {
    id: text(record.id, 'decisions.id'),
    topicId: text(record.topicId, 'decisions.topicId'),
    workspace: text(record.workspace, 'decisions.workspace'),
    decidedBy: oneOf(record.decidedBy, 'decisions.decidedBy', ['coordinator', 'fallback'] as const),
    reason: oneOf(record.reason, 'decisions.reason', TOPIC_REASONS),
    ...(record.coordinator === undefined
      ? {}
      : { coordinator: text(record.coordinator, 'decisions.coordinator') }),
    ...(record.holder === undefined ? {} : { holder: text(record.holder, 'decisions.holder') }),
    outcome: text(record.outcome, 'decisions.outcome'),
    at: count(record.at, 'decisions.at', 0, false),
  }
}

function parseClaim(value: unknown): ClaimRecord {
  const record = stored(value, 'claims')
  if (!Array.isArray(record.claims)) invalid('claims.claims', 'an array of claims')
  return {
    workspace: text(record.workspace, 'claims.workspace'),
    resource: text(record.resource, 'claims.resource'),
    claims: record.claims.map((entry, index) => {
      const claim = stored(entry, `claims.claims[${String(index)}]`)
      return {
        root: text(claim.root, `claims.claims[${String(index)}].root`),
        at: count(claim.at, `claims.claims[${String(index)}].at`, 0, false),
      }
    }),
    ...(record.holder === undefined ? {} : { holder: text(record.holder, 'claims.holder') }),
    ...(record.leasedAt === undefined
      ? {}
      : { leasedAt: count(record.leasedAt, 'claims.leasedAt', 0, false) }),
    state: oneOf(record.state, 'claims.state', ['held', 'unassigned'] as const),
  }
}

function parseMessage(value: unknown): MessageRecord {
  const record = stored(value, 'messages')
  return {
    id: text(record.id, 'messages.id'),
    topicId: text(record.topicId, 'messages.topicId'),
    workspace: text(record.workspace, 'messages.workspace'),
    author: text(record.author, 'messages.author'),
    kind: oneOf(record.kind, 'messages.kind', ['question', 'outcome'] as const),
    text: text(record.text, 'messages.text'),
    at: count(record.at, 'messages.at', 0, false),
  }
}

function parseMeta(value: unknown): MetaRecord {
  const record = stored(value, 'meta')
  return { key: text(record.key, 'meta.key'), value: text(record.value, 'meta.value') }
}

function parseDelivery(value: unknown): DeliveryRecord {
  const record = stored(value, 'deliveries')
  return {
    topicId: text(record.topicId, 'deliveries.topicId'),
    sessionId: text(record.sessionId, 'deliveries.sessionId'),
    workspace: text(record.workspace, 'deliveries.workspace'),
    at: count(record.at, 'deliveries.at', 0, false),
    ...(record.deliveredAt === undefined
      ? {}
      : { deliveredAt: count(record.deliveredAt, 'deliveries.deliveredAt', 0, false) }),
  }
}

/** Key one pending delivery by its topic and recipient without ambiguity. */
export function deliveryKey(topicId: string, sessionId: string): string {
  return JSON.stringify([topicId, sessionId])
}

/** The declared board domain; `defineDomain`-compatible without a DSH import. */
export const BOARD_SPEC = {
  name: BOARD_DOMAIN_NAME,
  version: BOARD_DOMAIN_VERSION,
  tables: {
    managers: { valueSchema: { parse: parseManager } },
    topics: { valueSchema: { parse: parseTopic } },
    decisions: { valueSchema: { parse: parseDecision } },
    claims: { valueSchema: { parse: parseClaim } },
    messages: { valueSchema: { parse: parseMessage } },
    deliveries: { valueSchema: { parse: parseDelivery } },
    meta: { valueSchema: { parse: parseMeta } },
  },
} as const

/** Meta keys of the board domain. */
const OWNER_MARKER = 'owner'
const ADOPTION_MARKER = 'adoption'

const TABLE_NAMES = ['managers', 'topics', 'decisions', 'claims', 'messages', 'deliveries'] as const

/** Key one claim by its workspace and resource without ambiguity. */
export function claimKey(workspace: string, resource: string): string {
  return JSON.stringify([workspace, resource])
}

/** Bound one model-facing board line. */
function bounded(line: string, max: number): string {
  return line.length <= max ? line : `${line.slice(0, Math.max(0, max - 1))}…`
}

/** One readable board state for a workspace, bounded for a prompt context. */
export class Board {
  readonly #managers = new Map<string, ManagerRecord>()
  readonly #topics = new Map<string, TopicRecord>()
  readonly #decisions = new Map<string, DecisionRecord>()
  readonly #claims = new Map<string, ClaimRecord>()
  readonly #messages = new Map<string, MessageRecord>()
  readonly #deliveries = new Map<string, DeliveryRecord>()
  readonly #meta = new Map<string, MetaRecord>()
  readonly #domain: StorageDomainLike

  private constructor(domain: StorageDomainLike) {
    this.#domain = domain
  }

  /**
   * Open one Host profile's domain and reconstruct the board from its records.
   * A board left by a previous build is adopted only through one of the
   * verifiable bindings below; a non-empty board this build did not write and
   * cannot attribute is refused instead of claimed. An interrupted adoption
   * resumes here.
   *
   * `legacyHostId` is the identity the earlier build derived from `DSH_PROFILE`
   * (see {@link legacyProfileHostId}); it is only used to bind a board that
   * build left without an owner marker.
   */
  static async open(
    storage: StorageServiceLike,
    hostId: string,
    legacyHostId: string = hostId,
  ): Promise<Board> {
    const name = boardDomainName(hostId)
    const board = await Board.#load(storage, name)
    try {
      // The empty identity opens the pre-profile board as it was written; it
      // records no owner and adopts nothing, so a probe can read the source.
      if (hostId !== '') {
        const owner = board.#metaValue(OWNER_MARKER)
        if (owner !== undefined) {
          if (owner !== hostId) {
            throw new Error(`coordinator board ${name} belongs to Host profile ${owner}`)
          }
        } else if (board.#isEmpty()) {
          await board.#putMeta(OWNER_MARKER, hostId)
        } else {
          // Every board this build writes carries the marker, and earlier
          // builds used the readable names. A non-empty board in the exact
          // profile domain with no marker cannot be attributed to this profile.
          throw new Error(`coordinator board ${name} has no owner marker`)
        }
        await board.#settleAdoption(storage, hostId, legacyHostId)
      }
    } catch (error) {
      await board.#domain.close().catch(() => undefined)
      throw error
    }
    return board
  }

  /** Open one named domain and reconstruct its records, closing it on a bad record. */
  static async #load(storage: StorageServiceLike, name: string): Promise<Board> {
    const domain = await storage.open({ ...BOARD_SPEC, name })
    const board = new Board(domain)
    try {
      for (const [key, value] of domain.table('managers').entries()) {
        board.#managers.set(key, parseManager(value))
      }
      for (const [key, value] of domain.table('topics').entries()) {
        board.#topics.set(key, parseTopic(value))
      }
      for (const [key, value] of domain.table('decisions').entries()) {
        board.#decisions.set(key, parseDecision(value))
      }
      for (const [key, value] of domain.table('claims').entries()) {
        board.#claims.set(key, parseClaim(value))
      }
      for (const [key, value] of domain.table('messages').entries()) {
        board.#messages.set(key, parseMessage(value))
      }
      for (const [key, value] of domain.table('deliveries').entries()) {
        board.#deliveries.set(key, parseDelivery(value))
      }
      for (const [key, value] of domain.table('meta').entries()) {
        board.#meta.set(key, parseMeta(value))
      }
    } catch (error) {
      await domain.close().catch(() => undefined)
      throw error
    }
    return board
  }

  /** Whether this board holds no record at all. */
  #isEmpty(): boolean {
    return (
      this.#managers.size === 0 &&
      this.#topics.size === 0 &&
      this.#decisions.size === 0 &&
      this.#claims.size === 0 &&
      this.#messages.size === 0 &&
      this.#deliveries.size === 0
    )
  }

  #metaValue(key: string): string | undefined {
    return this.#meta.get(key)?.value
  }

  async #putMeta(key: string, value: string): Promise<void> {
    const record: MetaRecord = { key, value }
    await this.#domain.table('meta').put(key, parseMeta(record))
    this.#meta.set(key, record)
  }

  async #deleteMeta(key: string): Promise<void> {
    await this.#domain.table('meta').delete(key)
    this.#meta.delete(key)
  }

  /**
   * Finish an adoption recorded by a previous start, or adopt one verifiable
   * predecessor board before any topic is processed.
   */
  async #settleAdoption(
    storage: StorageServiceLike,
    hostId: string,
    legacyHostId: string,
  ): Promise<void> {
    const pending = this.#metaValue(ADOPTION_MARKER)
    if (pending !== undefined) {
      await this.#adoptDomain(storage, hostId, legacyHostId, pending, true)
      return
    }
    if (!this.#isEmpty()) return
    for (const name of predecessorDomains(hostId, legacyHostId)) {
      if (await this.#adoptDomain(storage, hostId, legacyHostId, name, false)) return
    }
  }

  /**
   * Whether an owner-less predecessor board can be attributed to this profile
   * from the identity the earlier build used: its default identity, or a
   * profile name that is already exactly the readable domain suffix (a lossy
   * name such as `qa.web` cannot prove which of two profiles wrote the board).
   */
  #bindableOwnerless(hostId: string, legacyHostId: string, name: string, source: Board): boolean {
    if (source.#isEmpty()) return false
    if (legacyHostId === DEFAULT_HOST_ID && name === legacyBoardDomainName(DEFAULT_HOST_ID)) {
      return true
    }
    return (
      legacyHostId === hostId &&
      name === legacyBoardDomainName(hostId) &&
      name === `${LEGACY_BOARD_DOMAIN_NAME}-${hostId}`
    )
  }

  /**
   * Copy one predecessor domain and clear it only after every record is
   * present. The persisted marker makes a failed copy resumable, so a target
   * that already holds some records finishes the copy instead of skipping it.
   * A board without an owner marker is bound first, and only when
   * {@link #bindableOwnerless} verifies the earlier build's identity.
   */
  async #adoptDomain(
    storage: StorageServiceLike,
    hostId: string,
    legacyHostId: string,
    name: string,
    pending: boolean,
  ): Promise<boolean> {
    let source: Board
    try {
      source = await Board.#load(storage, name)
    } catch (error) {
      if (!pending) return false
      // A legacy name the live backend refuses can hold no records; a stale
      // interrupted-adoption marker must not fail every later start.
      if (isInvalidUnitName(error)) {
        await this.#deleteMeta(ADOPTION_MARKER)
        return false
      }
      throw error
    }
    try {
      const owner = source.#metaValue(OWNER_MARKER)
      if (owner === undefined) {
        // A board the earlier build left without an owner marker is claimed
        // only by the identity that can prove it wrote it.
        if (!this.#bindableOwnerless(hostId, legacyHostId, name, source)) {
          if (pending) await this.#deleteMeta(ADOPTION_MARKER)
          return false
        }
        await source.#putMeta(OWNER_MARKER, hostId)
      } else if (owner !== hostId) {
        if (pending) await this.#deleteMeta(ADOPTION_MARKER)
        return false
      }
      if (source.#isEmpty()) {
        if (pending) await this.#deleteMeta(ADOPTION_MARKER)
        return false
      }
      await this.#putMeta(ADOPTION_MARKER, name)
      await this.adopt(source)
      if (!this.#covers(source)) {
        throw new Error(`coordinator board ${name} was not copied completely`)
      }
      await source.#clear()
      await this.#deleteMeta(ADOPTION_MARKER)
      return true
    } finally {
      await source.close()
    }
  }

  /** Whether every record this source holds is already in this board. */
  #covers(source: Board): boolean {
    const pairs: ReadonlyArray<[ReadonlyMap<string, unknown>, ReadonlyMap<string, unknown>]> = [
      [source.#managers, this.#managers],
      [source.#topics, this.#topics],
      [source.#decisions, this.#decisions],
      [source.#claims, this.#claims],
      [source.#messages, this.#messages],
      [source.#deliveries, this.#deliveries],
    ]
    for (const [from, to] of pairs) {
      for (const [key, value] of from) {
        const copy = to.get(key)
        if (copy === undefined || JSON.stringify(copy) !== JSON.stringify(value)) return false
      }
    }
    return true
  }

  /** Delete every record of this board, for the predecessor after adoption. */
  async #clear(): Promise<void> {
    for (const name of TABLE_NAMES) {
      const table = this.#domain.table(name)
      for (const [key] of [...table.entries()]) await table.delete(key)
    }
    this.#managers.clear()
    this.#topics.clear()
    this.#decisions.clear()
    this.#claims.clear()
    this.#messages.clear()
    this.#deliveries.clear()
  }

  /** The declared table names, in domain order. */
  static get tables(): readonly string[] {
    return TABLE_NAMES
  }

  /** Release the domain handle. */
  async close(): Promise<void> {
    await this.#domain.close()
  }

  managers(): ManagerRecord[] {
    return [...this.#managers.values()].sort((left, right) => left.number - right.number)
  }

  managerOf(sessionId: string): ManagerRecord | undefined {
    return this.#managers.get(sessionId)
  }

  managersFor(workspace: string): ManagerRecord[] {
    return this.managers().filter((manager) => manager.workspace === workspace)
  }

  currentManager(workspace: string): ManagerRecord | undefined {
    const current = this.managersFor(workspace).filter((manager) => manager.status === 'current')
    return current.at(-1)
  }

  /** Current coordinator Session IDs across every workspace in this Host. */
  currentManagerIds(): string[] {
    return this.managers()
      .filter((manager) => manager.status === 'current')
      .map((manager) => manager.sessionId)
  }

  topics(workspace?: string): TopicRecord[] {
    const topics = [...this.#topics.values()].sort((left, right) => left.openedAt - right.openedAt)
    return workspace === undefined
      ? topics
      : topics.filter((topic) => topic.workspace === workspace)
  }

  openTopics(workspace: string): TopicRecord[] {
    return this.topics(workspace).filter((topic) => topic.status === 'open')
  }

  topic(id: string): TopicRecord | undefined {
    return this.#topics.get(id)
  }

  decisions(workspace?: string): DecisionRecord[] {
    const decisions = [...this.#decisions.values()].sort((left, right) => left.at - right.at)
    return workspace === undefined
      ? decisions
      : decisions.filter((decision) => decision.workspace === workspace)
  }

  /**
   * Strictly increasing decision time inside one workspace. Wall-clock time
   * orders decisions normally; equal or backward clock values cannot make a
   * later decision look older than a recorded holder assignment.
   */
  nextDecisionAt(workspace: string, now: number): number {
    let at = now
    for (const decision of this.#decisions.values()) {
      if (decision.workspace === workspace) at = Math.max(at, decision.at + 1)
    }
    for (const claim of this.#claims.values()) {
      if (claim.workspace === workspace && claim.leasedAt !== undefined) {
        at = Math.max(at, claim.leasedAt + 1)
      }
    }
    return at
  }

  /** The first recorded outcome for one topic; a close interrupted after it can finish from it. */
  decisionFor(topicId: string): DecisionRecord | undefined {
    let found: DecisionRecord | undefined
    for (const decision of this.#decisions.values()) {
      if (decision.topicId !== topicId || (found !== undefined && decision.at >= found.at)) continue
      found = decision
    }
    return found
  }

  claim(workspace: string, resource: string): ClaimRecord | undefined {
    return this.#claims.get(claimKey(workspace, resource))
  }

  /** Claims of one workspace, or every claim when no workspace is named. */
  claims(workspace?: string): ClaimRecord[] {
    return [...this.#claims.values()]
      .filter((claim) => workspace === undefined || claim.workspace === workspace)
      .sort((left, right) => left.resource.localeCompare(right.resource))
  }

  /** Persisted coordination messages, oldest first. */
  messages(workspace?: string): MessageRecord[] {
    const messages = [...this.#messages.values()].sort((left, right) => left.at - right.at)
    return workspace === undefined
      ? messages
      : messages.filter((message) => message.workspace === workspace)
  }

  messagesFor(topicId: string): MessageRecord[] {
    return [...this.#messages.values()]
      .filter((message) => message.topicId === topicId)
      .sort((left, right) => left.at - right.at)
  }

  /** One recipient's delivery record for a topic. */
  delivery(topicId: string, sessionId: string): DeliveryRecord | undefined {
    return this.#deliveries.get(deliveryKey(topicId, sessionId))
  }

  /** Deliveries still awaiting a send for one recipient, oldest first. */
  pendingDeliveries(sessionId: string): DeliveryRecord[] {
    return [...this.#deliveries.values()]
      .filter((record) => record.sessionId === sessionId && record.deliveredAt === undefined)
      .sort((left, right) => left.at - right.at)
  }

  /** Every delivery record, for adoption of a legacy board. */
  deliveries(): DeliveryRecord[] {
    return [...this.#deliveries.values()]
  }

  /** Every workspace the board has ever coordinated in this Host. */
  workspaces(): string[] {
    return [...new Set(this.managers().map((manager) => manager.workspace))]
  }

  async putManager(record: ManagerRecord): Promise<void> {
    await this.#domain.table('managers').put(record.sessionId, parseManager(record))
    this.#managers.set(record.sessionId, record)
  }

  async putTopic(record: TopicRecord): Promise<void> {
    await this.#domain.table('topics').put(record.id, parseTopic(record))
    this.#topics.set(record.id, record)
  }

  async putDecision(record: DecisionRecord): Promise<void> {
    await this.#domain.table('decisions').put(record.id, parseDecision(record))
    this.#decisions.set(record.id, record)
  }

  async putClaim(record: ClaimRecord): Promise<void> {
    const key = claimKey(record.workspace, record.resource)
    await this.#domain.table('claims').put(key, parseClaim(record))
    this.#claims.set(key, record)
  }

  async putMessage(record: MessageRecord): Promise<void> {
    await this.#domain.table('messages').put(record.id, parseMessage(record))
    this.#messages.set(record.id, record)
  }

  async putDelivery(record: DeliveryRecord): Promise<void> {
    const key = deliveryKey(record.topicId, record.sessionId)
    await this.#domain.table('deliveries').put(key, parseDelivery(record))
    this.#deliveries.set(key, record)
  }

  /** Copy every record of an empty profile's predecessor board into this one. */
  async adopt(source: Board): Promise<void> {
    for (const record of source.managers()) await this.putManager(record)
    for (const record of source.topics()) await this.putTopic(record)
    for (const record of source.decisions()) await this.putDecision(record)
    for (const record of source.claims()) await this.putClaim(record)
    for (const record of source.messages()) await this.putMessage(record)
    for (const record of source.deliveries()) await this.putDelivery(record)
  }

  /**
   * The model-facing board for one workspace: the current manager, open topics
   * with their original opening time, claims and holders, and recent decisions.
   * Bounded so the coordinator prompt stays predictable.
   */
  render(workspace: string): string {
    const lines: string[] = [`Workspace: ${workspace}`]
    const manager = this.currentManager(workspace)
    if (manager === undefined) {
      lines.push('Current coordinator: none')
    } else {
      lines.push(
        `Current coordinator: Session ${manager.sessionId} (#${String(manager.number)}); coordinated roots: ${
          manager.roots.length === 0 ? 'none yet' : manager.roots.join(', ')
        }`,
      )
    }
    const open = this.openTopics(workspace)
    lines.push(`Open topics: ${String(open.length)}`)
    for (const topic of open.slice(0, 10)) {
      const resource = topic.resource === undefined ? '' : ` about ${topic.resource}`
      lines.push(
        `- ${topic.id} from ${topic.asker}${resource} opened ${new Date(topic.openedAt).toISOString()}: ${bounded(topic.question, 1200)}`,
      )
    }
    const claims = this.claims(workspace)
    lines.push(`Resource claims: ${String(claims.length)}`)
    for (const claim of claims.slice(0, 10)) {
      lines.push(
        `- ${claim.resource}: ${claim.holder === undefined ? 'unassigned' : `held by ${claim.holder}`}; claimants: ${
          claim.claims.length === 0 ? 'none' : claim.claims.map((entry) => entry.root).join(', ')
        }`,
      )
    }
    const decisions = this.decisions(workspace).slice(-10)
    lines.push(`Recent decisions: ${String(decisions.length)}`)
    for (const decision of decisions) {
      lines.push(
        `- ${decision.topicId}: ${bounded(decision.outcome, 300)} (${decision.reason}; ${decision.decidedBy}${
          decision.coordinator === undefined ? '' : ` ${decision.coordinator}`
        })`,
      )
    }
    return lines.join('\n')
  }
}
