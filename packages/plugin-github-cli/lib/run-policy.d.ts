import type { PreToolDecision, ToolExecution } from '@deepseek-ai/dsh-tools';
import { type ResolvedGhConfig } from './config.js';
import type { HelpCatalog } from './help.js';
import { type CommandAssessment } from './policy.js';
import { type GhResolver } from './resolver.js';
import type { ExecutableInfo } from './types.js';
export interface GhRunArgs {
    argv: string[];
    cwd?: string;
    hostname?: string;
    repo?: string;
    timeoutMs?: number;
    maxOutputBytes?: number;
}
/** Validate model-facing gh_run parameters and bounded overrides. */
export declare function parseGhRunArgs(raw: unknown, config: ResolvedGhConfig): GhRunArgs;
/**
 * Wires gh_run's policy into DSH's policy pipeline. Pre-execute asks for
 * mutations/unclassified operations under `ask`; the monotonic guard repeats
 * hard blocks and fails closed if policy verification did not run.
 */
export declare class GhRunPolicy {
    #private;
    constructor(resolver: GhResolver, help: HelpCatalog, config: ResolvedGhConfig);
    /** Select the executable and classify one validated gh_run call. */
    assess(exec: ToolExecution, parsed: GhRunArgs): Promise<{
        executable: ExecutableInfo;
        assessment: CommandAssessment;
    }>;
    preExecute(exec: ToolExecution, next: () => Promise<PreToolDecision>): Promise<PreToolDecision>;
    /** Monotonic guard: block hard exclusions, deny-policy writes, and unverified calls. */
    guard(exec: Readonly<ToolExecution>): {
        reason: string;
        info?: {
            name: string;
            code: string;
        };
    } | undefined;
}
