import { type ExecutionRegistryState, type SessionReviewAction, type SessionReviewBottleneck, type SessionReviewFinding, type SessionReviewObligation, type SessionReviewObservationInput, type SessionReviewObservedSession, type SessionReviewRecord, type SessionReviewRedFlag, type SessionReviewRegistryState, type SessionReviewRemedyOutcome, type SessionReviewSemanticResult, type SessionReviewUsage } from './contracts.js';
/** Redact secrets and private absolute paths before review text is stored or sent. */
export declare function sanitizeSessionReviewText(value: string, max: number): string;
export declare function emptySessionReviewState(): SessionReviewRegistryState;
export declare function sessionReviewState(state: ExecutionRegistryState): SessionReviewRegistryState;
export interface SessionReviewMutation {
    readonly state: SessionReviewRegistryState;
    readonly changed: boolean;
    readonly session?: SessionReviewObservedSession;
}
/**
 * Rebase persisted active clocks on the first touch after a Host restart. The
 * offline gap is not active work and is never added to accumulated time.
 */
export declare function rebaseSessionReviewClocks(state: SessionReviewRegistryState, now: number): SessionReviewRegistryState;
/**
 * Advance durable active time for every live session in a workspace. A due
 * threshold is recorded at its active-time boundary and is never pushed back by
 * later events or ordinary reconciliation.
 */
export declare function advanceSessionReviewClocks(state: SessionReviewRegistryState, now: number, intervalMs: number, onlyRootSessionId?: string): SessionReviewRegistryState;
/** Record a root prompt or a child session without requiring authorization or a goal. */
export declare function observeSessionReview(state: SessionReviewRegistryState, input: SessionReviewObservationInput, now: number, intervalMs: number): SessionReviewMutation;
export interface SessionReviewActivityMutation {
    readonly state: SessionReviewRegistryState;
    readonly changed: boolean;
    readonly dueRoots: readonly string[];
}
/** Advance clocks, record progress/tokens, and pause only for verified owner waits. */
export declare function recordSessionReviewActivity(state: SessionReviewRegistryState, input: {
    readonly workspaceId: string;
    readonly sessionId: string;
    readonly kind?: string;
    readonly tokens?: {
        readonly input: number;
        readonly output: number;
        readonly unknown?: boolean;
    };
    readonly progress?: boolean;
    readonly waitingForOwner?: boolean;
    readonly observedAt?: number;
}, now: number, intervalMs: number): SessionReviewActivityMutation;
/** Pause only a verified sole owner wait and retain accumulated time/obligations. */
export declare function pauseSessionReview(state: SessionReviewRegistryState, rootSessionId: string, now: number, reason: 'owner_decision' | 'external_wait'): SessionReviewRegistryState;
/** Stop or complete a session and its subtree; pending records remain readable. */
export declare function closeSessionReview(state: SessionReviewRegistryState, sessionId: string, status: 'stopped' | 'completed', now: number, reason?: 'completion' | 'stop' | 'disabled'): SessionReviewRegistryState;
/** Clear due flags after a review capture claimed every due session. */
export declare function claimDueSessions(state: SessionReviewRegistryState, rootSessionId: string, now: number): SessionReviewRegistryState;
export interface SessionReviewCapture {
    readonly reviewId: string;
    readonly rootSessionId: string;
    readonly workspaceId: string;
    readonly capturedAt: number;
    readonly triggerSessionIds: readonly string[];
    readonly treeSessionIds: readonly string[];
    readonly cause: SessionReviewRecord['cause'];
    readonly inputDigest: string;
    readonly ownerRequests: readonly {
        readonly id: string;
        readonly sessionId: string;
        readonly sessionIdRoot: string;
        readonly text: string;
        readonly sourceEventId?: string;
        readonly observedAt: number;
    }[];
    readonly obligations: readonly {
        readonly id: string;
        readonly sessionId: string;
        readonly description: string;
        readonly requiresOwnerDecision?: boolean;
        readonly owner?: string;
        readonly nextAction?: string;
    }[];
    readonly sessions: readonly {
        readonly sessionId: string;
        readonly parentSessionId?: string;
        readonly role: SessionReviewObservedSession['role'];
        readonly activeMs: number;
        readonly due: boolean;
        readonly status: SessionReviewObservedSession['status'];
        readonly childDelegation: SessionReviewObservedSession['childDelegation'];
    }[];
    readonly redFlags: readonly SessionReviewRedFlag[];
    readonly priorFindings: readonly SessionReviewFinding[];
    readonly priorActions: readonly SessionReviewAction[];
    readonly bottlenecks: readonly SessionReviewBottleneck[];
    readonly remedyOutcomes: readonly SessionReviewRemedyOutcome[];
    readonly capacity: {
        readonly activeSessions: number;
        readonly pausedSessions: number;
        readonly activeManagedLanes: number;
        readonly capacityWaits: readonly string[];
    };
    readonly prompt: string;
    readonly storedPreview: string;
}
export type SessionReviewCaptureResult = {
    readonly ok: true;
    readonly capture: SessionReviewCapture;
} | {
    readonly ok: false;
    readonly reason: string;
    readonly rootSessionId: string;
    readonly inputDigest: string;
    readonly triggerSessionIds: readonly string[];
};
/** Build a frozen, bounded, redacted full-tree review capture for one root tree. */
export declare function captureSessionReview(state: SessionReviewRegistryState, rootSessionId: string, now: number, options?: {
    readonly executionState?: ExecutionRegistryState;
    readonly reviewId?: string;
    readonly triggerSessionIds?: readonly string[];
}): SessionReviewCaptureResult;
export interface ValidatedSessionReview {
    readonly result: SessionReviewSemanticResult;
    readonly coveredObligations: readonly string[];
    readonly uncoveredObligations: readonly string[];
    readonly missingObligations: readonly SessionReviewObligation[];
    readonly findings: readonly SessionReviewFinding[];
    readonly actions: readonly SessionReviewAction[];
    readonly bottlenecks: readonly SessionReviewBottleneck[];
}
export type SessionReviewValidation = {
    readonly ok: true;
    readonly value: ValidatedSessionReview;
} | {
    readonly ok: false;
    readonly reason: string;
};
/**
 * Validate observational coverage against the frozen capture and evidence. This
 * never requires or creates an AuthorizationRecord or executionId.
 */
export declare function validateSessionReviewResult(capture: SessionReviewCapture, raw: unknown, now: number): SessionReviewValidation;
export declare function sessionReviewUsage(cause: SessionReviewRecord['cause'], raw: unknown, retries: number): SessionReviewUsage;
export declare function appendSessionReviewRecord(state: SessionReviewRegistryState, record: SessionReviewRecord): SessionReviewRegistryState;
export declare function applyValidatedSessionReview(state: SessionReviewRegistryState, capture: SessionReviewCapture, value: ValidatedSessionReview, record: SessionReviewRecord, now: number): SessionReviewRegistryState;
export declare function replaceRedFlags(state: SessionReviewRegistryState, flags: readonly SessionReviewRedFlag[]): SessionReviewRegistryState;
