import { CapabilityFailoverController, type CapabilityFailoverControllerOptions, type CapabilityFailoverSnapshot, type CapabilityNodeRole, type OwnerProof, type OwnerProofBinding } from '@dsh-studio/mesh-core';
import { type PluginSettingsEntry, type PluginSettingsState } from './plugin-settings.js';
export type ClusterCapabilityMode = 'normal' | 'emergency' | 'none';
/** Last known fixed owner for one capability. Null means no permitted owner. */
export interface ClusterCapabilityOwnership {
    readonly capability: string;
    readonly ownerNodeId: string | null;
    readonly generation: number;
    readonly mode: ClusterCapabilityMode;
    readonly term: number | null;
    readonly epoch: number | null;
    readonly updatedAt: number;
}
export interface ClusterPluginHostStatus {
    readonly configured: boolean;
    readonly running: boolean;
    readonly nodeId: string | null;
    readonly clusterId: string | null;
    readonly role: string | null;
    readonly leaderId: string | null;
    readonly activeLeader: boolean;
    readonly term: number;
    readonly commitIndex: number;
    readonly quorum: number;
    readonly voters: readonly string[];
    readonly workers: readonly string[];
    readonly jointWith?: readonly string[];
    readonly lease: {
        readonly term: number;
        readonly epoch: number;
        readonly leaderId: string;
    } | null;
}
export interface ClusterPluginStatus extends ClusterPluginHostStatus {
    readonly owners: Readonly<Record<string, ClusterCapabilityOwnership>>;
}
export type ClusterPluginListener = (status: ClusterPluginStatus) => void;
export type ClusterPeerRpcHandler = (params: unknown, from: string) => unknown | Promise<unknown>;
export interface ClusterPluginServiceHost {
    status(): ClusterPluginHostStatus;
    authorizePeer(nodeId: string): void;
    requestPeer<T>(nodeId: string, method: string, params: unknown, timeoutMs?: number): Promise<T>;
    registerInbound(method: string, handler: (params: unknown, from: string) => Promise<unknown>): () => void;
    pluginSettingsState?(): PluginSettingsState | undefined;
    propose?(command: unknown): Promise<unknown>;
    now?(): number;
    verifyOwnerProofIngress?(proof: OwnerProof, binding: OwnerProofBinding): Promise<void>;
    activeLeaderObservation?(): {
        readonly nodeId: string;
        readonly term: number;
        readonly epoch: number;
    } | null;
    capabilityLastSeen?(): number | undefined;
    saveCapabilityLastSeen?(wallTime: number): void;
}
export interface ClusterPluginServiceOptions {
    readonly host: ClusterPluginServiceHost;
    readonly pollIntervalMs?: number;
}
export interface CallCurrentWriterOptions {
    readonly timeoutMs?: number;
}
export interface PluginSettingsWriteInput {
    readonly namespace: string;
    readonly schemaVersion: number;
    readonly value: unknown;
    readonly expectedRevision: number;
    readonly proof: OwnerProof;
}
export interface PluginSettingsProofLifecycle {
    begin(proof: OwnerProof): void;
    finish(proof: OwnerProof, committed: boolean): void;
}
export type ClusterCapabilityFailoverOptions = Omit<CapabilityFailoverControllerOptions, 'localNodeId' | 'voters' | 'role' | 'nowWall'> & {
    readonly role?: CapabilityNodeRole;
};
/**
 * Public host-plugin seam. It exposes read-only cluster observations, a single
 * owner-addressed RPC path, and explicitly registered `plugin.<id>.<method>`
 * handlers. Peer identity always comes from the authenticated mesh transport.
 */
export declare class ClusterPluginService {
    private readonly host;
    private readonly pollIntervalMs;
    private readonly listeners;
    private readonly owners;
    private readonly rpcs;
    private timer;
    private lastPublished;
    private liveCapabilityActive;
    private liveCapabilityController;
    private liveCapabilityTimer;
    private liveCapabilityDispose;
    private liveCapabilityTimeoutMs;
    private readonly pendingDurableReady;
    private capabilitySnapshot;
    private ownerProofRevoked;
    private settingsProofLifecycle;
    constructor(options: ClusterPluginServiceOptions);
    status(): ClusterPluginStatus;
    subscribe(listener: ClusterPluginListener): () => void;
    refresh(): void;
    start(): void;
    stop(): void;
    dispose(): void;
    /** Trusted runtime policy updates the current capability owner; plugins only read it. */
    updateCapabilityOwnership(ownership: ClusterCapabilityOwnership): void;
    currentWriter(capability?: string): string | null;
    createCapabilityFailover(options?: ClusterCapabilityFailoverOptions): CapabilityFailoverController;
    applyCapabilityFailover(snapshot: CapabilityFailoverSnapshot): void;
    setCapabilityDurableReady(capability: string, ready: boolean): void;
    setOwnerProofRevocationChecker(checker: (proofId: string) => boolean): void;
    setSettingsProofLifecycle(lifecycle: PluginSettingsProofLifecycle): void;
    capabilityFailoverSnapshot(): CapabilityFailoverSnapshot | undefined;
    startLiveCapabilityFailover(options?: {
        readonly timeoutMs?: number;
        readonly intervalMs?: number;
    }): void;
    stopLiveCapabilityFailover(): void;
    refreshCapabilityFailover(): Promise<CapabilityFailoverSnapshot | undefined>;
    completeCapabilityReconciliation(capability?: string): Promise<CapabilityFailoverSnapshot | undefined>;
    getPluginSettings<T = unknown>(namespace: string): PluginSettingsEntry<T> | undefined;
    setPluginSettings(input: PluginSettingsWriteInput): Promise<PluginSettingsEntry>;
    registerPeerRpc(method: string, handler: ClusterPeerRpcHandler): () => void;
    callCurrentWriter<T>(capability: string, method: string, params: unknown, options?: CallCurrentWriterOptions): Promise<T>;
    callPeer<T>(nodeId: string, method: string, params: unknown, options?: CallCurrentWriterOptions): Promise<T>;
    private notify;
}
