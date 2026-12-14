import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools';
import type { BacklogConfig } from './config.js';
import { type FrozenPublicationIntent, type PerformanceWindowRecord, type PerformanceWindowRequest, type WindowResult } from './performance-contract.js';
/** Default lease of one performance window claim (covers the 30-minute investigation budget). */
export declare const DEFAULT_WINDOW_LEASE_MS: number;
/** The single atomically replaced file carrying every discarded cursor mark. */
export declare function performanceDiscardFile(root: string): string;
/** The private directory of the performance window journal. */
export declare function performanceWindowDirectory(root: string): string;
/** The filesystem-safe UTC key of one scheduled instant (`20261214T030000Z`). */
export declare function performanceWindowKey(instant: number): string;
/** The private journal path of one window instant. */
export declare function performanceWindowFile(root: string, instant: number): string;
/** Read every window record sorted by scheduled instant; a corrupt one fails closed. */
export declare function readPerformanceWindowRecords(root: string): Promise<readonly PerformanceWindowRecord[]>;
interface WindowContext {
    readonly checkoutPath: string;
    readonly config: BacklogConfig;
    readonly callerPrompt: string;
    readonly boundRoot: string;
    readonly now: number;
    /** Session start time for window derivation; defaults to now. */
    readonly runStart?: number;
    readonly callerSessionId?: string;
    readonly confirmed?: (intent: FrozenPublicationIntent) => Promise<boolean>;
}
/** Execute one `performance_window` action against the private window journal. */
export declare function executePerformanceWindow(request: PerformanceWindowRequest, context: WindowContext): Promise<WindowResult>;
/**
 * Terminally close a frozen pending window after an irreversible draft refusal
 * before any external write. The selection and rejection reason stay private.
 */
export declare function recordPerformanceRejection(input: {
    readonly checkoutPath: string;
    readonly occurrence?: string;
    readonly runId?: string;
    readonly reason: string;
}): Promise<WindowResult>;
/** The Host seams the registered `performance_window` tool is wired to. */
export interface PerformanceWindowSeams {
    readonly resolveRoot: (exec: ToolRunContext) => string;
    readonly readConfig: (root: string) => BacklogConfig;
    readonly mainRoot: (exec: ToolRunContext) => string | undefined;
    readonly callerPrompt: (exec: ToolRunContext) => string | undefined;
    readonly now: () => number;
    /** Session start time for window derivation; defaults to now(). */
    readonly runStart?: (exec: ToolRunContext) => number;
    readonly callerSessionId?: (exec: ToolRunContext) => string | undefined;
    readonly confirmed?: (intent: FrozenPublicationIntent) => Promise<boolean>;
}
/**
 * The `performance_window` Host tool: durable window ownership, atomic frozen
 * publication intent, owner-only completion, missed-period recovery, and a
 * read-only journal read. Registration starts nothing.
 */
export declare function buildPerformanceWindowTool(seams: PerformanceWindowSeams): ToolDefinition;
export {};
