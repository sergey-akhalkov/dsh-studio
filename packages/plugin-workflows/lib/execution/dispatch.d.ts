import { type LaneStartTag } from '../lanes.js';
import type { AssignmentAttempt, ExecutionChild, ExecutionLane, ExecutionRegistryState, LaneMode } from './contracts.js';
/**
 * Assignment identity, runtime observations and the authenticated start
 * binding shared by the Workflows and goal-continuity start resolvers.
 * Activation itself lives in the subagent adapter; every fact that could
 * establish work ownership is recorded here before submission.
 */
export declare const ACTIVE_ATTEMPT_STATES: ReadonlySet<AssignmentAttempt['attemptState']>;
export declare class AssignmentValidationError extends Error {
    readonly name = "AssignmentValidationError";
    readonly code: string;
    constructor(code: string, message: string);
}
export interface AssignmentMetadata {
    readonly assignmentId: string;
    readonly executionId: string;
    readonly laneId: string;
    readonly tag: string;
    readonly fingerprint: string;
    readonly parentSessionId: string;
    readonly root: string;
    readonly generation: number;
    readonly owner: string;
    readonly mode: LaneMode;
    readonly scope: readonly string[];
    readonly checkpointId: string;
    readonly originTurn: number;
    readonly parentPlanKey?: string;
    readonly childId?: string;
    readonly runId?: string;
    readonly existingChildId?: string;
    readonly existingRunId?: string;
    readonly partitionFingerprint?: string;
    readonly provider?: string;
}
/** The attempt record plus the delivery/identity fields kept beside the contract. */
export interface AssignmentAttemptRecord extends AssignmentAttempt {
    readonly metadata?: AssignmentMetadata;
    readonly messageId?: string;
    readonly deliveryId?: string;
    readonly acceptedAt?: number;
    readonly owner?: string;
    readonly scope?: readonly string[];
    readonly checkpointId?: string;
    readonly originTurn?: number;
    readonly parentPlanKey?: string;
    readonly childFingerprint?: string;
}
export interface AssignmentBinding {
    readonly bindingId: string;
    readonly executionId: string;
    readonly scopeRevision: number;
    readonly rootSessionId: string;
    readonly originTurn: number;
    readonly checkpointId: string;
    readonly laneId: string;
    readonly parentPlanKey?: string;
    readonly child?: ExecutionChild;
    readonly owner: string;
    readonly scope: readonly string[];
    readonly mode: LaneMode;
    readonly fingerprint: string;
    readonly assignmentId: string;
    readonly root: string;
    readonly generation: number;
    readonly tag: string;
    readonly tagKind: LaneStartTag['kind'];
    readonly attemptState?: AssignmentAttempt['attemptState'];
    readonly runtimeChildId?: string;
    readonly runId?: string;
}
export interface AssignmentBindingInput {
    readonly executionId: string;
    readonly assignmentId: string;
    readonly scopeRevision: number;
    readonly rootSessionId: string;
    readonly originTurn: number;
    readonly checkpointId?: string;
    readonly laneId: string;
    readonly parentPlanKey?: string;
    readonly child?: ExecutionChild;
    readonly owner: string;
    readonly scope: readonly string[];
    readonly mode: LaneMode;
    readonly fingerprint: string;
    readonly root: string;
    readonly generation: number;
    readonly attemptState?: AssignmentAttempt['attemptState'];
    readonly runtimeChildId?: string;
    readonly runId?: string;
}
/** The deterministic checkpoint id of an originating root turn. */
export declare function checkpointIdFor(sessionId: string, turn: number): string;
/**
 * The one exact tag of a managed lane. Plan lanes and execution children of a
 * plan lane use `lane-tag: <change>#<n>`; every ad-hoc lane keeps its
 * checkpoint tag. The execution child identity lives in the binding, not here.
 */
export declare function assignmentTagFor(input: {
    readonly laneId: string;
    readonly parentPlanKey?: string;
    readonly checkpointId: string;
}): {
    readonly tag: string;
    readonly tagKind: LaneStartTag['kind'];
};
/** Record the standalone binding before a managed start is submitted. */
export declare function createStandaloneBinding(input: AssignmentBindingInput): AssignmentBinding;
/** Carry the confirmed delivery identity onto the binding without changing its scope. */
export declare function updateBindingAttempt(binding: AssignmentBinding, attempt: Pick<AssignmentAttempt, 'attemptState' | 'childId' | 'runId'>): AssignmentBinding;
export interface AssignmentSubmission {
    readonly attempt: AssignmentAttemptRecord;
    readonly metadata: AssignmentMetadata;
    readonly binding: AssignmentBinding;
    readonly executionId: string;
    readonly laneId: string;
    readonly ownerSessionId: string;
    readonly checkpointId: string;
    readonly originTurn: number;
    readonly kind: AssignmentAttempt['kind'];
    readonly tag: string;
    readonly prompt: string;
    readonly root: string;
    readonly mode: LaneMode;
    readonly scope: readonly string[];
    readonly fingerprint: string;
    readonly childId?: string;
    readonly runId?: string;
    readonly provider?: string;
    readonly child?: ExecutionChild;
    readonly parentPlanKey?: string;
}
export interface AssignmentSubmissionAck {
    readonly assignmentId: string;
    readonly kind: AssignmentAttempt['kind'];
    readonly childId: string;
    readonly accepted: boolean;
    readonly runId?: string;
    readonly messageId?: string;
    readonly deliveryId?: string;
}
export interface RuntimeAssignmentObservation {
    readonly childId: string;
    readonly runId?: string;
    readonly parentSessionId?: string;
    readonly cwd?: string;
    readonly root?: string;
    readonly accepted?: boolean;
    readonly active?: boolean;
    readonly exited?: boolean;
    readonly stopReason?: string;
    readonly assignmentId?: string;
    readonly messageId?: string;
    readonly deliveryId?: string;
    readonly tag?: string;
    readonly provider?: string;
}
export interface AssignmentObservationOutcome {
    readonly action: 'confirmed' | 'exited' | 'ignored' | 'rejected';
    readonly assignmentId?: string;
    readonly childId: string;
    readonly reason?: string;
}
export interface ObservationContext {
    readonly now: number;
    readonly rootSessionId?: string;
    readonly laneFingerprint?: string;
    readonly root?: string;
}
export interface RuntimeObservationResult {
    readonly outcome: AssignmentObservationOutcome;
    readonly updated?: AssignmentAttemptRecord;
    readonly binding?: AssignmentBinding;
}
export interface ManagedStartQuery {
    readonly args: Readonly<Record<string, unknown>>;
    readonly rootSessionId: string;
    readonly turn?: number;
    readonly state: ExecutionRegistryState;
    readonly bindings: readonly AssignmentBinding[];
    readonly ordinaryLane?: {
        readonly owner?: string;
        readonly fingerprint: string;
        readonly mode: LaneMode;
        readonly scope?: readonly string[];
        readonly root?: string;
    };
    readonly assignmentId?: string;
    readonly checkpointId?: string;
}
export interface ManagedStartEvidence {
    readonly executionId: string;
    readonly assignmentId: string;
    readonly laneId: string;
    readonly owner: string;
    readonly scope: readonly string[];
    readonly mode: LaneMode;
    readonly fingerprint: string;
    readonly root: string;
    readonly tag: string;
    readonly tagKind: LaneStartTag['kind'];
    readonly checkpointId: string;
    readonly originTurn: number;
    readonly parentPlanKey?: string;
    readonly child?: ExecutionChild;
    readonly runtimeChildId?: string;
    readonly runId?: string;
    readonly attemptState: AssignmentAttempt['attemptState'];
}
/**
 * Resolve the authenticated managed binding a worker start names. The ordinary
 * plan or checkpoint record stays authoritative: when present and
 * contradictory, the binding cannot assign the lane. A stale attempt, wrong
 * root, parent, owner, fingerprint or partition resolves nothing.
 */
export declare function resolveManagedStart(query: ManagedStartQuery): ManagedStartEvidence | undefined;
export interface WorkflowsStartTarget {
    readonly callId: '';
    readonly change: string;
    readonly laneKey: string;
    readonly planTag?: string;
    readonly fingerprint: string;
    readonly mode: LaneMode;
    readonly scope: readonly string[];
    readonly cwd?: string;
    readonly managed: ManagedStartEvidence;
}
export interface GoalContinuityStartTarget {
    readonly callId: '';
    readonly tag: LaneStartTag;
    readonly laneKey: string;
    readonly fingerprint: string;
    readonly mode: LaneMode;
    readonly scope: readonly string[];
    readonly cwd?: string;
    readonly managed: ManagedStartEvidence;
}
/** The shape the Workflows `laneStartTarget` resolver consumes for managed work. */
export declare function resolveWorkflowsStartTarget(query: ManagedStartQuery): WorkflowsStartTarget | undefined;
/** The shape goal-continuity's `laneStartOf` resolver consumes for managed work. */
export declare function resolveGoalContinuityStartTarget(query: ManagedStartQuery): GoalContinuityStartTarget | undefined;
export declare function matchRuntimeObservationAttempt(attempts: Readonly<Record<string, AssignmentAttempt>>, observation: RuntimeAssignmentObservation): AssignmentAttemptRecord | undefined;
/**
 * Reconcile one runtime observation against the durable attempts. A provider
 * acknowledgment is not confirmation; only matching parent, run, root,
 * acceptance and tag/fingerprint evidence confirms an assignment.
 */
export declare function applyRuntimeObservation(attempts: Readonly<Record<string, AssignmentAttempt>>, observation: RuntimeAssignmentObservation, context: ObservationContext): RuntimeObservationResult;
/** Whether a lane may receive a new attempt without duplicating an active owner. */
export declare function activeAttemptForLane(state: ExecutionRegistryState, executionId: string, laneId: string): AssignmentAttemptRecord | undefined;
/** A lane's current fingerprint, mode or scope change invalidates its binding. */
export declare function bindingMatchesLane(binding: AssignmentBinding, lane: ExecutionLane): boolean;
