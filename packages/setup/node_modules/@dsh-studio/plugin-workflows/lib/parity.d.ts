import { type Definition, type LegacySignalState } from './definitions.js';
import type { AssignmentAttempt, CapacityWait, CoverageReference, ExecutionLane, LaneMode } from './execution/contracts.js';
import type { ChangePortfolioView } from './execution/projection.js';
import { type LaneAssignment } from './lanes.js';
import type { ConcentratedClassSummary } from './review.js';
import { type NumberedTaskLine } from './tasks.js';
/**
 * The release-bound retirement parity: the tracked report, its template
 * hashes, the verify settings contract, and the legacy decisions the owned
 * workflow gates reproduce. A definition may flip to `own` only when the
 * shipped report covers its template and every gate case passed.
 */
export declare const PARITY_CHANGE = "retire-legacy-gates";
export declare const PARITY_REPORT_NAME = "retire-legacy-gates.json";
export interface ParitySettingsEntry {
    readonly type: string;
    readonly cases: readonly unknown[];
}
export interface ParityGateEntry {
    readonly cases: number;
    readonly mismatches: number;
    readonly status: string;
}
export interface ParityRetainedEntry {
    readonly cases: number;
    readonly replayed: number;
    readonly status: string;
}
export interface ParityReport {
    readonly v: 1;
    readonly change: string;
    readonly at: string;
    /** Hash of the retained executable baseline the report was built from. */
    readonly baseline: string;
    readonly templates: Readonly<Record<string, string>>;
    readonly settings: Readonly<Record<string, ParitySettingsEntry>>;
    readonly gates: Readonly<Record<string, ParityGateEntry>>;
    readonly retained: Readonly<Record<string, ParityRetainedEntry>>;
    readonly mismatches: readonly string[];
}
/**
 * The parity-bound template: trigger, steps, evidence shape, gate ownership,
 * and the settings schema. Profile-provided verify values are excluded.
 */
export declare function templateHash(definition: Definition): string;
/**
 * The report binds the five retirement ids whenever effectively owned, plus any
 * definition that effectively owns a retirement review signal through a step of
 * its own: the contributed change-intake runs the spec-review decision itself,
 * so it needs that signal's certification. An enabled legacy signal resolves
 * the matching definition or step to defer, so a rollback is not bound and the
 * legacy owner executes instead.
 */
export declare function reportBoundDefinitions(definitions: readonly Definition[], legacy?: LegacySignalState): Definition[];
/** The assets/parity directory, resolving from src and from lib. */
export declare function parityAssetDirectory(): string;
export declare function shippedParityReportPath(): string;
/** Read and shape-check the tracked report. */
export declare function readParityReport(file?: string): {
    report?: ParityReport;
    error?: string;
};
/** The rollback switch a refused definition names. */
export declare function legacySwitchFor(plugin: string, signal: string): string;
/** A retired gate certified by the report's replayed retained cases. */
export type RetainedGate = 'spec-review' | 'integration-review' | 'task-progress' | 'lane-assignment';
/**
 * The runtime certification of one retired gate: a recorded mismatch, an absent
 * case table, or a replay that did not complete is a failure. A missing or
 * changed evaluator surfaces as such an entry, so the gate is never certified
 * from a stale table. Returns one line naming the cause and the rollback.
 */
export declare function retiredGateIssue(report: ParityReport | undefined, reportError: string | undefined, reportPath: string, group: RetainedGate): string | undefined;
/** Every issue that blocks one `own` definition from loading, with its id. */
export interface ParityLoadResult {
    readonly issues: readonly string[];
    readonly refused: ReadonlySet<string>;
}
/**
 * Every parity issue that blocks one effectively owned definition from loading,
 * with its id. The profile's legacy signal state resolves a rolled-back
 * definition or step to defer, so it is none of parity's business.
 */
export declare function parityLoadIssues(definitions: readonly Definition[], report: ParityReport | undefined, reportPath: string, reportError: string | undefined, legacy?: LegacySignalState): ParityLoadResult;
/** The shipped definitions kept effective when an approved local copy is parity-refused. */
export interface ParityOverrideFallback {
    /** The certified shipped definitions that replace a refused local copy. */
    readonly definitions: readonly Definition[];
    /** The local ids the shipped definition replaces. */
    readonly replaced: ReadonlySet<string>;
    /** One bounded line per refused pair, always naming the reapproval remedy. */
    readonly issues: readonly string[];
}
/**
 * The stale-local-override upgrade: a parity-refused local copy must not
 * silently remove the shipped gate. Its shipped definition stays effective
 * only when that definition passes the same ownership and parity rules;
 * otherwise both are refused and the refusal names the report and the
 * reapproval remedy.
 */
export declare function shippedFallbackForRefusedOverrides(definitions: readonly Definition[], shipped: readonly Definition[], refused: ReadonlySet<string>, report: ParityReport | undefined, reportPath: string, reportError: string | undefined, legacy?: LegacySignalState): ParityOverrideFallback;
/** The profile's verify settings: validated values outside the template hash. */
export interface VerifySettings {
    readonly commands: readonly string[];
    readonly maxBlocks: number;
}
export declare const DEFAULT_VERIFY_SETTINGS: VerifySettings;
/** Validate `workflows.verify` fail-loud with the field and its accepted shape. */
export declare function resolveVerifySettings(raw: unknown): VerifySettings;
/** Apply the validated profile values to the shipped verify definition. */
export declare function withVerifySettings(definition: Definition, settings: VerifySettings): Definition;
export interface TaskLine {
    readonly id: string;
    readonly number: string;
    readonly text: string;
}
/** Checked numbered tasks from a tasks.md body. */
export declare function checkedTaskLines(markdown: string): TaskLine[];
interface PortableApproval {
    readonly rule?: unknown;
    readonly change?: unknown;
    readonly taskId?: unknown;
    readonly verdict?: unknown;
    readonly target?: {
        readonly provider?: unknown;
        readonly model?: unknown;
    };
    readonly time?: unknown;
}
/**
 * The committed portable schema; unknown fields (session, runId, phase) and an
 * invalid optional worktreeDigest can never approve a completion or archive.
 */
export declare function strictPortableApprovalError(record: Record<string, unknown>): string | undefined;
export declare function readPortableApproval(workspace: string, change: string, taskId: string, changeDirectory?: string): PortableApproval | undefined;
/** The marker's reviewer binding, its archive-gate settings, or its error. */
export interface ReviewApprovalBinding {
    /** Every provider whose task-review verdicts this marker accepts. */
    readonly providers?: readonly string[];
    readonly model?: string;
    readonly invalid?: string;
    /** Whether the marker turns portable task approvals on for its archive gate. */
    readonly archiveGate?: boolean;
    /** The task-scoped review rule the marker binds. */
    readonly taskRule?: string;
}
/** Whether the marker accepts a provider; an unset marker accepts every one. */
export declare function bindingAcceptsProvider(binding: ReviewApprovalBinding | undefined, provider: unknown): boolean;
/** Parse the marker's JSON value; an error identifies an invalid marker. */
export declare function parseReviewerBinding(raw: unknown): ReviewApprovalBinding;
/** The marker-pinned reviewer and archive-gate settings, or an error when the marker is invalid. */
export declare function reviewerBinding(workspace: string): ReviewApprovalBinding | undefined;
/** One review unit: a level-2 section covering every checked task in it, or a single task. */
export interface ReviewUnit {
    /** The section key and title of a section unit; absent for a per-task unit. */
    readonly section?: {
        readonly key: string;
        readonly title: string;
    };
    /** Every checked task the unit covers, in file order. */
    readonly covered: readonly NumberedTaskLine[];
    /** The covered checked tasks without a matching PASS/ERROR record, in file order. */
    readonly missing: readonly NumberedTaskLine[];
    /** A non-PASS verdict the unit already settled at its current round. */
    readonly settled?: ReviewUnitSettlement;
}
/** A settled non-PASS verdict: no reviewer starts until the round moves. */
export interface ReviewUnitSettlement {
    readonly verdict: 'FINDINGS' | 'ERROR';
    readonly digest: string;
    readonly recordPath: string;
    /** P0/P1 finding count recorded by the settled verdict. */
    readonly findings?: number;
    /** The terminal ERROR's failure class, when the verdict is `ERROR`. */
    readonly failureClass?: string;
    /** A validated canonical CYBER_POLICY refusal: no unchanged redispatch is permitted. */
    readonly policyRefusal?: true;
    /** The settled record's repeated finding classes, when any class repeats. */
    readonly classes?: ConcentratedClassSummary;
}
/** One open task-review run the review-unit text may point at. */
export interface ReviewUnitRun {
    readonly id: string;
    readonly change: string;
    readonly context: Readonly<Record<string, unknown>>;
}
export interface ReviewUnitTextOptions {
    /** The rule the start action names; default the shipped `task-review`. */
    readonly rule?: string;
    /** Open task-review runs; a run covering the unit is pointed at instead of a start. */
    readonly openRuns?: readonly ReviewUnitRun[];
    /** Resolve a unit's stored non-PASS verdict; a per-task refusal names its settlement. */
    readonly settledOf?: (change: string, unit: ReviewUnit) => Promise<ReviewUnitSettlement | undefined>;
}
/**
 * The one-line review unit: the section key and the missing task numbers (or the
 * single task) and the start action that covers them — or the open runs that
 * already cover them (or part of them). Shared by the turn-close steer and the
 * status summary.
 */
export declare function reviewUnitText(change: string, unit: ReviewUnit, options?: ReviewUnitTextOptions): string;
export interface TaskReviewCoverage {
    readonly ok: boolean;
    /** One line per missing review unit. */
    readonly gaps: readonly string[];
}
export interface PortableTaskReview {
    /** Why the approval does not match the gate's rule; empty when it matches. */
    readonly mismatch: readonly string[];
    /** The approval's recorded time when it matches. */
    readonly time?: string;
}
/**
 * The working-tree portable approval match the archive gate applies: rule,
 * change, task id, PASS verdict, and the marker's reviewer binding when
 * declared. The completion coverage and the review row share this one
 * definition, so the row can never disagree with the gate.
 */
export declare function portableTaskReview(workspace: string, change: string, task: TaskLine, rule: string, reviewer: ReviewApprovalBinding | undefined, changeDirectory?: string): PortableTaskReview;
/**
 * The portable completion/archive coverage: every checked task needs a portable
 * PASS for the given task-scoped rule (default the shipped `task-review`) and
 * the marker's reviewer when one is declared. A section with two or more checked
 * tasks without a portable PASS is one section gap; a single missing task keeps
 * its own line.
 */
export declare function taskReviewCoverage(workspace: string, change: string, rule?: string, options?: ReviewUnitTextOptions): TaskReviewCoverage;
export interface CheckpointCloseRecord {
    readonly version?: unknown;
    readonly checkpoint?: unknown;
    readonly revision?: unknown;
    readonly callId?: unknown;
    readonly digest?: unknown;
    readonly outcome?: unknown;
    readonly lanes?: unknown;
    readonly laneFingerprints?: unknown;
    readonly decisions?: unknown;
    readonly decisionKeys?: unknown;
    readonly journalDigest?: unknown;
    readonly next?: unknown;
    readonly bottleneckAge?: unknown;
    readonly bottleneckChanged?: unknown;
    readonly epoch?: {
        readonly goalId?: unknown;
        readonly objectiveDigest?: unknown;
        readonly materialCounter?: unknown;
    };
    readonly bottleneck?: {
        readonly id?: unknown;
        readonly owner?: unknown;
        readonly action?: unknown;
        readonly blockingLanes?: unknown;
        readonly targets?: unknown;
    };
    readonly managedCoverage?: unknown;
    readonly managedDeferral?: unknown;
    readonly managedRemedyLineage?: unknown;
}
/** The current material goal epoch the close compares against. */
export interface CheckpointGoalEpoch {
    readonly goalId: string;
    readonly objectiveDigest: string;
    readonly materialCounter: number;
}
/** Recompute the write-time digest over the persisted record the close reads. */
export declare function checkpointRecordDigest(record: CheckpointCloseRecord): string | undefined;
export interface CheckpointObservation {
    readonly toolName: string;
    readonly arguments: Readonly<Record<string, unknown>>;
    readonly ok: boolean;
    readonly at?: number;
    /** The tool result text; used to tell a started worker from a cached answer. */
    readonly detail?: string;
    /** Observation order, so calls after the checkpoint are unambiguous. */
    readonly seq?: number;
    /** The host tool-call id, so the verifier can bind the record to the latest call. */
    readonly callId?: string;
}
interface LanePlan {
    readonly id: string;
    readonly owner: string;
    readonly scope: readonly string[];
    readonly state: string;
    readonly blockedBy: readonly string[];
    readonly mode: string;
}
/**
 * Managed execution checkpoint projection (D12). The Host builds the bounded
 * coverage reference from the private execution snapshot; the model supplies
 * only the inline lane array. Both gates validate the same authenticated
 * snapshot, expand execution children independently and accept a capacity
 * deferral only while its evidence is current.
 */
export declare const MAX_INLINE_CHECKPOINT_LANES = 8;
export declare const CAPACITY_DEFERRAL_EVIDENCE_MS = 60000;
export interface ManagedLiveLane {
    readonly laneId: string;
    readonly assignmentId: string;
    readonly fingerprint: string;
    readonly confirmedAt: number;
    readonly startedAt?: number;
    readonly startSequence?: number;
    readonly tag?: string;
    readonly planKey?: string;
    readonly childId?: string;
    readonly owner?: string;
    readonly mode?: LaneMode;
    readonly kind?: ExecutionLane['kind'];
    readonly lead?: boolean;
    readonly checkpointReferenced?: boolean;
    readonly startKind?: AssignmentAttempt['kind'];
    readonly attemptState?: AssignmentAttempt['attemptState'];
    readonly runtimeConfirmed?: boolean;
}
export interface ManagedQueuedLane {
    readonly laneId: string;
    readonly fingerprint: string;
    readonly wait: CapacityWait;
    readonly prerequisitesSatisfied?: boolean;
    readonly owner?: string;
    readonly mode?: LaneMode;
    readonly planKey?: string;
}
export interface ManagedCheckpointObligation {
    readonly id: string;
    readonly kind: string;
    readonly state: string;
    readonly fingerprint?: string;
    readonly evidence?: string;
    readonly required?: boolean;
    readonly verified?: boolean;
}
export interface ManagedConfirmedStart {
    readonly assignmentId: string;
    readonly laneId: string;
    readonly fingerprint: string;
    readonly kind: AssignmentAttempt['kind'];
    readonly attemptState?: AssignmentAttempt['attemptState'];
    readonly confirmed: boolean;
    readonly startSequence?: number;
    readonly startedAt?: number;
    readonly checkpointId?: string;
    readonly bottleneckId?: string;
    readonly tag?: string;
}
export interface ManagedCheckpointSnapshot {
    readonly executionId: string;
    readonly authorizationId?: string;
    readonly rootSessionId?: string;
    readonly workspaceId?: string;
    readonly repositoryId?: string;
    readonly scopeRevision: number;
    readonly generation: number;
    readonly cancellationGeneration?: number;
    /** Verified material snapshot generation; assessment bookkeeping does not advance it. */
    readonly snapshotGeneration: number;
    readonly writingLimit: number;
    readonly runtimeLimit: number;
    /** Current limit for waits whose required resource is a declared resource. */
    readonly resourceLimit?: number;
    readonly live: readonly ManagedLiveLane[];
    readonly queued: readonly ManagedQueuedLane[];
    readonly remaining: readonly ManagedCheckpointObligation[];
    readonly inventory: readonly ManagedCheckpointObligation[];
    readonly checkpointReferencedLaneIds?: readonly string[];
    readonly occupiedReservationIds?: readonly string[];
    /** Occupancy verified against the same resource class the wait requires. */
    readonly occupiedByResource?: Readonly<Record<string, readonly string[]>>;
    readonly confirmedStarts?: readonly ManagedConfirmedStart[];
    readonly assessmentCurrent?: boolean;
    readonly assessmentDeadline?: number;
    readonly noUsefulAlternative?: boolean;
    readonly unrelatedObligationsHold?: boolean;
    readonly ownerDecisionPending?: boolean;
    readonly actionableStaleBottleneck?: boolean;
    readonly retroOwned?: boolean;
    readonly legacyAutomation?: boolean;
    readonly state?: 'current' | 'stale' | 'unavailable' | 'inconsistent';
    readonly now?: number;
}
export interface ManagedCheckpointGateContext {
    /** Bounded Change Lead portfolio for the orchestrated close surfaces. */
    readonly changePortfolio?: ChangePortfolioView;
    readonly snapshot?: ManagedCheckpointSnapshot;
    readonly now?: number;
    readonly state?: 'current' | 'stale' | 'unavailable' | 'inconsistent';
    readonly currentScopeRevision?: number;
    readonly currentGeneration?: number;
    readonly currentRegistryGeneration?: number;
    readonly currentFingerprints?: Readonly<Record<string, string>>;
}
export interface ManagedCapacityDeferral {
    readonly version: 1;
    readonly executionId: string;
    readonly scopeRevision: number;
    readonly generation: number;
    readonly checkpointId: string;
    readonly callId: string;
    readonly bottleneckId: string;
    readonly action: 'worker_start';
    readonly laneId: string;
    readonly targetFingerprint: string;
    readonly releaseCondition: string;
    readonly issuedAt: number;
    readonly assessmentDeadline: number;
    readonly capacityEvidenceExpiresAt: number;
    readonly evidenceGeneration: number;
    readonly occupyingReservationIds: readonly string[];
    readonly effectiveLimit: number;
    readonly requiredResource: CapacityWait['requiredResource'];
}
export interface ManagedRemedyLineage {
    readonly version: 1;
    readonly executionId: string;
    readonly scopeRevision: number;
    readonly generation: number;
    readonly checkpointId: string;
    readonly bottleneckId: string;
    readonly action: 'worker_start';
    readonly laneId: string;
    readonly targetFingerprint: string;
    readonly originalCallId: string;
    readonly originalSequence: number;
    readonly originalDigest: string;
    readonly confirmedAttemptId: string;
    readonly confirmedStartSequence: number;
}
export interface CheckpointCoverageProjection {
    readonly coverage: CoverageReference;
    readonly inlineLiveLaneIds: readonly string[];
    readonly overflowLiveLaneIds: readonly string[];
    readonly queuedLaneIds: readonly string[];
}
/** Deterministic inline priority: lead and checkpoint-referenced lanes, then lane identity. */
export declare function selectInlineLiveLaneIds(snapshot: ManagedCheckpointSnapshot, limit?: number): {
    readonly inline: readonly string[];
    readonly overflow: readonly string[];
};
/** Build the authenticated coverage reference and deterministic inline split. */
export declare function buildCheckpointCoverage(snapshot: ManagedCheckpointSnapshot): CheckpointCoverageProjection;
export interface ManagedCoverageValidationInput {
    readonly snapshot: ManagedCheckpointSnapshot;
    readonly coverage: CoverageReference | undefined;
    readonly inlineLaneIds: readonly string[];
    readonly inlineLanes?: readonly {
        readonly id: string;
        readonly owner?: string;
        readonly fingerprint?: string;
    }[];
    readonly currentFingerprints?: Readonly<Record<string, string>>;
    readonly savedFingerprints?: Readonly<Record<string, string>>;
    readonly state?: 'current' | 'stale' | 'unavailable' | 'inconsistent';
}
/**
 * Validate a checkpoint's Host coverage reference and inline membership
 * against the current managed snapshot. Returns an issue string or undefined.
 */
export declare function validateManagedCheckpointCoverage(input: ManagedCoverageValidationInput): string | undefined;
export declare function verifyCapacityWait(wait: CapacityWait, snapshot: ManagedCheckpointSnapshot): {
    readonly ok: true;
} | {
    readonly ok: false;
    readonly reason: string;
    readonly released: boolean;
};
export declare function verifiedCapacityWaits(snapshot: ManagedCheckpointSnapshot): readonly CapacityWait[];
export interface CapacityDeferralCheck {
    readonly ok: boolean;
    readonly active: boolean;
    readonly expired: boolean;
    readonly reason?: string;
    /** Expiry alone never triggers a model call; the driver only observes it. */
    readonly wake: false;
    readonly releaseTriggered: boolean;
}
export interface CapacityDeferralValidationInput {
    readonly snapshot: ManagedCheckpointSnapshot;
    readonly deferral: unknown;
    readonly record?: {
        readonly checkpoint?: unknown;
        readonly callId?: unknown;
    };
    readonly bottleneck?: {
        readonly id?: unknown;
        readonly action?: unknown;
    };
    readonly now?: number;
}
/** Verify a managed capacity deferral against current evidence; expiry is inert. */
export declare function verifyCapacityDeferral(input: CapacityDeferralValidationInput): CapacityDeferralCheck;
export interface IssueCapacityDeferralInput {
    readonly snapshot: ManagedCheckpointSnapshot;
    readonly checkpointId: string;
    readonly callId: string;
    readonly bottleneckId: string;
    readonly laneId: string;
    readonly now?: number;
    readonly capacityEvidenceExpiresAt?: number;
    readonly releaseCondition?: string;
}
export type IssueCapacityDeferralResult = {
    readonly ok: true;
    readonly deferral: ManagedCapacityDeferral;
    readonly wake: false;
} | {
    readonly ok: false;
    readonly reason: string;
    readonly wake: false;
};
/** Create a Host-owned waiting disposition only when every D12 condition holds. */
export declare function issueCapacityDeferral(input: IssueCapacityDeferralInput): IssueCapacityDeferralResult;
export interface ManagedWorkerStartTarget {
    readonly laneId: string;
    readonly targetFingerprint: string;
}
/**
 * Resolve the single waiting or live lane a worker_start remedy must start:
 * the declared blocking lane together with its current fingerprint.
 */
export declare function managedWorkerStartTarget(snapshot: ManagedCheckpointSnapshot, bottleneck: Record<string, unknown> | undefined, deferral?: unknown): ManagedWorkerStartTarget | undefined;
export interface ManagedRemedyLineageInput {
    readonly record: CheckpointCloseRecord;
    readonly checkpointId: string;
    readonly observations: readonly CheckpointObservation[];
    readonly snapshot?: ManagedCheckpointSnapshot;
    readonly bottleneck?: {
        readonly id?: unknown;
        readonly action?: unknown;
        readonly owner?: unknown;
        readonly blockingLanes?: unknown;
        readonly targets?: unknown;
    };
    readonly state?: 'current' | 'stale' | 'unavailable' | 'inconsistent';
}
export interface ManagedRemedyLineageCheck {
    readonly ok: boolean;
    readonly reason?: string;
    readonly lineage?: ManagedRemedyLineage;
}
/**
 * Verify a membership-only refresh's remedy proof: the original declaration
 * was unchanged for the same action, an actual confirmed start carrying both
 * IDs happened after it, and the refreshed checkpoint call is newer still.
 */
export declare function validateManagedRemedyLineage(input: ManagedRemedyLineageInput): ManagedRemedyLineageCheck;
/** Resolve one Host-authenticated standalone assignment binding for either resolver. */
export interface ManagedStandaloneAssignmentBinding {
    readonly executionId: string;
    readonly scopeRevision: number;
    readonly rootSessionId: string;
    readonly originTurn: number;
    readonly checkpointId: string;
    readonly laneId: string;
    readonly owner: string;
    readonly scope: readonly string[];
    readonly mode: LaneMode;
    readonly fingerprint: string;
    readonly assignmentId: string;
    readonly root?: string;
    readonly generation: number;
    readonly tag?: string;
    readonly planKey?: string;
    readonly childId?: string;
    readonly confirmed?: boolean;
    readonly exited?: boolean;
}
export interface ManagedStandaloneContext {
    readonly executionId: string;
    readonly scopeRevision: number;
    readonly generation: number;
    readonly rootSessionId: string;
    readonly turn: number;
    readonly checkpointId: string;
    readonly currentFingerprint: string;
    readonly currentMode?: LaneMode;
    readonly currentOwner?: string;
    readonly currentScope?: readonly string[];
    readonly expectedPlanKey?: string;
    readonly expectedLaneId?: string;
    readonly expectedChildId?: string;
    readonly expectedRoot?: string;
    readonly exitedAssignments?: readonly string[];
}
export declare function resolveManagedStandaloneLane(input: {
    readonly binding: ManagedStandaloneAssignmentBinding;
    readonly tag: {
        readonly kind: 'plan' | 'checkpoint';
        readonly change?: string;
        readonly n?: number;
        readonly checkpointId?: string;
        readonly laneId?: string;
    };
    readonly context: ManagedStandaloneContext;
}): {
    readonly ok: true;
    readonly laneKey: string;
    readonly fingerprint: string;
    readonly mode: LaneMode;
    readonly scope: readonly string[];
    readonly owner: string;
    readonly root?: string;
    readonly assignmentId: string;
    readonly childId?: string;
    readonly planKey?: string;
} | {
    readonly ok: false;
    readonly reason: string;
};
/**
 * The planning rules the shipped checkpoint close enforces: at most one
 * runnable lead lane, no overlapping path scopes (a shared resource never
 * excuses overlapping writes), a stale checkpoint when a plan heading moved,
 * and one live assignment per runnable non-lead, non-resource-serial lane.
 */
export declare function checkpointLaneIssue(record: CheckpointCloseRecord, workspace: string, assignments: readonly LaneAssignment[], stored?: CheckpointCloseRecord, maxMessageChars?: number, managed?: ManagedCheckpointGateContext): string | undefined;
/**
 * Whether the plan holds independent work a worker must take: any runnable
 * lane whose owner is not the lead and that is not part of a shared-resource
 * serial group. One lane is enough.
 */
export declare function parallelPlan(record: CheckpointCloseRecord, _workspace: string): boolean;
/**
 * The runnable lanes without an assignment. When live assignments are supplied
 * they decide coverage by lane key and fingerprint; otherwise this is the raw
 * list a conformance check compares (no observations can cover it).
 */
export declare function missingWorkerLanes(record: CheckpointCloseRecord, workspace: string, later: readonly CheckpointObservation[], checkpointId: string, assignments?: readonly LaneAssignment[]): LanePlan[];
/**
 * The owned checkpoint rules beyond the tool's own validation: freshness, a
 * computed parallel plan needing a tagged worker, a `continue` remedy executed
 * after the checkpoint, and an aged bottleneck. Every call is judged against
 * the observations the host already recorded.
 */
export declare function checkpointCloseIssue(input: {
    readonly maxMessageChars?: number;
    readonly record: CheckpointCloseRecord | undefined;
    readonly checkpointId: string;
    readonly observations: readonly CheckpointObservation[];
    readonly bottleneckAge: number;
    /** False when the latest checkpoint is at or beyond the step interval. */
    readonly fresh?: boolean;
    /** The time of the successful checkpoint call; only later calls count. */
    readonly checkpointAt?: number;
    /** Whether any worker-start tool is visible; absent means visible. */
    readonly workerVisible?: boolean;
    /** Whether the parallel-action gate is enabled; absent means enabled. */
    readonly enforceParallel?: boolean;
    /** The workspace absolute/relative paths resolve against. */
    readonly workspace?: string;
    /** The validated tool arguments (unredacted), preferred over the record. */
    readonly checkpointArguments?: Readonly<Record<string, unknown>>;
    /** Observation order of the successful checkpoint, for exact later-call ordering. */
    readonly checkpointSeq?: number;
    /**
     * The session's live lane assignments. The host verifies the child handle and
     * removes the entry on exit; the close matches the lane key and the current
     * fingerprint, never a tag substring in an old observation.
     */
    readonly assignments?: readonly LaneAssignment[];
    /** Ordered late replies to pending questions, by event order. */
    readonly questionReplies?: readonly {
        readonly askCallId: string;
        readonly order: number;
        readonly questionIds?: readonly string[];
    }[];
    /**
     * Every observed answer event of the goal, including one the reply filter
     * removed, so a revocation can be ordered against the accepted answer rather
     * than only against the checkpoint result.
     */
    readonly answerOrders?: readonly {
        readonly askCallId: string;
        readonly order: number;
        /** The durable answer event sequence the receipt pins as `answerSeq`. */
        readonly seq?: number;
        readonly questionIds?: readonly string[];
    }[];
    /** Event order of the latest successful checkpoint result, for reply ordering. */
    readonly checkpointOrder?: number;
    /** Timed asks of the current goal whose result is still pending. */
    readonly pendingAsks?: readonly string[];
    /** The effective assumption policy; absent means unknown, so an assumption is not eligible. */
    readonly defaultOnPending?: boolean;
    /**
     * The goal supervisor's live re-check for one assumed ask. The full-identity
     * key resolves a clipped display id, and `legacy` is the saved record's
     * supported pre-v2 (version 1) marker; unknown versions need review evidence.
     */
    readonly assumptionActive?: (askCallId: string, askCallIdKey: string | undefined, legacy: boolean) => boolean;
    /**
     * The accepted-amendment journal's read state. An unreadable journal keeps a
     * dependent answered decision open even when the checkpoint carries the answer.
     */
    readonly amendmentJournalState?: 'ok' | 'missing' | 'unreadable';
    /** The current goal epoch; an assumed decision with a stale epoch does not pass. */
    readonly epoch?: CheckpointGoalEpoch;
    /**
     * Session event order of the last direct user message. An answered decision
     * written before that message was revoked and needs an amended checkpoint.
     */
    readonly lastDirectMessageSeq?: number;
    /**
     * Confirmed ask supersessions: a fresh re-ask the host authorized after its
     * settled call. A reply to the prior call is covered only by the decision of
     * the call it names here, never by another call that repeats the same id.
     */
    readonly reaskLinks?: readonly {
        readonly priorAskCallId: string;
        readonly askCallId: string;
    }[];
    /** Host-authenticated managed execution snapshot and close generation. */
    readonly managed?: ManagedCheckpointGateContext;
}): string | undefined;
/** The completion branch: applies only when the task list is fully checked. */
export declare function taskReviewCompletion(workspace: string, change: string, options?: ReviewUnitTextOptions): {
    readonly ok: boolean;
    readonly text?: string;
} | undefined;
/** Read the retro checkpoint record's own fields; a missing record defers to the step evidence. */
export declare function readCheckpointRecord(workspace: string, checkpointPath: string): CheckpointCloseRecord | undefined;
/** True when a receipt exists but cannot be read; an absent receipt is not unreadable. */
export declare function checkpointReceiptUnreadable(workspace: string, checkpointPath: string): boolean;
/** True when the record is a continue plan whose user_decision bottleneck still lacks a decision. */
export declare function checkpointUserDecisionPending(record: CheckpointCloseRecord): boolean;
/** The owned checkpoint remedy/age issue for a close, when a record exists. */
export declare function checkpointGateIssue(workspace: string, checkpointPath: string, observations: readonly CheckpointObservation[], bottleneckAge: number, options?: {
    readonly fresh?: boolean;
    readonly checkpointAt?: number;
    readonly workerVisible?: boolean;
    readonly enforceParallel?: boolean;
    readonly assignments?: readonly LaneAssignment[];
    readonly questionReplies?: readonly {
        readonly askCallId: string;
        readonly order: number;
        readonly questionIds?: readonly string[];
    }[];
    readonly answerOrders?: readonly {
        readonly askCallId: string;
        readonly order: number;
        readonly seq?: number;
        readonly questionIds?: readonly string[];
    }[];
    readonly checkpointOrder?: number;
    readonly defaultOnPending?: boolean;
    readonly epoch?: CheckpointGoalEpoch;
    readonly lastDirectMessageSeq?: number;
    readonly reaskLinks?: readonly {
        readonly priorAskCallId: string;
        readonly askCallId: string;
    }[];
    readonly managed?: ManagedCheckpointGateContext;
}): {
    readonly text: string;
} | undefined;
export {};
