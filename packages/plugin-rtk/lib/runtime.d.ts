/** Cache root for the user-owned RTK runtime and output spills. */
export declare function defaultCacheDir(env?: Readonly<Record<string, string | undefined>>, platform?: NodeJS.Platform, home?: string): string;
/** Archive shipped for this OS/architecture, or undefined when RTK has no asset. */
export declare function releaseAsset(platform: NodeJS.Platform, arch: string): string | undefined;
/** Parse a stable release tag (`v1.4.0`) into its bare version. */
export declare function stableVersion(tag: string): string | undefined;
/** Compare two stable versions without a semver runtime dependency. */
export declare function compareVersions(left: string, right: string): number;
/** Read the expected sha256 of an exact archive from RTK's checksums.txt. */
export declare function checksumFor(checksums: string, assetName: string): string | undefined;
/** Extract only the RTK executable from the verified official archive. */
export declare function extractRuntimeArchive(assetName: string, archive: Uint8Array): Uint8Array;
type FetchLike = typeof fetch;
export interface RtkRuntimeManagerOptions {
    cacheDir?: string;
    platform?: NodeJS.Platform;
    arch?: string;
    fetch?: FetchLike;
    probe?: (executable: string, version: string) => Promise<boolean>;
    log?: (message: string) => void;
}
/**
 * Owns an immutable, checksum-verified RTK copy under the user's cache. The
 * current path is scanned synchronously so compression can use last-good while
 * one background refresh checks for a newer stable release.
 */
export declare class RtkRuntimeManager {
    readonly root: string;
    private readonly platform;
    private readonly arch;
    private readonly fetchImpl;
    private readonly probe;
    private readonly log;
    private refreshPromise;
    current: string | undefined;
    constructor(options?: RtkRuntimeManagerOptions);
    private installedCandidates;
    private binaryName;
    private versionOf;
    private isUsable;
    private verifyInstalled;
    /** Verify cached copies without checking the network; returns the best usable path. */
    validate(): Promise<string | undefined>;
    /** Check once for a newer stable release; concurrent callers share one run. */
    refresh(): Promise<string | undefined>;
    private doRefresh;
}
export {};
