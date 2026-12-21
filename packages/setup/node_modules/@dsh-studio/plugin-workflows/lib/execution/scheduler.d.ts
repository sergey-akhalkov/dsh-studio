import type { AssignmentAttempt, CapacityWait, ChangeLeadAssignment, ExecutionLane, ExecutionRegistryState, ExecutionSummary, LaneMode } from './contracts.js';
import { type DependencyWorld } from './dependencies.js';
import { type AssignmentAttemptRecord, type AssignmentBinding, type AssignmentObservationOutcome, type AssignmentSubmission, type AssignmentSubmissionAck, type ManagedStartEvidence, type RuntimeAssignmentObservation, resolveManagedStart } from './dispatch.js';
/**
 * Event-driven admission and five-second reconciliation for managed writing
 * lanes. Repository writing capacity and per-tree DSH child capacity are
 * accounted separately; capacity waits are accepted only when the current
 * occupants still exhaust the compatible resource.
 */
export declare const RECONCILIATION_INTERVAL_MS = 5000;
export declare const DEFAULT_RUNTIME_CHILD_LIMIT = 8;
export declare const ASSESSMENT_HEADROOM = 1;
export declare const REVIEW_HEADROOM = 1;
export interface SchedulerClock {
    now(): number;
    setTimeout(callback: () => void, delayMs: number): () => void;
}
/** A controlled clock for deterministic reconciliation and deadline tests. */
export declare class ManualSchedulerClock implements SchedulerClock {
    private nowMs;
    private nextSequence;
    private readonly timers;
    constructor(start?: number);
    now(): number;
    setTimeout(callback: () => void, delayMs: number): () => void;
    /** Fire every due timer in order, including timers created by the fired callback. */
    advance(milliseconds: number): void;
}
export declare function createSystemSchedulerClock(): SchedulerClock;
export type RuntimeOccupantKind = 'local' | 'external' | 'unknown';
export type RuntimeOccupantPhase = 'materializing' | 'resident' | 'pending' | 'stopping' | 'cleanup';
export type RuntimeOccupantRole = 'assessment' | 'review' | 'writing' | 'change_lead' | 'other';
export interface RuntimeOccupant {
    readonly occupantId: string;
    readonly treeId: string;
    readonly role: RuntimeOccupantRole;
    readonly kind: RuntimeOccupantKind;
    readonly phase: RuntimeOccupantPhase;
    readonly assignmentId?: string;
    readonly childId?: string;
    readonly runId?: string;
    readonly parentSessionId?: string;
    readonly cwd?: string;
}
export interface RuntimeTreeSnapshot {
    readonly treeId: string;
    readonly limit: number;
    readonly occupants: readonly RuntimeOccupant[];
}
export interface RepositoryReservation {
    readonly reservationId: string;
    readonly repositoryId: string;
    readonly mode?: LaneMode;
    readonly executionId?: string;
    readonly laneId?: string;
}
export interface ReusableWorker {
    readonly childId: string;
    readonly runId: string;
    readonly treeId: string;
    readonly parentSessionId: string;
    readonly cwd: string;
    readonly continuable: boolean;
    readonly resident: boolean;
    readonly available: boolean;
    readonly executionId?: string;
    readonly provider?: string;
    readonly capabilities?: readonly string[];
}
export interface SchedulerJobLimits {
    readonly byExecution?: Readonly<Record<string, number>>;
    readonly byProvider?: Readonly<Record<string, number>>;
    readonly byResource?: Readonly<Record<string, number>>;
}
export interface SchedulerEnvironment {
    readonly runtime?: readonly RuntimeTreeSnapshot[];
    readonly repositoryReservations?: readonly RepositoryReservation[];
    readonly defaultRuntimeLimit?: number;
    readonly repositoryWritingLimit?: number;
    readonly jobLimits?: SchedulerJobLimits;
    readonly workers?: readonly ReusableWorker[];
    readonly observations?: readonly RuntimeAssignmentObservation[];
    readonly leadRoots?: Readonly<Record<string, string>>;
    readonly dependencyWorld?: DependencyWorld;
    /** Host-observed checkouts are authoritative; persisted lane bases are not observations. */
    readonly dependencyCheckoutsAuthoritative?: boolean;
}
export interface RepositoryCapacity {
    readonly repositoryId: string;
    readonly limit: number;
    readonly occupied: number;
    readonly available: number;
    readonly occupyingIds: readonly string[];
}
export interface TreeCapacity {
    readonly treeId: string;
    readonly limit: number;
    readonly occupied: number;
    readonly assessmentReserved: number;
    readonly reviewReserved: number;
    readonly newSlots: number;
    readonly occupyingIds: readonly string[];
    readonly occupants: readonly RuntimeOccupant[];
}
export interface SchedulingCapacity {
    readonly repositories: Readonly<Record<string, RepositoryCapacity>>;
    readonly trees: Readonly<Record<string, TreeCapacity>>;
}
export type RuntimeAdmissionRole = 'assessment' | 'planning' | 'review' | 'writing' | 'other';
/**
 * Free runtime slots for one role. Assessment and semantic planning may use
 * the protected opportunity but must leave the review opportunity; optional
 * auxiliary work leaves both. Review admission itself stays with the engine.
 */
export declare function runtimeSlotsForRole(tree: TreeCapacity, role: RuntimeAdmissionRole): number;
export interface CapacitySnapshotOptions {
    readonly repositoryId?: string;
}
export declare function executionLaneKey(executionId: string, laneId: string): string;
export declare const capacityWaitKey: typeof executionLaneKey;
/** Current repository and runtime capacity, including pending scheduler reservations. */
export declare function computeSchedulingCapacity(state: ExecutionRegistryState, environment: SchedulerEnvironment, options?: CapacitySnapshotOptions): SchedulingCapacity;
export interface ReviewLaneActionEligibility {
    readonly eligible: boolean;
    readonly disposition?: 'launch' | 'queue';
    readonly reason?: string;
}
/**
 * Whether the scheduler could admit or queue a specific lane for a review
 * corrective action under the current authorization and dependencies.
 */
export declare function evaluateReviewLaneAction(state: ExecutionRegistryState, executionId: string, laneId: string, environment: SchedulerEnvironment, options?: CapacitySnapshotOptions): ReviewLaneActionEligibility;
/** Verify that a recorded capacity wait still names the current saturated resource. */
export declare function verifyCapacityWait(wait: CapacityWait, state: ExecutionRegistryState, environment: SchedulerEnvironment, options?: CapacitySnapshotOptions): {
    readonly ok: true;
} | {
    readonly ok: false;
    readonly reason: string;
};
export interface AssignmentPromptContext {
    readonly execution: ExecutionSummary;
    readonly lane: ExecutionLane;
    readonly attempt: AssignmentAttemptRecord;
    readonly binding: AssignmentBinding;
    readonly kind: AssignmentAttempt['kind'];
    readonly tag: string;
    readonly root: string;
    readonly ownerSessionId: string;
}
export interface SchedulerStateChange {
    readonly reason: string;
    readonly assignmentId?: string;
    readonly laneId?: string;
    readonly executionId?: string;
}
export interface SchedulerOptions {
    readonly clock?: SchedulerClock;
    readonly state?: ExecutionRegistryState;
    readonly bindings?: readonly AssignmentBinding[];
    readonly repositoryId?: string;
    readonly observe: () => SchedulerEnvironment | Promise<SchedulerEnvironment>;
    readonly submit: (submission: AssignmentSubmission) => AssignmentSubmissionAck | Promise<AssignmentSubmissionAck>;
    readonly buildPrompt?: (context: AssignmentPromptContext) => string;
    readonly onStateChange?: (state: ExecutionRegistryState, change: SchedulerStateChange) => void;
}
export interface SchedulerEvent {
    readonly id: string;
    readonly kind: 'scope_change' | 'planning_result' | 'worker_event' | 'resource_change' | 'dependency_release' | 'review_result' | 'integration_result' | 'owner_decision' | 'recovery' | 'progress_expiry' | 'stop' | 'custom';
    readonly executionId?: string;
    readonly laneId?: string;
    readonly at?: number;
}
export interface SchedulerPassResult {
    readonly passId: number;
    readonly at: number;
    readonly events: readonly string[];
    readonly observations: readonly AssignmentObservationOutcome[];
    readonly admissions: readonly AssignmentAttemptRecord[];
    readonly waits: readonly CapacityWait[];
    readonly invalidatedWaits: readonly CapacityWait[];
    readonly failures: readonly {
        readonly assignmentId: string;
        readonly code?: string;
        readonly message: string;
        readonly retryable: boolean;
        readonly uncertain: boolean;
    }[];
    readonly capacity: SchedulingCapacity;
}
export declare class ExecutionScheduler {
    private readonly clock;
    private readonly observeEnvironment;
    private readonly submitAssignment;
    private readonly buildPrompt;
    private readonly onStateChange;
    private readonly repositoryId;
    private current;
    private started;
    private disposed;
    private cancelTimer;
    private dirty;
    private running;
    private passId;
    private lastPassResult;
    private readonly pendingEventIds;
    private readonly pendingObservationOutcomes;
    private readonly seenEventIds;
    private readonly bindings;
    private readonly bindingByAssignment;
    private readonly lastServed;
    private fairnessSequence;
    private readonly waitStartedAt;
    private readonly retryAfter;
    constructor(options: SchedulerOptions);
    snapshot(): ExecutionRegistryState;
    bindingsSnapshot(): readonly AssignmentBinding[];
    bindingForAssignment(assignmentId: string): AssignmentBinding | undefined;
    lastPass(): SchedulerPassResult | undefined;
    resolveStartTarget(args: Readonly<Record<string, unknown>>, context: {
        readonly rootSessionId: string;
        readonly turn?: number;
        readonly ordinaryLane?: {
            readonly owner?: string;
            readonly fingerprint: string;
            readonly mode: LaneMode;
            readonly scope?: readonly string[];
            readonly root?: string;
        };
        readonly assignmentId?: string;
        readonly checkpointId?: string;
    }): ReturnType<typeof resolveManagedStartTarget>;
    /** Process one host event immediately; duplicate ids cannot repeat settled effects. */
    notify(event: SchedulerEvent): Promise<void>;
    /** Trigger reconciliation now without a host event. */
    reconcile(): Promise<SchedulerPassResult | undefined>;
    /** Wait for any queued reconciliation pass to finish. */
    flush(): Promise<void>;
    /** Apply runtime observations, then immediately refill released capacity. */
    observe(observations: readonly RuntimeAssignmentObservation[]): Promise<SchedulerPassResult | undefined>;
    applyObservations(observations: readonly RuntimeAssignmentObservation[]): readonly AssignmentObservationOutcome[];
    start(): void;
    dispose(): void;
    private armTimer;
    private requestPass;
    private drainPasses;
    private commit;
    private runPass;
    private capacityOptions;
    private executionActive;
    private orderedCandidates;
    private downstreamCounts;
    private reconcileWaits;
    private beginAssignment;
    private markSubmitted;
    private handleSubmitAck;
    private handleSubmitError;
    private updateBindingRecord;
    private applyObservationsInternal;
    private updateWaits;
}
export declare function resolveManagedStartTarget(query: Parameters<typeof resolveManagedStart>[0]): ManagedStartEvidence | undefined;
export interface ReleaseInactiveChangeLeadsInput {
    readonly state: ExecutionRegistryState;
    /** Runtime-confirmed inactive lead sessions; absence of an observation is not release. */
    readonly confirmedInactiveSessions: readonly string[];
    /** Runtime-confirmed inactive assignments whose physical session was never recorded. */
    readonly confirmedInactiveAssignmentIds?: readonly string[];
    /** Durable obligations already persisted before the physical session is released. */
    readonly preservedObligations: Readonly<Record<string, readonly string[]>>;
    readonly now: number;
}
export interface ReleaseInactiveChangeLeadsResult {
    readonly state: ExecutionRegistryState;
    readonly released: readonly ChangeLeadAssignment[];
    readonly refused: readonly {
        readonly assignmentId: string;
        readonly reason: string;
    }[];
}
/**
 * Release confirmed inactive physical lead sessions while keeping the logical
 * assignment and its obligations recoverable. A session without a confirmed
 * inactivity observation never releases a slot.
 */
export declare function releaseInactiveChangeLeads(input: ReleaseInactiveChangeLeadsInput): ReleaseInactiveChangeLeadsResult;
export type ResumeChangeLeadResult = {
    readonly ok: true;
    readonly state: ExecutionRegistryState;
    readonly assignment: ChangeLeadAssignment;
    readonly repeated: boolean;
} | {
    readonly ok: false;
    readonly code: 'ASSIGNMENT_NOT_FOUND' | 'SESSION_STILL_ACTIVE' | 'AUTHORIZATION_REQUIRED' | 'ASSIGNMENT_TERMINAL' | 'ASSIGNMENT_CONFLICT' | 'INVALID_INPUT' | 'CAPACITY_WAIT';
    readonly reason: string;
    readonly existingAssignment?: ChangeLeadAssignment;
};
export type ChangeLeadOwnerResult = {
    readonly ok: true;
    readonly state: ExecutionRegistryState;
    readonly assignment: ChangeLeadAssignment;
    readonly repeated: boolean;
    readonly previousGeneration?: number;
} | Extract<ResumeChangeLeadResult, {
    readonly ok: false;
}>;
/**
 * Single physical-owner replacement mechanism shared by Change Lead resume and
 * replacement. Same-session continuation keeps its generation; every new
 * physical owner requires an inactive predecessor, a unique session and a free
 * shared runtime slot without consuming review or assessment reserves.
 */
export declare function replaceChangeLeadOwner(input: {
    readonly state: ExecutionRegistryState;
    readonly change: string;
    readonly leadSessionId: string;
    readonly confirmedInactiveSessions?: readonly string[];
    readonly confirmedInactiveAssignmentIds?: readonly string[];
    readonly writing?: boolean;
    readonly environment?: SchedulerEnvironment;
    readonly requireRuntimeObservation?: boolean;
    readonly now: number;
}): ChangeLeadOwnerResult;
/**
 * Resume a parked lead under a new physical session. Recovery never allows the
 * new session to overlap a predecessor that is not confirmed inactive.
 */
export declare function resumeChangeLeadSession(input: {
    readonly state: ExecutionRegistryState;
    readonly change: string;
    readonly leadSessionId: string;
    readonly confirmedInactiveSessions?: readonly string[];
    readonly confirmedInactiveAssignmentIds?: readonly string[];
    readonly environment?: SchedulerEnvironment;
    readonly requireRuntimeObservation?: boolean;
    readonly now: number;
}): ResumeChangeLeadResult;
