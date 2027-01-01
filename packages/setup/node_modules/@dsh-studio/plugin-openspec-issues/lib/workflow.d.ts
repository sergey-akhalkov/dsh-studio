import type { WorkItemRecord } from './store.js';
import { type Phase } from './workflow-types.js';
export declare const OWNED_LABELS: readonly string[];
export type IntentDecision = {
    readonly kind: 'none';
} | {
    readonly kind: 'conflict';
    readonly phases: readonly Phase[];
} | {
    readonly kind: 'accept';
    readonly phase: Phase;
    readonly nextIteration: boolean;
} | {
    readonly kind: 'pending';
    readonly phase: Phase;
};
export declare function intentPhases(labels: readonly string[]): Phase[];
export declare function decideIntent(labels: readonly string[], item?: WorkItemRecord): IntentDecision;
export declare function phasePr(item: WorkItemRecord, phase: Phase, iteration?: number): WorkItemRecord['prs'][number] | undefined;
export declare function isCurrentPlanMerged(item: WorkItemRecord, targetBranch: string): boolean;
export declare function isImplementationMerged(item: WorkItemRecord, targetBranch: string): boolean;
export declare function isCurrentPhaseMergeConfirmed(item: WorkItemRecord, targetBranch: string): boolean;
export declare function prerequisitesMet(phase: Phase, item: WorkItemRecord, targetBranch: string): boolean;
export declare function labelsToAddForPublication(phase: Phase): string[];
export declare function labelsToRemoveForCompletion(phase: Phase): string[];
export declare function doneLabel(phase: Phase): string;
