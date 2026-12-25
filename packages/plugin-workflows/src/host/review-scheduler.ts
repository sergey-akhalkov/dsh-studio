import { randomUUID } from 'node:crypto'
import { readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { writeAtomic } from './approval-store.js'
import { type Definition, reviewStoreOf } from './definitions.js'
import { reviewDigest } from './evidence.js'
import { type MergeConflictIdentity, reconcileConflictObligation } from './merge-authorization.js'
import {
  beginPendingPublication,
  completePendingPublicationPath,
  type PendingPublication,
  priorApprovalBytes,
  readPendingPublications,
  replacePendingPublications,
  rollbackPendingPublication,
  settlePendingPublication,
  withPendingPublicationJournalLock,
} from './publication-journal.js'
import {
  beginReviewAttempt,
  type ConcentratedFindingClass,
  concentratedClassSuffix,
  concentratedClassText,
  concentratedFindingClasses,
  consumeReviewRequest,
  containedRecordTarget,
  exceptionalPolicyRefusalEvidence,
  isTerminalReviewRecord,
  type PolicyRefusalAdmission,
  policyRefusalFor,
  policyRefusalGuidance,
  portableApprovalPath,
  preparedReviewDigest,
  publishReviewOutcome,
  type ResolvedReviewer,
  type ReviewAttemptHandle,
  type ReviewAttemptOutcome,
  type ReviewRecordBaseline,
  type ReviewRunInput,
  type ReviewRunResult,
  readReviewRecordFingerprint,
  readSettledReviewRound,
  recordReviewFailure,
  reviewDisposition,
  reviewRecordPathOf,
  type SettledReviewRound,
  sectionReviewDigest,
  settleStoredReviewRound,
} from './review.js'
import { FINDINGS_REPAIR_GUIDANCE } from './review-guidance.js'
import {
  isCyberPolicyRecord,
  type PolicyRecoveryBinding,
  policyRecordFingerprint,
  policyReviewerFingerprint,
} from './review-policy.js'
import {
  type ClassifiedFailure,
  type FailureClass,
  type QueueLimits,
  type QueueRun,
  type QueueRunFile,
  ReviewQueue,
  retryDelayMs,
  type SettledRunState,
} from './review-queue.js'
import {
  type ReviewThreadEntry,
  readReviewThreadEntry,
  readReviewThreadSequenceStrict,
  reviewThreadSettlementSequence,
} from './review-snapshot.js'
import {
  type ReviewPhases,
  sameWorkspace,
  setRunStatus,
  settleStep,
  stampReviewPhase,
  type WorkflowRun,
  workspaceStoreKey,
} from './runs.js'

/**
 * The engine-side review scheduler: it admits one prepared review immediately
 * (only a shared unit key waits), runs the review executor in the background,
 * persists the settled workflow run, and releases the frozen snapshot. A review
 * step stays open while its run is live, so the turn-close gate still refuses a
 * PASS-dependent close until the record exists.
 */

/** The re-prepared inputs of a queued review whose source set moved. */
export interface RepreparedReview {
  readonly kind: 'replaced'
  readonly prepared: ReviewRunInput['prepared']
  readonly digest: string
  readonly liveDigest: string
  readonly task?: NonNullable<ReviewRunInput['task']>
}

export type ReviewReprepareOutcome = { readonly kind: 'unchanged' } | RepreparedReview

export interface ScheduledReview {
  readonly workspace: string
  readonly run: WorkflowRun
  readonly request: ReviewRunInput
  /** The dedupe facts: rule + change + task + digest + reviewer. */
  readonly rule: string
  readonly change: string
  readonly taskId?: string
  /** The whole-scope record phase (`spec`, `integration`, ...). */
  readonly phase?: string
  /** The stable snapshot path key; defaults to the run id. */
  readonly snapshotKey?: string
  readonly digest: string
  /** The digest known before the snapshot exists, for the live-admission key. */
  readonly liveDigest?: string
  /**
   * Re-check the live source inputs when the entry becomes start-eligible. The
   * callback reports `unchanged`, or rebuilds once and returns the replacement;
   * it throws a classified failure when the inputs moved a second time.
   */
  readonly reprepare?: (reprepared: boolean) => Promise<ReviewReprepareOutcome>
}

interface ScheduledEntry extends QueueRun {
  readonly workspace: string
  readonly run: WorkflowRun
  readonly rule: string
  readonly change: string
  readonly taskId?: string
  readonly phase?: string
  /** The snapshot path this entry owns; the stable unit key. */
  readonly snapshotKey: string
  /** The reviewed-inputs digest this entry's attempt binds. */
  readonly digest: string
  request: ReviewRunInput
  /** The live-admission key, kept through quarantine until teardown confirms. */
  liveKey?: string
  /** The entry waited in the queue or in retry backoff at least once. */
  waited: boolean
  /** The single input re-preparation is spent. */
  reprepared: boolean
  /** The authoritative-record baseline was captured before the first start. */
  baselineCaptured: boolean
  /** The settled attempt must not publish over the captured record. */
  baseline?: ReviewRecordBaseline
  /** The start hook began an attempt; disposal must await its teardown. */
  started: boolean
  /** The attempt checkout's unit thread id before the attempt, for evidence fallback. */
  threadBefore?: string
  /** Unique token for this provider attempt, stable across its settlement replay. */
  settlementId?: string
  /** This attempt's own confirmed activation time, never a predecessor's. */
  activationAt?: number
  /** Aborts the attempt's own dispatch signal on fence or disposal. */
  readonly cancel: AbortController
  /** The host-confirmed recovery binding when this activation is authorized. */
  policyRecovery?: PolicyRecoveryBinding
  /** True once an authorized recovery activation was consumed; no retry/fallback. */
  policyRecoveryActive?: boolean
  reprepare?: (reprepared: boolean) => Promise<ReviewReprepareOutcome>
}

/** Host-owned, single-use, in-memory policy recovery confirmations. */
export interface PolicyRecoveryHost {
  /** Whether a live, unconsumed confirmation matches this refusal and activation. */
  match(binding: PolicyRecoveryBinding, runId?: string): boolean
  /** Atomically consume the matching confirmation immediately before dispatch. */
  consume(binding: PolicyRecoveryBinding, runId?: string): boolean
}

/** The host-owned operations the scheduler cannot perform alone. */
export interface ReviewSchedulerHost {
  persistRun: (workspace: string, run: WorkflowRun) => Promise<WorkflowRun>
  /** Remove one unit checkout; a different owner in its lease is left alone. */
  discardSnapshot: (workspace: string, key: string, owner?: string) => Promise<void>
  /**
   * Merge the attempt's unit thread from its actual working directory into the
   * durable map before the checkout is discarded. The final argument is the
   * settlement identity (run id + attempt) used to make a replay idempotent.
   * Best effort.
   */
  preserveThreads?: (
    workspace: string,
    key: string,
    reviewCwd: string,
    sequence: number,
    settlement?: string,
  ) => Promise<number | undefined | void>
  /** Read the current review timeout when an attempt actually starts. */
  readTimeoutMs?: () => number
  /** The next reviewer to try after a failed attempt, when the config declares one. */
  nextReviewer?: (reviewer: ResolvedReviewer) => ResolvedReviewer | undefined
  /** Authenticated history used to confirm refusals over preserved verdicts. */
  listRuns?: (workspace: string) => Promise<readonly WorkflowRun[]>
  /** Persist the bounded attempt facts on the stored review step of a run. */
  persistReviewAttempts?: (
    workspace: string,
    runId: string,
    stepId: string,
    attempts: number,
    failureClass?: FailureClass,
  ) => Promise<void>
  /** Persist observed review-cycle boundaries on the stored review step. */
  persistReviewPhases?: (
    workspace: string,
    runId: string,
    stepId: string,
    phases: ReviewPhases,
    replaceAttempt?: boolean,
    replaceActivation?: boolean,
    /** Confirm the durable run carries the terminal step before stamping settlement. */
    confirm?: (stored: WorkflowRun) => boolean,
  ) => Promise<void>
  /** Clear a superseded attempt's activation before its replacement starts. */
  resetReviewActivation?: (workspace: string, runId: string, stepId: string) => Promise<void>
  onSettled?: (status: ReviewSettlementStatus) => void
  /** Every terminal record this scheduler writes, before queue settlement bookkeeping. */
  onRecordedReview?: (workspace: string, result: ReviewRunResult, stepId?: string) => void
  /** Active host-lifetime confirmation store for `/workflows retry-policy`. */
  policyRecovery?: PolicyRecoveryHost
  /**
   * Whether this admitted run still carries the host-revalidated one-use owner
   * authorization for the exact settled verdict it would otherwise suppress.
   */
  ownerOverrideApplies?: (
    runId: string,
    request: ReviewRunInput,
    settled: SettledReviewRound,
    binding?: {
      readonly digest: string
      readonly scopeDigest?: string
      readonly matchedByDigest: boolean
    },
  ) => boolean
  /** Drop a consumed authorization when its attempt ends without a new verdict. */
  releaseOwnerOverride?: (runId: string) => void
  /** Whether the repository pre-commit staged-approval guard is still active. */
  stagedApprovalGuardAvailable?: (workspace: string) => Promise<boolean>
  /** Current scope digest of one legacy task-scoped record, when it has one. */
  legacyTaskScopeDigest?: (request: ReviewRunInput, taskId: string) => Promise<string | undefined>
}

/** One settled review's bounded facts, for the read-only review panel. */
export interface ReviewSettlementStatus {
  readonly workspace: string
  /** The run identity the settlement belongs to; its context names the change. */
  readonly run: WorkflowRun
  readonly state: SettledRunState
  /** The transport attempt count that settled. */
  readonly attempt: number
  /** The executing review step id the run settled. */
  readonly stepId: string
  /** The reviewed-inputs digest the settled attempt bound, for coverage identity. */
  readonly digest?: string
  /** The scoped worktree digest the attempt bound, for whole-scope coverage. */
  readonly scopeDigest?: string
  /** The conflict resolution identity an integration attempt covered. */
  readonly conflictAt?: MergeConflictIdentity
  /** Epoch milliseconds when the settlement was observed. */
  readonly settledAt: number
  /** The verdict record's finding count; zero for a missing or ERROR record. */
  readonly findings: number
  /** The bounded repeated finding classes; empty without a record. */
  readonly classes: readonly ConcentratedFindingClass[]
  readonly recordPath?: string
  readonly verdict?: string
}

export type ReviewAdmission =
  | { readonly kind: 'accepted'; readonly phase: string }
  | { readonly kind: 'duplicate'; readonly runId: string }

function liveIdentity(input: {
  workspace: string
  rule: string
  change: string
  taskId?: string
  phase?: string
  digest?: string
  reviewer?: string
  conflict?: string
}): string {
  return `${workspaceStoreKey(input.workspace)}\u0000${input.rule}\u0000${input.change}\u0000${input.taskId ?? ''}\u0000${input.phase ?? ''}\u0000${input.digest ?? ''}\u0000${input.reviewer ?? ''}\u0000${input.conflict ?? ''}`
}

function queueIdentity(input: {
  workspace: string
  rule: string
  change: string
  taskId?: string
  phase?: string
  digest: string
  reviewer: string
  conflict?: string
}): string {
  const scope = input.taskId ?? input.phase ?? 'whole'
  return `${input.workspace}/${input.rule}/${input.change}/${scope}/${input.digest}/${input.reviewer}/${input.conflict ?? ''}`
}

function conflictOfPrepared(
  prepared: ReviewRunInput['prepared'],
): MergeConflictIdentity | undefined {
  return prepared.resolutionRevision?.conflictAt
}

function conflictKey(conflict: MergeConflictIdentity | undefined): string | undefined {
  return conflict === undefined ? undefined : `${conflict.baseHead}:${conflict.branchHead}`
}

function queueFile(input: ScheduledReview): QueueRunFile {
  const scope = input.taskId ?? input.phase ?? 'whole'
  return {
    id: `${input.workspace}:${input.run.id}:${input.rule}:${input.change}:${scope}`,
    // The rule stays in the identity, not the serialization key: different
    // rules on the same task share one conversation and must run serially.
    key: `${input.workspace}/${input.change}/${scope}`,
    identity: queueIdentity({
      workspace: input.workspace,
      rule: input.rule,
      change: input.change,
      ...(input.taskId === undefined ? {} : { taskId: input.taskId }),
      ...(input.phase === undefined ? {} : { phase: input.phase }),
      digest: input.digest,
      reviewer: input.request.reviewer.id,
      ...(() => {
        const conflict = conflictKey(conflictOfPrepared(input.request.prepared))
        return conflict === undefined ? {} : { conflict }
      })(),
    }),
    state: 'queued',
  }
}

/** The task ids one review request's recorded coverage names. */
function coverageOf(request: ReviewRunInput): string[] {
  const section = request.prepared.section
  if (section !== undefined) return section.covered.map((task) => task.id)
  return request.task === undefined ? [] : [request.task.id]
}

/** Whether the definition carries the task-review completion coverage obligation. */
function hasCoverageObligation(definition: Definition): boolean {
  return definition.steps.some(
    (step) =>
      step.executor === 'main' &&
      step.evidence?.kind === 'check' &&
      step.evidence.source === 'task-review-coverage',
  )
}

/** The attempt's actual working directory: its checkout, live fallback, or the workspace. */
function reviewCwdOf(entry: ScheduledEntry): string {
  return entry.request.prepared.reviewCwd ?? entry.request.prepared.liveCwd ?? entry.workspace
}

function threadIdOf(entry: ReviewThreadEntry | undefined): string | undefined {
  const value = entry?.threadId
  // Preserve a provider handle verbatim; trim only decides whether it is usable.
  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}

/** The bounded wait for a child teardown; an unresponsive dispose is unconfirmed. */
const MAX_TEARDOWN_WAIT_MS = 30_000

/** Typed failures a start hook raises deliberately; the queue already settled. */
const START_FAILURE_NAMES: ReadonlySet<string> = new Set([
  'ConfigError',
  'ProviderStartError',
  'PermissionError',
  'TimeoutError',
  'InvalidOutputError',
  'InputMutationError',
])

/** How long a held rollback waits before retrying under the approval lock. */
const PENDING_RESTORE_RETRY_MS = 500

/**
 * The bounded registry that carries held rollbacks across a plugin reload: the
 * replacement scheduler cannot see a disposed one's in-memory timers.
 */
const PENDING_RESTORE_FILE = '.dsh/workflows/pending-restores.json'
const PENDING_RESTORE_VERSION = 1
/** Recovery of last resort, not an archive: keep the registry small. */
const MAX_PENDING_RESTORES = 32
const MAX_PENDING_RESTORE_BYTES = 256 * 1024
/** shortcut: a saved approval over this bound stays in memory only, so a reload before its retry loses the rollback. */
const MAX_PENDING_RESTORE_CONTENT_BYTES = 16 * 1024

/** A rollback whose destination stayed unreadable, retried under the lock. */
interface PendingRestore {
  readonly workspace: string
  readonly path: string
  readonly content: string
  readonly approvalTime: string | undefined
  /** The host-local producer of the saved approval, when this process saw it. */
  readonly producingRunId?: string
  /** The same-directory backup this attempt staged, workspace-relative. */
  readonly staged?: string
  timer?: ReturnType<typeof setTimeout>
  /** Retry count so a long-locked destination backs off instead of spinning. */
  attempts?: number
  /** A failed deletion of an approval this attempt created. */
  remove?: boolean
  /** The run that must still own the file when the deletion retries. */
  runId?: string
  /** The unfinished exceptional publication this rollback belongs to. */
  readonly publicationChange?: string
  readonly publicationRunId?: string
}

/** The persisted form of one held rollback. */
interface PendingRestoreEntry {
  readonly workspace: string
  readonly path: string
  readonly content: string
  readonly approvalTime?: string
  readonly staged?: string
  readonly remove?: boolean
  readonly attempts: number
  readonly publicationChange?: string
  readonly publicationRunId?: string
}

/** One rollback's identity: the workspace and the approval path it restores. */
function restoreKey(workspace: string, path: string): string {
  return `${workspace}\u0000${path}`
}

/** The staged same-directory backup a publication leaves for this approval. */
function stagedRestoreName(path: string, approvalTime: string | undefined): string {
  return `${path}.${(approvalTime ?? '').replace(/[^0-9A-Za-z]/g, '')}.orig`
}

/** The run that produced a saved approval, when the bytes carry one. */
function savedRunId(content: string): string | undefined {
  try {
    const parsed = JSON.parse(content) as { runId?: unknown }
    return typeof parsed.runId === 'string' ? parsed.runId : undefined
  } catch {
    return undefined
  }
}

/** Keep a failure's diagnostic and say the slot stays held until teardown. */
function withUnconfirmedTeardown(outcome: ReviewAttemptOutcome): ReviewAttemptOutcome {
  const result = outcome.result
  if (result.kind !== 'failure') return outcome
  return {
    ...outcome,
    result: {
      ...result,
      error: `${result.error}; the reviewer could not be confirmed cancelled, so its review slot stays held until teardown completes — check the provider before starting a fresh review`,
    },
  }
}

export class ReviewScheduler {
  private readonly limits: QueueLimits
  private readonly queue: ReviewQueue<ScheduledEntry>
  /** Every admitted entry by run id, so disposal can clean its snapshot up. */
  private readonly admitted = new Map<string, ScheduledEntry>()
  private disposed = false
  /** The last settled result per run id, for a status read. */
  private readonly lastSettled = new Map<
    string,
    {
      state: SettledRunState
      recordPath?: string
      verdict?: string
      findings?: number
      classes?: readonly ConcentratedFindingClass[]
      /** The published record's own settlement time, for the final callback. */
      settledAt?: string
    }
  >()
  /** The current attempt's bounded assignment preview per run id, for the live panel. */
  private readonly previews = new Map<string, string>()
  /** The reviewed-inputs digest each live attempt bound, for coverage identity. */
  private readonly digests = new Map<string, string>()
  /** The scoped worktree digest each live attempt bound, for whole-scope identity. */
  private readonly scopeDigests = new Map<string, string>()
  /** The conflict resolution each live integration attempt bound. */
  private readonly conflicts = new Map<string, MergeConflictIdentity>()
  /** Live reviews by complete identity, so the host admits before a snapshot. */
  private readonly liveRuns = new Map<string, WorkflowRun>()
  private readonly liveKeys = new Map<string, string>()
  private readonly liveByRun = new Map<string, WorkflowRun>()
  /** Runs fenced by a completed-soft settlement; their late verdict is discarded. */
  private readonly fenced = new Set<string>()
  /** The portable approvals each attempt wrote, kept for a late fence. */
  private readonly attemptApprovals = new Map<
    string,
    {
      readonly paths: readonly string[]
      readonly time?: string
      readonly restores?: ReadonlyArray<{
        readonly path: string
        readonly content: string
        readonly producingRunId?: string
      }>
    }
  >()
  private readonly recordLocks = new Map<string, Promise<void>>()
  private readonly approvalLocks = new Map<string, Promise<void>>()
  /** Approval publication/rollback transactions in flight per workspace. */
  private readonly publicationTransactions = new Map<string, number>()
  private readonly publicationWaiters = new Map<string, Array<() => void>>()

  /** Whether an approval publication or its rollback is still in progress. */
  publicationsBusy(workspace: string): boolean {
    return (this.publicationTransactions.get(workspace) ?? 0) > 0
  }

  /** Whether a workspace still holds an approval awaiting rollback. */
  hasPendingRollback(workspace: string): boolean {
    for (const pending of this.pendingRestores.values()) {
      if (pending.workspace === workspace) return true
    }
    return false
  }

  /** Resolve once every in-flight publication/rollback for a workspace ends. */
  async whenPublicationsSettled(workspace: string): Promise<void> {
    while (this.publicationsBusy(workspace) && !this.disposed) {
      await new Promise<void>((resolve) => {
        const waiters = this.publicationWaiters.get(workspace) ?? []
        waiters.push(resolve)
        this.publicationWaiters.set(workspace, waiters)
      })
    }
  }

  /**
   * Retry every held rollback for a workspace now, so a manual archive can
   * complete pending exceptional-publication recovery before moving the change.
   * Returns false while any held rollback remains (for example an unreadable
   * destination): the caller must keep the archive refused and fail closed.
   */
  async settlePendingRollbacks(workspace: string, change?: string): Promise<boolean> {
    await this.loadPendingRestores(workspace)
    await this.recoverPendingPublications(workspace)
    for (const [key, pending] of [...this.pendingRestores]) {
      if (pending.workspace !== workspace) continue
      await this.retryPendingRestore(key).catch(() => undefined)
    }
    if (this.hasPendingRollback(workspace)) return false
    const pending = readPendingPublications(workspace)
    if (pending.kind === 'malformed') return false
    if (pending.kind === 'none') return true
    return !pending.publications.some((entry) => change === undefined || entry.change === change)
  }

  private beginPublication(workspace: string): () => void {
    this.publicationTransactions.set(
      workspace,
      (this.publicationTransactions.get(workspace) ?? 0) + 1,
    )
    let ended = false
    return () => {
      if (ended) return
      ended = true
      const next = (this.publicationTransactions.get(workspace) ?? 1) - 1
      if (next > 0) {
        this.publicationTransactions.set(workspace, next)
        return
      }
      this.publicationTransactions.delete(workspace)
      const waiters = this.publicationWaiters.get(workspace) ?? []
      this.publicationWaiters.delete(workspace)
      for (const resolve of waiters) resolve()
    }
  }
  /** Rollbacks held until the approval lock can confirm the destination. */
  private readonly pendingRestores = new Map<string, PendingRestore>()
  /** Workspaces whose persisted rollback registry was already reloaded. */
  private readonly loadedRestores = new Set<string>()
  /** Workspaces whose durable pending-publication journal was recovered. */
  private readonly recoveredPublications = new Set<string>()
  /** Serialize the registry writes of one workspace so a reload reads one state. */
  private readonly restoreWrites = new Map<string, Promise<void>>()
  /** Runs a fence discarded: their saved approvals must never be restored. */
  private readonly fencedRuns = new Set<string>()
  /** The run this process saw write each approval path, by workspace and path. */
  private readonly approvalOwners = new Map<string, string>()

  /**
   * Fence a run that settled without its review (completed-soft): a queued
   * attempt is cancelled before it starts, and a late verdict is discarded
   * instead of publishing over the terminal run.
   */
  fence(runId: string): void {
    if (this.disposed) return
    this.fenced.add(runId)
    this.fencedRuns.add(runId)
    const entry = this.admitted.get(runId)
    entry?.cancel.abort()
    if (entry === undefined) return
    const written = this.attemptApprovals.get(runId)
    void this.discardFencedRecord(
      entry,
      written?.paths ?? [],
      written?.time,
      false,
      written?.restores ?? [],
    )
    if (entry.started) return
    void this.queue.cancel(entry.file.id).catch(() => undefined)
  }

  private recordKey(entry: ScheduledEntry): string {
    const definition = entry.request.definition.id
    const scope = entry.request.step.review?.scope ?? 'whole'
    const phase = entry.request.step.review?.phase ?? 'spec'
    const recordId = entry.request.prepared.section?.recordId ?? entry.request.task?.id
    return scope === 'task'
      ? `${entry.workspace}\u0000${definition}\u0000${entry.change}\u0000task\u0000${recordId ?? ''}`
      : `${entry.workspace}\u0000${definition}\u0000${entry.change}\u0000whole\u0000${phase}`
  }

  /** Serialize approval publication and rollback for one workspace. */
  private async withApprovalLock<T>(key: string, action: () => Promise<T>): Promise<T> {
    const previous = this.approvalLocks.get(key) ?? Promise.resolve()
    const wait = previous.catch(() => undefined)
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const tail = wait.then(() => gate)
    this.approvalLocks.set(key, tail)
    await wait
    try {
      return await action()
    } finally {
      release()
      if (this.approvalLocks.get(key) === tail) this.approvalLocks.delete(key)
    }
  }

  private async withRecordLock(key: string, action: () => Promise<void>): Promise<void> {
    const previous = this.recordLocks.get(key) ?? Promise.resolve()
    const next = previous.then(action, action).finally(() => {
      if (this.recordLocks.get(key) === next) this.recordLocks.delete(key)
    })
    this.recordLocks.set(key, next)
    return next
  }

  /** Remove a PASS record/approval a fenced settlement must not leave behind. */
  private async discardFencedRecord(
    entry: ScheduledEntry,
    approvalPaths: readonly string[] = [],
    approvalTime?: string,
    onlyApprovals = false,
    restores: ReadonlyArray<{
      readonly path: string
      readonly content: string
      readonly producingRunId?: string
    }> = [],
  ): Promise<void> {
    // Publish and cleanup take the workspace approval lock before the record
    // lock, so a queued publication and its fence can never deadlock.
    await this.withApprovalLock(entry.workspace, async () => {
      // Claim once: the fence, the settled callback, and a failed publication
      // can each clean one attempt; only the first claim replays the saved bytes.
      const claimed = this.attemptApprovals.get(entry.run.id)
      this.attemptApprovals.delete(entry.run.id)
      try {
        await this.withRecordLock(this.recordKey(entry), async () => {
          await this.discardFencedRecordUnlocked(
            entry,
            approvalPaths,
            approvalTime,
            onlyApprovals,
            claimed?.restores ?? restores,
          )
        })
      } catch (error) {
        // Return the claim before releasing the lock so the next cleanup retries.
        if (claimed !== undefined) this.attemptApprovals.set(entry.run.id, claimed)
        throw error
      }
    })
  }

  /**
   * Keep a rollback whose destination stayed unreadable. Only the retry, under
   * the workspace approval lock, may restore it or drop its staged copy, so a
   * successor that publishes in between is never overwritten. The registry file
   * carries it across a plugin reload, when this instance's timers are gone.
   */
  private holdPendingRestore(
    workspace: string,
    restore: { readonly path: string; readonly content: string; readonly producingRunId?: string },
    approvalTime: string | undefined,
    remove = false,
    runId?: string,
    publication?: { readonly change: string; readonly runId: string },
  ): void {
    if (this.disposed) return
    const key = restoreKey(workspace, restore.path)
    const pending = this.pendingRestores.get(key)
    this.pendingRestores.set(key, {
      workspace,
      path: restore.path,
      content: restore.content,
      approvalTime,
      ...(restore.producingRunId === undefined ? {} : { producingRunId: restore.producingRunId }),
      ...(remove ? {} : { staged: stagedRestoreName(restore.path, approvalTime) }),
      ...(remove ? { remove: true } : {}),
      ...(remove && runId !== undefined ? { runId } : {}),
      ...(publication === undefined
        ? {}
        : { publicationChange: publication.change, publicationRunId: publication.runId }),
      ...(pending?.timer === undefined ? {} : { timer: pending.timer }),
    })
    this.persistPendingRestores(workspace)
    this.schedulePendingRestore(key)
  }

  /** Drop one held rollback from memory and from its persisted registry. */
  private forgetPendingRestore(pending: PendingRestore): void {
    this.pendingRestores.delete(restoreKey(pending.workspace, pending.path))
    this.persistPendingRestores(pending.workspace)
  }

  private schedulePendingRestore(key: string): void {
    const pending = this.pendingRestores.get(key)
    if (pending === undefined || pending.timer !== undefined || this.disposed) return
    // Never give up while the destination is unreadable: back off up to 8s.
    const delay = PENDING_RESTORE_RETRY_MS * 2 ** Math.min(pending.attempts ?? 0, 4)
    pending.attempts = (pending.attempts ?? 0) + 1
    this.persistPendingRestores(pending.workspace)
    const timer = setTimeout(() => {
      const current = this.pendingRestores.get(key)
      if (current === undefined) return
      current.timer = undefined
      void this.retryPendingRestore(key).catch(() => undefined)
    }, delay)
    // A held rollback never keeps the host process alive.
    timer.unref?.()
    pending.timer = timer
  }

  /** Retry one held rollback under the workspace approval lock. */
  private async retryPendingRestore(key: string): Promise<void> {
    if (this.disposed) return
    const held = this.pendingRestores.get(key)
    if (held === undefined) return
    try {
      await this.withApprovalLock(held.workspace, async () => {
        const pending = this.pendingRestores.get(key)
        if (pending === undefined || this.disposed) return
        const target = await containedRecordTarget(pending.workspace, pending.path).catch(
          () => undefined,
        )
        if (target === undefined) {
          this.forgetPendingRestore(pending)
          return
        }
        let current: string | undefined
        try {
          current = await readFile(target, 'utf8')
        } catch (error) {
          // Still unreadable is not absent: keep the rollback and its backup.
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
            this.schedulePendingRestore(key)
            return
          }
          current = undefined
        }
        if (current !== undefined) {
          let currentTime: string | undefined
          try {
            const parsed = JSON.parse(current) as { time?: unknown }
            currentTime = typeof parsed.time === 'string' ? parsed.time : undefined
          } catch {
            // Unknown state is never ours to overwrite: keep waiting.
            this.schedulePendingRestore(key)
            return
          }
          // A successor's newer approval owns the path; the saved bytes are dead.
          if (pending.approvalTime !== undefined && currentTime !== pending.approvalTime) {
            this.forgetPendingRestore(pending)
            await this.dropStagedRestore(pending)
            return
          }
        }
        if (pending.remove === true) {
          // A held deletion retries only while the record still belongs to this
          // attempt: a published terminal ERROR, a successor's PASS (same unit and
          // even the same digest), or another run's record is never its to remove.
          // The run id, not the digest, distinguishes two runs of one unit.
          if (current !== undefined) {
            try {
              const parsed = JSON.parse(current) as {
                time?: unknown
                runId?: unknown
                verdict?: unknown
              }
              if (parsed.verdict === 'ERROR') {
                this.pendingRestores.delete(key)
                return
              }
              if (pending.runId !== undefined && parsed.runId !== pending.runId) {
                this.pendingRestores.delete(key)
                return
              }
              if (pending.approvalTime !== undefined && parsed.time !== pending.approvalTime) {
                this.forgetPendingRestore(pending)
                return
              }
            } catch {
              this.schedulePendingRestore(key)
              return
            }
          }
          try {
            await unlink(target)
            this.forgetPendingRestore(pending)
          } catch {
            this.schedulePendingRestore(key)
          }
          return
        }
        // The saved bytes belong to a fenced run: never resurrect its PASS. The
        // set is process-local, so a reload keeps only the durable run's own
        // completed-soft state to suppress the row.
        const saved = pending.producingRunId ?? savedRunId(pending.content)
        if (saved !== undefined && this.fencedRuns.has(saved)) {
          // The failed attempt's approval must not survive its fenced predecessor.
          if ((await unlink(target).catch(() => false)) === false) {
            if ((await readFile(target, 'utf8').catch(() => undefined)) !== undefined) {
              this.schedulePendingRestore(key)
              return
            }
          }
          this.forgetPendingRestore(pending)
          await this.dropStagedRestore(pending)
          return
        }
        if (await this.restorePendingBytes(pending, target)) {
          this.forgetPendingRestore(pending)
          await this.dropStagedRestore(pending)
          return
        }
        this.schedulePendingRestore(key)
      })
    } finally {
      if (!this.disposed && !this.pendingRestores.has(key)) {
        if (held.publicationChange !== undefined && held.publicationRunId !== undefined) {
          await completePendingPublicationPath(held.workspace, held.path, {
            change: held.publicationChange,
            runId: held.publicationRunId,
          }).catch(() => undefined)
        }
      }
    }
  }

  /** Restore the saved bytes by rename, then by an atomic temp write. */
  private async restorePendingBytes(pending: PendingRestore, target: string): Promise<boolean> {
    const computed = stagedRestoreName(pending.path, pending.approvalTime)
    // The registry names the copy this attempt staged; the legacy name predates it.
    for (const staged of new Set([pending.staged ?? computed, computed, `${pending.path}.orig`])) {
      try {
        await rename(join(pending.workspace, staged), target)
        return true
      } catch {
        // No staged copy under this name.
      }
    }
    const temporary = `${target}.restore`
    try {
      await writeFile(temporary, pending.content, 'utf8')
      await rename(temporary, target)
      return true
    } catch {
      await unlink(temporary).catch(() => undefined)
      return false
    }
  }

  /** Drop the failed attempt's staged copy once its rollback is settled. */
  private async dropStagedRestore(pending: PendingRestore): Promise<void> {
    const staged = pending.staged ?? stagedRestoreName(pending.path, pending.approvalTime)
    await unlink(join(pending.workspace, staged)).catch(() => undefined)
  }

  /** The bounded persisted entries one workspace owns. */
  private pendingRestoreEntries(workspace: string): PendingRestoreEntry[] {
    const entries: PendingRestoreEntry[] = []
    for (const pending of this.pendingRestores.values()) {
      if (pending.workspace !== workspace) continue
      if (Buffer.byteLength(pending.content, 'utf8') > MAX_PENDING_RESTORE_CONTENT_BYTES) continue
      entries.push({
        workspace: pending.workspace,
        path: pending.path,
        content: pending.content,
        ...(pending.approvalTime === undefined ? {} : { approvalTime: pending.approvalTime }),
        ...(pending.staged === undefined ? {} : { staged: pending.staged }),
        ...(pending.remove === true ? { remove: true } : {}),
        attempts: pending.attempts ?? 0,
        ...(pending.publicationChange === undefined
          ? {}
          : { publicationChange: pending.publicationChange }),
        ...(pending.publicationRunId === undefined
          ? {}
          : { publicationRunId: pending.publicationRunId }),
      })
      if (entries.length >= MAX_PENDING_RESTORES) break
    }
    return entries
  }

  /** Queue one atomic registry write; a failed write never fails the rollback. */
  private persistPendingRestores(workspace: string): void {
    // Never replace a registry this host has not read yet: a new rollback would
    // erase the previous host's outstanding recovery work.
    if (!this.loadedRestores.has(workspace)) return
    // Snapshot now: a disposal must leave exactly the state the replacement sees.
    const entries = this.pendingRestoreEntries(workspace)
    const previous = this.restoreWrites.get(workspace) ?? Promise.resolve()
    const next = previous
      .then(async () => {
        const target = await containedRecordTarget(workspace, PENDING_RESTORE_FILE).catch(
          () => undefined,
        )
        if (target === undefined) return
        if (entries.length === 0) {
          await unlink(target).catch(() => undefined)
          return
        }
        let bounded = entries
        let bytes = Buffer.byteLength(
          JSON.stringify({ v: PENDING_RESTORE_VERSION, restores: bounded }),
        )
        while (bytes > MAX_PENDING_RESTORE_BYTES && bounded.length > 1) {
          bounded = bounded.slice(0, -1)
          bytes = Buffer.byteLength(
            JSON.stringify({ v: PENDING_RESTORE_VERSION, restores: bounded }),
          )
        }
        if (bytes > MAX_PENDING_RESTORE_BYTES) return
        await writeAtomic(
          target,
          `${JSON.stringify({ v: PENDING_RESTORE_VERSION, restores: bounded }, null, 2)}\n`,
        )
      })
      .catch(() => undefined)
    this.restoreWrites.set(workspace, next)
    void next.finally(() => {
      if (this.restoreWrites.get(workspace) === next) this.restoreWrites.delete(workspace)
    })
  }

  /**
   * Reload a workspace's persisted rollbacks on the scheduler's first use of it
   * and reschedule them under the approval lock. A plugin reload disposes the
   * old instance, so only the file carries a held rollback across the gap.
   */
  private async loadPendingRestores(workspace: string): Promise<void> {
    if (this.disposed || this.loadedRestores.has(workspace)) return
    const target = await containedRecordTarget(workspace, PENDING_RESTORE_FILE).catch(
      () => undefined,
    )
    if (target === undefined) return
    let raw: string | undefined
    try {
      raw = await readFile(target, 'utf8')
    } catch (error) {
      // A transient read failure is not an absent registry: leave the workspace
      // unloaded so the next enqueue retries the recovery.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return
      raw = undefined
    }
    this.loadedRestores.add(workspace)
    if (raw === undefined) return
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      return
    }
    const file =
      typeof parsed === 'object' && parsed !== null
        ? (parsed as Record<string, unknown>)
        : undefined
    if (file?.v !== PENDING_RESTORE_VERSION || !Array.isArray(file.restores)) return
    const loaded: string[] = []
    for (const candidate of file.restores.slice(0, MAX_PENDING_RESTORES)) {
      if (typeof candidate !== 'object' || candidate === null) continue
      const entry = candidate as Record<string, unknown>
      // The registry never widens this instance: another workspace's entry and
      // an over-bound or foreign path are not this scheduler's to restore.
      if (entry.workspace !== workspace) continue
      if (typeof entry.path !== 'string' || entry.path === '') continue
      // Only a canonical portable approval (change name plus the 16-hex task
      // hash) is ever restored or removed; no backslash or other filename.
      if (!/^openspec\/changes\/[A-Za-z0-9._-]+\/reviews\/[0-9a-f]{16}\.json$/u.test(entry.path))
        continue
      if (typeof entry.approvalTime !== 'string' || entry.approvalTime === '') continue
      if (typeof entry.content !== 'string') continue
      if (Buffer.byteLength(entry.content, 'utf8') > MAX_PENDING_RESTORE_CONTENT_BYTES) continue
      const approvalTime = entry.approvalTime
      const computed = stagedRestoreName(entry.path, approvalTime)
      const staged = entry.staged === computed ? computed : undefined
      const key = restoreKey(workspace, entry.path)
      if (this.pendingRestores.has(key)) continue
      this.pendingRestores.set(key, {
        workspace,
        path: entry.path,
        content: entry.content,
        approvalTime,
        ...(staged === undefined ? {} : { staged }),
        ...(entry.remove === true ? { remove: true } : {}),
        ...(typeof entry.publicationChange === 'string' && entry.publicationChange !== ''
          ? { publicationChange: entry.publicationChange }
          : {}),
        ...(typeof entry.publicationRunId === 'string' && entry.publicationRunId !== ''
          ? { publicationRunId: entry.publicationRunId }
          : {}),
        attempts:
          typeof entry.attempts === 'number' &&
          Number.isFinite(entry.attempts) &&
          entry.attempts >= 0
            ? Math.min(Math.floor(entry.attempts), 32)
            : 0,
      })
      loaded.push(key)
    }
    for (const key of loaded) this.schedulePendingRestore(key)
    // The workspace is loaded now: rewrite the union so pre-load rollbacks and
    // the recovered entries are both durable.
    this.persistPendingRestores(workspace)
  }

  /**
   * Recover unfinished exceptional publications from the durable journal on
   * first scheduler use of a workspace: a committed local verdict clears the
   * entry, otherwise owned portable approvals are rolled back (prior bytes
   * restored, created files removed, successors preserved). An unreadable
   * destination keeps its entry and recovery retries; a malformed journal is
   * left untouched so every reader fails closed.
   */
  private async recoverPendingPublications(workspace: string): Promise<void> {
    if (this.recoveredPublications.has(workspace) || this.disposed) return
    await withPendingPublicationJournalLock(workspace, async () => {
      if (this.recoveredPublications.has(workspace) || this.disposed) return
      const read = readPendingPublications(workspace)
      if (read.kind === 'none') {
        this.recoveredPublications.add(workspace)
        return
      }
      if (read.kind === 'malformed') return
      this.recoveredPublications.add(workspace)
      if (read.publications.length === 0) return
      const remaining: PendingPublication[] = []
      for (const publication of read.publications) {
        let committed = false
        let indeterminate = false
        if (publication.recordPath !== undefined) {
          try {
            const raw = await readFile(join(workspace, publication.recordPath), 'utf8')
            try {
              const record = JSON.parse(raw) as { runId?: unknown; verdict?: unknown }
              if (record.runId === publication.runId && record.verdict === 'PASS') committed = true
            } catch {
              // The commit record exists but is unreadable: fail closed.
              indeterminate = true
            }
          } catch (error) {
            // Only a confirmed absent record means the verdict did not commit;
            // an unreadable written verdict must stay blocking until it is readable.
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') indeterminate = true
          }
        }
        if (committed) continue
        if (indeterminate) {
          remaining.push(publication)
          continue
        }
        const done = await rollbackPendingPublication(workspace, publication).catch(() => false)
        if (!done) remaining.push(publication)
      }
      await replacePendingPublications(workspace, remaining).catch(() => undefined)
      if (remaining.length > 0) this.recoveredPublications.delete(workspace)
    })
  }

  private async discardFencedRecordUnlocked(
    entry: ScheduledEntry,
    approvalPaths: readonly string[] = [],
    approvalTime?: string,
    onlyApprovals = false,
    restores: ReadonlyArray<{
      readonly path: string
      readonly content: string
      readonly producingRunId?: string
    }> = [],
  ): Promise<void> {
    // The publisher may write a store that differs from the workflow id: a
    // change-intake run publishes into the spec-review store.
    const store = reviewStoreOf(entry.request.definition, entry.request.step)
    const scope = entry.request.step.review?.scope ?? 'whole'
    const phase = entry.request.step.review?.phase
    const section = entry.request.prepared.section
    const taskId = section?.recordId ?? entry.request.task?.id
    const suffix = scope === 'task' ? `tasks/${taskId ?? ''}.json` : `${phase ?? 'spec'}.json`
    const expectedDigest =
      section === undefined
        ? reviewDigest({
            scope,
            specDigest: entry.request.prepared.specDigest,
            ...(entry.request.prepared.tree === undefined
              ? {}
              : { tree: entry.request.prepared.tree }),
            ...(entry.request.prepared.artifactDigest === undefined
              ? {}
              : { artifactDigest: entry.request.prepared.artifactDigest }),
          })
        : sectionReviewDigest(
            section,
            entry.request.prepared.artifactDigest ?? entry.request.prepared.specDigest,
            entry.request.prepared.tree,
          )
    const removeIfOwned = async (
      relative: string,
      requireRunId: boolean,
      expectedTime?: string,
    ): Promise<void> => {
      // Never follow a linked ancestor outside the workspace, and never remove
      // a record published by another digest or by another run.
      const target = await containedRecordTarget(entry.workspace, relative).catch(() => undefined)
      if (target === undefined) return
      // One retry: a transient EBUSY/EPERM read must not strand a failed
      // review's approval on disk.
      let raw: string | undefined
      let readError: NodeJS.ErrnoException | undefined
      try {
        raw = await readFile(target, 'utf8')
      } catch (error) {
        readError = error as NodeJS.ErrnoException
      }
      if (raw === undefined) {
        await new Promise((resolve) => setTimeout(resolve, 20))
        try {
          raw = await readFile(target, 'utf8')
          readError = undefined
        } catch (error) {
          readError = error as NodeJS.ErrnoException
        }
      }
      if (raw === undefined) {
        // A read lock is not an absent file: hold the deletion and retry it
        // under the approval lock so the failed PASS cannot survive the lock.
        if (readError !== undefined && readError.code !== 'ENOENT') {
          this.holdPendingRestore(
            entry.workspace,
            { path: relative, content: '' },
            expectedTime,
            true,
            // A portable approval carries no runId; requiring one would drop its
            // retry. Durable records do, and that is what gates a successor.
            requireRunId ? entry.run.id : undefined,
            { change: entry.change, runId: entry.run.id },
          )
        }
        return
      }
      let digest: string | undefined
      let runId: string | undefined
      let approvedAt: string | undefined
      let verdict: string | undefined
      try {
        const parsed = JSON.parse(raw) as {
          digest?: unknown
          runId?: unknown
          time?: unknown
          verdict?: unknown
        }
        digest = typeof parsed.digest === 'string' ? parsed.digest : undefined
        runId = typeof parsed.runId === 'string' ? parsed.runId : undefined
        approvedAt = typeof parsed.time === 'string' ? parsed.time : undefined
        verdict = typeof parsed.verdict === 'string' ? parsed.verdict : undefined
      } catch {
        return
      }
      if (digest !== expectedDigest) return
      // A published terminal ERROR stays observable even when a late fence
      // discards the run; only its PASS is suppressed.
      if (requireRunId && verdict === 'ERROR') return
      if (requireRunId && runId !== entry.run.id) return
      if (expectedTime !== undefined && approvedAt !== expectedTime) return
      // A transient unlink failure must not leave a PASS for a failed review.
      await unlink(target).catch(async () => {
        await unlink(target).catch(() => {
          // Still locked: hold the deletion under the approval lock.
          this.holdPendingRestore(
            entry.workspace,
            { path: relative, content: '' },
            approvedAt,
            true,
            undefined,
            { change: entry.change, runId: entry.run.id },
          )
        })
      })
    }
    // On an ordinary failed publication the saved ERROR record stays; only the
    // approvals it wrote are rolled back.
    if (!onlyApprovals) {
      await removeIfOwned(`.dsh/workflows/records/${store}/${entry.change}/${suffix}`, true)
    }
    const replaced = new Set(restores.map((restore) => restore.path))
    const restored = new Set<string>()
    for (const restore of restores) {
      if (!approvalPaths.includes(restore.path)) continue
      const target = await containedRecordTarget(entry.workspace, restore.path).catch(
        () => undefined,
      )
      if (target === undefined) continue
      // Never overwrite a successor's newer approval: only restore while the
      // current file still belongs to the attempt being rolled back. A cancelled
      // replacement may have unlinked the destination, so restore it too. An
      // unreadable destination is not absent: never overwrite unknown state.
      let current: string | undefined
      try {
        current = await readFile(target, 'utf8')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          // One retry: a transient EBUSY read must not strand the replacement.
          await new Promise((resolve) => setTimeout(resolve, 20))
          current = await readFile(target, 'utf8').catch(() => undefined)
          // Still unreadable: hold the rollback and its staged copy; a retry
          // under this same lock restores them once the destination is readable.
          if (current === undefined) {
            this.holdPendingRestore(entry.workspace, restore, approvalTime, false, undefined, {
              change: entry.change,
              runId: entry.run.id,
            })
            continue
          }
        } else {
          current = undefined
        }
      }
      if (current !== undefined) {
        let currentTime: string | undefined
        try {
          const parsed = JSON.parse(current) as { time?: unknown }
          currentTime = typeof parsed.time === 'string' ? parsed.time : undefined
        } catch {
          continue
        }
        if (approvalTime !== undefined && currentTime !== approvalTime) continue
      }
      // Never bring a fenced run's PASS back: remove this attempt's approval
      // instead, holding the deletion when the file is temporarily locked.
      const savedProducer = restore.producingRunId ?? savedRunId(restore.content)
      if (savedProducer !== undefined && this.fencedRuns.has(savedProducer)) {
        try {
          await unlink(target)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
            this.holdPendingRestore(
              entry.workspace,
              { path: restore.path, content: '' },
              approvalTime,
              true,
              undefined,
              { change: entry.change, runId: entry.run.id },
            )
          }
        }
        const stamp = (approvalTime ?? '').replace(/[^0-9A-Za-z]/g, '')
        for (const staged of [`${restore.path}.${stamp}.orig`, `${restore.path}.orig`]) {
          await unlink(join(entry.workspace, staged)).catch(() => undefined)
        }
        continue
      }
      // A staged same-directory copy restores by rename: no write is needed on
      // a full device. Try this attempt's time-named copy, then the legacy name.
      const stamp = (approvalTime ?? '').replace(/[^0-9A-Za-z]/g, '')
      for (const staged of [`${restore.path}.${stamp}.orig`, `${restore.path}.orig`]) {
        try {
          await rename(join(entry.workspace, staged), target)
          restored.add(restore.path)
          break
        } catch {
          // No staged copy under this name.
        }
      }
      if (restored.has(restore.path)) continue
      // Restore atomically: a failed in-place write under disk pressure must not
      // truncate the previous evidence.
      const temporary = `${target}.restore`
      try {
        await writeFile(temporary, restore.content, 'utf8')
        await rename(temporary, target)
        restored.add(restore.path)
      } catch {
        // Retry once: a transient full disk or lock must not drop the restore.
        await writeFile(temporary, restore.content, 'utf8')
          .then(() => rename(temporary, target))
          .then(() => {
            restored.add(restore.path)
          })
          .catch(async () => {
            await unlink(temporary).catch(() => undefined)
          })
      }
      if (!restored.has(restore.path)) {
        // A readable but write-locked destination must not drop the prior bytes:
        // keep the staged copy and retry the restore under the approval lock.
        this.holdPendingRestore(entry.workspace, restore, approvalTime, false, undefined, {
          change: entry.change,
          runId: entry.run.id,
        })
      }
    }
    for (const relative of approvalPaths) {
      // A replaced approval is never deleted: its restore may still succeed or
      // its staged copy holds the previous bytes for recovery.
      if (replaced.has(relative)) continue
      await removeIfOwned(relative, false, approvalTime)
    }
  }

  /** The live review of this workflow run, regardless of current input changes. */
  liveRunById(runId: string): WorkflowRun | undefined {
    return this.liveByRun.get(runId)
  }

  /** The current attempt's bounded assignment preview, for the live panel. */
  previewFor(runId: string): string | undefined {
    return this.previews.get(runId)
  }

  /** The reviewed-inputs digest the current attempt bound, for coverage identity. */
  digestFor(runId: string): string | undefined {
    return this.digests.get(runId)
  }

  /** The scoped worktree digest the current attempt bound, for whole-scope identity. */
  scopeDigestFor(runId: string): string | undefined {
    return this.scopeDigests.get(runId)
  }

  /** The conflict resolution identity the current attempt bound, if any. */
  conflictAtFor(runId: string): MergeConflictIdentity | undefined {
    return this.conflicts.get(runId)
  }

  /** The run already covering this review, before any snapshot is prepared. */
  liveRun(input: {
    workspace: string
    rule: string
    change: string
    taskId?: string
    phase?: string
    digest?: string
    reviewer?: string
    conflict?: string
  }): WorkflowRun | undefined {
    const exact = this.liveRuns.get(liveIdentity(input))
    if (exact !== undefined) return exact
    // Only a precheck that supplied no digest/reviewer may match the task
    // prefix: an exact caller must bind the complete identity.
    if (input.digest !== undefined || input.reviewer !== undefined) return undefined
    const prefix = `${workspaceStoreKey(input.workspace)}\u0000${input.rule}\u0000${input.change}\u0000${input.taskId ?? ''}\u0000`
    for (const [key, run] of this.liveRuns) {
      if (key.startsWith(prefix)) return run
    }
    return undefined
  }

  /**
   * A live review of the same unit at any input digest, under any rule. Two
   * review rules on one change and unit share the unit's snapshot path (the
   * unit key omits the rule), so a successor must not prepare over a checkout
   * its predecessor is still reading: preparation waits for the settlement and
   * cleanup instead.
   */
  liveUnit(input: {
    workspace: string
    rule: string
    change: string
    taskId?: string
    phase?: string
  }): WorkflowRun | undefined {
    // The live key is `workspace\0rule\0change\0taskId\0phase\0digest\0reviewer`;
    // ownership of the unit path deliberately ignores the rule.
    for (const [key, run] of this.liveRuns) {
      const parts = key.split('\u0000')
      if (!sameWorkspace(parts[0] ?? '', input.workspace)) continue
      if (parts[2] !== input.change) continue
      if (parts[3] !== (input.taskId ?? '')) continue
      if (parts[4] !== (input.phase ?? '')) continue
      return run
    }
    return undefined
  }

  /**
   * A live review of this change that already covers one of these task ids: a
   * pending section run covers its recorded `taskIds`, a per-task run its own
   * id. A run with exactly this coverage is this unit's own successor and is
   * left to the queue's identity check, so a retry is never blocked here. When
   * `definitionId` is given, an admission of that definition wins over a
   * foreign one that happens to intersect first.
   */
  liveCovering(
    workspace: string,
    change: string,
    taskIds: readonly string[],
    definitionId?: string,
  ): WorkflowRun | undefined {
    if (taskIds.length === 0) return undefined
    let foreign: WorkflowRun | undefined
    for (const entry of this.admitted.values()) {
      if (!sameWorkspace(entry.workspace, workspace) || entry.change !== change) continue
      const covered = coverageOf(entry.request)
      if (covered.length === 0) continue
      if (covered.length === taskIds.length && covered.every((id) => taskIds.includes(id))) {
        continue
      }
      if (!covered.some((id) => taskIds.includes(id))) continue
      if (definitionId === undefined || entry.run.definition.id === definitionId) return entry.run
      foreign ??= entry.run
    }
    return foreign
  }

  /**
   * An already-admitted review whose coverage intersects this entry's under a
   * different unit shape: a section and one of its covered tasks must not both
   * admit. Same-shape admissions keep their own identity (a successor attempt
   * for the same unit with a new digest is a legitimate new review).
   */
  private coveringEntry(entry: ScheduledEntry): ScheduledEntry | undefined {
    const covered = coverageOf(entry.request)
    if (covered.length === 0) return undefined
    const entrySection = entry.request.prepared.section !== undefined
    for (const other of this.admitted.values()) {
      if (other === entry) continue
      if (!sameWorkspace(other.workspace, entry.workspace) || other.change !== entry.change)
        continue
      if ((other.request.prepared.section !== undefined) === entrySection) continue
      if (coverageOf(other.request).some((id) => covered.includes(id))) return other
    }
    return undefined
  }

  constructor(
    limits: QueueLimits,
    private readonly host: ReviewSchedulerHost,
  ) {
    this.limits = limits
    this.queue = new ReviewQueue<ScheduledEntry>(limits, {
      start: (entry) => this.start(entry),
      persist: async (entry) => {
        try {
          await this.host.persistReviewAttempts?.(
            entry.workspace,
            entry.run.id,
            entry.request.step.id,
            Math.max(1, entry.file.attempts ?? 0),
            entry.file.failureClass,
          )
        } catch {
          // Attempt facts are diagnostics; they never fail a review.
        }
      },
      fail: async (entry, error, failureClass: FailureClass) => {
        if (this.disposed) return
        if (entry.policyRecoveryActive === true) {
          // A confirmed recovery attempt failed while the original refusal is
          // still authoritative: settle the run without replacing that record.
          const refusal = await this.currentPolicyRefusal(entry).catch(() => undefined)
          if (refusal?.blocked === true) {
            entry.file.failureClass = failureClass
            await this.persistPolicyRecoveryFailure(
              entry,
              failureClass,
              error instanceof Error ? error.message : String(error),
            )
            this.rememberSettled(entry, 'failed')
            return
          }
        }
        if (typeof entry.request.run.context.ownerOverrideGrant === 'string') {
          const at = Date.now()
          const message = error instanceof Error ? error.message : String(error)
          const reason = `the owner-authorized exceptional review attempt failed without a new verdict (${failureClass}): ${message}; the prior blocking verdict is preserved and the failure diagnostic stays on the run`
          const attempts = Math.max(1, entry.file.attempts ?? this.queue.attemptsOf(entry.file.id))
          const policyRefusal = await exceptionalPolicyRefusalEvidence({
            request: { ...entry.request, attempts },
            failureClass,
            error,
            attempts,
          })
          const failed = setRunStatus(
            settleStep(entry.run, entry.request.step.id, 'failed', {
              at,
              reason,
              failureClass,
              attempts,
              ...(policyRefusal === undefined ? {} : { policyRefusal }),
            }),
            'failed',
            at,
            reason,
          )
          await this.host.persistRun(entry.workspace, failed).catch(() => undefined)
          this.host.releaseOwnerOverride?.(entry.run.id)
          this.rememberSettled(
            entry,
            'failed',
            { run: failed, error: message },
            new Date(at).toISOString(),
          )
          return
        }
        const failure = await recordReviewFailure({
          ...this.attemptRequest(entry),
          error: error instanceof Error ? error.message : String(error),
          failureClass,
          publishedAt: Date.now(),
        }).catch(() => undefined)
        if (failure === undefined) {
          this.rememberSettled(entry, 'failed')
          return
        }
        if (!this.disposed)
          this.host.onRecordedReview?.(entry.workspace, failure, entry.request.step.id)
        await this.host.persistRun(entry.workspace, failure.run).catch(() => undefined)
        this.rememberSettled(entry, 'failed', failure, failure.record?.settledAt)
      },
      settled: async (entry, state, info) => {
        // A fence that landed while the final publication was awaiting is
        // authoritative: never deliver the verdict it removed.
        const fenced = this.fenced.has(entry.run.id)
        this.fenced.delete(entry.run.id)
        if (fenced) {
          // A fence that lands during the final queue write never reached the
          // publish cleanup: remove only the approvals this attempt wrote, and
          // await it so the staged backup outlives the rollback.
          const written = this.attemptApprovals.get(entry.run.id)
          await this.discardFencedRecord(
            entry,
            written?.paths ?? [],
            written?.time,
            false,
            written?.restores ?? [],
          )
        }
        this.attemptApprovals.delete(entry.run.id)
        const settled = fenced ? undefined : this.lastSettled.get(entry.run.id)
        // A quarantined run keeps its slot, key, live dedupe entry, and
        // snapshot until teardown confirms; the quarantine callback releases
        // them, then discards the snapshot.
        if (info?.quarantined !== true) {
          // Release the live slot only after its checkout is gone: a successor
          // must not prepare the stable unit path while this cleanup can still
          // delete it.
          await this.host
            .discardSnapshot(entry.workspace, entry.snapshotKey, entry.run.id)
            .catch(() => undefined)
          this.forgetLive(entry.run.id)
          this.admitted.delete(entry.run.id)
        }
        this.previews.delete(entry.run.id)
        this.digests.delete(entry.run.id)
        this.scopeDigests.delete(entry.run.id)
        this.conflicts.delete(entry.run.id)
        this.lastSettled.delete(entry.run.id)
        if (
          !fenced &&
          info?.quarantined !== true &&
          state === 'completed' &&
          entry.request.step.review?.phase === 'integration'
        ) {
          const reconciled = await reconcileConflictObligation({
            workspace: entry.workspace,
            change: entry.change,
          }).catch((error: unknown) => ({
            cleared: false,
            reason: error instanceof Error ? error.message : String(error),
          }))
          // A failed write leaves the durable marker in place; the next status
          // read or stored-PASS reuse retries the same reconciliation.
          if (!reconciled.cleared && reconciled.reason !== undefined) {
            entry.file.detail = reconciled.reason.slice(0, 500)
          }
        }
        if (!this.disposed) {
          this.host.onSettled?.({
            workspace: entry.workspace,
            run: entry.run,
            state: fenced ? 'discarded' : state,
            attempt: Math.max(1, entry.file.attempts ?? 1),
            stepId: entry.request.step.id,
            digest: entry.digest,
            ...(entry.request.prepared.scopeDigest === undefined
              ? {}
              : { scopeDigest: entry.request.prepared.scopeDigest }),
            ...(entry.request.prepared.resolutionRevision === undefined
              ? {}
              : { conflictAt: entry.request.prepared.resolutionRevision.conflictAt }),
            settledAt:
              settled?.settledAt === undefined ? Date.now() : Date.parse(settled.settledAt),
            findings: fenced ? 0 : (settled?.findings ?? 0),
            classes: fenced ? [] : (settled?.classes ?? []),
            ...(fenced || settled?.recordPath === undefined
              ? {}
              : { recordPath: settled.recordPath }),
            ...(fenced || settled?.verdict === undefined ? {} : { verdict: settled.verdict }),
          })
        }
      },
      now: () => new Date(),
    })
  }

  /** The queue's start hook: start the target and report once it is live. */
  private async start(entry: ScheduledEntry): Promise<void> {
    // A retry replaces the preview; clearing it before the first await means a
    // poll during preparation can never show the previous attempt's assignment.
    this.previews.delete(entry.run.id)
    await this.reprepareIfChanged(entry)
    if (!this.queue.owns(entry.file.id)) return
    if (!entry.baselineCaptured) {
      // Start-eligible means the predecessor has settled: this record is the
      // publication baseline, and a retry keeps it rather than re-reading it.
      entry.baselineCaptured = true
      entry.baseline = {
        fingerprint: await readReviewRecordFingerprint(entry.workspace, entry.request),
      }
      entry.request = { ...entry.request, baseline: entry.baseline }
    }
    if (this.disposed || !this.queue.owns(entry.file.id)) return
    const refusal = await this.currentPolicyRefusal(entry)
    let policyChanged = false
    if (refusal?.blocked === true) {
      const binding = this.policyBindingFor(entry, refusal)
      if (this.host.policyRecovery?.match(binding, entry.run.id) === true) {
        entry.policyRecovery = binding
      } else {
        await this.settleStoredVerdict(entry, {
          record: refusal.record,
          verdict: 'ERROR',
          digest: refusal.record.digest,
          recordPath: refusal.recordPath,
          covered:
            refusal.record.taskIds ??
            (refusal.record.taskId === undefined ? [] : [refusal.record.taskId]),
        })
        return
      }
    } else if (refusal !== undefined) {
      // A verified material change to the reviewed inputs permits ordinary
      // admission; the prior refusal no longer covers the current inputs.
      policyChanged = true
    }
    // A settled verdict on the digest this attempt would review is final: a
    // queued or supervisor retry must not start another reviewer on unchanged
    // inputs. An unconsumed explicit request stays the owner's fresh round, so a
    // rejected stored PASS leaves it to dispatch instead of consuming it.
    const stored = await this.storedVerdictFor(
      entry,
      entry.policyRecovery !== undefined,
      policyChanged,
      refusal,
    )
    if (stored === 'stale-override') {
      await this.settleStaleOverride(entry)
      return
    }
    if (stored !== undefined && (await this.settleStoredVerdict(entry, stored))) return
    // The stored-verdict read may have awaited; disposal or a successor can
    // land while it is pending, so ownership is checked again before start.
    if (this.disposed || !this.queue.owns(entry.file.id)) return
    if (entry.policyRecovery !== undefined) {
      const binding = entry.policyRecovery
      const consumed = this.host.policyRecovery?.consume(binding, entry.run.id) === true
      if (!consumed) {
        const refusal = await this.currentPolicyRefusal(entry)
        if (refusal !== undefined) {
          await this.settleStoredVerdict(entry, {
            record: refusal.record,
            verdict: 'ERROR',
            digest: refusal.record.digest,
            recordPath: refusal.recordPath,
            covered:
              refusal.record.taskIds ??
              (refusal.record.taskId === undefined ? [] : [refusal.record.taskId]),
          })
          return
        }
      } else {
        entry.policyRecoveryActive = true
      }
    }
    entry.started = true
    // A fresh provider attempt needs a fresh settlement identity. A resumed run
    // keeps its run id, and a restarted queue restarts its attempt count, so
    // neither is unique across process boundaries.
    entry.settlementId = randomUUID()
    // Capture the checkout's own unit thread before the attempt, so a runtime
    // without trusted metadata can still only ever claim `inferred`.
    entry.threadBefore = threadIdOf(
      await readReviewThreadEntry(reviewCwdOf(entry), entry.snapshotKey).catch(() => undefined),
    )
    // Each attempt reads the live timeout once and stamps it on its request, so
    // both the activation deadline and the settlement use the same value.
    const timeoutMs = this.host.readTimeoutMs?.() ?? entry.request.timeoutMs
    entry.request = { ...entry.request, timeoutMs }
    // The attempt's own record carries the transport attempt it settled.
    await this.host
      .resetReviewActivation?.(entry.workspace, entry.run.id, entry.request.step.id)
      .catch(() => undefined)
    entry.activationAt = undefined
    const attemptRequest = this.attemptRequest(entry)
    const attemptSignal =
      attemptRequest.signal === undefined
        ? entry.cancel.signal
        : AbortSignal.any([attemptRequest.signal, entry.cancel.signal])
    let attempt: Awaited<ReturnType<typeof beginReviewAttempt>>
    // The final publication check and the provider dispatch share the approval
    // lock: no settlement can land between recognizing unchanged inputs and
    // handing the attempt to the provider. A stored PASS rejected by the step
    // contract is evaluated here and then dispatches without re-reading itself.
    const gate = await this.withApprovalLock(entry.workspace, async () => {
      if (this.disposed || !this.queue.owns(entry.file.id)) return { kind: 'stopped' as const }
      const latest = await this.storedVerdictFor(
        entry,
        entry.policyRecovery !== undefined,
        policyChanged,
        refusal,
      )
      if (latest === 'stale-override') return { kind: 'stale' as const }
      if (latest?.verdict === 'PASS') {
        if (await this.settleStoredVerdict(entry, latest)) return { kind: 'settled' as const }
      } else if (latest !== undefined) {
        return { kind: 'stored' as const, stored: latest }
      }
      return {
        kind: 'attempt' as const,
        attempt: await beginReviewAttempt({
          ...attemptRequest,
          signal: attemptSignal,
          cancelled: () => entry.cancel.signal.aborted || attemptRequest.cancelled?.() === true,
        }),
      }
    })
    if (gate.kind === 'stopped' || gate.kind === 'settled') return
    if (gate.kind === 'stale') {
      await this.settleStaleOverride(entry)
      return
    }
    if (gate.kind === 'stored') {
      await this.settleStoredVerdict(entry, gate.stored)
      return
    }
    attempt = gate.attempt
    // Disposal can land while the asynchronous preparation reads its inputs.
    if (this.disposed || !this.queue.owns(entry.file.id)) {
      void attempt.result.catch(() => undefined)
      return
    }
    this.digests.set(entry.run.id, entry.digest)
    if (entry.request.prepared.scopeDigest !== undefined) {
      this.scopeDigests.set(entry.run.id, entry.request.prepared.scopeDigest)
    }
    if (attempt.promptPreview !== undefined) {
      this.previews.set(entry.run.id, attempt.promptPreview)
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    // The confirmed activation of this attempt: only the runner's own
    // confirmation supplies it, never the startup wait alone.
    let activationAt: number | undefined
    try {
      // The acceptance deadline is cleared only by this success, after the
      // provider activation is published; a failed start reaches the queue's
      // classifier and keeps its deadline across the retry backoff. A hanging
      // activation must not outlive the timeout: publish and quarantine it.
      const started = await new Promise<'started' | 'timeout'>((resolve, reject) => {
        timer = setTimeout(() => resolve('timeout'), timeoutMs)
        attempt.started.then(
          (confirmedAt) => {
            activationAt = confirmedAt
            entry.activationAt = confirmedAt
            resolve('started')
          },
          (error: unknown) => reject(error),
        )
      })
      if (started === 'timeout') {
        if (this.disposed || !this.queue.owns(entry.file.id)) return
        void attempt.result.catch(() => undefined)
        if (
          entry.policyRecoveryActive === true &&
          (await this.currentPolicyRefusal(entry).catch(() => undefined))?.blocked === true
        ) {
          entry.file.failureClass = 'timeout'
          await this.persistPolicyRecoveryFailure(
            entry,
            'timeout',
            'provider activation timed out before the reviewer started; the reviewer could not be confirmed cancelled',
          )
          this.rememberSettled(entry, 'failed')
          this.quarantine(entry, 'failed')
          return
        }
        if (typeof entry.request.run.context.ownerOverrideGrant === 'string') {
          await this.settleExceptionalWithoutVerdict(
            entry,
            'provider activation timed out before the reviewer started; the reviewer could not be confirmed cancelled, so its review slot stays held until teardown completes',
            'timeout',
            true,
          )
          return
        }
        const failure = await recordReviewFailure({
          ...this.attemptRequest(entry),
          error:
            'provider activation timed out before the reviewer started; the reviewer could not be confirmed cancelled, so its review slot stays held until teardown completes',
          failureClass: 'timeout',
          publishedAt: Date.now(),
        }).catch(() => undefined)
        if (failure !== undefined) {
          if (!this.disposed)
            this.host.onRecordedReview?.(entry.workspace, failure, entry.request.step.id)
          await this.host.persistRun(entry.workspace, failure.run).catch(() => undefined)
        }
        const state: SettledRunState = failure?.discarded === true ? 'discarded' : 'failed'
        this.rememberSettled(entry, state, failure, failure?.record?.settledAt)
        this.quarantine(entry, state)
        return
      }
      if (activationAt !== undefined) {
        await this.host
          .persistReviewPhases?.(
            entry.workspace,
            entry.run.id,
            entry.request.step.id,
            { activationAt },
            false,
            true,
          )
          .catch(() => undefined)
      }
    } catch (error) {
      // The queue classifies this start failure and decides retry or terminal
      // settlement; the background attempt publishes nothing. A rejected start
      // must not offer its assignment during the retry delay.
      this.previews.delete(entry.run.id)
      void attempt.result.catch(() => undefined)
      if (this.fenced.has(entry.run.id)) {
        if (await this.teardownConfirmed(entry)) await this.queue.complete(entry, 'discarded')
        else this.quarantine(entry, 'discarded')
        return
      }
      // The rejected start consumed no settlement: refresh an older baseline
      // before the retry, so its own settlement is not fenced out as stale by
      // an unrelated newer thread.
      await this.refreshThreadBaseline(entry)
      throw error
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
    void this.finish(entry, attempt)
  }

  /**
   * The settled verdict at the digest this attempt would review, if one exists:
   * a matching PASS is reused, and a FINDINGS or terminal ERROR settles the
   * unit. The record's own digest is computed by the same formula the attempt
   * would record, so a retry of unchanged inputs is recognized exactly.
   */
  private async currentPolicyRefusal(entry: ScheduledEntry) {
    const request = entry.request
    if (request.step.review === undefined) return undefined
    const recordId = request.prepared.section?.recordId ?? entry.taskId
    const listRuns = this.host.listRuns
    return policyRefusalFor({
      workspace: entry.workspace,
      definition: request.definition,
      step: request.step,
      change: entry.change,
      ...(recordId === undefined ? {} : { recordId }),
      ...(request.prepared.section === undefined
        ? {}
        : { covered: request.prepared.section.covered.map((task) => task.id) }),
      ...(request.prepared.resolutionRevision === undefined
        ? {}
        : { conflictAt: request.prepared.resolutionRevision.conflictAt }),
      ...(request.signal === undefined ? {} : { signal: request.signal }),
      ...(listRuns === undefined ? {} : { readRuns: () => listRuns(entry.workspace) }),
    }).catch(() => undefined)
  }

  private policyBindingFor(
    entry: ScheduledEntry,
    refusal: NonNullable<Awaited<ReturnType<ReviewScheduler['currentPolicyRefusal']>>>,
  ): PolicyRecoveryBinding {
    const record = refusal.record
    return {
      workspace: entry.workspace,
      change: entry.change,
      rule: entry.rule,
      recordPath: refusal.recordPath,
      recordDigest: record.digest,
      recordError: record.error ?? '',
      inputDigest: record.refusalInputDigest ?? record.scopeDigest ?? record.digest,
      reviewerFingerprint: policyReviewerFingerprint(entry.request.reviewer),
    }
  }

  private async storedVerdictFor(
    entry: ScheduledEntry,
    policyAuthorized = false,
    policyChanged = false,
    policyRefusal?: PolicyRefusalAdmission,
  ): Promise<SettledReviewRound | 'stale-override' | undefined> {
    const request = entry.request
    if (request.step.review === undefined) return undefined
    const ownerGranted = typeof request.run.context.ownerOverrideGrant === 'string'
    const recordId = request.prepared.section?.recordId ?? entry.taskId
    const digest = preparedReviewDigest(request.prepared, request.step)
    const settled = await readSettledReviewRound({
      workspace: entry.workspace,
      definition: request.definition,
      step: request.step,
      change: entry.change,
      ...(recordId === undefined ? {} : { recordId }),
      ...(request.prepared.section === undefined
        ? {}
        : { covered: request.prepared.section.covered.map((task) => task.id) }),
      ...(request.prepared.resolutionRevision === undefined
        ? {}
        : { conflictAt: request.prepared.resolutionRevision.conflictAt }),
      // A whole-scope record is due only at its prepared digest or its scoped
      // worktree binding: an unrelated file moving the full tree leaves a
      // scoped record current.
      ...(request.step.review.scope === 'task'
        ? {}
        : {
            digests: [digest],
            ...(request.prepared.scopeDigest === undefined
              ? {}
              : { scopeDigests: [request.prepared.scopeDigest] }),
          }),
    }).catch(() => undefined)
    let effective = settled
    let bindingDigest = digest
    let bindingScope: string | undefined
    // A single-task section upgraded from a task-scoped record keeps that
    // record authoritative at its original binding until a section verdict
    // replaces it: a current task FINDINGS or terminal ERROR still suppresses.
    if (
      effective === undefined &&
      request.prepared.section !== undefined &&
      request.prepared.section.covered.length === 1
    ) {
      const only = request.prepared.section.covered[0]
      if (only !== undefined) {
        const candidate = await readSettledReviewRound({
          workspace: entry.workspace,
          definition: request.definition,
          step: request.step,
          change: entry.change,
          recordId: only.id,
        }).catch(() => undefined)
        if (candidate !== undefined && candidate.verdict !== 'PASS') {
          const taskDigest = preparedReviewDigest(
            { ...request.prepared, section: undefined },
            request.step,
          )
          const candidateScope =
            typeof candidate.record.scopeDigest === 'string'
              ? candidate.record.scopeDigest
              : undefined
          const legacyScope =
            candidateScope === undefined
              ? undefined
              : await this.host.legacyTaskScopeDigest?.(request, only.id).catch(() => undefined)
          const fresh =
            candidateScope !== undefined
              ? request.prepared.scopeDigest === candidateScope ||
                candidate.digest === taskDigest ||
                (legacyScope !== undefined && legacyScope === candidateScope)
              : candidate.digest === taskDigest
          if (fresh) {
            effective = candidate
            bindingDigest = taskDigest
            bindingScope = legacyScope
          }
        }
      }
    }
    if (effective === undefined) return ownerGranted ? 'stale-override' : undefined
    // An accepted PASS is historical coverage even after a later source write:
    // the evidence contract validates its portable approvals, not a new digest.
    if (effective.verdict === 'PASS') return effective
    const recordScope =
      typeof effective.record.scopeDigest === 'string' ? effective.record.scopeDigest : undefined
    // Any other verdict suppresses only while its applicable binding matches:
    // scopeDigest when recorded, otherwise the prepared reviewed digest.
    const matched =
      (recordScope !== undefined &&
        (request.prepared.scopeDigest === recordScope ||
          (bindingScope !== undefined && bindingScope === recordScope))) ||
      effective.digest === bindingDigest
        ? effective
        : undefined
    if (matched === undefined) return ownerGranted ? 'stale-override' : undefined
    const disposition = reviewDisposition({ settled: matched })
    if (disposition === 'due') return undefined
    if (isCyberPolicyRecord(matched.record)) {
      return policyAuthorized || policyChanged ? undefined : matched
    }
    if (
      policyAuthorized &&
      policyRefusal?.basis === 'run-diagnostic' &&
      policyRefusal.blocked === true &&
      policyRefusal.recordPath === matched.recordPath &&
      policyRefusal.record.digest === matched.digest &&
      policyRefusal.recordFingerprint === policyRecordFingerprint(matched.record)
    ) {
      return undefined
    }
    // A direct owner confirmation authorizes one exceptional unchanged round;
    // the host revalidates it against the exact settled verdict here, under the
    // scheduler's admission synchronization and immediately before activation.
    if (
      (disposition === 'needs_repair' || disposition === 'review_error') &&
      this.host.ownerOverrideApplies?.(request.run.id, request, matched, {
        digest: bindingDigest,
        ...(bindingScope === undefined
          ? request.prepared.scopeDigest === undefined
            ? {}
            : { scopeDigest: request.prepared.scopeDigest }
          : { scopeDigest: bindingScope }),
        matchedByDigest: effective.digest === bindingDigest,
      }) === true
    ) {
      return undefined
    }
    return matched
  }

  private async settleStaleOverride(entry: ScheduledEntry): Promise<void> {
    const now = Date.now()
    const reason =
      'the owner-authorized exceptional round no longer matches the settled verdict and reviewed inputs; no reviewer started; start a separate ordinary round for the changed inputs'
    const failedRun = setRunStatus(
      settleStep(entry.run, entry.request.step.id, 'failed', { at: now, reason }),
      'failed',
      now,
      reason,
    )
    await this.host.persistRun(entry.workspace, failedRun).catch(() => undefined)
    this.host.releaseOwnerOverride?.(entry.run.id)
    this.lastSettled.set(entry.run.id, {
      state: 'failed',
      settledAt: new Date(now).toISOString(),
      findings: 0,
      classes: [],
    })
    await this.queue.complete(entry, 'failed')
  }

  /**
   * Settle the queued attempt from the stored record without a new reviewer.
   * Returns false when a stored PASS was rejected by the step contract with no
   * replacement verdict: no round is settled, so the caller dispatches.
   */
  private async settleStoredVerdict(
    entry: ScheduledEntry,
    settled: SettledReviewRound,
  ): Promise<boolean> {
    const now = Date.now()
    if (settled.verdict === 'PASS') {
      // The shared stored-round path settles the step exactly as a later close
      // would, so a PASS that landed during the backoff needs no reviewer.
      const settledRun = await settleStoredReviewRound({
        run: entry.run,
        definition: entry.request.definition,
        step: entry.request.step,
        context: entry.request.context,
        settled,
        now,
      })
      const settledStep = settledRun.steps.find((step) => step.id === entry.request.step.id)
      const accepted = settledStep?.state === 'done'
      // A local PASS whose portable approval is missing or nonmatching is not a
      // settlement: leave the unit eligible for an ordinary round.
      if (!accepted && settledStep?.settlement === undefined) return false
      const run = accepted ? consumeReviewRequest(settledRun) : settledRun
      const persisted = await this.host.persistRun(entry.workspace, run).then(
        () => true,
        () => false,
      )
      if (persisted && accepted) {
        this.host.onRecordedReview?.(
          entry.workspace,
          { run, record: settled.record, recordPath: settled.recordPath },
          entry.request.step.id,
        )
      }
      // Verification may reject a stored PASS (a section whose coverage does not
      // match, or a replacement publication): report the settlement the step
      // actually carries, never the refused PASS candidate.
      const step = run.steps.find((candidate) => candidate.id === entry.request.step.id)
      const evidence = step?.evidence
      const recordId = entry.request.prepared.section?.recordId ?? entry.taskId
      const winner =
        accepted || step?.settlement === undefined
          ? undefined
          : await readSettledReviewRound({
              workspace: entry.workspace,
              definition: entry.request.definition,
              step: entry.request.step,
              change: entry.change,
              ...(recordId === undefined ? {} : { recordId }),
              ...(entry.request.prepared.section === undefined
                ? {}
                : {
                    covered: entry.request.prepared.section.covered.map((task) => task.id),
                  }),
              ...(entry.request.step.review?.scope === 'task'
                ? {}
                : {
                    digests: [settled.digest],
                    ...(settled.record.scopeDigest === undefined
                      ? {}
                      : { scopeDigests: [settled.record.scopeDigest] }),
                  }),
            }).catch(() => undefined)
      const winnerVerdict = winner?.verdict ?? step?.settlement?.verdict
      this.lastSettled.set(entry.run.id, {
        state: accepted ? 'completed' : 'failed',
        ...(evidence?.kind === 'record' && evidence.path !== undefined
          ? { recordPath: evidence.path }
          : {}),
        ...(settled.record.settledAt === undefined ? {} : { settledAt: settled.record.settledAt }),
        ...(accepted
          ? { verdict: 'PASS' as const }
          : winnerVerdict === undefined || winnerVerdict === 'PASS'
            ? {}
            : { verdict: winnerVerdict }),
        findings: accepted
          ? settled.record.findings.length
          : (winner?.record.findings.length ?? step?.settlement?.findings ?? 0),
        classes: accepted
          ? concentratedFindingClasses(settled.record.findings).classes
          : winner === undefined
            ? []
            : concentratedFindingClasses(winner.record.findings).classes,
      })
      await this.queue.complete(entry, accepted ? 'completed' : 'failed')
      return true
    }
    // A FINDINGS or terminal ERROR leaves the unit due: the run stays blocked
    // so the next close reuses the persisted settlement instead of dispatching
    // another reviewer at the unchanged digest.
    const findings = settled.record.findings.length
    const policy = isCyberPolicyRecord(settled.record)
    const remedy = policy
      ? `the provider refused this review under its cybersecurity policy; repeating the unchanged request is suspended. A revised eligible review or a deliberate operator-confirmed recovery (run /workflows retry-policy <runId> for the refused run ${settled.record.runId ?? '<runId>'}) after the external issue is resolved can start a new round`
      : settled.verdict === 'FINDINGS'
        ? `${FINDINGS_REPAIR_GUIDANCE}, then re-review the repaired unit`
        : 'address the failure; an unchanged ordinary round is suppressed until the reviewed inputs change or the owner authorizes an exception'
    const detail =
      !policy && settled.verdict === 'ERROR' && typeof settled.record.error === 'string'
        ? `: ${settled.record.error.slice(0, 160)}`
        : ''
    const failureClass =
      settled.verdict === 'ERROR' && typeof settled.record.failureClass === 'string'
        ? ` (${settled.record.failureClass})`
        : ''
    const reason = policy
      ? `the review is settled on ERROR${failureClass} at digest ${settled.digest} (record ${settled.recordPath}); ${policyRefusalGuidance(settled.record, settled.recordPath)}; ${remedy}`
      : settled.verdict === 'FINDINGS'
        ? `the review is settled on FINDINGS (${String(findings)} P0/P1) at digest ${settled.digest} (record ${settled.recordPath})${concentratedClassSuffix(settled.record.findings)}; ${remedy}`
        : `the review is settled on ERROR${failureClass} at digest ${settled.digest} (record ${settled.recordPath})${detail}${concentratedClassSuffix(settled.record.findings)}; ${remedy}`
    const settledRun = setRunStatus(
      settleStep(entry.run, entry.request.step.id, 'blocked', {
        at: now,
        reason,
        evidence: { kind: 'record', path: settled.recordPath, digest: settled.digest },
        // The structured settlement lets the next close recognize an unchanged
        // record and keep this reason and timestamp.
        settlement: {
          verdict: settled.verdict,
          findings,
          classes: concentratedClassText(concentratedFindingClasses(settled.record.findings)) ?? '',
        },
        ...(typeof settled.record.failureClass === 'string'
          ? { failureClass: settled.record.failureClass }
          : {}),
      }),
      'blocked',
      now,
      reason,
    )
    const run = isCyberPolicyRecord(settled.record) ? consumeReviewRequest(settledRun) : settledRun
    await this.host.persistRun(entry.workspace, run).catch(() => undefined)
    this.lastSettled.set(entry.run.id, {
      state: 'failed',
      recordPath: settled.recordPath,
      verdict: settled.verdict,
      findings,
      classes: concentratedFindingClasses(settled.record.findings).classes,
      ...(settled.record.settledAt === undefined ? {} : { settledAt: settled.record.settledAt }),
    })
    await this.queue.complete(entry, 'failed')
    return true
  }

  /** Re-check and re-prepare a queued entry's inputs exactly once. */
  private async reprepareIfChanged(entry: ScheduledEntry): Promise<void> {
    if (!entry.waited || entry.reprepare === undefined) return
    const outcome = await entry.reprepare(entry.reprepared)
    if (this.disposed || !this.queue.owns(entry.file.id)) {
      // A replacement snapshot may have been built after disposal; release it.
      await this.host
        .discardSnapshot(entry.workspace, entry.snapshotKey, entry.run.id)
        .catch(() => undefined)
      return
    }
    if (outcome.kind === 'unchanged') return
    const identity = queueIdentity({
      workspace: entry.workspace,
      rule: entry.rule,
      change: entry.change,
      ...(entry.taskId === undefined ? {} : { taskId: entry.taskId }),
      ...(entry.phase === undefined ? {} : { phase: entry.phase }),
      digest: outcome.digest,
      reviewer: entry.request.reviewer.id,
      ...(() => {
        const conflict = conflictKey(conflictOfPrepared(outcome.prepared))
        return conflict === undefined ? {} : { conflict }
      })(),
    })
    const replaced = await this.queue.replaceIdentity(entry, identity)
    if (!replaced.replaced) {
      // A live successor already holds the new identity; the queue settled
      // this entry as its duplicate and its follower proceeds. Persist a
      // terminal durable state so the discarded run cannot be advanced again.
      const settled = settleStep(entry.request.run, entry.request.step.id, 'failed', {
        at: Date.now(),
        reason:
          'a live successor already holds this review identity; this queued entry was discarded without replacing its record',
      })
      await this.host.persistRun(entry.workspace, settled).catch(() => undefined)
      return
    }
    entry.reprepared = true
    entry.request = {
      ...entry.request,
      prepared: outcome.prepared,
      ...(outcome.task === undefined ? {} : { task: outcome.task }),
    }
    if (outcome.prepared.scopeDigest === undefined) this.scopeDigests.delete(entry.run.id)
    else this.scopeDigests.set(entry.run.id, outcome.prepared.scopeDigest)
    const replacedConflict = conflictOfPrepared(outcome.prepared)
    if (replacedConflict === undefined) this.conflicts.delete(entry.run.id)
    else this.conflicts.set(entry.run.id, replacedConflict)
    this.rememberLive(entry, outcome.liveDigest)
  }

  /** Settle a finished attempt: retry (publishing nothing) or publish once. */
  private async finish(entry: ScheduledEntry, attempt: ReviewAttemptHandle): Promise<void> {
    const outcome = await this.withThreadEvidence(entry, await attempt.result)
    // A start failure, cancellation, or re-preparation collision already
    // settled this entry; its attempt must not publish a second verdict.
    if (!this.queue.owns(entry.file.id)) return
    // The unit's thread entry is durable before the checkout can be discarded;
    // a failed merge never fails the settlement.
    await this.preserveAttemptThread(entry)
    if (this.fenced.has(entry.run.id)) {
      // The run settled completed-soft without its review: the late verdict is
      // discarded, never published over the terminal state or retried.
      if (await this.teardownConfirmed(entry)) await this.queue.complete(entry, 'discarded')
      else this.quarantine(entry, 'discarded')
      return
    }
    const result = outcome.result
    if (
      result.kind === 'failure' &&
      entry.policyRecoveryActive === true &&
      (await this.currentPolicyRefusal(entry))?.blocked === true
    ) {
      // The operator authorized exactly one activation attempt. A transient
      // failure settles this run once with its own diagnostics, with no retry,
      // no fallback, and no replacement record over the authoritative refusal.
      entry.file.failureClass = result.failureClass
      await this.persistPolicyRecoveryFailure(
        entry,
        result.failureClass,
        result.error ?? 'the authorized policy recovery attempt failed',
      )
      this.rememberSettled(entry, 'failed')
      if (await this.teardownConfirmed(entry)) await this.queue.complete(entry, 'failed')
      else this.quarantine(entry, 'failed')
      return
    }
    if (
      result.kind === 'failure' &&
      result.transient &&
      this.queue.attemptsOf(entry.file.id) < this.limits.maxAttempts
    ) {
      if (!(await this.teardownConfirmed(entry))) {
        // A possibly-still-running child owns the key and snapshot.
        // Disposal during that await must not publish or restore the live key.
        if (this.disposed || !this.queue.owns(entry.file.id)) return
        await this.publishAndQuarantine(entry, withUnconfirmedTeardown(outcome), Date.now())
        return
      }
      if (this.disposed || !this.queue.owns(entry.file.id)) return
      const failure: ClassifiedFailure = {
        failureClass: result.failureClass,
        transient: true,
        ...(result.retryAfterMs === undefined ? {} : { retryAfterMs: result.retryAfterMs }),
      }
      // A failed product attempt hands the unit to its configured fallback so a
      // dead provider stops costing rounds.
      const nextReviewer = this.host.nextReviewer?.(entry.request.reviewer)
      if (nextReviewer !== undefined) {
        entry.request = { ...entry.request, reviewer: nextReviewer }
      }
      entry.waited = true
      // A stopped reviewer's assignment is not offered during backoff.
      this.previews.delete(entry.run.id)
      await this.queue.scheduleRetry(
        entry,
        failure,
        result.error === undefined ? undefined : new Error(result.error),
      )
      return
    }
    await this.publishAndSettle(entry, outcome)
  }

  /** The request stamped with the transport attempts this settlement used. */
  /** Preserve the prior verdict when an exceptional attempt ends without one. */
  private async completeJournalPaths(
    workspace: string,
    change: string,
    runId: string,
    journalPaths: readonly string[],
  ): Promise<void> {
    if (journalPaths.length === 0) {
      await settlePendingPublication(workspace, change, runId).catch(() => undefined)
      return
    }
    const pendingPaths = new Set(
      [...this.pendingRestores.values()]
        .filter((pending) => pending.workspace === workspace)
        .map((pending) => pending.path),
    )
    for (const path of journalPaths) {
      if (pendingPaths.has(path)) continue
      await completePendingPublicationPath(workspace, path, { change, runId }).catch(
        () => undefined,
      )
    }
  }

  /** Preserve the prior verdict when an exceptional attempt ends without one. */
  private async settleExceptionalWithoutVerdict(
    entry: ScheduledEntry,
    error: string,
    failureClass: string,
    quarantine: boolean,
  ): Promise<void> {
    const at = Date.now()
    const request = this.attemptRequest(entry)
    const attempts = request.attempts ?? 1
    const policyRefusal = await exceptionalPolicyRefusalEvidence({
      request: { ...request, attempts },
      failureClass,
      error,
      attempts,
    })
    const reason = `the owner-authorized exceptional review attempt failed without a new verdict (${failureClass}): ${error}; the prior blocking verdict is preserved and the failure diagnostic stays on the run`
    const failed = setRunStatus(
      settleStep(entry.run, entry.request.step.id, 'failed', {
        at,
        reason,
        failureClass,
        attempts,
        ...(policyRefusal === undefined ? {} : { policyRefusal }),
      }),
      'failed',
      at,
      reason,
    )
    await this.host.persistRun(entry.workspace, failed).catch(() => undefined)
    this.host.releaseOwnerOverride?.(entry.run.id)
    this.lastSettled.set(entry.run.id, {
      state: 'failed',
      settledAt: new Date(at).toISOString(),
      findings: 0,
      classes: [],
    })
    if (quarantine) this.quarantine(entry, 'failed')
    else await this.queue.complete(entry, 'failed')
  }

  private attemptRequest(entry: ScheduledEntry): ReviewRunInput {
    return {
      ...entry.request,
      attempts: Math.max(1, entry.file.attempts ?? this.queue.attemptsOf(entry.file.id)),
    }
  }

  /**
   * Settle an authorized recovery attempt as an unsuccessful run without
   * publishing a replacement review record over the authoritative refusal.
   */
  private async persistPolicyRecoveryFailure(
    entry: ScheduledEntry,
    failureClass: FailureClass,
    detail: string,
  ): Promise<void> {
    if (this.disposed) return
    const at = Date.now()
    const reason = `the authorized policy recovery attempt failed (${failureClass}): ${detail.slice(0, 200)}; the previous CYBER_POLICY refusal remains authoritative and no new review record was published`
    const failed = consumeReviewRequest(
      setRunStatus(
        settleStep(entry.run, entry.request.step.id, 'failed', {
          at,
          reason,
          failureClass,
          attempts: Math.max(1, entry.file.attempts ?? this.queue.attemptsOf(entry.file.id)),
        }),
        'failed',
        at,
        reason,
      ),
    )
    await this.host.persistRun(entry.workspace, failed).catch(() => undefined)
  }

  /**
   * Attempt-specific thread evidence: trusted provider metadata wins; without
   * it the checkout's map is compared (never `resumed`) or the fields are omitted.
   */
  private async withThreadEvidence(
    entry: ScheduledEntry,
    outcome: ReviewAttemptOutcome,
  ): Promise<ReviewAttemptOutcome> {
    if (outcome.thread !== undefined) return outcome
    const after = await readReviewThreadEntry(reviewCwdOf(entry), entry.snapshotKey).catch(
      () => undefined,
    )
    const id = threadIdOf(after)
    if (id === undefined || entry.threadBefore === id) return outcome
    return { ...outcome, thread: { id, reuse: 'inferred' } }
  }

  /**
   * A rejected activation start settles nothing, so its baseline may be older
   * than the durable map. Raise it before the queue retries: the retry's own
   * settlement must not be rejected as stale by an unrelated newer thread.
   */
  private async refreshThreadBaseline(entry: ScheduledEntry): Promise<void> {
    const sequence = entry.request.prepared.threadSequence
    const durable = await readReviewThreadSequenceStrict(entry.workspace, entry.snapshotKey).catch(
      () => undefined,
    )
    if (durable === undefined) return
    // An unknown baseline is not zero: a readable durable sequence, including
    // zero, is stored so the successful attempt can preserve its thread.
    if (sequence !== undefined && durable <= sequence) return
    entry.request = {
      ...entry.request,
      prepared: { ...entry.request.prepared, threadSequence: durable },
    }
  }

  /** Merge the attempt's unit thread before the checkout is discarded; best effort. */
  private async preserveAttemptThread(entry: ScheduledEntry): Promise<void> {
    if (this.host.preserveThreads === undefined) return
    const sequence = entry.request.prepared.threadSequence
    // An unprovable baseline (a transient durable-map fault at preparation)
    // skips the merge: a false zero could replace a newer durable thread, and
    // the verdict itself never depends on the conversation map.
    if (sequence === undefined) return
    // A retry of the same run is a distinct settlement even when it resumes the
    // same provider thread: the run id alone is not an attempt identity.
    const settlement = entry.settlementId ?? randomUUID()
    // The checkout's entry exists when this attempt wrote one; a stale merge of
    // that entry must never advance the retry onto another attempt's sequence.
    const providerEntry = await readReviewThreadEntry(reviewCwdOf(entry), entry.snapshotKey).catch(
      () => undefined,
    )
    let committed: number | undefined
    try {
      const preserved = await this.host.preserveThreads(
        entry.workspace,
        entry.snapshotKey,
        reviewCwdOf(entry),
        sequence,
        settlement,
      )
      committed = typeof preserved === 'number' ? preserved : undefined
    } catch {
      // A failed or synchronously throwing preservation never blocks the
      // verdict settlement; the map is best effort.
      committed = undefined
    }
    // The serialized merge returns the sequence it committed; a retry of this
    // admission prepares from that baseline, never from a post-commit re-read.
    if (typeof committed === 'number' && committed > sequence) {
      entry.request = {
        ...entry.request,
        prepared: { ...entry.request.prepared, threadSequence: committed },
      }
      return
    }
    // A void-returning hook merged without reporting: advance only when the
    // durable entry records this attempt's settlement token.
    const own = await reviewThreadSettlementSequence(
      entry.workspace,
      entry.snapshotKey,
      settlement,
    ).catch(() => undefined)
    if (own !== undefined && own > sequence) {
      entry.request = {
        ...entry.request,
        prepared: { ...entry.request.prepared, threadSequence: own },
      }
      return
    }
    // No provider entry means this attempt has no thread to attribute; the
    // durable map may still have advanced (a failed preparation read supplied
    // zero), so the retry prepares at the committed baseline.
    if (providerEntry !== undefined) return
    const durable = await readReviewThreadSequenceStrict(entry.workspace, entry.snapshotKey).catch(
      () => undefined,
    )
    if (durable !== undefined && durable > sequence) {
      entry.request = {
        ...entry.request,
        prepared: { ...entry.request.prepared, threadSequence: durable },
      }
    }
  }

  /** Publish the settled attempt, then release or quarantine the key. */
  private async publishAndSettle(
    entry: ScheduledEntry,
    outcome: ReviewAttemptOutcome,
  ): Promise<void> {
    const teardownConfirmed = await this.teardownConfirmed(entry)
    // Disposal or a superseded admission during the awaited teardown must not
    // publish; ownership is rechecked immediately before any record write.
    if (this.disposed || !this.queue.owns(entry.file.id)) return
    // A completed-soft settlement may land during the teardown await; the
    // late verdict is discarded, never published over the terminal run.
    if (this.fenced.has(entry.run.id)) {
      if (teardownConfirmed) await this.queue.complete(entry, 'discarded')
      else this.quarantine(entry, 'discarded')
      return
    }
    // Teardown can take up to 30 seconds; recheck the reviewed inputs after it
    // and immediately before publishing a verdict, failing closed on change.
    // A verdict from a reviewer that may still be alive is never published.
    if (outcome.result.kind === 'verdict') {
      if (!teardownConfirmed) {
        if (
          entry.policyRecoveryActive === true &&
          (await this.currentPolicyRefusal(entry).catch(() => undefined))?.blocked === true
        ) {
          entry.file.failureClass = 'timeout'
          await this.persistPolicyRecoveryFailure(
            entry,
            'timeout',
            'the reviewer teardown could not be confirmed, so its verdict is not published',
          )
          this.rememberSettled(entry, 'failed')
          this.quarantine(entry, 'failed')
          return
        }
        if (typeof entry.request.run.context.ownerOverrideGrant === 'string') {
          await this.settleExceptionalWithoutVerdict(
            entry,
            'the reviewer teardown could not be confirmed, so its verdict is not published; the review slot stays held until teardown completes',
            'timeout',
            true,
          )
          return
        }
        const failure = await recordReviewFailure({
          ...this.attemptRequest(entry),
          error:
            'the reviewer teardown could not be confirmed, so its verdict is not published; the review slot stays held until teardown completes',
          failureClass: 'timeout',
          thread: outcome.thread,
          publishedAt: Date.now(),
        }).catch(() => undefined)
        if (failure !== undefined) {
          if (!this.disposed)
            this.host.onRecordedReview?.(entry.workspace, failure, entry.request.step.id)
          await this.host.persistRun(entry.workspace, failure.run).catch(() => undefined)
        }
        const state: SettledRunState = failure?.discarded === true ? 'discarded' : 'failed'
        this.rememberSettled(entry, state, failure, failure?.record?.settledAt)
        this.quarantine(entry, state)
        return
      }
      const reason = await this.recheckGuard(entry)
      // The guard may await a filesystem or lock check; disposal or a successor
      // can land in that window, so ownership is checked again before writing.
      if (this.disposed || !this.queue.owns(entry.file.id)) return
      // The fence can land while the guard awaits; check it again before
      // either publication branch.
      if (this.fenced.has(entry.run.id)) {
        await this.queue.complete(entry, 'discarded')
        return
      }
      if (reason !== undefined) {
        if (typeof entry.request.run.context.ownerOverrideGrant === 'string') {
          await this.settleExceptionalWithoutVerdict(
            entry,
            `reviewed inputs changed after the reviewer finished: ${reason}`,
            'reviewed-inputs-changed',
            false,
          )
          return
        }
        const failure = await recordReviewFailure({
          ...this.attemptRequest(entry),
          error: `reviewed inputs changed after the reviewer finished: ${reason}`,
          failureClass: 'reviewed-inputs-changed',
          thread: outcome.thread,
          publishedAt: Date.now(),
        }).catch(() => undefined)
        if (failure !== undefined) {
          if (!this.disposed)
            this.host.onRecordedReview?.(entry.workspace, failure, entry.request.step.id)
          await this.host.persistRun(entry.workspace, failure.run).catch(() => undefined)
        }
        const state: SettledRunState = failure?.discarded === true ? 'discarded' : 'failed'
        this.rememberSettled(entry, state, failure, failure?.record?.settledAt)
        await this.queue.complete(entry, state)
        return
      }
    }
    const finalOutcome = teardownConfirmed ? outcome : withUnconfirmedTeardown(outcome)
    const exceptionalRound = typeof entry.request.run.context.ownerOverrideGrant === 'string'
    // Capture the prior authoritative local record before an exceptional round
    // can touch it; a failed attempt without a new verdict must leave it
    // byte-identical and authoritative instead of replacing it with ERROR.
    let priorRecordRelative: string | undefined
    let priorRecordBytes: string | undefined
    if (exceptionalRound) {
      try {
        priorRecordRelative = reviewRecordPathOf(entry.request)
        priorRecordBytes = await readFile(join(entry.workspace, priorRecordRelative), 'utf8').catch(
          () => undefined,
        )
      } catch {
        priorRecordRelative = undefined
        priorRecordBytes = undefined
      }
      if (finalOutcome.result.kind === 'failure') {
        const now = Date.now()
        const failure = finalOutcome.result
        const reason = `the owner-authorized exceptional review attempt failed without a new verdict (${failure.failureClass}: ${failure.error}); the prior blocking verdict is preserved and the failure diagnostic stays on the run`
        const request = this.attemptRequest(entry)
        const attempts = request.attempts ?? 1
        const policyRefusal = await exceptionalPolicyRefusalEvidence({
          request: { ...request, attempts },
          failureClass: failure.failureClass,
          error: failure.error,
          priorRecordText: priorRecordBytes,
          attempts,
        })
        const failedRun = setRunStatus(
          settleStep(entry.run, entry.request.step.id, 'failed', {
            at: now,
            reason,
            failureClass: failure.failureClass,
            attempts,
            ...(policyRefusal === undefined ? {} : { policyRefusal }),
          }),
          'failed',
          now,
          reason,
        )
        await this.host.persistRun(entry.workspace, failedRun).catch(() => undefined)
        this.host.releaseOwnerOverride?.(entry.run.id)
        this.lastSettled.set(entry.run.id, {
          state: 'failed',
          ...(priorRecordRelative === undefined ? {} : { recordPath: priorRecordRelative }),
          settledAt: new Date(now).toISOString(),
          findings: 0,
          classes: [],
        })
        await this.queue.complete(entry, 'failed')
        return
      }
    }
    // An owner-authorized exceptional unchanged round persists durable rollback
    // data for every portable approval it may create or replace before its
    // first portable write. Failure to persist it writes no approval at all and
    // leaves the prior blocking verdict authoritative.
    const exceptional =
      typeof entry.request.run.context.ownerOverrideGrant === 'string' &&
      finalOutcome.result.kind === 'verdict' &&
      finalOutcome.result.verdict === 'PASS' &&
      finalOutcome.record?.scope === 'task'
    let journaled = false
    let journalPaths: string[] = []
    let publicationRefusal:
      | { readonly kind: 'guard' }
      | { readonly kind: 'journal'; readonly message: string }
      | undefined
    const endPublication = this.beginPublication(entry.workspace)
    let result: ReviewRunResult
    try {
      result = await this.withApprovalLock(entry.workspace, async () => {
        if (exceptional && finalOutcome.record !== undefined) {
          if (
            this.host.stagedApprovalGuardAvailable !== undefined &&
            !(await this.host.stagedApprovalGuardAvailable(entry.workspace))
          ) {
            publicationRefusal = { kind: 'guard' }
            return { run: entry.run }
          }
          const record = finalOutcome.record
          const taskIds =
            record.section === undefined
              ? record.taskId === undefined
                ? []
                : [record.taskId]
              : (record.taskIds ?? [])
          journalPaths = taskIds.map((taskId) => portableApprovalPath(entry.change, taskId))
          const paths = journalPaths.map((path) => {
            const prior = priorApprovalBytes(entry.workspace, path)
            return prior === undefined ? { path } : { path, prior }
          })
          try {
            await beginPendingPublication(entry.workspace, {
              change: entry.change,
              runId: entry.run.id,
              ...(priorRecordRelative === undefined ? {} : { recordPath: priorRecordRelative }),
              ...(finalOutcome.record.time === undefined
                ? {}
                : { approvalTime: finalOutcome.record.time }),
              paths,
            })
            journaled = true
          } catch (error) {
            publicationRefusal = {
              kind: 'journal',
              message: error instanceof Error ? error.message : String(error),
            }
            return { run: entry.run }
          }
        }
        return await this.publish(entry, finalOutcome, Date.now())
      })
      if (publicationRefusal !== undefined) {
        const now = Date.now()
        const reason =
          publicationRefusal.kind === 'guard'
            ? 'the owner-authorized exceptional review could not publish because the pre-commit staged-approval guard is not selected and verifiable; no portable approval was written and the prior blocking verdict is preserved; run `pnpm hooks:install` in the repository and retry'
            : `the exceptional publication rollback data could not be persisted; no portable approval was written and the prior blocking verdict is preserved: ${publicationRefusal.message}`
        const failedRun = setRunStatus(
          settleStep(entry.run, entry.request.step.id, 'failed', { at: now, reason }),
          'failed',
          now,
          reason,
        )
        await this.host.persistRun(entry.workspace, failedRun).catch(() => undefined)
        this.host.releaseOwnerOverride?.(entry.run.id)
        this.rememberSettled(entry, 'failed', undefined, new Date(now).toISOString())
        await this.queue.complete(entry, 'failed')
        endPublication()
        return
      }
      // A failed publication wrote no local record, or settled ERROR despite
      // writing an approval: roll back the approvals it wrote so a failed review
      // never satisfies the archive gate.
      const failedPublication =
        result.recordPath === undefined || result.record?.verdict === 'ERROR'
      if (failedPublication) {
        if ((result.approvalPaths?.length ?? 0) > 0) {
          await this.discardFencedRecord(
            entry,
            result.approvalPaths,
            result.approvalTime,
            result.record?.verdict === 'ERROR',
            result.approvalRestores ?? [],
          )
        }
        if (journaled) {
          await this.completeJournalPaths(entry.workspace, entry.change, entry.run.id, journalPaths)
          journaled = false
        }
        if (exceptionalRound) this.host.releaseOwnerOverride?.(entry.run.id)
        if (
          exceptionalRound &&
          priorRecordRelative !== undefined &&
          priorRecordBytes !== undefined
        ) {
          // The failed publication may have written an ERROR record over the
          // prior blocking settlement: restore the prior bytes exactly.
          const target = join(entry.workspace, priorRecordRelative)
          const temporary = `${target}.preserve`
          await writeFile(temporary, priorRecordBytes, 'utf8')
            .then(() => rename(temporary, target))
            .catch(async () => {
              await unlink(temporary).catch(() => undefined)
            })
          const prior = await readFile(target, 'utf8').catch(() => undefined)
          if (prior === priorRecordBytes) {
            this.lastSettled.set(entry.run.id, {
              state: 'failed',
              recordPath: priorRecordRelative,
              settledAt: new Date().toISOString(),
              findings: 0,
              classes: [],
            })
          }
        }
      }
      if (
        !failedPublication &&
        journaled &&
        result.record !== undefined &&
        result.recordPath !== undefined &&
        result.discarded !== true
      ) {
        // The new local verdict record is committed: it is the journal's commit point.
        await settlePendingPublication(entry.workspace, entry.change, entry.run.id).catch(
          () => undefined,
        )
        journaled = false
      }
      // The fence can land while the record is being verified/written; remove
      // any surviving PASS for the settled run before reporting completion.
      if (this.fenced.has(entry.run.id)) {
        await this.discardFencedRecord(
          entry,
          result.approvalPaths,
          result.approvalTime,
          result.record?.verdict === 'ERROR',
          result.approvalRestores ?? [],
        )
        if (journaled) {
          await this.completeJournalPaths(entry.workspace, entry.change, entry.run.id, journalPaths)
          journaled = false
        }
        await this.queue.complete(entry, 'discarded')
        endPublication()
        return
      }
    } catch (error) {
      endPublication()
      throw error
    }
    try {
      const state: SettledRunState =
        result.discarded === true
          ? 'discarded'
          : result.record?.verdict === 'PASS'
            ? 'completed'
            : 'failed'
      if (!teardownConfirmed) {
        this.quarantine(entry, state)
        return
      }
      await this.queue.complete(entry, state)
      // Only after the queue write is confirmed: a fence landing during it still
      // needs the staged copy to restore the previous approval.
      if (!this.fenced.has(entry.run.id)) {
        const stamp = (result.approvalTime ?? '').replace(/[^0-9A-Za-z]/g, '')
        for (const restore of result.approvalRestores ?? []) {
          // A held rollback owns its staged copy until its retry settles it.
          if (this.pendingRestores.has(restoreKey(entry.workspace, restore.path))) continue
          await unlink(join(entry.workspace, `${restore.path}.${stamp}.orig`)).catch(
            () => undefined,
          )
        }
      }
    } finally {
      endPublication()
    }
  }

  /** The request's live-input guard, treated as a failure when it throws. */
  private async recheckGuard(entry: ScheduledEntry): Promise<string | undefined> {
    const guard = entry.request.prepared.liveGuard
    if (guard === undefined) return undefined
    try {
      return await guard()
    } catch (error) {
      return `the live-input recheck failed (${error instanceof Error ? error.message : String(error)})`
    }
  }

  /** Publish a terminal attempt whose child teardown is not yet confirmed. */
  private async publishAndQuarantine(
    entry: ScheduledEntry,
    outcome: ReviewAttemptOutcome,
    now: number,
  ): Promise<void> {
    const endPublication = this.beginPublication(entry.workspace)
    let result: ReviewRunResult
    try {
      result = await this.withApprovalLock(entry.workspace, () => this.publish(entry, outcome, now))
    } finally {
      endPublication()
    }
    this.quarantine(
      entry,
      result.discarded === true
        ? 'discarded'
        : result.record?.verdict === 'PASS'
          ? 'completed'
          : 'failed',
    )
  }

  private async publish(
    entry: ScheduledEntry,
    outcome: ReviewAttemptOutcome,
    now: number,
  ): Promise<ReviewRunResult> {
    let result: ReviewRunResult | undefined
    await this.withRecordLock(this.recordKey(entry), async () => {
      result = await this.publishUnlocked(entry, outcome, now)
    })
    return result ?? { run: entry.run }
  }

  private async publishUnlocked(
    entry: ScheduledEntry,
    outcome: ReviewAttemptOutcome,
    now: number,
  ): Promise<ReviewRunResult> {
    const request = this.attemptRequest(entry)
    const result: ReviewRunResult = await publishReviewOutcome(request, outcome, now).catch(
      async (error: unknown): Promise<ReviewRunResult> => {
        // A publication fault must still settle visibly; the queue then releases
        // or quarantines by the actual teardown state.
        if (typeof entry.request.run.context.ownerOverrideGrant === 'string') {
          const at = Date.now()
          const message = error instanceof Error ? error.message : String(error)
          const reason = `the owner-authorized exceptional review attempt failed without a new verdict (publication-error): ${message}; the prior blocking verdict is preserved and the failure diagnostic stays on the run`
          return {
            run: setRunStatus(
              settleStep(entry.run, entry.request.step.id, 'failed', { at, reason }),
              'failed',
              at,
              reason,
            ),
            error: message,
          }
        }
        return await recordReviewFailure({
          ...request,
          error: error instanceof Error ? error.message : String(error),
          failureClass: 'unknown',
          thread: outcome.thread,
        }).catch(() => ({ run: entry.run }))
      },
    )
    // A published terminal record is the authoritative verdict boundary. A
    // review with no later obligation in this run settles at the same boundary;
    // a pending completion step stamps its own settlement later.
    let publishedRun = result.run
    const confirmedAt = Date.now()
    const stepId = entry.request.step.id
    const confirmedPublication =
      result.record !== undefined && result.recordPath !== undefined && result.discarded !== true
    const retryableError =
      result.record?.verdict === 'ERROR' && !isTerminalReviewRecord(result.record)
    if (confirmedPublication && !retryableError) {
      publishedRun = stampReviewPhase(publishedRun, stepId, { verdictAt: confirmedAt })
    }
    const saved = await this.host.persistRun(entry.workspace, publishedRun).then(
      (run) => run,
      () => undefined,
    )
    const persisted = saved !== undefined
    if (persisted && confirmedPublication) {
      const attemptPhases: { activationAt?: number; settledAt?: number } = {
        ...(entry.activationAt === undefined ? {} : { activationAt: entry.activationAt }),
      }
      const expected = publishedRun.steps.find((step) => step.id === stepId)
      const terminalPersisted = (stored: WorkflowRun): boolean => {
        const step = stored.steps.find((candidate) => candidate.id === stepId)
        return (
          step !== undefined &&
          expected !== undefined &&
          step.state !== 'open' &&
          step.state === expected.state &&
          step.settlement?.verdict === expected.settlement?.verdict &&
          step.evidence?.path === expected.evidence?.path &&
          step.evidence?.digest === expected.evidence?.digest
        )
      }
      const stampsSettlement =
        !retryableError &&
        !hasCoverageObligation(entry.request.definition) &&
        saved !== undefined &&
        terminalPersisted(saved)
      if (stampsSettlement) {
        attemptPhases.settledAt = Date.now()
      }
      await this.host
        .persistReviewPhases?.(
          entry.workspace,
          entry.run.id,
          stepId,
          attemptPhases,
          false,
          true,
          stampsSettlement ? terminalPersisted : undefined,
        )
        .catch(() => undefined)
    }
    if (!this.disposed && !this.fenced.has(entry.run.id))
      this.host.onRecordedReview?.(entry.workspace, result, entry.request.step.id)
    const state: SettledRunState =
      result.discarded === true
        ? 'discarded'
        : result.record?.verdict === 'PASS'
          ? 'completed'
          : 'failed'
    this.rememberSettled(entry, state, result, new Date(confirmedAt).toISOString())
    if (result.approvalPaths !== undefined) {
      // The saved bytes' producer is host-local rollback metadata: read it
      // before this run becomes the path's owner.
      const restores =
        result.approvalRestores === undefined
          ? undefined
          : result.approvalRestores.map((restore) => {
              const owner = this.approvalOwners.get(restoreKey(entry.workspace, restore.path))
              return owner === undefined ? restore : { ...restore, producingRunId: owner }
            })
      this.attemptApprovals.set(entry.run.id, {
        paths: result.approvalPaths,
        ...(result.approvalTime === undefined ? {} : { time: result.approvalTime }),
        ...(restores === undefined ? {} : { restores }),
      })
      for (const path of result.approvalPaths) {
        this.approvalOwners.set(restoreKey(entry.workspace, path), entry.run.id)
      }
    }
    return result
  }

  /** Keep this attempt's settled facts for the single final settlement callback. */
  private rememberSettled(
    entry: ScheduledEntry,
    state: SettledRunState,
    result?: ReviewRunResult,
    settledAt?: string,
  ): void {
    this.lastSettled.set(
      entry.run.id,
      result === undefined
        ? { state, findings: 0, classes: [], ...(settledAt === undefined ? {} : { settledAt }) }
        : {
            state,
            ...(result.recordPath === undefined ? {} : { recordPath: result.recordPath }),
            ...(result.recordPath === undefined || result.record?.verdict === undefined
              ? {}
              : { verdict: result.record.verdict }),
            ...(settledAt === undefined ? {} : { settledAt }),
            findings: result.record?.findings.length ?? 0,
            classes:
              result.record === undefined
                ? []
                : concentratedFindingClasses(result.record.findings).classes,
          },
    )
  }

  /**
   * Hold the run's slot, key, live dedupe entry, and snapshot until the child
   * teardown succeeds; the queue retries the callback with backoff.
   */
  private quarantine(entry: ScheduledEntry, outcome: SettledRunState): void {
    // A quarantined run still owns its admission: an identical request must
    // join it until teardown confirms and releases the slot.
    if (entry.liveKey !== undefined) {
      this.liveRuns.set(entry.liveKey, entry.run)
      this.liveKeys.set(entry.run.id, entry.liveKey)
      this.liveByRun.set(entry.run.id, entry.run)
    }
    this.queue.quarantine(
      entry,
      async () => {
        await this.waitForTeardown(entry)
        // Discard the predecessor's checkout before releasing its live slot: a
        // successor that prepared in between would otherwise lose its snapshot.
        await this.host.discardSnapshot(entry.workspace, entry.snapshotKey, entry.run.id)
        this.forgetLive(entry.run.id)
        this.admitted.delete(entry.run.id)
      },
      outcome,
    )
  }

  /** Whether the reviewer child is confirmed gone; false on failure or timeout. */
  private async teardownConfirmed(entry: ScheduledEntry): Promise<boolean> {
    const wait = entry.request.runner.waitForTeardown
    if (wait === undefined) return true
    let timer: ReturnType<typeof setTimeout> | undefined
    const bound = new Promise<boolean>((resolve) => {
      timer = setTimeout(
        () => resolve(false),
        Math.min(MAX_TEARDOWN_WAIT_MS, entry.request.timeoutMs),
      )
      timer.unref?.()
    })
    try {
      return await Promise.race([
        wait.call(entry.request.runner).then(
          () => true,
          () => false,
        ),
        bound,
      ])
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }

  /** Await teardown, letting a rejection reach the queue's quarantine retry. */
  private async waitForTeardown(entry: ScheduledEntry): Promise<void> {
    await entry.request.runner.waitForTeardown?.()
  }

  private rememberLive(entry: ScheduledEntry, liveDigest: string): void {
    this.forgetLive(entry.run.id)
    const key = liveIdentity({
      workspace: entry.workspace,
      rule: entry.rule,
      change: entry.change,
      ...(entry.taskId === undefined ? {} : { taskId: entry.taskId }),
      ...(entry.phase === undefined ? {} : { phase: entry.phase }),
      digest: liveDigest,
      reviewer: entry.request.reviewer.id,
      ...(() => {
        const conflict = conflictKey(conflictOfPrepared(entry.request.prepared))
        return conflict === undefined ? {} : { conflict }
      })(),
    })
    this.liveRuns.set(key, entry.run)
    this.liveKeys.set(entry.run.id, key)
    this.liveByRun.set(entry.run.id, entry.run)
    entry.liveKey = key
  }

  private forgetLive(runId: string): void {
    this.liveByRun.delete(runId)
    const key = this.liveKeys.get(runId)
    if (key === undefined) return
    if (this.liveRuns.get(key)?.id === runId) this.liveRuns.delete(key)
    this.liveKeys.delete(runId)
  }

  summary(): { enabled: boolean; active: number; attempts: number } {
    return this.queue.summary()
  }

  /** The live queued retry facts of one run, for a lifecycle write's merge. */
  attemptFacts(runId: string): {
    readonly attempts?: number
    readonly failureClass?: FailureClass
  } {
    const entry = this.admitted.get(runId)
    return entry === undefined ? {} : this.queue.attemptFacts(entry.file.id)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const waiters of this.publicationWaiters.values()) {
      for (const resolve of waiters) resolve()
    }
    this.publicationWaiters.clear()
    for (const pending of this.pendingRestores.values()) {
      if (pending.timer !== undefined) clearTimeout(pending.timer)
    }
    // The registry file stays intact: a replacement scheduler resumes it.
    this.pendingRestores.clear()
    const admitted = [...this.admitted.values()]
    for (const entry of admitted) entry.cancel.abort()
    this.queue.dispose()
    this.admitted.clear()
    this.liveRuns.clear()
    this.liveKeys.clear()
    this.liveByRun.clear()
    this.previews.clear()
    this.digests.clear()
    for (const entry of admitted) {
      if (!entry.started) {
        // No child ever read this checkout: release it and its lease now.
        void this.host
          .discardSnapshot(entry.workspace, entry.snapshotKey, entry.run.id)
          .catch(() => undefined)
        continue
      }
      // A live reviewer may still be reading its checkout; keep the lease
      // renewing until teardown confirms, then release the snapshot.
      void this.discardAfterTeardown(entry)
    }
  }

  /** Wait out a disposed reviewer child, then release its snapshot and lease. */
  private async discardAfterTeardown(entry: ScheduledEntry): Promise<void> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        await this.waitForTeardown(entry)
        break
      } catch {
        // Keep the checkout leased while the child is still alive; the stale
        // sweep must not reclaim a snapshot a running reviewer is reading.
        const delay = Math.max(retryDelayMs(attempt, this.limits), 10)
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, delay)
          timer.unref?.()
        })
      }
    }
    await this.host.discardSnapshot(entry.workspace, entry.snapshotKey).catch(() => undefined)
  }

  /**
   * A duplicate admission prepared the unit's stable path, which the incumbent
   * reviewer is already reading: never delete a checkout another live run owns.
   */
  private discardDuplicateSnapshot(
    workspace: string,
    snapshotKey: string,
    incumbentRunId: string,
    rejectedRunId: string,
  ): void {
    const incumbent = this.admitted.get(incumbentRunId)
    // The rejected admission owns its own checkout, so cleanup must name it; only
    // a checkout sharing the incumbent's stable path is left for the incumbent.
    if (incumbent !== undefined && incumbent.snapshotKey === snapshotKey) return
    void this.host.discardSnapshot(workspace, snapshotKey, rejectedRunId).catch(() => undefined)
  }

  async enqueue(input: ScheduledReview): Promise<ReviewAdmission> {
    if (this.disposed) {
      // Snapshot preparation can outlive disposal; never admit it.
      void this.host
        .discardSnapshot(input.workspace, input.snapshotKey ?? input.run.id)
        .catch(() => undefined)
      return { kind: 'accepted', phase: 'settled' }
    }
    // First use of this workspace: a plugin reload starts an empty scheduler,
    // so resume the rollbacks a disposed instance held in its registry.
    await this.loadPendingRestores(input.workspace)
    await this.recoverPendingPublications(input.workspace)
    const reviewer = input.request.reviewer.id
    const key = liveIdentity({
      workspace: input.workspace,
      rule: input.rule,
      change: input.change,
      ...(input.taskId === undefined ? {} : { taskId: input.taskId }),
      ...(input.phase === undefined ? {} : { phase: input.phase }),
      digest: input.liveDigest ?? input.digest,
      reviewer,
      ...(() => {
        const conflict = conflictKey(conflictOfPrepared(input.request.prepared))
        return conflict === undefined ? {} : { conflict }
      })(),
    })
    const existing = this.liveRuns.get(key)
    if (existing !== undefined) {
      if (existing.id !== input.run.id) {
        this.discardDuplicateSnapshot(
          input.workspace,
          input.snapshotKey ?? input.run.id,
          existing.id,
          input.run.id,
        )
      }
      return { kind: 'duplicate', runId: existing.id }
    }
    const entry: ScheduledEntry = {
      file: queueFile(input),
      workspace: input.workspace,
      run: input.run,
      rule: input.rule,
      change: input.change,
      ...(input.taskId === undefined ? {} : { taskId: input.taskId }),
      snapshotKey: input.snapshotKey ?? input.run.id,
      cancel: new AbortController(),
      request: {
        ...input.request,
        cancelled: () =>
          this.disposed || this.fenced.has(input.run.id) || input.request.cancelled?.() === true,
      },
      ...(input.phase === undefined ? {} : { phase: input.phase }),
      digest: input.digest,
      liveKey: key,
      waited: false,
      reprepared: false,
      baselineCaptured: false,
      started: false,
      ...(input.reprepare === undefined ? {} : { reprepare: input.reprepare }),
    }
    this.admitted.set(entry.run.id, entry)
    // The starting row carries its reviewed-input identity immediately, before
    // the asynchronous preparation publishes the attempt.
    this.digests.set(entry.run.id, entry.digest)
    if (entry.request.prepared.scopeDigest !== undefined) {
      this.scopeDigests.set(entry.run.id, entry.request.prepared.scopeDigest)
    }
    const preparedConflict = conflictOfPrepared(entry.request.prepared)
    if (preparedConflict !== undefined) this.conflicts.set(entry.run.id, preparedConflict)
    // Reserve the coverage before awaiting the queue: a section and a task that
    // it covers must not both admit when two sessions advance at once.
    const overlapping = this.coveringEntry(entry)
    if (overlapping !== undefined) {
      this.admitted.delete(entry.run.id)
      this.discardDuplicateSnapshot(
        input.workspace,
        input.snapshotKey ?? input.run.id,
        overlapping.run.id,
        input.run.id,
      )
      return { kind: 'duplicate', runId: overlapping.run.id }
    }
    let admission: Awaited<ReturnType<ReviewQueue<ScheduledEntry>['submit']>>
    try {
      admission = await this.queue.submit(entry)
    } catch (error) {
      // A terminal start failure publishes its ERROR through the fail hook; the
      // caller sees a settled admission, never an uncaught start error.
      if (
        error instanceof Error &&
        START_FAILURE_NAMES.has(error.name) &&
        !this.queue.owns(entry.file.id)
      ) {
        this.admitted.delete(entry.run.id)
        return { kind: 'accepted', phase: 'settled' }
      }
      this.admitted.delete(entry.run.id)
      throw error
    }
    switch (admission.kind) {
      case 'duplicate':
        this.admitted.delete(entry.run.id)
        if (admission.run.run.id !== input.run.id) {
          this.discardDuplicateSnapshot(
            input.workspace,
            input.snapshotKey ?? input.run.id,
            admission.run.run.id,
            input.run.id,
          )
        }
        return { kind: 'duplicate', runId: admission.run.run.id }
      case 'settled':
        this.admitted.delete(entry.run.id)
        return { kind: 'accepted', phase: 'settled' }
      case 'accepted':
        if (admission.phase !== 'running') entry.waited = true
        if (this.queue.owns(entry.file.id)) {
          this.rememberLive(entry, input.liveDigest ?? input.digest)
        }
        return { kind: 'accepted', phase: admission.phase }
    }
  }
}
