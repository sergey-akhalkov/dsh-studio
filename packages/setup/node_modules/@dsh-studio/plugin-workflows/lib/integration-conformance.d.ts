import { type GitRunner } from './git.js';
/**
 * The agent archive conformance gate: the current integration PASS must carry
 * an all-`met` conformance ledger covering the frozen delta specs' expected IDs,
 * and the record must bind the current plan and worktree digest. Older records
 * without a ledger are refused with the fresh-review remedy; archived history
 * and the user-clicked archive override stay untouched.
 */
export interface IntegrationConformanceInput {
    readonly workspace: string;
    readonly change: string;
    readonly runGit?: GitRunner;
}
export type IntegrationConformanceStatus = {
    readonly ok: true;
} | {
    readonly ok: false;
    readonly detail: string;
    readonly freshReview?: boolean;
};
export declare function integrationRecordPath(change: string): string;
export declare function integrationConformanceStatus(input: IntegrationConformanceInput): Promise<IntegrationConformanceStatus>;
/** The fresh-review remedy named by every conformance archive refusal. */
export declare function integrationFreshReviewRemedy(change: string): string;
