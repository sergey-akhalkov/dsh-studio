import { type GenerationWebhookMetadata, type OperationHistoryArtifact, type SanitizedTransferBackup } from './backup-sanitizer.js';
import { type LogicalClockState, type SnapshotComparison, type SnapshotMetadata } from './snapshot-version.js';
export declare const GENERATION_MANIFEST_FILE = "generation.json";
export declare const GENERATION_SCHEMA_VERSION = 1;
export type GenerationErrorCode = 'invalid-generation' | 'manifest-mismatch' | 'checksum-mismatch' | 'webhook-row-present' | 'webhook-delivery-field' | 'live-operation-row' | 'operation-payload-present' | 'unknown-operation-field' | 'unknown-operation-type' | 'missing-history-artifact' | 'history-checksum-mismatch' | 'invalid-history-artifact' | 'sentinel-hit' | 'invalid-remote-generation' | 'remote-unavailable' | 'push-rejected';
export declare class GenerationError extends Error {
    readonly code: GenerationErrorCode;
    readonly path?: string;
    constructor(code: GenerationErrorCode, message: string, options?: {
        path?: string;
        cause?: unknown;
    });
}
export interface GenerationBankManifest {
    readonly bankId: string;
    readonly folder: string;
    readonly webhooks: readonly GenerationWebhookMetadata[];
}
export interface GenerationManifest {
    readonly schemaVersion: 1;
    readonly snapshot: SnapshotMetadata;
    readonly banks: readonly GenerationBankManifest[];
    readonly operationHistory: {
        readonly schemaVersion: 1;
        readonly file: string;
        readonly checksum: string;
        readonly count: number;
    };
}
export interface GenerationBuild {
    readonly files: ReadonlyMap<string, Uint8Array>;
    readonly manifest: GenerationManifest;
    readonly snapshot: SnapshotMetadata;
    readonly operationHistory: OperationHistoryArtifact;
    readonly operationHistoryBytes: Uint8Array;
    readonly contentHash: string;
}
export interface BuildGenerationOptions {
    readonly banks: readonly {
        readonly bankId: string;
        readonly sanitized: SanitizedTransferBackup;
    }[];
    readonly writerNodeId: string;
    readonly writerGeneration: number;
    readonly parent?: SnapshotMetadata | null;
    readonly previousClock?: LogicalClockState;
    readonly mutationCount?: number;
    readonly createdAt?: string;
    readonly existingOperationHistory?: OperationHistoryArtifact;
}
/** Build one complete immutable full-memory generation from sanitized bank archives. */
export declare function buildGeneration(input: BuildGenerationOptions): GenerationBuild;
export interface GenerationValidationOptions {
    /** Current and retired webhook sentinel values from the local protected registry. */
    readonly sentinels?: readonly string[];
}
/**
 * Independent pre-publish guard over the complete generation tree. It rejects
 * webhook rows/delivery fields, live queue rows, missing/corrupt history
 * artifacts, unknown operation structures and current/retired sentinel hits.
 */
export declare function validateGenerationForPublication(files: ReadonlyMap<string, Uint8Array>, options?: GenerationValidationOptions): GenerationManifest;
/** Read every file of a generation commit directly from Git objects. */
export declare function readGenerationAtCommit(repoDir: string, commit: string): Promise<{
    files: Map<string, Uint8Array>;
    manifest: GenerationManifest;
}>;
/** List generation commits on a local ref/branch newest first. */
export declare function listGenerationCommits(repoDir: string, ref: string): Promise<string[]>;
export interface GenerationPublisherOptions {
    readonly repoDir: string;
    readonly stateDir: string;
    readonly remote: string;
    readonly branch: string;
    readonly retryDir?: string;
    readonly quarantineDir?: string;
    readonly retainedDir?: string;
    readonly now?: () => Date;
    readonly maxConflictRetries?: number;
    readonly readSentinels?: () => Promise<readonly string[]>;
    readonly assertWriter?: () => void;
    readonly gitEnv?: NodeJS.ProcessEnv;
}
export interface PublishGenerationResult {
    readonly status: 'published' | 'unchanged' | 'remote-winner' | 'deferred';
    readonly commit?: string;
    readonly generationId?: string;
    readonly manifest?: GenerationManifest;
    readonly comparison?: SnapshotComparison;
    readonly queuePath?: string;
    readonly quarantinePath?: string;
    readonly retainedPath?: string;
    readonly reason?: string;
    readonly attempts: number;
}
export interface PendingGeneration {
    readonly files: ReadonlyMap<string, Uint8Array>;
    readonly manifest: GenerationManifest;
    readonly queuePath: string;
}
/** Writer-side immutable publication with retry queue, quarantine and full-snapshot descendants. */
export declare class GenerationPublisher {
    private readonly options;
    private readonly retryDir;
    private readonly quarantineDir;
    private readonly retainedDir;
    private readonly now;
    private readonly maxConflictRetries;
    constructor(options: GenerationPublisherOptions);
    private sentinels;
    /** Stage a validated full generation in the independent retry queue. */
    stage(generation: GenerationBuild, sentinels?: readonly string[]): Promise<string>;
    /** Publish a freshly built generation, staging it first so outages never lose it. */
    publish(generation: GenerationBuild): Promise<PublishGenerationResult>;
    /** Publish an already staged generation; retry is independent of a new export cycle. */
    publishStaged(staged: {
        files: ReadonlyMap<string, Uint8Array>;
        manifest: GenerationManifest;
    }, queuePath: string, sentinels: readonly string[]): Promise<PublishGenerationResult>;
    /** Retry every staged generation without running a new export. */
    retryPending(): Promise<PublishGenerationResult[]>;
    /** List retained local generation directories (newest first). */
    listRetained(): string[];
    /** Read every locally staged/unpublished generation in the independent retry queue. */
    listPendingGenerations(): Promise<PendingGeneration[]>;
}
export interface FollowerMirrorOptions {
    readonly repoDir: string;
    readonly remote: string;
    readonly branch: string;
    readonly gitEnv?: NodeJS.ProcessEnv;
}
/** Read-only follower mirror: fetch updates only, never publishes or pushes. */
export declare class FollowerMirror {
    private readonly options;
    private commitValue;
    constructor(options: FollowerMirrorOptions);
    get commit(): string | null;
    sync(): Promise<{
        updated: boolean;
        commit: string | null;
        manifest?: GenerationManifest;
    }>;
    readCurrent(): Promise<{
        commit: string;
        files: Map<string, Uint8Array>;
        manifest: GenerationManifest;
    } | undefined>;
    /** Resolve the closest fetched ancestor generation for document-only conflict merge. */
    readCommonAncestorGeneration(ancestorIds: readonly string[]): Promise<{
        files: Map<string, Uint8Array>;
        manifest: GenerationManifest;
    } | undefined>;
}
