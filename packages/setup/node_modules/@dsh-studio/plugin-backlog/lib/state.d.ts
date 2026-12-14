import type { CommandRunner } from './command.js';
/**
 * The run state under the automation checkout's git-ignored `.dsh/backlog/`:
 * one lease per job, the checkout lock, presentations, approvals, identities,
 * claims, publications, and run reports. Every write is atomic; a lease or lock
 * that expired is recovered, while persisted records are never silently reset.
 */
/** State directory of one checkout. */
export declare function stateDirectory(root: string): string;
/** Create the state directory and a self-ignoring `.dsh` marker; returns its path. */
export declare function ensureStateDirectory(root: string): Promise<string>;
/** Write one state file atomically (temp file + rename). */
export declare function writeJsonFile(file: string, value: unknown): Promise<void>;
export interface LeaseRecord {
    readonly job: string;
    readonly runId: string;
    readonly checkout: string;
    readonly acquiredAt: number;
    readonly expiresAt: number;
}
export interface LeaseState {
    readonly active: boolean;
    readonly lease: LeaseRecord;
}
/** The lease path of one job. */
export declare function leaseFile(root: string, job: string): string;
/** Acquire or refresh one job lease; a live lease of another run is refused. */
export declare function acquireLease(input: {
    readonly root: string;
    readonly job: string;
    readonly runId: string;
    readonly ttlMs: number;
    readonly now?: number;
}): Promise<{
    readonly acquired: boolean;
    readonly lease: LeaseRecord;
}>;
/** Release one job lease when this run owns it. */
export declare function releaseLease(root: string, job: string, runId: string): Promise<boolean>;
/** Read a job lease and whether it is still live. */
export declare function readLease(root: string, job: string, now?: number): Promise<LeaseState | undefined>;
export interface LockRecord {
    readonly job: string;
    readonly runId: string;
    readonly checkout: string;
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
    readonly now?: () => number;
    readonly sleep?: (ms: number) => Promise<void>;
    readonly signal?: AbortSignal;
}
export type LockResult = {
    readonly acquired: true;
    readonly branch: string;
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
};
/**
 * Acquire the one checkout lock, then read the branch it protects. A waiting
 * caller polls until its window ends; a branch mismatch releases the lock
 * instead of letting a job write on the wrong branch. The lock is advisory: it
 * covers HEAD and index work, and lane worktrees never take it.
 */
export declare function acquireCheckoutLock(request: LockRequest): Promise<LockResult>;
/** Extend a held checkout lock; false when this run no longer owns it. */
export declare function renewCheckoutLock(root: string, runId: string, ttlMs: number, now?: number): Promise<boolean>;
/** Release the checkout lock when this run owns it. */
export declare function releaseCheckoutLock(root: string, runId: string): Promise<boolean>;
/**
 * Renew a held checkout lock until the protected operation ends. A run that
 * lost the lock stops renewing, and a cancelled run stops at once; the timer
 * never keeps the process alive, so a crashed owner still leaves an expiring
 * lock.
 */
export declare function holdCheckoutLock(root: string, runId: string, ttlMs: number, now?: () => number, signal?: AbortSignal): () => void;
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
}>;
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
    /** The branch head awaiting the owner's approval after a base merge; `h2` stays the archive commit. */
    readonly branchHead?: string;
    readonly archivedAt: string;
}
/** The per-pull-request monitor record: processed reviews and one escalation. */
export interface MonitorRecord {
    /** Owner reviews already handled; a review is never processed twice. */
    readonly processedReviews?: readonly (number | string)[];
    /** When the one escalation was sent, so a stall or repeat failure escalates once. */
    readonly escalatedAt?: string;
    /** Consecutive red or failed observations behind the repeated-failure escalation. */
    readonly failures?: number;
    /** The newest owner remark already handled; an older remark never re-triggers. */
    readonly remarksProcessedAt?: string;
    /** The archive commit state of an implementation pull request. */
    readonly archive?: ArchiveRecord;
}
export declare function readMonitorRecord(root: string, pullRequest: number): Promise<MonitorRecord | undefined>;
export declare function writeMonitorRecord(root: string, pullRequest: number, record: MonitorRecord): Promise<void>;
export interface IdentityRecord {
    readonly appLogin: string;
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
    readonly acquiredAt: number;
    readonly expiresAt: number;
    /** Set after the GitHub Create Reference response was read back. */
    readonly refSha?: string;
}
/** Record a claim before its Create Reference call. */
export declare function writeClaimRecord(root: string, record: ClaimRecord): Promise<void>;
export declare function readClaimRecord(root: string, change: string): Promise<ClaimRecord | undefined>;
/** Every persisted claim record, for the read-only owner board. */
export declare function listClaimRecords(root: string): Promise<ClaimRecord[]>;
/** Remove a released claim record. */
export declare function clearClaimRecord(root: string, change: string): Promise<void>;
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
