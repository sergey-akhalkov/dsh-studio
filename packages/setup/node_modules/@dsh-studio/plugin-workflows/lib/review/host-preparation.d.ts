import { type GitRunner } from '../git.js';
import type { CriticalPathPriority, PreventivePreparation } from '../runtime/run-acceleration.js';
import { type PreparationStageContext, type PreparedReviewPreparation, type ReviewHistoryVerification, type ReviewPreparationChangedFile, type ReviewPreparationEvidence } from './dependency-preparation.js';
/**
 * Host adapter for the dependency-graph review preparation orchestrator.
 * Preparation identities are scoped per review unit and invalidated by the
 * host watcher/tool writes; prewarm only warms shared indexes/history and
 * never creates snapshots, leases or authority.
 */
export interface HostReviewPreparationInput<TSnapshot> {
    readonly workspace: string;
    readonly scopeId: string;
    readonly inputDigest: string;
    readonly reviewScope: string;
    readonly changeDigest: string;
    readonly worktree?: string;
    readonly runGit?: GitRunner;
    readonly blocks?: CriticalPathPriority['blocks'];
    readonly mandatoryPaths?: readonly string[];
    readonly mandatoryEvidenceIds?: readonly string[];
    readonly verifyHistory: (context: PreparationStageContext) => ReviewHistoryVerification | Promise<ReviewHistoryVerification>;
    readonly prepareSnapshotInputs: (context: PreparationStageContext) => TSnapshot | Promise<TSnapshot>;
    readonly lookupEvidence?: (context: PreparationStageContext) => readonly ReviewPreparationEvidence[] | Promise<readonly ReviewPreparationEvidence[]>;
    readonly lookupChangedFiles?: (context: PreparationStageContext) => readonly ReviewPreparationChangedFile[] | Promise<readonly ReviewPreparationChangedFile[]>;
    readonly verifyFreshness: (captured: PreventivePreparation, prepared: PreparedReviewPreparation<TSnapshot>) => boolean | Promise<boolean>;
}
export interface HostReviewPreparationOptions {
    /** Background full-reconciliation period per tracked worktree; 0 disables it. */
    readonly reconcileIntervalMs?: number;
}
export declare class HostReviewPreparation<TSnapshot> {
    private readonly orchestrator;
    private readonly scopes;
    private readonly generations;
    private readonly reconcileIntervalMs;
    private readonly reconcilers;
    constructor(options?: HostReviewPreparationOptions);
    generationOf(workspace: string): number;
    prepare(input: HostReviewPreparationInput<TSnapshot>, signal?: AbortSignal): Promise<PreparedReviewPreparation<TSnapshot>>;
    prewarm(input: HostReviewPreparationInput<TSnapshot>): Promise<void>;
    invalidate(workspace: string, _paths?: readonly string[]): boolean;
    dispose(): void;
    private track;
    private startReconciliation;
    private requestFor;
}
export interface HostPreparationInvalidator {
    invalidate(workspace: string, paths?: readonly string[]): boolean;
}
export declare function registerHostPreparationInvalidator(invalidator: HostPreparationInvalidator): () => void;
/** Mirror host watcher/tool input invalidation into every active preparation graph. */
export declare function invalidateHostReviewPreparation(workspace: string, paths?: readonly string[]): void;
