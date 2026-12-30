import { type AdapterResourceSlot, type NodeRole, type OwnerProofVerifier, type PairingInvitation, type TrustedNode } from '@dsh-studio/mesh-core';
import type { PlacementLeadershipSnapshot } from './automation-placement.js';
import type { BoardCommand, BoardCommandResult, BoardState } from './board.js';
import { type AdminCaller, type ClusterLifecycleStatus, type ClusterRaftOptions, type ClusterRuntimeFactory, type OwnerRegistrationVerifier, RemoteAgentsCluster } from './cluster.js';
import { PendingInteractionBridge } from './interaction-bridge.js';
import { RemoteJoinCoordinator } from './join.js';
import { type LeadSessionHost, RemoteAgentsLeadService } from './lead.js';
import { type HostNetworkConfig, type HostNetworkDiscoveryConfig } from './network.js';
import { ClusterSecretProvisioner, type PluginSecretStore } from './plugin-secrets.js';
import { ClusterPluginService } from './plugin-service.js';
import { type RemoteReadModelOptions, RemoteSessionReadModel } from './read-model.js';
import { type RemoteRootSessionTransportPort, type RootSessionServices } from './root-session-transport.js';
import { type RemoteSessionUiKind, type RemoteSessionUiSnapshot, type SessionUiHostSurfaces } from './session-ui.js';
import { type LeadCaller, type LeaderLeaseStatus, type OrchestrationLeadService, type OrchestrationWorkers, type RemoteAgentToolRegistry } from './tools.js';
import type { WorkerOwnerTrustProvider, WorkerSupervisor } from './worker.js';
export interface RemoteAgentsWorkspaceConfig {
    readonly id: string;
    readonly title?: string;
    readonly path: string;
}
/** Owner-defaults and machine-local profile configuration for the Host half. */
export interface RemoteAgentsHostConfig {
    readonly stateDir?: string;
    /** Stable profile-level WebAuthn relying-party ID; required to activate cluster services. */
    readonly rpId?: string;
    /** Stable profile-level WebAuthn origin; required to activate cluster services. */
    readonly origin?: string;
    readonly hasOwnerUi?: boolean;
    readonly profileId?: string;
    readonly instanceId?: string;
    readonly role?: NodeRole;
    readonly nodeId?: string;
    readonly label?: string;
    readonly clusterId?: string;
    readonly invitationTtlMs?: number;
    readonly allowedWorkspaceRoots?: readonly string[];
    readonly workspaces?: readonly RemoteAgentsWorkspaceConfig[];
    readonly maxConcurrentRuns?: number;
    readonly defaultTimeBudgetMs?: number;
    readonly defaultCostBudget?: number;
    readonly maxTimeBudgetMs?: number;
    readonly maxCostBudget?: number;
    readonly resourceSlots?: readonly AdapterResourceSlot[];
    readonly labels?: readonly string[];
    /** Machine-local listener/discovery/peer configuration. Omitted uses a loopback-only listener. */
    readonly network?: HostNetworkConfig;
    /** Optional LAN discovery override for the plugin-managed network/join flow. */
    readonly discovery?: HostNetworkDiscoveryConfig;
    readonly voters?: readonly string[];
    readonly initialWorkers?: readonly string[];
    readonly ownerTrustStalenessMs?: number;
    readonly budgetSweepIntervalMs?: number;
    readonly costPerToken?: number;
    readonly peerCheckIntervalMs?: number;
}
export interface ResolvedRemoteAgentsHostConfig {
    readonly stateDir: string;
    readonly rpId: string;
    readonly origin: string;
    readonly hasOwnerUi: boolean;
    readonly profileId: string;
    readonly instanceId: string;
    readonly role: NodeRole;
    readonly nodeId?: string;
    readonly label?: string;
    readonly clusterId?: string;
    readonly invitationTtlMs?: number;
    readonly allowedWorkspaceRoots: readonly string[];
    readonly workspaces: readonly RemoteAgentsWorkspaceConfig[];
    readonly maxConcurrentRuns: number;
    readonly defaultTimeBudgetMs: number;
    readonly defaultCostBudget: number;
    readonly maxTimeBudgetMs?: number;
    readonly maxCostBudget?: number;
    readonly resourceSlots?: readonly AdapterResourceSlot[];
    readonly labels: readonly string[];
    readonly network?: HostNetworkConfig;
    readonly discovery?: HostNetworkDiscoveryConfig;
    readonly voters?: readonly string[];
    readonly workers?: readonly string[];
    readonly ownerTrustStalenessMs: number;
    readonly budgetSweepIntervalMs: number;
    readonly costPerToken: number;
    readonly peerCheckIntervalMs: number;
}
/** Resolve the rendered Host row config, rejecting invalid values instead of falling back. */
export declare function resolveRemoteAgentsConfig(raw?: unknown): ResolvedRemoteAgentsHostConfig;
export interface RemoteAgentsWorkerFactoryContext {
    readonly nodeId: string;
    readonly clusterId: string;
    readonly stateDir: string;
    readonly role: NodeRole;
    readonly ownerTrustProvider: WorkerOwnerTrustProvider;
}
export interface RemoteAgentsLocalWorkerInfo {
    readonly os?: string;
    readonly labels?: readonly string[];
    readonly workspaces?: readonly string[];
    readonly presets?: readonly string[];
    readonly resources?: readonly {
        readonly id: string;
        readonly capacity?: number;
        readonly available?: number;
        readonly labels?: readonly string[];
    }[];
}
export interface RemoteAgentsHostOptions {
    readonly stateDir: string;
    readonly rpId: string;
    readonly origin: string;
    readonly verifier: OwnerProofVerifier;
    readonly registrationVerifier?: OwnerRegistrationVerifier;
    readonly hasOwnerUi: boolean;
    readonly profileId?: string;
    readonly instanceId?: string;
    readonly role?: NodeRole;
    readonly nodeId?: string;
    readonly label?: string;
    readonly clusterId?: string;
    readonly now?: () => number;
    readonly wallClock?: () => number;
    readonly invitationTtlMs?: number;
    readonly runtime?: ClusterRuntimeFactory;
    readonly raft?: Omit<ClusterRaftOptions, 'stateMachine'>;
    readonly network?: HostNetworkConfig;
    readonly discovery?: HostNetworkDiscoveryConfig;
    readonly voters?: readonly string[];
    readonly initialWorkers?: readonly string[];
    readonly ownerTrustStalenessMs?: number;
    readonly peerCheckIntervalMs?: number;
    readonly leadSessionHost?: LeadSessionHost;
    /** Real DSH session/workspace services for the Host remote read model. */
    readonly readModelServices?: Pick<RemoteReadModelOptions, 'controller' | 'sessions' | 'sessionTitle' | 'sessionQuery' | 'sessionProjections' | 'workspaceRegistry' | 'agentPresets' | 'llm' | 'sessionCommands' | 'fileUploads'>;
    /** Lazy owning-Host Forge/worktree services used for remote Session panel status. */
    readonly sessionUiServices?: SessionUiHostSurfaces;
    /** Workspace allowlist enforced by the remotely reachable read model. */
    readonly readModelAccess?: {
        readonly allowedWorkspaceRoots: readonly string[];
        readonly allowedWorkspaceIds: readonly string[];
    };
    /** Explicit worker directory, used by tests or a future cross-node transport. */
    readonly workers?: OrchestrationWorkers;
    readonly workerFactory?: (context: RemoteAgentsWorkerFactoryContext) => WorkerSupervisor | undefined;
    readonly localWorkerInfo?: RemoteAgentsLocalWorkerInfo;
    readonly isTrustedNode?: (nodeId: string) => boolean;
    readonly isRevokedNode?: (nodeId: string) => boolean;
    readonly rootSessionServices?: RootSessionServices;
    readonly logger?: {
        warn(message: string): void;
    };
    readonly secretStore?: PluginSecretStore;
}
/**
 * One composed remote-agents Host runtime. Tests and the Cordis entry build the
 * same runtime; the Cordis entry supplies the profile/Session dependencies.
 */
export declare class RemoteAgentsHostRuntime implements OrchestrationLeadService {
    readonly cluster: RemoteAgentsCluster;
    readonly onboarding: RemoteJoinCoordinator;
    readonly workers: OrchestrationWorkers;
    readonly interactions: PendingInteractionBridge;
    readonly plugins: ClusterPluginService;
    readonly secrets: ClusterSecretProvisioner | undefined;
    private readonly sessionUi;
    private readonly options;
    private readonly managedNetworkEnabled;
    private readonly replication;
    private leadCached;
    private leadKey;
    private workerSupervisor;
    private workerKey;
    private workerFailureKey;
    private workerActive;
    private mesh;
    private readonly pluginRpcInbound;
    private discovery;
    private trustTimer;
    private trustCheckInFlight;
    private toolsRuntime;
    private toolsDisposer;
    private readModelCached;
    private readModelKey;
    private readonly watchDisposers;
    private readonly watchTimers;
    private readonly rootSessionBridge;
    /** Actual loopback/LAN listener port while configured and running. */
    get networkPort(): number | undefined;
    /** True while the configured UDP discovery socket is running. */
    get discoveryListening(): boolean;
    constructor(options: RemoteAgentsHostOptions);
    /** Optional authenticated transport consumed by plugin-session-tools for paired targets. */
    get remoteRootSessionTransport(): RemoteRootSessionTransportPort;
    /** Apply one owner-signed grant or policy command on this owning Host. */
    applyRootSessionOwnerCommand(command: unknown, proof: unknown): Promise<unknown>;
    start(): Promise<ClusterLifecycleStatus>;
    stop(): Promise<void>;
    /** Real-session read model for this configured Host. */
    get readModel(): RemoteSessionReadModel;
    /** Owning-Host Forge/worktree state for a bridged remote session. */
    readSessionUi(kind: RemoteSessionUiKind, sessionId: string, revisit?: boolean): Promise<RemoteSessionUiSnapshot>;
    private relationLinks;
    /** Watch a remote session for this peer so its pending interactions are bridged. */
    touchRemoteWatch(from: string, sessionId: string): Promise<void>;
    /** Send one authenticated request to a paired peer over the running mesh. */
    requestPeer<T>(nodeId: string, method: string, params: unknown, timeoutMs?: number, signal?: AbortSignal): Promise<T>;
    /** Lead-session authority for the currently configured cluster; refuses while unconfigured. */
    get lead(): RemoteAgentsLeadService;
    leaseStatus(): LeaderLeaseStatus;
    leadershipSnapshot(): PlacementLeadershipSnapshot;
    resolveLeadCaller(input: {
        readonly sessionId: string;
        readonly nodeId?: string;
    }): LeadCaller;
    assertLeadAuthority(caller: LeadCaller): LeadCaller;
    boardState(): BoardState;
    applyBoardCommand(caller: LeadCaller, command: BoardCommand): Promise<BoardCommandResult>;
    /** Register the model-facing orchestration tools; repeated calls return the active disposer. */
    registerTools(registry: RemoteAgentToolRegistry): () => void;
    private disposeTools;
    private ownerTrustProvider;
    private startTrustWatch;
    private revokeLocalWorker;
    private checkClusterTrust;
    private pluginHostStatus;
    private readCapabilityLastSeen;
    private saveCapabilityLastSeen;
    private registerPluginInbound;
    private installPluginRpcHandler;
    private createNetworkListener;
    private createNetworkDiscovery;
    private localLeaderService;
    private assertWorkerLeaderPeer;
    private requireLocalWorker;
    private assertRequestLeader;
    private registerRpcHandlers;
    private createLeadRelay;
    private requestLeader;
    private requestPairingPeer;
    /** Start joining a trusted PC over the configured authenticated peer link. */
    joinPairingInvitation(invitation: PairingInvitation, caller: AdminCaller): Promise<void>;
    /** Confirm the matching pairing code locally and deliver the signed confirmation to the inviter. */
    confirmPairingJoin(invitationId: string, enteredCode: string, inviterNodeId: string, caller: AdminCaller): Promise<void>;
    /** Fetch the completed node credential from the inviter and adopt the pairing. */
    finishPairingJoin(inviterNodeId: string, invitationId: string): Promise<TrustedNode>;
    private requestWorker;
    private remoteWorkerProxy;
    private createWorkerDirectory;
    private ensureWorker;
    private placementInfo;
    private workerProxy;
}
/** Build the composed Host runtime. The caller owns `start()` and `stop()`. */
export declare function createRemoteAgentsHost(options: RemoteAgentsHostOptions): RemoteAgentsHostRuntime;
