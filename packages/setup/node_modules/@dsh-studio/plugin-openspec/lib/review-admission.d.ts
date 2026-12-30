import { type ReviewerId } from './reviewers.js';
export type CanonicalReviewState = 'incomplete' | 'pending' | 'findings' | 'stale' | 'pass';
export type SessionReviewOverlay = 'reviewing' | 'unavailable' | 'draft' | 'cancelled';
export type EffectiveReviewState = CanonicalReviewState | SessionReviewOverlay;
export type OverlayAction = 'start-review' | 'review-unavailable' | 'discuss-draft' | 'cancel-review' | 'retry-review';
export interface ParsedReviewRecord {
    readonly ok: true;
    readonly reviewer: string;
    readonly session: string | null;
    readonly reviewedCommit: string;
    readonly verdict: 'PASS' | 'FINDINGS';
    readonly findings: string | null;
}
export interface InvalidReviewRecord {
    readonly ok: false;
    readonly reason: string;
}
export type ReviewRecordParse = ParsedReviewRecord | InvalidReviewRecord;
export interface CanonicalAdmissionEvidence {
    readonly complete: boolean;
    readonly currentDigest: string;
    readonly record: ReviewRecordParse | null;
    readonly recordCommitted: boolean;
    readonly reviewedDigest: string | null;
    readonly reviewedCommitResolved: boolean;
}
export interface CanonicalAdmission {
    readonly state: CanonicalReviewState;
    readonly reason: string;
    readonly reviewer?: string;
    readonly reviewedCommit?: string;
    readonly findings?: string | null;
}
export interface PlanInputCollection {
    readonly complete: boolean;
    readonly skipSpecs: boolean;
    readonly missing: readonly string[];
    readonly files: ReadonlyMap<string, Uint8Array>;
}
export interface CollectPlanInputOptions {
    readonly trackedApproved?: readonly string[];
}
export interface CallableReviewer {
    readonly reviewer: ReviewerId;
    readonly tool: string;
    readonly fallback: boolean;
}
/** Only these paths belong to the plan digest; delivery evidence never does. */
export declare function isPlanInputPath(path: string): boolean;
export declare function hashPlanInputs(files: ReadonlyMap<string, Uint8Array | string>): string;
/** Read the allowlisted plan inputs from a working tree. */
export declare function collectPlanInputs(changeDir: string, options?: CollectPlanInputOptions): Promise<PlanInputCollection>;
/** Parse the portable Markdown review record; unknown verdicts never pass. */
export declare function parseSpecReviewRecord(text: string): ReviewRecordParse;
/** Derive canonical revision admission without using any session's availability. */
export declare function evaluateCanonicalAdmission(evidence: CanonicalAdmissionEvidence): CanonicalAdmission;
/** Pick the first candidate callable on this session's effective tool surface. */
export declare function selectCallableReviewer(preferred: ReviewerId, isCallable: (tool: string) => boolean): CallableReviewer | null;
/** Canonical PASS wins; otherwise the session overlay wins over canonical non-PASS state. */
export declare function resolveEffectiveReviewState(canonical: CanonicalReviewState, overlay: SessionReviewOverlay | undefined): EffectiveReviewState;
/** Explicit overlay transitions; draft/cancelled persist until an explicit retry. */
export declare function transitionOverlay(current: SessionReviewOverlay | undefined, action: OverlayAction): SessionReviewOverlay | undefined;
/** Per-session overlay table; a change's overlay in one session never touches another. */
export type SessionOverlayChange = {
    readonly kind: 'transition';
    readonly sessionId: string;
    readonly change: string;
    readonly overlay: SessionReviewOverlay;
} | {
    readonly kind: 'clear';
    readonly sessionId: string;
    readonly change: string;
} | {
    readonly kind: 'clear-change';
    readonly change: string;
};
export declare class SessionOverlayTable {
    #private;
    constructor(onChange?: (change: SessionOverlayChange) => void);
    get(sessionId: string, change: string): SessionReviewOverlay | undefined;
    transition(sessionId: string, change: string, action: OverlayAction): SessionReviewOverlay | undefined;
    /** Restore one persisted overlay without notifying the write callback. */
    restore(sessionId: string, change: string, overlay: SessionReviewOverlay): void;
    entries(): Array<{
        readonly sessionId: string;
        readonly change: string;
        readonly overlay: SessionReviewOverlay;
    }>;
    clearChange(change: string): void;
    clear(sessionId: string, change: string): void;
}
/** Plan-input digest of one change at a commit; null when the tree cannot be read. */
export declare function planInputDigestAtCommit(workspace: string, change: string, commit: string): Promise<string | null>;
/** Read a change's canonical admission from its working tree, record and Git history. */
export declare function readCanonicalAdmission(workspace: string, change: string): Promise<CanonicalAdmission>;
/** Read canonical spec-review admission from an archived change folder. */
export declare function readArchivedCanonicalAdmission(workspace: string, archivedName: string, change: string): Promise<CanonicalAdmission>;
/**
 * Archived integration admission compares the reviewed active tree with the
 * working archive folder (so the archive move itself is not a stale change),
 * and checks implementation-input changes outside that folder normally.
 */
export declare function readArchivedIntegrationAdmission(workspace: string, archivedName: string, change: string): Promise<CanonicalAdmission>;
export declare function isImplementationInputPath(path: string): boolean;
/**
 * Read integration-review admission against the reviewed working-tree commit.
 * Currentness is equivalent to an implementation-input digest comparison: every
 * tracked code/test/spec/task-text/asset difference (committed or uncommitted)
 * stales, while `reviews/**`, delivery evidence and checkbox-only task changes
 * are excluded.
 */
export declare function readIntegrationAdmission(workspace: string, change: string): Promise<CanonicalAdmission>;
