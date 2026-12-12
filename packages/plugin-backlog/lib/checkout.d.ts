import type { CommandRunner } from './command.ts';
/**
 * The dedicated automation checkout: one clean clone beside the main checkout,
 * shared by the proposal, implementation, and monitor sessions. It is a plain
 * clone, never a linked worktree, so the worktree sweep never removes it and
 * no checkout the owner works in is touched.
 */
export interface ProvisionInput {
    /** The owner's main checkout that the clone starts from. */
    readonly mainRoot: string;
    /** The resolved automation checkout path. */
    readonly checkoutPath: string;
    readonly git: CommandRunner;
    readonly signal?: AbortSignal;
}
export interface ProvisionResult {
    readonly path: string;
    readonly created: boolean;
}
/**
 * Reuse a Git checkout at the configured path, or clone the main checkout into
 * it. Only the clone reads the main checkout; its working tree and index are
 * never written.
 */
export declare function provisionAutomationCheckout(input: ProvisionInput): Promise<ProvisionResult>;
