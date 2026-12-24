import type { CommandRunner } from './command.js';
/**
 * The run state under the automation checkout's git-ignored `.dsh/backlog/`:
 * one lease per job, the checkout lock, presentations, approvals, identities,
 * claims, publications, the durable journal, issue dispatches, and run reports.
 * Every write is atomic; a lease, dispatch, or lock that expired is recovered,
 * while persisted records are never silently reset.
 *
 * A record's stable owner is the (job, runId) pair; every acquisition mints a
 * fresh `attempt` beside it, so a late release or renewal of an earlier attempt
 * never touches the record a newer acquisition installed.
 */
/** State directory of one checkout. */
export declare function stateDirectory(root: string): string;
/** Create the state directory and a self-ignoring `.dsh` marker; returns its path. */
export declare function ensureStateDirectory(root: string): Promise<string>;
/**
 * Compare-and-set one JSON state file under its exclusive state lock. The
 * expected value's own fields must equal the stored document (passing
 * `{ owner, attempt }` checks just that token; `undefined` requires absence).
 * Writes atomically only on a match and reports whether it wrote.
 */
export declare function compareAndSwapJsonFile<T>(file: string, expected: unknown, next: T): Promise<boolean>;
/** Write one state file atomically (temp file + rename). */
export declare function writeJsonFile(file: string, value: unknown): Promise<void>;
/**
 * Run one read-check-write state operation exclusively. The guard file is
 * created with `wx`, so two runs can never both recover the same lease or
 * checkout lock. Recovering a stale guard is itself exclusive through a
 * recovery guard, and it re-checks the exact instance it removes; the release
 * removes only the guard instance this operation created. A long operation
 * passes a longer stale bound so its live guard is never recovered as dead.
 */
export declare function withStateLock<T>(file: string, action: () => Promise<T>, options?: {
    readonly staleMs?: number;
    readonly waitMs?: number;
}): Promise<T>;
/** The ownership pair one fact or record belongs to. */
export interface Owner {
    readonly job: string;
    readonly runId: string;
}
export interface LeaseRecord {
    readonly job: string;
    readonly runId: string;
    readonly checkout: string;
    /** Minted on every acquisition; a release names the exact attempt it owns. */
    readonly attempt: string;
    readonly acquiredAt: number;
    readonly expiresAt: number;
}
export interface LeaseState {
    readonly active: boolean;
    readonly lease: LeaseRecord;
}
/** The lease path of one job. */
export declare function leaseFile(root: string, job: string): string;
/**
 * Acquire or refresh one job lease; a live lease of another run is refused. An
 * expired lease is never replaced before its full identity is journaled and its
 * expiration is reconciled, so a dead run's unfinished claims are checked first.
 */
export declare function acquireLease(input: {
    readonly root: string;
    readonly job: string;
    readonly runId: string;
    readonly ttlMs: number;
    readonly now?: () => number;
}): Promise<{
    readonly acquired: boolean;
    readonly lease: LeaseRecord;
    /** Set when the expired previous attempt still waits for reconciliation. */
    readonly expired?: boolean;
}>;
/**
 * Release one job lease when this exact attempt owns it. An expired lease is
 * released only after its expiration was reconciled, so a late release never
 * drops the unfinished work its identity records.
 */
export declare function releaseLease(root: string, job: string, runId: string, attempt: string, now?: () => number): Promise<boolean>;
/** Read a job lease and whether it is still live. */
export declare function readLease(root: string, job: string, now?: () => number): Promise<LeaseState | undefined>;
export interface LockRecord {
    readonly job: string;
    readonly runId: string;
    readonly checkout: string;
    /** Minted on every acquisition; a renewal or release names the exact attempt. */
    readonly attempt: string;
    readonly acquiredAt: number;
    readonly expiresAt: number;
    readonly pid: number;
}
/** The one checkout lock file. */
export declare function checkoutLockFile(root: string): string;
/** The current checkout lock record, when one exists; a corrupt record reads as absent. */
export declare function readCheckoutLock(root: string): Promise<LockRecord | undefined>;
export interface LockRequest {
    readonly root: string;
    readonly job: string;
    readonly runId: string;
    readonly git: CommandRunner;
    readonly ttlMs: number;
    readonly waitMs: number;
    readonly pollMs?: number;
    readonly expectedBranch?: string;
    /** The revision the caller selected; a checkout another session moved is refused. */
    readonly expectedRevision?: string;
    readonly now?: () => number;
    readonly sleep?: (ms: number) => Promise<void>;
    readonly signal?: AbortSignal;
}
export type LockResult = {
    readonly acquired: true;
    readonly branch: string;
    readonly revision?: string;
    readonly lock: LockRecord;
} | {
    readonly acquired: false;
    readonly reason: 'busy';
    readonly holder?: LockRecord;
} | {
    readonly acquired: false;
    readonly reason: 'branch';
    readonly expected: string;
    readonly branch: string;
} | {
    readonly acquired: false;
    readonly reason: 'revision';
    readonly expected: string;
    readonly revision: string;
};
/**
 * Acquire the one checkout lock, then read the branch it protects. A waiting
 * caller polls until its window ends; a branch mismatch releases the lock
 * instead of letting a job write on the wrong branch. The lock is advisory: it
 * covers HEAD and index work, and lane worktrees never take it.
 */
export declare function acquireCheckoutLock(request: LockRequest): Promise<LockResult>;
/**
 * Extend a held checkout lock. False when the record is missing, belongs to
 * another (job, runId, attempt), or already expired: only a new acquisition
 * may grant an expired lock, never a renewal.
 */
export declare function renewCheckoutLock(root: string, runId: string, job: string, attempt: string, ttlMs: number, now?: () => number): Promise<boolean>;
/**
 * Release the checkout lock when this exact attempt owns it. A late release
 * from an earlier attempt never removes the record a newer attempt installed.
 */
export declare function releaseCheckoutLock(root: string, runId: string, job: string, attempt: string): Promise<boolean>;
/**
 * Renew a held checkout lock until the protected operation ends. A run that
 * lost the lock stops renewing, and a cancelled run stops at once; the timer
 * never keeps the process alive, so a crashed owner still leaves an expiring
 * lock.
 */
export declare function holdCheckoutLock(root: string, runId: string, job: string, attempt: string, ttlMs: number, now?: () => number, signal?: AbortSignal): () => void;
/** Run one HEAD/index action while holding the checkout lock and always release it. */
export declare function withCheckoutLock<T>(request: LockRequest, action: (branch: string, lock: LockRecord) => Promise<T>): Promise<{
    readonly acquired: true;
    readonly value: T;
} | {
    readonly acquired: false;
    readonly reason: 'busy';
    readonly holder?: LockRecord;
} | {
    readonly acquired: false;
    readonly reason: 'branch';
    readonly expected: string;
    readonly branch: string;
} | {
    readonly acquired: false;
    readonly reason: 'revision';
    readonly expected: string;
    readonly revision: string;
    /** Absent: the mismatch released the lock before any action ran. */
    readonly holder?: LockRecord;
}>;
/** What one run's lock verification found. */
export type LockOwnership = {
    readonly owned: true;
    readonly lock: LockRecord;
    readonly branch?: string;
    readonly revision?: string;
} | {
    readonly owned: false;
    readonly reason: 'missing' | 'foreign' | 'expired' | 'branch' | 'revision';
    readonly holder?: LockRecord;
    readonly expected?: string;
    readonly actual?: string;
};
export interface LockVerifyRequest {
    readonly root: string;
    /** The checkout whose branch and revision are checked; defaults to the root. */
    readonly checkout?: string;
    readonly runId: string;
    /** The job that acquired the lock; omitted, the run id alone names the owner. */
    readonly job?: string;
    /** The attempt this caller acquired; omitted, any live attempt of the run owns it. */
    readonly attempt?: string;
    readonly git: CommandRunner;
    readonly expectedBranch?: string;
    readonly expectedRevision?: string;
    /** A clock read again after the slow HEAD read. */
    readonly now?: () => number;
    readonly signal?: AbortSignal;
}
/**
 * Verify a run still owns the checkout lock before a dependent operation, and
 * optionally that HEAD is on the branch and revision it selected. A run that
 * lost the lock stops before it changes the checkout or publishes its result.
 */
export declare function verifyCheckoutLock(request: LockVerifyRequest): Promise<LockOwnership>;
export interface PresentationRecord {
    readonly headSha: string;
    readonly presentedAt: string;
    readonly commentId?: number;
}
/** Store the head a monitor presented to the owner. */
export declare function writePresentation(root: string, pullRequest: number, record: PresentationRecord): Promise<void>;
export declare function readPresentation(root: string, pullRequest: number): Promise<PresentationRecord | undefined>;
export interface ApprovalRecord {
    /** The GitHub review id: the REST API numbers it, the CLI may report a string. */
    readonly reviewId: number | string;
    /** The GraphQL review node id of the same review, when both are known. */
    readonly nodeId?: string;
    readonly commitSha: string;
    readonly approvedAt: string;
}
/** Store the owner's accepted review for one pull request. */
export declare function writeApproval(root: string, pullRequest: number, record: ApprovalRecord): Promise<void>;
export declare function readApproval(root: string, pullRequest: number): Promise<ApprovalRecord | undefined>;
/** The archive commit a monitor recorded for an implementation pull request. */
export interface ArchiveRecord {
    readonly change: string;
    readonly pullRequest: number;
    /** The owner-approved pre-archive head the archive commit was made on. */
    readonly h1: string;
    /** The archive commit the owner reviews before the merge; a base merge never rewrites it. */
    readonly h2: string;
    /** Legacy recorded successor; `h2` is the only archive head a merge may accept. */
    readonly branchHead?: string;
    readonly archivedAt: string;
    /** The owner's standing H1 review identity retained across the archive cycle. */
    readonly reviewId?: number | string;
    /** The H1 adoption receipt digest retained across the archive cycle. */
    readonly digest?: string;
    /** Set once owner feedback interrupts the archive cycle; only restoration clears it. */
    readonly interruptedAt?: string;
    readonly interruption?: string;
    /** Set once the monitor verified the archive-only H1 successor and its plan receipt. */
    readonly verified?: true;
    readonly planDigest?: string;
    readonly archivePath?: string;
}
/** The per-pull-request monitor record: processed reviews and one escalation. */
export interface MonitorRecord {
    /** Owner reviews already handled; a review is never processed twice. */
    readonly processedReviews?: readonly (number | string)[];
    /** Legacy single-escalation timestamp; conflict evidence is keyed by conflictEscalation. */
    readonly escalatedAt?: string;
    /** The conflict pair whose escalation was sent; untouched by CI result changes. */
    readonly conflictEscalation?: {
        readonly baseHead: string;
        readonly branchHead: string;
    };
    /** When the repeated check-failure notification was sent; cleared on green recovery. */
    readonly checkNotificationAt?: string;
    /** When the owner-review stall notification was sent; cleared by a new presentation. */
    readonly stallEscalatedAt?: string;
    /** Consecutive red or failed observations behind the repeated-failure escalation. */
    readonly failures?: number;
    /** The newest owner remark already handled; an older remark never re-triggers. */
    readonly remarksProcessedAt?: string;
    /** Processed owner remark revisions by GitHub event identity. */
    readonly processedRemarks?: Readonly<Record<string, string>>;
    /** The check attempt identity of the last counted failed attempt. */
    readonly failureKey?: string;
    /** When a tracked pull request was confirmed merged by reconciliation. */
    readonly mergedAt?: string;
    /** When a tracked pull request was confirmed closed without merging. */
    readonly closedAt?: string;
    /** Issue transitions completed for a tracked merged pull request. */
    readonly completedIssueTransitions?: readonly number[];
    /** The archive commit state of an implementation pull request. */
    readonly archive?: ArchiveRecord;
    /** When the merge itself was confirmed; issue label transitions settle separately. */
    readonly mergeConfirmedAt?: string;
    readonly mergeSha?: string;
}
export declare function readMonitorRecord(root: string, pullRequest: number): Promise<MonitorRecord | undefined>;
export declare function writeMonitorRecord(root: string, pullRequest: number, record: MonitorRecord): Promise<void>;
/** All tracked per-pull-request monitor records, ordered by pull request number. */
export declare function listMonitorRecords(root: string): Promise<readonly {
    readonly pullRequest: number;
    readonly record: MonitorRecord;
}[]>;
export interface IdentityRecord {
    readonly appLogin: string;
    readonly appAccountId?: number | string;
    readonly ownerLogin: string;
    readonly monitorLogin: string;
}
/**
 * The approved issues one proposal run selected. `open` only accepts issue
 * numbers this record names, so a selection that excluded an issue cannot be
 * bypassed by passing that issue to `open`.
 */
export interface SelectionRecord {
    readonly runId: string;
    readonly candidates: readonly number[];
    /** Explicit owner-request stage per issue, recorded with the selection. */
    readonly requests?: Readonly<Record<string, string>>;
}
/** The one selection record; the checkout lock serializes proposal runs. */
export declare function selectionFile(root: string): string;
export declare function readSelection(root: string): Promise<SelectionRecord | undefined>;
export declare function writeSelection(root: string, record: SelectionRecord): Promise<void>;
/**
 * The pull-request create one proposal run journaled but has not confirmed yet.
 * It is written before the create and cleared after the read-back, so a retry
 * resolves the same pull request instead of creating a second one.
 */
export interface PendingProposalPublication {
    readonly change: string;
    readonly branch: string;
    readonly issues: readonly number[];
    /** The journal before the create, so the retry counts the publication once. */
    readonly usedBefore: readonly number[];
    readonly publishedBefore: number;
    readonly startedAt: number;
}
/** What one proposal run has already published; the registry cap is per run. */
export interface ProposalRunRecord {
    readonly runId: string;
    /** Every issue a proposal pull request of this run already named. */
    readonly used: readonly number[];
    /** Proposal pull requests this run already opened. */
    readonly published: number;
    /** An unfinished publication of this run, resolved by the next `open`. */
    readonly pending?: PendingProposalPublication;
}
/**
 * The cap record of one run. A later run's selection and the one selection
 * file never erase it, so a repeated select or open still answers to what this
 * run already published.
 */
export declare function proposalRunFile(root: string, runId: string): string;
export declare function readProposalRun(root: string, runId: string): Promise<ProposalRunRecord | undefined>;
export declare function writeProposalRun(root: string, record: ProposalRunRecord): Promise<void>;
/** Store the identities the approval filter and read-back compare. */
export declare function writeIdentity(root: string, record: IdentityRecord): Promise<void>;
export declare function readIdentity(root: string): Promise<IdentityRecord | undefined>;
export interface BatchRecord {
    readonly id: string;
    readonly runId: string;
    readonly changes: readonly string[];
    readonly lanes: readonly string[];
    readonly startedAt: string;
    readonly updatedAt: string;
}
/** The scheduled tasks one main checkout owns, keyed by registry job id. */
export interface TaskBinding {
    readonly checkout: string;
    /** The main checkout whose registry and evidence the scheduled jobs are bound to. */
    readonly mainRoot?: string;
    readonly jobs: Readonly<Record<string, string>>;
}
/** The persisted task binding of the main checkout that ran bootstrap or sync. */
export declare function taskBindingFile(root: string): string;
export declare function readTaskBinding(root: string): Promise<TaskBinding | undefined>;
export declare function writeTaskBinding(root: string, binding: TaskBinding): Promise<void>;
/** Store one batch journal entry. */
export declare function writeBatch(root: string, record: BatchRecord): Promise<void>;
export declare function readBatch(root: string, id: string): Promise<BatchRecord | undefined>;
export interface ClaimRecord {
    readonly change: string;
    readonly ref: string;
    readonly sha: string;
    readonly runId: string;
    /** Minted on every claim grant; a takeover installs a new attempt. */
    readonly attempt: string;
    readonly acquiredAt: number;
    readonly expiresAt: number;
    /** The lease duration renewed while the owner still holds the claim. */
    readonly ttlMs?: number;
    /** Set after the GitHub Create Reference response was read back. */
    readonly refSha?: string;
}
/** Record a claim before its Create Reference call. */
export declare function writeClaimRecord(root: string, record: ClaimRecord): Promise<void>;
export declare function readClaimRecord(root: string, change: string): Promise<ClaimRecord | undefined>;
/** Every persisted claim record, for the read-only owner board. */
export declare function listClaimRecords(root: string): Promise<ClaimRecord[]>;
/**
 * Remove a released claim record only while it is still the exact (run, attempt)
 * observed. A late clear from an earlier attempt never removes a newer record.
 */
export declare function clearClaimRecord(root: string, change: string, runId: string, attempt: string): Promise<boolean>;
/** One create that reached the tracker but whose read-back has not confirmed it yet. */
export interface PendingPublication {
    readonly runId: string;
    readonly occurrence: string;
    readonly startedAt: string;
    /**
     * The primary label the create used, the first entry of `labels`. A retry
     * searches that label, so a note whose label differs from the current one is
     * never mistaken for proof of absence. Absent on an older note.
     */
    readonly label?: string;
    /**
     * The issue number the create returned, saved before its read-back. A retry
     * reconciles that issue even when the issue lost the label the search uses.
     */
    readonly issue?: number;
    /**
     * The exact title and labels the create sent. A retry confirms that create
     * with its own expected values, never with the new event's. Absent on an
     * older note.
     */
    readonly title?: string;
    readonly labels?: readonly string[];
}
/**
 * One occurrence comment journaled before it was sent. It stays until a later
 * read or write confirms the comment, the issue state, and the labels, so an
 * uncertain update is never silently forgotten.
 */
export interface PendingEvent {
    readonly fingerprint: string;
    readonly occurrence: string;
    readonly startedAt: string;
    /**
     * The exact labels the update required. A later read confirms the event only
     * when every one is present; absent on an older note, which no other event's
     * read may confirm.
     */
    readonly labels?: readonly string[];
}
export interface PublicationFinding {
    readonly issue: number;
    readonly lastOccurrence: string;
    readonly updatedAt: string;
    /** Every confirmed event id; absent on a record written before the field existed. */
    readonly occurrences?: readonly string[];
}
/** What one job has already published, keyed by the stable finding fingerprint. */
export interface PublicationRecord {
    readonly findings: Record<string, PublicationFinding>;
    readonly runs: Record<string, number>;
    /** An unfinished create per fingerprint; recovered on the retry that finds its issue. */
    readonly pending?: Readonly<Record<string, PendingPublication>>;
    /** Occurrence comments journaled before they were sent, until their read-back confirms them. */
    readonly pendingEvents?: readonly PendingEvent[];
}
/** The one publication record file of a job; also the state lock that serializes its writes. */
export declare function publicationFile(root: string, job: string): string;
export declare function readPublication(root: string, job: string): Promise<PublicationRecord | undefined>;
/**
 * Run one job's publication exclusively: from reading its record through
 * confirming the tracker write and saving the result, no second publication of
 * the same job can read or overwrite the record in between.
 */
export declare function withPublicationLock<T>(root: string, job: string, action: () => Promise<T>): Promise<T>;
/** Update one job's publication record atomically. */
export declare function writePublication(root: string, job: string, record: PublicationRecord): Promise<void>;
export declare function emptyPublication(): PublicationRecord;
export interface RunReport {
    readonly runId: string;
    readonly job: string;
    readonly startedAt: string;
    readonly finishedAt?: string;
    readonly outcome?: string;
    readonly summary?: string;
    readonly overflow?: readonly string[];
}
/** Store one job run report. */
export declare function writeRunReport(root: string, report: RunReport): Promise<void>;
export declare function readRunReport(root: string, runId: string): Promise<RunReport | undefined>;
/**
 * The durable Host journal: one append-only record of what a run attempted,
 * confirmed, and published. Recovery and reconciliation read these facts
 * instead of inferring state from the shape of the resources; the review
 * engine's own records stay authoritative for verdicts.
 */
/** The journal's record version; an unknown or malformed version fails closed. */
export declare const JOURNAL_VERSION = 1;
/** The fact kinds the journal retains. */
export type JournalKind = 'reservation' | 'delivery' | 'participation' | 'publication' | 'claim' | 'batch' | 'assignment' | 'review' | 'archive' | 'merge' | 'release' | 'incident' | 'lease' | 'dispatch';
/** Where one fact sits on the attempted -> confirmed -> published spine. */
export type JournalPhase = 'attempted' | 'confirmed' | 'published' | 'consumed' | 'released' | 'expired' | 'refused';
/** One JSON value a fact may carry. */
export type JournalValue = string | number | boolean | null | readonly JournalValue[] | {
    readonly [key: string]: JournalValue;
};
/**
 * One recorded fact. Its kind, key, phase, owner pair, and attempt are its
 * dedup identity: a re-delivery under the same stable key with a new attempt is
 * a new fact, while `owner` and `attempt` stay absent on entries written before
 * they existed.
 */
export interface JournalEntry {
    readonly seq: number;
    readonly at: string;
    readonly kind: JournalKind;
    readonly key: string;
    readonly phase: JournalPhase;
    readonly runId?: string;
    readonly issue?: number;
    readonly change?: string;
    readonly owner?: Owner;
    readonly attempt?: string;
    readonly data?: Readonly<Record<string, JournalValue>>;
}
/** The one journal document; its version is checked before any entry is used. */
export interface JournalRecord {
    readonly version: number;
    readonly entries: readonly JournalEntry[];
}
/** The fields a caller supplies; the journal stamps the sequence and time. */
export interface JournalInput {
    readonly kind: JournalKind;
    readonly key: string;
    readonly phase: JournalPhase;
    readonly runId?: string;
    readonly issue?: number;
    readonly change?: string;
    readonly owner?: Owner;
    readonly attempt?: string;
    readonly data?: Readonly<Record<string, JournalValue>>;
    /** The time the fact happened; defaults to now. */
    readonly at?: string;
}
export type JournalAppend = {
    readonly appended: true;
    readonly entry: JournalEntry;
} | {
    readonly appended: false;
    readonly entry: JournalEntry;
};
/** The path of the one journal under the automation checkout's state. */
export declare function journalFile(root: string): string;
/** Read the journal; a missing file is the empty journal, an unusable one fails closed. */
export declare function readJournal(root: string): Promise<JournalRecord | undefined>;
/**
 * Append one fact. The same kind, key, phase, owner pair, and attempt is one
 * fact: a retried append returns the recovered entry instead of recording it
 * twice, while the same stable key under a new attempt is a new fact. An
 * unusable journal fails; it is never replaced.
 */
export declare function appendJournalEntry(root: string, input: JournalInput): Promise<JournalAppend>;
/**
 * The one active dispatch of an issue: its persistent conversation has one run
 * working on it at a time, while different issues proceed in parallel. An
 * expired dispatch permits recovery after reconciliation.
 */
export interface DispatchRecord {
    readonly issue: number;
    /** The stable identity of the request that started this delivery. */
    readonly delivery: string;
    readonly runId: string;
    readonly stage: string;
    readonly checkout: string;
    /** Minted on every grant; a released dispatch names the exact attempt. */
    readonly attempt: string;
    readonly startedAt: number;
    readonly expiresAt: number;
    readonly taskId?: string;
    readonly sessionId?: string;
}
export interface DispatchState {
    readonly active: boolean;
    readonly dispatch: DispatchRecord;
}
export interface DispatchRequest {
    readonly root: string;
    readonly issue: number;
    /** The stable identity of the request; a retry passes the same value. */
    readonly delivery: string;
    readonly runId: string;
    readonly stage: string;
    readonly ttlMs: number;
    readonly taskId?: string;
    readonly sessionId?: string;
    readonly now?: () => number;
}
export interface DispatchAcquisition {
    readonly acquired: boolean;
    readonly dispatch: DispatchRecord;
    /** Set when an expired previous delivery still needs its reconciliation. */
    readonly expired?: boolean;
}
/** The dispatch path of one issue. */
export declare function dispatchFile(root: string, issue: number): string;
/** Take the issue's one dispatch; a live dispatch of another run is refused. */
export declare function acquireIssueDispatch(request: DispatchRequest): Promise<DispatchAcquisition>;
/**
 * Release one issue dispatch by its owner pair and attempt; an expired one
 * waits for its reconciliation, and a late release of an earlier attempt never
 * removes the delivery a newer attempt installed.
 */
export declare function releaseIssueDispatch(root: string, issue: number, delivery: string, runId: string, attempt: string, now?: () => number): Promise<boolean>;
/** Read an issue's dispatch and whether it is still live. */
export declare function readIssueDispatch(root: string, issue: number, now?: () => number): Promise<DispatchState | undefined>;
/**
 * One piece of a dead run's work whose external state an expiry must reconcile
 * before a new attempt may replace it.
 */
export interface UnfinishedWork {
    readonly kind: 'claim' | 'dispatch' | 'publication';
    readonly key: string;
    readonly change?: string;
    readonly issue?: number;
    readonly owner?: Owner;
    readonly attempt?: string;
    /** The journal fact, when one recorded this work. */
    readonly entry?: JournalEntry;
    /** The persisted claim record, when one survived a lost response. */
    readonly claim?: ClaimRecord;
}
/** One expired fact whose unfinished work the caller did not confirm settled. */
export interface UnreconciledExpiration {
    readonly kind: 'lease' | 'dispatch';
    readonly fact: JournalEntry;
    readonly unfinished: readonly UnfinishedWork[];
}
/** What one restart reconciled; every returned record is now journaled as expired. */
export interface ExpirationReconciliation {
    readonly leases: readonly LeaseRecord[];
    readonly dispatches: readonly DispatchRecord[];
    /** Expired facts left unconsumed because their external state was not confirmed. */
    readonly unreconciled: readonly UnreconciledExpiration[];
}
export interface ExpirationReconcileOptions {
    readonly clock?: () => number;
    /**
     * Check the external state of one expired fact's unfinished work. The fact is
     * consumed only when this answers true; without it nothing is consumed.
     */
    readonly confirm?: (fact: JournalEntry, unfinished: readonly UnfinishedWork[]) => Promise<boolean>;
}
/**
 * Reconcile every expired lease and issue dispatch once. An expired record is
 * first journaled with its full identity — even when a later acquisition has
 * already replaced its file — then its unfinished work is computed from the
 * journal, and only a caller that confirmed that external state lets the fact
 * be consumed. Without a confirmation nothing is consumed (fail closed), so a
 * new attempt never replaces an expiry whose work was not checked.
 */
export declare function reconcileExpiration(root: string, options?: ExpirationReconcileOptions): Promise<ExpirationReconciliation>;
export interface ReviewEvidenceInput {
    readonly runId: string;
    readonly reviewId: string;
    /** The journal key of the assignment the verdict was started for. */
    readonly assignment: string;
    /** The task ids the review engine's result covers. */
    readonly coverage: readonly string[];
    readonly result: string;
    readonly at?: string;
}
export type ReviewEvidenceConsumption = {
    readonly consumed: true;
    readonly entry: JournalEntry;
} | {
    readonly consumed: false;
    readonly reason: 'assignment' | 'owner' | 'result' | 'coverage' | 'review';
    readonly detail: string;
};
/**
 * Consume one review verdict for the assignment it was started for. The
 * verdict must be a PASS for a confirmed assignment of this run, cover every
 * task that assignment dispatched, and not have been consumed before: an
 * earlier PASS can never complete a new assignment.
 */
export declare function consumeReviewEvidence(root: string, input: ReviewEvidenceInput): Promise<ReviewEvidenceConsumption>;
/** One queued or completed delivery to an issue's persistent session. */
export interface IssueDeliveryRecord {
    readonly id: string;
    readonly stage: string;
    readonly event: string;
    readonly attempt: string;
    readonly status: 'queued' | 'delivered' | 'confirmed' | 'failed' | 'suspended';
    readonly prompt: string;
    readonly createdAt: string;
    readonly updatedAt: string;
    readonly sessionId?: string;
}
/** One stage fact retained for the issue's history and the owner board. */
export interface IssueStageRecord {
    readonly stage: string;
    readonly event: string;
    readonly status: string;
    readonly at: string;
    readonly change?: string;
    readonly pullRequest?: number;
    readonly report?: string;
}
/**
 * The unique repository/issue/task/session binding. The local record is
 * authoritative; a public issue marker is only a routing hint verified against
 * this record before any delivery.
 */
export interface IssueBinding {
    readonly version: 1;
    readonly repository: string;
    readonly issue: number;
    readonly checkout: string;
    readonly taskId?: string;
    readonly sessionId?: string;
    readonly coordinator?: string;
    readonly change?: string;
    readonly stage?: string;
    readonly participation?: string;
    readonly status: 'reserved' | 'active' | 'completed' | 'suspended';
    readonly blockedReason?: string;
    readonly marker?: string;
    readonly stageHistory: readonly IssueStageRecord[];
    readonly deliveries: readonly IssueDeliveryRecord[];
    readonly pendingWrites: readonly {
        readonly intentId: string;
        readonly destination: string;
        readonly revision: string;
        readonly marker: string;
    }[];
    readonly replies: readonly {
        readonly threadId: string;
        readonly appReplyId: string;
    }[];
    readonly createdAt: string;
    readonly updatedAt: string;
}
export declare function issueBindingFile(root: string, issue: number): string;
export declare function readIssueBinding(root: string, issue: number): Promise<IssueBinding | undefined>;
export declare function listIssueBindings(root: string): Promise<IssueBinding[]>;
export declare function writeIssueBinding(root: string, binding: IssueBinding): Promise<void>;
/**
 * Mutate one binding under its own state lock. A missing or unreadable record
 * fails closed instead of installing a fresh conversation.
 */
export declare function updateIssueBinding(root: string, issue: number, update: (binding: IssueBinding) => IssueBinding | Promise<IssueBinding>): Promise<IssueBinding>;
export interface IssueReservationInput {
    readonly root: string;
    readonly repository: string;
    readonly issue: number;
    readonly checkout: string;
    readonly now?: () => number;
}
/**
 * Reserve one issue before creating a task. The reservation is unique in both
 * directions: one issue has one conversation, and a session belongs to one issue.
 */
export declare function reserveIssueBinding(input: IssueReservationInput): Promise<{
    readonly binding: IssueBinding;
    readonly created: boolean;
}>;
/** Bind the dedicated task and then the first established session to one issue. */
export declare function bindIssueTask(root: string, issue: number, taskId: string): Promise<IssueBinding>;
export declare function recordIssueSession(root: string, issue: number, sessionId: string, now?: () => number): Promise<IssueBinding>;
export declare function suspendIssueBinding(root: string, issue: number, reason: string): Promise<IssueBinding>;
/** Mark an issue completed while retaining its task/session binding for reopening. */
export declare function completeIssueBinding(root: string, issue: number): Promise<IssueBinding>;
