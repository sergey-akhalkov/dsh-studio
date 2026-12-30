import type { Context } from '@deepseek-ai/cordis';
/** The official OpenSpec workflow skills the panel hands off to. */
export declare const OFFICIAL_WORKFLOWS: {
    readonly explore: 'openspec-explore';
    readonly propose: 'openspec-propose';
    readonly applyChange: 'openspec-apply-change';
};
export type OfficialWorkflowName = keyof typeof OFFICIAL_WORKFLOWS;
export type OfficialWorkflowState = 'available' | 'missing' | 'overridden' | 'unknown';
export interface OfficialWorkflowObservation {
    readonly state: OfficialWorkflowState;
    readonly skill: string;
    readonly source?: string;
    readonly provider?: string;
}
export interface WorkflowAvailability {
    readonly complete: boolean;
    readonly workflows: Readonly<Record<OfficialWorkflowName, OfficialWorkflowObservation>>;
}
/**
 * Observe the effective official workflow skills without installing or changing
 * anything. Local winners keep their precedence; a local skill is reported as an
 * override when its provider does not identify itself as OpenSpec-managed.
 */
export declare function observeWorkflowAvailability(ctx: Context, workspace: string): Promise<WorkflowAvailability>;
