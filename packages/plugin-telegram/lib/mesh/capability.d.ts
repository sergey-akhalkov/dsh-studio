import { type ActiveQuorumLeader, type CapabilityFailoverSnapshot, type CapabilityNodeRole, type CapabilityOwnership, type ObservedCapabilityOwner } from '@dsh-studio/mesh-core';
import type { BridgeLogger } from '../surfaces.js';
import { type EmergencyJournal, type EmergencyJournalCommand, type EmergencyJournalFs } from './emergency-journal.js';
import type { HubLeadership, HubProposer } from './hub.js';
import type { HubCommand, HubState } from './protocol.js';
export declare const HUB_PARTITION_DISCLOSURE = "Emergency Hub ownership is capability-scoped: during a network partition each isolated component can run one Hub polling the same bot, so duplicate notifications, getUpdates 409 conflicts, lost updates, duplicate topics and divergent interactions are possible; returning yield resolves authority only after reconnection and cannot undo partition actions. Strict single-consumer safety requires an external arbiter or gateway and is not claimed.";
export interface HubCapabilityExchangePayload {
    readonly nodeId: string;
    readonly ownership: CapabilityOwnership | null;
    readonly activeLeader: ActiveQuorumLeader | null;
    readonly owners?: Readonly<Record<string, ObservedCapabilityOwner>>;
    readonly returning?: {
        readonly required: boolean;
        readonly checked: boolean;
    };
}
export interface HubCapabilityExchange {
    exchange(peerId: string, payload: HubCapabilityExchangePayload): Promise<HubCapabilityExchangePayload>;
}
export interface HubReplayAcknowledgement {
    readonly accepted: readonly string[];
    /** IDs the receiver confirmed are applied in Raft, not merely durably copied. */
    readonly raftApplied: readonly string[];
}
export interface HubCapabilityManagerOptions {
    readonly localNodeId: string;
    readonly initialVoters: readonly string[];
    readonly role?: CapabilityNodeRole;
    readonly timeoutMs?: number;
    readonly stateDir?: string;
    readonly journal: EmergencyJournal;
    readonly baseState: () => HubState;
    readonly activeLeader: () => ActiveQuorumLeader | null;
    readonly proposeRaft?: (command: HubCommand) => Promise<unknown>;
    readonly exchange?: HubCapabilityExchange;
    readonly membership?: () => {
        readonly voters: readonly string[];
        readonly role?: CapabilityNodeRole;
    };
    readonly syncFromOwner?: (ownerNodeId: string) => Promise<void>;
    readonly replayToOwner?: (ownerNodeId: string, commands: readonly EmergencyJournalCommand[], reconciliationId?: string) => Promise<readonly string[] | HubReplayAcknowledgement>;
    readonly refreshIntervalMs?: number;
    readonly nowMono?: () => number;
    readonly nowWall?: () => number;
    readonly lastSeenWall?: number;
    readonly fs?: EmergencyJournalFs;
    readonly logger?: BridgeLogger;
    readonly onSnapshot?: (snapshot: CapabilityFailoverSnapshot, ownership: CapabilityOwnership) => void;
}
export interface PersistedHubCapabilityState {
    readonly schema: 1;
    readonly nodeId: string;
    readonly lastSeenWall?: number;
    readonly emergencyLeaseTerm?: number;
}
export interface HubCapabilityStatus {
    readonly localNodeId: string;
    readonly ownership: CapabilityOwnership;
    readonly voterCount: number;
    readonly activeLeader: ActiveQuorumLeader | null;
    readonly emergencyActive: boolean;
    readonly partition: {
        readonly partitioned: boolean;
        readonly unreachableVoters: readonly string[];
        readonly possibleConcurrentOwners: boolean;
    };
    readonly returning: {
        readonly required: boolean;
        readonly checked: boolean;
        readonly absentMs: number;
    };
    readonly durableReady: boolean;
    readonly pendingJournalCommands: number;
    readonly lastError?: string;
    readonly disclosure: string;
}
export declare function hubCapabilityStatePath(stateDir: string, nodeId: string): string;
/** Shared-policy controller with Telegram-specific peer observation, durability and return rules. */
export declare class HubCapabilityManager {
    readonly localNodeId: string;
    private readonly options;
    private readonly journal;
    private readonly controller;
    private readonly timeoutMs;
    private readonly nowMono;
    private readonly nowWall;
    private readonly fs;
    private voters;
    private role;
    private lastSeenWall;
    private emergencyLeaseTerm;
    private emergencyLeaseKey;
    private lastObservedLeader;
    private lastRaftTerm;
    private lastSnapshot;
    private lastOwnership;
    private lastLoggedKey;
    private lastError;
    private persistenceError;
    private started;
    private timer;
    private refreshing;
    private replaying;
    private reconciliationBarrier;
    private reconciliationPending;
    private reconciliationQueue;
    private foreignBatchVersion;
    private pendingForeignBatch;
    private readonly lastForwardSyncAt;
    private retryUnknownAfterReplay;
    private yieldedTo;
    private dynamicCheckPending;
    private dynamicYieldedTo;
    private isolatedSinceWall;
    private readonly syncedOwners;
    private readonly inboundPeers;
    private lastPersistedFingerprint;
    private tempCounter;
    constructor(options: HubCapabilityManagerOptions);
    private loadPersisted;
    private persistState;
    private priorityOf;
    private updateEmergencyLease;
    private effectiveFrom;
    private observeOwnershipTransition;
    get durableReady(): boolean;
    ownership(): CapabilityOwnership;
    private applyMembership;
    private exchangePeers;
    private syncOwner;
    private commandForRaft;
    private replayPendingToRaft;
    private replayPendingToOwner;
    private syncForwardedBranch;
    private maybeCompleteReconciliation;
    private mergeForeignBatch;
    private serializeReconciliation;
    private drainForeignBatch;
    private absorbForeignBatchToJournal;
    private applyForeignBatch;
    /** Refresh leadership observation, reachable voters, return check and journal replay. */
    refresh(): Promise<CapabilityFailoverSnapshot | undefined>;
    start(): Promise<void>;
    stop(): void;
    exchangePayload(): HubCapabilityExchangePayload;
    handleExchange(from: string, params: unknown): HubCapabilityExchangePayload;
    /** Called by the authenticated mesh RPC handler of the current Hub owner. */
    acceptReplay(records: readonly EmergencyJournalCommand[], reconciliationId?: string): Promise<HubReplayAcknowledgement>;
    leadership(): HubLeadership;
    proposer(): HubProposer;
    snapshot(): CapabilityFailoverSnapshot;
    status(): HubCapabilityStatus;
}
