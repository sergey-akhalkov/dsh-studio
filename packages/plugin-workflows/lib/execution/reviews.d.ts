import { type Definition, type Step } from '../definitions.js';
import { type GitRunner } from '../git.js';
import { type ReviewRecord } from '../review.js';
import { type FailureClass } from '../review-queue.js';
import { type ReviewLiveEntry, type ReviewSettledEntry } from '../review-status.js';
import { resolveTaskSection } from '../tasks.js';
import { type ChangeLeadAssignment, type ExecutionChild } from './contracts.js';
export interface ChangeLeadBinding {
    readonly assignment: ChangeLeadAssignment;
    /** Claimed generation; omitted uses the assignment's recorded generation. */
    readonly generation?: number;
    /** Set by an authenticated Host/manager read of the current registry state. */
    readonly authoritative?: boolean;
}
export interface TaskDocumentBaseline {
    /** Heading/task text with checkbox states normalized away. */
    readonly shapeDigest: string;
    /** Numbered task text and checkbox state identity. */
    readonly tickDigest: string;
    readonly checkedIds: readonly string[];
}
/** The plan text/heading identity, ignoring checkbox progress. */
export declare function planShapeDigest(markdown: string): string;
/** The numbered-task text and checkbox identity. */
export declare function taskTickDigest(markdown: string): string;
export declare function taskBaselineOf(markdown: string): TaskDocumentBaseline;
export interface DirectStartPermission {
    readonly definitionId: string;
    readonly confirmedBy: 'direct_user';
    readonly direct: true;
}
export type ManagedReviewPermission = {
    readonly ok: true;
} | {
    readonly ok: false;
    readonly code: 'OWNER_DECISION_REQUIRED';
    readonly reason: string;
};
/** Apply the existing definition start-permission rules without asking a question. */
export declare function reviewStartPermission(definition: Definition, confirmation?: DirectStartPermission): ManagedReviewPermission;
export interface ManagedReviewStartRequest {
    readonly explicit: true;
    readonly action: 'start';
    readonly definitionId: string;
    readonly change: string;
    /** Section selector value accepted by the existing start tool. */
    readonly section?: string;
    /** Task id or text accepted by the existing start tool. */
    readonly task?: string;
    readonly unitKey: string;
    readonly command: string;
    /** Verified checkout the owning start context must be bound to. */
    readonly reviewWorkspace: string;
    readonly covered?: readonly string[];
    readonly digest?: string;
    readonly scopeDigest?: string;
    readonly handoffIds?: readonly string[];
}
export type ManagedReviewStartOutcome = {
    readonly kind: 'started';
    readonly runId?: string;
} | {
    readonly kind: 'duplicate';
    readonly runId?: string;
} | {
    readonly kind: 'blocked';
    readonly code: 'OWNER_DECISION_REQUIRED';
    readonly reason: string;
} | {
    readonly kind: 'rejected';
    readonly reason: string;
};
export interface ManagedReviewTarget {
    readonly definition: Definition;
    readonly change: string;
    /** Section selector/key for a section-scope task review. */
    readonly section?: string;
    /** Task id (or task text) for a per-task review. */
    readonly taskId?: string;
    readonly unitKey?: string;
    readonly covered?: readonly string[];
    readonly label?: string;
    readonly digest?: string;
    readonly scopeDigest?: string;
    readonly conflictAt?: {
        readonly baseHead: string;
        readonly branchHead: string;
    };
    /** Verified checkout for this unit; defaults to the submission workspace. */
    readonly reviewWorkspace?: string;
    /** Handoff records backing a reconciled sibling review. */
    readonly handoffIds?: readonly string[];
}
export interface ManualReviewStartObservation {
    readonly runId: string;
    readonly change: string;
    readonly definitionId: string;
    readonly unitKey: string;
    readonly digest?: string;
    readonly scopeDigest?: string;
    readonly status: 'live' | 'waiting' | 'starting' | 'running' | 'interrupted' | 'settled';
    readonly verdict?: 'PASS' | 'FINDINGS' | 'ERROR';
}
export interface ManagedReviewSubmission {
    readonly target: ManagedReviewTarget;
    readonly status: 'started' | 'duplicate' | 'live' | 'settled' | 'blocked' | 'refused' | 'failed';
    readonly unitKey?: string;
    readonly request?: ManagedReviewStartRequest;
    readonly runId?: string;
    readonly verdict?: 'PASS' | 'FINDINGS' | 'ERROR';
    readonly code?: 'OWNER_DECISION_REQUIRED';
    readonly reason?: string;
    readonly failureClass?: FailureClass;
    readonly retryable?: boolean;
    readonly retryAfterMs?: number;
    readonly handoffIds?: readonly string[];
}
export interface ManagedReviewStartInput {
    readonly workspace: string;
    readonly targets: readonly ManagedReviewTarget[];
    /** When supplied, every start is scoped to this authenticated Change Lead binding. */
    readonly changeLead?: ChangeLeadBinding;
    /** The workspace's live and waiting reviews. */
    readonly live?: readonly ReviewLiveEntry[];
    /** The current settled reviews, retained for coverage identity only. */
    readonly settled?: readonly ReviewSettledEntry[];
    /** Manual starts observed outside the live feed (e.g. interrupted runs). */
    readonly manualStarts?: readonly ManualReviewStartObservation[];
    /** Host-authenticated direct confirmations for high-risk definitions. */
    readonly confirmations?: readonly DirectStartPermission[];
    readonly start: (request: ManagedReviewStartRequest) => Promise<ManagedReviewStartOutcome>;
}
/**
 * Submit scoped explicit named starts for the given managed units. Every
 * eligible request is handed to the host starter before any result is awaited;
 * passive review autostart is irrelevant because each request is explicit. The
 * helper never retries a provider start itself: transient classification and
 * the bounded retry budget remain owned by the existing review queue.
 */
export declare function submitManagedReviewStarts(input: ManagedReviewStartInput): Promise<ManagedReviewSubmission[]>;
export interface ManagedFindingsRoute {
    readonly routeKey: string;
    readonly change: string;
    readonly definitionId: string;
    readonly unitKey: string;
    readonly sectionKey?: string;
    readonly taskId?: string;
    readonly settledRunId: string;
    readonly findingsDigest: string;
    readonly findings: readonly {
        readonly severity: string;
        readonly class?: string;
        readonly title: string;
    }[];
    readonly accountableOwner: string;
    readonly status: 'correction_assigned';
    readonly baseline: TaskDocumentBaseline;
    readonly routedAt: number;
}
export declare function reviewFindingsDigest(record: ReviewRecord, runId: string): string;
export declare function verifyHandoffContentPreserved(workspace: string, handoff: Pick<SiblingHandoffRecord, 'handoffId' | 'implementationRevision' | 'changedPaths'>, targetRevision: string, runGit: GitRunner, signal?: AbortSignal): Promise<{
    readonly ok: true;
} | {
    readonly ok: false;
    readonly reason: string;
}>;
export interface ManagedFindingsInput {
    readonly workspace: string;
    readonly change: string;
    readonly definition: Definition;
    readonly record: ReviewRecord;
    readonly accountableOwner: string;
    readonly changeLead?: ChangeLeadBinding;
    /** The verified handoff worktree the task review actually read, when available. */
    readonly reviewWorkspace?: string;
    readonly now?: number;
}
export type ManagedFindingsRouteResult = {
    readonly ok: true;
    readonly route: ManagedFindingsRoute;
} | {
    readonly ok: false;
    readonly reason: string;
};
/**
 * Route one settled FINDINGS verdict back to its accountable owner. Replaying
 * the same settled run/unit/findings returns the same route and creates no new
 * obligation or approval.
 */
export declare function routeManagedFindings(input: ManagedFindingsInput): Promise<ManagedFindingsRouteResult>;
export interface CorrectionHandoffProof {
    readonly change: string;
    readonly unitKey: string;
    readonly settledRunId: string;
    readonly findingsDigest: string;
    readonly worktree: string;
    readonly branch: string;
    readonly baseRevision: string;
    readonly correctedRevision: string;
    readonly changedPaths: readonly string[];
    readonly checks: readonly {
        readonly command: string;
        readonly passed: boolean;
        readonly result?: string;
    }[];
    readonly leadSessionId: string;
    readonly verifiedByLead: boolean;
    readonly workerExited: boolean;
    readonly writingOwnershipResolved: boolean;
}
export interface CodeOnlyCorrectionInput {
    readonly workspace: string;
    readonly change: string;
    readonly definition: Definition;
    readonly record: ReviewRecord;
    readonly handoff: CorrectionHandoffProof;
    readonly leadSessionId: string;
    /** Identities of writers still holding a root/lane; any match blocks the fix. */
    readonly liveOwners?: readonly string[];
    readonly runGit?: GitRunner;
    readonly signal?: AbortSignal;
}
export type CodeOnlyCorrectionVerdict = {
    readonly ok: true;
    readonly unitKey: string;
    readonly sectionKey?: string;
    readonly taskId: string;
    readonly recordId: string;
    readonly correctedDigest: string;
    readonly correctedTree: string;
    readonly reviewedTree: string;
    readonly reviewedRevision: string;
    readonly specDigest: string;
    readonly changedPaths: readonly string[];
    readonly baseline: TaskDocumentBaseline;
    readonly step: Step;
    readonly resolvedSection?: ReturnType<typeof resolveTaskSection>;
} | {
    readonly ok: false;
    readonly code: string;
    readonly reason: string;
};
/**
 * Validate one code-only correction against a settled FINDINGS run. The fix
 * must be committed in the owning checkout, change only affected code inside
 * the unit's owned paths, pass targeted lead-observed checks, leave task text
 * and ticks unchanged, and be tied to the settled run and findings digest.
 */
export declare function verifyCodeOnlyCorrection(input: CodeOnlyCorrectionInput): Promise<CodeOnlyCorrectionVerdict>;
export interface SubmitCodeOnlyCorrectionInput extends CodeOnlyCorrectionInput {
    readonly live?: readonly ReviewLiveEntry[];
    readonly settled?: readonly ReviewSettledEntry[];
    readonly manualStarts?: readonly ManualReviewStartObservation[];
    readonly confirmations?: readonly DirectStartPermission[];
    /** The workspace the start callback runs in; defaults to the correction checkout. */
    readonly stateWorkspace?: string;
    readonly now?: number;
    readonly start: (request: ManagedReviewStartRequest) => Promise<ManagedReviewStartOutcome>;
}
export type SubmitCodeOnlyCorrectionResult = {
    readonly status: 'started';
    readonly key: string;
    readonly correctedDigest: string;
    readonly request: ManagedReviewStartRequest;
    readonly runId?: string;
} | {
    readonly status: 'already_started' | 'duplicate_manual' | 'duplicate' | 'already_live' | 'published' | 'already_interrupted';
    readonly key: string;
    readonly correctedDigest: string;
    readonly runId?: string;
    readonly verdict?: 'PASS' | 'FINDINGS' | 'ERROR';
} | {
    readonly status: 'blocked';
    readonly code: 'OWNER_DECISION_REQUIRED';
    readonly reason: string;
} | {
    readonly status: 'ineligible';
    readonly code: string;
    readonly reason: string;
} | {
    readonly status: 'failed';
    readonly key: string;
    readonly correctedDigest: string;
    readonly reason: string;
    readonly retryable: boolean;
    readonly failureClass?: FailureClass;
};
/**
 * Submit exactly one explicit named correction round for a settled FINDINGS
 * run/unit/corrected content digest. Intent is persisted before the start call;
 * replayed or restarted calls reconcile live, interrupted, manual and published
 * rounds before ever starting again.
 */
export declare function submitCodeOnlyCorrection(input: SubmitCodeOnlyCorrectionInput): Promise<SubmitCodeOnlyCorrectionResult>;
/** Stable lane-handoff key for one execution child of a plan lane. */
export declare function childHandoffKey(parentPlanKey: string, child: Pick<ExecutionChild, 'childId'> | string): string | undefined;
export interface ChildHandoffWriteResult {
    readonly ok: boolean;
    readonly key?: string;
    readonly reason?: string;
}
/** Persist one execution child's dispatch under its stable child-specific key. */
export declare function recordChildLaneDispatch(workspace: string, change: string, parentPlanKey: string, child: Pick<ExecutionChild, 'childId'> | string): Promise<ChildHandoffWriteResult>;
/** Persist one execution child's delivered head under its stable key. */
export declare function recordChildLaneDelivery(workspace: string, change: string, parentPlanKey: string, child: Pick<ExecutionChild, 'childId'> | string, head: string): Promise<ChildHandoffWriteResult>;
export interface HandoffCheck {
    readonly command: string;
    readonly passed: boolean;
    readonly result?: string;
    /** The handed-off revision the Host bound this check observation to. */
    readonly revision?: string;
    /** True only when the Host itself observed this command's result at the revision. */
    readonly observedByHost?: boolean;
}
export interface WorkerHandoffReport {
    readonly laneId: string;
    readonly planKey: string;
    readonly change: string;
    readonly childId?: string;
    readonly sectionKey?: string;
    readonly owner: string;
    readonly worktree: string;
    readonly branch: string;
    readonly baseRevision: string;
    readonly implementationRevision: string;
    readonly completedTaskIds: readonly string[];
    readonly changedPaths: readonly string[];
    readonly checks: readonly HandoffCheck[];
    readonly planFingerprint?: string;
    readonly relinquished: boolean;
}
export interface HandoffLiveOwner {
    readonly root?: string;
    readonly laneId?: string;
    readonly laneKey?: string;
    readonly childId?: string;
    readonly owner?: string;
}
export interface SiblingHandoffRecord {
    readonly handoffId: string;
    readonly change: string;
    readonly planKey: string;
    readonly laneId: string;
    readonly childId?: string;
    readonly laneKey: string;
    readonly sectionKey: string;
    readonly owner: string;
    readonly leadSessionId: string;
    /** Logical assignment that accepted the handoff, across physical generations. */
    readonly leadAssignmentId?: string;
    readonly leadGeneration?: number;
    readonly worktree: string;
    readonly canonicalRoot: string;
    readonly branch: string;
    readonly baseRevision: string;
    readonly implementationRevision: string;
    readonly tickRevision?: string;
    readonly completedTaskIds: readonly string[];
    readonly checkedTaskIds?: readonly string[];
    readonly planShapeDigest: string;
    readonly tickDigest: string;
    readonly changedPaths: readonly string[];
    readonly checks: readonly HandoffCheck[];
    readonly status: 'active' | 'released';
    readonly createdAt: number;
    readonly updatedAt: number;
    readonly releasedAt?: number;
}
export declare function readSiblingHandoff(workspace: string, handoffId: string): Promise<SiblingHandoffRecord | undefined>;
export declare function listSiblingHandoffs(workspace: string, change: string): Promise<readonly SiblingHandoffRecord[]>;
export declare function readSiblingHandoffs(workspace: string, change: string): Promise<{
    readonly ok: true;
    readonly handoffs: readonly SiblingHandoffRecord[];
} | {
    readonly ok: false;
    readonly reason: string;
}>;
export type SiblingHandoffResult = {
    readonly ok: true;
    readonly handoff: SiblingHandoffRecord;
} | {
    readonly ok: false;
    readonly code: string;
    readonly reason: string;
    readonly handoff?: SiblingHandoffRecord;
};
export interface BeginSiblingHandoffInput {
    readonly workspace: string;
    readonly report: WorkerHandoffReport;
    readonly leadSessionId: string;
    readonly changeLead?: ChangeLeadBinding;
    readonly liveOwners?: readonly HandoffLiveOwner[];
    readonly runGit?: GitRunner;
    readonly signal?: AbortSignal;
    readonly now?: number;
}
/**
 * Verify a worker's handoff report against Git and the current plan, then
 * acquire an exclusive lead-owned reservation on the sibling root. Any active
 * writer reservation, dirty checkout, mismatched revision or conflicting plan
 * refuses the handoff.
 */
export declare function beginSiblingHandoff(input: BeginSiblingHandoffInput): Promise<SiblingHandoffResult>;
export interface LeadTickInput {
    readonly workspace: string;
    readonly handoffId: string;
    readonly leadSessionId: string;
    readonly changeLead?: ChangeLeadBinding;
    readonly taskIds?: readonly string[];
    readonly liveOwners?: readonly HandoffLiveOwner[];
    readonly runGit?: GitRunner;
    readonly signal?: AbortSignal;
    readonly now?: number;
}
export type LeadTickResult = {
    readonly ok: true;
    readonly revision: string;
    readonly taskIds: readonly string[];
    readonly handoff: SiblingHandoffRecord;
} | {
    readonly ok: false;
    readonly code: string;
    readonly reason: string;
};
/**
 * Apply the lead's checkbox ticks in the exclusively handed-off sibling. Writes
 * for one change serialize across worktrees; only the recorded lead session
 * may tick, and only the handoff's completed tasks.
 */
export declare function applyLeadTick(input: LeadTickInput): Promise<LeadTickResult>;
export interface ReleaseSiblingHandoffInput {
    readonly workspace: string;
    readonly handoffId: string;
    readonly leadSessionId: string;
    readonly changeLead?: ChangeLeadBinding;
    readonly now?: number;
}
export declare function releaseSiblingHandoff(input: ReleaseSiblingHandoffInput): Promise<{
    readonly ok: true;
    readonly handoff: SiblingHandoffRecord;
} | {
    readonly ok: false;
    readonly code: string;
    readonly reason: string;
}>;
export interface HandoffReviewUnit {
    readonly change: string;
    readonly definitionId: string;
    readonly unitKey: string;
    readonly sectionKey: string;
    readonly selector: string;
    readonly covered: readonly string[];
    readonly command: string;
    readonly reviewWorkspace: string;
    readonly handoffIds: readonly string[];
    readonly tickRevisions: readonly string[];
}
export interface ResolveHandoffReviewInput {
    readonly workspace: string;
    readonly handoffIds: readonly string[];
    readonly leadSessionId: string;
    readonly definition: Definition;
    readonly change: string;
    readonly changeLead?: ChangeLeadBinding;
    /** The one verified checkout containing every reconciled child subset. */
    readonly reviewWorkspace?: string;
    readonly liveOwners?: readonly HandoffLiveOwner[];
    readonly runGit?: GitRunner;
    readonly signal?: AbortSignal;
}
export type ResolveHandoffReviewResult = {
    readonly ok: true;
    readonly unit: HandoffReviewUnit;
} | {
    readonly ok: false;
    readonly code: string;
    readonly reason: string;
};
/**
 * Validate the handed-off sibling(s) as the review input: local lead ticks,
 * unchanged plan text, present implementation revisions, exclusive ownership
 * and — for multiple children of one section — one reconciled review checkout
 * and one current section unit.
 */
export declare function resolveHandoffReviewUnit(input: ResolveHandoffReviewInput): Promise<ResolveHandoffReviewResult>;
/** Accept a verified worker handoff for the accountable physical lead session. */
export declare function acceptChangeLeadHandoff(input: Omit<BeginSiblingHandoffInput, 'changeLead' | 'leadSessionId'> & {
    readonly changeLead: ChangeLeadBinding;
}): Promise<SiblingHandoffResult>;
/** Apply lead-exclusive task ticks through the accountable Change Lead binding. */
export declare function applyChangeLeadTick(input: Omit<LeadTickInput, 'changeLead' | 'leadSessionId'> & {
    readonly changeLead: ChangeLeadBinding;
}): Promise<LeadTickResult>;
export interface AssembleChangeLeadLanesInput {
    readonly workspace: string;
    readonly change: string;
    readonly changeLead: ChangeLeadBinding;
    readonly runGit?: GitRunner;
    readonly signal?: AbortSignal;
}
export type AssembleChangeLeadLanesResult = {
    readonly ok: true;
    readonly head: string;
    readonly included: readonly {
        readonly handoffId: string;
        readonly laneKey: string;
        readonly revision: string;
    }[];
} | {
    readonly ok: false;
    readonly code: string;
    readonly reason: string;
    readonly handoffId?: string;
};
/**
 * Assemble delivered sibling lane heads into the canonical change branch. A
 * merge conflict is aborted and returned to the accountable lead; delivered
 * lane heads are recorded for the existing readiness evaluator.
 */
export declare function assembleChangeLeadLanes(input: AssembleChangeLeadLanesInput): Promise<AssembleChangeLeadLanesResult>;
export type ChangeLeadExitReadinessResult = {
    readonly ok: true;
    readonly head: string;
} | {
    readonly ok: false;
    readonly code: string;
    readonly reason: string;
    readonly remedy?: string;
};
/**
 * Reuse the existing integration readiness evaluator before a Change Lead
 * starts the exit integration review. Every active handoff needs a confirmed
 * lead tick and an ancestry path into the assembled canonical branch.
 */
export declare function verifyChangeLeadExitReadiness(input: {
    readonly workspace: string;
    readonly change: string;
    readonly changeLead: ChangeLeadBinding;
    readonly branch?: string;
    readonly live?: readonly ReviewLiveEntry[];
    readonly settled?: readonly ReviewSettledEntry[];
    readonly runGit?: GitRunner;
    readonly signal?: AbortSignal;
}): Promise<ChangeLeadExitReadinessResult>;
export type ArchivedChangeLeadCandidateResult = {
    readonly ok: true;
    readonly change: string;
    readonly archivedHead: string;
    readonly archivedPath: string;
    readonly canonicalWorkspace: string;
    readonly readyForMergeReport: true;
} | {
    readonly ok: false;
    readonly code: string;
    readonly reason: string;
};
/**
 * Verify the lead's archived candidate before reporting merge readiness: the
 * standard archive transition preserves the reviewed implementation, portable
 * approvals and synchronized main specs, and the canonical workspace keeps the
 * workspace-local integration PASS evidence.
 */
export declare function verifyArchivedChangeLeadCandidate(input: {
    readonly workspace: string;
    readonly change: string;
    readonly changeLead: ChangeLeadBinding;
    /** Expected actual reviewed revision; omitted to read it from the record. */
    readonly reviewedHead?: string;
    readonly archivedHead: string;
    readonly baseHead?: string;
    readonly baseRef?: string;
    readonly runGit?: GitRunner;
    readonly signal?: AbortSignal;
}): Promise<ArchivedChangeLeadCandidateResult>;
