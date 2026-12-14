import type { CommandRunner } from './command.js';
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
/** Compare two paths the way the platform does. */
export declare function samePath(left: string, right: string): boolean;
/**
 * Reuse a Git checkout at the configured path, or clone the main checkout's
 * repository remote into it. Only the remote is read; the main checkout's
 * working tree and index are never written.
 */
export declare function provisionAutomationCheckout(input: ProvisionInput): Promise<ProvisionResult>;
/**
 * Validate the configured checkout before bootstrap or sync writes anything:
 * it must be a plain clone root of the repository remote, never the main
 * checkout, a directory inside it, a subdirectory of another checkout, or a
 * linked worktree.
 */
export declare function validateAutomationCheckout(input: ProvisionInput): Promise<string>;
/** The branch and revision HEAD names in one checkout. */
export interface CheckoutHead {
    readonly branch: string;
    readonly revision: string;
}
/**
 * Read the branch and revision HEAD names without writing the checkout. A
 * resumed operation compares both with what it selected, because waiting for
 * the owner released the checkout lock and another session may have moved the
 * shared checkout meanwhile.
 */
export declare function readCheckoutHead(input: {
    readonly root: string;
    readonly git: CommandRunner;
    readonly signal?: AbortSignal;
}): Promise<CheckoutHead>;
