/**
 * Pure Goal Controller state, validation, and ordered decision policy.
 *
 * Everything in this module is synchronous and side-effect free: persistence,
 * Goal Service mutations, timers, and round dispatch belong to the Host entry.
 */
export declare const EXECUTION_STATES: readonly ["READY", "RUNNING", "RETRY_WAIT", "WAITING_USER", "PAUSED", "COMPLETED"];
export type ExecutionState = (typeof EXECUTION_STATES)[number];
export declare const DEFAULT_RETRY_DELAYS_MS: readonly number[];
export declare const DEFAULT_LEASE_MS = 120000;
export declare const DEFAULT_RECONCILE_INTERVAL_MS = 30000;
export declare const DEFAULT_ROUND_CEILING_INCREMENT = 1000;
export interface GoalLike {
    readonly id: string;
    readonly revision: number;
    readonly objective: string;
    readonly phase: 'active' | 'paused' | 'blocked' | 'complete';
    readonly blockedReason?: {
        readonly code: string;
        readonly message: string;
    };
    readonly roundsStarted: number;
    readonly maxGoalRounds: number;
    readonly updatedAt?: number;
}
export interface Attempt {
    readonly id: string;
    readonly messageId: string;
    readonly goalId: string;
    readonly revision: number;
    readonly round: number;
    readonly claimedAt: number;
    readonly leaseExpiresAt: number;
    readonly status: 'queued' | 'admitted';
    readonly admittedAt?: number;
    readonly turn?: number;
}
export declare const BLOCKER_CATEGORIES: readonly ["payment", "login", "mfa", "physical-access", "owner-held-data", "authority"];
export type BlockerCategory = (typeof BLOCKER_CATEGORIES)[number];
export interface ValidatedBlocker {
    readonly category: BlockerCategory;
    readonly action: string;
    readonly ownerOnlyReason: string;
    readonly alternativesChecked: readonly string[];
    readonly dependentWork: readonly string[];
    readonly evidence: readonly string[];
    readonly validatedAt: number;
    readonly revision: number;
}
export interface BlockerCheck {
    readonly ok: boolean;
    readonly reason?: string;
    readonly unavailable?: boolean;
}
export interface CompletionEvidence {
    readonly criterion: string;
    readonly evidence: string;
    readonly kind: 'file' | 'check' | 'workflow' | 'assessment' | 'checkpoint';
    readonly ref?: string;
    readonly digest?: string;
    readonly current?: boolean;
    readonly revision?: number;
}
export interface UncertainEffect {
    readonly tool: string;
    readonly resource?: string;
    readonly fingerprint?: string;
}
export interface VerificationProposal {
    readonly source: 'model' | 'checkpoint' | 'semantic';
    readonly evidence: readonly CompletionEvidence[];
    readonly revision: number;
    readonly proposedAt: number;
}
export interface VerificationResult {
    readonly verified: boolean;
    readonly missing?: readonly string[];
    /** Criteria that cannot be established mechanically and require bounded semantic evaluation. */
    readonly semanticNeeded?: readonly string[];
    /** Criteria whose mechanical proof is missing or invalid and cannot be overridden semantically. */
    readonly mechanicalGaps?: readonly string[];
    readonly optionalImprovements?: readonly string[];
    readonly malformed?: boolean;
    readonly unavailable?: boolean;
    readonly scopeChanges?: readonly string[];
}
export interface VerificationState {
    readonly proposalId?: string;
    readonly proposalRevision: number;
    readonly source: 'model' | 'checkpoint' | 'semantic';
    readonly evidence: readonly CompletionEvidence[];
    readonly requestedAt: number;
    readonly attempt: number;
    readonly result?: VerificationResult;
}
export interface LastDecision {
    readonly at: number;
    readonly code: string;
    readonly reason: string;
    readonly detail?: string;
}
export interface ExecutionRecord {
    readonly v: 1;
    readonly sessionId: string;
    readonly goalId: string;
    readonly revision: number;
    readonly objective: string;
    readonly criteria: readonly string[];
    readonly state: ExecutionState;
    readonly attempt?: Attempt;
    readonly nextDueAt?: number;
    readonly nextAction?: string;
    readonly lastDecision: LastDecision;
    readonly blocker?: ValidatedBlocker;
    readonly outstandingDependency?: ValidatedBlocker;
    readonly verification?: VerificationState;
    readonly pendingGoalAction?: PendingGoalAction;
    readonly pendingWorkerEvidence?: readonly PendingWorkerEvidence[];
    readonly pendingBlockerCheck?: {
        readonly proposal: Record<string, unknown>;
        readonly nextDueAt: number;
    };
    readonly restoreMaxGoalRounds?: number;
    readonly corrections: readonly string[];
    readonly progress: readonly string[];
    readonly explicitRoundLimit?: number;
    readonly uncertainEffects?: readonly UncertainEffect[];
    readonly technicalWaitUntil?: number;
    readonly retryCount: number;
    readonly lastFailureSignature?: string;
    readonly repeatedFailureCount: number;
    readonly lastAttemptId?: string;
    readonly pausedAt?: number;
    readonly stoppedAt?: number;
    readonly completedAt?: number;
}
export type PendingGoalAction = {
    readonly kind: 'pause';
} | {
    readonly kind: 'resume';
    readonly independent?: boolean;
} | {
    readonly kind: 'edit-cap';
    readonly maxGoalRounds: number;
};
export interface PendingWorkerEvidence {
    readonly detail?: string;
    readonly evidence?: readonly string[];
    readonly technicalWaitUntil?: number;
    readonly failures?: number;
    readonly retryAt?: number;
}
export type OutcomeKind = 'completed' | 'max-tokens' | 'aborted-user' | 'aborted-technical' | 'provider-error' | 'queue-rejected' | 'prompt-rejected' | 'persistence-failure' | 'worker-error' | 'guard-reset' | 'unknown';
export interface TurnEndLike {
    readonly kind: string;
    readonly reason?: {
        readonly kind?: string;
        readonly reason?: string;
    };
    readonly error?: {
        readonly code?: string;
        readonly message?: string;
        readonly providerRetryAfterMs?: number;
    };
}
export declare function classifyTurnEnd(reason: TurnEndLike): {
    outcome: OutcomeKind;
    detail?: string;
    retryAfterMs?: number;
};
export interface DependencyReference {
    readonly category: BlockerCategory;
    readonly action: string;
}
export interface ControllerEventBase {
    readonly goalId?: string;
    readonly revision?: number;
    readonly attemptId?: string;
    readonly independentWork?: boolean;
    /** Index of the queued worker evidence selected for assessment. */
    readonly pendingEvidenceIndex?: number;
    /** Optional binding for a dependency-resolution proof. */
    readonly dependency?: DependencyReference;
}
export type ControllerEvent = (ControllerEventBase & {
    readonly kind: 'startup' | 'reconcile' | 'timer' | 'owner-message' | 'owner-input' | 'worker-event' | 'guard-reset' | 'checkpoint';
    readonly detail?: string;
    readonly evidence?: readonly string[];
    readonly technicalWaitUntil?: number;
    readonly blockerResolved?: boolean;
    readonly independentWorkAction?: string;
    readonly workerAssessmentComplete?: boolean;
    readonly pendingEvidenceRetry?: boolean;
    readonly workerAssessmentUnavailable?: boolean;
}) | (ControllerEventBase & {
    readonly kind: 'attempt-admitted';
    readonly attemptId?: string;
    readonly turn?: number;
}) | (ControllerEventBase & {
    readonly kind: 'round-end';
    readonly attemptId?: string;
    readonly outcome: OutcomeKind;
    readonly detail?: string;
    readonly evidence?: readonly string[];
    readonly retryAfterAt?: number;
    readonly effects?: readonly UncertainEffect[];
    readonly failedApproach?: string;
    readonly failureDetail?: string;
    readonly verifiedResources?: readonly string[];
}) | (ControllerEventBase & {
    readonly kind: 'completion-proposal';
    readonly source: 'model' | 'checkpoint' | 'semantic';
    readonly evidence: readonly CompletionEvidence[];
}) | (ControllerEventBase & {
    readonly kind: 'blocker-proposal';
    readonly raw: unknown;
}) | (ControllerEventBase & {
    readonly kind: 'verification-result';
    readonly proposalId?: string;
    readonly proposalRevision: number;
    readonly result: VerificationResult;
}) | (ControllerEventBase & {
    readonly kind: 'owner-stop' | 'owner-pause' | 'owner-clear' | 'goal-changed';
    readonly operation?: string;
}) | (ControllerEventBase & {
    readonly kind: 'owner-resume';
    readonly blockerResolved?: boolean;
    readonly goalPhase?: GoalLike['phase'];
}) | (ControllerEventBase & {
    readonly kind: 'dependency-cleared';
    readonly evidence?: readonly string[];
    readonly blockerResolved?: boolean;
}) | (ControllerEventBase & {
    readonly kind: 'effect-verified';
    readonly tool?: string;
    readonly resource?: string;
});
export interface AdmissionEvidence {
    readonly state: 'not-admitted' | 'admitted' | 'settled' | 'unavailable';
    readonly outcome?: OutcomeKind;
    readonly detail?: string;
    readonly evidence?: readonly string[];
    readonly effects?: readonly UncertainEffect[];
    readonly retryAfterMs?: number;
    readonly turn?: number;
    readonly settledAt?: number;
    readonly failedApproach?: string;
    readonly failureDetail?: string;
    readonly verifiedResources?: readonly string[];
}
export interface DecisionOptions {
    readonly now: number;
    readonly sessionId?: string;
    readonly retryDelaysMs?: readonly number[];
    readonly roundCeilingIncrement?: number;
    readonly leaseMs?: number;
    readonly random?: () => number;
    readonly nextId?: () => string;
    readonly explicitRoundLimit?: number;
    readonly admission?: AdmissionEvidence;
    readonly inboxHasMessage?: boolean;
    readonly agentRunning?: boolean;
    readonly blockerCheck?: BlockerCheck;
    readonly blockerResolved?: boolean;
    readonly technicalWaitUntil?: number;
    readonly retryAfterAt?: number;
    readonly reconcileIntervalMs?: number;
    readonly ownerResumeConfirmed?: boolean;
    readonly ownerResumePending?: boolean;
    readonly ownerBlockStale?: boolean;
    readonly objectiveChanged?: boolean;
    readonly historyUnavailable?: boolean;
}
export type GoalAction = {
    readonly kind: 'pause';
} | {
    readonly kind: 'block';
    readonly code: string;
    readonly message: string;
} | {
    readonly kind: 'complete';
} | {
    readonly kind: 'resume';
} | {
    readonly kind: 'edit-cap';
    readonly maxGoalRounds: number;
};
export interface Decision {
    readonly record?: ExecutionRecord;
    readonly changed: boolean;
    readonly startAttempt: boolean;
    readonly cancelAttempt?: boolean;
    readonly technicalCancel?: boolean;
    readonly goalAction?: GoalAction;
    readonly verify?: boolean;
    readonly scheduleAt?: number;
    readonly reason: string;
}
export declare function projectPhase(state: ExecutionState): GoalLike['phase'];
export declare function hasAutomaticAction(record: ExecutionRecord): boolean;
/** Report invariant violations for the unfinished-goal obligation. */
export declare function invariantViolations(record: ExecutionRecord, now: number): string[];
export declare function retryDelayMs(retryCount: number, delaysMs?: readonly number[], random?: () => number): number;
export declare function parseBlockerProposal(raw: unknown): {
    ok: true;
    proposal: Record<string, unknown>;
} | {
    ok: false;
    reason: string;
};
/** Strict wire contract for an independent blocker check conclusion. */
export declare function normalizeBlockerCheck(value: unknown): BlockerCheck | undefined;
/** Strict wire contract for mechanical, external, and semantic verification results. */
export declare function normalizeVerificationResult(value: unknown): VerificationResult | undefined;
export type BlockerValidation = {
    ok: true;
    blocker: ValidatedBlocker;
} | {
    ok: false;
    reason: string;
    nextAction: string;
    retryable?: boolean;
};
export declare function validateBlockerProposal(proposal: Record<string, unknown>, goal: GoalLike, now: number, check?: BlockerCheck): BlockerValidation;
/** Default mechanical verification: current structured evidence must cover every criterion. */
export declare function defaultVerify(goal: GoalLike, criteria: readonly string[], verification: VerificationProposal): VerificationResult;
export declare function createRecord(sessionId: string, goal: GoalLike, now: number, explicitRoundLimit?: number): ExecutionRecord;
/** Normalize a workspace resource name for uncertainty identity checks. */
export declare function normalizeEffectResource(value: string): string;
/** Rebuild a validated owner dependency recorded by the Goal Service after a lost record. */
export declare function restoreOwnerBlocker(goal: GoalLike, now: number, validatedAt?: number): ValidatedBlocker;
export declare function decide(input: {
    readonly goal?: GoalLike;
    readonly previous?: ExecutionRecord;
    readonly event: ControllerEvent;
    readonly options: DecisionOptions;
}): Decision;
/** Build the wake context for one admitted goal round. */
export declare function buildRoundContext(record: ExecutionRecord, goal: GoalLike, _previous?: ExecutionRecord): string;
/** Read-only status projection; never mutates state or starts work. */
export interface GoalStatusProjection {
    readonly state: ExecutionState | 'absent';
    readonly phase: GoalLike['phase'] | 'absent';
    readonly nextDueAt?: number;
    readonly nextAction?: string;
    readonly requiredOwnerAction?: string;
    readonly attemptId?: string;
    readonly revision?: number;
}
export declare function projectStatus(record: ExecutionRecord | undefined): GoalStatusProjection;
export declare function validatePersistedRecord(value: unknown): value is ExecutionRecord;
