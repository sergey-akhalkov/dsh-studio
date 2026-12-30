import type { ClusterPluginStatus } from './plugin-service.js';
export interface PluginSecretDescriptor {
    readonly secretId: string;
    readonly revision: number;
    readonly digest: string;
    readonly required: boolean;
    readonly exportable: boolean;
    readonly updatedAt: number;
    readonly updatedBy: string;
}
export interface PluginSecretAcknowledgement {
    readonly secretId: string;
    readonly revision: number;
    readonly digest: string;
    readonly from: string;
}
export interface PluginSecretStore {
    read(secretId: string): Promise<string | undefined> | string | undefined;
    write(secretId: string, value: string): Promise<void> | void;
    remove?(secretId: string): Promise<void> | void;
}
export type PluginSecretState = 'ready' | 'missing' | 'non-exportable';
export interface PluginSecretReadinessEntry {
    readonly secretId: string;
    readonly required: boolean;
    readonly state: PluginSecretState;
    readonly revision?: number;
    readonly digest?: string;
}
export interface PluginSecretReadiness {
    readonly requiredReady: boolean;
    readonly coreReady: boolean;
    readonly allReady: boolean;
    readonly degraded: boolean;
    readonly entries: readonly PluginSecretReadinessEntry[];
}
export interface PublishPluginSecretInput {
    readonly secretId: string;
    readonly value: string;
    readonly required?: boolean;
    readonly exportable?: boolean;
}
export interface ClusterSecretTransport {
    status(): Pick<ClusterPluginStatus, 'configured' | 'nodeId' | 'voters' | 'workers'>;
    registerPeerRpc(method: string, handler: (params: unknown, from: string) => unknown | Promise<unknown>): () => void;
    callPeer<T>(nodeId: string, method: string, params: unknown, options?: {
        readonly timeoutMs?: number;
    }): Promise<T>;
}
export interface ClusterSecretProvisionerOptions {
    readonly cluster: ClusterSecretTransport;
    readonly store: PluginSecretStore;
    readonly now?: () => number;
    readonly statePath?: string;
    readonly pollIntervalMs?: number;
}
export interface DshCredentialRecordLike {
    readonly kind?: unknown;
    readonly key?: unknown;
}
export interface DshCredentialsServiceLike {
    readRecord(key: string): Promise<DshCredentialRecordLike | undefined>;
    modifyRecord(key: string, mutate: (current: DshCredentialRecordLike | undefined) => Promise<DshCredentialRecordLike | undefined>): Promise<DshCredentialRecordLike | undefined>;
    deleteRecord?(key: string): Promise<void>;
}
export declare const PLUGIN_SECRET_RPC_METHODS: {
    readonly manifest: "plugin.remote-agents.secret.manifest";
    readonly fetch: "plugin.remote-agents.secret.fetch";
    readonly ack: "plugin.remote-agents.secret.ack";
};
/** DSH credentials-record adapter; the derived key is not a secret value. */
export declare function createDshSecretStore(credentials: () => DshCredentialsServiceLike | undefined): PluginSecretStore;
export declare class ClusterSecretProvisioner {
    private readonly cluster;
    private readonly store;
    private readonly now;
    private readonly statePath;
    private readonly pollIntervalMs;
    private readonly descriptors;
    private readonly acknowledgements;
    private readonly secretLocks;
    private readonly disposers;
    private timer;
    private syncing;
    constructor(options: ClusterSecretProvisionerOptions);
    listSecrets(): readonly PluginSecretDescriptor[];
    getSecretDescriptor(secretId: string): PluginSecretDescriptor | undefined;
    receivedAcknowledgements(): readonly PluginSecretAcknowledgement[];
    publishSecret(input: PublishPluginSecretInput): Promise<PluginSecretDescriptor>;
    secretReadiness(requests: readonly {
        readonly secretId: string;
        readonly required: boolean;
    }[]): Promise<PluginSecretReadiness>;
    syncSecrets(peerIds?: readonly string[]): Promise<void>;
    start(): void;
    stop(): void;
    dispose(): void;
    private syncOnce;
    private mergeDescriptors;
    private runExclusive;
    private readVerified;
    private handleFetch;
    private handleAck;
    private loadDescriptors;
    private saveDescriptors;
}
