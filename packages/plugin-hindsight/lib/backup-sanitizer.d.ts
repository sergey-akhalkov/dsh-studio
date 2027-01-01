import type { ArchiveEntries } from './export-zip.js';
import { type WebhookDeliverySidecar, type WebhookHttpConfig } from './webhook-delivery-sidecar.js';
export declare const OPERATION_HISTORY_ARTIFACT_FILE = "operation-history.json";
export declare const OPERATION_HISTORY_SCHEMA_VERSION = 1;
export declare const REDACTION_MARKER = "[REDACTED:webhook]";
export declare const FULL_TRANSFER_SCOPE: Readonly<{
    includeData: true;
    includeBankConfig: true;
    includeHistory: true;
    includeAttachments: true;
}>;
export declare const KNOWN_OPERATION_TYPES: Set<string>;
export declare const WEBHOOK_RESULT_KEYS: Set<string>;
export declare const OPERATION_RESULT_KEYS: Set<string>;
export declare const ERROR_JSON_KEYS: Set<string>;
export type SanitizerErrorCode = 'invalid-backup' | 'unknown-webhook-field' | 'invalid-webhook-field' | 'unknown-http-config-field' | 'unknown-operation-field' | 'unknown-operation-type' | 'unknown-operation-status' | 'invalid-operation-field' | 'unclassified-sentinel-hit' | 'binary-sentinel-hit' | 'sidecar-unavailable';
export declare class SanitizerError extends Error {
    readonly code: SanitizerErrorCode;
    readonly path?: string;
    readonly opaqueRef?: string;
    constructor(code: SanitizerErrorCode, message: string, options?: {
        path?: string;
        opaqueRef?: string;
        cause?: unknown;
    });
}
export interface GenerationWebhookMetadata {
    readonly id: string;
    readonly bankId: string | null;
    readonly eventTypes: readonly string[];
    readonly enabled: boolean;
    readonly createdAt: string;
    readonly updatedAt: string;
    readonly deliveryRef: string;
}
export interface InertOperationRecord {
    readonly operationId: string;
    readonly bankId: string | null;
    readonly taskType: string;
    readonly status: 'pending' | 'processing';
    readonly createdAt: string | null;
    readonly updatedAt: string | null;
    readonly completedAt: string | null;
    readonly attempts: number;
    readonly webhookId: string | null;
    readonly eventId: string | null;
    readonly summary: Readonly<Record<string, unknown>>;
}
export interface OperationHistoryArtifact {
    readonly schemaVersion: 1;
    readonly entries: readonly InertOperationRecord[];
}
export interface SanitizedBankManifest {
    readonly schemaVersion: 1;
    readonly bankId: string;
    readonly webhooks: readonly GenerationWebhookMetadata[];
    readonly checksums: Readonly<Record<string, string>>;
    readonly operationHistory: {
        readonly schemaVersion: 1;
        readonly file: string;
        readonly checksum: string;
        readonly count: number;
    };
}
export interface SanitizeTransferBackupOptions {
    readonly entries: ArchiveEntries;
    readonly bankId: string;
    readonly clusterId: string;
    readonly sidecar: WebhookDeliverySidecar;
    readonly existingOperationHistory?: OperationHistoryArtifact;
    readonly log?: (line: string) => void;
    readonly now?: () => Date;
}
export interface SanitizedTransferBackup {
    readonly entries: ArchiveEntries;
    readonly manifest: SanitizedBankManifest;
    readonly operationHistory: OperationHistoryArtifact;
    readonly operationHistoryBytes: Uint8Array;
    readonly checksums: Readonly<Record<string, string>>;
}
/**
 * Sanitize one complete bank transfer archive before it enters a generation.
 * Current webhook deliveries are stored only in the protected sidecar; the
 * returned archive contains no webhook rows and no live operation rows.
 */
export declare function sanitizeTransferBackup(options: SanitizeTransferBackupOptions): Promise<SanitizedTransferBackup>;
/** Parse and validate the inert operation-history artifact before import. */
export declare function parseOperationHistoryArtifact(bytes: Uint8Array | string): OperationHistoryArtifact;
/** Deterministic serialization used when writing the generation artifact. */
export declare function serializeOperationHistory(artifact: OperationHistoryArtifact): Uint8Array;
/** Compare two delivery configurations without exposing their values. */
export declare function sameDeliveryConfig(left: WebhookHttpConfig, right: WebhookHttpConfig): boolean;
export declare function safeSummaryText(summary: Readonly<Record<string, unknown>>): string;
