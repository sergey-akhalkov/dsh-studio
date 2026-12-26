import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { CHANGE_NAME } from './command-parse.js'
import {
  committedChangeSpecDigest,
  currentSpecDigest,
  MAX_REVIEW_RECORD_BYTES,
  readWorkspaceFile,
} from './evidence.js'
import {
  commitIdentity,
  defaultGit,
  type GitRunner,
  isAncestor,
  readBlob,
  resolveCommit,
  treeBlobs,
  unmergedPaths,
} from './git.js'
import { readMergeState } from './merge-authorization.js'
import {
  bindingAcceptsProvider,
  parseReviewerBinding,
  type ReviewApprovalBinding,
  strictPortableApprovalError,
} from './parity.js'
import { localRecordError } from './projection.js'
import { pendingRollbackBlocks } from './publication-journal.js'
import { isTerminalReviewError } from './review.js'
import { FINDINGS_REPAIR_GUIDANCE } from './review-guidance.js'
import { isCyberPolicyRecord } from './review-policy.js'
import type { ReviewLiveEntry, ReviewSettledEntry } from './review-status.js'
import { numberedTasks } from './tasks.js'

/**
 * The one integration-readiness decision: an integration review starts only in
 * the change worktree with a non-empty fully checked plan, committed portable
 * approval for every checked task, settled task reviews, a current whole-spec
 * PASS, every dispatched lane included in the branch, and no unresolved conflict.
 * The archive gate, the explicit start, automatic admission, restart recovery,
 * and backlog automation share this result.
 */

/** One dispatched lane and the branch head it delivered; absent while unresolved. */
export interface IntegrationLaneDelivery {
  readonly lane: string
  readonly head?: string
}

export type IntegrationReadinessState = 'ready' | 'incomplete' | 'unverifiable'

export interface IntegrationReadiness {
  readonly ready: boolean
  /** `incomplete` for a known unmet prerequisite, `unverifiable` for missing evidence. */
  readonly state: IntegrationReadinessState
  /** A bounded diagnostic naming the unmet prerequisite; empty when ready. */
  readonly detail: string
  /** The next applicable action; empty when ready. */
  readonly remedy: string
  /** The current whole-spec digest proven by a ready readiness decision. */
  readonly specDigest?: string
}

export interface IntegrationReadinessInput {
  readonly workspace: string
  readonly change: string
  /** The assembled branch commit or ref; defaults to `HEAD`. */
  readonly branch?: string
  /** Every dispatched lane whose delivered head must be included in the branch. */
  readonly lanes?: readonly IntegrationLaneDelivery[]
  /** The workspace's live and waiting reviews, from the scheduler's projection. */
  readonly live?: readonly ReviewLiveEntry[]
  /** The current settled task reviews, when the host already projected them. */
  readonly settled?: readonly ReviewSettledEntry[]
  readonly runGit?: GitRunner
  readonly signal?: AbortSignal
}

const SPEC_RECORD = 'spec-review'
const TASK_RULE = 'task-review'

/** The settled result identity shared by readiness and the host feed. */
export function settledTaskUnitKey(entry: Pick<ReviewSettledEntry, 'unitKey' | 'covered'>): string {
  if (entry.unitKey !== undefined) return entry.unitKey
  if (entry.covered !== undefined && entry.covered.length > 0) {
    return `covered:${[...entry.covered].sort().join(',')}`
  }
  return 'tasks'
}

/** Refuse an integration review's live fallback while the index is conflicted or unreadable. */
export async function integrationLiveFallbackRefusal(input: {
  readonly workspace: string
  readonly fallbackCategory?: string
  readonly runGit: GitRunner
  readonly signal?: AbortSignal
}): Promise<string | undefined> {
  if (input.fallbackCategory === 'unmerged-index') {
    return 'the Git index has unresolved entries; complete or abort the merge before the integration review'
  }
  const unmerged = await unmergedPaths(input.workspace, input.runGit, input.signal)
  if (unmerged === undefined) {
    return 'the Git index state of the change worktree cannot be read; repair the repository and retry'
  }
  if (unmerged.length > 0) {
    return `the Git index has unresolved entries (${unmerged.slice(0, 5).join(', ')}); complete or abort the merge before the integration review`
  }
  return undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function ready(specDigest?: string): IntegrationReadiness {
  return {
    ready: true,
    state: 'ready',
    detail: '',
    remedy: '',
    ...(specDigest === undefined ? {} : { specDigest }),
  }
}

function incomplete(detail: string, remedy: string, specDigest?: string): IntegrationReadiness {
  return {
    ready: false,
    state: 'incomplete',
    detail,
    remedy,
    ...(specDigest === undefined ? {} : { specDigest }),
  }
}

function unverifiable(detail: string, remedy: string, specDigest?: string): IntegrationReadiness {
  return {
    ready: false,
    state: 'unverifiable',
    detail,
    remedy,
    ...(specDigest === undefined ? {} : { specDigest }),
  }
}

function bounded(text: string): string {
  const single = text.replace(/\s+/gu, ' ').trim()
  return single.length <= 300 ? single : `${single.slice(0, 299)}…`
}

function taskLabel(task: { readonly number: string; readonly text: string }): string {
  return `"${task.number} ${bounded(task.text)}"`
}

function reviewStart(definition: string, change: string, selector?: string): string {
  return `workflows(action: "start", definitionId: "${definition}", change: "${change}"${selector === undefined ? '' : `, ${selector}`})`
}

/** Whether a committed portable approval matches the task's shape and reviewer. */
function committedApprovalMismatch(
  record: Record<string, unknown>,
  change: string,
  taskId: string,
  rule: string,
  binding: ReviewApprovalBinding | undefined,
): string | undefined {
  const invalid = strictPortableApprovalError(record)
  if (invalid !== undefined) return invalid
  if (record.rule !== rule) return `rule "${String(record.rule)}" is not "${rule}"`
  if (record.change !== change) return `change "${String(record.change)}" is not "${change}"`
  if (record.taskId !== taskId) return `task id "${String(record.taskId)}" is not "${taskId}"`
  const target = (record.target ?? {}) as { provider?: unknown; model?: unknown }
  if (!bindingAcceptsProvider(binding, target.provider)) {
    return `target provider "${String(target.provider)}" is not bound`
  }
  if (binding?.model !== undefined && target.model !== binding.model) {
    return `target model "${String(target.model)}" is not the bound "${binding.model}"`
  }
  return undefined
}

interface CommittedApprovalRead {
  readonly approvals: ReadonlyMap<string, Record<string, unknown>>
  readonly error?: string
}

/**
 * Read the committed portable approvals from one branch commit. Only the blobs
 * in the branch's tree count: an uncommitted replacement in the worktree cannot
 * approve the assembled candidate.
 */
async function committedApprovalsAt(
  workspace: string,
  change: string,
  branch: string,
  runGit: GitRunner,
  taskIds: ReadonlySet<string>,
  signal?: AbortSignal,
): Promise<CommittedApprovalRead> {
  const prefix = `openspec/changes/${change}/reviews/`
  const blobs = await treeBlobs(
    workspace,
    branch,
    [`openspec/changes/${change}/reviews`],
    runGit,
    signal,
  )
  if (blobs === undefined) {
    return {
      approvals: new Map(),
      error: `the committed task approvals on branch "${branch}" cannot be read`,
    }
  }
  const approvals = new Map<string, Record<string, unknown>>()
  for (const entry of blobs) {
    if (!entry.path.startsWith(prefix) || !entry.path.endsWith('.json')) continue
    const name = entry.path.slice(prefix.length, -'.json'.length)
    if (name.includes('/')) continue
    // Only an approval for a checked task of the current plan is evidence;
    // stale or removed-task records are never parsed.
    if (!taskIds.has(name)) continue
    const raw = await readBlob(workspace, entry.blob, runGit, signal)
    if (raw === undefined) {
      return { approvals, error: `the committed approval "${entry.path}" cannot be read` }
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw.toString('utf8'))
    } catch {
      return { approvals, error: `the committed approval "${entry.path}" is not valid JSON` }
    }
    if (!isRecord(parsed)) {
      return { approvals, error: `the committed approval "${entry.path}" is not a JSON object` }
    }
    approvals.set(name, parsed)
  }
  return { approvals }
}

/** The reviewer binding committed at the same branch revision as the approvals. */
async function committedReviewerBinding(
  workspace: string,
  branch: string,
  runGit: GitRunner,
  signal?: AbortSignal,
): Promise<{ readonly binding?: ReviewApprovalBinding; readonly error?: string }> {
  const markerPath = 'openspec/review-approval.json'
  const blobs = await treeBlobs(workspace, branch, [markerPath], runGit, signal)
  if (blobs === undefined) {
    return { error: `the committed reviewer marker on branch "${branch}" cannot be read` }
  }
  const marker = blobs.find((entry) => entry.path === markerPath)
  if (marker === undefined) return {}
  const raw = await readBlob(workspace, marker.blob, runGit, signal)
  if (raw === undefined)
    return { error: `the committed reviewer marker "${markerPath}" cannot be read` }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw.toString('utf8'))
  } catch {
    return { binding: { invalid: 'openspec/review-approval.json is unreadable or not valid JSON' } }
  }
  return { binding: parseReviewerBinding(parsed) }
}

/** The whole-spec PASS record's digest, when a valid PASS exists. */
async function specPassDigest(
  workspace: string,
  change: string,
): Promise<{ readonly digest?: string; readonly invalid?: string; readonly policyRefusal?: true }> {
  const read = await readWorkspaceFile(
    workspace,
    `.dsh/workflows/records/${SPEC_RECORD}/${change}/spec.json`,
    MAX_REVIEW_RECORD_BYTES,
  )
  if (read === undefined) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(read.text)
  } catch {
    return { invalid: 'the whole-spec record is not valid JSON' }
  }
  if (!isRecord(parsed)) return { invalid: 'the whole-spec record is not a JSON object' }
  const invalid = localRecordError(parsed)
  if (invalid !== undefined) return { invalid: `the whole-spec record is invalid: ${invalid}` }
  if (
    parsed.rule !== SPEC_RECORD ||
    parsed.change !== change ||
    parsed.phase !== 'spec' ||
    parsed.scope !== 'whole'
  ) {
    return { invalid: 'the whole-spec record belongs to another rule, change, or scope' }
  }
  if (parsed.verdict !== 'PASS') {
    if (isCyberPolicyRecord(parsed as never)) {
      return {
        invalid:
          'the whole-spec review was refused under CYBER_POLICY; repeating the unchanged request is suspended',
        policyRefusal: true,
      }
    }
    return { invalid: `the whole-spec verdict is ${String(parsed.verdict)}` }
  }
  return typeof parsed.digest === 'string' ? { digest: parsed.digest } : {}
}

/** Whether the active plan is a complete, readable numbered checked plan. */
function checkedPlanReadiness(markdown: string): IntegrationReadiness | undefined {
  const tasks = numberedTasks(markdown)
  if (tasks.length === 0) {
    return incomplete(
      'the change has no numbered tasks in its plan',
      'add numbered tasks to tasks.md and complete them before integration review',
    )
  }
  // A checked line the plan parser cannot read is an unapproved checked task,
  // not an absent one.
  for (const line of markdown.split('\n')) {
    if (
      /^\s*[-*+]\s*\[[xX]\]/u.test(line) &&
      !/^\s*-\s*\[[xX]\]\s+\d+(?:\.\d+)*\s+\S/u.test(line)
    ) {
      return incomplete(
        `checked task line "${bounded(line)}" is not a numbered task`,
        'fix tasks.md so its checked tasks can be matched to their approvals',
      )
    }
  }
  const unchecked = tasks.filter((task) => !task.checked)
  if (unchecked.length > 0) {
    return incomplete(
      `${String(unchecked.length)} numbered task(s) remain unchecked: ${unchecked
        .slice(0, 5)
        .map((task) => task.number)
        .join(', ')}`,
      'complete and tick every task before integration review',
    )
  }
  return undefined
}

/** Whether every checked task has a matching committed portable approval. */
async function committedApprovalsReadiness(
  workspace: string,
  change: string,
  branch: string,
  markdown: string,
  runGit: GitRunner,
  signal?: AbortSignal,
): Promise<IntegrationReadiness | undefined> {
  const tasks = numberedTasks(markdown)
  const marker = await committedReviewerBinding(workspace, branch, runGit, signal)
  if (marker.error !== undefined) {
    return unverifiable(marker.error, 'repair the Git repository and retry')
  }
  const reviewer = marker.binding
  if (reviewer?.invalid !== undefined) {
    return incomplete(
      bounded(reviewer.invalid),
      'fix openspec/review-approval.json before integration review',
    )
  }
  const rule = reviewer?.taskRule ?? TASK_RULE
  const committed = await committedApprovalsAt(
    workspace,
    change,
    branch,
    runGit,
    new Set(tasks.map((task) => task.id)),
    signal,
  )
  if (committed.error !== undefined) {
    return unverifiable(committed.error, 'commit the task approvals on the change branch and retry')
  }
  for (const task of tasks) {
    const record = committed.approvals.get(task.id)
    if (record === undefined) {
      return incomplete(
        `checked task ${taskLabel(task)} has no committed portable ${rule} PASS`,
        reviewStart(rule, change, `task: "${task.id}"`),
      )
    }
    const mismatch = committedApprovalMismatch(record, change, task.id, rule, reviewer)
    if (mismatch !== undefined) {
      return incomplete(
        `the committed approval for task ${taskLabel(task)} is not a matching ${rule} PASS (${bounded(mismatch)})`,
        reviewStart(rule, change, `task: "${task.id}"`),
      )
    }
  }
  return undefined
}

/**
 * The readiness prerequisites an archived candidate still owes at its reviewed
 * active commit: the committed checked plan, its portable task approvals, and a
 * whole-spec PASS for the same committed change artifacts.
 */
export async function archivedChangeReadiness(input: {
  readonly workspace: string
  readonly change: string
  readonly reviewedHead: string
  readonly runGit: GitRunner
  readonly signal?: AbortSignal
}): Promise<IntegrationReadiness> {
  const { workspace, change } = input
  if (!CHANGE_NAME.test(change)) {
    return unverifiable(`"${bounded(change)}" is not a valid change name`, 'name the change')
  }
  const pending = pendingRollbackBlocks(workspace, change)
  if (!pending.ok) {
    return incomplete(
      pending.reason,
      'complete pending exceptional-publication rollback recovery before integration readiness',
    )
  }
  const planPath = `openspec/changes/${change}/tasks.md`
  const blobs = await treeBlobs(
    workspace,
    input.reviewedHead,
    [planPath],
    input.runGit,
    input.signal,
  )
  if (blobs === undefined) {
    return unverifiable(
      `the reviewed plan of "${change}" cannot be read at the reviewed revision`,
      'repair the Git repository and retry',
    )
  }
  const plan = blobs.find((entry) => entry.path === planPath)
  if (plan === undefined) {
    return incomplete(
      `change "${change}" has no committed plan at the reviewed revision`,
      'restore the active change plan before another integration review',
    )
  }
  const raw = await readBlob(workspace, plan.blob, input.runGit, input.signal)
  if (raw === undefined) {
    return unverifiable(
      `the reviewed plan of "${change}" cannot be read at the reviewed revision`,
      'repair the Git repository and retry',
    )
  }
  const markdown = raw.toString('utf8')
  const planError = checkedPlanReadiness(markdown)
  if (planError !== undefined) return planError
  const approvals = await committedApprovalsReadiness(
    workspace,
    change,
    input.reviewedHead,
    markdown,
    input.runGit,
    input.signal,
  )
  if (approvals !== undefined) return approvals
  const spec = await specPassDigest(workspace, change)
  if (spec.digest === undefined) {
    return incomplete(
      spec.invalid === undefined
        ? `change "${change}" has no whole-spec PASS`
        : bounded(spec.invalid),
      reviewStart(SPEC_RECORD, change),
    )
  }
  const committedSpec = await committedChangeSpecDigest(
    workspace,
    change,
    input.reviewedHead,
    input.runGit,
    input.signal,
  )
  if (committedSpec === undefined) {
    return unverifiable(
      `the change artifacts of "${change}" cannot be read at the reviewed revision`,
      'repair the Git repository and retry',
    )
  }
  if (spec.digest !== committedSpec) {
    return incomplete(
      `the whole-spec PASS for "${change}" is stale for the reviewed plan`,
      reviewStart(SPEC_RECORD, change),
    )
  }
  return ready()
}

/**
 * Whether a recorded conflict has a completed resolution on the branch: the
 * branch contains both the attempted head and the attempted base, the index has
 * no unmerged entries, and the head moved past the attempt.
 */
export async function conflictResolution(
  input: {
    readonly workspace: string
    readonly branchHead: string
    readonly state: {
      readonly branchHead: string
      readonly conflictAt?: { readonly baseHead: string; readonly branchHead: string }
    }
  },
  runGit: GitRunner,
  signal?: AbortSignal,
): Promise<'resolved' | 'unresolved' | 'unverifiable'> {
  const conflict = input.state.conflictAt
  if (conflict === undefined) return 'unverifiable'
  const head = await resolveCommit(input.workspace, input.branchHead, runGit, signal)
  if (head === undefined) return 'unverifiable'
  const attemptedHead =
    input.state.branchHead === conflict.branchHead ? conflict.branchHead : input.state.branchHead
  if (head === attemptedHead) return 'unresolved'
  const attempted = await isAncestor(input.workspace, attemptedHead, head, runGit, signal)
  if (attempted === undefined) return 'unverifiable'
  const base = await isAncestor(input.workspace, conflict.baseHead, head, runGit, signal)
  if (base === undefined) return 'unverifiable'
  return attempted && base ? 'resolved' : 'unresolved'
}

/**
 * Evaluate every integration prerequisite against one assembled revision. The
 * result is fail-closed: unreadable evidence is `unverifiable`, never ready.
 */
export async function evaluateIntegrationReadiness(
  input: IntegrationReadinessInput,
): Promise<IntegrationReadiness> {
  const { workspace, change } = input
  if (!CHANGE_NAME.test(change)) {
    return unverifiable(
      `"${bounded(change)}" is not a valid change name`,
      'name the change directory under openspec/changes',
    )
  }
  const pending = pendingRollbackBlocks(workspace, change)
  if (!pending.ok) {
    return incomplete(
      pending.reason,
      'complete pending exceptional-publication rollback recovery before integration readiness',
    )
  }
  const runGit = input.runGit ?? defaultGit
  const branchRef = input.branch ?? 'HEAD'
  const branch = await resolveCommit(workspace, branchRef, runGit, input.signal)
  if (branch === undefined) {
    return unverifiable(
      `the assembled branch "${bounded(branchRef)}" cannot be resolved`,
      'check out the change branch in this worktree and retry',
    )
  }
  let markdown: string
  try {
    markdown = await readFile(join(workspace, 'openspec', 'changes', change, 'tasks.md'), 'utf8')
  } catch {
    return incomplete(
      `change "${change}" is not active in this worktree`,
      'run the integration review in the change worktree, or restore the active change',
    )
  }
  const planError = checkedPlanReadiness(markdown)
  if (planError !== undefined) {
    return {
      ...planError,
      detail: planError.detail.startsWith('the change has no')
        ? `change "${change}" has no numbered tasks in its plan`
        : planError.detail,
    }
  }
  const tasks = numberedTasks(markdown)
  const approvals = await committedApprovalsReadiness(
    workspace,
    change,
    branch,
    markdown,
    runGit,
    input.signal,
  )
  if (approvals !== undefined) return approvals
  // A live or waiting task review keeps integration ineligible even when every
  // portable approval already exists.
  const live = (input.live ?? []).filter(
    (entry) => entry.change === change && entry.unit === 'tasks',
  )
  const firstLive = live[0]
  if (firstLive !== undefined) {
    return incomplete(
      `task review run "${bounded(firstLive.runId)}" is ${firstLive.state} for change "${change}"`,
      `wait for the ${firstLive.state} task review to settle, then recheck integration readiness`,
    )
  }
  const currentTaskIds = new Set(tasks.map((task) => task.id))
  const relevantSettled = (input.settled ?? []).filter((entry) => {
    if (entry.change !== change || entry.unit !== 'tasks') return false
    if (entry.unitKey?.startsWith('task:')) return currentTaskIds.has(entry.unitKey.slice(5))
    if (entry.covered !== undefined && entry.covered.length > 0) {
      return entry.covered.some((id) => currentTaskIds.has(id))
    }
    return true
  })
  const latestByUnit = new Map<string, ReviewSettledEntry>()
  for (const entry of relevantSettled) {
    const key = settledTaskUnitKey(entry)
    const previous = latestByUnit.get(key)
    if (previous === undefined || Date.parse(entry.settledAt) >= Date.parse(previous.settledAt)) {
      latestByUnit.set(key, entry)
    }
  }
  const settled = [...latestByUnit.values()]
    .filter((entry) => entry.verdict === 'FINDINGS' || entry.verdict === 'ERROR')
    .sort((left, right) => Date.parse(right.settledAt) - Date.parse(left.settledAt))
  const firstSettled = settled[0]
  if (firstSettled !== undefined) {
    if (firstSettled.policyRefusal === true) {
      return incomplete(
        `the current task review was refused under CYBER_POLICY for change "${change}" (failure class ${firstSettled.failureClass ?? 'permission'})`,
        'no approval was produced and repeating the unchanged request is suspended; inspect the requested scope and evidence, then use a revised eligible review or deliberate operator-confirmed recovery (/workflows retry-policy <runId>) before integration review',
      )
    }
    return incomplete(
      `the current task review settled ${firstSettled.verdict} for change "${change}" (run "${bounded(firstSettled.runId)}"${firstSettled.unitKey === undefined ? '' : `, unit "${bounded(firstSettled.unitKey)}"`})${firstSettled.failureClass === undefined ? '' : ` (${firstSettled.failureClass})`}`,
      firstSettled.verdict === 'FINDINGS'
        ? `${FINDINGS_REPAIR_GUIDANCE}; re-review the task unit after the reviewed inputs change, then recheck integration readiness`
        : isTerminalReviewError(firstSettled.failureClass)
          ? `an unchanged ordinary task review round is suppressed for terminal ${String(firstSettled.failureClass)}; change the reviewed inputs or obtain a direct owner-authorized exception, then recheck integration readiness`
          : `fix the task review failure and retry the task review under the existing bounded retry policy, then recheck integration readiness`,
    )
  }
  const spec = await specPassDigest(workspace, change)
  if (spec.digest === undefined) {
    return incomplete(
      spec.invalid === undefined
        ? `change "${change}" has no whole-spec PASS`
        : bounded(spec.invalid),
      spec.policyRefusal === true
        ? 'a revised eligible review or deliberate operator-confirmed recovery (/workflows retry-policy <runId>) can start a new round before integration review'
        : reviewStart(SPEC_RECORD, change),
    )
  }
  const currentDigest = await currentSpecDigest(workspace, change)
  if (currentDigest === undefined) {
    return unverifiable(
      `the change artifacts of "${change}" cannot be read for the whole-spec comparison`,
      'fix the change directory and retry',
    )
  }
  if (spec.digest !== currentDigest) {
    return incomplete(
      `the whole-spec PASS for "${change}" is stale for the current plan`,
      reviewStart(SPEC_RECORD, change),
      currentDigest,
    )
  }
  for (const lane of input.lanes ?? []) {
    if (lane.head === undefined) {
      return incomplete(
        `dispatched lane "${bounded(lane.lane)}" delivered no head`,
        `merge lane "${bounded(lane.lane)}" into the change branch before integration review`,
        currentDigest,
      )
    }
    const head = await resolveCommit(workspace, lane.head, runGit, input.signal)
    if (head === undefined) {
      return unverifiable(
        `the delivered head of lane "${bounded(lane.lane)}" cannot be resolved`,
        `merge lane "${bounded(lane.lane)}" into the change branch and retry`,
        currentDigest,
      )
    }
    const included = await isAncestor(workspace, head, branch, runGit, input.signal)
    if (included === undefined) {
      return unverifiable(
        `the inclusion of lane "${bounded(lane.lane)}" in branch "${bounded(branchRef)}" cannot be checked`,
        'repair the Git repository and retry',
        currentDigest,
      )
    }
    if (!included) {
      return incomplete(
        `dispatched lane "${bounded(lane.lane)}" is not included in branch "${bounded(branchRef)}"`,
        `merge lane "${bounded(lane.lane)}" into the change branch first`,
        currentDigest,
      )
    }
  }
  const unmerged = await unmergedPaths(workspace, runGit, input.signal)
  if (unmerged === undefined) {
    return unverifiable(
      'the Git index state of the change worktree cannot be read',
      'repair the Git repository and retry',
      currentDigest,
    )
  }
  if (unmerged.length > 0) {
    return incomplete(
      `the Git index has unresolved entries: ${unmerged.slice(0, 5).join(', ')}`,
      'complete or abort the unresolved merge, then recheck integration readiness',
      currentDigest,
    )
  }
  const merge = await readMergeState(workspace, change)
  if (!merge.ok) {
    return unverifiable(
      bounded(merge.reason),
      'repair the workspace merge state and retry',
      currentDigest,
    )
  }
  if (merge.state?.state === 'review-required') {
    const resolution = await conflictResolution(
      { workspace, branchHead: branch, state: merge.state },
      runGit,
      input.signal,
    )
    if (resolution === 'unverifiable') {
      return unverifiable(
        `the recorded merge conflict for "${change}" cannot be verified`,
        'repair the workspace merge state and the Git repository, then retry',
        currentDigest,
      )
    }
    if (resolution === 'unresolved') {
      return incomplete(
        `the recorded merge conflict for "${change}" has no completed resolution on the branch`,
        'incorporate the attempted base into the change branch, commit the resolution, then run the integration review',
        currentDigest,
      )
    }
    if ((await commitIdentity(workspace, branch, runGit, input.signal)) === undefined) {
      return unverifiable(
        `the resolved revision of "${change}" cannot be read`,
        'repair the Git repository and retry',
        currentDigest,
      )
    }
  }
  return ready(currentDigest)
}
