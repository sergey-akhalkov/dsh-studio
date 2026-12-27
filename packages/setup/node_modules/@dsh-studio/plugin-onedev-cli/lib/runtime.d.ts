import type { TodCredentialSettings } from './config.js';
import type { RuntimeFreshness } from './types.js';
export declare const MAX_BINARY_BYTES: number;
export interface TodRuntimeState {
    lastCheckedAt?: string;
    lastSuccessfulCheckAt?: string;
    lastError?: string;
    activeVersion?: string;
    previousVersion?: string;
}
/** Per-user cache for the verified tod runtime. */
export declare function defaultCacheDir(env?: Readonly<Record<string, string | undefined>>, platform?: NodeJS.Platform, home?: string): string;
/** Extract the SHA-256 digest from an official tod `<binary>.sha256` body. */
export declare function checksumFrom(text: string): string | undefined;
/** Delay for the next scheduled check, with jitter and bounded backoff. */
export declare function scheduledDelayMs(refreshMs: number, failures: number, random?: number): number;
type FetchLike = typeof fetch;
export interface LockOwner {
    pid: number;
    token: string;
    createdAt: number;
}
export interface TodRuntimeManagerOptions {
    cacheDir?: string;
    platform?: NodeJS.Platform;
    arch?: string;
    fetch?: FetchLike;
    probe?: (executable: string, version: string) => Promise<boolean>;
    credentials?: () => TodCredentialSettings;
    log?: (message: string) => void;
    now?: () => number;
    random?: () => number;
    lockTimeoutMs?: number;
    lockStaleMs?: number;
    lockRetryMs?: number;
    removeDirectory?: (directory: string) => Promise<void>;
}
/**
 * Owns immutable, checksum-verified tod versions under the user's cache.
 * Verification, atomic activation, retention, and cross-process locking keep the
 * last working version available while a newer stable release is downloaded.
 */
export declare class TodRuntimeManager {
    #private;
    readonly root: string;
    current: string | undefined;
    currentVersion: string | undefined;
    constructor(options?: TodRuntimeManagerOptions);
    get disposed(): boolean;
    /** Receive the selected managed executable whenever it changes. */
    setOnChange(listener: ((executable: string | undefined) => void) | undefined): void;
    /** Verify cached copies without touching the network. */
    validate(): Promise<string | undefined>;
    /** Read persisted freshness and the last sanitized update error. */
    readState(): Promise<TodRuntimeState>;
    /** Freshness at the given instant; a missing success timestamp is stale. */
    freshness(refreshHours: number, nowMs?: number): Promise<RuntimeFreshness>;
    /**
     * Check once for a newer stable release. Concurrent callers share one run;
     * failures preserve the working runtime and update sanitized state.
     */
    refresh(): Promise<string | undefined>;
    /**
     * Start background refresh when permitted. Installation happens only when no
     * managed copy exists; updates happen only when one exists. Timers are unref'd.
     */
    startAuto(options: {
        autoInstall: boolean;
        autoUpdate: boolean;
        refreshHours: number;
    }): void;
    /** Stop timers and abort any in-flight download, keeping installed files. */
    dispose(): Promise<void>;
    /** Whether an executable path belongs to this manager's cache. */
    ownsPath(executable: string): boolean;
}
export {};
