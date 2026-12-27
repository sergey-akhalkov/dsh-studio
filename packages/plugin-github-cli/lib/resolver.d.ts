import type { GhRuntimeManager } from './runtime.js';
import type { ExecutableInfo, RuntimeComparison, RuntimeCopyInfo, RuntimeFreshness } from './types.js';
export interface GhResolverOptions {
    manager: GhRuntimeManager;
    configuredExecutable?: string;
    platform?: NodeJS.Platform;
    probeVersion?: (executable: string) => Promise<string | undefined>;
    pathValue?: () => string | undefined;
}
/** Validate a GitHub hostname used in status and login instructions. */
export declare function validateHostname(hostname: string | undefined): string;
/** Validate an optional `[HOST/]OWNER/REPO` context value. */
export declare function validateRepoContext(repo: string): string;
/** Owner-run browser-login command for the selected executable. */
export declare function loginCommand(executable: string, hostname?: string | undefined, platform?: NodeJS.Platform): string;
/** Resolve the selected gh executable from override, managed cache, then PATH. */
export declare class GhResolver {
    #private;
    readonly manager: GhRuntimeManager;
    constructor(options: GhResolverOptions);
    /** Probe the PATH-discovered copy excluding the plugin's managed cache. */
    systemCopy(): Promise<RuntimeCopyInfo | null>;
    /** Select and probe the executable used by model-facing tools. */
    select(): Promise<ExecutableInfo>;
    /** Report every discovered copy, the selected copy, and selection failures. */
    describe(refreshHours: number, nowMs?: number): Promise<{
        comparison: RuntimeComparison;
        freshness: RuntimeFreshness;
    }>;
    /** Directory of an executable, for process PATH ownership. */
    static directoryOf(executable: string): string;
    /** Compare path membership without resolving remote execution worlds. */
    static isInside(root: string, executable: string): boolean;
}
