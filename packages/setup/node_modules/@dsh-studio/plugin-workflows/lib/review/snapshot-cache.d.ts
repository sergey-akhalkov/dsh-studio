/**
 * Immutable, content-addressed review snapshots. A published snapshot is
 * keyed by the verified inputs, checked against its manifest and copied into a
 * private writable directory before a reviewer can mutate it.
 */
export declare const SNAPSHOT_FORMAT_VERSION = 1;
export declare const SNAPSHOT_MANIFEST_FILE = ".snapshot-manifest.json";
export interface SnapshotKeyInput {
    readonly repositoryIdentity: string;
    readonly worktreeIdentity: string;
    readonly reviewScope: string;
    readonly headOid: string;
    readonly verifiedInputsDigest: string;
    readonly changeDigest: string;
    readonly snapshotFormatVersion: number;
}
export type SnapshotFileMode = '100644' | '100755' | '120000';
export type SnapshotFileType = 'file' | 'symlink';
export interface SnapshotManifestFile {
    readonly path: string;
    readonly size: number;
    readonly sha256: string;
    readonly mode: SnapshotFileMode;
    readonly type: SnapshotFileType;
}
export interface SnapshotBaseReference {
    readonly key: string;
    readonly manifestSha256: string;
}
export interface SnapshotManifest {
    readonly version: 1;
    readonly files: readonly SnapshotManifestFile[];
    /** Shared base snapshot whose unchanged files this snapshot inherits. */
    readonly base?: SnapshotBaseReference;
    /** Files physically stored in this snapshot directory when `base` is used. */
    readonly stored?: readonly string[];
}
export interface ImmutableSnapshot {
    readonly key: string;
    readonly scopeIdentity: string;
    readonly directory: string;
    readonly manifest: SnapshotManifest;
}
export interface SnapshotFileSource {
    readonly source: string;
    readonly path?: string;
    readonly mode?: SnapshotFileMode;
}
export interface SnapshotFilesSource {
    readonly files: readonly SnapshotFileSource[];
}
export interface SnapshotDirectorySource {
    readonly directory: string;
    /** Repository-relative files/directories; omitted means the whole directory. */
    readonly paths?: readonly string[];
}
export type SnapshotSource = string | SnapshotDirectorySource | SnapshotFilesSource;
export interface SnapshotVerification {
    readonly generation: number;
    readonly headOid: string;
    readonly verifiedInputsDigest: string;
}
export type SnapshotVerifierResult = boolean | SnapshotVerification;
export type SnapshotVerifier = (captured: SnapshotVerification, signal: AbortSignal) => SnapshotVerifierResult | Promise<SnapshotVerifierResult>;
export interface SnapshotRequest extends SnapshotKeyInput {
    readonly generation?: number;
    readonly verify?: SnapshotVerifier;
    readonly signal?: AbortSignal;
}
export interface SnapshotCreateInput extends SnapshotRequest {
    readonly sources: readonly SnapshotSource[];
}
export interface SnapshotPublishInput extends SnapshotRequest {
    readonly manifest: SnapshotManifest;
    readonly sourceDirectory: string;
}
export interface SnapshotOpenInput extends Omit<SnapshotRequest, 'reviewScope'> {
    readonly reviewScope?: string;
    readonly sources?: readonly SnapshotSource[];
    readonly manifest?: SnapshotManifest;
    readonly sourceDirectory?: string;
}
export interface SnapshotLease {
    readonly key: string;
    readonly scopeIdentity: string;
    /** Resolves when the shared immutable snapshot is ready. */
    readonly ready: Promise<ImmutableSnapshot>;
    /** Alias for `ready`. */
    readonly snapshot: Promise<ImmutableSnapshot>;
    /** Drop this consumer; the last pre-ready release cancels and reclaims. */
    release(): Promise<void>;
    /** Cancel only this consumer; other consumers keep sharing preparation. */
    cancel(): Promise<void>;
}
export interface SnapshotCacheStats {
    readonly builds: number;
    readonly hits: number;
    readonly joins: number;
    readonly cancels: number;
    readonly stale: number;
    readonly evictions: number;
    readonly sharedBases: number;
    readonly filesCopied: number;
    readonly filesInherited: number;
}
export interface SnapshotCacheOptions {
    readonly cacheDir: string;
}
export declare class SnapshotStaleError extends Error {
    readonly key: string;
    readonly captured: SnapshotVerification;
    readonly current?: SnapshotVerification | undefined;
    readonly code = "SNAPSHOT_STALE";
    constructor(key: string, captured: SnapshotVerification, current?: SnapshotVerification | undefined);
}
export declare class SnapshotIntegrityError extends Error {
    readonly code = "SNAPSHOT_INTEGRITY";
    constructor(message: string);
}
export declare class SnapshotPathError extends Error {
    readonly code = "SNAPSHOT_PATH";
    constructor(message: string);
}
export declare class SnapshotCancelledError extends Error {
    readonly code = "SNAPSHOT_CANCELLED";
    constructor(message?: string);
}
export declare class SnapshotBusyError extends Error {
    readonly code = "SNAPSHOT_BUSY";
    constructor(message?: string);
}
export declare function snapshotKey(input: SnapshotKeyInput): string;
export declare function verifyManifest(directory: string, manifest?: SnapshotManifest): Promise<SnapshotManifest>;
export declare function materializeWritable(snapshot: ImmutableSnapshot, destination: string): Promise<void>;
export declare class SnapshotCache {
    readonly cacheDir: string;
    readonly snapshotsDir: string;
    readonly stagingDir: string;
    readonly leasesDir: string;
    private readonly entries;
    private readonly pendingCleanup;
    private readonly latestByScope;
    private latestScanned;
    private readonly counters;
    constructor(options: string | SnapshotCacheOptions);
    get stats(): SnapshotCacheStats;
    verifyManifest(directory: string, manifest?: SnapshotManifest): Promise<SnapshotManifest>;
    materializeWritable(snapshot: ImmutableSnapshot, destination: string): Promise<void>;
    acquire(scopeIdentity: string, input: SnapshotOpenInput): Promise<SnapshotLease>;
    create(input: SnapshotCreateInput): Promise<ImmutableSnapshot>;
    publish(input: SnapshotPublishInput): Promise<ImmutableSnapshot>;
    open(scopeIdentity: string, input: SnapshotOpenInput): Promise<SnapshotLease>;
    evict(target: string | ImmutableSnapshot): Promise<void>;
    /** A target plus every snapshot whose base chain descends from it. */
    private evictKeysOf;
    private oneShot;
    private initializeEntry;
    private startBuild;
    private finishBuild;
    private failBuild;
    private releaseConsumer;
    private removeLeaseFile;
    private leaseFilePath;
    private trackCleanup;
    private waitForCleanup;
    private scopeKeyOf;
    private recordLatest;
    private forgetLatest;
    private ensureLatestScanned;
    /** Reuse the latest verified same-scope snapshot as an immutable base. */
    private findBase;
    private buildSnapshot;
}
