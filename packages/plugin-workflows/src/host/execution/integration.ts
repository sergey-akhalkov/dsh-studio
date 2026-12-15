import { createHash } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { acquireFileLock } from '../admission-lock.js'
import { decideArchiveAuthorization } from '../archive-authorization.js'
import { CHANGE_NAME } from '../command-parse.js'
import type { Definition } from '../definitions.js'
import { verifyEvidence } from '../evidence.js'
import { defaultGit, type GitRunner, isAncestor, resolveCommit } from '../git.js'
import type { HostAuth } from '../host-auth.js'
import {
  evaluateIntegrationReadiness,
  type IntegrationLaneDelivery,
} from '../integration-readiness.js'
import { readLaneHandoff } from '../lane-handoff.js'
import { laneRootStoreRoot } from '../lane-roots.js'
import { authorizeMerge } from '../merge-authorization.js'
import type { ReviewLiveEntry, ReviewSettledEntry } from '../review-status.js'
import { numberedTasks } from '../tasks.js'
import type { CompletionBoundary } from './contracts.js'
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
    const handoff = await readLaneHandoff(workspace, change)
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
