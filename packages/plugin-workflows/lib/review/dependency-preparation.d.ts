import type { GitRunner } from '../git.js';
import { type RuntimePriority } from '../runtime/contracts.js';
import { type CriticalPathPriority, type PreventivePreparation } from '../runtime/run-acceleration.js';
import { RuntimeScheduler } from '../runtime/scheduler.js';
import { type PreparedReviewInputs } from './preparation.js';
import { type ReviewContext, type ReviewContextInput } from './reviewer-efficiency.js';
import { type SnapshotKeyInput } from './snapshot-cache.js';
/**
 * Integrated review-preparation orchestrator. Independent history/recovery
 * verification, Git/digest, evidence/context lookup and snapshot inputs run as
 * one dependency graph inside a shared preventive-cache entry. Prewarm only
 * runs preparation at the lowest priority; only `prepare` consumes verified
 * inputs, and reviewer activation/publication stay with the caller.
 */
export type ReviewPreparationEvidence = ReviewContextInput['evidence'][number];
export type ReviewPreparationChangedFile = ReviewContextInput['changedFiles'][number];
export interface ReviewHistoryVerification {
    /** True only when complete history and recovery verification passed. */
    readonly verified: boolean;
    /** Revision the verification actually covered, recorded for consumer comparison. */
    readonly revision: string;
}
export interface PreparationStageContext {
    readonly identity: PreventivePreparation;
    readonly signal: AbortSignal;
    /** Effective priority: low during prewarm, critical-path-resolved otherwise. */
    readonly priority: RuntimePriority;
}
export type ReviewPreparationScope = Pick<PreventivePreparation, 'workspaceId' | 'scopeId'>;
export interface ReviewPreparationRequest<TSnapshot> {
    readonly identity: PreventivePreparation;
    /** Worktree refreshed by the default Git/digest branch. */
    readonly worktree: string;
    readonly runGit?: GitRunner;
    readonly reviewScope: string;
    readonly changeDigest: string;
    /** Dependency-aware boost: close work runs above integration/next-step above prewarm. */
    readonly blocks?: CriticalPathPriority['blocks'];
    readonly mandatoryPaths?: readonly string[];
    readonly mandatoryEvidenceIds?: readonly string[];
    /** Mandatory history/recovery verification; `verified: false` fails closed. */
    readonly verifyHistory: (context: PreparationStageContext) => ReviewHistoryVerification | Promise<ReviewHistoryVerification>;
    /** Mandatory snapshot inputs; `undefined`/`null` fails closed. */
    readonly prepareSnapshotInputs: (context: PreparationStageContext) => TSnapshot | Promise<TSnapshot>;
    /** Defaults to `prepareReviewInputs(worktree, runGit, { signal })`. */
    readonly prepareInputs?: (context: PreparationStageContext) => PreparedReviewInputs | Promise<PreparedReviewInputs>;
    readonly lookupEvidence?: (context: PreparationStageContext) => readonly ReviewPreparationEvidence[] | Promise<readonly ReviewPreparationEvidence[]>;
    readonly lookupChangedFiles?: (context: PreparationStageContext) => readonly ReviewPreparationChangedFile[] | Promise<readonly ReviewPreparationChangedFile[]>;
    /**
     * Per-consumer freshness verification for captured external inputs (change
     * artifacts, evidence, store revision). Worktree inputs are also rechecked
     * against the incremental index before this runs.
     */
    readonly verifyFreshness: (captured: PreventivePreparation, prepared: PreparedReviewPreparation<TSnapshot>) => boolean | Promise<boolean>;
}
export interface PreparedReviewPreparation<TSnapshot> {
    readonly identity: PreventivePreparation;
    readonly history: ReviewHistoryVerification;
    readonly inputs: PreparedReviewInputs;
    readonly snapshot: TSnapshot;
    readonly context: ReviewContext;
    readonly snapshotKeyInput: SnapshotKeyInput;
    readonly snapshotKey: string;
}
export declare class ReviewPreparationOrchestrator<TSnapshot> {
    private readonly cache;
    constructor(scheduler?: RuntimeScheduler);
    /** Discard shared preparation, including predictive work, for one scope. */
    invalidate(scope: ReviewPreparationScope): boolean;
    /**
     * Low-priority predictive preparation. Never verifies freshness for a
     * consumer and never exposes prepared data, so it cannot authorize a review.
     * shortcut: an already-running prewarm cannot be preempted (only queued work
     * is promoted), upgrade if active predictive I/O must yield to close work.
     */
    prewarm(request: ReviewPreparationRequest<TSnapshot>): Promise<void>;
    /**
     * Ensure shared preparation at the critical-path priority and return it only
     * after captured worktree inputs and caller-provided freshness verify.
     */
    prepare(request: ReviewPreparationRequest<TSnapshot>, signal?: AbortSignal): Promise<PreparedReviewPreparation<TSnapshot>>;
    private prepareInputsFor;
    private isFresh;
    private run;
}
