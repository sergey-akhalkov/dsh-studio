import type { MeshAuthorizationPolicy } from './policy.js';
import type { RaftClusterConfig, RaftPeerEndpoint } from './raft.js';
/** A node can vote, receive work, or both; roles are derived from the config rosters. */
export type MembershipRole = 'voter' | 'worker' | 'both';
export type MembershipChangeKind = 'voter.add' | 'voter.remove' | 'worker.add' | 'worker.remove';
export interface MembershipChange {
    readonly kind: MembershipChangeKind;
    readonly nodeId: string;
    /** Endpoint recorded for a voter or worker addition. */
    readonly endpoint?: RaftPeerEndpoint;
    /** Opaque plugin authorization context, for example a signed owner-device proof. */
    readonly authorization?: unknown;
}
export interface MembershipChangeOptions {
    /** Opaque plugin authorization context carried into the replicated config entry. */
    readonly authorization?: unknown;
    readonly timeoutMs?: number;
}
/** A plugin policy for membership changes; `authorizeApply` receives no wall-clock input. */
export type MembershipAuthorizationPolicy<TState = unknown> = MeshAuthorizationPolicy<MembershipChange, TState>;
export declare function workersOf(config: Pick<RaftClusterConfig, 'workers'>): readonly string[];
export declare function isVoter(config: Pick<RaftClusterConfig, 'voters'>, nodeId: string): boolean;
export declare function isWorker(config: Pick<RaftClusterConfig, 'workers'>, nodeId: string): boolean;
export declare function membershipRoleOf(config: Pick<RaftClusterConfig, 'voters' | 'workers'>, nodeId: string): MembershipRole | undefined;
export declare function isMembershipChange(value: unknown): value is MembershipChange;
export declare function cloneMembershipChange(change: MembershipChange): MembershipChange;
