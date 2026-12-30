/** Shared capability ownership policy over fixed voter membership. */
export type CapabilityNodeRole = 'voter' | 'worker' | 'both';
export interface CapabilityDefinition {
    readonly capability: string;
    /** Emergency ownership is considered only when this predicate accepts the voter count. */
    readonly allowsEmergency: (voterCount: number) => boolean;
    readonly requiresDurableState?: boolean;
}
export declare const MEMORY_WRITER_CAPABILITY = "memory-writer";
export declare const TELEGRAM_HUB_CAPABILITY = "telegram-hub";
export declare const DEFAULT_CAPABILITY_DEFINITIONS: readonly CapabilityDefinition[];
export type CapabilityOwnershipMode = 'direct' | 'raft-leader' | 'emergency' | 'none';
export interface ActiveQuorumLeader {
    readonly nodeId: string;
    readonly term: number;
    readonly epoch: number;
}
export interface ObservedCapabilityOwner {
    readonly ownerNodeId: string | null;
    readonly generation?: number;
    readonly term?: number;
    readonly epoch?: number;
}
export interface ReturningObservation {
    readonly owners?: Readonly<Record<string, ObservedCapabilityOwner>>;
    readonly newerLeader?: boolean;
}
export interface CapabilityOwnership {
    readonly capability: string;
    readonly mode: CapabilityOwnershipMode;
    readonly ownerNodeId: string | null;
    readonly localIsOwner: boolean;
    readonly servingAllowed: boolean;
    readonly generation: number;
    readonly term: number | null;
    readonly epoch: number | null;
    readonly emergency: boolean;
    readonly emergencyEligible: boolean;
    readonly reason?: 'quorum-absent' | 'emergency-disabled' | 'durable-state-required' | 'worker-only' | 'returning-check-required' | 'yielded-to-current-owner';
    readonly candidates?: readonly string[];
}
export interface CapabilityFailoverSnapshot {
    readonly localNodeId: string;
    readonly role: CapabilityNodeRole;
    readonly voterCount: number;
    readonly roster: readonly string[];
    readonly activeLeader: ActiveQuorumLeader | null;
    readonly absence: {
        readonly sinceMono: number | null;
        readonly elapsedMs: number;
        readonly remainingMs: number;
        readonly expired: boolean;
    };
    readonly reachableVoters: readonly string[];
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
    readonly capabilities: Readonly<Record<string, CapabilityOwnership>>;
}
export interface CapabilityFailoverControllerOptions {
    readonly localNodeId: string;
    readonly voters: readonly string[];
    readonly role?: CapabilityNodeRole;
    readonly definitions?: readonly CapabilityDefinition[];
    readonly timeoutMs?: number;
    readonly startupMono?: number;
    readonly startupWall?: number;
    readonly lastSeenWall?: number;
    readonly nowMono?: () => number;
    readonly nowWall?: () => number;
}
export declare const DEFAULT_CAPABILITY_TIMEOUT_MS: number;
/**
 * Deterministic capability ownership state machine. Time is monotonic except
 * for persisted wall-clock absence used by the returning-node check; peer
 * contact updates the connected component but never cancels the absence timer.
 */
export declare class CapabilityFailoverController {
    private readonly definitions;
    private readonly timeoutMs;
    private readonly nowMono;
    private readonly nowWall;
    private localNodeId;
    private role;
    private roster;
    private activeLeader;
    private absenceSinceMono;
    private reachable;
    private durableReady;
    private emergencyIneligible;
    private readonly generations;
    private readonly lastOwnershipKeys;
    private readonly lastSeenWall;
    private readonly returningRequired;
    private returningChecked;
    private readonly returningOwners;
    constructor(options: CapabilityFailoverControllerOptions);
    observeActiveLeader(leader: ActiveQuorumLeader | null): void;
    /** Peer contact only informs selection; it never moves absenceSinceMono. */
    observeReachableVoters(voters: readonly string[]): void;
    /** Peer-reported voters that are returning/yielding for a capability cannot be selected. */
    observeEmergencyIneligible(votersByCapability: Readonly<Record<string, readonly string[]>>): void;
    updateMembership(input: {
        readonly voters: readonly string[];
        readonly role?: CapabilityNodeRole;
        readonly localNodeId?: string;
    }): void;
    setDurableReady(capability: string, ready: boolean): void;
    completeReturnCheck(observation?: ReturningObservation): void;
    /** Clear temporary returning yield once the node has reconciled with the current owner. */
    completeReconciliation(capability?: string): void;
    evaluate(): CapabilityFailoverSnapshot;
    private isVoterNode;
    private isVoter;
    private ownershipFor;
    private selectCandidates;
    private record;
    private canOwnEmergency;
}
export declare function evaluateCapabilityFailover(options: CapabilityFailoverControllerOptions): CapabilityFailoverSnapshot;
