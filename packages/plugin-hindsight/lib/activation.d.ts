import { type InertOperationRecord, type OperationHistoryArtifact } from './backup-sanitizer.js';
import { type ConflictMergeResult, type HindsightDocumentMergeApi } from './conflict-merge.js';
import { type FollowerMirror, type GenerationManifest, type GenerationPublisher, type PendingGeneration, type PublishGenerationResult } from './export-generations.js';
import { type SnapshotComparison } from './snapshot-version.js';
import { type WebhookDeliverySidecar, type WebhookHttpConfig } from './webhook-delivery-sidecar.js';
export declare const OPERATION_HISTORY_STORE_FILE = "operation-history-store.json";
/** Durable plugin-owned inert operation history. Never exposed to Hindsight's queue. */
export declare class OperationHistoryStore {
    private readonly path;
    constructor(stateDirOrPath: string);
    load(): OperationHistoryArtifact;
    list(): readonly InertOperationRecord[];
    /**
     * Atomically replace the durable store from a verified generation artifact.
     * A failure leaves the previous complete store untouched.
     */
    replaceFromArtifact(artifact: OperationHistoryArtifact, expectedChecksum?: string): OperationHistoryArtifact;
}
export interface HindsightWebhookInput {
    readonly url: string;
    readonly secret: string | null;
    readonly eventTypes: readonly string[];
    readonly enabled: boolean;
    readonly httpConfig: WebhookHttpConfig;
}
export interface HindsightWebhookApi {
    createWebhook(bankId: string, input: HindsightWebhookInput): Promise<{
        id: string;
    }>;
    updateWebhook(bankId: string, webhookId: string, input: HindsightWebhookInput): Promise<{
        id: string;
    }>;
}
/** HTTP adapter for the pinned Hindsight webhook API (secrets stay out of URLs/logs). */
export declare function createHttpHindsightWebhookApi(apiUrl: string, fetchImpl?: typeof fetch): HindsightWebhookApi;
export interface WebhookBinding {
    readonly apiWebhookId: string;
    readonly deliveryRef: string;
    readonly updatedAt: string;
}
export declare class WebhookBindingStore {
    private readonly path;
    constructor(stateDir: string);
    load(): Record<string, WebhookBinding>;
    save(bindings: Record<string, WebhookBinding>): void;
}
export interface ExpectedBankComposition {
    readonly bankId: string;
    readonly documents: number;
    readonly facts: number;
    readonly observations: number;
    readonly mentalModels: number;
    readonly knowledgePages: number;
    readonly directives: number;
    readonly attachments: number;
    readonly finishedOperations: number;
    readonly includesHistory: boolean;
    readonly configuration: Readonly<Record<string, unknown>>;
    readonly profile?: Readonly<Record<string, unknown>>;
    readonly history: {
        readonly auditLogCount: number;
        readonly llmRequestCount: number;
        readonly auditLogIds: readonly string[];
        readonly llmRequestIds: readonly string[];
    };
}
export interface ExpectedComposition {
    readonly banks: readonly ExpectedBankComposition[];
    readonly inertOperations: number;
}
export interface CompositionVerification {
    readonly ok: boolean;
    readonly errors?: readonly string[];
}
export interface ActivationRequiredReadiness {
    readonly llm: boolean;
    readonly git: boolean;
    readonly repository: boolean;
    readonly runtime: boolean;
    readonly detail?: string;
}
export interface ActivationRuntime {
    /** Start Hindsight in closed maintenance mode on a fresh per-activation instance. */
    startClosed(input: {
        readonly instanceId: string;
    }): Promise<void>;
    /** Import one sanitized bank archive through Hindsight's restore API. */
    importBank(input: {
        readonly bankId: string;
        readonly archive: Uint8Array;
    }): Promise<void>;
    /** Remove temporary restore-only banks after every target bank was imported. */
    finishRestore?(): Promise<void>;
    /** Verify composition and counts before the gateway opens. */
    verifyComposition(expected: ExpectedComposition): Promise<CompositionVerification>;
    /** Open the loopback gateway only after admission. */
    openGateway(): Promise<void>;
    /** Enable export/push only after readiness. */
    enableExportPush(): Promise<void>;
    /** Close an unopened/failed instance; never opens memory. */
    close?(): Promise<void>;
}
export interface WebhookRehydrationDiagnostic {
    readonly bankId: string;
    readonly webhookId: string;
    readonly deliveryRef: string;
    readonly status: 'attached' | 'updated' | 'missing-reference' | 'mismatched-reference' | 'failed';
    readonly apiWebhookId?: string;
    readonly reason?: string;
}
export type ActivationBlockCode = 'ownership-lost' | 'remote-unavailable' | 'snapshot-missing' | 'snapshot-invalid' | 'history-artifact-failed' | 'runtime-unavailable' | 'restore-failed' | 'verification-failed' | 'required-unmet' | 'gateway-failed' | 'publish-enable-failed' | 'sidecar-unavailable';
export interface ActivationResult {
    readonly status: 'ready' | 'blocked';
    readonly code?: ActivationBlockCode;
    readonly reason?: string;
    readonly instanceId?: string;
    readonly source?: 'remote' | 'local';
    readonly generationId?: string;
    readonly manifest?: GenerationManifest;
    readonly comparison?: SnapshotComparison;
    readonly quarantinedLocalGenerations: readonly string[];
    readonly historyEntries: number;
    readonly webhooks: readonly WebhookRehydrationDiagnostic[];
    readonly postPublish?: PublishGenerationResult;
    readonly mergeOutcomes?: readonly ConflictMergeResult[];
}
export interface HindsightActivationOptions {
    readonly clusterId: string;
    readonly nodeId: string;
    readonly writerGeneration: number;
    readonly stateDir: string;
    readonly mirror: FollowerMirror;
    readonly runtime: ActivationRuntime;
    readonly sidecar: WebhookDeliverySidecar;
    readonly webhookApi?: HindsightWebhookApi;
    readonly ownership?: () => void;
    readonly requiredReadiness?: () => Promise<ActivationRequiredReadiness> | ActivationRequiredReadiness;
    readonly publisher?: GenerationPublisher;
    readonly localCandidates?: () => Promise<readonly PendingGeneration[]>;
    readonly historyStore?: OperationHistoryStore;
    readonly quarantineDir?: string;
    readonly now?: () => Date;
    readonly log?: (line: string) => void;
    readonly mergeApi?: HindsightDocumentMergeApi;
    readonly resolveCommonAncestor?: (loser: {
        readonly files: ReadonlyMap<string, Uint8Array>;
        readonly manifest: GenerationManifest;
    }, winner: {
        readonly files: ReadonlyMap<string, Uint8Array>;
        readonly manifest: GenerationManifest;
    }) => Promise<{
        readonly files: ReadonlyMap<string, Uint8Array>;
        readonly manifest: GenerationManifest;
    } | undefined>;
}
/**
 * Reconciles remote/local generations before restoring into a fresh closed
 * instance, loads inert history atomically, verifies composition, rehydrates
 * webhooks only from matching protected references, then opens the gateway.
 */
export declare class HindsightActivationService {
    private readonly options;
    private readonly historyStore;
    private readonly bindings;
    private readonly quarantineDir;
    private readonly now;
    private activeManifest;
    constructor(options: HindsightActivationOptions);
    private checkOwnership;
    private blocked;
    activate(): Promise<ActivationResult>;
    private mergeLosingDocuments;
    /** Re-run webhook attachment after a sidecar delivery arrives or an owner re-enters config. */
    rehydrateWebhooks(): Promise<readonly WebhookRehydrationDiagnostic[]>;
    private rehydrateWithPayload;
    /**
     * Owner re-entry updates only the protected delivery sidecar for the saved
     * manifest reference, then attaches the webhook without rewriting memory.
     */
    ownerReenterWebhook(input: {
        readonly bankId: string;
        readonly webhookId: string;
        readonly url: string;
        readonly secret?: string | null;
        readonly httpConfig?: unknown;
    }): Promise<readonly WebhookRehydrationDiagnostic[]>;
}
/** Minimal runtime-only checks used by tests and Host wrappers to verify expected counts. */
export declare function describeExpectedComposition(files: ReadonlyMap<string, Uint8Array>, manifest: GenerationManifest, inertOperations: number): ExpectedComposition;
export declare function isReadyActivation(result: ActivationResult): boolean;
export declare function requireGenerationManifestFromFiles(files: ReadonlyMap<string, Uint8Array>): GenerationManifest;
