import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools';
import type { BacklogConfig } from './config.js';
import { type TokenomicsFollowUpRecord, type TokenomicsFrozenIntent, type TokenomicsWindowRecord, type TokenomicsWindowResult, type WindowOutcome } from './tokenomics-contract.js';
/** Default lease covering the 30-minute bounded investigation. */
export declare const DEFAULT_TOKENOMICS_WINDOW_LEASE_MS: number;
export declare function tokenomicsWindowDirectory(root: string): string;
export declare function tokenomicsWindowKey(instant: number): string;
export declare function tokenomicsWindowFile(root: string, instant: number): string;
/** Read all tokenomics window records sorted by occurrence; corrupt records fail closed. */
export declare function readTokenomicsWindowRecords(root: string): Promise<readonly TokenomicsWindowRecord[]>;
export interface TokenomicsWindowContext {
    readonly checkoutPath: string;
    readonly config: BacklogConfig;
    readonly callerPrompt: string;
    readonly boundRoot: string;
    readonly now: number;
    readonly runStart?: number;
    readonly callerSessionId?: string;
    readonly confirmed?: (intent: TokenomicsFrozenIntent) => Promise<boolean>;
}
export declare function tokenomicsLabelConflict(config: BacklogConfig): string | undefined;
export declare function tokenomicsDraftLabelsConflict(config: BacklogConfig, rawLabels: readonly string[]): string | undefined;
export declare function publicationBodyDigest(body: string): string;
export declare function publicationMetadataDigest(input: {
    readonly jobId?: string;
    readonly title: string;
    readonly labels?: readonly string[];
    readonly occurrence: string;
}): string;
export declare function publicationDigests(input: {
    readonly title: string;
    readonly body: string;
    readonly labels?: readonly string[];
    readonly occurrence: string;
    readonly jobId?: string;
}): {
    readonly bodyDigest: string;
    readonly metadataDigest: string;
};
type Request = {
    readonly action: 'claim';
    readonly runId: string;
    readonly attempt?: string;
    readonly leaseTtlMs?: number;
    readonly report?: string;
} | {
    readonly action: 'freeze';
    readonly runId: string;
    readonly attempt: string;
    readonly intent: TokenomicsFrozenIntent;
} | {
    readonly action: 'complete';
    readonly runId: string;
    readonly attempt: string;
    readonly instant?: number;
    readonly outcome: WindowOutcome;
    readonly report?: string;
    readonly reason?: string;
    readonly followUps?: readonly TokenomicsFollowUpRecord[];
} | {
    readonly action: 'recover';
} | {
    readonly action: 'read';
};
export declare function executeTokenomicsWindow(request: Request, context: TokenomicsWindowContext): Promise<TokenomicsWindowResult>;
/** Terminally withhold a frozen pending window after a definitive pre-send refusal. */
export declare function recordTokenomicsRejection(input: {
    readonly checkoutPath: string;
    readonly occurrence?: string;
    readonly runId?: string;
    readonly reason: string;
    readonly diagnostics?: readonly string[];
}): Promise<TokenomicsWindowResult>;
export interface TokenomicsWindowSeams {
    readonly resolveRoot: (exec: ToolRunContext) => string;
    readonly readConfig: (root: string) => BacklogConfig;
    readonly mainRoot: (exec: ToolRunContext) => string | undefined;
    readonly callerPrompt: (exec: ToolRunContext) => string | undefined | Promise<string | undefined>;
    readonly now: () => number;
    readonly runStart?: (exec: ToolRunContext) => number;
    readonly callerSessionId?: (exec: ToolRunContext) => string | undefined;
    readonly confirmed?: (intent: TokenomicsFrozenIntent) => Promise<boolean>;
}
export declare function buildTokenomicsWindowTool(seams: TokenomicsWindowSeams): ToolDefinition;
export {};
