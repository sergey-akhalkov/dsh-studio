/** Replicated Hindsight settings, secret-channel credential delivery and readiness gating. */
import { type HindsightClusterSettingsPort, type HindsightSettingsV1 } from './settings-schema.js';
import type { ProtectedWebhookDelivery } from './webhook-delivery-sidecar.js';
export declare const HINDSIGHT_SECRET_IDS: Readonly<{
    llmApiKey: "hindsight-memory/llm-api-key";
    gitAccessToken: "hindsight-memory/git-access-token";
}>;
export declare function hindsightWebhookSecretId(deliveryRef: string): string;
export interface PluginSecretDescriptorLike {
    readonly secretId: string;
    readonly revision: number;
    readonly digest: string;
    readonly required: boolean;
    readonly exportable: boolean;
    readonly updatedAt: number;
    readonly updatedBy: string;
}
export interface PluginSecretReadinessEntryLike {
    readonly secretId: string;
    readonly required: boolean;
    readonly state: 'ready' | 'missing' | 'non-exportable';
    readonly revision?: number;
    readonly digest?: string;
}
export interface PluginSecretReadinessLike {
    readonly requiredReady: boolean;
    readonly coreReady: boolean;
    readonly allReady: boolean;
    readonly degraded: boolean;
    readonly entries: readonly PluginSecretReadinessEntryLike[];
}
export interface HindsightSecretProvisionerPort {
    publishSecret(input: {
        readonly secretId: string;
        readonly value: string;
        readonly required?: boolean;
        readonly exportable?: boolean;
    }): Promise<PluginSecretDescriptorLike>;
    secretReadiness(requests: readonly {
        readonly secretId: string;
        readonly required: boolean;
    }[]): Promise<PluginSecretReadinessLike>;
    syncSecrets(peerIds?: readonly string[]): Promise<void>;
    listSecrets?(): readonly PluginSecretDescriptorLike[];
    getSecretDescriptor?(secretId: string): PluginSecretDescriptorLike | undefined;
}
export interface DshSecretRecordLike {
    readonly kind?: unknown;
    readonly key?: unknown;
}
export interface DshSecretCredentialsLike {
    readRecord(key: string): Promise<DshSecretRecordLike | undefined>;
}
/** Read delivered secret-channel values from the lane 1 DSH credential records. */
export declare function createDshSecretValueReader(credentials: () => DshSecretCredentialsLike | undefined): HindsightSecretValueReader;
export interface HindsightSecretValueReader {
    readSecret(secretId: string): Promise<string | undefined>;
}
export interface HindsightClusterServicePort extends HindsightClusterSettingsPort {
    subscribe?(listener: () => void): () => void;
}
export interface HindsightWebhookReference {
    readonly clusterId: string;
    readonly bankId: string;
    readonly webhookId: string;
    readonly deliveryRef: string;
}
export interface LocalGitAccess {
    readonly configured: boolean;
    readonly source: 'helper' | 'ssh' | 'local' | 'none';
}
export interface LocalLlmAccess {
    readonly configured: boolean;
    readonly source: 'dsh-deepseek' | 'local';
}
export interface HindsightCredentialStatus {
    readonly configured: boolean;
    readonly required: boolean;
    readonly secretId: string;
    readonly source: 'cluster' | 'local-helper' | 'dsh-deepseek' | 'local' | 'missing';
    readonly revision?: number;
    readonly digest?: string;
    readonly state: 'ready' | 'missing' | 'non-exportable' | 'unreadable';
}
export interface HindsightWebhookDeliveryDiagnostic {
    readonly deliveryRef: string;
    readonly bankId?: string;
    readonly webhookId?: string;
    readonly secretId: string;
    readonly status: 'ready' | 'missing-reference' | 'mismatched-reference' | 'invalid';
    readonly revision?: number;
    readonly digest?: string;
}
export interface HindsightRequiredChecks {
    readonly settings: boolean;
    readonly llm: boolean;
    readonly git: boolean;
    readonly runtime: boolean;
    readonly repository: boolean;
    readonly coreReady: boolean;
    readonly missing: readonly string[];
}
export interface HindsightClusterSnapshot {
    readonly policy: 'cluster' | 'standalone';
    readonly settings: HindsightSettingsV1;
    readonly settingsRevision: number;
    readonly settingsInitialized: boolean;
    readonly credentials: {
        readonly llm: HindsightCredentialStatus;
        readonly git: HindsightCredentialStatus;
    };
    readonly webhookDeliveries: readonly ProtectedWebhookDelivery[];
    readonly webhookDiagnostics: readonly HindsightWebhookDeliveryDiagnostic[];
    readonly retainedWebhookRefs: readonly string[];
    readonly unreferencedWebhookRefs: readonly string[];
    readonly required: HindsightRequiredChecks;
    readonly nodeRevoked: boolean;
    readonly reason?: string;
}
export interface HindsightClusterSettingsOptions {
    readonly cluster: HindsightClusterServicePort;
    readonly secrets: HindsightSecretProvisionerPort;
    readonly secretValues?: HindsightSecretValueReader;
    readonly localGitAccess?: (remoteOverride?: {
        readonly url: string;
        readonly branch: string;
    }) => Promise<LocalGitAccess> | LocalGitAccess;
    readonly localLlmAccess?: (settings?: HindsightSettingsV1) => Promise<LocalLlmAccess> | LocalLlmAccess;
    readonly runtimeReady?: () => Promise<boolean> | boolean;
    readonly repositoryReady?: () => Promise<{
        readonly ok: boolean;
        readonly reason?: string;
    } | boolean>;
    readonly isRevoked?: () => boolean;
    readonly statePath?: string;
    readonly standaloneStatePath?: string;
}
/**
 * Connects Hindsight to replicated non-secret settings and the separate secret
 * channel. Required settings/LLM/Git/runtime/repository gate core readiness;
 * missing optional webhook sidecar entries only degrade webhooks.
 */
export declare class HindsightClusterSettings {
    private readonly options;
    private readonly settingsStore;
    constructor(options: HindsightClusterSettingsOptions);
    /** Inherited effective settings without any machine-local path or port fields. */
    getSettings(): {
        readonly policy: 'cluster' | 'standalone';
        readonly settings: HindsightSettingsV1;
        readonly revision: number;
        readonly initialized: boolean;
    };
    private credentialStatus;
    /** Publish an exportable LLM/Git credential through the secret channel only. */
    publishCredential(kind: 'llm' | 'git', value: string): Promise<PluginSecretDescriptorLike>;
    /** Publish one protected webhook sidecar entry through the secret channel only. */
    publishWebhookDelivery(entry: ProtectedWebhookDelivery): Promise<PluginSecretDescriptorLike>;
    /** Sidecar refs still present in the secret channel, including unreferenced ones. */
    listWebhookRefs(): {
        readonly retained: readonly string[];
        readonly unreferenced: readonly string[];
    };
    /**
     * Refresh secrets from trusted peers and evaluate Host readiness. Revoked
     * nodes receive no new revisions and are never reported ready.
     */
    evaluate(input?: {
        readonly webhookRefs?: readonly HindsightWebhookReference[];
        readonly peers?: readonly string[];
        readonly sync?: boolean;
        readonly remoteOverride?: {
            readonly url: string;
            readonly branch: string;
        };
    }): Promise<HindsightClusterSnapshot>;
}
export declare function webhookReferenceFromManifest(input: {
    readonly clusterId: string;
    readonly bankId: string;
    readonly webhookId: string;
    readonly deliveryRef: string;
}): HindsightWebhookReference;
export declare function clusterSettingsNamespace(): string;
export declare function isHindsightCredentialStatusReady(status: HindsightCredentialStatus): boolean;
export declare function hasRetainedWebhookReference(snapshot: HindsightClusterSnapshot, ref: string): boolean;
export declare function validWebhookDiagnosticStatus(status: string): boolean;
