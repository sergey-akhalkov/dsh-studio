/**
 * Dependency and write-conflict facts for continuous execution planning.
 * Prerequisites release at the earliest verified revision: a committed
 * contract can release interface consumers before producer behavior is done.
 */
import type { ChangeDependency, ChangeDependencyKind, ChangeLeadAssignment, ExecutionRegistryState } from './contracts.js';
export type PrerequisiteKind = 'contract_committed' | 'implementation_ready' | 'review_passed' | 'integrated' | 'change_archived' | 'main_spec_accepted' | 'resource_released' | 'owner_decision_received';
export interface LanePrerequisite {
    readonly kind: PrerequisiteKind;
    readonly targetId: string;
    /** Exact revision the consumer agreed to build against, when pinned. */
    readonly requiredRevision?: string;
}
export interface DependencyFact {
    readonly kind: PrerequisiteKind;
    readonly targetId: string;
    readonly revision?: string;
    /** Owner decisions and other authenticated facts carry Host provenance. */
    readonly authenticated?: boolean;
    readonly verifiedAt?: number;
}
export interface DependencyWorld {
    readonly facts: readonly DependencyFact[];
    /** child commit -> parent commits; a checkout contains any ancestor. */
    readonly commitParents?: Readonly<Record<string, readonly string[]>>;
    /** Actual worker checkout revision by lane id. */
    readonly checkouts?: Readonly<Record<string, string>>;
}
export interface LaneDependencyInput {
    readonly laneId: string;
    readonly prerequisites?: readonly LanePrerequisite[];
}
export type BlockerCode = 'PREREQUISITE_UNSATISFIED' | 'PREREQUISITE_REVISION_MISMATCH' | 'REVISION_UNAVAILABLE' | 'CHECKOUT_UNVERIFIED' | 'OWNER_DECISION_UNAUTHENTICATED' | 'DEPENDENCY_CYCLE';
export interface PrerequisiteBlocker {
    readonly code: BlockerCode;
    readonly prerequisite?: LanePrerequisite;
    readonly message: string;
    readonly releaseCondition: string;
}
export interface LaneReadiness {
    readonly laneId: string;
    readonly ready: boolean;
    readonly satisfied: readonly LanePrerequisite[];
    readonly blockers: readonly PrerequisiteBlocker[];
}
export interface ReadinessReport {
    readonly lanes: readonly LaneReadiness[];
    readonly cycles: readonly (readonly string[])[];
    readonly readyLaneIds: readonly string[];
}
/** Whether `checkoutRevision` is `requiredRevision` or one of its descendants. */
export declare function revisionContains(commitParents: Readonly<Record<string, readonly string[]>> | undefined, checkoutRevision: string, requiredRevision: string): boolean;
/** Check one prerequisite against Host facts and the actual worker checkout. */
export declare function evaluatePrerequisite(prerequisite: LanePrerequisite, world: DependencyWorld, laneId: string): PrerequisiteBlocker | null;
/**
 * Strongly connected lane groups, including self-loops. Only lanes that wait
 * on one another are returned; unrelated lanes stay schedulable.
 */
export declare function findDependencyCycles(edges: Readonly<Record<string, readonly string[]>>): readonly (readonly string[])[];
/** Evaluate a set of lanes, flagging cycles while releasing unrelated ready lanes. */
export declare function evaluateReadiness(lanes: readonly LaneDependencyInput[], world: DependencyWorld): ReadinessReport;
/** Normalize a repository-relative path for containment and conflict checks. */
export declare function normalizeRepoPath(path: string): string;
/** Canonical repo-relative forwardslash path, optionally naming a directory. */
export declare function isCanonicalRepoPath(path: string): boolean;
/** Whether a child path is equal to or below a permitted parent path. */
export declare function isPathWithin(child: string, parent: string): boolean;
export declare function pathsOverlap(left: string, right: string): boolean;
export interface PathClaim {
    readonly laneId: string;
    readonly paths: readonly string[];
    readonly mode: 'read' | 'write';
}
export interface WriteConflict {
    readonly path: string;
    readonly lanes: readonly string[];
}
export interface ConflictOrder {
    readonly before: string;
    readonly after: string;
    readonly path: string;
}
export interface ConflictAnalysis {
    readonly ordered: readonly ConflictOrder[];
    readonly conflicts: readonly WriteConflict[];
}
/** Transitive prerequisite closure of each lane (cycle-safe). */
export declare function dependencyClosure(dependenciesByLane: Readonly<Record<string, readonly string[]>>): ReadonlyMap<string, ReadonlySet<string>>;
/** Write claims that overlap either need an ordering edge or a split by ownership. */
export declare function analyzeWriteConflicts(claims: readonly PathClaim[], dependenciesByLane?: Readonly<Record<string, readonly string[]>>): ConflictAnalysis;
export declare function findWriteConflicts(claims: readonly PathClaim[]): readonly WriteConflict[];
export type SharedOutputPolicy = {
    readonly ownerChildId: string;
} | {
    readonly serializedIntegration: string;
};
export type ChangeOperation = 'implementation' | 'completion';
export interface ChangeDependencyInput {
    readonly change: string;
    readonly dependencies?: readonly ChangeDependency[];
}
export interface ChangeReadiness {
    readonly change: string;
    readonly ready: boolean;
    readonly implementationReady: boolean;
    readonly completionReady: boolean;
    readonly satisfied: readonly LanePrerequisite[];
    readonly blockers: readonly PrerequisiteBlocker[];
    readonly deferredOperations: readonly ChangeOperation[];
}
export interface ChangeReadinessReport {
    readonly changes: readonly ChangeReadiness[];
    readonly cycles: readonly (readonly string[])[];
    readonly readyChangeIds: readonly string[];
    readonly completionReadyChangeIds: readonly string[];
    readonly missingPredecessors: readonly {
        readonly change: string;
        readonly predecessor: string;
        readonly kind: ChangeDependencyKind;
    }[];
}
/** Translate an explicit change dependency into lane prerequisite facts. */
export declare function changePrerequisitesFor(dependency: ChangeDependency): readonly LanePrerequisite[];
/**
 * Evaluate change-level contract, implementation and completion prerequisites.
 * Implementation waits only for contract/implementation inputs; completion
 * additionally waits for the predecessor's verified archive and accepted main
 * specification. Missing predecessors and cycles affect only their consumers.
 */
export declare function evaluateChangeDependencies(input: {
    readonly changes: readonly ChangeDependencyInput[];
    readonly world: DependencyWorld;
}): ChangeReadinessReport;
export interface TrackedChangeInput {
    readonly consumer: string;
    readonly predecessor: string;
    readonly kind: ChangeDependencyKind;
    readonly pinnedRevision?: string;
    readonly inputPaths?: readonly string[];
}
export interface ParentRevisionObservation {
    readonly change: string;
    readonly previousRevision: string;
    readonly newRevision: string;
    readonly changedPaths?: readonly string[];
}
export interface AffectedConsumer {
    readonly consumer: string;
    readonly predecessor: string;
    readonly kind: ChangeDependencyKind;
    readonly previousRevision: string;
    readonly newRevision: string;
    readonly affectedPaths: readonly string[];
    readonly requiresReconciliation: true;
    readonly requiresFreshVerification: true;
}
export interface ReconcileConsumersResult {
    readonly affected: readonly AffectedConsumer[];
    readonly unaffected: readonly string[];
    readonly alreadyReconciled: readonly string[];
}
/**
 * Reconsider tracked consumers when a parent revision moves. A changed parent
 * input affects only consumers pinned to the prior revision; independent work
 * and consumers already pinned to the new revision retain their evidence.
 */
export declare function reconcileDependentInputs(input: {
    readonly tracked: readonly TrackedChangeInput[];
    readonly updates: readonly ParentRevisionObservation[];
}): ReconcileConsumersResult;
/** Verified Git ancestry edges for dependency facts and observed checkouts. */
export declare function verifiedDependencyCommitParents(state: ExecutionRegistryState, checkouts: Readonly<Record<string, string>>): Readonly<Record<string, readonly string[]>>;
/**
 * The accepted main-spec revision of one parent change, derived from the
 * actual Git archive transition and synchronized main specs, never from a
 * declared delivery milestone or prepared batch result.
 */
export declare function acceptedMainSpecRevision(state: ExecutionRegistryState, lead: ChangeLeadAssignment): string | undefined;
/**
 * Completion blockers for every change with explicit dependencies, computed
 * from the persisted delivery facts and observed checkouts.
 */
export declare function changeDependencyBlockers(state: ExecutionRegistryState): Readonly<Record<string, string>>;
