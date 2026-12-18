import type { Context } from '@deepseek-ai/cordis';
import { type AutomationReceiptApi, type MergeGateApi, type ReviewStatusApi } from './implementation.js';
/**
 * Backlog-automation plugin: registers the machine-local job registry and the
 * shared Host machinery. Nothing runs at registration: no scan, timer, GitHub
 * call, or scheduled task, so a disabled row costs nothing.
 */
/** Cordis plugin name, equal to the package name. */
export declare const name = "@dsh-studio/plugin-backlog";
/** Services the registrations depend on. */
export declare const inject: string[];
/** Validate and bind the workflows review-status service contract. */
export declare function reviewStatusService(service: unknown): ReviewStatusApi | undefined;
/** Validate and bind the workflows automation-receipt service contract. */
export declare function automationReceiptService(service: unknown): AutomationReceiptApi | undefined;
/** Validate and bind the workflows merge-gate service contract. */
export declare function mergeGateService(service: unknown): MergeGateApi | undefined;
/** Register the on-demand skills and the shared Host tools; no scan runs at registration. */
export declare function apply(ctx: Context): void;
