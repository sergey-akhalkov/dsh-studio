import { HostAuth } from '../host-auth.js';
import { type ExecutionChild, type ExecutionRegistryState, type LaneMode } from './contracts.js';
export type ExecutionReservationState = 'reserved' | 'active' | 'parked' | 'relinquished' | 'transferred';
export interface ExecutionReservation {
    readonly id: string;
    readonly executionId: string;
    readonly laneId: string;
    readonly ownerSessionId: string;
    readonly workspaceId: string;
    readonly fingerprint: string;
    readonly mode: LaneMode;
    readonly paths: readonly string[];
    readonly worktree?: string;
    readonly branch?: string;
    readonly baseRevision?: string;
    readonly scopeRevision: number;
    readonly generation: number;
    readonly writingLimit: number;
    readonly state: ExecutionReservationState;
    readonly parentReservationId?: string;
    readonly childReservationIds?: readonly string[];
    readonly child?: ExecutionChild;
    readonly createdAt: number;
    readonly updatedAt: number;
}
export interface DurableExecutionStop {
    readonly generation: number;
    readonly at: number;
}
export interface ExecutionRegistryRecovery {
    readonly required: boolean;
    readonly reason?: string;
    readonly detectedAt?: number;
}
export interface ExecutionRegistryDocument {
    readonly state: ExecutionRegistryState;
    readonly reservations: readonly ExecutionReservation[];
    readonly recovery: ExecutionRegistryRecovery;
}
export interface ExecutionRegistryReadResult {
    readonly status: 'ok' | 'missing' | 'recovery';
    readonly document: ExecutionRegistryDocument;
    readonly stops: Readonly<Record<string, DurableExecutionStop>>;
    readonly reason?: string;
}
export interface ExecutionRegistryOptions {
    readonly auth: HostAuth;
    readonly clock?: () => number;
    readonly lock?: {
        readonly timeoutMs?: number;
        readonly pollMs?: number;
    };
}
export interface ExecutionRegistryMutationContext {
    readonly now: number;
    readonly nextGeneration: number;
}
export declare class ExecutionRegistryError extends Error {
    readonly name: string;
}
export declare class ExecutionRegistryRecoveryError extends ExecutionRegistryError {
    readonly name = "ExecutionRegistryRecoveryError";
    readonly reason: string;
    constructor(reason: string);
}
export type ExecutionPathCheck = {
    readonly ok: true;
    readonly path: string;
} | {
    readonly ok: false;
    readonly reason: string;
};
/** Apply the repository path spelling used for equality on this platform. */
export declare function executionPathKey(path: string): string;
/** Canonicalize one repository-relative write path; aliases fold to one spelling. */
export declare function canonicalExecutionPath(value: string): ExecutionPathCheck;
export declare function canonicalExecutionPaths(values: readonly string[]): {
    readonly ok: true;
    readonly paths: readonly string[];
} | {
    readonly ok: false;
    readonly reason: string;
};
/** Segment-boundary overlap: `src` owns `src/a.ts` but never `src-other`. */
export declare function executionPathsOverlap(left: string, right: string): boolean;
export interface ExecutionCoordinationPaths {
    readonly commonDir: string;
    readonly repositoryId: string;
    readonly directory: string;
    readonly state: string;
    readonly backup: string;
    readonly stops: string;
    readonly lock: string;
}
/** Resolve the canonical Git common directory shared by every linked worktree. */
export declare function resolveGitCommonDir(workspace: string): Promise<string>;
export declare function executionCoordinationPaths(workspace: string): Promise<ExecutionCoordinationPaths>;
export interface ReserveExecutionLaneInput {
    readonly executionId: string;
    readonly laneId: string;
    readonly ownerSessionId: string;
    readonly workspaceId: string;
    readonly fingerprint: string;
    readonly mode: LaneMode;
    readonly paths: readonly string[];
    readonly scopeRevision: number;
    readonly generation: number;
    readonly writingLimit?: number;
    readonly worktree?: string;
    readonly branch?: string;
    readonly baseRevision?: string;
}
export type ReservationFailureCode = 'INVALID' | 'CONFLICT' | 'CAPACITY' | 'STOPPED' | 'RELINQUISHMENT_REQUIRED' | 'RECOVERY_REQUIRED';
export type ReservationResult<T extends object = object> = ({
    readonly ok: true;
    readonly document: ExecutionRegistryDocument;
} & T) | {
    readonly ok: false;
    readonly code: ReservationFailureCode;
    readonly reason: string;
    readonly document?: ExecutionRegistryDocument;
};
/** Atomically reserve one lane, its exclusive write paths and its capacity charge. */
export declare function reserveExecutionLane(workspace: string, options: ExecutionRegistryOptions, input: ReserveExecutionLaneInput): Promise<ReservationResult<{
    readonly reservation: ExecutionReservation;
}>>;
export interface TransitionExecutionReservationInput {
    readonly reservationId: string;
    readonly state: 'reserved' | 'active' | 'parked' | 'relinquished';
    readonly expectedFingerprint?: string;
}
/** Move one reservation between reserved, active, parked and relinquished. */
export declare function transitionExecutionReservation(workspace: string, options: ExecutionRegistryOptions, input: TransitionExecutionReservationInput): Promise<ReservationResult<{
    readonly reservation: ExecutionReservation;
}>>;
export interface SplitReservationChild {
    readonly child: ExecutionChild;
    readonly laneId?: string;
    readonly fingerprint?: string;
    readonly worktree?: string;
    readonly branch?: string;
    readonly baseRevision?: string;
}
export interface SplitExecutionReservationInput {
    readonly reservationId: string;
    readonly expectedFingerprint?: string;
    /** Required when the broad reservation is active: runtime release was verified first. */
    readonly relinquishmentVerified?: boolean;
    /** Required deliverables from the confirmed handoff plan, when the parent lane carries no descriptor. */
    readonly requiredDeliverables?: readonly string[];
    readonly children: readonly SplitReservationChild[];
}
/** Atomically replace one broad reservation with disjoint child reservations. */
export declare function splitExecutionReservation(workspace: string, options: ExecutionRegistryOptions, input: SplitExecutionReservationInput): Promise<ReservationResult<{
    readonly parent: ExecutionReservation;
    readonly children: readonly ExecutionReservation[];
}>>;
export interface StopExecutionInput {
    readonly executionId: string;
    readonly at?: number;
}
export interface StopExecutionResult {
    readonly ok: boolean;
    readonly stop?: DurableExecutionStop;
    readonly repeated?: boolean;
    readonly document: ExecutionRegistryDocument;
    readonly code?: 'INVALID' | 'RECOVERY_REQUIRED';
    readonly reason?: string;
}
/** Persist an idempotent durable stop before any further admission is considered. */
export declare function stopExecution(workspace: string, options: ExecutionRegistryOptions, input: StopExecutionInput): Promise<StopExecutionResult>;
/** Read a verified durable stop, including one recovered from the stop ledger. */
export declare function isExecutionStopped(workspace: string, options: ExecutionRegistryOptions, executionId: string): Promise<DurableExecutionStop | undefined>;
/** Read the authenticated state under the shared lock without mutating it. */
export declare function readExecutionRegistry(workspace: string, options: ExecutionRegistryOptions): Promise<ExecutionRegistryReadResult>;
export type ExecutionRegistryMutator = (document: ExecutionRegistryDocument, context: ExecutionRegistryMutationContext) => ExecutionRegistryDocument | Promise<ExecutionRegistryDocument>;
/**
 * Authenticated read-modify-write transaction for scheduler and scope modules.
 * The callback's generation is normalized to the next monotonic generation;
 * durable stops are merged and can never be dropped.
 */
export declare function transactExecutionRegistry(workspace: string, options: ExecutionRegistryOptions, mutate: ExecutionRegistryMutator): Promise<ExecutionRegistryDocument>;
export interface RecoverExecutionRegistryInput {
    /** Registry generation of the verified snapshot being replaced; required with a snapshot. */
    readonly expectedGeneration?: number;
    readonly state?: ExecutionRegistryState;
    readonly reservations?: readonly ExecutionReservation[];
}
/**
 * Complete recovery after the caller reconciled runtime ownership. Invalid
 * files are quarantined, never deleted, and authenticated durable stops stay
 * in force. New admissions remain blocked until this explicit boundary.
 */
export declare function recoverExecutionRegistry(workspace: string, options: ExecutionRegistryOptions, input?: RecoverExecutionRegistryInput): Promise<ExecutionRegistryDocument>;
