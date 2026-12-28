import type { AdapterResourceSlot, NodeRole, OwnerProofVerifier } from '@dsh-studio/mesh-core';
import type { BoardCommand, BoardCommandResult, BoardState } from './board.js';
import { type ClusterLifecycleStatus, type ClusterRaftOptions, type ClusterRuntimeFactory, type OwnerRegistrationVerifier, RemoteAgentsCluster } from './cluster.js';
import { type LeadSessionHost, RemoteAgentsLeadService } from './lead.js';
import { type LeadCaller, type LeaderLeaseStatus, type OrchestrationLeadService, type OrchestrationWorkers, type RemoteAgentToolRegistry } from './tools.js';
import type { WorkerSupervisor } from './worker.js';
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
}
export interface ResolvedRemoteAgentsHostConfig {
    readonly stateDir: string;
    readonly rpId?: string;
    readonly origin?: string;
    readonly hasOwnerUi: boolean;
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
}
/** Resolve the rendered Host row config, rejecting invalid values instead of falling back. */
export declare function resolveRemoteAgentsConfig(raw?: unknown): ResolvedRemoteAgentsHostConfig;
export interface RemoteAgentsWorkerFactoryContext {
    readonly nodeId: string;
    readonly clusterId: string;
    readonly stateDir: string;
    readonly role: NodeRole;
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
    readonly role?: NodeRole;
    readonly nodeId?: string;
    readonly label?: string;
    readonly clusterId?: string;
    readonly now?: () => number;
    readonly wallClock?: () => number;
    readonly invitationTtlMs?: number;
    readonly runtime?: ClusterRuntimeFactory;
    readonly raft?: Omit<ClusterRaftOptions, 'stateMachine'>;
    readonly leadSessionHost?: LeadSessionHost;
    /** Explicit worker directory, used by tests or a future cross-node transport. */
    readonly workers?: OrchestrationWorkers;
    readonly workerFactory?: (context: RemoteAgentsWorkerFactoryContext) => WorkerSupervisor | undefined;
    readonly localWorkerInfo?: RemoteAgentsLocalWorkerInfo;
    readonly isTrustedNode?: (nodeId: string) => boolean;
    readonly isRevokedNode?: (nodeId: string) => boolean;
    readonly logger?: {
        warn(message: string): void;
    };
}
/**
 * One composed remote-agents Host runtime. Tests and the Cordis entry build the
 * same runtime; the Cordis entry supplies the profile/Session dependencies.
 */
export declare class RemoteAgentsHostRuntime implements OrchestrationLeadService {
    readonly cluster: RemoteAgentsCluster;
    readonly workers: OrchestrationWorkers;
    private readonly options;
    private readonly replication;
    private leadCached;
    private leadKey;
    private workerSupervisor;
    private workerKey;
    private workerFailureKey;
    private toolsRuntime;
    private toolsDisposer;
    constructor(options: RemoteAgentsHostOptions);
    start(): Promise<ClusterLifecycleStatus>;
    stop(): Promise<void>;
    /** Lead-session authority for the currently configured cluster; refuses while unconfigured. */
    get lead(): RemoteAgentsLeadService;
    leaseStatus(): LeaderLeaseStatus;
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
    private ensureWorker;
    private placementInfo;
    private workerProxy;
}
/** Build the composed Host runtime. The caller owns `start()` and `stop()`. */
export declare function createRemoteAgentsHost(options: RemoteAgentsHostOptions): RemoteAgentsHostRuntime;
