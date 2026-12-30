import { type MembershipAuthorizationPolicy, type MembershipChange, type MembershipChangeOptions, type MembershipRole } from './membership.js';
export * from './membership.js';
export type RaftRole = 'follower' | 'candidate' | 'leader';
export type RaftErrorCode = 'invalid-config' | 'invalid-state' | 'invalid-rpc' | 'storage' | 'apply' | 'not-leader' | 'handoff' | 'lease-expired' | 'leadership-lost' | 'stopped' | 'timeout' | 'unauthorized';
export declare class RaftError extends Error {
    readonly code: RaftErrorCode;
    readonly name = "RaftError";
    constructor(code: RaftErrorCode, message: string, options?: {
        cause?: unknown;
    });
}
export interface RaftPeerEndpoint {
    readonly host: string;
    readonly port: number;
}
/**
 * Voter set, worker roster and peer endpoints. Voters alone define quorum;
 * `workers` are non-voting replicas that can still be voters (role `both`).
 * `jointWith` marks an in-progress joint consensus change whose second voter
 * set is required to agree alongside `voters`.
 */
export interface RaftClusterConfig {
    readonly voters: readonly string[];
    readonly workers?: readonly string[];
    readonly jointWith?: readonly string[];
    readonly endpoints: Readonly<Record<string, RaftPeerEndpoint>>;
}
export interface LogEntry {
    readonly index: number;
    readonly term: number;
    readonly command?: unknown;
    readonly noop?: true;
    readonly config?: RaftClusterConfig;
    /** Membership change context replicated only on config entries. */
    readonly membership?: MembershipChange;
}
export interface ProposalResult {
    readonly index: number;
    readonly term: number;
}
export interface RequestVoteRequest {
    readonly term: number;
    readonly candidateId: string;
    readonly lastLogIndex: number;
    readonly lastLogTerm: number;
}
export interface RequestVoteResponse {
    readonly term: number;
    readonly voteGranted: boolean;
}
export interface AppendEntriesRequest {
    readonly term: number;
    readonly leaderId: string;
    readonly prevLogIndex: number;
    readonly prevLogTerm: number;
    readonly entries: readonly LogEntry[];
    readonly leaderCommit: number;
    readonly snapshot?: RaftSnapshot;
    /**
     * True only while the sending leader holds an active quorum lease. Followers
     * use this with leader contact to confirm replicated owner-trust currency;
     * it is advisory and never replaces Raft's own term/log checks.
     */
    readonly leaderActive?: boolean;
    /** Leader lease epoch, carried with leaderActive so followers expose the same ownership epoch. */
    readonly leaderEpoch?: number;
}
export interface AppendEntriesResponse {
    readonly term: number;
    readonly success: boolean;
    readonly conflictIndex?: number;
    readonly matchIndex?: number;
}
/** Raft peer RPCs; `raft-transport.ts` adapts the authenticated mesh transport. */
export interface RaftTransport {
    requestVote(peer: string, request: RequestVoteRequest, signal?: AbortSignal): Promise<RequestVoteResponse>;
    appendEntries(peer: string, request: AppendEntriesRequest, signal?: AbortSignal): Promise<AppendEntriesResponse>;
}
/** Monotonic clock and timer seam. Tests inject a manual implementation. */
export interface RaftClock {
    now(): number;
    setTimeout(callback: () => void, delayMs: number): unknown;
    clearTimeout(handle: unknown): void;
}
/** Production clock: monotonic time and unref'd timers so Raft never pins a process. */
export declare const systemRaftClock: RaftClock;
/** Fencing lease held only while this node is the active leader. */
export interface LeaderLease {
    readonly leaderId: string;
    readonly term: number;
    /** Strictly increasing on every activation of this node; compare across I/O. */
    readonly epoch: number;
    /** Monotonic time at which the current activation was observed. */
    readonly acquiredAt: number;
    /** Monotonic deadline after which the lease is void without a new quorum contact. */
    readonly expiresAt: number;
}
export interface RaftStatus {
    readonly id: string;
    readonly role: RaftRole;
    readonly term: number;
    readonly leaderId: string | null;
    readonly voters: readonly string[];
    readonly workers: readonly string[];
    readonly membershipRole: MembershipRole | undefined;
    readonly quorum: number;
    readonly jointWith?: readonly string[];
    readonly commitIndex: number;
    readonly lastApplied: number;
    readonly lastLogIndex: number;
    readonly snapshotIndex: number;
    readonly activeLeader: boolean;
    readonly lease: LeaderLease | null;
    /** Monotonic time when the handoff delay ends; null when not leader. */
    readonly handoffUntil: number | null;
    readonly stopped: boolean;
}
export interface RaftOptions<TState> {
    readonly id: string;
    readonly voters: readonly string[];
    /** Initial worker roster; a node may be voter-only, worker-only, or both. */
    readonly workers?: readonly string[];
    /** Initial endpoints for the constructor voters; static mTLS mode may omit them. */
    readonly initialEndpoints?: Readonly<Record<string, RaftPeerEndpoint>>;
    /** A new node that must receive a configuration entry containing itself before campaigning. */
    readonly learner?: boolean;
    readonly transport: RaftTransport;
    readonly storage: RaftStorage<TState>;
    /** Builds the empty replicated state; committed entries are replayed onto it. */
    readonly initialState: () => TState | Promise<TState>;
    /** Deterministic reducer for committed, non-no-op entries in index order. */
    readonly onApply: (state: TState, entry: LogEntry) => TState | Promise<TState>;
    readonly clock?: RaftClock;
    readonly random?: () => number;
    readonly heartbeatIntervalMs?: number;
    readonly electionTimeoutMs?: number;
    readonly leaseDurationMs?: number;
    readonly handoffDelayMs?: number;
    readonly rpcTimeoutMs?: number;
    readonly maxEntriesPerAppend?: number;
    /** Compact applied entries into a snapshot once this many entries accumulate. */
    readonly snapshotThreshold?: number;
    /** Observes fatal storage/apply/protocol errors; never pass secrets to a logger. */
    readonly onError?: (error: unknown) => void;
    /** Observes the active or joint configuration after it changes in the log. */
    readonly onConfigChange?: (config: RaftClusterConfig) => void;
    /**
     * Optional plugin policy for membership changes. Omitted keeps the no-policy
     * path (for example Telegram) free of authorization proofs.
     */
    readonly membershipPolicy?: MembershipAuthorizationPolicy<TState>;
    /** Wall clock used only for leader ingress freshness checks; defaults to Date.now. */
    readonly wallClock?: () => number;
}
export declare const RAFT_STATE_FORMAT = "dsh-mesh-raft-state";
export declare const RAFT_STATE_VERSION = 2;
export declare const DEFAULT_SNAPSHOT_THRESHOLD_ENTRIES = 256;
export interface RaftSnapshot<TState = unknown> {
    readonly index: number;
    readonly term: number;
    readonly config: RaftClusterConfig;
    readonly state: TState;
}
/** Durable v2 state uses `entries` (not legacy `log`) so older binaries fail closed. */
export interface RaftPersistedStateV2<TState = unknown> {
    readonly format: typeof RAFT_STATE_FORMAT;
    readonly version: typeof RAFT_STATE_VERSION;
    readonly currentTerm: number;
    readonly votedFor: string | null;
    readonly commitIndex: number;
    readonly snapshot: RaftSnapshot<TState> | null;
    readonly entries: readonly LogEntry[];
}
export interface RaftLegacyPersistedState {
    readonly currentTerm: number;
    readonly votedFor: string | null;
    readonly log: readonly LogEntry[];
    readonly commitIndex: number;
}
export type RaftPersistedState<TState = unknown> = RaftPersistedStateV2<TState> | RaftLegacyPersistedState;
export interface RaftStorage<TState = unknown> {
    load(): RaftPersistedState<TState> | null | Promise<RaftPersistedState<TState> | null>;
    save(state: RaftPersistedState<TState>): void | Promise<void>;
}
export declare function validateRaftClusterConfig(value: unknown): RaftClusterConfig;
export declare class RaftNode<TState> {
    readonly id: string;
    private readonly transport;
    private readonly storage;
    private readonly initialState;
    private readonly onApply;
    private readonly clock;
    private readonly random;
    private readonly heartbeatIntervalMs;
    private readonly electionTimeoutMs;
    private readonly leaseDurationMs;
    private readonly handoffDelayMs;
    private readonly rpcTimeoutMs;
    private readonly maxEntriesPerAppend;
    private readonly snapshotThreshold;
    private readonly onError;
    private readonly onConfigChange;
    private readonly membershipPolicy;
    private readonly wallClock;
    private readonly initialConfig;
    private readonly initialLearner;
    private readonly retiring;
    private clusterConfig;
    private appliedConfigValue;
    private learnerValue;
    private membershipBusy;
    private readonly learners;
    private readonly matchWaiters;
    private roleValue;
    private currentTerm;
    private votedForValue;
    private log;
    /** Highest log index known to be durable; leaders never replicate or count beyond this. */
    private durableLastIndex;
    private snapshotValue;
    private commitIndexValue;
    private lastAppliedValue;
    private leaderIdValue;
    private stateValue;
    private started;
    private stopped;
    private startPromise;
    private stopPromise;
    private fatalError;
    private persistChain;
    private applyingTask;
    private electionTimer;
    private heartbeatTimer;
    private leaseTimer;
    private electionToken;
    private electionVotes;
    private electedAt;
    private handoffUntilValue;
    private active;
    private leaseEpoch;
    private activeSince;
    private readonly peerState;
    private readonly contacts;
    private lastActiveLeaderContact;
    private readonly pending;
    private readonly rpcCancels;
    constructor(options: RaftOptions<TState>);
    get voters(): readonly string[];
    get workers(): readonly string[];
    get membershipRole(): MembershipRole | undefined;
    roleOf(nodeId: string): MembershipRole | undefined;
    committedRoleOf(nodeId: string): MembershipRole | undefined;
    /**
     * Outcome of a specific membership operation correlated by node and owner
     * proof id: committed in the current configuration, still pending in the
     * uncommitted log, or absent from both (conclusively unable to commit here).
     */
    membershipOperationState(nodeId: string, proofId: string): 'committed' | 'pending' | 'absent';
    get quorum(): number;
    get jointWith(): readonly string[] | undefined;
    get clusterEndpoints(): Readonly<Record<string, RaftPeerEndpoint>>;
    get role(): RaftRole;
    get term(): number;
    get leaderId(): string | null;
    get commitIndex(): number;
    get lastApplied(): number;
    get snapshotIndex(): number;
    get lastLogIndex(): number;
    get state(): TState;
    get isStopped(): boolean;
    /** Fatal error that stopped this instance; undefined after a clean stop. */
    get failure(): RaftError | undefined;
    /** Loads durable state, applies committed entries, then starts election timers. */
    start(): Promise<void>;
    /** Cancels timers and RPCs and rejects every pending proposal deterministically. */
    stop(): Promise<void>;
    /**
     * Committed by a majority and applied locally. Rejects with `not-leader`,
     * `handoff`, `lease-expired`, `leadership-lost`, `stopped` or `storage`.
     * A rejected proposal may still be in the replicated log if leadership was
     * lost after it was appended; callers should make commands idempotent.
     */
    propose(command: unknown): Promise<ProposalResult>;
    isActiveLeader(): boolean;
    /** Active leader identity as observed locally (leader lease) or through quorum contact. */
    leaderObservation(maxStalenessMs?: number): {
        readonly nodeId: string;
        readonly term: number;
        readonly epoch: number;
    } | null;
    /**
     * Wall-clock time at which this node last confirmed that the replicated
     * owner-trust state is current under an active quorum lease, or null when
     * confirmation is missing, stale or not yet applied locally.
     */
    quorumConfirmedAt(maxStalenessMs: number): number | null;
    /** Current fencing lease, or null when this node is not the active leader. */
    activeLease(): LeaderLease | null;
    /**
     * Throws unless this node is the active leader. Capture the returned lease
     * before external I/O and require the same `epoch` and `term` after it.
     */
    assertActiveLeader(): LeaderLease;
    status(): RaftStatus;
    get isLearner(): boolean;
    /**
     * Add one voter with a learner catch-up phase followed by joint consensus.
     * `timeoutOrOptions` accepts either the legacy timeout in milliseconds or
     * options carrying a plugin authorization context.
     */
    addVoter(voterId: string, endpoint: RaftPeerEndpoint, timeoutOrOptions?: number | MembershipChangeOptions): Promise<void>;
    /** Remove one voter through a joint consensus transition. */
    removeVoter(voterId: string, timeoutOrOptions?: number | MembershipChangeOptions): Promise<void>;
    /** Add a worker to the replicated roster without changing voters or quorum. */
    addWorker(workerId: string, endpoint?: RaftPeerEndpoint, timeoutOrOptions?: number | MembershipChangeOptions): Promise<void>;
    /** Remove a worker from the replicated roster without changing voters or quorum. */
    removeWorker(workerId: string, timeoutOrOptions?: number | MembershipChangeOptions): Promise<void>;
    private assertMembershipLeader;
    private membershipMetadata;
    private authorizeMembershipIngress;
    private configWithoutJoint;
    private waitForMatch;
    private appendConfigEntry;
    /** Inbound authenticated RequestVote handler for Raft peers. */
    handleRequestVote(input: RequestVoteRequest): Promise<RequestVoteResponse>;
    /** Inbound authenticated AppendEntries handler for Raft leaders. */
    handleAppendEntries(input: AppendEntriesRequest): Promise<AppendEntriesResponse>;
    private doStart;
    private loadPersistedState;
    private persist;
    private failFatal;
    private rejectAllPending;
    private rejectPendingUncommitted;
    private resolveApplied;
    private kickApply;
    private applyLoop;
    private quorumMembers;
    private isQuorumMember;
    private otherQuorumMembers;
    /** Voters, joint voters, workers, learners and retiring nodes receive replication. */
    private replicationTargets;
    private replicationPeers;
    private syncPeerState;
    private termAt;
    private entryAt;
    private configAt;
    private compactLog;
    private quorumContactAt;
    private quorumSets;
    private hasQuorum;
    private canCampaign;
    private configEquals;
    private refreshConfigFromLog;
    private resolveMatchWaiter;
    private rejectMatchWaiters;
    private refreshActivity;
    private scheduleLeaseTimer;
    private scheduleHeartbeat;
    private resetElectionTimer;
    private clearElectionTimer;
    private clearHeartbeatTimer;
    private clearLeaseTimer;
    private abortRpcs;
    private reportError;
    private callWithTimeout;
    private startElection;
    private onRequestVoteResponse;
    private becomeLeader;
    private stepDown;
    private advanceCommit;
    private kickPeer;
    private pumpPeer;
    private onAppendEntriesResponse;
}
