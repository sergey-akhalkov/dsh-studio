/**
 * Dependency and write-conflict facts for continuous execution planning.
 * Prerequisites release at the earliest verified revision: a committed
 * contract can release interface consumers before producer behavior is done.
 */
export type PrerequisiteKind = 'contract_committed' | 'implementation_ready' | 'review_passed' | 'integrated' | 'resource_released' | 'owner_decision_received';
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
