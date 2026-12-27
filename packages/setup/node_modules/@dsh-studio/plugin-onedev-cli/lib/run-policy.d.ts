import type { PreToolDecision, ToolExecution } from '@deepseek-ai/dsh-tools';
import { type ResolvedTodConfig } from './config.js';
import type { HelpCatalog } from './help.js';
import { type CommandAssessment } from './policy.js';
import type { TodResolver } from './resolver.js';
import type { ExecutableInfo } from './types.js';
export interface TodRunArgs {
    argv: string[];
    cwd?: string;
    timeoutMs?: number;
    maxOutputBytes?: number;
}
/** Validate model-facing tod_run parameters and bounded overrides. */
export declare function parseTodRunArgs(raw: unknown, config: ResolvedTodConfig): TodRunArgs;
/**
 * Wires tod_run's policy into DSH's policy pipeline. Pre-execute asks for
 * mutations/unclassified operations under `ask`; the monotonic guard repeats
 * hard blocks and fails closed if policy verification did not run.
 */
export declare class TodRunPolicy {
    #private;
    constructor(resolver: TodResolver, help: HelpCatalog, config: ResolvedTodConfig);
    /** Select the executable and classify one validated tod_run call. */
    assess(exec: ToolExecution, parsed: TodRunArgs): Promise<{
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
