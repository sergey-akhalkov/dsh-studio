import { type LeaderLease, type LogEntry, type OwnerAuthorityConfig, OwnerAuthorityPolicy, type OwnerProof, type OwnerProofBinding, type OwnerProofVerifier, type ProposalResult, type RaftClock, RaftNode, type RaftPeerEndpoint, type RaftStorage, type RaftTransport } from '@dsh-studio/mesh-core';
import type { PlacementLeadershipSnapshot } from './automation-placement.js';
import { type BoardCommand, type BoardCommandResult, type BoardState, type LeadBinding, type TaskAttention, type TaskStatus } from './board.js';
import { type AdminCaller, type ClusterReplicatedCommand, type ClusterReplicatedState } from './cluster.js';
import { type PluginSettingsState } from './plugin-settings.js';
export type LeadErrorCode = 'admin-forbidden' | 'admin-unavailable' | 'owner-ui-required' | 'owner-proof-required' | 'invalid-proof' | 'binding-mismatch' | 'proof-expired' | 'proof-not-yet-valid' | 'proof-replayed' | 'unknown-owner-device' | 'unconfigured' | 'stale-leadership' | 'leader-mismatch' | 'confirmation-required' | 'confirmation-mismatch' | 'not-leader' | 'no-active-lease' | 'lead-not-bound' | 'not-bound-lead' | 'leader-unavailable' | 'node-revoked' | 'not-trusted' | 'session-unavailable' | 'prompt-rejected' | 'proposal-rejected' | 'invalid-request' | 'invalid-command' | (string & {});
/** Complete remote-agents replicated state: cluster trust slice plus board/lead binding. */
export interface LeadReplicatedState extends ClusterReplicatedState {
    readonly board: BoardState;
    readonly pluginSettings: PluginSettingsState;
}
export declare function initialLeadReplicatedState(clusterId: string): LeadReplicatedState;
/** Bound lead session for the current leader term and lease epoch. */
export interface LeadCaller {
    readonly nodeId: string;
    readonly sessionId: string;
    readonly term: number;
    readonly epoch: number;
}
export interface LeadBindingConfirmation {
    readonly nodeId: string;
    readonly sessionId: string;
}
export interface LeadBindingIntent {
    readonly nodeId: string;
    readonly sessionId: string;
    readonly term: number;
    readonly epoch: number;
    readonly replaces?: LeadBindingConfirmation;
}
export type LeadBindAction = 'lead.bind' | 'lead.replace';
/** Owner-proof-carrying replicated lead-session binding or replacement. */
export interface LeadBindReplicatedCommand extends LeadBindingIntent {
    readonly type: 'lead.bind';
    readonly id: string;
    readonly clusterId: string;
    readonly action: LeadBindAction;
    readonly at: number;
    readonly proof: OwnerProof;
}
/** Board mutation proposed by the bound lead session under its active lease. */
export interface BoardReplicatedCommand {
    readonly type: 'board';
    readonly id: string;
    readonly actor: LeadCaller;
    readonly command: BoardCommand;
}
export type LeadReplicatedCommand = ClusterReplicatedCommand | LeadBindReplicatedCommand | BoardReplicatedCommand;
/** Canonical owner-proof binding for binding or replacing the lead session. */
export declare function leadBindProofBinding(clusterId: string, intent: LeadBindingIntent): OwnerProofBinding;
export declare function createRemoteAgentsLeadBindingPolicy(config: OwnerAuthorityConfig, verifier: OwnerProofVerifier): OwnerAuthorityPolicy<LeadBindReplicatedCommand>;
export declare function isLeadCaller(value: unknown): value is LeadCaller;
/**
 * Deterministic reducer for the remote-agents state. An invalid, tampered or
 * unauthorized command leaves the state untouched; it never throws, so every
 * voter reduces the same committed log identically without wall-clock input.
 */
export declare function applyLeadReplicatedCommand(state: LeadReplicatedState, entry: Pick<LogEntry, 'index' | 'term' | 'command'>, config: OwnerAuthorityConfig, verifier: OwnerProofVerifier): Promise<LeadReplicatedState>;
export interface LeadReplicationStatus {
    readonly id: string;
    readonly role: 'follower' | 'candidate' | 'leader';
    readonly term: number;
    readonly leaderId: string | null;
    readonly voters: readonly string[];
    readonly workers: readonly string[];
    readonly activeLeader: boolean;
    readonly lease: LeaderLease | null;
    readonly stopped: boolean;
}
export declare function leadershipSnapshotFromReplication(status: LeadReplicationStatus, nodeId: string, replication?: {
    readonly quorumConfirmedAt?: (maxStalenessMs: number) => number | null;
}): PlacementLeadershipSnapshot;
/** Structural subset of a shared Raft node used by the lead service. */
export interface LeadReplicationHost {
    status(): LeadReplicationStatus;
    readonly state: LeadReplicatedState;
    propose(command: unknown): Promise<ProposalResult>;
    quorumConfirmedAt?(maxStalenessMs: number): number | null;
}
export interface LeadRaftNodeOptions {
    readonly id: string;
    readonly clusterId: string;
    readonly rpId: string;
    readonly origin: string;
    readonly verifier: OwnerProofVerifier;
    readonly voters: readonly string[];
    readonly workers?: readonly string[];
    readonly initialEndpoints?: Readonly<Record<string, RaftPeerEndpoint>>;
    readonly learner?: boolean;
    readonly transport: RaftTransport;
    readonly storage: RaftStorage<LeadReplicatedState>;
    readonly initialState?: LeadReplicatedState;
    readonly clock?: RaftClock;
    readonly random?: () => number;
    readonly wallClock?: () => number;
    readonly heartbeatIntervalMs?: number;
    readonly electionTimeoutMs?: number;
    readonly leaseDurationMs?: number;
    readonly handoffDelayMs?: number;
    readonly rpcTimeoutMs?: number;
    readonly snapshotThreshold?: number;
    readonly onError?: (error: unknown) => void;
}
/**
 * Builds the real core Raft node for the combined cluster-trust + board state.
 * Membership proofs reuse `cluster.ts`'s policy and reducer. Host wiring should
 * share this Raft (or expose the cluster's Raft with this combined reducer) so
 * owner-trust, membership, revocation and lead-binding commands share one log.
 */
export declare function createRemoteAgentsLeadRaft(options: LeadRaftNodeOptions): RaftNode<LeadReplicatedState>;
export interface LeadAdminCallerOptions {
    readonly hasOwnerUi: boolean;
    readonly requireOwnerUi?: boolean;
}
/**
 * Guard for the human-only admin channel (status/list/bind/replace/seed and
 * lead-session creation). Model sessions, helper sessions, peers/relays and
 * anonymous callers are always refused.
 */
export declare function assertLeadAdminCaller(caller: unknown, options: LeadAdminCallerOptions): asserts caller is AdminCaller;
export interface LeadBindingView extends LeadBinding {
    readonly active: boolean;
}
export interface LeadStatus {
    readonly configured: boolean;
    readonly nodeId: string;
    readonly activeLeader: boolean;
    readonly leaderNodeId: string | null;
    readonly term: number;
    readonly epoch: number | null;
    readonly quorum: boolean;
    readonly binding: LeadBindingView | null;
    readonly boardRevision: number;
    readonly hasOwnerUi: boolean;
}
export interface LeaderLeaseStatus {
    readonly active: boolean;
    readonly quorum: boolean;
    readonly term: number;
    readonly epoch: number | null;
    readonly leaderNodeId: string | null;
}
export interface TaskSummary {
    readonly id: string;
    readonly title: string;
    readonly status: TaskStatus;
    readonly dependencies: readonly string[];
    readonly unsatisfiedDependencies: readonly string[];
    readonly workerId?: string;
    readonly attemptId?: string;
    readonly attention?: TaskAttention;
    readonly updatedAt: number;
}
export interface BoardAttentionItem {
    readonly taskId: string;
    readonly title: string;
    readonly interactionId: string;
    readonly openedAt: number;
    readonly status: TaskStatus;
}
export interface BoardSummary {
    readonly revision: number;
    readonly leadBinding: LeadBinding | null;
    readonly total: number;
    readonly counts: Readonly<Record<TaskStatus, number>>;
    readonly blocked: readonly string[];
    readonly running: readonly string[];
    readonly waitingHuman: readonly string[];
    readonly unresolvedAttention: readonly BoardAttentionItem[];
    readonly tasks: readonly TaskSummary[];
}
export declare function summarizeBoard(board: BoardState): BoardSummary;
export interface LeadBoardListing {
    readonly leaderNodeId: string | null;
    readonly term: number;
    readonly epoch: number | null;
    readonly binding: LeadBindingView | null;
    readonly board: BoardSummary;
}
export interface LeadSeed {
    readonly leaderNodeId: string;
    readonly sessionId: string;
    readonly term: number;
    readonly epoch: number;
    readonly board: BoardSummary;
    readonly blockedTasks: readonly TaskSummary[];
    readonly unresolvedAttention: readonly BoardAttentionItem[];
    readonly transcriptIncluded: false;
}
export interface BindLeadInput {
    readonly sessionId: string;
    readonly proof?: OwnerProof;
    /** Optional lease fence the proof was issued for; stale values are refused. */
    readonly term?: number;
    readonly epoch?: number;
}
export interface ReplaceLeadInput {
    readonly sessionId: string;
    readonly confirm: LeadBindingConfirmation;
    readonly proof?: OwnerProof;
    readonly term?: number;
    readonly epoch?: number;
}
export interface RemoteLeaderStatus {
    readonly available: boolean;
    readonly reason: 'available' | 'unconfigured' | 'offline' | 'no-quorum';
    readonly leaderNodeId: string | null;
    readonly leaderSessionId: string | null;
    readonly term: number;
    readonly epoch: number | null;
    readonly binding: LeadBindingView | null;
    readonly board: BoardSummary;
    readonly localNodeId: string;
    readonly localActiveLeader: boolean;
    readonly localLeaderCreationAllowed: boolean;
    readonly localProxySessionCreated: false;
}
export interface LeadSessionEvent {
    readonly seq: number;
    readonly kind: string;
    readonly payload: unknown;
}
export interface LeadSessionOpenResult {
    readonly history: readonly LeadSessionEvent[];
    readonly pendingQuestions?: readonly unknown[];
    readonly pendingApprovals?: readonly unknown[];
}
export interface LeadSessionStreamResult {
    readonly events: readonly LeadSessionEvent[];
    readonly cursor: number;
}
export interface LeadSessionPromptResult {
    readonly delivered: boolean;
    readonly requestId?: string;
    readonly outcome?: string;
}
/** Host session operations for the leader's local bound session (never a local proxy). */
export interface LeadSessionHost {
    open(sessionId: string): LeadSessionOpenResult | Promise<LeadSessionOpenResult>;
    stream(sessionId: string, cursor?: number): LeadSessionStreamResult | Promise<LeadSessionStreamResult>;
    prompt(sessionId: string, text: string, requestId: string): LeadSessionPromptResult | Promise<LeadSessionPromptResult>;
}
export interface RemoteLeadSessionView {
    readonly leaderNodeId: string;
    readonly sessionId: string;
    readonly term: number;
    readonly epoch: number;
    readonly board: BoardSummary;
    readonly history: readonly LeadSessionEvent[];
    readonly pendingQuestions: readonly unknown[];
    readonly pendingApprovals: readonly unknown[];
    readonly navigation: {
        readonly remote: true;
        readonly returnToLeader: true;
        readonly localSessionCreated: false;
    };
}
export interface RemoteLeadStream {
    readonly leaderNodeId: string;
    readonly sessionId: string;
    readonly term: number;
    readonly epoch: number;
    readonly events: readonly LeadSessionEvent[];
    readonly cursor: number;
    readonly board: BoardSummary;
}
export interface RemoteLeadPromptResult {
    readonly leaderNodeId: string;
    readonly sessionId: string;
    readonly term: number;
    readonly epoch: number;
    readonly requestId: string;
    readonly delivered: boolean;
    readonly board: BoardSummary;
}
export interface RemoteAgentsLeadServiceOptions {
    readonly replication: LeadReplicationHost;
    readonly nodeId: string;
    readonly clusterId: string;
    readonly rpId: string;
    readonly origin: string;
    readonly hasOwnerUi: boolean;
    readonly verifier: OwnerProofVerifier;
    /** Wall clock for ingress freshness checks only; never used at apply. */
    readonly wallClock?: () => number;
    /** Local timestamp source for boundAt and command timestamps. */
    readonly now?: () => number;
    readonly sessionHost?: LeadSessionHost;
    /** Paired/trusted roster hook; defaults to the replicated voter/worker roster. */
    readonly isTrustedNode?: (nodeId: string) => boolean;
    /** Optional local trust-file revocation hook combined with replicated revocations. */
    readonly isRevokedNode?: (nodeId: string) => boolean;
    /** Forward remote session access to the current leader when this node is not it. */
    readonly remoteRelay?: LeadRemoteSessionRelay;
}
export interface LeadRemoteSessionRelay {
    open(): Promise<RemoteLeadSessionView>;
    stream(cursor?: number): Promise<RemoteLeadStream>;
    prompt(text: string, requestId?: string): Promise<RemoteLeadPromptResult>;
}
export declare class RemoteAgentsLeadService {
    private readonly replication;
    private readonly nodeId;
    private readonly clusterId;
    private readonly rpId;
    private readonly origin;
    private readonly hasOwnerUi;
    private readonly verifier;
    private readonly wallClock;
    private readonly now;
    private readonly sessionHost;
    private readonly isTrustedNodeHook;
    private readonly isRevokedNodeHook;
    private readonly remoteRelay;
    constructor(options: RemoteAgentsLeadServiceOptions);
    private shouldRelaySessionCall;
    private get state();
    private ownerConfig;
    private isRevoked;
    private isTrusted;
    private assertPeerNodeAccess;
    private assertAdminCaller;
    private assertConfigured;
    private requireActiveLease;
    private requireActiveBinding;
    private activeLeaderId;
    private bindingView;
    private buildStatus;
    private buildListing;
    status(caller: AdminCaller): LeadStatus;
    list(caller: AdminCaller): LeadBoardListing;
    bindLead(caller: AdminCaller, input: BindLeadInput): Promise<LeadStatus>;
    replaceLead(caller: AdminCaller, input: ReplaceLeadInput): Promise<LeadStatus>;
    private submitBinding;
    seedLeadSession(caller: AdminCaller, sessionId?: string): LeadSeed;
    remoteStatus(caller: AdminCaller): RemoteLeaderStatus;
    private requireSessionHost;
    open(caller: AdminCaller): Promise<RemoteLeadSessionView>;
    stream(caller: AdminCaller, cursor?: number): Promise<RemoteLeadStream>;
    prompt(caller: AdminCaller, text: string, requestId?: string): Promise<RemoteLeadPromptResult>;
    leaseStatus(): LeaderLeaseStatus;
    leadershipSnapshot(): PlacementLeadershipSnapshot;
    boardState(): BoardState;
    resolveLeadCaller(input: {
        readonly sessionId: string;
        readonly nodeId?: string;
    }): LeadCaller;
    assertLeadAuthority(caller: LeadCaller): LeadCaller;
    applyBoardCommand(caller: LeadCaller, command: BoardCommand): Promise<BoardCommandResult>;
}
