import type { BridgeLogger } from '../surfaces.js';
import type { EmergencyJournalFs } from './emergency-journal.js';
import type { ConnectorEvent } from './protocol.js';
export type RecoveryErrorCode = 'durable-state-unavailable' | 'durable-write-failed' | 'invalid-recovery-state' | 'queue-overflow';
export declare class RecoveryStoreError extends Error {
    readonly code: RecoveryErrorCode;
    constructor(code: RecoveryErrorCode, message: string, options?: {
        cause?: unknown;
    });
}
export interface RecoveryEventRecord {
    readonly event: ConnectorEvent;
    readonly originNodeId: string;
    readonly receivedFrom?: string;
    readonly acceptedBy?: string;
    readonly acceptedAt?: number;
}
export interface RecoveryPart {
    readonly partId: string;
    readonly eventId: string;
    readonly state: 'pending' | 'sent' | 'unknown' | 'failed';
    readonly updatedAt: number;
    readonly messageId?: number;
}
export interface RecoveryReceipt {
    readonly receiptId: string;
    readonly eventId: string;
    readonly partId?: string;
    readonly ownerNodeId: string;
    readonly outcome: 'delivered' | 'terminal' | 'failed';
    readonly confirmedAt: number;
    readonly messageId?: number;
    readonly term?: number;
    readonly epoch?: number;
}
export interface EventRecoverySnapshot {
    readonly events: readonly RecoveryEventRecord[];
    readonly parts: readonly RecoveryPart[];
    readonly receipts: readonly RecoveryReceipt[];
    /** Released completed event ids kept for identifier-based dedup across merges. */
    readonly completedEvents?: readonly string[];
}
export interface EventRecoveryStatus {
    readonly nodeId: string;
    readonly path?: string;
    readonly healthy: boolean;
    readonly loadError?: string;
    readonly lastError?: string;
    readonly durableWriteFailures: number;
    readonly overflowed: boolean;
    readonly maxEvents: number;
    readonly overflowPolicy: 'reject-newest';
    readonly eventCount: number;
    readonly partCount: number;
    readonly receiptCount: number;
}
export declare const EVENT_RECOVERY_OVERFLOW_POLICY: 'reject-newest';
export declare function eventRecoveryPath(stateDir: string, nodeId: string): string;
export interface EventRecoveryStoreOptions {
    readonly nodeId: string;
    readonly stateDir?: string;
    readonly path?: string;
    readonly maxEvents?: number;
    readonly now?: () => number;
    readonly fs?: EmergencyJournalFs;
    readonly onReport?: (message: string) => void;
}
/** Bounded durable store merged strictly by stable event/part/receipt identifiers. */
export declare class EventRecoveryStore {
    readonly nodeId: string;
    readonly path: string | undefined;
    readonly maxEvents: number;
    private readonly now;
    private readonly fs;
    private readonly onReport;
    private readonly events;
    private readonly parts;
    private readonly receipts;
    private readonly completedEvents;
    private healthy;
    private loadError;
    private lastError;
    private durableWriteFailures;
    private overflowed;
    private tempCounter;
    constructor(options: EventRecoveryStoreOptions);
    private load;
    private report;
    private persist;
    private writable;
    private cloneMap;
    private adopt;
    private resolvedByMaps;
    private pruneCompleted;
    snapshot(): EventRecoverySnapshot;
    hasEvent(eventId: string): boolean;
    addLocalEvent(event: ConnectorEvent): RecoveryEventRecord;
    mergeEvents(events: readonly ConnectorEvent[], originNodeId: string, receivedFrom?: string): number;
    markAccepted(eventIds: readonly string[], hubNodeId: string): number;
    recordPart(part: RecoveryPart): void;
    recordReceipt(receipt: RecoveryReceipt): void;
    recordEventReceipt(eventId: string, outcome: RecoveryReceipt['outcome'], options?: {
        readonly ownerNodeId?: string;
        readonly messageId?: number;
        readonly term?: number;
        readonly epoch?: number;
    }): void;
    merge(snapshot: EventRecoverySnapshot): number;
    partsForEvent(eventId: string): readonly RecoveryPart[];
    receiptsForEvent(eventId: string): readonly RecoveryReceipt[];
    hasReceipt(receiptId: string): boolean;
    isResolved(eventId: string): boolean;
    deliverableEvents(): readonly ConnectorEvent[];
    status(): EventRecoveryStatus;
}
export interface EventRecoveryReplicatorOptions {
    readonly nodeId: string;
    readonly recovery: EventRecoveryStore;
    readonly peers: () => readonly string[];
    readonly request: (peerId: string, method: string, params: unknown) => Promise<unknown>;
    readonly intervalMs?: number;
    readonly logger?: BridgeLogger;
}
export interface EventRecoveryReplicatorStatus {
    readonly running: boolean;
    readonly lastSyncAt: number | null;
    readonly syncedPeers: readonly string[];
    readonly lastError?: string;
}
/** Copies events and receipts asynchronously to trusted peers over authenticated mesh RPC. */
export declare class EventRecoveryReplicator {
    private readonly options;
    private timer;
    private syncing;
    private lastSyncAt;
    private syncedPeers;
    private lastError;
    constructor(options: EventRecoveryReplicatorOptions);
    get running(): boolean;
    start(): void;
    stop(): void;
    status(): EventRecoveryReplicatorStatus;
    syncOnce(peers?: readonly string[]): Promise<readonly string[]>;
}
