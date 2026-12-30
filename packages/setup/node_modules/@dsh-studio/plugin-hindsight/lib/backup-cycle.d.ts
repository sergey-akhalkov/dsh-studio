/** One complete writer-only backup cycle: full export, sanitize, build and publish. */
import type { OperationHistoryStore } from './activation.js';
import { type TransferClientOptions } from './export-client.js';
import { type GenerationManifest, type GenerationPublisher, type PublishGenerationResult } from './export-generations.js';
import type { LogicalClockState, SnapshotMetadata } from './snapshot-version.js';
import type { WebhookDeliverySidecar } from './webhook-delivery-sidecar.js';
export interface BackupCycleState {
    readonly clock: LogicalClockState;
    readonly lastSnapshot?: SnapshotMetadata;
}
export interface HindsightBackupCycleOptions {
    readonly apiUrl: string;
    readonly clusterId: string;
    readonly writerNodeId: string;
    readonly writerGeneration: number;
    readonly sidecar: WebhookDeliverySidecar;
    readonly publisher: GenerationPublisher;
    readonly historyStore: OperationHistoryStore;
    readonly clockStatePath?: string;
    readonly client?: Partial<TransferClientOptions>;
    readonly now?: () => Date;
    readonly log?: (line: string) => void;
}
export interface HindsightBackupCycleResult {
    readonly status: 'published' | 'unchanged' | 'remote-winner' | 'deferred' | 'empty' | 'failed';
    readonly banks: number;
    readonly reason?: string;
    readonly publish?: PublishGenerationResult;
    readonly manifest?: GenerationManifest;
}
/**
 * Export every bank with full scope, sanitize each archive and publish one
 * complete immutable generation. Failure never publishes a partial generation.
 */
export declare function runHindsightBackupCycle(options: HindsightBackupCycleOptions): Promise<HindsightBackupCycleResult>;
