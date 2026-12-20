/**
 * Single-flight verified run history for the background runtime.
 *
 * One read-only workspace load is shared by every concurrent consumer (sessions,
 * recovery, due, gates, retention). Run files are parsed and HMAC-verified with
 * bounded I/O; the signed cross-process snapshot is accepted only at its exact
 * listing revision and authority. Corrupt run HMACs and unreadable stores fail
 * closed and are never cached. No file is written here.
 */
export declare const VERIFIED_HISTORY_TASK = "verified-history/load";
export declare const VERIFIED_HISTORY_OPERATIONS: readonly ["definitions", "history", "full-hmac", "recovery", "trigger-seeds", "due", "git-fingerprint", "snapshot", "retention"];
export type VerifiedHistoryOperation = (typeof VERIFIED_HISTORY_OPERATIONS)[number];
export type VerifiedHistoryErrorCode = 'invalid-request' | 'queue-overflow' | 'unreadable-store' | 'file-too-large' | 'corrupt-hmac' | 'invalid-run' | 'stale-revision' | 'stale-projection';
export declare class VerifiedHistoryError extends Error {
    readonly name = "VerifiedHistoryError";
    readonly code: VerifiedHistoryErrorCode;
    constructor(code: VerifiedHistoryErrorCode, message: string, options?: {
        readonly cause?: unknown;
    });
}
export type VerifiedRunStatus = 'running' | 'blocked' | 'completed' | 'failed' | 'cancelled' | 'interrupted';
export interface VerifiedRunDefinition {
    readonly id: string;
    readonly name: string;
    readonly version: number;
}
/** A normalized signed run. Extra persisted fields stay on the record. */
export interface VerifiedWorkflowRun {
    readonly [key: string]: unknown;
    readonly v: 1;
    readonly id: string;
    readonly definition: VerifiedRunDefinition;
    readonly status: VerifiedRunStatus;
    readonly workspaceKey: string;
    readonly steps: readonly unknown[];
    readonly session?: string;
    readonly trigger?: string;
    readonly createdAt?: number;
    readonly updatedAt?: number;
    readonly dedupeKey?: string;
    readonly triggerKeys?: readonly string[];
    readonly reviewKey?: string;
}
/** Metadata identity bound to a listing revision. */
export interface VerifiedRunFile {
    readonly id: string;
    readonly size: number;
    readonly mtimeMs: number;
    readonly ctimeMs: number;
    readonly ino: number;
}
export interface VerifiedHistoryScan {
    readonly entries: readonly VerifiedRunFile[];
    /** Cheap store change marker captured with the listing. */
    readonly marker: string;
}
export interface VerifiedHistoryScanOptions {
    readonly signal: AbortSignal;
    readonly ioConcurrency: number;
}
export interface VerifiedHistoryReadOptions {
    readonly signal: AbortSignal;
    readonly maxBytes: number;
}
/** Injectable read-only filesystem seam (tests wrap the Node implementation). */
export interface VerifiedHistoryReader {
    scan(workspace: string, options: VerifiedHistoryScanOptions): Promise<VerifiedHistoryScan>;
    probe(workspace: string, signal: AbortSignal): Promise<string>;
    readSnapshot(workspace: string, options: VerifiedHistoryReadOptions): Promise<string | undefined>;
    readRun(workspace: string, entry: VerifiedRunFile, options: VerifiedHistoryReadOptions): Promise<string | undefined>;
    statRun(workspace: string, id: string, signal: AbortSignal): Promise<VerifiedRunFile | undefined>;
}
export type VerifiedHistorySource = 'snapshot' | 'full';
export interface VerifiedHistoryProjection {
    readonly workspace: string;
    readonly workspaceKey: string;
    readonly revision: string;
    readonly authority: string;
    readonly loadedAt: number;
    readonly source: VerifiedHistorySource;
    readonly complete: true;
    readonly runs: readonly VerifiedWorkflowRun[];
    readonly byId: ReadonlyMap<string, VerifiedWorkflowRun>;
    readonly bySession: ReadonlyMap<string, readonly VerifiedWorkflowRun[]>;
    readonly activeRuns: readonly VerifiedWorkflowRun[];
    readonly terminalRuns: readonly VerifiedWorkflowRun[];
    readonly triggerKeys: ReadonlySet<string>;
    readonly definitions: ReadonlyMap<string, VerifiedRunDefinition>;
}
export interface SessionVerifiedHistoryProjection {
    readonly workspace: string;
    readonly workspaceKey: string;
    readonly revision: string;
    readonly authority: string;
    readonly loadedAt: number;
    readonly source: VerifiedHistorySource;
    readonly sessionId: string;
    readonly runs: readonly VerifiedWorkflowRun[];
    readonly activeRuns: readonly VerifiedWorkflowRun[];
}
export type VerifiedHistoryOperationRequest = {
    readonly operation: 'definitions';
    readonly workspace: string;
    readonly definitionsRevision: string;
} | {
    readonly operation: 'history';
    readonly workspace: string;
    readonly listingRevision: string;
} | {
    readonly operation: 'full-hmac';
    readonly workspace: string;
    readonly storeRevision: string;
} | {
    readonly operation: 'recovery';
    readonly workspace: string;
    readonly scope: string;
    readonly runtimeEpoch: number;
} | {
    readonly operation: 'trigger-seeds';
    readonly workspace: string;
    readonly scope: string;
    readonly definitionsRevision: string;
    readonly historyRevision: string;
} | {
    readonly operation: 'due';
    readonly workspace: string;
    readonly scope: string;
    readonly stateRevision: string;
} | {
    readonly operation: 'git-fingerprint';
    readonly worktree: string;
    readonly generation: number;
} | {
    readonly operation: 'snapshot';
    readonly workspace: string;
    readonly snapshotKey: string;
} | {
    readonly operation: 'retention';
    readonly workspace: string;
    readonly retentionRevision: string;
};
export interface VerifiedHistoryOperationContext {
    readonly signal: AbortSignal;
}
export interface VerifiedHistoryOperationOptions {
    readonly signal?: AbortSignal;
}
export interface VerifiedHistoryLoadOptions {
    readonly signal?: AbortSignal;
    /** Exact revision required by the consumer; a moved revision fails closed. */
    readonly expectedRevision?: string;
}
export interface VerifiedHistoryLoaderOptions {
    /** Raw host signing key (>=16 bytes), not the derived runtime journal key. */
    readonly hmacKey: string | Buffer | Uint8Array;
    readonly reader?: VerifiedHistoryReader;
    readonly now?: () => number;
    readonly maxRunFileBytes?: number;
    readonly maxSnapshotBytes?: number;
    readonly ioConcurrency?: number;
    readonly maxProjections?: number;
    readonly maxOperations?: number;
    readonly maxInFlight?: number;
    readonly maxStaleRetries?: number;
}
export interface VerifiedHistoryLoaderStats {
    readonly loads: number;
    readonly joins: number;
    readonly scans: number;
    readonly fullVerifications: number;
    readonly snapshotReuses: number;
    readonly cacheHits: number;
    readonly staleRetries: number;
    readonly operationCacheHits: number;
    readonly operationJoins: number;
    readonly evictions: number;
    readonly invalidations: number;
    readonly queueOverflows: number;
    readonly activeFlights: number;
    readonly cachedProjections: number;
    readonly cachedOperations: number;
}
/** The canonical workspace key shared with the existing run store. */
export declare function normalizeVerifiedWorkspace(value: string): string;
/** Same revision formula as the existing run store's listingRevision. */
export declare function verifiedListingRevision(entries: readonly VerifiedRunFile[]): string;
/** Stable operation keys: scoped by workspace and every factor that can change each result. */
export declare function verifiedHistoryOperationKey(request: VerifiedHistoryOperationRequest): string;
export declare function createNodeVerifiedHistoryReader(): VerifiedHistoryReader;
export declare class VerifiedHistoryLoader {
    private readonly hmacKey;
    private readonly authority;
    private readonly reader;
    private readonly now;
    private readonly maxRunFileBytes;
    private readonly maxSnapshotBytes;
    private readonly ioConcurrency;
    private readonly maxProjections;
    private readonly maxOperations;
    private readonly maxInFlight;
    private readonly maxStaleRetries;
    private readonly projections;
    private readonly workspaceFlights;
    private readonly operations;
    private readonly operationFlights;
    private activeWork;
    private readonly counters;
    constructor(options: VerifiedHistoryLoaderOptions);
    /** Load (or join) the one verified projection for the workspace's current revision. */
    load(workspace: string, options?: VerifiedHistoryLoadOptions): Promise<VerifiedHistoryProjection>;
    /** Derive one session's slice from the shared projection without another scan. */
    loadSession(workspace: string, sessionId: string, options?: VerifiedHistoryLoadOptions): Promise<SessionVerifiedHistoryProjection>;
    /** True only while this exact projection is still the cached current result. */
    isProjectionCurrent(projection: VerifiedHistoryProjection): boolean;
    /** Refuse a projection that was invalidated, evicted, or superseded. */
    acceptProjection(projection: VerifiedHistoryProjection, expectedRevision?: string): VerifiedHistoryProjection;
    /**
     * Keyed single-flight with a bounded LRU result cache for derived operations.
     * Rejects new keys once the in-flight bound is reached; joins stay allowed.
     */
    operation<T>(request: VerifiedHistoryOperationRequest, work: (context: VerifiedHistoryOperationContext) => T | Promise<T>, options?: VerifiedHistoryOperationOptions): Promise<T>;
    /** Drop cache and abort in-flight work for one workspace after a mutation. */
    invalidate(workspace: string): boolean;
    stats(): VerifiedHistoryLoaderStats;
    private validateLoadedProjection;
    private refreshWorkspace;
    private verifyRuns;
    private verifyRun;
    private verifySnapshot;
    private buildProjection;
    private cacheOperation;
    private commitProjection;
    private touchProjection;
}
export interface VerifiedHistoryTaskPayload {
    readonly workspace: string;
    readonly hmacKeyHex: string;
    readonly sessionId?: string;
    readonly expectedRevision?: string;
    readonly maxRunFileBytes?: number;
    readonly maxSnapshotBytes?: number;
    readonly ioConcurrency?: number;
    readonly maxProjections?: number;
    readonly maxOperations?: number;
    readonly maxInFlight?: number;
    readonly maxStaleRetries?: number;
}
export interface VerifiedHistoryTaskResult {
    readonly workspace: string;
    readonly workspaceKey: string;
    readonly revision: string;
    readonly authority: string;
    readonly loadedAt: number;
    readonly source: VerifiedHistorySource;
    readonly complete: true;
    readonly sessionId?: string;
    readonly runs: readonly VerifiedWorkflowRun[];
    readonly activeRuns: readonly VerifiedWorkflowRun[];
}
/**
 * Serializable worker-task adapter for `executeHeavyTask`/`worker-entry`.
 * The worker-local loader registry coalesces repeated tasks for the same key
 * and limits; one loader instance per coordinator is still required to share a
 * flight across different workers/threads.
 */
export declare function executeVerifiedHistoryTask(payload: unknown, signal?: AbortSignal): Promise<VerifiedHistoryTaskResult>;
