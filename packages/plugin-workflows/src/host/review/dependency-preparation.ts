import type { GitRunner } from '../git.js'
import { PRIORITY, type RuntimePriority } from '../runtime/contracts.js'
import {
  type CriticalPathPriority,
  type DependencyGraph,
  PreventiveCache,
  type PreventivePreparation,
  resolveCriticalPath,
  runDependencyGraph,
} from '../runtime/run-acceleration.js'
import { type RuntimeJobContext, RuntimeScheduler } from '../runtime/scheduler.js'
import { type PreparedReviewInputs, prepareReviewInputs } from './preparation.js'
import {
  type ReviewContext,
  type ReviewContextInput,
  ReviewContextPlanner,
} from './reviewer-efficiency.js'
import { SNAPSHOT_FORMAT_VERSION, type SnapshotKeyInput, snapshotKey } from './snapshot-cache.js'

/**
 * Integrated review-preparation orchestrator. Independent history/recovery
 * verification, Git/digest, evidence/context lookup and snapshot inputs run as
 * one dependency graph inside a shared preventive-cache entry. Prewarm only
 * runs preparation at the lowest priority; only `prepare` consumes verified
 * inputs, and reviewer activation/publication stay with the caller.
 */

export type ReviewPreparationEvidence = ReviewContextInput['evidence'][number]
export type ReviewPreparationChangedFile = ReviewContextInput['changedFiles'][number]

export interface ReviewHistoryVerification {
  /** True only when complete history and recovery verification passed. */
  readonly verified: boolean
  /** Revision the verification actually covered, recorded for consumer comparison. */
  readonly revision: string
}

export interface PreparationStageContext {
  readonly identity: PreventivePreparation
  readonly signal: AbortSignal
  /** Effective priority: low during prewarm, critical-path-resolved otherwise. */
  readonly priority: RuntimePriority
}

export type ReviewPreparationScope = Pick<PreventivePreparation, 'workspaceId' | 'scopeId'>

export interface ReviewPreparationRequest<TSnapshot> {
  readonly identity: PreventivePreparation
  /** Worktree refreshed by the default Git/digest branch. */
  readonly worktree: string
  readonly runGit?: GitRunner
  readonly reviewScope: string
  readonly changeDigest: string
  /** Dependency-aware boost: close work runs above integration/next-step above prewarm. */
  readonly blocks?: CriticalPathPriority['blocks']
  readonly mandatoryPaths?: readonly string[]
  readonly mandatoryEvidenceIds?: readonly string[]
  /** Mandatory history/recovery verification; `verified: false` fails closed. */
  readonly verifyHistory: (
    context: PreparationStageContext,
  ) => ReviewHistoryVerification | Promise<ReviewHistoryVerification>
  /** Mandatory snapshot inputs; `undefined`/`null` fails closed. */
  readonly prepareSnapshotInputs: (
    context: PreparationStageContext,
  ) => TSnapshot | Promise<TSnapshot>
  /** Defaults to `prepareReviewInputs(worktree, runGit, { signal })`. */
  readonly prepareInputs?: (
    context: PreparationStageContext,
  ) => PreparedReviewInputs | Promise<PreparedReviewInputs>
  readonly lookupEvidence?: (
    context: PreparationStageContext,
  ) => readonly ReviewPreparationEvidence[] | Promise<readonly ReviewPreparationEvidence[]>
  readonly lookupChangedFiles?: (
    context: PreparationStageContext,
  ) => readonly ReviewPreparationChangedFile[] | Promise<readonly ReviewPreparationChangedFile[]>
  /**
   * Per-consumer freshness verification for captured external inputs (change
   * artifacts, evidence, store revision). Worktree inputs are also rechecked
   * against the incremental index before this runs.
   */
  readonly verifyFreshness: (
    captured: PreventivePreparation,
    prepared: PreparedReviewPreparation<TSnapshot>,
  ) => boolean | Promise<boolean>
}

export interface PreparedReviewPreparation<TSnapshot> {
  readonly identity: PreventivePreparation
  readonly history: ReviewHistoryVerification
  readonly inputs: PreparedReviewInputs
  readonly snapshot: TSnapshot
  readonly context: ReviewContext
  readonly snapshotKeyInput: SnapshotKeyInput
  readonly snapshotKey: string
}

type PreparationGraph<TSnapshot> = {
  history: ReviewHistoryVerification
  gitDigest: PreparedReviewInputs
  evidence: readonly ReviewPreparationEvidence[]
  changedFiles: readonly ReviewPreparationChangedFile[]
  snapshot: TSnapshot
  context: ReviewContext
  prepared: PreparedReviewPreparation<TSnapshot>
}

function validateRequest<TSnapshot>(request: ReviewPreparationRequest<TSnapshot>): void {
  const { identity } = request
  if (
    typeof identity.workspaceId !== 'string' ||
    identity.workspaceId.length === 0 ||
    typeof identity.scopeId !== 'string' ||
    identity.scopeId.length === 0 ||
    typeof identity.inputDigest !== 'string' ||
    identity.inputDigest.length === 0 ||
    !Number.isSafeInteger(identity.generation) ||
    identity.generation < 0
  ) {
    throw new Error('Invalid preparation identity')
  }
  if (
    typeof request.worktree !== 'string' ||
    request.worktree.length === 0 ||
    typeof request.reviewScope !== 'string' ||
    request.reviewScope.length === 0 ||
    typeof request.changeDigest !== 'string' ||
    request.changeDigest.length === 0
  ) {
    throw new Error('Missing mandatory review preparation input')
  }
  if (
    typeof request.verifyHistory !== 'function' ||
    typeof request.prepareSnapshotInputs !== 'function' ||
    typeof request.verifyFreshness !== 'function'
  ) {
    throw new Error('Missing mandatory review preparation operation')
  }
}

function samePreparation(left: PreventivePreparation, right: PreventivePreparation): boolean {
  return (
    left.workspaceId === right.workspaceId &&
    left.scopeId === right.scopeId &&
    left.generation === right.generation &&
    left.inputDigest === right.inputDigest
  )
}

function preparationPriority(blocks: CriticalPathPriority['blocks']): RuntimePriority {
  const priorities = resolveCriticalPath({
    prepare: blocks === undefined ? {} : { blocks },
  })
  return priorities.get('prepare') ?? PRIORITY.snapshotOrDigest
}

function stagePriority(resolved: RuntimePriority, job: RuntimePriority): RuntimePriority {
  if (job === PRIORITY.reconciliationOrRetention) return job
  return resolved < job ? resolved : job
}

function assertMandatoryInputs<TSnapshot>(
  request: ReviewPreparationRequest<TSnapshot>,
  prepared: PreparedReviewPreparation<TSnapshot>,
): void {
  const missing = new Set<string>()
  for (const path of request.mandatoryPaths ?? []) {
    if (!Object.hasOwn(prepared.context.files, path)) missing.add(path)
  }
  for (const id of request.mandatoryEvidenceIds ?? []) {
    if (!Object.hasOwn(prepared.context.evidence, id)) missing.add(id)
  }
  if (missing.size > 0) {
    throw new Error(`Missing mandatory review input: ${[...missing].join(', ')}`)
  }
}

export class ReviewPreparationOrchestrator<TSnapshot> {
  private readonly cache: PreventiveCache<PreparedReviewPreparation<TSnapshot>>

  constructor(scheduler: RuntimeScheduler = new RuntimeScheduler()) {
    this.cache = new PreventiveCache(scheduler)
  }

  /** Discard shared preparation, including predictive work, for one scope. */
  invalidate(scope: ReviewPreparationScope): boolean {
    return this.cache.invalidate(scope)
  }

  /**
   * Low-priority predictive preparation. Never verifies freshness for a
   * consumer and never exposes prepared data, so it cannot authorize a review.
   * shortcut: an already-running prewarm cannot be preempted (only queued work
   * is promoted), upgrade if active predictive I/O must yield to close work.
   */
  async prewarm(request: ReviewPreparationRequest<TSnapshot>): Promise<void> {
    validateRequest(request)
    await this.cache.prewarm(request.identity, (context) => this.run(request, context))
  }

  /**
   * Ensure shared preparation at the critical-path priority and return it only
   * after captured worktree inputs and caller-provided freshness verify.
   */
  async prepare(
    request: ReviewPreparationRequest<TSnapshot>,
    signal?: AbortSignal,
  ): Promise<PreparedReviewPreparation<TSnapshot>> {
    validateRequest(request)
    signal?.throwIfAborted()
    const ready = this.cache.prepare(
      request.identity,
      (context) => this.run(request, context),
      preparationPriority(request.blocks),
    )
    // consume awaits the same shared result and surfaces its failure.
    void ready.catch(() => undefined)
    return this.cache.consume(
      request.identity,
      async (captured, prepared) => {
        if (!samePreparation(captured, prepared.identity)) return false
        assertMandatoryInputs(request, prepared)
        if (!(await this.isFresh(request, captured, prepared, signal))) return false
        return samePreparation(captured, prepared.identity)
      },
      signal,
    )
  }

  private prepareInputsFor(request: ReviewPreparationRequest<TSnapshot>) {
    if (request.prepareInputs !== undefined) return request.prepareInputs
    const { worktree, runGit } = request
    return (context: PreparationStageContext) =>
      prepareReviewInputs(worktree, runGit, { signal: context.signal })
  }

  private async isFresh(
    request: ReviewPreparationRequest<TSnapshot>,
    captured: PreventivePreparation,
    prepared: PreparedReviewPreparation<TSnapshot>,
    signal?: AbortSignal,
  ): Promise<boolean> {
    const live = await this.prepareInputsFor(request)({
      identity: captured,
      signal: signal ?? new AbortController().signal,
      priority: PRIORITY.admissionOrPublish,
    })
    if (
      live.completeness !== true ||
      live.generation !== prepared.inputs.generation ||
      live.verifiedInputsDigest !== prepared.inputs.verifiedInputsDigest
    ) {
      return false
    }
    return (await request.verifyFreshness(captured, prepared)) === true
  }

  private async run(
    request: ReviewPreparationRequest<TSnapshot>,
    job: Pick<RuntimeJobContext, 'priority' | 'signal'>,
  ): Promise<PreparedReviewPreparation<TSnapshot>> {
    const prepareInputs = this.prepareInputsFor(request)
    const stage = (context: {
      readonly priority: RuntimePriority
      readonly signal: AbortSignal
    }): PreparationStageContext => ({
      identity: request.identity,
      signal: context.signal,
      priority: stagePriority(context.priority, job.priority),
    })
    const graph: DependencyGraph<PreparationGraph<TSnapshot>> = {
      history: {
        run: async (context) => {
          const verification = await request.verifyHistory(stage(context))
          if (
            verification?.verified !== true ||
            typeof verification.revision !== 'string' ||
            verification.revision.length === 0
          ) {
            throw new Error('Missing mandatory review input: history verification')
          }
          return verification
        },
      },
      gitDigest: {
        run: (context) => prepareInputs(stage(context)),
      },
      evidence: {
        run: async (context) => (await request.lookupEvidence?.(stage(context))) ?? [],
      },
      changedFiles: {
        run: async (context) => (await request.lookupChangedFiles?.(stage(context))) ?? [],
      },
      snapshot: {
        run: async (context) => {
          const snapshot = await request.prepareSnapshotInputs(stage(context))
          if (snapshot === undefined || snapshot === null) {
            throw new Error('Missing mandatory review input: snapshot inputs')
          }
          return snapshot
        },
      },
      context: {
        dependsOn: ['evidence', 'changedFiles'],
        run: ({ inputs }) => {
          const evidence = inputs.evidence
          const changedFiles = inputs.changedFiles
          if (evidence === undefined || changedFiles === undefined) {
            throw new Error('Missing mandatory review input: evidence/context lookup')
          }
          return new ReviewContextPlanner().plan({
            changedFiles,
            evidence,
            mandatoryPaths: request.mandatoryPaths ?? [],
            mandatoryEvidenceIds: request.mandatoryEvidenceIds ?? [],
          })
        },
      },
      prepared: {
        dependsOn: ['history', 'gitDigest', 'snapshot', 'context'],
        ...(request.blocks === undefined ? {} : { blocks: request.blocks }),
        run: ({ inputs }) => {
          const history = inputs.history
          const gitDigest = inputs.gitDigest
          const snapshot = inputs.snapshot
          const context = inputs.context
          if (history?.verified !== true) {
            throw new Error('Missing mandatory review input: history verification')
          }
          if (gitDigest === undefined || gitDigest.completeness !== true || !gitDigest.headOid) {
            throw new Error('Missing mandatory review input: complete Git inputs')
          }
          if (snapshot === undefined || snapshot === null) {
            throw new Error('Missing mandatory review input: snapshot inputs')
          }
          if (context === undefined) {
            throw new Error('Missing mandatory review input: review context')
          }
          const snapshotKeyInput: SnapshotKeyInput = {
            repositoryIdentity: gitDigest.repositoryIdentity,
            worktreeIdentity: gitDigest.worktreeIdentity,
            reviewScope: request.reviewScope,
            headOid: gitDigest.headOid,
            verifiedInputsDigest: gitDigest.verifiedInputsDigest,
            changeDigest: request.changeDigest,
            snapshotFormatVersion: SNAPSHOT_FORMAT_VERSION,
          }
          return {
            identity: request.identity,
            history,
            inputs: gitDigest,
            snapshot,
            context,
            snapshotKeyInput,
            snapshotKey: snapshotKey(snapshotKeyInput),
          }
        },
      },
    }
    const results = await runDependencyGraph(graph, job.signal)
    return results.prepared
  }
}
