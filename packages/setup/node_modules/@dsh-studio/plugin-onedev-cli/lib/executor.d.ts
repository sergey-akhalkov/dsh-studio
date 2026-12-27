import type { Readable } from 'node:stream';
import type { ToolExecution } from '@deepseek-ai/dsh-tools';
import { type ResolvedTodConfig, type TodCredentialSettings } from './config.js';
import type { ExecutableInfo, TodRunOutput } from './types.js';
interface SubprocessOutcome {
    exitCode: number | null;
    signal: string | null;
}
interface SubprocessHandleLike {
    readonly stdout?: Readable | null;
    readonly stderr?: Readable | null;
    readonly done: Promise<SubprocessOutcome>;
    terminate(): void;
    waitForExit?(signal?: AbortSignal): Promise<boolean>;
}
export interface SubprocessServiceLike {
    spawn(spec: {
        argv: readonly string[];
        cwd: string;
        stdio: {
            stdin: 'ignore';
            stdout: 'pipe';
            stderr: 'pipe';
        };
        graceMs: number;
        signal?: AbortSignal;
        env?: NodeJS.ProcessEnv;
    }): SubprocessHandleLike;
}
interface ConfinementPolicy {
    mode: string;
    workspaceRoot: string;
    additionalWritableRoots?: readonly string[];
    sessionId?: unknown;
}
export interface SandboxPolicyServiceLike {
    resolve(request: {
        session?: unknown;
        parent?: symbol;
    }): ConfinementPolicy;
}
export interface SandboxServiceLike {
    confine(argv: readonly string[], policy: ConfinementPolicy, signal?: AbortSignal): Promise<{
        argv: string[];
        enforcement: string;
    }>;
}
export interface WorkingDirectoryServiceLike {
    get(session: unknown): string;
}
export interface TodExecutorOptions {
    config: ResolvedTodConfig;
    lifecycleSignal: AbortSignal;
    subprocess: () => SubprocessServiceLike | undefined;
    /** Read the current owner-saved OneDev connection overrides at each call. */
    credentials?: () => TodCredentialSettings;
    sandboxPolicy?: () => SandboxPolicyServiceLike | undefined;
    sandbox?: () => SandboxServiceLike | undefined;
    workingDirectory?: () => WorkingDirectoryServiceLike | undefined;
    now?: () => number;
}
export interface TodExecuteOptions {
    cwd?: string;
    timeoutMs?: number;
    maxOutputBytes?: number;
    allowProcessFallbackCwd?: boolean;
}
/**
 * Runs fixed tod argv through DSH's managed subprocess and file-effect policy.
 * It keeps a head prefix within one combined capture cap, drains excess output,
 * enforces its own deadline, and never retries an uncertain mutation.
 */
export declare class TodExecutor {
    #private;
    constructor(options: TodExecutorOptions);
    /** Resolve the invoking session workspace and optional relative cwd. */
    resolveCwd(exec: ToolExecution, requested?: string, allowProcessFallback?: boolean): Promise<string>;
    execute(exec: ToolExecution, executable: ExecutableInfo, args: readonly string[], options?: TodExecuteOptions): Promise<TodRunOutput>;
}
export {};
