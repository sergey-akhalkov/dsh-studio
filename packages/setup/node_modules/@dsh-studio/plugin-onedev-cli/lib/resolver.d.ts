import type { TodCredentialSettings } from './config.js';
import type { TodRuntimeManager } from './runtime.js';
import type { ExecutableInfo, RuntimeComparison, RuntimeCopyInfo, RuntimeFreshness } from './types.js';
export interface TodResolverOptions {
    manager: TodRuntimeManager;
    configuredExecutable?: string;
    platform?: NodeJS.Platform;
    probeVersion?: (executable: string) => Promise<string | undefined>;
    credentials?: () => TodCredentialSettings;
    pathValue?: () => string | undefined;
}
/** Owner-run tod configuration command for the selected executable. */
export declare function loginCommand(executable: string, platform?: NodeJS.Platform): string;
/** Resolve the selected tod executable from override, managed cache, then PATH. */
export declare class TodResolver {
    #private;
    readonly manager: TodRuntimeManager;
    constructor(options: TodResolverOptions);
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
