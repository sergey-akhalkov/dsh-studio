import { createHash } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { acquireFileLock } from '../admission-lock.js'
import { decideArchiveAuthorization } from '../archive-authorization.js'
import { CHANGE_NAME } from '../command-parse.js'
import type { Definition } from '../definitions.js'
import { MAX_REVIEW_RECORD_BYTES, readWorkspaceFile, verifyEvidence } from '../evidence.js'
import { defaultGit, type GitRunner, isAncestor, resolveCommit, unmergedPaths } from '../git.js'
import type { HostAuth } from '../host-auth.js'
import {
  evaluateIntegrationReadiness,
  type IntegrationLaneDelivery,
} from '../integration-readiness.js'
import { readLaneHandoffWithReservations } from '../lane-handoff.js'
import { laneRootStoreRoot } from '../lane-roots.js'
import {
  authorizeMerge,
  resolveChangeDirectory,
  updateMergeState,
  verifyArchiveTransition,
  verifyMergeCommit,
} from '../merge-authorization.js'
import type { ReviewLiveEntry, ReviewSettledEntry } from '../review-status.js'
import { numberedTasks } from '../tasks.js'
import type {
  CompletionBoundary,
  DeliveryMilestone,
  IntegrationBatchCandidate,
  IntegrationBatchRecord,
} from './contracts.js'
import { pathsOverlap } from './dependencies.js'
import {
  planShapeDigest,
  readSiblingHandoffs,
  type SiblingHandoffRecord,
  verifyHandoffContentPreserved,
} from './reviews.js'

/**
 * Managed integration boundaries: serialization per shared target, live-input
 * exclusion, combined handoff evidence, and the existing archive and exact-pair
 * merge authorities at their completion boundaries. No boundary grants release
 * or publication authority.
 */

function foldPath(value: string): string {
  let canonical = value
  try {
    canonical = realpathSync(value)
  } catch {
    // New paths compare by their resolved spelling.
  }
  const unified = resolve(canonical).replaceAll('\\', '/').replace(/\/+$/u, '')
  return process.platform === 'win32' ? unified.toLowerCase() : unified
}

/* ------------------------------------------------------------------ */
/* shared target serialization                                         */
/* ------------------------------------------------------------------ */

const integrationQueues = new Map<string, Promise<void>>()

/**
 * Serialize integration work for one shared target across linked worktrees
 * and Host processes. Different targets run concurrently.
 */
export async function withSerializedIntegrationTarget<T>(
  input: { readonly workspace: string; readonly target: string },
  action: () => Promise<T>,
): Promise<T> {
  const root = await laneRootStoreRoot(input.workspace)
  const key = `${foldPath(root)}\u0000${input.target}`
  const lockName = `integration-${createHash('sha256').update(input.target).digest('hex').slice(0, 32)}`
  const previous = integrationQueues.get(key) ?? Promise.resolve()
  const run = previous
    .catch(() => undefined)
    .then(async () => {
      const release = await acquireFileLock(root, lockName, {
        timeoutMs: 30_000,
        pollMs: 10,
        staleMs: 60 * 60 * 1000,
      })
      try {
        return await action()
      } finally {
        await release()
      }
    })
  const tail = run.then(
    () => undefined,
    () => undefined,
  )
  integrationQueues.set(key, tail)
  try {
    return await run
  } finally {
    if (integrationQueues.get(key) === tail) integrationQueues.delete(key)
  }
}

/* ------------------------------------------------------------------ */
/* live review exclusion and snapshot independence                     */
/* ------------------------------------------------------------------ */

export type LiveReviewOperation = 'write' | 'integration' | 'build'

export type LiveReviewExclusion =
  | { readonly ok: true }
  | {
      readonly ok: false
      readonly code: 'LIVE_REVIEW_IN_PROGRESS'
      readonly reason: string
      readonly runIds: readonly string[]
    }

/**
 * A frozen snapshot review is independent of later worktree writes. A live
 * fallback review blocks mutation of its reviewed inputs, and a build waits for
 * any live review to settle because it can interrupt the review executor.
 */
export function evaluateLiveReviewExclusion(input: {
  readonly live: readonly ReviewLiveEntry[]
  readonly change?: string
  readonly operation: LiveReviewOperation
}): LiveReviewExclusion {
  const blocking = input.live.filter((entry) => {
    if (entry.expired === true) return false
    if (entry.state !== 'live' && entry.state !== 'starting' && entry.state !== 'waiting') {
      return false
    }
    if (input.operation === 'build') return true
    if (input.change !== undefined && entry.change !== input.change) return false
    return entry.reviewMode !== 'snapshot'
  })
  const first = blocking[0]
  if (first === undefined) return { ok: true }
  const runIds = [...new Set(blocking.map((entry) => entry.runId))]
  const reason =
    input.operation === 'build'
      ? `a build waits while live review run "${first.runId}" is ${first.state}; let the review settle before building`
      : `live review run "${first.runId}" is ${first.state} on live inputs for change "${first.change}"; a frozen snapshot review permits independent writes, a live-input review does not`
  return { ok: false, code: 'LIVE_REVIEW_IN_PROGRESS', reason, runIds }
}

/* ------------------------------------------------------------------ */
/* combined handoff evidence                                           */
/* ------------------------------------------------------------------ */

export type CombinedHandoffCheck =
  | { readonly ok: true }
  | {
      readonly ok: false
      readonly code: 'PLAN_CONFLICT' | 'MISSING_EVIDENCE' | 'UNVERIFIABLE' | 'REVISION_CHANGED'
      readonly reason: string
    }

/**
 * Reconcile persisted sibling handoffs against one assembled checkout: plan
 * text must agree, every completed child task must be ticked in the combined
 * plan, and every delivered implementation revision must be included.
 */
export async function verifyCombinedHandoffs(input: {
  readonly workspace: string
  readonly change: string
  readonly branch?: string
  readonly handoffs?: readonly SiblingHandoffRecord[]
  readonly runGit?: GitRunner
  readonly signal?: AbortSignal
}): Promise<CombinedHandoffCheck> {
  const runGit = input.runGit ?? defaultGit
  let handoffs: readonly SiblingHandoffRecord[]
  if (input.handoffs !== undefined) {
    handoffs = input.handoffs
  } else {
    const read = await readSiblingHandoffs(input.workspace, input.change)
    if (!read.ok) {
      return { ok: false, code: 'UNVERIFIABLE', reason: read.reason }
    }
    handoffs = read.handoffs
  }
  if (handoffs.length === 0) return { ok: true }
  let markdown: string
  try {
    markdown = await readFile(
      resolve(input.workspace, 'openspec', 'changes', input.change, 'tasks.md'),
      'utf8',
    )
  } catch {
    return {
      ok: false,
      code: 'MISSING_EVIDENCE',
      reason: `the combined plan for change "${input.change}" is unreadable in this checkout`,
    }
  }
  const head = await resolveCommit(input.workspace, input.branch ?? 'HEAD', runGit, input.signal)
  if (head === undefined) {
    return {
      ok: false,
      code: 'UNVERIFIABLE',
      reason: 'the combined target revision cannot be resolved',
    }
  }
  const shape = planShapeDigest(markdown)
  const tasks = numberedTasks(markdown)
  const checked = new Set(tasks.filter((task) => task.checked).map((task) => task.id))
  for (const handoff of handoffs) {
    if (handoff.planShapeDigest !== shape) {
      return {
        ok: false,
        code: 'PLAN_CONFLICT',
        reason: `handoff "${handoff.handoffId}" carries a conflicting plan for change "${input.change}"`,
      }
    }
    for (const taskId of handoff.completedTaskIds) {
      if (!checked.has(taskId)) {
        return {
          ok: false,
          code: 'MISSING_EVIDENCE',
          reason: `handoff "${handoff.handoffId}" task "${taskId}" is not checked in the combined plan`,
        }
      }
    }
    const revision = await resolveCommit(
      input.workspace,
      handoff.implementationRevision,
      runGit,
      input.signal,
    )
    if (revision === undefined) {
      return {
        ok: false,
        code: 'UNVERIFIABLE',
        reason: `handoff "${handoff.handoffId}" implementation revision cannot be resolved`,
      }
    }
    const included = await isAncestor(input.workspace, revision, head, runGit, input.signal)
    if (included !== true) {
      return {
        ok: false,
        code: 'MISSING_EVIDENCE',
        reason: `handoff "${handoff.handoffId}" implementation revision is not included in the combined target`,
      }
    }
    const preserved = await verifyHandoffContentPreserved(
      input.workspace,
      handoff,
      head,
      runGit,
      input.signal,
    )
    if (!preserved.ok) {
      return {
        ok: false,
        code: 'REVISION_CHANGED',
        reason: preserved.reason,
      }
    }
  }
  return { ok: true }
}

/* ------------------------------------------------------------------ */
/* completion boundaries                                               */
/* ------------------------------------------------------------------ */

export interface BoundaryEvidenceInput {
  readonly workspace: string
  readonly change: string
  readonly boundary: CompletionBoundary
  /** The assembled branch ref; defaults to HEAD. */
  readonly branch?: string
  /** The target base ref; required for the integrate boundary. */
  readonly base?: string
  readonly lanes?: readonly IntegrationLaneDelivery[]
  readonly live?: readonly ReviewLiveEntry[]
  readonly settled?: readonly ReviewSettledEntry[]
  readonly definitions?: readonly Definition[]
  readonly auth?: HostAuth
  readonly handoffs?: readonly SiblingHandoffRecord[]
  readonly runGit?: GitRunner
  readonly signal?: AbortSignal
}

export interface PinnedBoundaryEvidence {
  readonly change: string
  readonly boundary: CompletionBoundary
  readonly branch: string
  readonly base?: string
  readonly head: string
  readonly baseHead?: string
  readonly authorizedAt: number
}

export type BoundaryEvidenceResult =
  | {
      readonly ok: true
      readonly boundary: CompletionBoundary
      readonly head: string
      readonly baseHead?: string
      readonly archiveAuthorized: boolean
      readonly mergeAuthorized: boolean
      readonly pinned: PinnedBoundaryEvidence
    }
  | {
      readonly ok: false
      readonly boundary: CompletionBoundary
      readonly code: string
      readonly reason: string
      readonly detail?: string
      readonly remedy?: string
      readonly head?: string
    }

function boundaryFailure(
  boundary: CompletionBoundary,
  code: string,
  reason: string,
  extra: { readonly head?: string; readonly detail?: string; readonly remedy?: string } = {},
): BoundaryEvidenceResult {
  return {
    ok: false,
    boundary,
    code,
    reason,
    ...(extra.head === undefined ? {} : { head: extra.head }),
    ...(extra.detail === undefined ? {} : { detail: extra.detail }),
    ...(extra.remedy === undefined ? {} : { remedy: extra.remedy }),
  }
}

async function currentIntegrationPass(input: {
  readonly workspace: string
  readonly change: string
  readonly runGit: GitRunner
}): Promise<{ readonly ok: true } | { readonly ok: false; readonly detail: string }> {
  const check = await verifyEvidence(
    {
      kind: 'record',
      rule: 'integration-review',
      change: '{name}',
      phase: 'integration',
      scope: 'whole',
      verdict: 'PASS',
      digest: 'current-worktree',
      path: '.dsh/workflows/records/integration-review/{name}/integration.json',
    },
    { workspace: input.workspace, values: { name: input.change }, runGit: input.runGit },
  )
  return check.ok ? { ok: true } : { ok: false, detail: check.failure.detail }
}

/**
 * Verify all evidence for one completion boundary at the exact current target
 * revision. `implement` proves combined implementation/review evidence without
 * archive or merge authority; `archive` adds the integration PASS and existing
 * archive authorization; `integrate` adds the exact-pair managed merge
 * authorization. A moved branch or base invalidates the result.
 */
export async function verifyBoundaryEvidence(
  input: BoundaryEvidenceInput,
): Promise<BoundaryEvidenceResult> {
  const runGit = input.runGit ?? defaultGit
  const { workspace, change, boundary } = input
  if (!CHANGE_NAME.test(change)) {
    return boundaryFailure(
      boundary,
      'INVALID_CHANGE',
      `"${change.slice(0, 60)}" is not a valid change name`,
    )
  }
  const branchRef = input.branch ?? 'HEAD'
  const headBefore = await resolveCommit(workspace, branchRef, runGit, input.signal)
  if (headBefore === undefined) {
    return boundaryFailure(
      boundary,
      'UNVERIFIABLE',
      `the target revision "${branchRef}" cannot be resolved`,
    )
  }
  let baseHeadBefore: string | undefined
  if (boundary === 'integrate') {
    if (input.base === undefined || input.base.trim() === '') {
      return boundaryFailure(
        boundary,
        'AUTHORIZATION_REQUIRED',
        'the integrate boundary requires the exact target base reference',
        { head: headBefore },
      )
    }
    baseHeadBefore = await resolveCommit(workspace, input.base, runGit, input.signal)
    if (baseHeadBefore === undefined) {
      return boundaryFailure(
        boundary,
        'UNVERIFIABLE',
        `the target base "${input.base}" cannot be resolved`,
        { head: headBefore },
      )
    }
  }
  const live = input.live ?? []
  const settled = input.settled ?? []
  const exclusion = evaluateLiveReviewExclusion({
    live,
    change,
    operation: 'integration',
  })
  if (!exclusion.ok) {
    return boundaryFailure(boundary, exclusion.code, exclusion.reason, { head: headBefore })
  }
  let deliveries: readonly IntegrationLaneDelivery[]
  if (input.lanes !== undefined) {
    deliveries = input.lanes
  } else {
    const handoff = await readLaneHandoffWithReservations(workspace, change)
    if (!handoff.ok) {
      return boundaryFailure(boundary, 'UNVERIFIABLE', handoff.reason, { head: headBefore })
    }
    deliveries = handoff.deliveries
  }
  const combined = await verifyCombinedHandoffs({
    workspace,
    change,
    branch: branchRef,
    ...(input.handoffs === undefined ? {} : { handoffs: input.handoffs }),
    runGit,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  if (!combined.ok) {
    return boundaryFailure(boundary, combined.code, combined.reason, { head: headBefore })
  }
  const readiness = await evaluateIntegrationReadiness({
    workspace,
    change,
    branch: headBefore,
    lanes: deliveries,
    live,
    settled,
    runGit,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  if (!readiness.ready) {
    const code = /is (?:live|starting|waiting)\b/u.test(readiness.detail)
      ? 'LIVE_REVIEW'
      : /approval|PASS/u.test(readiness.detail)
        ? 'MISSING_APPROVAL'
        : readiness.state === 'unverifiable'
          ? 'UNVERIFIABLE'
          : 'NOT_READY'
    return boundaryFailure(boundary, code, readiness.detail, {
      head: headBefore,
      detail: readiness.detail,
      remedy: readiness.remedy,
    })
  }
  const headNow = await resolveCommit(workspace, branchRef, runGit, input.signal)
  if (headNow === undefined) {
    return boundaryFailure(boundary, 'UNVERIFIABLE', 'the target revision became unreadable', {
      head: headBefore,
    })
  }
  if (headNow !== headBefore) {
    return boundaryFailure(
      boundary,
      'REVISION_CHANGED',
      'the target revision moved while its boundary evidence was being verified; re-evaluate the new revision',
      { head: headBefore },
    )
  }
  if (boundary === 'implement') {
    const pinned: PinnedBoundaryEvidence = {
      change,
      boundary,
      branch: branchRef,
      head: headBefore,
      authorizedAt: Date.now(),
    }
    return {
      ok: true,
      boundary,
      head: headBefore,
      archiveAuthorized: false,
      mergeAuthorized: false,
      pinned,
    }
  }
  if (boundary === 'archive') {
    const pass = await currentIntegrationPass({ workspace, change, runGit })
    if (!pass.ok) {
      return boundaryFailure(
        boundary,
        'MISSING_APPROVAL',
        `the current integration-review PASS is missing, stale or invalid: ${pass.detail}`,
        {
          head: headBefore,
          remedy: `run workflows(action: "start", definitionId: "integration-review", change: "${change}") and wait for its PASS`,
        },
      )
    }
    const decision = await decideArchiveAuthorization(workspace, change, {
      definitions: input.definitions ?? [],
      ...(input.auth === undefined ? {} : { auth: input.auth }),
    })
    if (decision.kind === 'deny') {
      return boundaryFailure(boundary, 'ARCHIVE_DENIED', decision.reason, { head: headBefore })
    }
    const finalHead = await resolveCommit(workspace, branchRef, runGit, input.signal)
    if (finalHead !== headBefore) {
      return boundaryFailure(
        boundary,
        'REVISION_CHANGED',
        'the target revision moved during archive authorization; re-evaluate the new revision',
        { head: headBefore },
      )
    }
    const pinned: PinnedBoundaryEvidence = {
      change,
      boundary,
      branch: branchRef,
      head: headBefore,
      authorizedAt: Date.now(),
    }
    return {
      ok: true,
      boundary,
      head: headBefore,
      archiveAuthorized: true,
      mergeAuthorized: false,
      pinned,
    }
  }
  // integrate: exact-pair authority; authorizeMerge performs its own final pair re-read.
  if (input.base === undefined || baseHeadBefore === undefined) {
    return boundaryFailure(
      boundary,
      'AUTHORIZATION_REQUIRED',
      'the integrate boundary requires the exact target base reference',
      { head: headBefore },
    )
  }
  const merge = await authorizeMerge({
    workspace,
    change,
    branch: branchRef,
    base: input.base,
    lanes: deliveries,
    live,
    settled,
    runGit,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  if (!merge.ok) {
    return boundaryFailure(boundary, 'MERGE_DENIED', merge.reason, { head: headBefore })
  }
  const finalHead = await resolveCommit(workspace, branchRef, runGit, input.signal)
  const finalBase = await resolveCommit(workspace, input.base, runGit, input.signal)
  if (finalHead !== headBefore || finalBase !== baseHeadBefore) {
    return boundaryFailure(
      boundary,
      'REVISION_CHANGED',
      'the exact merge pair moved while its boundary evidence was being authorized; re-evaluate the live pair',
      { head: headBefore },
    )
  }
  const pinned: PinnedBoundaryEvidence = {
    change,
    boundary,
    branch: branchRef,
    base: input.base,
    head: headBefore,
    baseHead: baseHeadBefore,
    authorizedAt: Date.now(),
  }
  return {
    ok: true,
    boundary,
    head: headBefore,
    baseHead: baseHeadBefore,
    archiveAuthorized: false,
    mergeAuthorized: true,
    pinned,
  }
}

/**
 * Revalidate earlier boundary evidence against the current branch/base. Any
 * revision movement after the gate invalidates its applicability.
 */
export async function validatePinnedBoundaryEvidence(input: {
  readonly workspace: string
  readonly pinned: PinnedBoundaryEvidence
  readonly branch?: string
  readonly base?: string
  readonly runGit?: GitRunner
  readonly signal?: AbortSignal
}): Promise<
  | { readonly ok: true; readonly head: string }
  | { readonly ok: false; readonly code: 'REVISION_CHANGED'; readonly reason: string }
> {
  const runGit = input.runGit ?? defaultGit
  if (input.branch !== undefined && input.branch !== input.pinned.branch) {
    return {
      ok: false,
      code: 'REVISION_CHANGED',
      reason: 'the branch reference was substituted for the pinned boundary reference',
    }
  }
  if (input.base !== undefined && input.base !== input.pinned.base) {
    return {
      ok: false,
      code: 'REVISION_CHANGED',
      reason: 'the base reference was substituted for the pinned boundary reference',
    }
  }
  const branch = input.pinned.branch
  const head = await resolveCommit(input.workspace, branch, runGit, input.signal)
  if (head === undefined) {
    return {
      ok: false,
      code: 'REVISION_CHANGED',
      reason: `the target revision "${branch}" can no longer be resolved`,
    }
  }
  if (head !== input.pinned.head) {
    return {
      ok: false,
      code: 'REVISION_CHANGED',
      reason:
        'the target revision moved after the boundary gate; the earlier evidence cannot complete the new revision',
    }
  }
  if (input.pinned.base !== undefined) {
    const base = input.pinned.base
    const baseHead = await resolveCommit(input.workspace, base, runGit, input.signal)
    if (baseHead === undefined || baseHead !== input.pinned.baseHead) {
      return {
        ok: false,
        code: 'REVISION_CHANGED',
        reason: 'the target base moved after the boundary gate; the exact-pair decision is stale',
      }
    }
  }
  return { ok: true, head }
}

/* ------------------------------------------------------------------ */
/* change-lead integration queue and frozen batches                    */
/* ------------------------------------------------------------------ */

export interface PreparedChangeRevision extends IntegrationBatchCandidate {
  readonly milestone: DeliveryMilestone
  readonly baseHead: string
  readonly paths?: readonly string[]
  readonly conflictsWith?: readonly string[]
}

export interface IntegrationBatchDraft {
  readonly targetBaseRef: string
  readonly targetBaseHead: string
  readonly candidates: readonly IntegrationBatchCandidate[]
}

/** Deterministic digest of the tested base, participating heads and declared inputs. */
export function computeIntegrationBatchDigest(input: {
  readonly baseHead: string
  readonly candidates: readonly IntegrationBatchCandidate[]
}): string {
  const hash = createHash('sha256')
  hash.update(input.baseHead)
  for (const candidate of [...input.candidates].sort((left, right) =>
    left.change.localeCompare(right.change),
  )) {
    hash.update('\0change\0')
    hash.update(candidate.change)
    hash.update('\0head\0')
    hash.update(candidate.head)
    const inputs = candidate.verificationInputs ?? {}
    for (const key of Object.keys(inputs).sort()) {
      hash.update('\0input\0')
      hash.update(key)
      hash.update('\0')
      hash.update(inputs[key] ?? '')
    }
    for (const obligation of [...(candidate.obligations ?? [])].sort()) {
      hash.update('\0obligation\0')
      hash.update(obligation)
    }
  }
  return hash.digest('hex')
}

function candidateConflicts(left: PreparedChangeRevision, right: PreparedChangeRevision): boolean {
  if (left.conflictsWith?.includes(right.change) === true) return true
  if (right.conflictsWith?.includes(left.change) === true) return true
  const leftPaths = left.paths ?? []
  const rightPaths = right.paths ?? []
  return leftPaths.some((path) => rightPaths.some((other) => pathsOverlap(path, other)))
}

/**
 * Group compatible prepared revisions for one shared full verification. Only
 * prepared milestones on the current target base participate, implementation
 * work still in progress never blocks a ready batch, and overlapping declared
 * write paths or explicit conflicts are split into separate batches.
 */
export function groupCompatiblePreparedRevisions(input: {
  readonly prepared: readonly PreparedChangeRevision[]
  readonly targetBaseRef: string
  readonly targetBaseHead: string
}): readonly IntegrationBatchDraft[] {
  const groups: Array<{
    readonly candidates: PreparedChangeRevision[]
    readonly draft: IntegrationBatchDraft
  }> = []
  const eligible = input.prepared
    .filter(
      (entry) =>
        entry.milestone === 'prepared_for_verification' &&
        entry.baseHead === input.targetBaseHead &&
        entry.change.trim() !== '' &&
        entry.head.trim() !== '',
    )
    .sort((left, right) => left.change.localeCompare(right.change))
  for (const revision of eligible) {
    let placed = false
    for (const group of groups) {
      if (group.candidates.some((existing) => candidateConflicts(existing, revision))) continue
      group.candidates.push(revision)
      ;(group.draft.candidates as IntegrationBatchCandidate[]).push({
        change: revision.change,
        workspace: revision.workspace,
        branch: revision.branch,
        head: revision.head,
        ...(revision.obligations === undefined ? {} : { obligations: revision.obligations }),
        ...(revision.verificationInputs === undefined
          ? {}
          : { verificationInputs: revision.verificationInputs }),
      })
      placed = true
      break
    }
    if (placed) continue
    const candidate: IntegrationBatchCandidate = {
      change: revision.change,
      workspace: revision.workspace,
      branch: revision.branch,
      head: revision.head,
      ...(revision.obligations === undefined ? {} : { obligations: revision.obligations }),
      ...(revision.verificationInputs === undefined
        ? {}
        : { verificationInputs: revision.verificationInputs }),
    }
    groups.push({
      candidates: [revision],
      draft: {
        targetBaseRef: input.targetBaseRef,
        targetBaseHead: input.targetBaseHead,
        candidates: [candidate],
      },
    })
  }
  return groups.map((group) => group.draft)
}

export type FreezeIntegrationBatchResult =
  | { readonly ok: true; readonly batch: IntegrationBatchRecord }
  | {
      readonly ok: false
      readonly code: 'STALE_HEAD' | 'MERGE_CONFLICT' | 'UNVERIFIABLE'
      readonly reason: string
      readonly failedChange?: string
    }

/**
 * Assemble the temporary integration candidate for a batch without updating
 * the target branch. The frozen revision is the resulting merge commit of the
 * verified base and participating heads; a conflict aborts and names the lead.
 */
export async function freezeIntegrationBatch(input: {
  readonly workspace: string
  readonly targetBaseRef: string
  readonly targetBaseHead: string
  readonly candidates: readonly IntegrationBatchCandidate[]
  readonly now: number
  readonly runGit?: GitRunner
  readonly signal?: AbortSignal
}): Promise<FreezeIntegrationBatchResult> {
  const runGit = input.runGit ?? defaultGit
  if (input.candidates.length === 0) {
    return {
      ok: false,
      code: 'UNVERIFIABLE',
      reason: 'an integration batch needs at least one candidate',
    }
  }
  const base = await resolveCommit(input.workspace, input.targetBaseHead, runGit, input.signal)
  if (base === undefined) {
    return {
      ok: false,
      code: 'UNVERIFIABLE',
      reason: `the target base "${input.targetBaseHead}" cannot be resolved`,
    }
  }
  const resolvedCandidates: Array<IntegrationBatchCandidate & { readonly head: string }> = []
  for (const candidate of [...input.candidates].sort((left, right) =>
    left.change.localeCompare(right.change),
  )) {
    const head = await resolveCommit(candidate.workspace, candidate.head, runGit, input.signal)
    const branchHead = await resolveCommit(
      candidate.workspace,
      candidate.branch,
      runGit,
      input.signal,
    )
    if (head === undefined || branchHead === undefined || branchHead !== head) {
      return {
        ok: false,
        code: 'STALE_HEAD',
        reason: `change "${candidate.change}" branch "${candidate.branch}" does not resolve to its prepared head`,
        failedChange: candidate.change,
      }
    }
    resolvedCandidates.push({ ...candidate, head })
  }
  const temporary = await mkdtemp(join(tmpdir(), 'dsh-integration-batch-'))
  let worktreeAdded = false
  try {
    await runGit(['worktree', 'add', '--detach', temporary, base], input.workspace, input.signal)
    worktreeAdded = true
    for (const candidate of resolvedCandidates) {
      try {
        await runGit(['merge', '--no-ff', '--no-edit', candidate.head], temporary, input.signal)
      } catch {
        await runGit(['merge', '--abort'], temporary).catch(() => undefined)
        return {
          ok: false,
          code: 'MERGE_CONFLICT',
          reason: `change "${candidate.change}" conflicts while assembling the frozen integration candidate; returned to its Change Lead`,
          failedChange: candidate.change,
        }
      }
    }
    const frozen = await resolveCommit(temporary, 'HEAD', runGit, input.signal)
    if (frozen === undefined) {
      return {
        ok: false,
        code: 'UNVERIFIABLE',
        reason: 'the frozen integration revision cannot be resolved',
      }
    }
    const batchId = `batch-${computeIntegrationBatchDigest({
      baseHead: base,
      candidates: resolvedCandidates,
    }).slice(0, 20)}`
    return {
      ok: true,
      batch: {
        batchId,
        targetBaseRef: input.targetBaseRef,
        targetBaseHead: base,
        candidates: resolvedCandidates,
        frozenRevision: frozen,
        status: 'frozen',
        gateRequests: 0,
        createdAt: input.now,
        updatedAt: input.now,
      },
    }
  } catch (error) {
    return {
      ok: false,
      code: 'UNVERIFIABLE',
      reason: error instanceof Error ? error.message : String(error),
    }
  } finally {
    if (worktreeAdded) {
      await runGit(['worktree', 'remove', '--force', temporary], input.workspace).catch(
        () => undefined,
      )
    }
    await rm(temporary, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 }).catch(
      () => undefined,
    )
  }
}

export interface IntegrationBatchGateRequest {
  readonly batchId: string
  readonly revision: string
  readonly baseHead: string
  readonly heads: Readonly<Record<string, string>>
  readonly workerPool: 'configured'
  readonly coveredInputDigest: string
}

export interface IntegrationBatchGateResult {
  readonly exitCode: number
  readonly output?: string
  readonly reason?: string
  readonly failedChanges?: readonly string[]
}

export type VerifyIntegrationBatchResult =
  | {
      readonly ok: true
      readonly batch: IntegrationBatchRecord
      readonly ranGate: boolean
    }
  | {
      readonly ok: false
      readonly code:
        | 'LIVE_REVIEW_IN_PROGRESS'
        | 'VERIFICATION_FAILED'
        | 'VERIFICATION_IN_PROGRESS'
        | 'BATCH_NOT_FROZEN'
      readonly reason: string
      readonly batch: IntegrationBatchRecord
      readonly ranGate: boolean
      readonly failedChanges?: readonly string[]
    }

/**
 * Request one full configured-pool gate for a frozen integration batch. A
 * batch already verifying, passed or failed is never sent to the gate again;
 * a live review that a build could interrupt defers the request.
 */
export async function verifyIntegrationBatch(input: {
  readonly batch: IntegrationBatchRecord
  readonly live?: readonly ReviewLiveEntry[]
  readonly runGate: (request: IntegrationBatchGateRequest) => Promise<IntegrationBatchGateResult>
  readonly now: number
  /** The caller already atomically reserved this batch as verifying. */
  readonly reserved?: boolean
}): Promise<VerifyIntegrationBatchResult> {
  const { batch } = input
  if (batch.status === 'passed' && batch.verification !== undefined) {
    return { ok: true, batch, ranGate: false }
  }
  if (batch.status === 'failed') {
    return {
      ok: false,
      code: 'VERIFICATION_FAILED',
      reason: batch.failure?.reason ?? 'the frozen batch verification failed',
      batch,
      ranGate: false,
      ...(batch.failure?.failedChanges === undefined
        ? {}
        : { failedChanges: batch.failure.failedChanges }),
    }
  }
  if (batch.status === 'verifying' && input.reserved !== true) {
    return {
      ok: false,
      code: 'VERIFICATION_IN_PROGRESS',
      reason: 'the frozen batch already has a verification request in flight',
      batch,
      ranGate: false,
    }
  }
  const exclusion = evaluateLiveReviewExclusion({
    live: input.live ?? [],
    operation: 'build',
  })
  if (!exclusion.ok) {
    return {
      ok: false,
      code: 'LIVE_REVIEW_IN_PROGRESS',
      reason: exclusion.reason,
      batch,
      ranGate: false,
    }
  }
  const heads: Record<string, string> = {}
  for (const candidate of batch.candidates) heads[candidate.change] = candidate.head
  const coveredInputDigest = computeIntegrationBatchDigest({
    baseHead: batch.targetBaseHead,
    candidates: batch.candidates,
  })
  let result: IntegrationBatchGateResult
  try {
    result = await input.runGate({
      batchId: batch.batchId,
      revision: batch.frozenRevision,
      baseHead: batch.targetBaseHead,
      heads,
      workerPool: 'configured',
      coveredInputDigest,
    })
  } catch (error) {
    result = {
      exitCode: 1,
      reason: error instanceof Error ? error.message : String(error),
    }
  }
  const next: IntegrationBatchRecord = {
    ...batch,
    status: result.exitCode === 0 ? 'passed' : 'failed',
    gateRequests: batch.gateRequests + 1,
    updatedAt: input.now,
    ...(result.exitCode === 0
      ? {
          verification: {
            exitCode: result.exitCode,
            verifiedRevision: batch.frozenRevision,
            verifiedBaseHead: batch.targetBaseHead,
            verifiedHeads: heads,
            coveredInputDigest,
            checkedAt: input.now,
            ...(result.output === undefined ? {} : { output: result.output }),
          },
        }
      : {
          failure: {
            exitCode: result.exitCode,
            reason: result.reason ?? result.output ?? 'the frozen batch verification failed',
            failedAt: input.now,
            ...(result.failedChanges === undefined ? {} : { failedChanges: result.failedChanges }),
          },
        }),
  }
  if (result.exitCode === 0) return { ok: true, batch: next, ranGate: true }
  return {
    ok: false,
    code: 'VERIFICATION_FAILED',
    reason: next.failure?.reason ?? 'the frozen batch verification failed',
    batch: next,
    ranGate: true,
    ...(result.failedChanges === undefined ? {} : { failedChanges: result.failedChanges }),
  }
}

/** Leads that must receive a failed batch verification result. */
export function batchFailureRecipients(
  batch: IntegrationBatchRecord,
): readonly { readonly change: string; readonly workspace: string }[] {
  const named = batch.failure?.failedChanges
  const candidates =
    named === undefined || named.length === 0
      ? batch.candidates
      : batch.candidates.filter((candidate) => named.includes(candidate.change))
  return candidates.map((candidate) => ({
    change: candidate.change,
    workspace: candidate.workspace,
  }))
}

export interface BatchAdministrativeTransition {
  readonly kind: 'approval' | 'task_tick' | 'archive' | 'administrative'
  readonly verified: boolean
  readonly changedPaths: readonly string[]
  /** The verified transition is bound to exactly these candidate revisions. */
  readonly reviewedHead?: string
  readonly head?: string
}

/**
 * Confirm that every commit between a verified candidate revision and the
 * current branch head is a standard administrative transition: review/task
 * updates on the active change or a verified standard archive moving the
 * change with synchronized specs. Any other changed path returns undefined so
 * coverage requires a replacement candidate.
 */
export async function verifyAdministrativeTransition(input: {
  readonly workspace: string
  readonly change: string
  readonly reviewedHead: string
  readonly head: string
  readonly runGit?: GitRunner
  readonly signal?: AbortSignal
}): Promise<BatchAdministrativeTransition | undefined> {
  const runGit = input.runGit ?? defaultGit
  const reviewed = await resolveCommit(input.workspace, input.reviewedHead, runGit, input.signal)
  const head = await resolveCommit(input.workspace, input.head, runGit, input.signal)
  if (reviewed === undefined || head === undefined) return undefined
  if (reviewed === head) return undefined
  const ancestor = await isAncestor(input.workspace, reviewed, head, runGit, input.signal)
  if (ancestor !== true) return undefined
  const diffPaths = async (from: string, to: string): Promise<string[] | undefined> => {
    try {
      const raw = await runGit(['diff', '--name-only', from, to], input.workspace, input.signal)
      return raw
        .toString('utf8')
        .split(/\r?\n/u)
        .map((line) => line.trim())
        .filter((path) => path !== '')
    } catch {
      return undefined
    }
  }
  const allPaths = await diffPaths(reviewed, head)
  if (allPaths === undefined || allPaths.length === 0) return undefined
  let commits: string[]
  try {
    const raw = await runGit(
      ['rev-list', '--reverse', '--first-parent', `${reviewed}..${head}`],
      input.workspace,
      input.signal,
    )
    commits = raw
      .toString('utf8')
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter((line) => line !== '')
  } catch {
    return undefined
  }
  const activePrefix = `openspec/changes/${input.change}/`
  const isAdminPath = (path: string): boolean =>
    path === `${activePrefix}tasks.md` ||
    (path.startsWith(`${activePrefix}reviews/`) && path.endsWith('.json'))
  let sawArchive = false
  let sawApproval = false
  let sawTick = false
  for (const commit of commits) {
    let parents: string[]
    try {
      const raw = await runGit(
        ['rev-list', '--parents', '-n', '1', commit],
        input.workspace,
        input.signal,
      )
      const parts = raw.toString('utf8').trim().split(/\s+/u)
      parents = parts.slice(1)
    } catch {
      return undefined
    }
    const parent = parents[0]
    if (parent === undefined) return undefined
    const stepPaths = await diffPaths(parent, commit)
    if (stepPaths === undefined || stepPaths.length === 0) continue
    if (stepPaths.every(isAdminPath)) {
      if (stepPaths.some((path) => path.startsWith(`${activePrefix}reviews/`))) sawApproval = true
      if (stepPaths.some((path) => path === `${activePrefix}tasks.md`)) sawTick = true
      continue
    }
    const looksArchive = stepPaths.some(
      (path) => path.startsWith('openspec/changes/archive/') || path.startsWith('openspec/specs/'),
    )
    const transition = await verifyArchiveTransition({
      workspace: input.workspace,
      change: input.change,
      reviewedHead: parent,
      archivedHead: commit,
      runGit,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    })
    if (transition.ok) {
      sawArchive = true
      continue
    }
    if (looksArchive) {
      return { kind: 'archive', verified: false, changedPaths: allPaths }
    }
    return undefined
  }
  if (sawArchive) return { kind: 'archive', verified: true, changedPaths: allPaths }
  if (sawApproval && sawTick) {
    return { kind: 'administrative', verified: true, changedPaths: allPaths }
  }
  if (sawApproval) return { kind: 'approval', verified: true, changedPaths: allPaths }
  if (sawTick) return { kind: 'task_tick', verified: true, changedPaths: allPaths }
  return undefined
}

export type BatchCoverageResult =
  | {
      readonly ok: true
      readonly coveredObligations: readonly string[]
      readonly preservedByAdministration: boolean
    }
  | {
      readonly ok: false
      readonly code:
        | 'BATCH_NOT_PASSED'
        | 'BATCH_UNVERIFIED'
        | 'BASE_MOVED'
        | 'CHANGE_NOT_COVERED'
        | 'BRANCH_MISMATCH'
        | 'INPUTS_CHANGED'
        | 'IMPLEMENTATION_CHANGED'
        | 'ADMIN_TRANSITION_UNVERIFIED'
      readonly reason: string
    }

function allowedAdministrativePath(
  change: string,
  kind: BatchAdministrativeTransition['kind'],
  path: string,
): boolean {
  if (kind === 'approval') {
    return path.startsWith(`openspec/changes/${change}/reviews/`) && path.endsWith('.json')
  }
  if (kind === 'task_tick') return path === `openspec/changes/${change}/tasks.md`
  if (kind === 'administrative') {
    return (
      path === `openspec/changes/${change}/tasks.md` ||
      (path.startsWith(`openspec/changes/${change}/reviews/`) && path.endsWith('.json'))
    )
  }
  const archived = new RegExp(`^openspec/changes/archive/\\d{4}-\\d{2}-\\d{2}-${change}/`, 'u')
  return (
    path.startsWith(`openspec/changes/${change}/`) ||
    archived.test(path) ||
    path.startsWith('openspec/specs/')
  )
}

function isPreservedBaseTransitionPath(path: string): boolean {
  const normalized = path.replaceAll('\\', '/')
  // Only non-shipped documentation changes preserve coverage; shipped
  // instruction assets, generated copies, manifests and code require a batch.
  if (
    normalized.startsWith('packages/') ||
    normalized.startsWith('assets/') ||
    normalized.includes('/assets/') ||
    normalized.startsWith('scripts/') ||
    normalized.startsWith('.github/') ||
    normalized.startsWith('openspec/') ||
    normalized.includes('/lib/') ||
    normalized.startsWith('node_modules/')
  ) {
    return false
  }
  return normalized.startsWith('docs/') || /\.(?:md|mdx)$/iu.test(normalized)
}

async function changedPathsBetween(
  workspace: string,
  from: string,
  to: string,
  runGit: GitRunner,
  signal?: AbortSignal,
): Promise<readonly string[] | undefined> {
  try {
    const raw = await runGit(['diff', '--name-only', from, to], workspace, signal)
    return raw
      .toString('utf8')
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter((line) => line !== '')
  } catch {
    return undefined
  }
}

/**
 * Confirm that a target-base descendant preserves covered batch inputs. A
 * batch merge whose exact parents are merged changes, a verified administrative
 * archive/task/approval transition, or non-shipped documentation changes may
 * preserve coverage; implementation, dependency, lockfile and generated output
 * changes require a replacement batch.
 */
export async function verifyBaseTransitionForBatch(input: {
  readonly targetWorkspace: string
  readonly batch: IntegrationBatchRecord
  readonly currentBase: string
  readonly inputChange: string
  readonly runGit?: GitRunner
  readonly signal?: AbortSignal
}): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string }> {
  const runGit = input.runGit ?? defaultGit
  let commits: string[]
  try {
    const raw = await runGit(
      [
        'rev-list',
        '--reverse',
        '--first-parent',
        `${input.batch.targetBaseHead}..${input.currentBase}`,
      ],
      input.targetWorkspace,
      input.signal,
    )
    commits = raw
      .toString('utf8')
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter((line) => line !== '')
  } catch {
    return { ok: false, reason: 'the target base commits cannot be inspected' }
  }
  if (commits.length === 0) {
    return { ok: false, reason: 'the target base transition has no inspectable commit' }
  }
  const batchHeads = new Map(
    input.batch.candidates.map((candidate) => [candidate.head, candidate.change]),
  )
  const coversBatchHead = async (head: string): Promise<boolean> => {
    if (batchHeads.has(head)) return true
    for (const candidate of input.batch.candidates) {
      if (candidate.head === head) continue
      let branchHead: string | undefined
      try {
        branchHead = await resolveCommit(
          candidate.workspace,
          candidate.branch,
          runGit,
          input.signal,
        )
      } catch {
        branchHead = undefined
      }
      if (branchHead !== head) continue
      const transition = await verifyAdministrativeTransition({
        workspace: candidate.workspace,
        change: candidate.change,
        reviewedHead: candidate.head,
        head,
        runGit,
        ...(input.signal === undefined ? {} : { signal: input.signal }),
      })
      if (transition?.verified === true) return true
    }
    return false
  }
  const batchChanges = new Set([
    input.inputChange,
    ...input.batch.candidates.map((candidate) => candidate.change),
  ])
  for (const commit of commits) {
    let parents: string[]
    try {
      const raw = await runGit(
        ['rev-list', '--parents', '-n', '1', commit],
        input.targetWorkspace,
        input.signal,
      )
      parents = raw.toString('utf8').trim().split(/\s+/u).slice(1)
    } catch {
      return { ok: false, reason: `target base commit ${commit} parents cannot be read` }
    }
    const previous = parents[0]
    if (previous === undefined) {
      return { ok: false, reason: `target base commit ${commit} has no parent` }
    }
    const mergedHeads = parents.slice(1)
    let allBatchHeads = mergedHeads.length > 0
    for (const head of mergedHeads) {
      if (!(await coversBatchHead(head))) {
        allBatchHeads = false
        break
      }
    }
    if (allBatchHeads) {
      let verified = true
      for (const head of mergedHeads) {
        const invalid = await verifyMergeCommit(
          {
            workspace: input.targetWorkspace,
            previousHead: previous,
            baseHead: head,
            commit,
          },
          runGit,
        )
        if (invalid !== undefined) {
          verified = false
          break
        }
      }
      if (verified) continue
    }
    const changed = await changedPathsBetween(
      input.targetWorkspace,
      previous,
      commit,
      runGit,
      input.signal,
    )
    if (changed === undefined) {
      return { ok: false, reason: `target base commit ${commit} changed paths cannot be read` }
    }
    for (const path of changed) {
      const activeMatch = /^openspec\/changes\/([a-z0-9][a-z0-9-]*)\//u.exec(path)
      if (activeMatch?.[1] !== undefined && activeMatch[1] !== 'archive') {
        batchChanges.add(activeMatch[1])
      }
      const archiveMatch =
        /^openspec\/changes\/archive\/\d{4}-\d{2}-\d{2}-([a-z0-9][a-z0-9-]*)\//u.exec(path)
      if (archiveMatch?.[1] !== undefined) batchChanges.add(archiveMatch[1])
    }
    let adminVerified = false
    for (const change of batchChanges) {
      const transition = await verifyAdministrativeTransition({
        workspace: input.targetWorkspace,
        change,
        reviewedHead: previous,
        head: commit,
        runGit,
        ...(input.signal === undefined ? {} : { signal: input.signal }),
      })
      if (transition?.verified === true) {
        adminVerified = true
        break
      }
    }
    if (adminVerified) continue
    if (changed.every(isPreservedBaseTransitionPath)) continue
    return {
      ok: false,
      reason: `target base commit ${commit} changed covered inputs: ${changed
        .filter((path) => !isPreservedBaseTransitionPath(path))
        .slice(0, 5)
        .join(', ')}`,
    }
  }
  return { ok: true }
}

/**
 * Check whether one successful frozen-batch verification still covers a
 * candidate. Tested base, heads, revision and verification inputs bind the
 * result; verified administrative transitions may preserve it, while any
 * implementation edit, changed input or failed verification needs a new batch.
 */
export function validateBatchCoverage(input: {
  readonly batch: IntegrationBatchRecord
  readonly change: string
  readonly workspace?: string
  readonly branch: string
  readonly head: string
  readonly baseHead: string
  readonly verificationInputs?: Readonly<Record<string, string>>
  readonly verifiedBaseTransition?: boolean
  readonly administrativeTransition?: BatchAdministrativeTransition
}): BatchCoverageResult {
  const { batch } = input
  if (batch.status !== 'passed' || batch.verification === undefined) {
    return {
      ok: false,
      code: 'BATCH_NOT_PASSED',
      reason: 'the integration batch has no successful full verification result',
    }
  }
  if (batch.verification.exitCode !== 0) {
    return {
      ok: false,
      code: 'BATCH_NOT_PASSED',
      reason: 'the integration batch verification did not exit successfully',
    }
  }
  const expectedDigest = computeIntegrationBatchDigest({
    baseHead: batch.targetBaseHead,
    candidates: batch.candidates,
  })
  if (
    batch.verification.coveredInputDigest !== expectedDigest ||
    batch.verification.verifiedRevision !== batch.frozenRevision ||
    batch.verification.verifiedBaseHead !== batch.targetBaseHead
  ) {
    return {
      ok: false,
      code: 'BATCH_UNVERIFIED',
      reason: 'the stored verification binding does not match the frozen batch identity',
    }
  }
  if (input.baseHead !== batch.targetBaseHead && input.verifiedBaseTransition !== true) {
    return {
      ok: false,
      code: 'BASE_MOVED',
      reason:
        'the target base moved since batch verification; re-evaluate clean transition coverage or prepare a replacement batch',
    }
  }
  const candidate = batch.candidates.find((entry) => entry.change === input.change)
  if (
    candidate === undefined ||
    (input.workspace !== undefined &&
      foldPath(candidate.workspace) !== foldPath(input.workspace)) ||
    candidate.branch !== input.branch
  ) {
    return {
      ok: false,
      code: candidate === undefined ? 'CHANGE_NOT_COVERED' : 'BRANCH_MISMATCH',
      reason: `change "${input.change}" is not covered by batch "${batch.batchId}" in this workspace and branch`,
    }
  }
  const expectedInputs = candidate.verificationInputs ?? {}
  if (input.verificationInputs !== undefined) {
    const providedKeys = Object.keys(input.verificationInputs).sort()
    const expectedKeys = Object.keys(expectedInputs).sort()
    if (
      providedKeys.length !== expectedKeys.length ||
      providedKeys.some(
        (key, index) =>
          key !== expectedKeys[index] || input.verificationInputs?.[key] !== expectedInputs[key],
      )
    ) {
      return {
        ok: false,
        code: 'INPUTS_CHANGED',
        reason:
          'verification inputs changed since the frozen batch was verified; renewed coverage is required',
      }
    }
  }
  const coveredObligations = candidate.obligations ?? []
  if (input.head === candidate.head) {
    return { ok: true, coveredObligations, preservedByAdministration: false }
  }
  const transition = input.administrativeTransition
  if (transition === undefined) {
    return {
      ok: false,
      code: 'IMPLEMENTATION_CHANGED',
      reason:
        'the candidate implementation revision changed after batch verification; prepare and verify a replacement candidate',
    }
  }
  if (transition.verified !== true) {
    return {
      ok: false,
      code: 'ADMIN_TRANSITION_UNVERIFIED',
      reason: 'the post-verification transition is not verified',
    }
  }
  if (
    (transition.reviewedHead !== undefined && transition.reviewedHead !== candidate.head) ||
    (transition.head !== undefined && transition.head !== input.head)
  ) {
    return {
      ok: false,
      code: 'ADMIN_TRANSITION_UNVERIFIED',
      reason: 'the verified administrative transition is bound to different candidate revisions',
    }
  }
  if (
    transition.changedPaths.length === 0 ||
    transition.changedPaths.some(
      (path) => !allowedAdministrativePath(input.change, transition.kind, path),
    )
  ) {
    return {
      ok: false,
      code: 'IMPLEMENTATION_CHANGED',
      reason: 'the post-verification transition changed implementation or verification inputs',
    }
  }
  return { ok: true, coveredObligations, preservedByAdministration: true }
}

export interface RootIntegrationAuthorizeInput {
  readonly workspace: string
  readonly change: string
  readonly branch: string
  readonly base: string
  readonly signal?: AbortSignal
}

export type RootIntegrationResult =
  | {
      readonly ok: true
      readonly change: string
      readonly branchHead: string
      readonly baseHead: string
      readonly mergedHead: string
      readonly batchId: string
    }
  | {
      readonly ok: false
      readonly code: string
      readonly reason: string
      readonly returnedToLead: boolean
      readonly failedChange?: string
      readonly batchId?: string
    }

/**
 * Root-owned integration of one archived candidate: independently reconcile
 * canonical evidence, dependency satisfaction, archive state and batch
 * coverage, then serialize the target update and request the existing
 * Workflows merge authorization for the exact pair immediately before merging.
 * A lead completion report is never accepted as authority.
 */
export async function integrateRootCandidate(input: {
  readonly workspace: string
  readonly targetWorkspace: string
  readonly change: string
  readonly branch: string
  readonly base: string
  readonly batch: IntegrationBatchRecord
  readonly report?: {
    readonly change: string
    readonly completed?: boolean
    readonly message?: string
  }
  readonly dependenciesSatisfied: boolean
  readonly verificationInputs?: Readonly<Record<string, string>>
  readonly verifiedBaseTransition?: boolean | { readonly from: string; readonly to: string }
  readonly administrativeTransition?: BatchAdministrativeTransition
  readonly authorize: (
    input: RootIntegrationAuthorizeInput,
  ) => Promise<{ readonly ok: boolean; readonly reason?: string }>
  readonly runGit?: GitRunner
  readonly signal?: AbortSignal
}): Promise<RootIntegrationResult> {
  const runGit = input.runGit ?? defaultGit
  const aborted = (): boolean => input.signal?.aborted === true
  const fail = (
    code: string,
    reason: string,
    returnedToLead: boolean,
    extra: { readonly failedChange?: string } = {},
  ): RootIntegrationResult => ({
    ok: false,
    code,
    reason,
    returnedToLead,
    batchId: input.batch.batchId,
    ...extra,
  })
  if (!CHANGE_NAME.test(input.change)) {
    return fail('INVALID_CHANGE', 'the change name is invalid', false)
  }
  if (input.report !== undefined && input.report.change !== input.change) {
    return fail('INVALID_REPORT', 'the completion report names another change', false)
  }
  if (input.dependenciesSatisfied !== true) {
    return fail(
      'DEPENDENCY_UNSATISFIED',
      `change "${input.change}" has an unmet change dependency; the candidate is held without updating the target`,
      true,
      { failedChange: input.change },
    )
  }
  const branchHead = await resolveCommit(input.workspace, input.branch, runGit, input.signal)
  const baseHead = await resolveCommit(input.workspace, input.base, runGit, input.signal)
  if (branchHead === undefined || baseHead === undefined) {
    return fail('UNVERIFIABLE', 'the candidate branch or target base cannot be resolved', true, {
      failedChange: input.change,
    })
  }
  const directory = await resolveChangeDirectory(input.workspace, input.change)
  if (directory.candidates !== undefined) {
    return fail(
      'AMBIGUOUS_ARCHIVE',
      `change "${input.change}" has more than one archived directory`,
      true,
      { failedChange: input.change },
    )
  }
  if (directory.archived === undefined || directory.active !== undefined) {
    return fail(
      'NOT_ARCHIVED',
      `change "${input.change}" is not an archived candidate ready for root integration`,
      true,
      { failedChange: input.change },
    )
  }
  let boundBaseTransition: boolean | undefined
  if (typeof input.verifiedBaseTransition === 'object') {
    if (
      baseHead !== input.verifiedBaseTransition.to ||
      input.verifiedBaseTransition.from !== input.batch.targetBaseHead
    ) {
      return fail(
        'BASE_MOVED',
        'the verified base transition does not bind the current target base revision; renewed coverage is required',
        true,
        { failedChange: input.change },
      )
    }
  }
  if (baseHead !== input.batch.targetBaseHead) {
    const transition = await verifyBaseTransitionForBatch({
      targetWorkspace: input.targetWorkspace,
      batch: input.batch,
      currentBase: baseHead,
      inputChange: input.change,
      runGit,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    })
    if (!transition.ok) {
      return fail(
        'INPUTS_CHANGED',
        `the target base moved through an unverified transition: ${transition.reason}; renewed coverage is required`,
        true,
        { failedChange: input.change },
      )
    }
    boundBaseTransition = true
  }
  const coverage = validateBatchCoverage({
    batch: input.batch,
    change: input.change,
    workspace: input.workspace,
    branch: input.branch,
    head: branchHead,
    baseHead,
    ...(input.verificationInputs === undefined
      ? {}
      : { verificationInputs: input.verificationInputs }),
    ...(boundBaseTransition === undefined ? {} : { verifiedBaseTransition: boundBaseTransition }),
    ...(input.administrativeTransition === undefined
      ? {}
      : { administrativeTransition: input.administrativeTransition }),
  })
  if (!coverage.ok) {
    return fail(coverage.code, coverage.reason, true, { failedChange: input.change })
  }
  const integrationRecordPath = `.dsh/workflows/records/integration-review/${input.change}/integration.json`
  const integrationRecord = await readWorkspaceFile(
    input.workspace,
    integrationRecordPath,
    MAX_REVIEW_RECORD_BYTES,
  )
  if (integrationRecord === undefined) {
    return fail(
      'MISSING_INTEGRATION_PASS',
      'the canonical workspace has no workspace-local integration review record',
      true,
      { failedChange: input.change },
    )
  }
  let integrationParsed: unknown
  try {
    integrationParsed = JSON.parse(integrationRecord.text)
  } catch {
    integrationParsed = undefined
  }
  if (
    typeof integrationParsed !== 'object' ||
    integrationParsed === null ||
    (integrationParsed as Record<string, unknown>).verdict !== 'PASS' ||
    (integrationParsed as Record<string, unknown>).change !== input.change
  ) {
    return fail(
      'MISSING_INTEGRATION_PASS',
      'the canonical workspace integration review record is not a current PASS',
      true,
      { failedChange: input.change },
    )
  }
  // Committed portable approvals in the archived candidate tree.
  let approvalListing: Buffer
  try {
    approvalListing = await runGit(
      ['ls-tree', '-r', '--name-only', branchHead, '--', 'openspec/changes/archive'],
      input.workspace,
      input.signal,
    )
  } catch {
    return fail('UNVERIFIABLE', 'the archived candidate tree cannot be read', true, {
      failedChange: input.change,
    })
  }
  const approvalPattern = new RegExp(
    `^openspec/changes/archive/\\d{4}-\\d{2}-\\d{2}-${input.change}/reviews/[^/]+\\.json$`,
    'u',
  )
  const approvalPaths = approvalListing
    .toString('utf8')
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((path) => approvalPattern.test(path))
  if (approvalPaths.length === 0) {
    return fail(
      'MISSING_APPROVAL',
      'the archived candidate has no committed portable task approvals',
      true,
      { failedChange: input.change },
    )
  }
  for (const approvalPath of approvalPaths) {
    let content: Buffer
    try {
      content = await runGit(
        ['show', `${branchHead}:${approvalPath}`],
        input.workspace,
        input.signal,
      )
    } catch {
      return fail('MISSING_APPROVAL', `committed approval "${approvalPath}" cannot be read`, true, {
        failedChange: input.change,
      })
    }
    let approval: unknown
    try {
      approval = JSON.parse(content.toString('utf8'))
    } catch {
      approval = undefined
    }
    if (
      typeof approval !== 'object' ||
      approval === null ||
      (approval as Record<string, unknown>).verdict !== 'PASS' ||
      (approval as Record<string, unknown>).change !== input.change
    ) {
      return fail(
        'MISSING_APPROVAL',
        `committed approval "${approvalPath}" is not a current PASS for the change`,
        true,
        { failedChange: input.change },
      )
    }
  }
  return await withSerializedIntegrationTarget(
    { workspace: input.targetWorkspace, target: input.base },
    async (): Promise<RootIntegrationResult> => {
      const liveBranch = await resolveCommit(input.workspace, input.branch, runGit, input.signal)
      const liveBase = await resolveCommit(input.targetWorkspace, input.base, runGit, input.signal)
      if (liveBranch !== branchHead || liveBase !== baseHead) {
        return fail(
          'STALE_HEADS',
          'the candidate branch or target base moved before authorization; re-evaluate the new exact heads',
          liveBranch !== branchHead,
        )
      }
      const expectedTargetRef = `refs/heads/${input.base.replace(/^refs\/heads\//u, '')}`
      const readTargetSymbolic = async (
        signal: AbortSignal | undefined = input.signal,
      ): Promise<string | undefined> => {
        try {
          return (await runGit(['symbolic-ref', '-q', 'HEAD'], input.targetWorkspace, signal))
            .toString('utf8')
            .trim()
        } catch (error) {
          if (signal?.aborted === true) throw error
          return undefined
        }
      }
      const targetSymbolic = await readTargetSymbolic()
      const targetHead = await resolveCommit(input.targetWorkspace, 'HEAD', runGit, input.signal)
      if (targetHead !== baseHead || targetSymbolic !== expectedTargetRef) {
        return fail(
          'TARGET_CHECKOUT_MISMATCH',
          `the target checkout is not on branch "${input.base}" at the authorized base head; no merge was executed`,
          false,
        )
      }
      const readMergeHead = async (
        signal: AbortSignal | undefined = input.signal,
      ): Promise<
        { readonly readable: true; readonly head?: string } | { readonly readable: false }
      > => {
        try {
          const raw = (
            await runGit(
              ['rev-parse', '--verify', '--quiet', 'MERGE_HEAD'],
              input.targetWorkspace,
              signal,
            )
          )
            .toString('utf8')
            .trim()
          return raw === '' ? { readable: true } : { readable: true, head: raw }
        } catch (error) {
          if (signal?.aborted === true) throw error
          const exitCode = (error as { readonly exitCode?: number }).exitCode
          return exitCode === 1 ? { readable: true } : { readable: false }
        }
      }
      const readTargetDirty = async (
        signal: AbortSignal | undefined = input.signal,
      ): Promise<
        { readonly readable: true; readonly dirty: boolean } | { readonly readable: false }
      > => {
        try {
          const raw = await runGit(
            ['status', '--porcelain', '--untracked-files=no'],
            input.targetWorkspace,
            signal,
          )
          return { readable: true, dirty: raw.toString('utf8').trim() !== '' }
        } catch (error) {
          if (signal?.aborted === true) throw error
          return { readable: false }
        }
      }
      const pendingBefore = await readMergeHead()
      if (!pendingBefore.readable) {
        return fail(
          'UNVERIFIABLE',
          'the target worktree merge state cannot be read; no merge was executed',
          false,
        )
      }
      if (pendingBefore.head !== undefined) {
        return fail(
          'MERGE_IN_PROGRESS',
          'the target worktree already has an unfinished merge; the pre-existing merge was left untouched and no authorization was requested',
          false,
        )
      }
      const dirtyBefore = await readTargetDirty()
      if (!dirtyBefore.readable) {
        return fail(
          'UNVERIFIABLE',
          'the target worktree index state cannot be read; no merge was executed',
          false,
        )
      }
      if (dirtyBefore.dirty) {
        return fail(
          'DIRTY_WORKTREE',
          'the target worktree has staged or unstaged changes; no authorization or merge was executed',
          false,
        )
      }
      if (aborted()) {
        return fail(
          'CANCELLED',
          'the integration merge was stopped before authorization; no merge was executed',
          false,
          { failedChange: input.change },
        )
      }
      const authorized = await input.authorize({
        workspace: input.workspace,
        change: input.change,
        branch: input.branch,
        base: input.base,
        ...(input.signal === undefined ? {} : { signal: input.signal }),
      })
      if (aborted()) {
        return fail(
          'CANCELLED',
          'the integration merge was stopped during authorization; no merge was executed',
          false,
          { failedChange: input.change },
        )
      }
      if (!authorized.ok) {
        return fail(
          'MERGE_AUTHORIZATION_DENIED',
          authorized.reason ??
            'the Workflows merge gate refused the exact change workspace, branch and base',
          true,
          { failedChange: input.change },
        )
      }
      const [finalBranch, finalBase] = await Promise.all([
        resolveCommit(input.workspace, input.branch, runGit, input.signal),
        resolveCommit(input.targetWorkspace, input.base, runGit, input.signal),
      ])
      if (finalBranch !== branchHead || finalBase !== baseHead) {
        return fail(
          'STALE_HEADS',
          'the branch or base moved during authorization; no merge was executed',
          finalBranch !== branchHead,
        )
      }
      const finalSymbolic = await readTargetSymbolic()
      const finalTargetHead = await resolveCommit(
        input.targetWorkspace,
        'HEAD',
        runGit,
        input.signal,
      )
      if (finalSymbolic !== expectedTargetRef || finalTargetHead !== baseHead) {
        return fail(
          'TARGET_CHECKOUT_MISMATCH',
          'the target checkout branch or head changed during authorization; no merge was executed',
          false,
        )
      }
      const pendingAfterAuth = await readMergeHead()
      if (!pendingAfterAuth.readable) {
        return fail(
          'UNVERIFIABLE',
          'the target worktree merge state cannot be read; no merge was executed',
          false,
        )
      }
      if (pendingAfterAuth.head !== undefined) {
        return fail(
          'MERGE_IN_PROGRESS',
          'the target worktree already has an unfinished merge; the pre-existing merge was left untouched',
          false,
        )
      }
      const dirtyAfterAuth = await readTargetDirty()
      if (!dirtyAfterAuth.readable) {
        return fail(
          'UNVERIFIABLE',
          'the target worktree index state cannot be read; no merge was executed',
          false,
        )
      }
      if (dirtyAfterAuth.dirty) {
        return fail(
          'DIRTY_WORKTREE',
          'the target worktree has staged or unstaged changes; no merge was executed',
          false,
        )
      }
      if (aborted()) {
        return fail(
          'CANCELLED',
          'the integration merge was stopped before the merge; no merge was executed',
          false,
          { failedChange: input.change },
        )
      }
      // Persist the attempted pair atomically before touching the target so a
      // crash or unexpected conflict never loses the obligation attached to it.
      const attempted = await updateMergeState(input.workspace, input.change, (current) => ({
        version: 1,
        baseRef: input.base,
        baseHead,
        branchHead,
        state: current?.state === 'review-required' ? 'review-required' : 'ready',
        ...(current?.state === 'review-required' && current.conflictAt !== undefined
          ? { conflictAt: current.conflictAt }
          : {}),
      }))
      if (!attempted.ok) {
        return fail(
          'UNVERIFIABLE',
          `the integration attempt could not be recorded: ${attempted.reason}; no merge was executed`,
          true,
          { failedChange: input.change },
        )
      }
      // Recovery/inspection after Stop must never reuse the aborted execution
      // signal, and must inspect the actual Git outcome instead of assuming an
      // aborted command did not commit.
      const cleanupSignal = new AbortController().signal
      let mergeError: unknown
      let abortError: unknown
      try {
        await runGit(
          ['merge', '--no-ff', '--no-edit', branchHead],
          input.targetWorkspace,
          input.signal,
        )
      } catch (error) {
        mergeError = error
      }
      if (mergeError !== undefined) {
        const pendingAfter = await readMergeHead(cleanupSignal).catch(() => ({
          readable: false as const,
        }))
        const ownPending = pendingAfter.readable && pendingAfter.head === branchHead
        const unmergedAfter = ownPending
          ? await unmergedPaths(input.targetWorkspace, runGit, cleanupSignal).catch(() => undefined)
          : undefined
        const confirmedConflict =
          ownPending && (unmergedAfter === undefined || unmergedAfter.length > 0)
        if (confirmedConflict) {
          // The obligation belongs to the original change workspace and must be
          // durable before the confirmed conflict attempt is aborted.
          const recorded = await updateMergeState(input.workspace, input.change, () => ({
            version: 1,
            baseRef: input.base,
            baseHead,
            branchHead,
            state: 'review-required',
            conflictAt: { baseHead, branchHead },
          }))
          if (!recorded.ok) {
            return fail(
              'RESULT_UNVERIFIED',
              `the merge conflict could not be recorded: ${recorded.reason}; the worktree needs recovery`,
              true,
              { failedChange: input.change },
            )
          }
        }
        // Abort only the merge this attempt started; a pre-existing merge state
        // must never be destroyed by a failed integration.
        if (ownPending) {
          try {
            await runGit(['merge', '--abort'], input.targetWorkspace, cleanupSignal)
          } catch (error) {
            abortError = error
          }
        }
      }
      const mergedSymbolic = await readTargetSymbolic(cleanupSignal).catch(() => undefined)
      const mergedHead = await resolveCommit(
        input.targetWorkspace,
        'HEAD',
        runGit,
        cleanupSignal,
      ).catch(() => undefined)
      const mergedContains =
        mergedHead === undefined || mergedHead === baseHead
          ? false
          : (await isAncestor(
              input.targetWorkspace,
              branchHead,
              mergedHead,
              runGit,
              cleanupSignal,
            ).catch(() => undefined)) === true &&
            (await isAncestor(
              input.targetWorkspace,
              baseHead,
              mergedHead,
              runGit,
              cleanupSignal,
            ).catch(() => undefined)) === true
      const mergeInvalid =
        mergedSymbolic !== expectedTargetRef || !mergedContains || mergedHead === undefined
          ? 'the target update does not contain both the base and the candidate on the expected branch'
          : await verifyMergeCommit(
              {
                workspace: input.targetWorkspace,
                previousHead: baseHead,
                baseHead: branchHead,
                commit: mergedHead,
              },
              runGit,
              cleanupSignal,
            ).catch(() => 'the authorized merge commit could not be verified')
      const finalPending = await readMergeHead(cleanupSignal).catch(() => ({
        readable: false as const,
      }))
      if (abortError !== undefined) {
        return fail(
          'RESULT_UNVERIFIED',
          `the managed merge abort failed: ${abortError instanceof Error ? abortError.message : String(abortError)}`,
          true,
          { failedChange: input.change },
        )
      }
      if (!finalPending.readable || finalPending.head !== undefined) {
        return fail(
          'RESULT_UNVERIFIED',
          finalPending.readable
            ? 'an unfinished merge remains in the target worktree; the merge outcome is not verified'
            : 'the target worktree MERGE_HEAD state is unreadable; the merge outcome is not verified',
          true,
          { failedChange: input.change },
        )
      }
      if (mergeInvalid !== undefined || mergedHead === undefined) {
        const confirmedNotCommitted =
          finalPending.readable &&
          finalPending.head === undefined &&
          mergedHead === baseHead &&
          mergedSymbolic === expectedTargetRef
        if (!confirmedNotCommitted) {
          return fail(
            'RESULT_UNVERIFIED',
            `the merge outcome could not be verified after stop/error (original HEAD and MERGE_HEAD could not be confirmed): ${mergeInvalid ?? 'missing merged head'}`,
            true,
            { failedChange: input.change },
          )
        }
        if (aborted()) {
          return fail(
            'CANCELLED',
            'the integration merge was stopped; the merge did not commit',
            false,
            { failedChange: input.change },
          )
        }
        if (mergeError !== undefined) {
          return fail(
            'MERGE_CONFLICT',
            `integrating change "${input.change}" conflicted with the target base; the conflict is returned to its Change Lead for resolution and fresh covering review`,
            true,
            { failedChange: input.change },
          )
        }
        return fail(
          'RESULT_UNVERIFIED',
          `the target update could not be verified as the authorized merge commit: ${mergeInvalid ?? 'missing merged head'}`,
          true,
          { failedChange: input.change },
        )
      }
      return {
        ok: true,
        change: input.change,
        branchHead,
        baseHead,
        mergedHead,
        batchId: input.batch.batchId,
      }
    },
  )
}
