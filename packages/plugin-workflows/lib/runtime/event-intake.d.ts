import { type AreaWatermarks, type CompactPayload, RUNTIME_CONTRACT_VERSION, type WorkflowEvent, type WorkflowEventKind } from './contracts.js';
export declare const DEFAULT_EVENT_QUEUE_MAX_ITEMS = 1024;
export declare const DEFAULT_EVENT_QUEUE_MAX_BYTES: number;
export declare const DEFAULT_MANDATORY_RESERVE_ITEMS = 32;
export declare const DEFAULT_MANDATORY_RESERVE_BYTES: number;
export declare const DEFAULT_MAX_RECEIPTS = 4096;
export declare const DEFAULT_PRODUCER_ID = "host";
export declare const DEFAULT_PRODUCER_EPOCH = 1;
export declare const WORKFLOW_EVENT_KINDS: readonly WorkflowEventKind[];
/** Compact event fields accepted from a handler; identity fields are optional. */
export interface EventInput {
    readonly v?: typeof RUNTIME_CONTRACT_VERSION;
    readonly eventId?: string;
    readonly producerId?: string;
    readonly producerEpoch?: number;
    readonly sequence?: number;
    readonly workspaceId: string;
    readonly sessionId?: string;
    readonly turnId?: string;
    readonly stepId?: string;
    readonly kind: WorkflowEventKind;
    readonly observedAt?: number;
    readonly payload: CompactPayload;
    readonly mandatory?: boolean;
    readonly dedupeKey?: string;
}
export interface EventReceipt {
    readonly ok: true;
    readonly requestId: string;
    readonly eventId: string;
    readonly producerId: string;
    readonly producerEpoch: number;
    readonly sequence: number;
    readonly area: string;
    readonly status: 'submitted';
    readonly durable: false;
    readonly phase: 'queued';
    readonly queued: boolean;
    readonly coalesced: boolean;
    readonly mandatory: boolean;
}
export interface QueuedEvent {
    readonly event: WorkflowEvent;
    readonly area: string;
    readonly bytes: number;
    readonly receivedAt: number;
    readonly mandatory: boolean;
    readonly receipt: EventReceipt;
    readonly coalesceKey?: string;
}
export interface EventSubmitAccepted {
    readonly ok: true;
    readonly receipt: EventReceipt;
    readonly entry: QueuedEvent;
}
export type EventRejectReason = 'invalid_event' | 'payload_too_large' | 'queue_full' | 'mandatory_overflow' | 'event_id_conflict' | 'producer_epoch_mismatch' | 'sequence_regression';
export interface EventRejection {
    readonly ok: false;
    readonly reason: EventRejectReason;
    readonly retryable: boolean;
    readonly invalidatedMandatory: boolean;
    readonly message: string;
    readonly eventId?: string;
    readonly area?: string;
}
export type EventSubmitResult = EventSubmitAccepted | EventRejection;
export interface IntakeAreaWatermarks extends AreaWatermarks {
    readonly observedSequence: number;
    readonly submittedSequence: number;
    readonly persistedSequence: number;
    readonly appliedSequence: number;
    readonly settledSequence: number;
}
export interface EventIntakeMetrics {
    readonly depth: number;
    readonly bytes: number;
    readonly maxItems: number;
    readonly maxBytes: number;
    readonly mandatoryDepth: number;
    readonly oldestAgeMs: number;
    readonly coalescedCount: number;
    readonly overflowCount: number;
    readonly mandatoryOverflowCount: number;
    readonly rejectedCount: number;
    readonly receiptsTracked: number;
    readonly mandatoryInvalidated: boolean;
}
export interface EventIntakeOptions {
    readonly producerId?: string;
    readonly producerEpoch?: number;
    readonly maxItems?: number;
    readonly maxBytes?: number;
    readonly mandatoryReserveItems?: number;
    readonly mandatoryReserveBytes?: number;
    readonly maxReceipts?: number;
    readonly now?: () => number;
    readonly idFactory?: () => string;
    readonly onOverflow?: (rejection: EventRejection) => void;
}
/** Area identity for per-area watermarks: workspace plus optional session. */
export declare function eventArea(event: {
    readonly workspaceId: string;
    readonly sessionId?: string;
}): string;
/**
 * Synchronous, bounded in-memory event intake. It never awaits I/O; persistence,
 * application and settlement are acknowledged later through mark* methods.
 */
export declare class EventIntake {
    private readonly defaultProducerId;
    private readonly defaultProducerEpoch;
    private readonly maxItems;
    private readonly maxBytes;
    private readonly reserveItems;
    private readonly reserveBytes;
    private readonly maxReceipts;
    private readonly now;
    private readonly idFactory;
    private readonly onOverflow?;
    private readonly producers;
    private readonly pending;
    private readonly pendingIds;
    private readonly receipts;
    private readonly areas;
    private readonly listeners;
    private pendingBytes;
    private coalescedCount;
    private overflowCount;
    private mandatoryOverflowCount;
    private rejectedCount;
    private mandatoryInvalidated;
    constructor(options?: EventIntakeOptions);
    submit(input: EventInput): EventSubmitResult;
    pendingForPersistence(): readonly QueuedEvent[];
    markPersisted(area: string, sequence: number): boolean;
    markApplied(area: string, sequence: number): boolean;
    markSettled(area: string, sequence: number): boolean;
    watermarks(area: string): IntakeAreaWatermarks;
    allWatermarks(): ReadonlyMap<string, IntakeAreaWatermarks>;
    metrics(now?: number): EventIntakeMetrics;
    isMandatoryInvalidated(): boolean;
    subscribe(listener: (entry: QueuedEvent, receipt: EventReceipt) => void): () => void;
    private advanceObserved;
    private removePersisted;
    private trackReceipt;
    private reject;
    private notifyOverflow;
}
