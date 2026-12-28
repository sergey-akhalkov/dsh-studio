import { type NodeCredential, type NodeRole, type OwnerProof } from '@dsh-studio/mesh-core';
import { type AdminCaller, type ManagedNetworkPeer, type RemoteAgentsCluster } from './cluster.js';
import { type HostNetworkDiscoveryConfig } from './network.js';
export type JoinStage = 'idle' | 'scanning' | 'requested' | 'awaiting-approval' | 'confirmed' | 'syncing' | 'joined' | 'denied' | 'expired' | 'error';
export interface JoinTargetView {
    readonly nodeId: string;
    readonly label: string;
    readonly host: string;
    readonly port: number;
    readonly joinPort: number;
    readonly publicKey: string;
    readonly seenAt: number;
}
export interface JoinSessionView {
    readonly active: boolean;
    readonly stage: JoinStage;
    readonly scanning: boolean;
    readonly target?: JoinTargetView;
    readonly invitationId?: string;
    readonly code?: string;
    readonly expiresAt?: number;
    readonly error?: {
        readonly code: string;
        readonly message: string;
    };
}
export interface JoinProvisioningPayload {
    readonly schema: 1;
    readonly clusterId: string;
    readonly role: NodeRole;
    readonly invitationId: string;
    readonly credential: NodeCredential;
    readonly psk: string;
    readonly peers: readonly ManagedNetworkPeer[];
    readonly voters: readonly string[];
    readonly workers: readonly string[];
    readonly endpoints: Readonly<Record<string, {
        readonly host: string;
        readonly port: number;
    }>>;
}
export declare class JoinError extends Error {
    readonly code: string;
    readonly name = "JoinError";
    constructor(code: string, message: string);
}
export interface JoinCoordinatorOptions {
    readonly cluster: RemoteAgentsCluster;
    readonly stateDir: string;
    readonly discovery?: HostNetworkDiscoveryConfig;
    readonly now?: () => number;
    readonly timeoutMs?: number;
    readonly onAdmittedPeer?: (peer: ManagedNetworkPeer) => void;
}
export declare class RemoteJoinCoordinator {
    private readonly cluster;
    private readonly stateDir;
    private readonly discoveryConfig;
    private readonly now;
    private readonly timeoutMs;
    private readonly onAdmittedPeer;
    private server;
    private serverBoundPort;
    private scan;
    private readonly joinTargets;
    private localJoin;
    private readonly admissions;
    private readonly sessions;
    private readonly sessionByJoiner;
    constructor(options: JoinCoordinatorOptions);
    private get localJoinPath();
    private get admissionsPath();
    private loadAdmissions;
    private persistAdmissions;
    private loadLocalJoin;
    private persistLocalJoin;
    private localView;
    joinStatus(): JoinSessionView;
    admissionViews(): readonly {
        readonly invitationId: string;
        readonly joinerNodeId: string;
        readonly joinerLabel: string;
        readonly state: 'approving' | 'pairing-committed' | 'unresolved' | 'approved';
        readonly endpoint: {
            readonly host: string;
            readonly port: number;
        };
    }[];
    joinTargetsView(): readonly JoinTargetView[];
    startScan(caller?: AdminCaller): Promise<JoinSessionView>;
    stopScan(): Promise<JoinSessionView>;
    requestJoin(targetNodeId: string): Promise<JoinSessionView>;
    confirmJoin(enteredCode?: string): Promise<JoinSessionView>;
    pollJoin(): Promise<JoinSessionView>;
    private acknowledge;
    cancelJoin(): JoinSessionView;
    private isClusterSynced;
    reconcileAdmissions(): Promise<void>;
    approvalTarget(invitationId: string): {
        readonly nodeId: string;
        readonly endpoint: {
            readonly host: string;
            readonly port: number;
        };
    } | undefined;
    approveJoin(invitationId: string, code: string, proof?: OwnerProof): Promise<JoinSessionView>;
    private serverApprovedView;
    denyJoin(invitationId: string): Promise<void>;
    startServer(): Promise<void>;
    stopServer(): Promise<void>;
    serverPort(): number | undefined;
    private handleHttp;
    private dispatch;
    private pruneSessions;
    private handlePrepare;
    private handleRequest;
    private handleConfirm;
    private handleComplete;
    private assertLocalCaller;
    private sendJson;
    private sendError;
}
