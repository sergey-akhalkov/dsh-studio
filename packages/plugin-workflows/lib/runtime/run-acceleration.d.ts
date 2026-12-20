import { type RuntimePriority } from './contracts.js';
import { type RuntimeJob, RuntimeScheduler } from './scheduler.js';
export interface CriticalPathPriority {
    readonly dependsOn?: readonly string[];
    readonly priority?: RuntimePriority;
    readonly blocks?: 'close' | 'integration' | 'next-step';
}
/** Topological order, with urgency inherited transitively by each blocker. */
export declare function resolveCriticalPath(graph: Readonly<Record<string, CriticalPathPriority>>): Map<string, RuntimePriority>;
export type DependencyGraph<Results extends Record<string, unknown> = Record<string, unknown>> = {
    readonly [K in keyof Results]: CriticalPathPriority & {
        readonly run: (context: {
            readonly signal: AbortSignal;
            readonly priority: RuntimePriority;
            readonly inputs: Readonly<Partial<NoInfer<Results>>>;
        }) => Results[K] | Promise<Results[K]>;
    };
};
/** Activation can itself be a node, independent of unrelated background work. */
export declare function runDependencyGraph<Results extends Record<string, unknown>>(graph: DependencyGraph<Results>, signal?: AbortSignal): Promise<Results>;
interface PreparationScope {
    readonly workspaceId: string;
    readonly scopeId: string;
}
export interface PreventivePreparation extends PreparationScope {
    readonly generation: number;
    readonly inputDigest: string;
}
/** One shared, non-authoritative input per scope. Only consume exposes data. */
export declare class PreventiveCache<T> {
    private readonly scheduler;
    private readonly entries;
    constructor(scheduler?: RuntimeScheduler);
    prewarm(input: PreventivePreparation, work: RuntimeJob<T>['run']): Promise<void>;
    prepare(input: PreventivePreparation, work: RuntimeJob<T>['run'], priority?: RuntimePriority): Promise<void>;
    private schedule;
    consume(current: PreventivePreparation, isFresh: (captured: PreventivePreparation, data: T) => boolean | Promise<boolean>, signal?: AbortSignal): Promise<T>;
    invalidate(scope: PreparationScope): boolean;
    cancel(scope: PreparationScope): boolean;
}
export type ReviewTrigger = {
    /** Exact shared base identity, including worktree and input revision. */
    readonly preparationKey: string;
    /** Changes on repair or re-review. */
    readonly round: string;
} & ({
    readonly taskId: string;
} | {
    readonly phase: 'spec' | 'integration';
});
export interface PlannedReview {
    readonly idempotencyKey: string;
    readonly round: string;
    readonly taskIds: readonly string[];
    readonly sectionKey?: string;
    readonly phase?: 'spec' | 'integration';
}
export interface ReviewBatchPolicy {
    readonly workspaceId: string;
    readonly change: string;
    /** Only existing, selectable sections, with their full checked coverage. */
    readonly sections: readonly {
        readonly key: string;
        readonly covered: readonly {
            readonly id: string;
        }[];
    }[];
}
/** Group only the shared preparation. Each unit still needs its own admission and verification. */
export declare function planReviewBatches(policy: ReviewBatchPolicy, triggers: readonly ReviewTrigger[]): {
    preparationKey: string;
    reviews: PlannedReview[];
}[];
export {};
