import type { SessionReviewObligation, SessionReviewRedFlag, SessionReviewRedFlagKind, SessionReviewRole } from './contracts.js';
/**
 * Deterministic Session Execution Review red flags (design D4). This module is
 * a pure function over already-observed Workflows facts: it reads review
 * rounds, execution events and tool/job observations, never calls a model,
 * and never mutates its input.
 */
export interface SessionReviewRedFlagThresholds {
    /** Identical failed attempts needed before a command is flagged. */
    readonly failedCommandRepeats: number;
    /** Active-time window without progress that marks an active agent stalled. */
    readonly stalledAfterMs: number;
    /** Age after which a blocked resource, worker or decision wait is long. */
    readonly longWaitMs: number;
    /** Review interval after which an open obligation or decision is stale. */
    readonly staleAfterMs: number;
    /** Elapsed interval over which effort must grow without verified progress. */
    readonly effortWindowMs: number;
}
export declare const SESSION_REVIEW_RED_FLAG_DEFAULTS: SessionReviewRedFlagThresholds;
/** One Workflows review round, mapped from a ReviewRecord or ReviewStageObservation. */
export interface RedFlagReviewRound {
    readonly id: string;
    readonly unitId: string;
    readonly verdict: 'PASS' | 'FINDINGS' | 'ERROR' | 'PENDING';
    readonly digest: string;
    readonly at: number;
    /** Reviewed worktree/change identity; falls back to digest when omitted. */
    readonly worktreeDigest?: string;
    readonly findings?: number;
}
/** One tool/job command observation, mapped from ShellResultObservation. */
export interface RedFlagCommandAttempt {
    readonly callId: string;
    /** Observed session that ran the command; attempts never combine across sessions. */
    readonly sessionId: string;
    readonly command: string;
    readonly at: number;
    readonly exitCode: number;
    readonly kind?: 'command' | 'build' | 'test';
    readonly output?: string;
    readonly failureSignature?: string;
    /** Relevant input identity; a different value clears an earlier repeat streak. */
    readonly changeDigest?: string;
}
export type RedFlagAgentState = 'active' | 'idle' | 'paused' | 'exited' | 'failed' | 'blocked' | 'completed' | 'stopped';
export interface RedFlagAgentObservation {
    readonly sessionId: string;
    readonly parentSessionId?: string;
    readonly role?: SessionReviewRole;
    readonly state: RedFlagAgentState;
    readonly lastProgressAt?: number;
    readonly openObligationIds?: readonly string[];
    readonly lastActivityKind?: string;
}
export interface RedFlagReadyLane {
    readonly laneId: string;
    readonly independent: boolean;
    readonly ready: boolean;
    readonly mode?: 'read' | 'write';
    readonly hasActiveWriter?: boolean;
    readonly blockedBy?: string;
}
export interface RedFlagCapacityObservation {
    readonly freeWriteSlots?: number;
    readonly freeRuntimeSlots?: number;
    readonly lanes: readonly RedFlagReadyLane[];
}
export type RedFlagWaitKind = 'resource' | 'worker' | 'decision' | 'gate' | 'other';
export interface RedFlagWaitObservation {
    readonly id: string;
    readonly kind: RedFlagWaitKind;
    readonly waitingSince: number;
    /** Defaults to true: an open wait blocks progress unless explicitly denied. */
    readonly progressBlocked?: boolean;
    readonly reason?: string;
    readonly owner?: string;
    readonly subject?: string;
}
export interface RedFlagGateObservation {
    readonly id: string;
    readonly name?: string;
    readonly status: 'open' | 'blocked' | 'passed' | 'failed' | 'waiting';
    readonly blockedAt?: number;
    readonly reason?: string;
    readonly nextAction?: string;
    readonly availableActions?: readonly string[];
    readonly owner?: string;
}
export interface RedFlagWorkflowTransition {
    readonly id: string;
    readonly workflowId?: string;
    readonly from: string;
    readonly to: string;
    readonly at: number;
    /** Result identity after the transition; omitted means unchanged. */
    readonly resultDigest?: string;
    /** Explicit marker that the transition produced a new result. */
    readonly resultChanged?: boolean;
}
export interface RedFlagClaimedFix {
    readonly id: string;
    readonly kind: SessionReviewRedFlagKind;
    readonly subject: string;
    readonly claimedAt: number;
    readonly evidence: string;
    /** Optional exact original fingerprint; defaults to kind + subject. */
    readonly flagFingerprint?: string;
}
export interface RedFlagEffortObservation {
    readonly subject?: string;
    readonly sessionId?: string;
    readonly baseline: {
        readonly at: number;
        readonly activeMs: number;
        readonly inputTokens?: number;
        readonly outputTokens?: number;
    };
    readonly current: {
        readonly at: number;
        readonly activeMs: number;
        readonly inputTokens?: number;
        readonly outputTokens?: number;
    };
    readonly lastVerifiedProgressAt?: number;
    readonly progress?: readonly {
        readonly at: number;
        readonly evidence: string;
    }[];
}
export interface RedFlagOwnerDecisionObservation {
    readonly id: string;
    readonly sessionId?: string;
    readonly question: string;
    readonly requestedAt: number;
    readonly status: 'open' | 'answered' | 'withdrawn';
    readonly answer?: string;
    readonly releaseCondition?: string;
    /** Defaults to true: an open owner decision blocks completion. */
    readonly blocksCompletion?: boolean;
    readonly owner?: string;
    readonly nextAction?: string;
}
export interface SessionReviewRedFlagInput {
    readonly now: number;
    /** Root tree owning the observed facts; emitted flags carry this ownership. */
    readonly rootSessionId?: string;
    readonly thresholds?: Partial<SessionReviewRedFlagThresholds>;
    readonly previousFlags?: readonly SessionReviewRedFlag[] | Readonly<Record<string, SessionReviewRedFlag>>;
    /** Workflows review records: repeated rounds, unchanged digests, FINDINGS loops. */
    readonly reviewRounds?: readonly RedFlagReviewRound[];
    /** Tool/job observations: failed command, build and test attempts. */
    readonly commandAttempts?: readonly RedFlagCommandAttempt[];
    /** Session tree observations: active, idle, exited and failed agents. */
    readonly agents?: readonly RedFlagAgentObservation[];
    readonly capacity?: RedFlagCapacityObservation;
    readonly waits?: readonly RedFlagWaitObservation[];
    readonly gates?: readonly RedFlagGateObservation[];
    /** Execution events: workflow state transitions and their result identity. */
    readonly transitions?: readonly RedFlagWorkflowTransition[];
    readonly claimedFixes?: readonly RedFlagClaimedFix[];
    readonly efforts?: readonly RedFlagEffortObservation[];
    readonly obligations?: readonly SessionReviewObligation[];
    readonly ownerDecisions?: readonly RedFlagOwnerDecisionObservation[];
}
export interface SessionReviewRedFlagCollection {
    /** Flags detected in the current observations; firstSeenAt survives reruns. */
    readonly active: readonly SessionReviewRedFlag[];
    /** Previously active flags no longer detected, now marked inactive. */
    readonly closed: readonly SessionReviewRedFlag[];
    /** Registry-ready map of active, closed and historically retained flags by id. */
    readonly redFlags: Readonly<Record<string, SessionReviewRedFlag>>;
}
/**
 * Collect deterministic Session Execution Review red flags. The function is
 * synchronous, model-free and side-effect-free; callers pass already observed
 * Workflows records/events/tool-job facts plus the previous flag set so
 * firstSeenAt and stable ids survive runs.
 */
export declare function collectSessionReviewRedFlags(input: SessionReviewRedFlagInput): SessionReviewRedFlagCollection;
