import { type ProcessPathRegistry } from './environment.js';
/** Official repository whose standalone releases are managed. */
export declare const OPENSPEC_REPOSITORY = "Fission-AI/OpenSpec";
export declare const OPENSPEC_RELEASES_ATOM_URL = "https://github.com/Fission-AI/OpenSpec/releases.atom";
export declare const OPENSPEC_DOWNLOAD_ROOT = "https://github.com/Fission-AI/OpenSpec/releases/download";
export declare const DEFAULT_UPDATE_INTERVAL_HOURS = 6;
export declare const MIN_UPDATE_INTERVAL_HOURS = 1;
export declare const MAX_UPDATE_INTERVAL_HOURS = 168;
/** Process-local runtime status phase. */
export type RuntimePhase = 'starting' | 'installing' | 'updating' | 'ready' | 'unavailable' | 'unsupported' | 'configuration-error';
/** One validated executable selected for Host operations. */
export interface RuntimeSelection {
    readonly executable: string;
    readonly version: string;
    readonly source: 'managed' | 'external';
    readonly generation: number;
}
/** Observable runtime state exposed through diagnostics and panel metadata. */
export interface RuntimeStatus {
    readonly phase: RuntimePhase;
    readonly selection?: RuntimeSelection;
    readonly cacheDir?: string;
    readonly autoInstall: boolean;
    readonly updateIntervalHours: number;
    readonly lastAttempt?: string;
    readonly lastError?: string;
    readonly exposure: 'active' | 'inactive' | 'external' | 'error';
    readonly exposureError?: string;
}
/** User configuration accepted by the OpenSpec runtime manager. */
export interface OpenSpecRuntimeConfig {
    autoInstall?: boolean;
    cacheDir?: string;
    executable?: string;
    updateIntervalHours?: number;
}
export interface ResolvedRuntimeConfig {
    readonly autoInstall: boolean;
    readonly cacheDir: string;
    readonly executable?: string;
    readonly updateIntervalHours: number;
}
export declare class OpenSpecRuntimeError extends Error {
    readonly phase: RuntimePhase;
    constructor(message: string, phase: RuntimePhase);
}
export declare class OpenSpecRuntimeConfigError extends Error {
    constructor(message: string);
}
/** An HTTP failure that carries the status needed by release discovery. */
export declare class RuntimeHttpError extends Error {
    readonly status: number;
    readonly url: string;
    constructor(status: number, url: string);
}
type FetchLike = typeof fetch;
export interface RuntimeRecordEntry {
    readonly version: string;
    readonly path: string;
    readonly sha256: string;
}
export interface RuntimeRecord {
    readonly schema: 1;
    readonly generation: number;
    readonly current?: RuntimeRecordEntry;
    readonly lastGood?: RuntimeRecordEntry;
}
export declare function runtimeRecordPath(cacheDir: string): string;
export declare function isAbsoluteFor(platform: NodeJS.Platform, value: string): boolean;
/** Private cache root for the managed runtime. */
export declare function defaultCacheDir(env?: Readonly<Record<string, string | undefined>>, platform?: NodeJS.Platform, home?: string): string;
export declare function detectHostLibc(platform?: NodeJS.Platform): 'glibc' | 'musl' | undefined;
/** Parse a stable release tag (`v1.4.0`) into its bare version. */
export declare function stableVersion(tag: string): string | undefined;
export declare function compareVersions(left: string, right: string): number;
export declare function releaseAsset(platform: NodeJS.Platform, arch: string, libc?: 'glibc' | 'musl'): string | undefined;
export declare function platformKey(platform: NodeJS.Platform, arch: string, libc?: 'glibc' | 'musl'): string;
export declare function runtimeVersionDirectory(cacheDir: string, platform: NodeJS.Platform, arch: string, libc: 'glibc' | 'musl' | undefined, version: string): string;
export declare function sha256Hex(bytes: Uint8Array): string;
/** Find the single checksum entry for one exact asset name. */
export declare function checksumFor(checksums: string, assetName: string): string | undefined;
export interface ExtractedArchive {
    readonly executable: Uint8Array;
    readonly license?: Uint8Array;
}
/** Extract only the executable and release license from a verified archive. */
export declare function extractRuntimeArchive(assetName: string, archive: Uint8Array, platform: NodeJS.Platform): ExtractedArchive;
export interface CompleteRelease {
    readonly tag: string;
    readonly version: string;
    readonly assetName: string;
    readonly checksums: string;
}
/** Find the newest complete stable release for the observed platform. */
export declare function latestCompleteRelease(fetchImpl: FetchLike, platform: NodeJS.Platform, arch: string, libc: 'glibc' | 'musl' | undefined, signal?: AbortSignal): Promise<CompleteRelease>;
export declare function resolveRuntimeConfig(config?: OpenSpecRuntimeConfig, env?: Readonly<Record<string, string | undefined>>, platform?: NodeJS.Platform, home?: string): ResolvedRuntimeConfig;
export declare function parseVersionText(text: string): string | undefined;
export declare function probeExecutableVersion(executable: string, signal?: AbortSignal): Promise<string | undefined>;
export interface RuntimeManagerOptions extends OpenSpecRuntimeConfig {
    platform?: NodeJS.Platform;
    arch?: string;
    libc?: 'glibc' | 'musl';
    env?: Readonly<Record<string, string | undefined>>;
    home?: string;
    fetch?: FetchLike;
    probe?: (executable: string, signal?: AbortSignal) => Promise<string | undefined>;
    pathRegistry?: ProcessPathRegistry;
    log?: (message: string) => void;
    now?: () => Date;
    lockWaitMs?: number;
    lockStaleMs?: number;
}
/**
 * Owns the private OpenSpec standalone runtime: immutable versioned copies,
 * checksum-verified downloads, selection recovery, and the Host-process-only
 * PATH contribution seen by newly launched DSH children.
 */
export declare class OpenSpecRuntimeManager {
    readonly config?: ResolvedRuntimeConfig;
    private readonly platform;
    private readonly arch;
    private readonly libc;
    private readonly fetchImpl;
    private readonly probe;
    private readonly pathRegistry;
    private readonly log;
    private readonly now;
    private readonly lockWaitMs;
    private readonly lockStaleMs;
    private readonly owner;
    private readonly abort;
    private readonly changeListeners;
    private initialized;
    private refreshPromise;
    private selection;
    private phase;
    private lastAttempt;
    private lastError;
    private exposureError;
    private generation;
    private disposed;
    private explicitError;
    private recoverNote;
    private configError;
    constructor(options?: RuntimeManagerOptions);
    get current(): RuntimeSelection | undefined;
    get available(): boolean;
    /** Immediate local recovery; network refresh begins only through refresh/start. */
    initialize(): Promise<void>;
    /** Start local recovery and, when enabled, one asynchronous update pass. */
    start(): Promise<void>;
    /** Resolve the selected executable for a Host operation. */
    acquire(): Promise<RuntimeSelection>;
    /** The selection already resolved by this manager, for latency-sensitive reads. */
    selectionNow(): RuntimeSelection | undefined;
    /** Subscribe to successful selection changes; returns the disposer. */
    onChange(listener: () => void): () => void;
    private notifySelectionChanged;
    status(): RuntimeStatus;
    /** Check latest stable releases and publish a newer complete version. */
    refresh(): Promise<RuntimeSelection | undefined>;
    dispose(): void;
    private doInitialize;
    private validateExplicit;
    private releaseExposure;
    private exposeManaged;
    private readRecord;
    private writeRecord;
    private entryPath;
    private validateEntry;
    private adopt;
    private syncFromRecord;
    private doRefresh;
    private acquireLock;
}
export {};
