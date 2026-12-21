import { type AreaWatermarks, type CompactPayload, type JournalCheckpoint, type JournalRecord, type WorkflowEvent, type WorkflowEventKind } from './contracts.js';
import { type OutboxEntry } from './journal.js';
export declare const DSH_REPLAY_VERSION = 1;
export declare const DEFAULT_REPLAY_MAX_EVENTS_PER_READ = 128;
export declare const DEFAULT_REPLAY_MAX_READS_PER_SESSION = 16;
export declare const DEFAULT_REPLAY_MAX_SCOPES = 4096;
export declare const DEFAULT_REPLAY_MAX_DUE_ROWS = 4096;
export declare const DEFAULT_REPLAY_MAX_TRIGGER_SEEDS = 4096;
export declare const DEFAULT_REPLAY_MAX_OUTBOX_ITEMS = 4096;
/** Structural subset of the verified DSH `SessionEvent`; no `@deepseek-ai` import in runtime. */
export interface DshSessionEvent {
    readonly seq: number;
    readonly type: string;
    readonly time: number;
    readonly data?: unknown;
    readonly ignorable?: true;
}
/** Half-open, bounded range request: `[fromSeq, toSeqExclusive)` with at most `maxEvents` events. */
export interface DshSessionRangeRequest {
    readonly workspaceId: string;
    readonly sessionId: string;
    readonly fromSeq: number;
    readonly toSeqExclusive: number;
    readonly maxEvents: number;
}
export interface DshSessionRange {
    readonly events: readonly DshSessionEvent[];
    /** Exclusive current end of the durable DSH session log; proves the cursor caught up. */
    readonly headSeq: number;
}
/**
 * Adapter boundary for bounded DSH session log reads. New code must not call the deprecated
 * synchronous `Session.snapshotEvents()` directly from this module; host integration may wrap a
 * durable session-log/session-store reader here, or omit it and use the documented fallback.
 */
export interface DshSessionSnapshotReader {
    readRange(request: DshSessionRangeRequest): Promise<DshSessionRange> | DshSessionRange;
}
/** Compact fact projected from one durable DSH session event. */
export interface ReplayEventDraft {
    /** Deterministic across restarts; used as the workflow event identity for deduplication. */
    readonly eventId: string;
    readonly kind: WorkflowEventKind;
    readonly payload: CompactPayload;
    readonly observedAt?: number;
    readonly mandatory?: boolean;
    readonly dedupeKey?: string;
}
export interface ReplayProjectionContext {
    readonly workspaceId: string;
    readonly sessionId: string;
    readonly scopeId: string;
}
export type DshSessionEventProjector = (event: DshSessionEvent, context: ReplayProjectionContext) => readonly ReplayEventDraft[];
/** Durable replay/outbox reader; `RuntimeJournal` satisfies this interface structurally. */
export interface ReplayJournalReader {
    records(): Promise<readonly JournalRecord[]> | readonly JournalRecord[];
    watermarks(): Readonly<Record<string, AreaWatermarks>>;
    pendingOutbox?(): Promise<readonly OutboxEntry[]> | readonly OutboxEntry[];
    loadCheckpoint?(): Promise<JournalCheckpoint | undefined> | JournalCheckpoint | undefined;
    ackOutbox?(id: string): Promise<boolean> | boolean;
}
export type ReplayApplyResult = {
    readonly status: 'persisted';
} | {
    readonly status: 'duplicate';
} | {
    readonly status: 'retry';
    readonly reason?: string;
} | {
    readonly status: 'unresolved';
    readonly reason: string;
};
export type ReplayEventSink = (event: WorkflowEvent) => Promise<ReplayApplyResult> | ReplayApplyResult;
export type OutboxDeliveryResult = {
    readonly status: 'delivered';
} | {
    readonly status: 'duplicate';
} | {
    readonly status: 'retry';
    readonly reason?: string;
} | {
    readonly status: 'unresolved';
    readonly reason: string;
};
export type OutboxDeliverer = (entry: OutboxEntry) => Promise<OutboxDeliveryResult> | OutboxDeliveryResult;
export interface ReplaySessionHint {
    readonly sessionId: string;
    readonly scopeId?: string;
    readonly producerId?: string;
    readonly producerEpoch?: number;
    /** Initial exclusive DSH session cursor; stored cursor progress is never moved by hints. */
    readonly nextSessionSeq?: number;
}
export interface ReplaySessionCursor {
    readonly sessionId: string;
    readonly scopeId: string;
    readonly producerId: string;
    readonly producerEpoch: number;
    readonly nextSessionSeq: number;
    readonly persistedSequence: number;
    readonly lastEventId?: string;
}
export interface StoredDueReconciliationRow {
    readonly key: string;
    readonly fingerprint: string;
    readonly since: number;
    readonly sessions: readonly string[];
}
export interface StoredTriggerSeed {
    readonly key: string;
    readonly fingerprint?: string;
    readonly seededAt: number;
}
export interface ReplayCheckpointState {
    readonly v: typeof DSH_REPLAY_VERSION;
    readonly workspaceId: string;
    readonly cursors: readonly ReplaySessionCursor[];
    readonly due: readonly StoredDueReconciliationRow[];
    readonly triggers: readonly StoredTriggerSeed[];
    readonly promptRefreshedFrontier?: string;
    readonly promptRefreshedAt?: number;
    /** Persisted capacity/overflow block; cleared only by a complete successful reconciliation save. */
    readonly capacityBlock?: string;
    readonly hmac?: string;
}
/** Injected durable checkpoint storage; the module signs the state when `checkpointKey` is set. */
export interface ReplayCheckpointStore {
    load(): Promise<unknown> | unknown;
    save(state: ReplayCheckpointState): Promise<void> | void;
}
export interface DueReconciliationFact {
    readonly key: string;
    readonly fingerprint: string;
    readonly sessionId?: string;
}
export interface TriggerSeedFact {
    readonly key: string;
    readonly fingerprint?: string;
}
export interface WorkspaceReconciliationFacts {
    /** True only when the workspace rescan proved its due/trigger/prompt state is complete. */
    readonly complete: boolean;
    readonly due?: readonly DueReconciliationFact[];
    readonly triggerSeeds?: readonly TriggerSeedFact[];
    readonly promptRefresh?: boolean;
    /** Optional state revision override used to key prompt refreshes. */
    readonly frontier?: string;
}
export interface WorkspaceReconciliationScanInput {
    readonly workspaceId: string;
    readonly frontier: string;
    readonly journalPosition: number;
    readonly sessionCount: number;
    readonly pendingOutboxIds: readonly string[];
    readonly reason: 'startup' | 'replay-gap' | 'fallback';
}
export interface WorkspaceReconciliationPlan {
    readonly workspaceId: string;
    readonly frontier: string;
    readonly dueUpserts: readonly StoredDueReconciliationRow[];
    readonly dueRemovedKeys: readonly string[];
    readonly newTriggers: readonly TriggerSeedFact[];
    readonly promptRefresh: boolean;
}
export interface WorkspaceReconciliationPort {
    scan(input: WorkspaceReconciliationScanInput): Promise<WorkspaceReconciliationFacts> | WorkspaceReconciliationFacts;
    /** Idempotent apply keyed by due key / trigger key / prompt frontier; false refuses proof. */
    apply(plan: WorkspaceReconciliationPlan): Promise<boolean | undefined> | boolean | undefined;
}
export type ReplayIssueCode = 'replay_not_ready' | 'replay_scope_invalid' | 'replay_pending' | 'replay_fallback_reconciliation' | 'replay_reader_unavailable' | 'replay_range_invalid' | 'replay_gap' | 'replay_projection_invalid' | 'replay_event_conflict' | 'replay_apply_retry' | 'replay_apply_unresolved' | 'replay_cursor_mismatch' | 'replay_watermark_gap' | 'replay_unsettled_mandatory' | 'replay_outbox_pending' | 'replay_outbox_unresolved' | 'replay_capacity_exceeded' | 'replay_checkpoint_invalid' | 'replay_checkpoint_unavailable' | 'journal_integrity_failed' | 'journal_unavailable';
export interface ReplayScopeIssue {
    readonly scopeId: string;
    readonly code: ReplayIssueCode;
    readonly reason: string;
    readonly retryable: boolean;
    readonly clearableByReconciliation: boolean;
}
export interface SessionReplayReport {
    readonly sessionId: string;
    readonly scopeId: string;
    readonly fromSeq: number;
    readonly toSeq: number;
    readonly headSeq?: number;
    readonly reads: number;
    readonly projectedEvents: number;
    readonly persistedEvents: number;
    readonly duplicateEvents: number;
    readonly issue?: ReplayScopeIssue;
}
export interface OutboxReplayReport {
    readonly id: string;
    readonly scopeId: string;
    readonly status: 'delivered' | 'duplicate' | 'retry' | 'unresolved' | 'unbound' | 'deferred';
    readonly acknowledged: boolean;
    readonly issue?: ReplayScopeIssue;
}
export interface ReconciliationReport {
    readonly scanned: boolean;
    readonly complete: boolean;
    readonly applied: boolean;
    readonly dueUpserts: number;
    readonly dueRemoved: number;
    readonly newTriggers: number;
    readonly promptRefresh: boolean;
    readonly proven: boolean;
    readonly frontier: string;
    readonly error?: string;
}
export interface StartupReplayReport {
    readonly workspaceId: string;
    readonly integrity: 'ok' | 'failed' | 'unavailable';
    readonly journalPosition: number;
    readonly reads: number;
    readonly reconstructedEventIds: readonly string[];
    readonly duplicateEvents: number;
    readonly sessions: readonly SessionReplayReport[];
    readonly outbox: readonly OutboxReplayReport[];
    readonly reconciliation: ReconciliationReport;
    readonly issues: readonly ReplayScopeIssue[];
    readonly saved: boolean;
    readonly durationMs: number;
    readonly error?: string;
}
export type ReplayGateDecision = {
    readonly allowed: true;
    readonly verdict: 'ALLOW';
} | {
    readonly allowed: false;
    readonly verdict: 'PENDING' | 'DENY';
    readonly scopeId: string;
    readonly code: ReplayIssueCode;
    readonly reason: string;
    readonly retryable: boolean;
};
export interface DshSessionReplayOptions {
    readonly workspaceId: string;
    readonly journal: ReplayJournalReader;
    readonly project: DshSessionEventProjector;
    readonly snapshots?: DshSessionSnapshotReader;
    readonly storage?: ReplayCheckpointStore;
    readonly applyEvent?: ReplayEventSink;
    readonly deliverOutbox?: OutboxDeliverer;
    readonly reconciliation?: WorkspaceReconciliationPort;
    /** Enables HMAC integrity over persisted replay checkpoints (at least 32 bytes). */
    readonly checkpointKey?: Buffer;
    readonly now?: () => number;
    readonly maxEventsPerRead?: number;
    readonly maxReadsPerSession?: number;
    readonly maxScopes?: number;
    readonly maxDueRows?: number;
    readonly maxTriggerSeeds?: number;
    readonly maxOutboxItems?: number;
}
export declare function replayScopeId(sessionId: string): string;
/**
 * Watermark key for per-producer/epoch sequence state. Aggregate area watermarks cannot prove
 * which producer advanced them when two producers/epochs share a session area. Host integration
 * records progress under this key through the injected journal's watermark API; when the key is
 * absent, area watermarks are trusted only when no competing producer/epoch event could have
 * advanced them.
 */
export declare function producerWatermarkKey(producerId: string, producerEpoch: number): string;
/**
 * Cold-start coordinator for one workspace. Call `start()` from a background worker job (never a
 * DSH handler), then consult `checkProtected(scopeId)` from the prepared-decision path.
 */
export declare class DshSessionReplay {
    private readonly workspaceId;
    private readonly journal;
    private readonly project;
    private readonly snapshots;
    private readonly storage;
    private readonly applyEvent;
    private readonly deliverOutbox;
    private readonly reconciliation;
    private readonly checkpointKey;
    private readonly now;
    private readonly maxEventsPerRead;
    private readonly maxReadsPerSession;
    private readonly maxScopes;
    private readonly maxDueRows;
    private readonly maxTriggerSeeds;
    private readonly maxOutboxItems;
    private readonly cursors;
    /** Hints over maxScopes for the current pass; never persisted until they fit. */
    private excessSessionHints;
    private readonly due;
    private readonly triggers;
    private promptRefreshedFrontier;
    private promptRefreshedAt;
    private scopeIssues;
    private globalIssues;
    private capacityBlock;
    private loaded;
    private started;
    private pendingStarts;
    private startQueue;
    private dirty;
    private lastSaveError;
    constructor(options: DshSessionReplayOptions);
    /**
     * Runs one bounded startup pass: validates journal/outbox/checkpoint, replays registered
     * sessions from their saved cursors, delivers pending outbox items, runs one coalesced
     * workspace due/trigger/prompt reconciliation, and publishes scope gate decisions.
     */
    start(hints?: readonly ReplaySessionHint[]): Promise<StartupReplayReport>;
    private runStart;
    /**
     * Fail-closed gate for protected authority of one scope. Scope `*` asks for all scopes.
     * Pending replay/reconciliation yields PENDING; gaps, conflicts and damaged state yield DENY.
     */
    checkProtected(scopeId: string): ReplayGateDecision;
    private replaySession;
    private replayOutbox;
    private runReconciliation;
    private currentWatermarks;
    private noteWatermarkAnomaly;
    private computeFrontier;
    private readJournalSnapshot;
    private loadState;
    private buildState;
    private saveState;
    private mergeHints;
    private sortedCursors;
    private addIssue;
    private addGlobalIssue;
    private markCapacityBlocked;
    private clearClearableIssues;
    private currentIssues;
    private baseReport;
}
