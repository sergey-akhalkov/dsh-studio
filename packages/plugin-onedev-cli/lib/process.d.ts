import type { TodCredentialSettings } from './config.js';
export interface ProcessResult {
    exitCode: number | null;
    stdout: string;
    stderr: string;
    timedOut: boolean;
    aborted: boolean;
}
export interface ProbeOptions {
    timeoutMs?: number;
    signal?: AbortSignal;
    platform?: NodeJS.Platform;
    /** Owner-saved connection overrides applied after ambient ONEDEV_* removal. */
    credentials?: TodCredentialSettings;
}
/** Environment for short runtime probes: no ambient OneDev credentials or paging. */
export declare function probeEnv(platform?: NodeJS.Platform, credentials?: TodCredentialSettings): NodeJS.ProcessEnv;
/** Run a bounded probe without a shell or interactive input. */
export declare function runProbeProcess(executable: string, args: readonly string[], options?: ProbeOptions): Promise<ProcessResult>;
/** Parse the bare stable version printed by `tod version`. */
export declare function parseTodVersion(stdout: string): string | undefined;
/** Probe an executable and return its verified stable version. */
export declare function probeTodVersion(executable: string, options?: ProbeOptions): Promise<string | undefined>;
/** Whether the executable reports exactly the expected stable version. */
export declare function probeTod(executable: string, expectedVersion: string, options?: ProbeOptions): Promise<boolean>;
