/** Shared wire contracts for the zero-latency Workflows runtime. No I/O in this module. */
export declare const RUNTIME_CONTRACT_VERSION = 1;
export declare const MAX_EVENT_PAYLOAD_BYTES = 4096;
export declare const MAX_EVENT_TEXT_LENGTH = 1024;
export type RuntimePriority = 0 | 1 | 2 | 3 | 4;
export declare const PRIORITY: {
    readonly requiredEvent: 0;
    readonly gateOrCancel: 1;
    readonly admissionOrPublish: 2;
    readonly snapshotOrDigest: 3;
    readonly reconciliationOrRetention: 4;
};
export type WorkflowEventKind = 'session/opened' | 'turn/started' | 'step/started' | 'tool/requested' | 'tool/completed' | 'workspace/invalidated' | 'owner/intent' | 'owner/milestone' | 'record/submitted' | 'turn/stopping' | 'run/requested' | 'run/admitted' | 'inputs/prepared' | 'reviewer/activated' | 'reviewer/completed' | 'evidence/published' | 'gate/requested' | 'gate/invalidated' | 'lease/expired' | 'recovery/requested' | 'timer/due';
export type CompactPrimitive = string | number | boolean | null;
export type CompactPayload = Readonly<Record<string, CompactPrimitive | readonly CompactPrimitive[]>>;
export interface WorkflowEvent {
    readonly v: typeof RUNTIME_CONTRACT_VERSION;
    readonly eventId: string;
    readonly producerId: string;
    readonly producerEpoch: number;
    readonly sequence: number;
    readonly workspaceId: string;
    readonly sessionId?: string;
    readonly turnId?: string;
    readonly stepId?: string;
    readonly kind: WorkflowEventKind;
    readonly observedAt: number;
    readonly payload: CompactPayload;
    /** Required events may only be shed after invalidating protected authority. */
    readonly mandatory?: boolean;
    /** Events with the same identity are applied at most once. */
    readonly dedupeKey?: string;
}
export type EventStage = 'observed' | 'submitted' | 'persisted' | 'applied' | 'effects-scheduled' | 'settled';
export interface AreaWatermarks {
    readonly observedSequence: number;
    readonly persistedSequence: number;
    readonly appliedSequence: number;
    readonly settledSequence: number;
}
export interface JournalRecord {
    readonly position: number;
    readonly event: WorkflowEvent;
    readonly persistedAt: number;
    readonly checksum?: string;
}
export interface JournalCheckpoint {
    readonly area: string;
    readonly throughSequence: number;
    readonly position: number;
    readonly savedAt: number;
    readonly appliedThrough: Readonly<Record<string, number>>;
}
export type ProtectedOperation = 'archive' | 'managed-merge' | 'goal-completion' | 'workflows-start' | 'workflows-resume' | 'workflows-cancel' | 'workflows-update' | 'workflows-note' | 'workflows-evidence' | 'workflows-adopt' | 'workflows-execution';
export type GateVerdict = 'ALLOW' | 'DENY' | 'PENDING';
export interface DecisionBoundaries {
    readonly runtimeEpoch: number;
    readonly workspaceGeneration: number;
    readonly definitionsRevision: string;
    readonly storeRevision: string;
    readonly changeRevision: string;
    readonly evidenceRevision: string;
    readonly ownerFrontier: number;
    readonly evaluatedThrough: number;
}
export interface PreparedDecision {
    readonly scopeId: string;
    readonly operation: ProtectedOperation;
    readonly verdict: GateVerdict;
    readonly reason: string;
    readonly boundaries: DecisionBoundaries;
    readonly operationFingerprint: string;
    readonly expiresAt: number;
    readonly authorizationId?: string;
}
export interface GateRequest {
    readonly scopeId: string;
    readonly operation: ProtectedOperation;
    readonly operationFingerprint: string;
    readonly boundaries: DecisionBoundaries;
    readonly now: number;
}
export interface MutationReceipt {
    readonly ok: true;
    readonly requestId: string;
    readonly status: 'submitted' | 'accepted' | 'cancelled' | 'failed';
    readonly durable: boolean;
    readonly phase: RunPhase;
    readonly runId?: string;
    readonly reason?: string;
}
export type RunPhase = 'queued' | 'accepted' | 'admitted' | 'preparing-inputs' | 'snapshot-ready' | 'activating' | 'running' | 'completed' | 'failed' | 'cancelled';
export interface RuntimeLease {
    readonly ownerId: string;
    readonly epoch: number;
    readonly expiresAt: number;
    readonly storeRevision: string;
}
export interface HostProjectionDelta {
    readonly workspaceId: string;
    readonly runtimeEpoch: number;
    readonly definitionsRevision?: string;
    readonly storeRevision?: string;
    readonly decisions?: readonly PreparedDecision[];
    readonly invalidatedScopes?: readonly string[];
    readonly poisonedEventIds?: readonly string[];
    readonly resolvedEventIds?: readonly string[];
    readonly definitionsState?: DefinitionsState;
    readonly leases?: readonly RuntimeLease[];
}
export interface DefinitionsState {
    readonly state: 'idle' | 'loading' | 'ready' | 'empty' | 'failed';
    readonly revision: string;
    readonly error?: string;
}
export interface RuntimeMetricsSnapshot {
    readonly eventPersistLatencyMs: number;
    readonly eventApplyLatencyMs: number;
    readonly oldestPendingMs: number;
    readonly historyLoadMs: number;
    readonly historyVerifyMs: number;
    readonly singleflightJoinCount: number;
    readonly gitStatusMs: number;
    readonly gitDigestMs: number;
    readonly snapshotQueueWaitMs: number;
    readonly snapshotCopyMs: number;
    readonly snapshotCacheHitRatio: number;
    readonly leaseWaitMs: number;
    readonly schedulerQueueWaitMs: number;
}
export interface HandlerSpan {
    readonly handler: string;
    readonly ownWorkMs: number;
    readonly excludedNextMs: number;
    readonly excludedGuardMs: number;
    readonly budgetMs: number;
    readonly exceeded: boolean;
    readonly at: number;
}
/** Pure structural check; it never inspects the filesystem. */
export declare function validateWorkflowEvent(value: unknown): WorkflowEvent | undefined;
/** Returns false for absent, expired, or boundary-mismatched decisions. */
export declare function preparedDecisionAllows(decision: PreparedDecision | undefined, request: GateRequest): boolean;
export declare function submittedReceipt(requestId: string, runId?: string): MutationReceipt;
export declare function acceptedReceipt(requestId: string, runId: string, phase: RunPhase): MutationReceipt;
