import { type DiscoveredJoinTarget, MeshDiscovery, MeshTransport, type RaftTransport } from '@dsh-studio/mesh-core';
export declare const DEFAULT_JOIN_DISCOVERY_PORT = 47824;
export declare const REMOTE_AGENTS_RPC_METHODS: {
    readonly leadOpen: "remote-agents.lead.open";
    readonly leadStream: "remote-agents.lead.stream";
    readonly leadPrompt: "remote-agents.lead.prompt";
    readonly workerAdmit: "remote-agents.worker.admit";
    readonly workerFollowUp: "remote-agents.worker.followUp";
    readonly workerCancel: "remote-agents.worker.cancel";
    readonly workerReconcile: "remote-agents.worker.reconcile";
    readonly workerStatus: "remote-agents.worker.status";
    readonly workerPlacement: "remote-agents.worker.placement";
    readonly workerPendingEvents: "remote-agents.worker.pendingEvents";
    readonly workerAcknowledgeEvent: "remote-agents.worker.acknowledgeEvent";
    readonly clusterAuthorize: "remote-agents.cluster.authorize";
    readonly pairingJoinRequest: "remote-agents.pairing.joinRequest";
    readonly pairingJoinConfirm: "remote-agents.pairing.joinConfirm";
    readonly pairingJoinComplete: "remote-agents.pairing.joinComplete";
    readonly remoteCatalog: "remote-agents.remote.catalog";
    readonly remoteSessionOpen: "remote-agents.remote.sessionOpen";
    readonly remoteSessionStream: "remote-agents.remote.sessionStream";
    readonly remotePrompt: "remote-agents.remote.prompt";
    readonly remoteStop: "remote-agents.remote.stop";
    readonly remoteDecision: "remote-agents.remote.decision";
    readonly remoteSessionUi: "remote-agents.remote.sessionUi";
    readonly remoteSessionAction: "remote-agents.remote.sessionAction";
    readonly rootSessionCatalog: "remote-agents.root-session.catalog";
    readonly rootSessionSpawn: "remote-agents.root-session.spawn";
    readonly rootSessionPrompt: "remote-agents.root-session.prompt";
    readonly rootSessionWait: "remote-agents.root-session.wait";
    readonly rootSessionStop: "remote-agents.root-session.stop";
    readonly rootSessionOwnerCommand: "remote-agents.root-session.ownerCommand";
};
export interface HostNetworkTlsConfig {
    readonly caPath: string;
    readonly certPath: string;
    readonly keyPath: string;
}
export interface HostNetworkPskConfig {
    readonly keyPath: string;
}
export interface HostNetworkPeerConfig {
    readonly id: string;
    readonly host: string;
    readonly port: number;
}
export interface HostNetworkDiscoveryConfig {
    readonly port: number;
    readonly targets?: readonly string[];
    readonly targetPorts?: readonly number[];
    readonly announceIntervalMs?: number;
}
export interface HostNetworkConfig {
    readonly host: string;
    readonly port: number;
    readonly peers?: readonly HostNetworkPeerConfig[];
    readonly tls?: HostNetworkTlsConfig;
    readonly psk?: HostNetworkPskConfig;
    readonly discovery?: HostNetworkDiscoveryConfig;
    readonly requestTimeoutMs?: number;
    readonly maxBodyBytes?: number;
}
export declare function parseDiscovery(value: unknown): HostNetworkDiscoveryConfig | undefined;
export interface ManagedHostNetwork {
    readonly host: string;
    readonly port: number;
    readonly pskKey: Buffer;
    readonly peers: readonly HostNetworkPeerConfig[];
    readonly requestTimeoutMs?: number;
    readonly maxBodyBytes?: number;
}
/** Parse the optional machine-local network block; rejecting partial/mixed auth configs. */
export declare function parseHostNetworkConfig(value: unknown): HostNetworkConfig | undefined;
/** Create the authenticated mesh listener for one node; caller starts and stops it. */
export declare function createHostMeshTransport(config: HostNetworkConfig | undefined, nodeId: string): MeshTransport;
/** Authenticated mesh transport backed by plugin-generated managed network material. */
export declare function createManagedMeshTransport(network: ManagedHostNetwork, nodeId: string): MeshTransport;
/** Optional UDP discovery, advertising this node only as a join candidate. */
export declare function createHostDiscovery(config: HostNetworkConfig | undefined, context: {
    readonly nodeId: string;
    readonly label: string;
    readonly publicKey: string;
    readonly onCandidate: (candidate: {
        readonly nodeId: string;
        readonly label: string;
        readonly host: string;
        readonly port: number;
        readonly joinPort: number;
        readonly publicKey: string;
        readonly seenAt: number;
    }) => void;
}, meshPort: number): MeshDiscovery | undefined;
/** Configured trusted PC discovery: a public join target only, never cluster secrets. */
export declare function createHostJoinTargetDiscovery(discoveryConfig: HostNetworkDiscoveryConfig | undefined, context: {
    readonly nodeId: string;
    readonly label: string;
    readonly publicKey: string;
    readonly onCandidate?: (candidate: {
        readonly nodeId: string;
        readonly label: string;
        readonly host: string;
        readonly port: number;
        readonly joinPort: number;
        readonly publicKey: string;
        readonly seenAt: number;
    }) => void;
}, meshPort: number, joinPort: number): MeshDiscovery | undefined;
/** Fresh PC opt-in scan: listens for trusted join targets and never announces or trusts. */
export declare function createHostJoinScanDiscovery(discoveryConfig: HostNetworkDiscoveryConfig | undefined, nodeId: string, onJoinTarget: (target: DiscoveredJoinTarget) => void): MeshDiscovery;
/** Raft transport backed by the mesh listener, resolved lazily when the listener starts. */
export declare function createDeferredMeshRaftTransport(getMesh: () => MeshTransport | undefined, timeoutMs?: number): RaftTransport;
