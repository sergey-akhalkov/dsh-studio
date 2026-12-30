import { type OwnerAuthorityConfig, type OwnerProofBinding, type OwnerProofVerifier, type OwnerTrustState } from '@dsh-studio/mesh-core';
export interface RootSessionBinding {
    readonly sessionId: string;
    readonly createdAt: number;
    readonly cwd?: string;
    readonly workspaceId?: string;
}
export interface RootSessionHostPort {
    list(callerSessionId: string, input?: {
        readonly nodeId?: string;
    }): Promise<unknown>;
    localCatalog?(): Promise<{
        readonly nodeId: 'local';
        readonly workspaces: readonly {
            readonly id: string;
            readonly title?: string;
            readonly path?: string;
        }[];
    }>;
    spawn(callerSessionId: string, input: {
        readonly nodeId?: string;
        readonly workspaceId: string;
        readonly agentPreset?: string;
        readonly requestId?: string;
    }, signal?: AbortSignal): Promise<Record<string, unknown>>;
    prompt(callerSessionId: string, input: {
        readonly nodeId?: string;
        readonly sessionId: string;
        readonly text: string;
        readonly requestId?: string;
    }, signal?: AbortSignal): Promise<Record<string, unknown>>;
    wait(callerSessionId: string, input: {
        readonly nodeId?: string;
        readonly sessionId: string;
        readonly promptRequestId: string;
        readonly afterSeq?: number;
        readonly timeoutMs?: number;
        readonly maxMessages?: number;
        readonly limit?: number;
    }, signal?: AbortSignal): Promise<Record<string, unknown>>;
    stop(callerSessionId: string, input: {
        readonly nodeId?: string;
        readonly sessionId: string;
        readonly requestId?: string;
    }, signal?: AbortSignal): Promise<Record<string, unknown>>;
    sessionBinding(sessionId: string): Promise<RootSessionBinding | undefined>;
}
export interface RootSessionAuthorityPort {
    grant(request: unknown): unknown;
    revoke(sessionId: string): boolean;
    setPolicy(policy: unknown): unknown;
    approvePolicy(taskId: string): unknown;
    suspendPolicy(taskId: string, reason?: string): unknown;
    clearPolicy(taskId: string): boolean;
}
export interface RootSessionServices {
    readonly sessionToolsHost?: RootSessionHostPort;
    readonly sessionSpawnAuthority?: RootSessionAuthorityPort;
}
export interface RemoteRootSessionTarget {
    readonly nodeId: string;
    readonly label?: string;
    readonly reachable: boolean;
    readonly workspaces: readonly {
        readonly id: string;
        readonly title?: string;
        readonly path?: string;
    }[];
    readonly error?: {
        readonly code: string;
        readonly message: string;
    };
}
export interface RemoteRootSessionTransportPort {
    listTargets(): Promise<readonly RemoteRootSessionTarget[]>;
    spawn(request: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>>;
    prompt(request: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>>;
    wait(request: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>>;
    stop(request: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>>;
}
export interface RootSessionAddress {
    readonly nodeId: string;
    readonly clusterId: string;
    readonly profileId: string;
    readonly instanceId: string;
}
export interface OwnerTrustViewLike {
    readonly state: OwnerTrustState;
    readonly confirmation: {
        readonly revision: number;
        readonly confirmedAt: number;
    } | null;
}
export interface RootSessionTransportOptions {
    readonly status: () => {
        readonly configured: boolean;
        readonly nodeId?: string;
        readonly clusterId?: string;
    };
    readonly peerNodeIds: () => readonly string[];
    readonly isTrustedNode: (nodeId: string) => boolean;
    readonly isRevokedNode: (nodeId: string) => boolean;
    readonly assertPeerAuthorized: (nodeId: string) => void;
    readonly requestPeer: <T>(nodeId: string, method: string, params: unknown, timeoutMs?: number, signal?: AbortSignal) => Promise<T>;
    readonly targetAddress: () => RootSessionAddress;
    readonly assertTargetAddress: (expected: {
        readonly nodeId?: string;
        readonly clusterId?: string;
        readonly profileId?: string;
        readonly instanceId?: string;
    }) => void;
    readonly host: () => RootSessionHostPort | undefined;
    readonly authority: () => RootSessionAuthorityPort | undefined;
    readonly allowedWorkspaceIds: () => readonly string[] | undefined;
    readonly allowedWorkspaceRoots?: () => readonly string[] | undefined;
    readonly label?: () => string | undefined;
    readonly now: () => number;
    readonly ownerTrustView: () => OwnerTrustViewLike;
    readonly ownerConfig: () => OwnerAuthorityConfig;
    readonly verifier: OwnerProofVerifier;
    readonly maxOwnerTrustStalenessMs: number;
    readonly proofStatePath?: string;
}
export declare function rootSessionOwnerCommandBinding(clusterId: string, targetNode: string, command: unknown): OwnerProofBinding;
export declare class RootSessionTransport {
    private readonly options;
    private readonly addresses;
    private readonly consumedProofs;
    private proofStateError;
    readonly transport: RemoteRootSessionTransportPort;
    constructor(options: RootSessionTransportOptions);
    private proofStatePath;
    private loadConsumedProofs;
    private persistConsumedProofs;
    private status;
    private requireConfigured;
    private requireHost;
    private requireAuthority;
    private targetAddress;
    private parseTargetAddress;
    private request;
    private listTargets;
    private assertPeerAddress;
    private targetWorkspaces;
    private handleCatalog;
    private handleSpawn;
    private installRemoteGrant;
    private checkTargetSessionScope;
    private handlePrompt;
    private handleWait;
    private handleStop;
    private reserveProof;
    applyOwnerCommand(command: unknown, proof: unknown): Promise<unknown>;
    private handleOwnerCommand;
    rpcHandlers(): Record<string, (params: unknown, from: string) => Promise<unknown>>;
}
