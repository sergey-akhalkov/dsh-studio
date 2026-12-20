/**
 * DSH session-event replay and startup workspace/due reconciliation.
 *
 * Verified DSH surface (stage-1 probe, design D2/D9): `Session.snapshotEvents(fromSeq, toSeqExclusive)`
 * is deprecated for new code and `SessionStore` exposes no plugin-facing durable replay cursor.
 * This module therefore never calls DSH: it is a pure, injectable orchestrator over
 *  - a verified durable journal/outbox reader (`RuntimeJournal` satisfies it structurally),
 *  - an optional bounded `DshSessionSnapshotReader` adapter, and
 *  - an optional workspace reconciliation port (due rows, trigger seeds, prompt refresh).
 *
 * Fallback when no snapshot reader is injected: the plugin runtime journal/outbox checkpoints are
 * replayed and every registered session scope stays blocked (PENDING) until the workspace/due
 * reconciliation completes with `complete: true` and its plan is durably applied. Damaged or
 * tampered journal/checkpoint state stays blocked even after reconciliation and is never rewritten.
 *
 * Exactly-once contract for integration: projected event ids must be deterministic for a given DSH
 * session event, the sink must durably persist before returning `persisted`, and the same
 * producer/event identity must be used by live handlers for session-derived events. The module
 * performs no filesystem or profile writes; checkpoint storage and sinks are injected.
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import {
  type AreaWatermarks,
  type CompactPayload,
  type JournalCheckpoint,
  type JournalRecord,
  MAX_EVENT_PAYLOAD_BYTES,
  MAX_EVENT_TEXT_LENGTH,
  RUNTIME_CONTRACT_VERSION,
  validateWorkflowEvent,
  type WorkflowEvent,
  type WorkflowEventKind,
} from './contracts.js'
import { eventArea, WORKFLOW_EVENT_KINDS } from './event-intake.js'
import { JournalCorruptionError, type OutboxEntry } from './journal.js'

export const DSH_REPLAY_VERSION = 1
export const DEFAULT_REPLAY_MAX_EVENTS_PER_READ = 128
export const DEFAULT_REPLAY_MAX_READS_PER_SESSION = 16
export const DEFAULT_REPLAY_MAX_SCOPES = 4096
export const DEFAULT_REPLAY_MAX_DUE_ROWS = 4096
export const DEFAULT_REPLAY_MAX_TRIGGER_SEEDS = 4096
export const DEFAULT_REPLAY_MAX_OUTBOX_ITEMS = 4096

const MAX_DRAFTS_PER_SESSION_EVENT = 32
const MAX_FINGERPRINT_LENGTH = 1024
const MAX_ERROR_LENGTH = 512
const MAX_WATERMARK_KEY_LENGTH = MAX_EVENT_TEXT_LENGTH + 64
const PRODUCER_WATERMARK_PREFIX = 'producer:'
const CHECKPOINT_DOMAIN = 'workflows/runtime/dsh-replay/v1/checkpoint'
const HEX_SIGNATURE = /^[a-f0-9]{64}$/u
const WORKFLOW_EVENT_KIND_SET: ReadonlySet<string> = new Set(WORKFLOW_EVENT_KINDS)

/** Structural subset of the verified DSH `SessionEvent`; no `@deepseek-ai` import in runtime. */
export interface DshSessionEvent {
  readonly seq: number
  readonly type: string
  readonly time: number
  readonly data?: unknown
  readonly ignorable?: true
}

/** Half-open, bounded range request: `[fromSeq, toSeqExclusive)` with at most `maxEvents` events. */
export interface DshSessionRangeRequest {
  readonly workspaceId: string
  readonly sessionId: string
  readonly fromSeq: number
  readonly toSeqExclusive: number
  readonly maxEvents: number
}

export interface DshSessionRange {
  readonly events: readonly DshSessionEvent[]
  /** Exclusive current end of the durable DSH session log; proves the cursor caught up. */
  readonly headSeq: number
}

/**
 * Adapter boundary for bounded DSH session log reads. New code must not call the deprecated
 * synchronous `Session.snapshotEvents()` directly from this module; host integration may wrap a
 * durable session-log/session-store reader here, or omit it and use the documented fallback.
 */
export interface DshSessionSnapshotReader {
  readRange(request: DshSessionRangeRequest): Promise<DshSessionRange> | DshSessionRange
}

/** Compact fact projected from one durable DSH session event. */
export interface ReplayEventDraft {
  /** Deterministic across restarts; used as the workflow event identity for deduplication. */
  readonly eventId: string
  readonly kind: WorkflowEventKind
  readonly payload: CompactPayload
  readonly observedAt?: number
  readonly mandatory?: boolean
  readonly dedupeKey?: string
}

export interface ReplayProjectionContext {
  readonly workspaceId: string
  readonly sessionId: string
  readonly scopeId: string
}

export type DshSessionEventProjector = (
  event: DshSessionEvent,
  context: ReplayProjectionContext,
) => readonly ReplayEventDraft[]

/** Durable replay/outbox reader; `RuntimeJournal` satisfies this interface structurally. */
export interface ReplayJournalReader {
  records(): Promise<readonly JournalRecord[]> | readonly JournalRecord[]
  watermarks(): Readonly<Record<string, AreaWatermarks>>
  pendingOutbox?(): Promise<readonly OutboxEntry[]> | readonly OutboxEntry[]
  loadCheckpoint?(): Promise<JournalCheckpoint | undefined> | JournalCheckpoint | undefined
  ackOutbox?(id: string): Promise<boolean> | boolean
}

export type ReplayApplyResult =
  | { readonly status: 'persisted' }
  | { readonly status: 'duplicate' }
  | { readonly status: 'retry'; readonly reason?: string }
  | { readonly status: 'unresolved'; readonly reason: string }

export type ReplayEventSink = (
  event: WorkflowEvent,
) => Promise<ReplayApplyResult> | ReplayApplyResult

export type OutboxDeliveryResult =
  | { readonly status: 'delivered' }
  | { readonly status: 'duplicate' }
  | { readonly status: 'retry'; readonly reason?: string }
  | { readonly status: 'unresolved'; readonly reason: string }

export type OutboxDeliverer = (
  entry: OutboxEntry,
) => Promise<OutboxDeliveryResult> | OutboxDeliveryResult

export interface ReplaySessionHint {
  readonly sessionId: string
  readonly scopeId?: string
  readonly producerId?: string
  readonly producerEpoch?: number
  /** Initial exclusive DSH session cursor; stored cursor progress is never moved by hints. */
  readonly nextSessionSeq?: number
}

export interface ReplaySessionCursor {
  readonly sessionId: string
  readonly scopeId: string
  readonly producerId: string
  readonly producerEpoch: number
  readonly nextSessionSeq: number
  readonly persistedSequence: number
  readonly lastEventId?: string
}

export interface StoredDueReconciliationRow {
  readonly key: string
  readonly fingerprint: string
  readonly since: number
  readonly sessions: readonly string[]
}

export interface StoredTriggerSeed {
  readonly key: string
  readonly fingerprint?: string
  readonly seededAt: number
}

export interface ReplayCheckpointState {
  readonly v: typeof DSH_REPLAY_VERSION
  readonly workspaceId: string
  readonly cursors: readonly ReplaySessionCursor[]
  readonly due: readonly StoredDueReconciliationRow[]
  readonly triggers: readonly StoredTriggerSeed[]
  readonly promptRefreshedFrontier?: string
  readonly promptRefreshedAt?: number
  /** Persisted capacity/overflow block; cleared only by a complete successful reconciliation save. */
  readonly capacityBlock?: string
  readonly hmac?: string
}

/** Injected durable checkpoint storage; the module signs the state when `checkpointKey` is set. */
export interface ReplayCheckpointStore {
  load(): Promise<unknown> | unknown
  save(state: ReplayCheckpointState): Promise<void> | void
}

export interface DueReconciliationFact {
  readonly key: string
  readonly fingerprint: string
  readonly sessionId?: string
}

export interface TriggerSeedFact {
  readonly key: string
  readonly fingerprint?: string
}

export interface WorkspaceReconciliationFacts {
  /** True only when the workspace rescan proved its due/trigger/prompt state is complete. */
  readonly complete: boolean
  readonly due?: readonly DueReconciliationFact[]
  readonly triggerSeeds?: readonly TriggerSeedFact[]
  readonly promptRefresh?: boolean
  /** Optional state revision override used to key prompt refreshes. */
  readonly frontier?: string
}

export interface WorkspaceReconciliationScanInput {
  readonly workspaceId: string
  readonly frontier: string
  readonly journalPosition: number
  readonly sessionCount: number
  readonly pendingOutboxIds: readonly string[]
  readonly reason: 'startup' | 'replay-gap' | 'fallback'
}

export interface WorkspaceReconciliationPlan {
  readonly workspaceId: string
  readonly frontier: string
  readonly dueUpserts: readonly StoredDueReconciliationRow[]
  readonly dueRemovedKeys: readonly string[]
  readonly newTriggers: readonly TriggerSeedFact[]
  readonly promptRefresh: boolean
}

export interface WorkspaceReconciliationPort {
  scan(
    input: WorkspaceReconciliationScanInput,
  ): Promise<WorkspaceReconciliationFacts> | WorkspaceReconciliationFacts
  /** Idempotent apply keyed by due key / trigger key / prompt frontier; false refuses proof. */
  apply(plan: WorkspaceReconciliationPlan): Promise<boolean | undefined> | boolean | undefined
}

export type ReplayIssueCode =
  | 'replay_not_ready'
  | 'replay_scope_invalid'
  | 'replay_pending'
  | 'replay_fallback_reconciliation'
  | 'replay_reader_unavailable'
  | 'replay_range_invalid'
  | 'replay_gap'
  | 'replay_projection_invalid'
  | 'replay_event_conflict'
  | 'replay_apply_retry'
  | 'replay_apply_unresolved'
  | 'replay_cursor_mismatch'
  | 'replay_watermark_gap'
  | 'replay_unsettled_mandatory'
  | 'replay_outbox_pending'
  | 'replay_outbox_unresolved'
  | 'replay_capacity_exceeded'
  | 'replay_checkpoint_invalid'
  | 'replay_checkpoint_unavailable'
  | 'journal_integrity_failed'
  | 'journal_unavailable'

export interface ReplayScopeIssue {
  readonly scopeId: string
  readonly code: ReplayIssueCode
  readonly reason: string
  readonly retryable: boolean
  readonly clearableByReconciliation: boolean
}

export interface SessionReplayReport {
  readonly sessionId: string
  readonly scopeId: string
  readonly fromSeq: number
  readonly toSeq: number
  readonly headSeq?: number
  readonly reads: number
  readonly projectedEvents: number
  readonly persistedEvents: number
  readonly duplicateEvents: number
  readonly issue?: ReplayScopeIssue
}

export interface OutboxReplayReport {
  readonly id: string
  readonly scopeId: string
  readonly status: 'delivered' | 'duplicate' | 'retry' | 'unresolved' | 'unbound' | 'deferred'
  readonly acknowledged: boolean
  readonly issue?: ReplayScopeIssue
}

export interface ReconciliationReport {
  readonly scanned: boolean
  readonly complete: boolean
  readonly applied: boolean
  readonly dueUpserts: number
  readonly dueRemoved: number
  readonly newTriggers: number
  readonly promptRefresh: boolean
  readonly proven: boolean
  readonly frontier: string
  readonly error?: string
}

export interface StartupReplayReport {
  readonly workspaceId: string
  readonly integrity: 'ok' | 'failed' | 'unavailable'
  readonly journalPosition: number
  readonly reads: number
  readonly reconstructedEventIds: readonly string[]
  readonly duplicateEvents: number
  readonly sessions: readonly SessionReplayReport[]
  readonly outbox: readonly OutboxReplayReport[]
  readonly reconciliation: ReconciliationReport
  readonly issues: readonly ReplayScopeIssue[]
  readonly saved: boolean
  readonly durationMs: number
  readonly error?: string
}

export type ReplayGateDecision =
  | { readonly allowed: true; readonly verdict: 'ALLOW' }
  | {
      readonly allowed: false
      readonly verdict: 'PENDING' | 'DENY'
      readonly scopeId: string
      readonly code: ReplayIssueCode
      readonly reason: string
      readonly retryable: boolean
    }

export interface DshSessionReplayOptions {
  readonly workspaceId: string
  readonly journal: ReplayJournalReader
  readonly project: DshSessionEventProjector
  readonly snapshots?: DshSessionSnapshotReader
  readonly storage?: ReplayCheckpointStore
  readonly applyEvent?: ReplayEventSink
  readonly deliverOutbox?: OutboxDeliverer
  readonly reconciliation?: WorkspaceReconciliationPort
  /** Enables HMAC integrity over persisted replay checkpoints (at least 32 bytes). */
  readonly checkpointKey?: Buffer
  readonly now?: () => number
  readonly maxEventsPerRead?: number
  readonly maxReadsPerSession?: number
  readonly maxScopes?: number
  readonly maxDueRows?: number
  readonly maxTriggerSeeds?: number
  readonly maxOutboxItems?: number
}

export function replayScopeId(sessionId: string): string {
  return `session:${sessionId}`
}

/**
 * Watermark key for per-producer/epoch sequence state. Aggregate area watermarks cannot prove
 * which producer advanced them when two producers/epochs share a session area. Host integration
 * records progress under this key through the injected journal's watermark API; when the key is
 * absent, area watermarks are trusted only when no competing producer/epoch event could have
 * advanced them.
 */
export function producerWatermarkKey(producerId: string, producerEpoch: number): string {
  return `${PRODUCER_WATERMARK_PREFIX}${JSON.stringify([producerId, producerEpoch])}`
}

class ReplayIntegrityError extends Error {
  override readonly name = 'ReplayIntegrityError'
}

interface JournalSnapshot {
  readonly records: readonly JournalRecord[]
  readonly watermarks: Readonly<Record<string, AreaWatermarks>>
  readonly producerWatermarks: Readonly<Record<string, AreaWatermarks>>
  readonly producerMaxSequence: ReadonlyMap<string, number>
  readonly outbox: readonly OutboxEntry[]
  readonly journalPosition: number
  readonly eventById: ReadonlyMap<string, WorkflowEvent>
  readonly eventByProducerSequence: ReadonlyMap<string, WorkflowEvent>
  readonly maxProducerEpoch: ReadonlyMap<string, number>
  readonly outboxOverflow: boolean
}

interface LiveEventIndex {
  readonly byId: Map<string, WorkflowEvent>
  readonly byProducerSeq: Map<string, WorkflowEvent>
}

interface ReplaySessionOutcome {
  readonly cursor: ReplaySessionCursor
  readonly reads: number
  readonly headSeq: number | undefined
  readonly projectedEvents: number
  readonly persistedEvents: number
  readonly duplicateEvents: number
  readonly issue: ReplayScopeIssue | undefined
}

interface NormalizedApplyResult {
  readonly status: 'persisted' | 'duplicate' | 'retry' | 'unresolved'
  readonly reason?: string
}

interface NormalizedOutboxResult {
  readonly status: 'delivered' | 'duplicate' | 'retry' | 'unresolved'
  readonly reason?: string
}

/**
 * Cold-start coordinator for one workspace. Call `start()` from a background worker job (never a
 * DSH handler), then consult `checkProtected(scopeId)` from the prepared-decision path.
 */
export class DshSessionReplay {
  private readonly workspaceId: string
  private readonly journal: ReplayJournalReader
  private readonly project: DshSessionEventProjector
  private readonly snapshots: DshSessionSnapshotReader | undefined
  private readonly storage: ReplayCheckpointStore | undefined
  private readonly applyEvent: ReplayEventSink | undefined
  private readonly deliverOutbox: OutboxDeliverer | undefined
  private readonly reconciliation: WorkspaceReconciliationPort | undefined
  private readonly checkpointKey: Buffer | undefined
  private readonly now: () => number
  private readonly maxEventsPerRead: number
  private readonly maxReadsPerSession: number
  private readonly maxScopes: number
  private readonly maxDueRows: number
  private readonly maxTriggerSeeds: number
  private readonly maxOutboxItems: number
  private readonly cursors = new Map<string, ReplaySessionCursor>()
  /** Hints over maxScopes for the current pass; never persisted until they fit. */
  private excessSessionHints = new Map<string, ReplaySessionHint>()
  private readonly due = new Map<string, StoredDueReconciliationRow>()
  private readonly triggers = new Map<string, StoredTriggerSeed>()
  private promptRefreshedFrontier: string | undefined
  private promptRefreshedAt: number | undefined
  private scopeIssues = new Map<string, ReplayScopeIssue[]>()
  private globalIssues: ReplayScopeIssue[] = []
  private capacityBlock: ReplayScopeIssue | undefined
  private loaded = false
  private started = false
  private pendingStarts = 0
  private startQueue: Promise<void> = Promise.resolve()
  private dirty = false
  private lastSaveError: string | undefined

  constructor(options: DshSessionReplayOptions) {
    if (!isBoundedText(options.workspaceId)) {
      throw new RangeError('workspaceId must be a non-empty bounded string')
    }
    if (
      typeof options.journal !== 'object' ||
      options.journal === null ||
      typeof options.journal.records !== 'function' ||
      typeof options.journal.watermarks !== 'function'
    ) {
      throw new TypeError('journal reader must provide records() and watermarks()')
    }
    if (typeof options.project !== 'function') {
      throw new TypeError('project must be a DSH session event projector function')
    }
    if (
      options.checkpointKey !== undefined &&
      (!Buffer.isBuffer(options.checkpointKey) || options.checkpointKey.length < 32)
    ) {
      throw new TypeError('checkpointKey must be a Buffer of at least 32 bytes')
    }
    this.workspaceId = options.workspaceId
    this.journal = options.journal
    this.project = options.project
    this.snapshots = options.snapshots
    this.storage = options.storage
    this.applyEvent = options.applyEvent
    this.deliverOutbox = options.deliverOutbox
    this.reconciliation = options.reconciliation
    this.checkpointKey =
      options.checkpointKey === undefined ? undefined : Buffer.from(options.checkpointKey)
    this.now = options.now ?? (() => Date.now())
    this.maxEventsPerRead = positiveIntegerOption(
      options.maxEventsPerRead,
      DEFAULT_REPLAY_MAX_EVENTS_PER_READ,
      'maxEventsPerRead',
    )
    this.maxReadsPerSession = positiveIntegerOption(
      options.maxReadsPerSession,
      DEFAULT_REPLAY_MAX_READS_PER_SESSION,
      'maxReadsPerSession',
    )
    this.maxScopes = positiveIntegerOption(
      options.maxScopes,
      DEFAULT_REPLAY_MAX_SCOPES,
      'maxScopes',
    )
    this.maxDueRows = positiveIntegerOption(
      options.maxDueRows,
      DEFAULT_REPLAY_MAX_DUE_ROWS,
      'maxDueRows',
    )
    this.maxTriggerSeeds = positiveIntegerOption(
      options.maxTriggerSeeds,
      DEFAULT_REPLAY_MAX_TRIGGER_SEEDS,
      'maxTriggerSeeds',
    )
    this.maxOutboxItems = positiveIntegerOption(
      options.maxOutboxItems,
      DEFAULT_REPLAY_MAX_OUTBOX_ITEMS,
      'maxOutboxItems',
    )
  }

  /**
   * Runs one bounded startup pass: validates journal/outbox/checkpoint, replays registered
   * sessions from their saved cursors, delivers pending outbox items, runs one coalesced
   * workspace due/trigger/prompt reconciliation, and publishes scope gate decisions.
   */
  async start(hints: readonly ReplaySessionHint[] = []): Promise<StartupReplayReport> {
    // Revoke readiness synchronously before the first await: a repeated or concurrent start
    // must not let protected authority read an ALLOW from an earlier pass while reloading.
    this.pendingStarts += 1
    this.started = false
    const run = this.startQueue.then(() => this.runStart(hints))
    this.startQueue = run.then(
      () => undefined,
      () => undefined,
    )
    try {
      return await run
    } finally {
      this.pendingStarts -= 1
    }
  }

  private async runStart(hints: readonly ReplaySessionHint[]): Promise<StartupReplayReport> {
    const startedAt = this.now()
    this.started = false
    // Capacity/overflow blocks stay sticky across failed, partial or unsaved passes; only a
    // complete successful reconciliation plus durable save may clear them below.
    this.globalIssues = this.capacityBlock === undefined ? [] : [this.capacityBlock]
    this.scopeIssues = new Map()
    this.excessSessionHints = new Map()
    this.lastSaveError = undefined

    if (!this.loaded) {
      const loadedState = await this.loadState()
      if (!loadedState.ok) {
        this.started = true
        this.addGlobalIssue({
          scopeId: '*',
          code: loadedState.code,
          reason: loadedState.reason,
          retryable: loadedState.retryable,
          clearableByReconciliation: false,
        })
        return this.baseReport(startedAt, loadedState.retryable ? 'unavailable' : 'failed', 0, {})
      }
      this.loaded = true
    }

    this.mergeHints(hints)
    if (this.cursors.size > this.maxScopes) {
      this.markCapacityBlocked(`replay scopes exceed the ${this.maxScopes} limit`)
      // Never write an oversized cursor set; fail closed without touching the checkpoint.
      this.started = true
      return this.baseReport(startedAt, 'ok', 0, {
        saved: false,
        error: `replay cursors exceed the ${this.maxScopes} limit; checkpoint not written`,
      })
    }
    if (this.excessSessionHints.size > 0) {
      this.markCapacityBlocked(`replay scopes exceed the ${this.maxScopes} limit`)
      // this.cursors remains the last valid bounded set; excess hints stay uncommitted.
      const saved = await this.saveState()
      const saveError = this.lastSaveError
      this.started = true
      return this.baseReport(startedAt, 'ok', 0, {
        saved,
        ...(saveError === undefined ? {} : { error: saveError }),
      })
    }

    let snapshot: JournalSnapshot
    try {
      snapshot = await this.readJournalSnapshot()
    } catch (error) {
      const failed =
        error instanceof ReplayIntegrityError || error instanceof JournalCorruptionError
      this.addGlobalIssue({
        scopeId: '*',
        code: failed ? 'journal_integrity_failed' : 'journal_unavailable',
        reason: errorText(error),
        retryable: !failed,
        clearableByReconciliation: false,
      })
      this.started = true
      return this.baseReport(startedAt, failed ? 'failed' : 'unavailable', 0, {})
    }
    if (snapshot.outboxOverflow) {
      this.markCapacityBlocked(`pending outbox exceeds the ${this.maxOutboxItems} item limit`)
      const saved = await this.saveState()
      const saveError = this.lastSaveError
      this.started = true
      return this.baseReport(startedAt, 'ok', snapshot.journalPosition, {
        saved,
        ...(saveError === undefined ? {} : { error: saveError }),
      })
    }

    const live: LiveEventIndex = {
      byId: new Map(snapshot.eventById),
      byProducerSeq: new Map(snapshot.eventByProducerSequence),
    }

    const reconstructedEventIds: string[] = []
    let duplicateEvents = 0
    let totalReads = 0
    const sessionReports: SessionReplayReport[] = []
    for (const cursor of this.sortedCursors()) {
      const mismatch = cursorJournalMismatch(cursor, snapshot)
      if (mismatch !== undefined) {
        const issue: ReplayScopeIssue = {
          scopeId: cursor.scopeId,
          code: 'replay_cursor_mismatch',
          reason: mismatch,
          retryable: false,
          clearableByReconciliation: false,
        }
        this.addIssue(issue)
        sessionReports.push({
          sessionId: cursor.sessionId,
          scopeId: cursor.scopeId,
          fromSeq: cursor.nextSessionSeq,
          toSeq: cursor.nextSessionSeq,
          reads: 0,
          projectedEvents: 0,
          persistedEvents: 0,
          duplicateEvents: 0,
          issue,
        })
        continue
      }
      if (this.snapshots === undefined) {
        const issue: ReplayScopeIssue = {
          scopeId: cursor.scopeId,
          code: 'replay_fallback_reconciliation',
          reason: 'no DSH session snapshot reader; workspace reconciliation proof required',
          retryable: true,
          clearableByReconciliation: true,
        }
        this.addIssue(issue)
        sessionReports.push({
          sessionId: cursor.sessionId,
          scopeId: cursor.scopeId,
          fromSeq: cursor.nextSessionSeq,
          toSeq: cursor.nextSessionSeq,
          reads: 0,
          projectedEvents: 0,
          persistedEvents: 0,
          duplicateEvents: 0,
          issue,
        })
        continue
      }
      const outcome = await this.replaySession(cursor, this.snapshots, live, reconstructedEventIds)
      totalReads += outcome.reads
      duplicateEvents += outcome.duplicateEvents
      if (outcome.issue !== undefined) this.addIssue(outcome.issue)
      if (!sameCursor(cursor, outcome.cursor)) {
        this.cursors.set(cursor.sessionId, outcome.cursor)
        this.dirty = true
      }
      sessionReports.push({
        sessionId: cursor.sessionId,
        scopeId: cursor.scopeId,
        fromSeq: cursor.nextSessionSeq,
        toSeq: outcome.cursor.nextSessionSeq,
        ...(outcome.headSeq === undefined ? {} : { headSeq: outcome.headSeq }),
        reads: outcome.reads,
        projectedEvents: outcome.projectedEvents,
        persistedEvents: outcome.persistedEvents,
        duplicateEvents: outcome.duplicateEvents,
        ...(outcome.issue === undefined ? {} : { issue: outcome.issue }),
      })
    }

    const outboxOutcome = await this.replayOutbox(snapshot)
    const liveProducerMaxSequence = new Map<string, number>()
    const areaProducerMinSequence = new Map<string, Map<string, number>>()
    const producerScopes = new Map<string, Set<string>>()
    const cursorScopesBySession = new Map<string, Set<string>>()
    for (const cursor of this.cursors.values()) {
      let scopes = cursorScopesBySession.get(cursor.sessionId)
      if (scopes === undefined) {
        scopes = new Set()
        cursorScopesBySession.set(cursor.sessionId, scopes)
      }
      scopes.add(cursor.scopeId)
    }
    const scopesForArea = (area: string): readonly string[] => {
      const scopes = new Set<string>()
      scopes.add(scopeIdFromArea(area, this.workspaceId))
      const prefix = `${this.workspaceId}::`
      if (area.startsWith(prefix)) {
        const sessionId = area.slice(prefix.length)
        for (const scopeId of cursorScopesBySession.get(sessionId) ?? []) scopes.add(scopeId)
      }
      return [...scopes]
    }
    for (const cursor of this.cursors.values()) {
      const producerKey = producerWatermarkKey(cursor.producerId, cursor.producerEpoch)
      let scopes = producerScopes.get(producerKey)
      if (scopes === undefined) {
        scopes = new Set()
        producerScopes.set(producerKey, scopes)
      }
      for (const scopeId of scopesForArea(`${this.workspaceId}::${cursor.sessionId}`)) {
        scopes.add(scopeId)
      }
      scopes.add(cursor.scopeId)
    }
    for (const event of live.byId.values()) {
      const area = eventArea(event)
      const producerKey = producerWatermarkKey(event.producerId, event.producerEpoch)
      liveProducerMaxSequence.set(
        producerKey,
        Math.max(liveProducerMaxSequence.get(producerKey) ?? 0, event.sequence),
      )
      let scopes = producerScopes.get(producerKey)
      if (scopes === undefined) {
        scopes = new Set()
        producerScopes.set(producerKey, scopes)
      }
      for (const scopeId of scopesForArea(area)) scopes.add(scopeId)
      let producers = areaProducerMinSequence.get(area)
      if (producers === undefined) {
        producers = new Map()
        areaProducerMinSequence.set(area, producers)
      }
      const known = producers.get(producerKey)
      if (known === undefined || event.sequence < known) {
        producers.set(producerKey, event.sequence)
      }
    }
    const currentMarks = this.currentWatermarks(snapshot, liveProducerMaxSequence)
    const frontierWatermarks: Readonly<Record<string, AreaWatermarks>> = {
      ...currentMarks.area,
      ...currentMarks.producer,
    }
    for (const [area, marks] of Object.entries(currentMarks.area)) {
      if (marks.observedSequence > marks.persistedSequence) {
        for (const scopeId of scopesForArea(area)) {
          this.addIssue({
            scopeId,
            code: 'replay_watermark_gap',
            reason: `observed sequence ${marks.observedSequence} exceeds persisted ${marks.persistedSequence} for ${area}`,
            retryable: true,
            clearableByReconciliation: true,
          })
        }
      }
    }
    for (const [key, marks] of Object.entries(currentMarks.producer)) {
      if (marks.observedSequence <= marks.persistedSequence) continue
      const scopes = producerScopes.get(key)
      const targets = scopes === undefined || scopes.size === 0 ? ['*'] : [...scopes]
      for (const scopeId of targets) {
        this.addIssue({
          scopeId,
          code: 'replay_watermark_gap',
          reason: `producer watermark observed sequence ${marks.observedSequence} exceeds persisted ${marks.persistedSequence} for ${key}`,
          retryable: true,
          clearableByReconciliation: true,
        })
      }
    }
    const unsettledMandatory = new Map<
      string,
      {
        readonly eventId: string
        readonly sequence: number
        readonly area: string
        readonly applied: number
        readonly settled: number
      }
    >()
    for (const event of live.byId.values()) {
      if (event.mandatory !== true) continue
      const area = eventArea(event)
      const producerKey = producerWatermarkKey(event.producerId, event.producerEpoch)
      const producerMarks = currentMarks.producer[producerKey]
      const areaMarks = currentMarks.area[area] ?? snapshot.watermarks[area]
      let applied = 0
      let settled = 0
      let confirmed = false
      if (producerMarks !== undefined) {
        applied = producerMarks.appliedSequence
        settled = producerMarks.settledSequence
        confirmed = applied >= event.sequence && settled >= event.sequence
      } else if (areaMarks !== undefined) {
        applied = areaMarks.appliedSequence
        settled = areaMarks.settledSequence
        confirmed =
          applied >= event.sequence &&
          settled >= event.sequence &&
          aggregateAreaConfirms(areaProducerMinSequence.get(area), producerKey, settled)
      }
      if (confirmed) continue
      for (const scopeId of scopesForArea(area)) {
        const existing = unsettledMandatory.get(scopeId)
        if (existing === undefined || event.sequence > existing.sequence) {
          unsettledMandatory.set(scopeId, {
            eventId: event.eventId,
            sequence: event.sequence,
            area,
            applied,
            settled,
          })
        }
      }
    }
    for (const [scopeId, pending] of unsettledMandatory) {
      this.addIssue({
        scopeId,
        code: 'replay_unsettled_mandatory',
        reason: `mandatory event ${pending.eventId} (${pending.area}#${pending.sequence}) is not applied and settled for its producer/epoch (applied ${pending.applied}, settled ${pending.settled})`,
        retryable: true,
        clearableByReconciliation: false,
      })
    }
    const frontier = this.computeFrontier(
      snapshot,
      reconstructedEventIds.length,
      frontierWatermarks,
    )
    const replayIssue =
      sessionReports.some((session) => session.issue !== undefined) ||
      [...this.scopeIssues.values()].some((issues) =>
        issues.some((issue) => issue.code === 'replay_watermark_gap'),
      )
    const reason: WorkspaceReconciliationScanInput['reason'] =
      this.snapshots === undefined ? 'fallback' : replayIssue ? 'replay-gap' : 'startup'

    let reconciliation: ReconciliationReport = {
      scanned: false,
      complete: false,
      applied: false,
      dueUpserts: 0,
      dueRemoved: 0,
      newTriggers: 0,
      promptRefresh: false,
      proven: false,
      frontier,
    }
    let reconciliationProven = false
    if (this.reconciliation !== undefined) {
      const result = await this.runReconciliation(
        frontier,
        snapshot,
        sessionReports,
        outboxOutcome.pendingIds,
        reason,
      )
      reconciliation = result.report
      reconciliationProven = result.proven
    }

    const previousCapacityBlock = this.capacityBlock
    const recoveryCandidate =
      previousCapacityBlock !== undefined &&
      reconciliationProven &&
      reconciliation.complete === true
    if (recoveryCandidate) {
      // Clear in memory for the durable write; restore if the write fails.
      this.capacityBlock = undefined
      this.dirty = true
    }
    let saved = true
    if (this.dirty) {
      saved = await this.saveState()
      if (!saved) reconciliationProven = false
    }
    const saveError = this.lastSaveError
    if (!saved) reconciliation = { ...reconciliation, proven: false }
    if (recoveryCandidate) {
      if (saved) {
        this.globalIssues = this.globalIssues.filter(
          (issue) => issue.code !== 'replay_capacity_exceeded',
        )
      } else {
        this.capacityBlock = previousCapacityBlock
        this.dirty = true
      }
    }
    if (reconciliationProven) this.clearClearableIssues()
    this.started = true
    return this.baseReport(startedAt, 'ok', snapshot.journalPosition, {
      reads: totalReads,
      reconstructedEventIds,
      duplicateEvents,
      sessions: sessionReports,
      outbox: outboxOutcome.reports,
      reconciliation,
      issues: this.currentIssues(),
      saved,
      ...(saveError === undefined ? {} : { error: saveError }),
    })
  }

  /**
   * Fail-closed gate for protected authority of one scope. Scope `*` asks for all scopes.
   * Pending replay/reconciliation yields PENDING; gaps, conflicts and damaged state yield DENY.
   */
  checkProtected(scopeId: string): ReplayGateDecision {
    if (!isBoundedText(scopeId)) {
      return Object.freeze({
        allowed: false,
        verdict: 'DENY',
        scopeId: '*',
        code: 'replay_scope_invalid',
        reason: 'replay scope id is invalid',
        retryable: false,
      })
    }
    if (!this.started || this.pendingStarts > 0) {
      return blockedDecision(scopeId, {
        scopeId,
        code: 'replay_not_ready',
        reason: 'replay state has not completed a startup pass',
        retryable: true,
        clearableByReconciliation: false,
      })
    }
    const candidates: ReplayScopeIssue[] = [...this.globalIssues]
    if (scopeId === '*') {
      for (const issues of this.scopeIssues.values()) candidates.push(...issues)
    } else {
      candidates.push(...(this.scopeIssues.get('*') ?? []))
      candidates.push(...(this.scopeIssues.get(scopeId) ?? []))
    }
    if (candidates.length === 0) {
      return Object.freeze({ allowed: true, verdict: 'ALLOW' })
    }
    const sorted = [...candidates].sort(
      (left, right) =>
        Number(left.retryable) - Number(right.retryable) ||
        (left.code < right.code ? -1 : left.code > right.code ? 1 : 0),
    )
    const chosen = sorted[0]
    if (chosen === undefined) return Object.freeze({ allowed: true, verdict: 'ALLOW' })
    return blockedDecision(scopeId, chosen)
  }

  private async replaySession(
    cursor: ReplaySessionCursor,
    snapshots: DshSessionSnapshotReader,
    live: LiveEventIndex,
    reconstructedEventIds: string[],
  ): Promise<ReplaySessionOutcome> {
    let nextSessionSeq = cursor.nextSessionSeq
    let persistedSequence = cursor.persistedSequence
    let lastEventId = cursor.lastEventId
    let reads = 0
    let projectedEvents = 0
    let persistedEvents = 0
    let duplicateEvents = 0
    let headSeq: number | undefined
    let issue: ReplayScopeIssue | undefined
    let stopped = false

    const makeIssue = (
      code: ReplayIssueCode,
      reason: string,
      retryable: boolean,
      clearableByReconciliation: boolean,
    ): ReplayScopeIssue => ({
      scopeId: cursor.scopeId,
      code,
      reason,
      retryable,
      clearableByReconciliation,
    })

    while (!stopped && reads < this.maxReadsPerSession) {
      const fromSeq = nextSessionSeq
      const toSeqExclusive = fromSeq + this.maxEventsPerRead
      reads += 1
      let rawRange: unknown
      try {
        rawRange = await snapshots.readRange({
          workspaceId: this.workspaceId,
          sessionId: cursor.sessionId,
          fromSeq,
          toSeqExclusive,
          maxEvents: this.maxEventsPerRead,
        })
      } catch (error) {
        issue = makeIssue('replay_reader_unavailable', errorText(error), true, true)
        break
      }
      const range = validateSessionRange(rawRange, fromSeq, toSeqExclusive, this.maxEventsPerRead)
      if (!range.ok) {
        issue = makeIssue('replay_range_invalid', range.reason, false, false)
        break
      }
      if (range.headSeq < fromSeq) {
        issue = makeIssue(
          'replay_gap',
          `DSH session head ${range.headSeq} is behind replay cursor ${fromSeq}`,
          false,
          true,
        )
        break
      }
      if (headSeq !== undefined && range.headSeq < headSeq) {
        issue = makeIssue(
          'replay_range_invalid',
          'DSH session head regressed between bounded reads',
          false,
          false,
        )
        break
      }
      headSeq = range.headSeq
      if (range.events.length === 0) {
        if (nextSessionSeq < headSeq) {
          issue = makeIssue(
            'replay_gap',
            `DSH session head ${headSeq} has no events in range [${fromSeq}, ${toSeqExclusive})`,
            false,
            true,
          )
        }
        break
      }
      let expected = fromSeq
      for (const dshEvent of range.events) {
        if (dshEvent.seq !== expected) {
          issue = makeIssue(
            'replay_gap',
            `DSH session sequence gap: expected ${expected}, received ${dshEvent.seq}`,
            false,
            true,
          )
          break
        }
        let draftsRaw: unknown
        try {
          draftsRaw = this.project(dshEvent, {
            workspaceId: this.workspaceId,
            sessionId: cursor.sessionId,
            scopeId: cursor.scopeId,
          })
        } catch (error) {
          issue = makeIssue('replay_projection_invalid', errorText(error), false, true)
          stopped = true
          break
        }
        if (!Array.isArray(draftsRaw) || draftsRaw.length > MAX_DRAFTS_PER_SESSION_EVENT) {
          issue = makeIssue(
            'replay_projection_invalid',
            `projector returned an invalid draft list for DSH seq ${dshEvent.seq}`,
            false,
            true,
          )
          stopped = true
          break
        }
        let handled = true
        const eventStartPersistedSequence = persistedSequence
        const eventStartLastEventId = lastEventId
        for (const draftRaw of draftsRaw) {
          const draft = normalizeDraft(draftRaw)
          if (draft === undefined) {
            issue = makeIssue(
              'replay_projection_invalid',
              `invalid replay draft for DSH seq ${dshEvent.seq}`,
              false,
              true,
            )
            stopped = true
            handled = false
            break
          }
          projectedEvents += 1
          const event = buildReplayEvent(
            this.workspaceId,
            cursor,
            draft,
            dshEvent,
            persistedSequence + 1,
          )
          if (event === undefined) {
            issue = makeIssue(
              'replay_projection_invalid',
              `draft for DSH seq ${dshEvent.seq} is not a compact workflow event`,
              false,
              true,
            )
            stopped = true
            handled = false
            break
          }
          const existingById = live.byId.get(event.eventId)
          if (existingById !== undefined) {
            if (canonicalJson(existingById) !== canonicalJson(event)) {
              issue = makeIssue(
                'replay_event_conflict',
                `event ${event.eventId} conflicts with durable journal content`,
                false,
                false,
              )
              stopped = true
              handled = false
              break
            }
            duplicateEvents += 1
            persistedSequence = event.sequence
            lastEventId = event.eventId
            continue
          }
          const sequenceKey = producerSequenceKey(event)
          const existingBySequence = live.byProducerSeq.get(sequenceKey)
          if (existingBySequence !== undefined) {
            issue = makeIssue(
              'replay_event_conflict',
              `producer sequence ${event.sequence} is already used by ${existingBySequence.eventId}`,
              false,
              false,
            )
            stopped = true
            handled = false
            break
          }
          if (this.applyEvent === undefined) {
            issue = makeIssue('replay_apply_retry', 'no durable replay sink is wired', true, true)
            stopped = true
            handled = false
            break
          }
          let outcomeRaw: unknown
          try {
            outcomeRaw = await this.applyEvent(event)
          } catch (error) {
            outcomeRaw = { status: 'retry', reason: errorText(error) }
          }
          const outcome = normalizeApplyResult(outcomeRaw)
          if (outcome.status === 'persisted' || outcome.status === 'duplicate') {
            live.byId.set(event.eventId, event)
            live.byProducerSeq.set(sequenceKey, event)
            persistedSequence = event.sequence
            lastEventId = event.eventId
            if (outcome.status === 'persisted') {
              persistedEvents += 1
              reconstructedEventIds.push(event.eventId)
            } else {
              duplicateEvents += 1
            }
            continue
          }
          if (outcome.status === 'retry') {
            issue = makeIssue(
              'replay_apply_retry',
              outcome.reason ?? 'durable replay sink requested retry',
              true,
              true,
            )
          } else {
            issue = makeIssue(
              'replay_apply_unresolved',
              outcome.reason ?? 'durable replay sink reported unresolved',
              false,
              false,
            )
          }
          stopped = true
          handled = false
          break
        }
        if (!handled) {
          // Drafts of one DSH event share a single cursor advance: a partial draft must never
          // leave a saved cursor ahead of retry, which would rebuild the first draft at a new
          // sequence and collide permanently with the already durable one.
          persistedSequence = eventStartPersistedSequence
          lastEventId = eventStartLastEventId
          break
        }
        nextSessionSeq = dshEvent.seq + 1
        expected += 1
      }
      if (issue !== undefined || stopped) break
      if (headSeq !== undefined && nextSessionSeq >= headSeq) break
    }

    if (issue === undefined && headSeq !== undefined && nextSessionSeq < headSeq) {
      issue = makeIssue(
        'replay_pending',
        `bounded replay reached DSH seq ${nextSessionSeq} of ${headSeq}`,
        true,
        true,
      )
    }
    const nextCursor: ReplaySessionCursor = {
      sessionId: cursor.sessionId,
      scopeId: cursor.scopeId,
      producerId: cursor.producerId,
      producerEpoch: cursor.producerEpoch,
      nextSessionSeq,
      persistedSequence,
      ...(lastEventId === undefined ? {} : { lastEventId }),
    }
    return {
      cursor: nextCursor,
      reads,
      headSeq,
      projectedEvents,
      persistedEvents,
      duplicateEvents,
      issue,
    }
  }

  private async replayOutbox(
    snapshot: JournalSnapshot,
  ): Promise<{ reports: OutboxReplayReport[]; pendingIds: string[] }> {
    const reports: OutboxReplayReport[] = []
    const pendingIds: string[] = []
    const entries = [...snapshot.outbox].sort((left, right) =>
      left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
    )
    for (const entry of entries) {
      const scopeId = outboxScopeId(entry)
      if (this.deliverOutbox === undefined) {
        const issue: ReplayScopeIssue = {
          scopeId,
          code: 'replay_outbox_pending',
          reason: `outbox item ${entry.id} has no injected deliverer`,
          retryable: true,
          clearableByReconciliation: false,
        }
        this.addIssue(issue)
        pendingIds.push(entry.id)
        reports.push({
          id: entry.id,
          scopeId,
          status: scopeId === '*' ? 'unbound' : 'deferred',
          acknowledged: false,
          issue,
        })
        continue
      }
      let resultRaw: unknown
      try {
        resultRaw = await this.deliverOutbox(entry)
      } catch (error) {
        resultRaw = { status: 'retry', reason: errorText(error) }
      }
      const result = normalizeOutboxResult(resultRaw)
      if (result.status === 'delivered' || result.status === 'duplicate') {
        let acknowledged = true
        let ackError: string | undefined
        if (this.journal.ackOutbox !== undefined) {
          try {
            await this.journal.ackOutbox(entry.id)
          } catch (error) {
            acknowledged = false
            ackError = errorText(error)
          }
        }
        if (acknowledged) {
          reports.push({ id: entry.id, scopeId, status: result.status, acknowledged: true })
          continue
        }
        const issue: ReplayScopeIssue = {
          scopeId,
          code: 'replay_outbox_pending',
          reason: ackError ?? `outbox item ${entry.id} was not acknowledged`,
          retryable: true,
          clearableByReconciliation: false,
        }
        this.addIssue(issue)
        pendingIds.push(entry.id)
        reports.push({
          id: entry.id,
          scopeId,
          status: result.status,
          acknowledged: false,
          issue,
        })
        continue
      }
      const unresolved = result.status === 'unresolved'
      const issue: ReplayScopeIssue = {
        scopeId,
        code: unresolved ? 'replay_outbox_unresolved' : 'replay_outbox_pending',
        reason:
          result.reason ??
          (unresolved ? `outbox item ${entry.id} is unresolved` : `outbox item ${entry.id} retry`),
        retryable: !unresolved,
        clearableByReconciliation: false,
      }
      this.addIssue(issue)
      pendingIds.push(entry.id)
      reports.push({
        id: entry.id,
        scopeId,
        status: unresolved ? 'unresolved' : 'retry',
        acknowledged: false,
        issue,
      })
    }
    return { reports, pendingIds }
  }

  private async runReconciliation(
    computedFrontier: string,
    snapshot: JournalSnapshot,
    sessionReports: readonly SessionReplayReport[],
    pendingOutboxIds: readonly string[],
    reason: WorkspaceReconciliationScanInput['reason'],
  ): Promise<{ report: ReconciliationReport; proven: boolean }> {
    const port = this.reconciliation
    if (port === undefined) {
      return {
        report: {
          scanned: false,
          complete: false,
          applied: false,
          dueUpserts: 0,
          dueRemoved: 0,
          newTriggers: 0,
          promptRefresh: false,
          proven: false,
          frontier: computedFrontier,
        },
        proven: false,
      }
    }
    const base = {
      scanned: true,
      complete: false,
      applied: false,
      dueUpserts: 0,
      dueRemoved: 0,
      newTriggers: 0,
      promptRefresh: false,
      proven: false,
      frontier: computedFrontier,
    }
    const blockCapacity = (
      error: string,
      complete = false,
      frontier = computedFrontier,
    ): { report: ReconciliationReport; proven: false } => {
      this.markCapacityBlocked(error)
      return {
        report: { ...base, complete, frontier, error },
        proven: false,
      }
    }
    let factsRaw: unknown
    try {
      factsRaw = await port.scan({
        workspaceId: this.workspaceId,
        frontier: computedFrontier,
        journalPosition: snapshot.journalPosition,
        sessionCount: sessionReports.length,
        pendingOutboxIds: [...pendingOutboxIds],
        reason,
      })
    } catch (error) {
      return { report: { ...base, error: errorText(error) }, proven: false }
    }
    const facts = normalizeReconciliationFacts(factsRaw, this.maxDueRows, this.maxTriggerSeeds)
    if (!facts.ok) {
      return blockCapacity(facts.reason)
    }
    const fact = facts.value
    const complete = fact.complete === true
    const effectiveFrontier = fact.frontier ?? computedFrontier
    const now = this.now()
    const dueUpserts: StoredDueReconciliationRow[] = []
    const seenDue = new Set<string>()
    for (const row of fact.due ?? []) {
      seenDue.add(row.key)
      const existing = this.due.get(row.key)
      if (existing === undefined || existing.fingerprint !== row.fingerprint) {
        dueUpserts.push({
          key: row.key,
          fingerprint: row.fingerprint,
          since: now,
          sessions: row.sessionId === undefined ? [] : [row.sessionId],
        })
      } else if (row.sessionId !== undefined && !existing.sessions.includes(row.sessionId)) {
        dueUpserts.push({
          ...existing,
          sessions: [...existing.sessions, row.sessionId].sort(),
        })
      }
    }
    // Incomplete scans are additive: a row missing from a partial scan is not an obligation to remove.
    const dueRemovedKeys = complete
      ? [...this.due.keys()].filter((key) => !seenDue.has(key)).sort()
      : []
    const newTriggers: TriggerSeedFact[] = []
    // Trigger identities are append-only, so a partial scan can never drop a seeded obligation.
    for (const seed of fact.triggerSeeds ?? []) {
      const existing = this.triggers.get(seed.key)
      if (existing === undefined) {
        newTriggers.push(seed)
        continue
      }
      if (
        existing.fingerprint !== undefined &&
        seed.fingerprint !== undefined &&
        existing.fingerprint !== seed.fingerprint
      ) {
        return {
          report: {
            ...base,
            complete: fact.complete,
            frontier: effectiveFrontier,
            error: `trigger seed ${seed.key} changed its fingerprint`,
          },
          proven: false,
        }
      }
    }
    if (newTriggers.length > this.maxTriggerSeeds) {
      return blockCapacity(
        `trigger seeds exceed the ${this.maxTriggerSeeds} entry limit`,
        complete,
        effectiveFrontier,
      )
    }
    if (!complete && this.triggers.size + newTriggers.length > this.maxTriggerSeeds) {
      return blockCapacity(
        'incomplete reconciliation cannot evict existing trigger obligations',
        complete,
        effectiveFrontier,
      )
    }
    // Bound the persisted trigger cache before apply/persist so it always round-trips. Newly
    // planned seeds are all kept; the oldest existing entries are evicted deterministically.
    const keepExistingTriggers = Math.max(0, this.maxTriggerSeeds - newTriggers.length)
    const keptExistingTriggers = [...this.triggers.values()]
      .sort(
        (left, right) =>
          left.seededAt - right.seededAt ||
          (left.key < right.key ? -1 : left.key > right.key ? 1 : 0),
      )
      .slice(Math.max(0, this.triggers.size - keepExistingTriggers))
    const finalTriggerKeys = new Set(keptExistingTriggers.map((trigger) => trigger.key))
    for (const seed of newTriggers) finalTriggerKeys.add(seed.key)
    if (finalTriggerKeys.size > this.maxTriggerSeeds) {
      return blockCapacity(
        `trigger seeds exceed the ${this.maxTriggerSeeds} entry limit`,
        complete,
        effectiveFrontier,
      )
    }
    const finalDueKeys = new Set(
      [...this.due.keys()].filter((key) => !dueRemovedKeys.includes(key)),
    )
    for (const row of dueUpserts) finalDueKeys.add(row.key)
    if (finalDueKeys.size > this.maxDueRows) {
      return blockCapacity(
        `due obligations exceed the ${this.maxDueRows} row limit`,
        complete,
        effectiveFrontier,
      )
    }
    const promptRefresh =
      fact.promptRefresh === true && this.promptRefreshedFrontier !== effectiveFrontier
    const plan: WorkspaceReconciliationPlan = {
      workspaceId: this.workspaceId,
      frontier: effectiveFrontier,
      dueUpserts,
      dueRemovedKeys,
      newTriggers,
      promptRefresh,
    }
    const hasWork =
      dueUpserts.length > 0 || dueRemovedKeys.length > 0 || newTriggers.length > 0 || promptRefresh
    let applied = false
    if (hasWork) {
      try {
        const response = await port.apply(plan)
        if (response === false) throw new Error('reconciliation apply refused')
      } catch (error) {
        return {
          report: {
            ...base,
            complete: fact.complete,
            dueUpserts: dueUpserts.length,
            dueRemoved: dueRemovedKeys.length,
            newTriggers: newTriggers.length,
            promptRefresh,
            frontier: effectiveFrontier,
            error: errorText(error),
          },
          proven: false,
        }
      }
      for (const row of dueUpserts) this.due.set(row.key, row)
      for (const key of dueRemovedKeys) this.due.delete(key)
      for (const key of [...this.triggers.keys()]) {
        if (!finalTriggerKeys.has(key)) this.triggers.delete(key)
      }
      for (const seed of newTriggers) {
        this.triggers.set(seed.key, {
          key: seed.key,
          ...(seed.fingerprint === undefined ? {} : { fingerprint: seed.fingerprint }),
          seededAt: now,
        })
      }
      if (promptRefresh) {
        this.promptRefreshedFrontier = effectiveFrontier
        this.promptRefreshedAt = now
      }
      this.dirty = true
      applied = true
    }
    return {
      report: {
        scanned: true,
        complete,
        applied,
        dueUpserts: dueUpserts.length,
        dueRemoved: dueRemovedKeys.length,
        newTriggers: newTriggers.length,
        promptRefresh,
        proven: complete,
        frontier: effectiveFrontier,
      },
      proven: complete,
    }
  }

  private currentWatermarks(
    snapshot: JournalSnapshot,
    liveProducerMaxSequence?: ReadonlyMap<string, number>,
  ): {
    readonly area: Readonly<Record<string, AreaWatermarks>>
    readonly producer: Readonly<Record<string, AreaWatermarks>>
  } {
    const area: Record<string, AreaWatermarks> = { ...snapshot.watermarks }
    const producer: Record<string, AreaWatermarks> = { ...snapshot.producerWatermarks }
    let raw: unknown
    try {
      raw = this.journal.watermarks()
    } catch {
      return { area, producer }
    }
    if (!isRecord(raw)) return { area, producer }
    for (const [key, marks] of Object.entries(raw)) {
      if (!isRecord(marks)) {
        this.noteWatermarkAnomaly(key, 'is not an object')
        continue
      }
      const valid = validateAreaWatermarks(marks)
      if (valid === undefined) {
        this.noteWatermarkAnomaly(key, 'is invalid')
        continue
      }
      if (key.startsWith(PRODUCER_WATERMARK_PREFIX)) {
        if (parseProducerWatermarkKey(key) === undefined) {
          this.noteWatermarkAnomaly(key, 'has an invalid producer key')
          continue
        }
        const maxSequence = Math.max(
          snapshot.producerMaxSequence.get(key) ?? 0,
          liveProducerMaxSequence?.get(key) ?? 0,
        )
        if (valid.persistedSequence > maxSequence) {
          this.noteWatermarkAnomaly(key, 'is ahead of durable records')
          continue
        }
        producer[key] = valid
      } else if (isBoundedText(key)) {
        area[key] = valid
      } else {
        this.noteWatermarkAnomaly(key, 'has an invalid area key')
      }
    }
    return { area, producer }
  }

  private noteWatermarkAnomaly(key: string, detail: string): void {
    this.addIssue({
      scopeId: '*',
      code: 'replay_watermark_gap',
      reason: `fresh watermark entry ${key} ${detail}`,
      retryable: true,
      clearableByReconciliation: false,
    })
  }

  private computeFrontier(
    snapshot: JournalSnapshot,
    persistedThisPass: number,
    watermarksSource: Readonly<Record<string, AreaWatermarks>>,
  ): string {
    const cursors = this.sortedCursors().map((cursor) => [
      cursor.sessionId,
      cursor.nextSessionSeq,
      cursor.persistedSequence,
      cursor.producerEpoch,
      cursor.lastEventId ?? null,
    ])
    const watermarks = Object.entries(watermarksSource)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([area, marks]) => [
        area,
        marks.observedSequence,
        marks.persistedSequence,
        marks.appliedSequence,
        marks.settledSequence,
      ])
    return createHash('sha256')
      .update(
        canonicalJson({
          v: DSH_REPLAY_VERSION,
          workspaceId: this.workspaceId,
          journalPosition: snapshot.journalPosition + persistedThisPass,
          cursors,
          watermarks,
        }),
      )
      .digest('hex')
  }

  private async readJournalSnapshot(): Promise<JournalSnapshot> {
    const rawRecords: unknown = await this.journal.records()
    const rawWatermarks: unknown = this.journal.watermarks()
    const rawOutbox: unknown =
      this.journal.pendingOutbox === undefined ? [] : await this.journal.pendingOutbox()
    const rawCheckpoint: unknown =
      this.journal.loadCheckpoint === undefined ? undefined : await this.journal.loadCheckpoint()
    if (!Array.isArray(rawRecords)) throw new ReplayIntegrityError('journal records are invalid')
    if (!isRecord(rawWatermarks)) throw new ReplayIntegrityError('journal watermarks are invalid')
    if (!Array.isArray(rawOutbox)) throw new ReplayIntegrityError('journal outbox is invalid')

    const eventById = new Map<string, WorkflowEvent>()
    const eventByProducerSequence = new Map<string, WorkflowEvent>()
    const producerState = new Map<string, { readonly epoch: number; readonly sequence: number }>()
    const maxProducerEpoch = new Map<string, number>()
    const producerMaxSequence = new Map<string, number>()
    const areaMaxSequence = new Map<string, number>()
    let journalPosition = 0
    for (let index = 0; index < rawRecords.length; index += 1) {
      const record: unknown = rawRecords[index]
      if (!isRecord(record)) throw new ReplayIntegrityError('journal record is invalid')
      if (
        !hasOnlyKeys(record, ['position', 'event', 'persistedAt', 'checksum']) ||
        !isPositiveInteger(record.position) ||
        record.position !== index + 1 ||
        !isFiniteNumber(record.persistedAt)
      ) {
        throw new ReplayIntegrityError('journal record envelope or position is invalid')
      }
      const event = validateReplayEvent(record.event)
      if (event === undefined) {
        throw new ReplayIntegrityError(`journal record ${record.position} has an invalid event`)
      }
      if (event.workspaceId !== this.workspaceId) {
        throw new ReplayIntegrityError('journal record belongs to another workspace')
      }
      if (eventById.has(event.eventId)) {
        throw new ReplayIntegrityError(`duplicate journal event id ${event.eventId}`)
      }
      const knownProducer = producerState.get(event.producerId)
      if (knownProducer === undefined) {
        producerState.set(event.producerId, {
          epoch: event.producerEpoch,
          sequence: event.sequence,
        })
      } else if (event.producerEpoch < knownProducer.epoch) {
        throw new ReplayIntegrityError(`producer ${event.producerId} epoch regressed`)
      } else if (event.producerEpoch > knownProducer.epoch) {
        producerState.set(event.producerId, {
          epoch: event.producerEpoch,
          sequence: event.sequence,
        })
      } else if (event.sequence !== knownProducer.sequence + 1) {
        throw new ReplayIntegrityError(
          `producer ${event.producerId} sequence is not contiguous at ${event.sequence}`,
        )
      } else {
        producerState.set(event.producerId, {
          epoch: knownProducer.epoch,
          sequence: event.sequence,
        })
      }
      maxProducerEpoch.set(
        event.producerId,
        Math.max(maxProducerEpoch.get(event.producerId) ?? 0, event.producerEpoch),
      )
      eventById.set(event.eventId, event)
      eventByProducerSequence.set(producerSequenceKey(event), event)
      const producerKey = producerWatermarkKey(event.producerId, event.producerEpoch)
      producerMaxSequence.set(
        producerKey,
        Math.max(producerMaxSequence.get(producerKey) ?? 0, event.sequence),
      )
      const area = eventArea(event)
      areaMaxSequence.set(area, Math.max(areaMaxSequence.get(area) ?? 0, event.sequence))
      journalPosition = record.position
    }

    const watermarks: Record<string, AreaWatermarks> = {}
    const producerWatermarks: Record<string, AreaWatermarks> = {}
    for (const [area, rawMarks] of Object.entries(rawWatermarks)) {
      if (!isRecord(rawMarks)) {
        throw new ReplayIntegrityError('journal watermark area is invalid')
      }
      if (area.startsWith(PRODUCER_WATERMARK_PREFIX)) {
        if (
          area.length > MAX_WATERMARK_KEY_LENGTH ||
          parseProducerWatermarkKey(area) === undefined
        ) {
          throw new ReplayIntegrityError('journal producer watermark key is invalid')
        }
        const marks = validateAreaWatermarks(rawMarks)
        if (marks === undefined) {
          throw new ReplayIntegrityError(`journal watermarks for ${area} are invalid`)
        }
        if (marks.persistedSequence > (producerMaxSequence.get(area) ?? 0)) {
          throw new ReplayIntegrityError(
            `journal producer watermarks for ${area} are ahead of records`,
          )
        }
        producerWatermarks[area] = marks
        continue
      }
      if (!isBoundedText(area)) {
        throw new ReplayIntegrityError('journal watermark area is invalid')
      }
      const marks = validateAreaWatermarks(rawMarks)
      if (marks === undefined) {
        throw new ReplayIntegrityError(`journal watermarks for ${area} are invalid`)
      }
      if (marks.persistedSequence > (areaMaxSequence.get(area) ?? 0)) {
        throw new ReplayIntegrityError(`journal watermarks for ${area} are ahead of records`)
      }
      watermarks[area] = marks
    }
    if (rawCheckpoint !== undefined) validateCheckpoint(rawCheckpoint, journalPosition)

    let outboxOverflow = false
    const outbox: OutboxEntry[] = []
    if (rawOutbox.length > this.maxOutboxItems) {
      outboxOverflow = true
    } else {
      const seen = new Set<string>()
      for (const rawEntry of rawOutbox) {
        const entry = validateOutboxEntry(rawEntry)
        if (entry === undefined || seen.has(entry.id)) {
          throw new ReplayIntegrityError('journal outbox entry is invalid or duplicated')
        }
        seen.add(entry.id)
        outbox.push(entry)
      }
    }
    return {
      records: rawRecords as JournalRecord[],
      watermarks: Object.freeze(watermarks),
      producerWatermarks: Object.freeze(producerWatermarks),
      producerMaxSequence,
      outbox,
      journalPosition,
      eventById,
      eventByProducerSequence,
      maxProducerEpoch,
      outboxOverflow,
    }
  }

  private async loadState(): Promise<
    | { readonly ok: true }
    | {
        readonly ok: false
        readonly code: 'replay_checkpoint_invalid' | 'replay_checkpoint_unavailable'
        readonly reason: string
        readonly retryable: boolean
      }
  > {
    if (this.storage === undefined) return { ok: true }
    let raw: unknown
    try {
      raw = await this.storage.load()
    } catch (error) {
      return {
        ok: false,
        code: 'replay_checkpoint_unavailable',
        reason: errorText(error),
        retryable: true,
      }
    }
    if (raw === undefined || raw === null) return { ok: true }
    const parsed = parseCheckpointState(raw, this.workspaceId, this.checkpointKey, {
      maxScopes: this.maxScopes,
      maxDueRows: this.maxDueRows,
      maxTriggerSeeds: this.maxTriggerSeeds,
    })
    if (parsed === undefined) {
      return {
        ok: false,
        code: 'replay_checkpoint_invalid',
        reason: 'replay checkpoint is corrupt or tampered',
        retryable: false,
      }
    }
    for (const cursor of parsed.cursors) this.cursors.set(cursor.sessionId, cursor)
    for (const row of parsed.due) this.due.set(row.key, row)
    for (const trigger of parsed.triggers) this.triggers.set(trigger.key, trigger)
    this.promptRefreshedFrontier = parsed.promptRefreshedFrontier
    this.promptRefreshedAt = parsed.promptRefreshedAt
    if (parsed.capacityBlock !== undefined) {
      this.capacityBlock = Object.freeze({
        scopeId: '*',
        code: 'replay_capacity_exceeded',
        reason: parsed.capacityBlock,
        retryable: false,
        clearableByReconciliation: false,
      })
      this.addGlobalIssue(this.capacityBlock)
    }
    return { ok: true }
  }

  private buildState(): ReplayCheckpointState {
    const unsigned: ReplayCheckpointState = {
      v: DSH_REPLAY_VERSION,
      workspaceId: this.workspaceId,
      cursors: this.sortedCursors(),
      due: [...this.due.values()].sort((left, right) =>
        left.key < right.key ? -1 : left.key > right.key ? 1 : 0,
      ),
      triggers: [...this.triggers.values()].sort((left, right) =>
        left.key < right.key ? -1 : left.key > right.key ? 1 : 0,
      ),
      ...(this.promptRefreshedFrontier === undefined
        ? {}
        : { promptRefreshedFrontier: this.promptRefreshedFrontier }),
      ...(this.promptRefreshedAt === undefined
        ? {}
        : { promptRefreshedAt: this.promptRefreshedAt }),
      ...(this.capacityBlock === undefined ? {} : { capacityBlock: this.capacityBlock.reason }),
    }
    if (this.checkpointKey === undefined) return unsigned
    const hmac = createHmac('sha256', this.checkpointKey)
      .update(`${CHECKPOINT_DOMAIN}\n${canonicalJson(unsigned)}`)
      .digest('hex')
    return { ...unsigned, hmac }
  }

  private async saveState(): Promise<boolean> {
    if (this.cursors.size > this.maxScopes) {
      this.lastSaveError = `replay cursors exceed the ${this.maxScopes} limit; checkpoint not written`
      return false
    }
    if (this.storage === undefined) {
      this.dirty = false
      return true
    }
    try {
      await this.storage.save(this.buildState())
      this.dirty = false
      return true
    } catch (error) {
      this.lastSaveError = errorText(error)
      return false
    }
  }

  private mergeHints(hints: readonly ReplaySessionHint[]): void {
    if (!Array.isArray(hints)) throw new TypeError('session hints must be an array')
    for (const hint of hints) {
      if (!isRecord(hint) || !isBoundedText(hint.sessionId)) {
        throw new RangeError('session hint requires a bounded sessionId')
      }
      if (
        !hasOnlyKeys(hint, [
          'sessionId',
          'scopeId',
          'producerId',
          'producerEpoch',
          'nextSessionSeq',
        ])
      ) {
        throw new RangeError('session hint has unknown fields')
      }
      const sessionId = hint.sessionId
      const scopeId = hint.scopeId ?? replayScopeId(sessionId)
      const producerId = hint.producerId ?? `replay:${sessionId}`
      const producerEpoch = hint.producerEpoch ?? 1
      const nextSessionSeq = hint.nextSessionSeq ?? 0
      if (!isBoundedText(scopeId) || !isBoundedText(producerId)) {
        throw new RangeError(
          'session hint scopeId and producerId must be non-empty bounded strings',
        )
      }
      if (
        !isNonNegativeInteger(producerEpoch) ||
        !isNonNegativeInteger(nextSessionSeq) ||
        producerEpoch < 0
      ) {
        throw new RangeError('session hint producerEpoch and nextSessionSeq must be integers')
      }
      const existing = this.cursors.get(sessionId)
      if (existing !== undefined) {
        if (
          existing.scopeId !== scopeId ||
          existing.producerId !== producerId ||
          existing.producerEpoch !== producerEpoch
        ) {
          throw new RangeError(`session hint for ${sessionId} conflicts with stored cursor`)
        }
        continue
      }
      const pending = this.excessSessionHints.get(sessionId)
      if (pending !== undefined) {
        if (
          pending.scopeId !== scopeId ||
          pending.producerId !== producerId ||
          pending.producerEpoch !== producerEpoch
        ) {
          throw new RangeError(`session hint for ${sessionId} conflicts with an uncommitted hint`)
        }
        continue
      }
      if (this.cursors.size >= this.maxScopes) {
        // Keep excess hints uncommitted so the persisted cursor set always round-trips.
        this.excessSessionHints.set(sessionId, {
          sessionId,
          scopeId,
          producerId,
          producerEpoch,
          nextSessionSeq,
        })
        continue
      }
      this.cursors.set(sessionId, {
        sessionId,
        scopeId,
        producerId,
        producerEpoch,
        nextSessionSeq,
        persistedSequence: 0,
      })
      this.dirty = true
    }
  }

  private sortedCursors(): ReplaySessionCursor[] {
    return [...this.cursors.values()].sort((left, right) =>
      left.sessionId < right.sessionId ? -1 : left.sessionId > right.sessionId ? 1 : 0,
    )
  }

  private addIssue(issue: ReplayScopeIssue): void {
    const existing = this.scopeIssues.get(issue.scopeId) ?? []
    const next = existing.filter((entry) => entry.code !== issue.code)
    next.push(Object.freeze({ ...issue }))
    this.scopeIssues.set(issue.scopeId, next)
  }

  private addGlobalIssue(issue: ReplayScopeIssue): void {
    const next = this.globalIssues.filter((entry) => entry.code !== issue.code)
    next.push(Object.freeze({ ...issue }))
    this.globalIssues = next
  }

  private markCapacityBlocked(reason: string): void {
    this.capacityBlock = Object.freeze({
      scopeId: '*',
      code: 'replay_capacity_exceeded',
      reason,
      retryable: false,
      clearableByReconciliation: false,
    })
    this.addGlobalIssue(this.capacityBlock)
    this.dirty = true
  }

  private clearClearableIssues(): void {
    const remaining = new Map<string, ReplayScopeIssue[]>()
    for (const [scopeId, issues] of this.scopeIssues) {
      const kept = issues.filter((issue) => !issue.clearableByReconciliation)
      if (kept.length > 0) remaining.set(scopeId, kept)
    }
    this.scopeIssues = remaining
  }

  private currentIssues(): ReplayScopeIssue[] {
    const collected: ReplayScopeIssue[] = [...this.globalIssues]
    for (const issues of this.scopeIssues.values()) collected.push(...issues)
    return collected.sort(
      (left, right) =>
        (left.scopeId < right.scopeId ? -1 : left.scopeId > right.scopeId ? 1 : 0) ||
        (left.code < right.code ? -1 : left.code > right.code ? 1 : 0),
    )
  }

  private baseReport(
    startedAt: number,
    integrity: StartupReplayReport['integrity'],
    journalPosition: number,
    overrides: Partial<StartupReplayReport>,
  ): StartupReplayReport {
    return Object.freeze({
      workspaceId: this.workspaceId,
      integrity,
      journalPosition,
      reads: 0,
      reconstructedEventIds: [],
      duplicateEvents: 0,
      sessions: [],
      outbox: [],
      reconciliation: {
        scanned: false,
        complete: false,
        applied: false,
        dueUpserts: 0,
        dueRemoved: 0,
        newTriggers: 0,
        promptRefresh: false,
        proven: false,
        frontier: '',
      },
      issues: this.currentIssues(),
      saved: false,
      durationMs: Math.max(0, this.now() - startedAt),
      ...overrides,
    })
  }
}

function blockedDecision(scopeId: string, issue: ReplayScopeIssue): ReplayGateDecision {
  return Object.freeze({
    allowed: false,
    verdict: issue.retryable ? 'PENDING' : 'DENY',
    scopeId,
    code: issue.code,
    reason: issue.reason,
    retryable: issue.retryable,
  })
}

function scopeIdFromArea(area: string, workspaceId: string): string {
  const prefix = `${workspaceId}::`
  if (area.startsWith(prefix)) {
    const sessionId = area.slice(prefix.length)
    if (isBoundedText(sessionId)) return replayScopeId(sessionId)
  }
  return area === workspaceId ? '*' : area
}

function outboxScopeId(entry: OutboxEntry): string {
  const scopeId = entry.payload.scopeId
  if (typeof scopeId === 'string' && isBoundedText(scopeId)) return scopeId
  const sessionId = entry.payload.sessionId
  if (typeof sessionId === 'string' && isBoundedText(sessionId)) return replayScopeId(sessionId)
  return '*'
}

function cursorJournalMismatch(
  cursor: ReplaySessionCursor,
  snapshot: JournalSnapshot,
): string | undefined {
  const maxEpoch = snapshot.maxProducerEpoch.get(cursor.producerId)
  if (maxEpoch !== undefined && cursor.producerEpoch < maxEpoch) {
    return `cursor epoch ${cursor.producerEpoch} is behind journal epoch ${maxEpoch} for ${cursor.producerId}`
  }
  if (cursor.persistedSequence === 0) return undefined
  if (cursor.lastEventId === undefined) {
    return 'cursor has a persisted sequence without lastEventId'
  }
  const event = snapshot.eventByProducerSequence.get(
    `${cursor.producerId}\u0000${cursor.producerEpoch}\u0000${cursor.persistedSequence}`,
  )
  if (event === undefined) {
    return `journal has no event ${cursor.producerId}#${cursor.producerEpoch}:${cursor.persistedSequence}`
  }
  if (event.eventId !== cursor.lastEventId) {
    return `journal frontier event is ${event.eventId}, checkpoint claims ${cursor.lastEventId}`
  }
  return undefined
}

function validateSessionRange(
  value: unknown,
  fromSeq: number,
  toSeqExclusive: number,
  maxEvents: number,
):
  | { readonly ok: true; readonly events: readonly DshSessionEvent[]; readonly headSeq: number }
  | { readonly ok: false; readonly reason: string } {
  if (!isRecord(value) || !Array.isArray(value.events) || !isNonNegativeInteger(value.headSeq)) {
    return { ok: false, reason: 'session reader returned an invalid range' }
  }
  const rawEvents: unknown[] = value.events
  if (rawEvents.length > maxEvents || rawEvents.length > toSeqExclusive - fromSeq) {
    return { ok: false, reason: 'session reader exceeded the requested bounded range' }
  }
  const bySeq = new Map<number, DshSessionEvent>()
  for (const rawEvent of rawEvents) {
    if (!isRecord(rawEvent)) {
      return { ok: false, reason: 'session reader returned a non-object event' }
    }
    const { seq, type, time, data, ignorable } = rawEvent
    if (
      !isNonNegativeInteger(seq) ||
      seq < fromSeq ||
      seq >= toSeqExclusive ||
      !isBoundedText(type) ||
      !isFiniteNumber(time) ||
      (ignorable !== undefined && ignorable !== true)
    ) {
      return { ok: false, reason: 'session event is malformed or outside the requested range' }
    }
    const event: DshSessionEvent = {
      seq,
      type,
      time,
      ...(data === undefined ? {} : { data }),
      ...(ignorable === true ? { ignorable: true as const } : {}),
    }
    const existing = bySeq.get(seq)
    if (existing !== undefined) {
      if (canonicalJson(existing) !== canonicalJson(event)) {
        return { ok: false, reason: `session reader returned conflicting duplicates at seq ${seq}` }
      }
      continue
    }
    bySeq.set(seq, event)
  }
  const events = [...bySeq.values()].sort((left, right) => left.seq - right.seq)
  return { ok: true, events, headSeq: value.headSeq }
}

function validateAreaWatermarks(value: Record<string, unknown>): AreaWatermarks | undefined {
  if (
    !hasOnlyKeys(value, [
      'observedSequence',
      'persistedSequence',
      'appliedSequence',
      'settledSequence',
    ]) ||
    !isNonNegativeInteger(value.observedSequence) ||
    !isNonNegativeInteger(value.persistedSequence) ||
    !isNonNegativeInteger(value.appliedSequence) ||
    !isNonNegativeInteger(value.settledSequence)
  ) {
    return undefined
  }
  if (
    value.observedSequence < value.persistedSequence ||
    value.persistedSequence < value.appliedSequence ||
    value.appliedSequence < value.settledSequence
  ) {
    return undefined
  }
  return {
    observedSequence: value.observedSequence,
    persistedSequence: value.persistedSequence,
    appliedSequence: value.appliedSequence,
    settledSequence: value.settledSequence,
  }
}

function validateCheckpoint(value: unknown, journalPosition: number): void {
  if (!isRecord(value)) throw new ReplayIntegrityError('journal checkpoint is invalid')
  if (
    !isBoundedText(value.area) ||
    !isNonNegativeInteger(value.throughSequence) ||
    !isNonNegativeInteger(value.position) ||
    !isFiniteNumber(value.savedAt) ||
    !isRecord(value.appliedThrough)
  ) {
    throw new ReplayIntegrityError('journal checkpoint fields are invalid')
  }
  if (value.position > journalPosition) {
    throw new ReplayIntegrityError('journal checkpoint references missing journal records')
  }
  for (const [key, sequence] of Object.entries(value.appliedThrough)) {
    if (!isBoundedText(key) || !isNonNegativeInteger(sequence)) {
      throw new ReplayIntegrityError('journal checkpoint appliedThrough is invalid')
    }
  }
}

function validateOutboxEntry(value: unknown): OutboxEntry | undefined {
  if (!isRecord(value)) return undefined
  if (
    !hasOnlyKeys(value, [
      'id',
      'kind',
      'payload',
      'createdAt',
      'attempts',
      'notBefore',
      'lastError',
    ])
  ) {
    return undefined
  }
  const { id, kind, payload, createdAt, attempts, notBefore, lastError } = value
  if (
    !isBoundedText(id) ||
    !isBoundedText(kind) ||
    !isCompactPayload(payload) ||
    !isFiniteNumber(createdAt) ||
    !isNonNegativeInteger(attempts) ||
    (notBefore !== undefined && !isFiniteNumber(notBefore)) ||
    (lastError !== undefined && !isBoundedText(lastError, 4096))
  ) {
    return undefined
  }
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

function isCompactPayload(value: unknown): value is CompactPayload {
  if (!isRecord(value)) return false
  for (const [key, entry] of Object.entries(value)) {
    if (key.length === 0 || key.length > 128) return false
    if (Array.isArray(entry)) {
      if (entry.length > 128 || !entry.every(isCompactPrimitive)) return false
    } else if (!isCompactPrimitive(entry)) {
      return false
    }
  }
  return Buffer.byteLength(JSON.stringify(value), 'utf8') <= MAX_EVENT_PAYLOAD_BYTES
}

function isCompactPrimitive(value: unknown): boolean {
  if (value === null || typeof value === 'boolean') return true
  if (typeof value === 'number') return Number.isFinite(value)
  return typeof value === 'string' && value.length <= MAX_EVENT_TEXT_LENGTH
}

function validateReplayEvent(value: unknown): WorkflowEvent | undefined {
  const event = validateWorkflowEvent(value)
  if (event === undefined) return undefined
  if (!WORKFLOW_EVENT_KIND_SET.has(event.kind)) return undefined
  if (!Number.isSafeInteger(event.producerEpoch) || !Number.isSafeInteger(event.sequence)) {
    return undefined
  }
  if (event.mandatory !== undefined && typeof event.mandatory !== 'boolean') return undefined
  if (!isCompactPayload(event.payload)) return undefined
  return event
}

function normalizeDraft(value: unknown): ReplayEventDraft | undefined {
  if (!isRecord(value)) return undefined
  if (!hasOnlyKeys(value, ['eventId', 'kind', 'payload', 'observedAt', 'mandatory', 'dedupeKey'])) {
    return undefined
  }
  const { eventId, kind, payload, observedAt, mandatory, dedupeKey } = value
  if (
    !isBoundedText(eventId) ||
    typeof kind !== 'string' ||
    !isRecord(payload) ||
    (observedAt !== undefined && !isFiniteNumber(observedAt)) ||
    (mandatory !== undefined && typeof mandatory !== 'boolean') ||
    (dedupeKey !== undefined && !isBoundedText(dedupeKey))
  ) {
    return undefined
  }
  return {
    eventId,
    kind: kind as WorkflowEventKind,
    payload: payload as unknown as CompactPayload,
    ...(observedAt === undefined ? {} : { observedAt }),
    ...(mandatory === undefined ? {} : { mandatory }),
    ...(dedupeKey === undefined ? {} : { dedupeKey }),
  }
}

function buildReplayEvent(
  workspaceId: string,
  cursor: ReplaySessionCursor,
  draft: ReplayEventDraft,
  dshEvent: DshSessionEvent,
  sequence: number,
): WorkflowEvent | undefined {
  const candidate: unknown = {
    v: RUNTIME_CONTRACT_VERSION,
    eventId: draft.eventId,
    producerId: cursor.producerId,
    producerEpoch: cursor.producerEpoch,
    sequence,
    workspaceId,
    sessionId: cursor.sessionId,
    kind: draft.kind,
    observedAt: draft.observedAt ?? dshEvent.time,
    payload: draft.payload,
    ...(draft.mandatory === undefined ? {} : { mandatory: draft.mandatory }),
    ...(draft.dedupeKey === undefined ? {} : { dedupeKey: draft.dedupeKey }),
  }
  return validateReplayEvent(candidate)
}

function normalizeApplyResult(value: unknown): NormalizedApplyResult {
  if (isRecord(value)) {
    if (value.status === 'persisted' || value.status === 'duplicate') {
      return { status: value.status }
    }
    if (value.status === 'retry') {
      return {
        status: 'retry',
        ...(typeof value.reason === 'string' && value.reason.length > 0
          ? { reason: boundedError(value.reason) }
          : {}),
      }
    }
    if (value.status === 'unresolved') {
      return {
        status: 'unresolved',
        reason:
          typeof value.reason === 'string' && value.reason.length > 0
            ? boundedError(value.reason)
            : 'durable replay sink reported unresolved',
      }
    }
  }
  return { status: 'unresolved', reason: 'durable replay sink returned an invalid result' }
}

function normalizeOutboxResult(value: unknown): NormalizedOutboxResult {
  if (isRecord(value)) {
    if (value.status === 'delivered' || value.status === 'duplicate') {
      return { status: value.status }
    }
    if (value.status === 'retry') {
      return {
        status: 'retry',
        ...(typeof value.reason === 'string' && value.reason.length > 0
          ? { reason: boundedError(value.reason) }
          : {}),
      }
    }
    if (value.status === 'unresolved') {
      return {
        status: 'unresolved',
        reason:
          typeof value.reason === 'string' && value.reason.length > 0
            ? boundedError(value.reason)
            : 'outbox delivery reported unresolved',
      }
    }
  }
  return { status: 'unresolved', reason: 'outbox deliverer returned an invalid result' }
}

function normalizeReconciliationFacts(
  value: unknown,
  maxDueRows: number,
  maxTriggerSeeds: number,
):
  | {
      readonly ok: true
      readonly value: {
        readonly complete: boolean
        readonly due: readonly DueReconciliationFact[]
        readonly triggerSeeds: readonly TriggerSeedFact[]
        readonly promptRefresh: boolean
        readonly frontier?: string
      }
    }
  | { readonly ok: false; readonly reason: string } {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, ['complete', 'due', 'triggerSeeds', 'promptRefresh', 'frontier'])
  ) {
    return { ok: false, reason: 'reconciliation facts are invalid' }
  }
  if (typeof value.complete !== 'boolean') {
    return { ok: false, reason: 'reconciliation facts require a boolean complete' }
  }
  if (value.promptRefresh !== undefined && typeof value.promptRefresh !== 'boolean') {
    return { ok: false, reason: 'reconciliation promptRefresh must be boolean' }
  }
  if (value.frontier !== undefined && !isBoundedText(value.frontier)) {
    return { ok: false, reason: 'reconciliation frontier must be a bounded string' }
  }
  if (value.due !== undefined && !Array.isArray(value.due)) {
    return { ok: false, reason: 'reconciliation due is invalid' }
  }
  const rawDue: unknown[] = value.due ?? []
  if (rawDue.length > maxDueRows) {
    return { ok: false, reason: 'reconciliation due rows exceed the configured bound' }
  }
  const due: DueReconciliationFact[] = []
  const seenDue = new Set<string>()
  for (const rawRow of rawDue) {
    if (!isRecord(rawRow) || !hasOnlyKeys(rawRow, ['key', 'fingerprint', 'sessionId'])) {
      return { ok: false, reason: 'reconciliation due row is invalid' }
    }
    const { key, fingerprint, sessionId } = rawRow
    if (
      !isBoundedText(key) ||
      typeof fingerprint !== 'string' ||
      fingerprint.length > MAX_FINGERPRINT_LENGTH ||
      (sessionId !== undefined && !isBoundedText(sessionId)) ||
      seenDue.has(key)
    ) {
      return { ok: false, reason: 'reconciliation due row is invalid or duplicated' }
    }
    seenDue.add(key)
    due.push({
      key,
      fingerprint,
      ...(sessionId === undefined ? {} : { sessionId }),
    })
  }
  if (value.triggerSeeds !== undefined && !Array.isArray(value.triggerSeeds)) {
    return { ok: false, reason: 'reconciliation triggerSeeds is invalid' }
  }
  const rawSeeds: unknown[] = value.triggerSeeds ?? []
  if (rawSeeds.length > maxTriggerSeeds) {
    return { ok: false, reason: 'reconciliation trigger seeds exceed the configured bound' }
  }
  const triggerSeeds: TriggerSeedFact[] = []
  const seenSeeds = new Set<string>()
  for (const rawSeed of rawSeeds) {
    if (!isRecord(rawSeed) || !hasOnlyKeys(rawSeed, ['key', 'fingerprint'])) {
      return { ok: false, reason: 'reconciliation trigger seed is invalid' }
    }
    const { key, fingerprint } = rawSeed
    if (
      !isBoundedText(key) ||
      (fingerprint !== undefined &&
        (typeof fingerprint !== 'string' || fingerprint.length > MAX_FINGERPRINT_LENGTH)) ||
      seenSeeds.has(key)
    ) {
      return { ok: false, reason: 'reconciliation trigger seed is invalid or duplicated' }
    }
    seenSeeds.add(key)
    triggerSeeds.push({
      key,
      ...(fingerprint === undefined ? {} : { fingerprint }),
    })
  }
  return {
    ok: true,
    value: {
      complete: value.complete,
      due,
      triggerSeeds,
      promptRefresh: value.promptRefresh === true,
      ...(value.frontier === undefined ? {} : { frontier: value.frontier }),
    },
  }
}

function parseCheckpointState(
  raw: unknown,
  workspaceId: string,
  checkpointKey: Buffer | undefined,
  limits: {
    readonly maxScopes: number
    readonly maxDueRows: number
    readonly maxTriggerSeeds: number
  },
): ReplayCheckpointState | undefined {
  if (!isRecord(raw)) return undefined
  if (
    !hasOnlyKeys(raw, [
      'v',
      'workspaceId',
      'cursors',
      'due',
      'triggers',
      'promptRefreshedFrontier',
      'promptRefreshedAt',
      'capacityBlock',
      'hmac',
    ])
  ) {
    return undefined
  }
  const { hmac } = raw
  if (hmac !== undefined) {
    if (typeof hmac !== 'string' || !HEX_SIGNATURE.test(hmac)) return undefined
  }
  if (checkpointKey !== undefined) {
    if (typeof hmac !== 'string') return undefined
    const unsigned: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(raw)) {
      if (key !== 'hmac') unsigned[key] = value
    }
    const expected = Buffer.from(
      createHmac('sha256', checkpointKey)
        .update(`${CHECKPOINT_DOMAIN}\n${canonicalJson(unsigned)}`)
        .digest('hex'),
      'hex',
    )
    const actual = Buffer.from(hmac, 'hex')
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return undefined
  } else if (hmac !== undefined) {
    return undefined
  }
  if (raw.v !== DSH_REPLAY_VERSION || raw.workspaceId !== workspaceId) return undefined
  if (!Array.isArray(raw.cursors) || raw.cursors.length > limits.maxScopes) return undefined
  if (!Array.isArray(raw.due) || raw.due.length > limits.maxDueRows) return undefined
  if (!Array.isArray(raw.triggers) || raw.triggers.length > limits.maxTriggerSeeds) {
    return undefined
  }
  const cursors: ReplaySessionCursor[] = []
  const seenSessions = new Set<string>()
  for (const rawCursor of raw.cursors) {
    const cursor = parseStoredCursor(rawCursor)
    if (cursor === undefined || seenSessions.has(cursor.sessionId)) return undefined
    seenSessions.add(cursor.sessionId)
    cursors.push(cursor)
  }
  const due: StoredDueReconciliationRow[] = []
  const seenDue = new Set<string>()
  for (const rawRow of raw.due) {
    const row = parseStoredDueRow(rawRow)
    if (row === undefined || seenDue.has(row.key)) return undefined
    seenDue.add(row.key)
    due.push(row)
  }
  const triggers: StoredTriggerSeed[] = []
  const seenTriggers = new Set<string>()
  for (const rawTrigger of raw.triggers) {
    const trigger = parseStoredTrigger(rawTrigger)
    if (trigger === undefined || seenTriggers.has(trigger.key)) return undefined
    seenTriggers.add(trigger.key)
    triggers.push(trigger)
  }
  if (raw.promptRefreshedFrontier !== undefined && !isBoundedText(raw.promptRefreshedFrontier)) {
    return undefined
  }
  if (raw.promptRefreshedAt !== undefined && !isFiniteNumber(raw.promptRefreshedAt)) {
    return undefined
  }
  if (raw.capacityBlock !== undefined && !isBoundedText(raw.capacityBlock)) {
    return undefined
  }
  return {
    v: DSH_REPLAY_VERSION,
    workspaceId,
    cursors,
    due,
    triggers,
    ...(raw.promptRefreshedFrontier === undefined
      ? {}
      : { promptRefreshedFrontier: raw.promptRefreshedFrontier }),
    ...(raw.promptRefreshedAt === undefined ? {} : { promptRefreshedAt: raw.promptRefreshedAt }),
    ...(raw.capacityBlock === undefined ? {} : { capacityBlock: raw.capacityBlock }),
  }
}

function parseStoredCursor(value: unknown): ReplaySessionCursor | undefined {
  if (!isRecord(value)) return undefined
  if (
    !hasOnlyKeys(value, [
      'sessionId',
      'scopeId',
      'producerId',
      'producerEpoch',
      'nextSessionSeq',
      'persistedSequence',
      'lastEventId',
    ])
  ) {
    return undefined
  }
  const {
    sessionId,
    scopeId,
    producerId,
    producerEpoch,
    nextSessionSeq,
    persistedSequence,
    lastEventId,
  } = value
  if (
    !isBoundedText(sessionId) ||
    !isBoundedText(scopeId) ||
    !isBoundedText(producerId) ||
    !isNonNegativeInteger(producerEpoch) ||
    !isNonNegativeInteger(nextSessionSeq) ||
    !isNonNegativeInteger(persistedSequence) ||
    (lastEventId !== undefined && !isBoundedText(lastEventId))
  ) {
    return undefined
  }
  if (persistedSequence > 0 && lastEventId === undefined) return undefined
  if (persistedSequence === 0 && lastEventId !== undefined) return undefined
  return {
    sessionId,
    scopeId,
    producerId,
    producerEpoch,
    nextSessionSeq,
    persistedSequence,
    ...(lastEventId === undefined ? {} : { lastEventId }),
  }
}

function parseStoredDueRow(value: unknown): StoredDueReconciliationRow | undefined {
  if (!isRecord(value) || !hasOnlyKeys(value, ['key', 'fingerprint', 'since', 'sessions'])) {
    return undefined
  }
  const { key, fingerprint, since, sessions } = value
  if (
    !isBoundedText(key) ||
    typeof fingerprint !== 'string' ||
    fingerprint.length > MAX_FINGERPRINT_LENGTH ||
    !isFiniteNumber(since) ||
    !Array.isArray(sessions) ||
    sessions.length > DEFAULT_REPLAY_MAX_SCOPES
  ) {
    return undefined
  }
  const parsedSessions: string[] = []
  for (const session of sessions) {
    if (!isBoundedText(session) || parsedSessions.includes(session)) return undefined
    parsedSessions.push(session)
  }
  return { key, fingerprint, since, sessions: parsedSessions }
}

function parseStoredTrigger(value: unknown): StoredTriggerSeed | undefined {
  if (!isRecord(value) || !hasOnlyKeys(value, ['key', 'fingerprint', 'seededAt'])) {
    return undefined
  }
  const { key, fingerprint, seededAt } = value
  if (
    !isBoundedText(key) ||
    (fingerprint !== undefined &&
      (typeof fingerprint !== 'string' || fingerprint.length > MAX_FINGERPRINT_LENGTH)) ||
    !isFiniteNumber(seededAt)
  ) {
    return undefined
  }
  return { key, ...(fingerprint === undefined ? {} : { fingerprint }), seededAt }
}

function sameCursor(left: ReplaySessionCursor, right: ReplaySessionCursor): boolean {
  return (
    left.nextSessionSeq === right.nextSessionSeq &&
    left.persistedSequence === right.persistedSequence &&
    left.lastEventId === right.lastEventId
  )
}

function producerSequenceKey(event: WorkflowEvent): string {
  return `${event.producerId}\u0000${event.producerEpoch}\u0000${event.sequence}`
}

function parseProducerWatermarkKey(
  key: string,
): { readonly producerId: string; readonly producerEpoch: number } | undefined {
  if (!key.startsWith(PRODUCER_WATERMARK_PREFIX)) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(key.slice(PRODUCER_WATERMARK_PREFIX.length))
  } catch {
    return undefined
  }
  if (!Array.isArray(parsed) || parsed.length !== 2) return undefined
  const producerId: unknown = parsed[0]
  const producerEpoch: unknown = parsed[1]
  if (!isBoundedText(producerId) || !isNonNegativeInteger(producerEpoch)) return undefined
  return { producerId, producerEpoch }
}

/**
 * Area watermarks only confirm a mandatory event when no other producer/epoch has an event at
 * or below the settled frontier in that area, so one producer cannot settle another's sequence.
 */
function aggregateAreaConfirms(
  producers: ReadonlyMap<string, number> | undefined,
  ownProducerKey: string,
  settledSequence: number,
): boolean {
  if (producers === undefined) return false
  for (const [producerKey, minSequence] of producers) {
    if (producerKey === ownProducerKey) continue
    if (minSequence <= settledSequence) return false
  }
  return true
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map((entry) => canonicalJson(entry)).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
  return `{${entries
    .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`)
    .join(',')}}`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasOnlyKeys(record: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(record).every((key) => allowed.includes(key))
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function isBoundedText(value: unknown, maximum = MAX_EVENT_TEXT_LENGTH): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= maximum
}

function positiveIntegerOption(value: number | undefined, fallback: number, name: string): number {
  const resolved = value ?? fallback
  if (!isPositiveInteger(resolved)) throw new RangeError(`${name} must be a positive integer`)
  return resolved
}

function errorText(error: unknown): string {
  const raw =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : 'unknown replay error'
  return boundedError(raw.length === 0 ? 'unknown replay error' : raw)
}

function boundedError(value: string): string {
  return value.length <= MAX_ERROR_LENGTH ? value : value.slice(0, MAX_ERROR_LENGTH)
}
