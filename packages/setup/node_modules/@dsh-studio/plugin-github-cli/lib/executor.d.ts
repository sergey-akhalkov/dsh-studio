import type { Readable } from 'node:stream';
import type { ToolExecution } from '@deepseek-ai/dsh-tools';
import { type ResolvedGhConfig } from './config.js';
import type { ExecutableInfo, GhRunOutput } from './types.js';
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
export interface GhExecutorOptions {
    config: ResolvedGhConfig;
    lifecycleSignal: AbortSignal;
    subprocess: () => SubprocessServiceLike | undefined;
    sandboxPolicy?: () => SandboxPolicyServiceLike | undefined;
    sandbox?: () => SandboxServiceLike | undefined;
    workingDirectory?: () => WorkingDirectoryServiceLike | undefined;
    now?: () => number;
}
export interface GhExecuteOptions {
    cwd?: string;
    hostname?: string;
    repo?: string;
    timeoutMs?: number;
    maxOutputBytes?: number;
    allowProcessFallbackCwd?: boolean;
}
/**
 * Runs fixed gh argv through DSH's managed subprocess and file-effect policy.
 * It keeps a head prefix within one combined capture cap, drains excess output,
 * enforces its own deadline, and never retries an uncertain mutation.
 */
export declare class GhExecutor {
    #private;
    constructor(options: GhExecutorOptions);
    /** Resolve the invoking session workspace and optional relative cwd. */
    resolveCwd(exec: ToolExecution, requested?: string, allowProcessFallback?: boolean): Promise<string>;
    execute(exec: ToolExecution, executable: ExecutableInfo, args: readonly string[], options?: GhExecuteOptions): Promise<GhRunOutput>;
}
export {};
