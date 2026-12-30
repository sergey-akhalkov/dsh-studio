import { type AppendEntriesRequest, type AppendEntriesResponse, type DiscoveredCandidate, type DiscoveredMember, type JoinerConfirmation, type JoinRequest, type LogEntry, type MembershipAuthorizationPolicy, type MembershipChange, type MembershipChangeKind, type MembershipRole, type NodeCredential, type NodeRole, type OwnerAuthorityConfig, type OwnerDeviceRecord, type OwnerDeviceRegistration, type OwnerProof, type OwnerProofBinding, type OwnerProofVerifier, type OwnerTrustCommand, type OwnerTrustState, type PairingInvitation, type PairingResult, type PendingPairing, type ProposalResult, type RaftClock, type RaftPeerEndpoint, type RaftStatus, type RaftStorage, type RaftTransport, type RequestVoteRequest, type RequestVoteResponse, type RevokedNode, type TrustConfirmation, type TrustedNode } from '@dsh-studio/mesh-core';
export type ActivationState = 'disabled' | 'enabled-unconfigured' | 'configured';
export type AdminCaller = {
    readonly kind: 'local-owner-ui';
} | {
    readonly kind: 'owner-device';
    readonly nodeId?: string;
} | {
    readonly kind: 'peer';
    readonly nodeId: string;
} | {
    readonly kind: 'model-session';
    readonly sessionId: string;
} | {
    readonly kind: 'helper-session';
    readonly sessionId: string;
} | {
    readonly kind: 'anonymous';
};
export declare const LOCAL_OWNER_UI: AdminCaller;
export type ClusterErrorCode = 'admin-unavailable' | 'admin-forbidden' | 'pairing-unavailable' | 'not-configured' | 'already-configured' | 'owner-ui-required' | 'local-confirmation-required' | 'invalid-config' | 'invalid-state' | 'invalid-registration' | 'origin-mismatch' | 'user-verification-required' | 'owner-proof-required' | 'invalid-proof' | 'binding-mismatch' | 'unknown-owner-device' | 'owner-device-exists' | 'proof-expired' | 'proof-not-yet-valid' | 'proof-replayed' | 'unconfigured' | 'unknown-node' | 'not-trusted' | 'not-a-member' | 'node-revoked' | 'already-revoked' | 'already-trusted' | 'invalid-credential' | 'invalid-identity' | 'cluster-mismatch' | 'unauthorized' | 'not-leader' | 'runtime-failed' | (string & {});
export declare class ClusterError extends Error {
    readonly code: ClusterErrorCode;
    readonly name = "ClusterError";
    constructor(code: ClusterErrorCode, message: string, options?: {
        cause?: unknown;
    });
}
/** Injectable verification of an owner-device registration (attestation/origin policy). */
export interface OwnerRegistrationVerifier {
    verify(registration: OwnerDeviceRegistration, config: OwnerAuthorityConfig): boolean | Promise<boolean>;
}
export interface ClusterRuntimeContext {
    readonly nodeId: string;
    readonly fingerprint: string;
    readonly publicKey: string;
    readonly label: string;
    readonly clusterId: string;
    readonly role: NodeRole;
    /** Discovery packets only populate this candidate list; they never enroll. */
    readonly onCandidate: (candidate: DiscoveredCandidate) => void;
    readonly onMember: (member: DiscoveredMember) => void;
}
export interface ClusterServiceHandle {
    start(): void | Promise<void>;
    stop(): void | Promise<void>;
}
/** Host runtime wiring for the node listener and LAN discovery. */
export interface ClusterRuntimeFactory {
    createListener?(context: ClusterRuntimeContext): ClusterServiceHandle;
    createDiscovery?(context: ClusterRuntimeContext): ClusterServiceHandle;
}
export interface ClusterRaftOptions {
    readonly voters?: readonly string[];
    readonly workers?: readonly string[];
    readonly endpoints?: Readonly<Record<string, RaftPeerEndpoint>>;
    readonly learner?: boolean;
    readonly transport?: RaftTransport;
    readonly storage?: RaftStorage<ClusterReplicatedState>;
    readonly clock?: RaftClock;
    readonly random?: () => number;
    readonly wallClock?: () => number;
    readonly heartbeatIntervalMs?: number;
    readonly electionTimeoutMs?: number;
    readonly leaseDurationMs?: number;
    readonly handoffDelayMs?: number;
    readonly rpcTimeoutMs?: number;
    readonly maxEntriesPerAppend?: number;
    readonly snapshotThreshold?: number;
    readonly onError?: (error: unknown) => void;
    /**
     * Optional extended reducer for the same Raft node. The remote-agents Host
     * uses it to combine owner-trust/membership with the orchestration board and
     * lead binding, so every replicated decision shares one log and one lease.
     */
    readonly stateMachine?: ClusterRaftStateMachine;
}
/** Extended deterministic reducer hosted on the cluster's single Raft node. */
export interface ClusterRaftStateMachine {
    initialState(clusterId: string): ClusterReplicatedState;
    apply(state: ClusterReplicatedState, entry: Pick<LogEntry, 'index' | 'term' | 'command'>, config: OwnerAuthorityConfig, verifier: OwnerProofVerifier): Promise<ClusterReplicatedState>;
}
/** Public view of the shared Raft host for a composed Host service. */
export interface ClusterReplicationHost {
    status(): RaftStatus;
    readonly state: ClusterReplicatedState;
    propose(command: unknown): Promise<ProposalResult>;
    quorumConfirmedAt(maxStalenessMs: number): number | null;
    leaderObservation?(maxStalenessMs?: number): {
        readonly nodeId: string;
        readonly term: number;
        readonly epoch: number;
    } | null;
}
export interface RemoteAgentsClusterOptions {
    /** Owner-protected state directory, for example `$DSH_HOME/remote-agents`. */
    readonly stateDir: string;
    readonly verifier: OwnerProofVerifier;
    readonly registrationVerifier?: OwnerRegistrationVerifier;
    /** Stable profile-level WebAuthn relying-party ID and origin. */
    readonly rpId: string;
    readonly origin: string;
    /** True only where a local owner UI exists; headless/helper-only nodes are false. */
    readonly hasOwnerUi: boolean;
    readonly clusterId?: string;
    readonly nodeId?: string;
    readonly role?: NodeRole;
    readonly label?: string;
    readonly now?: () => number;
    readonly wallClock?: () => number;
    readonly invitationTtlMs?: number;
    readonly runtime?: ClusterRuntimeFactory;
    readonly raft?: ClusterRaftOptions;
    /** Derive and persist network material automatically when no explicit network config exists. */
    readonly managedNetwork?: boolean;
    readonly managedDiscoveryPort?: number;
}
export interface ConfigureClusterInput {
    readonly role?: NodeRole;
    readonly clusterId?: string;
    readonly label?: string;
    readonly bootstrapOwner?: {
        readonly registration: OwnerDeviceRegistration;
        readonly localConfirmation: boolean;
    };
}
export interface ManagedJoinProvisioning {
    readonly clusterId: string;
    readonly role: NodeRole;
    readonly invitationId: string;
    readonly credential: NodeCredential;
    readonly psk: string;
    readonly meshPort: number;
    readonly peers: readonly ManagedNetworkPeer[];
    readonly voters: readonly string[];
    readonly workers: readonly string[];
    readonly endpoints: Readonly<Record<string, RaftPeerEndpoint>>;
}
export interface ManagedNetworkPeer {
    readonly id: string;
    readonly host: string;
    readonly port: number;
}
export interface ManagedNetworkView {
    readonly host: string;
    readonly port: number;
    readonly joinPort: number;
    readonly discoveryPort: number;
    readonly pskKey: Buffer;
    readonly peers: readonly ManagedNetworkPeer[];
}
export interface ClusterLifecycleStatus {
    readonly state: ActivationState;
    readonly adminAvailable: boolean;
    readonly configured: boolean;
    readonly running: boolean;
    readonly nodeId?: string;
    readonly fingerprint?: string;
    readonly clusterId?: string;
    readonly role?: NodeRole;
    readonly label?: string;
    readonly activeRole?: MembershipRole;
    readonly raftRole?: 'follower' | 'candidate' | 'leader';
    readonly voters: readonly string[];
    readonly workers: readonly string[];
    readonly quorum: number;
    readonly leaderId: string | null;
    readonly activeLeader: boolean;
    readonly term: number;
    readonly commitIndex: number;
    readonly ownerConfigured: boolean;
    readonly ownerRevision: number;
}
export interface AdminStatus extends ClusterLifecycleStatus {
    readonly rpId: string;
    readonly origin: string;
    readonly hasOwnerUi: boolean;
    readonly lastLogIndex: number;
    readonly snapshotIndex: number;
    readonly owners: readonly OwnerDeviceRecord[];
    readonly trustedNodes: readonly TrustedNode[];
    readonly revokedNodes: readonly RevokedNode[];
    readonly replicatedRevokedNodeIds: readonly string[];
    readonly candidates: readonly DiscoveredCandidate[];
    readonly pendingPairings: readonly PendingPairing[];
}
export interface RevokedNodeMarker {
    readonly nodeId: string;
    readonly revokedAt: number;
    readonly proofId: string;
}
/** Complete replicated reducer state for the cluster trust/membership slice. */
export interface ClusterReplicatedState {
    readonly schema: 1;
    readonly clusterId: string;
    readonly ownerTrust: OwnerTrustState;
    readonly revokedNodes: readonly RevokedNodeMarker[];
}
export interface ClusterGenesisCommand {
    readonly type: 'cluster.genesis';
    readonly id: string;
    readonly clusterId: string;
    readonly nodeId: string;
    readonly ownerTrust: OwnerTrustState;
    readonly localConfirmation: true;
}
export interface OwnerTrustReplicatedCommand {
    readonly type: 'owner-trust';
    readonly id: string;
    readonly command: OwnerTrustCommand;
}
export interface NodeRevokeCommand {
    readonly type: 'node.revoke';
    readonly id: string;
    readonly nodeId: string;
    readonly proof: OwnerProof;
}
export type ClusterReplicatedCommand = ClusterGenesisCommand | OwnerTrustReplicatedCommand | NodeRevokeCommand;
export type RoleChangeProofs = Partial<Record<MembershipChangeKind, OwnerProof>>;
export declare function initialClusterState(clusterId: string): ClusterReplicatedState;
/** Canonical owner-proof binding for an elementary membership change. */
export declare function membershipProofBinding(clusterId: string, change: Pick<MembershipChange, 'kind' | 'nodeId' | 'endpoint'>): OwnerProofBinding;
/** Canonical owner-proof binding for revoking a node. */
export declare function nodeRevokeProofBinding(clusterId: string, nodeId: string): OwnerProofBinding;
/**
 * Membership policy for proof-carrying cluster changes. Ingress checks expiry
 * against the injected wall clock; apply never reads local wall time.
 */
export declare function createRemoteAgentsMembershipPolicy(config: OwnerAuthorityConfig, verifier: OwnerProofVerifier): MembershipAuthorizationPolicy<ClusterReplicatedState>;
/**
 * Deterministic reducer for the cluster trust slice. Apply-time verification
 * has no wall-clock input; rejected commands leave the state untouched.
 */
export declare function applyClusterCommand(state: ClusterReplicatedState, entry: Pick<LogEntry, 'index' | 'command'>, config: OwnerAuthorityConfig, verifier: OwnerProofVerifier): Promise<ClusterReplicatedState>;
export declare class RemoteAgentsCluster {
    private phase;
    private running;
    private readonly options;
    private readonly stateDir;
    private readonly verifier;
    private readonly registrationVerifier;
    private readonly rpId;
    private readonly origin;
    private readonly hasOwnerUi;
    private readonly now;
    private readonly wallClock;
    private readonly invitationTtlMs;
    private readonly runtime;
    private readonly raftOptions;
    private readonly managedNetwork;
    private readonly managedDiscoveryPort;
    private clusterConfig;
    private identity;
    private localTrust;
    private networkFile;
    private raft;
    private handles;
    private readonly invitations;
    private readonly usedInvitations;
    private readonly pendingJoins;
    private readonly completedPairings;
    private readonly candidates;
    /**
     * The one Raft node serving this cluster, including extended reducers when
     * configured. Undefined while disabled, unconfigured or stopped.
     */
    get replicationHost(): ClusterReplicationHost | undefined;
    constructor(options: RemoteAgentsClusterOptions);
    get activationState(): ActivationState;
    get state(): ActivationState;
    private get identityPath();
    private get configPath();
    private get trustPath();
    private get networkPath();
    private get raftStatePath();
    private readManagedNetworkFile;
    private persistManagedNetwork;
    private createManagedNetworkFile;
    /** Public lifecycle and leader status; owner/trust administration is admin-only. */
    status(): ClusterLifecycleStatus;
    /** True when the node is paired locally or present in replicated membership and not revoked. */
    isNodeTrusted(nodeId: string): boolean;
    /** True when replicated revocation or this node's trust roster marks the node revoked. */
    isNodeRevoked(nodeId: string): boolean;
    /** True when the node is currently in the replicated voter or joint-voter set. */
    isClusterVoter(nodeId: string): boolean;
    /**
     * Gate an authenticated peer RPC on the replicated/local roster. Transport
     * authentication identifies the peer; this check rejects unpaired and
     * revoked peers before any handler runs.
     */
    assertPeerAuthorized(nodeId: string): void;
    /**
     * Replicated owner trust plus a quorum-confirmation timestamp for relayed
     * worker decisions. The confirmation is null while unconfigured, behind the
     * committed log, partitioned or stale, so callers fail closed.
     */
    ownerTrustView(maxStalenessMs?: number): {
        readonly state: OwnerTrustState;
        readonly confirmation: TrustConfirmation | null;
    };
    private assertAdminCaller;
    private assertMutationCaller;
    private assertConfigured;
    private assertPairingAvailable;
    private requireRaft;
    private ownerConfig;
    private ensurePrivateDir;
    private writePrivateJson;
    private readClusterConfig;
    private readIdentityFile;
    private writeIdentityFile;
    private readTrustFile;
    private persistTrust;
    private updateLocalTrust;
    private dropPendingFor;
    /** Apply replicated revocations to this node's local roster. */
    private syncLocalTrustFromReplicated;
    private isLocallyTrusted;
    private buildAdminStatus;
    adminStatus(caller: AdminCaller): AdminStatus;
    /** Current Raft endpoint for a trusted node, when one is known. */
    peerEndpoint(nodeId: string): RaftPeerEndpoint | undefined;
    trustedNodes(caller: AdminCaller): readonly TrustedNode[];
    trustedOwners(caller: AdminCaller): readonly OwnerDeviceRecord[];
    discoveredCandidates(caller: AdminCaller): readonly DiscoveredCandidate[];
    private collectPendingPairings;
    private recordCandidate;
    start(): Promise<ClusterLifecycleStatus>;
    stop(): Promise<void>;
    /** Disable cluster setup: stop the service and return to the unconfigured admin state. */
    disable(): Promise<void>;
    /** Local-only trust reset used to re-bootstrap after all owner devices are lost. */
    resetLocalCluster(caller: AdminCaller): Promise<void>;
    configureCluster(caller: AdminCaller, input?: ConfigureClusterInput): Promise<AdminStatus>;
    clockNow(): number;
    /** Create the persistent node identity for an explicit unconfigured LAN join flow. */
    ensureLocalIdentity(caller: AdminCaller): {
        readonly nodeId: string;
        readonly publicKey: string;
        readonly fingerprint: string;
    };
    nodeSigningInfo(): {
        readonly nodeId: string;
        readonly publicKey: string;
        readonly fingerprint: string;
        readonly label: string;
    };
    signNodeMessage(text: string): string;
    /** Managed network material for the runtime only; never exposed in status/admin JSON. */
    managedNetworkView(): ManagedNetworkView | undefined;
    updateManagedNetworkPorts(port: number, joinPort: number): void;
    upsertManagedPeer(peer: ManagedNetworkPeer): void;
    managedProvisioningSnapshot(): {
        readonly clusterId: string;
        readonly psk: string;
        readonly peers: readonly ManagedNetworkPeer[];
        readonly voters: readonly string[];
        readonly workers: readonly string[];
        readonly endpoints: Readonly<Record<string, RaftPeerEndpoint>>;
    } | undefined;
    /**
     * Preflight and atomically admit a paired joiner as a worker with the owner's
     * proof-carrying membership command. Pairing trust is rolled back if admission fails.
     */
    approveJoinAdmission(caller: AdminCaller, input: {
        readonly invitationId: string;
        readonly code: string;
        readonly endpoint: RaftPeerEndpoint;
        readonly proof?: OwnerProof;
    }, hooks?: {
        readonly afterPairing?: (result: PairingResult) => void | Promise<void>;
    }): Promise<PairingResult>;
    hasCommittedMembership(nodeId: string): boolean;
    membershipOperationState(nodeId: string, proofId: string): 'committed' | 'pending' | 'absent';
    /** Remove an uncommitted pairing trust entry after an uncertain admission is reconciled. */
    discardJoinTrust(nodeId: string, publicKey: string): void;
    restorePendingJoin(invitation: PairingInvitation, request: JoinRequest): void;
    /** Atomically adopt encrypted join provisioning on a fresh PC. */
    adoptManagedJoin(caller: AdminCaller, input: ManagedJoinProvisioning): Promise<AdminStatus>;
    private createTransport;
    private createRaft;
    private startConfiguredServices;
    private stopServices;
    private validateRegistration;
    private assertProofPresent;
    private assertOwnerProofIngress;
    private propose;
    private invitationRecord;
    createPairingInvitation(caller: AdminCaller, options?: {
        readonly ttlMs?: number;
    }): PairingInvitation;
    pendingPairings(caller: AdminCaller): readonly PendingPairing[];
    registerJoinRequest(request: JoinRequest): PendingPairing;
    confirmPairingOnTrusted(caller: AdminCaller, invitationId: string, enteredCode: string): PendingPairing;
    /** Deny a pending pairing without changing trust; the invitation cannot be reused. */
    denyPairingInvitation(caller: AdminCaller, invitationId: string): void;
    acceptJoinerConfirmation(invitationId: string, confirmation: JoinerConfirmation): void;
    completePairingInvitation(caller: AdminCaller, invitationId: string): PairingResult;
    /** Return a completed pairing result to its joining node only. */
    completedPairingFor(invitationId: string, joinerNodeId: string): PairingResult;
    beginJoin(caller: AdminCaller, invitation: PairingInvitation): JoinRequest;
    hasPendingJoin(invitationId: string): boolean;
    pendingJoinRequest(invitationId: string): JoinRequest | undefined;
    pendingJoinCode(invitationId: string): string;
    confirmJoin(caller: AdminCaller, invitationId: string, enteredCode: string): JoinerConfirmation;
    acceptPairingCompletion(invitationId: string, credential: NodeCredential): TrustedNode;
    addOwnerDevice(caller: AdminCaller, registration: OwnerDeviceRegistration, proof?: OwnerProof): Promise<AdminStatus>;
    removeOwnerDevice(caller: AdminCaller, credentialId: string, proof?: OwnerProof): Promise<AdminStatus>;
    private applyMembershipStep;
    private assertMembershipNode;
    addNodeVoter(caller: AdminCaller, nodeId: string, endpoint: RaftPeerEndpoint, proof?: OwnerProof): Promise<AdminStatus>;
    removeNodeVoter(caller: AdminCaller, nodeId: string, proof?: OwnerProof): Promise<AdminStatus>;
    addNodeWorker(caller: AdminCaller, nodeId: string, endpoint: RaftPeerEndpoint | undefined, proof?: OwnerProof): Promise<AdminStatus>;
    removeNodeWorker(caller: AdminCaller, nodeId: string, proof?: OwnerProof): Promise<AdminStatus>;
    changeNodeRole(caller: AdminCaller, nodeId: string, role: NodeRole, proofs: RoleChangeProofs, endpoint?: RaftPeerEndpoint): Promise<AdminStatus>;
    revokeNode(caller: AdminCaller, nodeId: string, proof?: OwnerProof): Promise<AdminStatus>;
    assertNodeAuthorized(nodeId: string, publicKey: string): void;
    authorizeNode(nodeId: string, publicKey: string): boolean;
    authorizeCredential(credential: NodeCredential): boolean;
    handleRequestVote(request: RequestVoteRequest): Promise<RequestVoteResponse>;
    handleAppendEntries(request: AppendEntriesRequest): Promise<AppendEntriesResponse>;
}
