import { resolve } from 'node:path'
import { defaultGit, type GitRunner } from '../git.js'
import type { CriticalPathPriority, PreventivePreparation } from '../runtime/run-acceleration.js'
import { RuntimeScheduler } from '../runtime/scheduler.js'
import {
  type PreparationStageContext,
  type PreparedReviewPreparation,
  type ReviewHistoryVerification,
  type ReviewPreparationChangedFile,
  type ReviewPreparationEvidence,
  ReviewPreparationOrchestrator,
  type ReviewPreparationRequest,
} from './dependency-preparation.js'
import { startWorktreeReconciliation, WORKTREE_RECONCILIATION_INTERVAL_MS } from './preparation.js'

/**
 * Host adapter for the dependency-graph review preparation orchestrator.
 * Preparation identities are scoped per review unit and invalidated by the
 * host watcher/tool writes; prewarm only warms shared indexes/history and
 * never creates snapshots, leases or authority.
 */

export interface HostReviewPreparationInput<TSnapshot> {
  readonly workspace: string
  readonly scopeId: string
  readonly inputDigest: string
  readonly reviewScope: string
  readonly changeDigest: string
  readonly worktree?: string
  readonly runGit?: GitRunner
  readonly blocks?: CriticalPathPriority['blocks']
  readonly mandatoryPaths?: readonly string[]
  readonly mandatoryEvidenceIds?: readonly string[]
  readonly verifyHistory: (
    context: PreparationStageContext,
  ) => ReviewHistoryVerification | Promise<ReviewHistoryVerification>
  readonly prepareSnapshotInputs: (
    context: PreparationStageContext,
  ) => TSnapshot | Promise<TSnapshot>
  readonly lookupEvidence?: (
    context: PreparationStageContext,
  ) => readonly ReviewPreparationEvidence[] | Promise<readonly ReviewPreparationEvidence[]>
  readonly lookupChangedFiles?: (
    context: PreparationStageContext,
  ) => readonly ReviewPreparationChangedFile[] | Promise<readonly ReviewPreparationChangedFile[]>
  readonly verifyFreshness: (
    captured: PreventivePreparation,
    prepared: PreparedReviewPreparation<TSnapshot>,
  ) => boolean | Promise<boolean>
}

export interface HostReviewPreparationOptions {
  /** Background full-reconciliation period per tracked worktree; 0 disables it. */
  readonly reconcileIntervalMs?: number
}

export class HostReviewPreparation<TSnapshot> {
  private readonly orchestrator = new ReviewPreparationOrchestrator<TSnapshot>(
    new RuntimeScheduler(),
  )
  private readonly scopes = new Map<string, Set<string>>()
  private readonly generations = new Map<string, number>()
  private readonly reconcileIntervalMs: number
  private readonly reconcilers = new Map<string, () => void>()

  constructor(options: HostReviewPreparationOptions = {}) {
    this.reconcileIntervalMs = options.reconcileIntervalMs ?? WORKTREE_RECONCILIATION_INTERVAL_MS
  }

  generationOf(workspace: string): number {
    return this.generations.get(keyOf(workspace)) ?? 0
  }

  async prepare(
    input: HostReviewPreparationInput<TSnapshot>,
    signal?: AbortSignal,
  ): Promise<PreparedReviewPreparation<TSnapshot>> {
    const request = this.requestFor(input)
    this.track(input)
    return this.orchestrator.prepare(request, signal)
  }

  async prewarm(input: HostReviewPreparationInput<TSnapshot>): Promise<void> {
    const request = this.requestFor(input)
    this.track(input)
    await this.orchestrator.prewarm(request)
  }

  invalidate(workspace: string, _paths?: readonly string[]): boolean {
    const key = keyOf(workspace)
    this.generations.set(key, (this.generations.get(key) ?? 0) + 1)
    const scopeIds = this.scopes.get(key)
    this.scopes.delete(key)
    if (scopeIds === undefined) return false
    let invalidated = false
    for (const scopeId of scopeIds) {
      if (this.orchestrator.invalidate({ workspaceId: key, scopeId })) invalidated = true
    }
    return invalidated
  }

  dispose(): void {
    for (const stop of this.reconcilers.values()) stop()
    this.reconcilers.clear()
    for (const workspace of [...this.scopes.keys()]) this.invalidate(workspace)
  }

  private track(input: HostReviewPreparationInput<TSnapshot>): void {
    const workspace = input.workspace
    const scopeId = input.scopeId
    const key = keyOf(workspace)
    const scopeIds = this.scopes.get(key) ?? new Set<string>()
    scopeIds.add(scopeId)
    this.scopes.set(key, scopeIds)
    this.startReconciliation(input)
  }

  private startReconciliation(input: HostReviewPreparationInput<TSnapshot>): void {
    if (!(this.reconcileIntervalMs > 0)) return
    const worktree = resolve(input.worktree ?? input.workspace)
    const runGit = input.runGit ?? defaultGit
    const key = `${keyOf(input.workspace)}\u0000${worktree}\u0000${String(this.reconcileIntervalMs)}`
    if (this.reconcilers.has(key)) return
    const stop = startWorktreeReconciliation(worktree, runGit, {
      intervalMs: this.reconcileIntervalMs,
    })
    this.reconcilers.set(key, stop)
  }

  private requestFor(
    input: HostReviewPreparationInput<TSnapshot>,
  ): ReviewPreparationRequest<TSnapshot> {
    const workspaceId = keyOf(input.workspace)
    const identity: PreventivePreparation = {
      workspaceId,
      scopeId: input.scopeId,
      generation: this.generationOf(input.workspace),
      inputDigest: input.inputDigest,
    }
    return {
      identity,
      worktree: input.worktree ?? input.workspace,
      runGit: input.runGit ?? defaultGit,
      reviewScope: input.reviewScope,
      changeDigest: input.changeDigest,
      ...(input.blocks === undefined ? {} : { blocks: input.blocks }),
      ...(input.mandatoryPaths === undefined ? {} : { mandatoryPaths: input.mandatoryPaths }),
      ...(input.mandatoryEvidenceIds === undefined
        ? {}
        : { mandatoryEvidenceIds: input.mandatoryEvidenceIds }),
      verifyHistory: input.verifyHistory,
      prepareSnapshotInputs: input.prepareSnapshotInputs,
      ...(input.lookupEvidence === undefined ? {} : { lookupEvidence: input.lookupEvidence }),
      ...(input.lookupChangedFiles === undefined
        ? {}
        : { lookupChangedFiles: input.lookupChangedFiles }),
      verifyFreshness: input.verifyFreshness,
    }
  }
}

function keyOf(workspace: string): string {
  return resolve(workspace)
}

export interface HostPreparationInvalidator {
  invalidate(workspace: string, paths?: readonly string[]): boolean
}

const activeInvalidators = new Set<HostPreparationInvalidator>()

export function registerHostPreparationInvalidator(
  invalidator: HostPreparationInvalidator,
): () => void {
  activeInvalidators.add(invalidator)
  return () => {
    activeInvalidators.delete(invalidator)
  }
}

/** Mirror host watcher/tool input invalidation into every active preparation graph. */
export function invalidateHostReviewPreparation(
  workspace: string,
  paths?: readonly string[],
): void {
  for (const invalidator of activeInvalidators) invalidator.invalidate(workspace, paths)
}
