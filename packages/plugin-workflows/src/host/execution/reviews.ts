import { createHash, randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { mkdir, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { acquireFileLock } from '../admission-lock.js'
import { writeAtomic } from '../approval-store.js'
import { CHANGE_NAME } from '../command-parse.js'
import { type Definition, reviewIdentityOf, type Step } from '../definitions.js'
import {
  currentSpecDigest,
  declaresSkipSpecs,
  integrationWorkspaceError,
  MAX_REVIEW_RECORD_BYTES,
  readWorkspaceFile,
  reviewedDigestError,
} from '../evidence.js'
import {
  commitIdentity,
  defaultGit,
  type GitRunner,
  ignoredForDigest,
  isAncestor,
  repositoryRootStrict,
  resolveCommit,
} from '../git.js'
import { HostAuth } from '../host-auth.js'
import { integrationConformanceStatus } from '../integration-conformance.js'
import { archivedChangeReadiness, evaluateIntegrationReadiness } from '../integration-readiness.js'
import {
  readLaneHandoffWithReservations,
  recordLaneDelivery,
  recordLaneDispatch,
} from '../lane-handoff.js'
import {
  laneRootReservations,
  laneRootStoreRoot,
  linkedWorktreeRoot,
  releaseLaneRoot,
  reserveLaneRoot,
} from '../lane-roots.js'
import { laneFingerprint, PLAN_LANE_ID } from '../lanes.js'
import { verifyArchiveTransition, verifyCleanIntegrationCoverage } from '../merge-authorization.js'
import { strictPortableApprovalError } from '../parity.js'
import {
  type ReviewRecord,
  reviewDigest,
  reviewPhase,
  type SectionReview,
  sectionReviewDigest,
} from '../review.js'
import { classifyFailure, type FailureClass } from '../review-queue.js'
import { readUnitReviewRecord } from '../review-restart.js'
import { reviewInputTree } from '../review-snapshot.js'
import {
  liveReviewCovers,
  type ReviewDueEntry,
  type ReviewLiveEntry,
  type ReviewSettledEntry,
  reviewStartCommand,
  settledReviewCovers,
} from '../review-status.js'
import { integrationConformanceLedgerDetail, readExpectedConformance } from '../spec-conformance.js'
import {
  findTaskOf,
  numberedTasks,
  resolveTaskSection,
  reviewOwnedPaths,
  sectionRecordId,
  sectionSelector,
  taskLanes,
  taskSections,
} from '../tasks.js'
import {
  authorizeChangeLeadOperation,
  type ChangeLeadAssignment,
  type ExecutionChild,
} from './contracts.js'
import { executionCoordinationPaths } from './registry.js'

/**
 * Managed review admission, findings routing, code-only corrections and the
 * sibling handoff/lead-tick boundary. The Workflows engine remains the authority
 * for review records, approvals, live coverage and retries; these helpers only
 * validate inputs and submit scoped explicit starts through a host-provided
 * adapter bound to a verified review checkout.
 */

const TASK_ID = /^[a-f0-9]{16}$/u
const TREE_OR_COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u
const CHILD_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/u
const HANDOFF_LANE = /^[A-Za-z0-9][A-Za-z0-9#._:-]*$/u
const CORRECTION_STATE_PATH = '.dsh/workflows/execution-review-corrections.json'
const HANDOFF_FILE = 'review-handoffs.json'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Code-only corrections require the full content identity; a scoped digest alone is not proof. */
function correctionReviewMatches(
  entry: { readonly digest?: string; readonly scopeDigest?: string },
  correctedDigest: string,
): boolean {
  if (entry.digest !== undefined) return entry.digest === correctedDigest
  return entry.scopeDigest === correctedDigest
}

/** A manual start with no recorded identity still blocks a duplicate start; a recorded digest is authoritative. */
function correctionManualMatches(
  entry: { readonly digest?: string; readonly scopeDigest?: string },
  correctedDigest: string,
): boolean {
  if (entry.digest === undefined && entry.scopeDigest === undefined) return true
  return correctionReviewMatches(entry, correctedDigest)
}

function hashParts(parts: readonly string[]): string {
  const hash = createHash('sha256')
  for (const part of parts) {
    hash.update(part)
    hash.update('\0')
  }
  return hash.digest('hex')
}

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

export interface ChangeLeadBinding {
  readonly assignment: ChangeLeadAssignment
  /** Claimed generation; omitted uses the assignment's recorded generation. */
  readonly generation?: number
  /** Set by an authenticated Host/manager read of the current registry state. */
  readonly authoritative?: boolean
}

/**
 * Re-read the authenticated registry before any delegated mutation so a
 * confirmed replacement generation immediately revokes the previous physical
 * session's handoff, tick, assembly and review rights.
 */
async function liveChangeLeadBinding(
  workspace: string,
  binding: ChangeLeadBinding,
): Promise<
  | { readonly ok: true; readonly binding: ChangeLeadBinding }
  | { readonly ok: false; readonly code: string; readonly reason: string }
> {
  if (binding.authoritative === true) return { ok: true, binding }
  let paths: Awaited<ReturnType<typeof executionCoordinationPaths>>
  try {
    paths = await executionCoordinationPaths(workspace)
  } catch {
    return { ok: true, binding }
  }
  let text: string
  try {
    text = await readFile(join(paths.directory, 'workflows-state.json'), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { ok: true, binding }
    return {
      ok: false,
      code: 'store_unreadable',
      reason: 'the authenticated execution registry is unreadable',
    }
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return {
      ok: false,
      code: 'store_unreadable',
      reason: 'the authenticated execution registry is not valid JSON',
    }
  }
  if (
    !isRecord(raw) ||
    raw.version !== 1 ||
    !isRecord(raw.state) ||
    typeof raw.signature !== 'string'
  ) {
    return {
      ok: false,
      code: 'store_unreadable',
      reason: 'the authenticated execution registry is malformed',
    }
  }
  const auth = await HostAuth.load().catch(() => undefined)
  if (
    auth === undefined ||
    !auth.verify('workflows/execution-state/v1', raw.state, raw.signature)
  ) {
    return {
      ok: false,
      code: 'store_unreadable',
      reason: 'the authenticated execution registry cannot be verified',
    }
  }
  const state = raw.state as {
    readonly changeLeads?: Readonly<Record<string, ChangeLeadAssignment>>
  }
  const live = state.changeLeads?.[binding.assignment.change]
  if (live === undefined) {
    return {
      ok: false,
      code: 'inactive_assignment',
      reason: `change "${binding.assignment.change}" has no current authenticated Change Lead assignment`,
    }
  }
  return {
    ok: true,
    binding: {
      assignment: live,
      ...(binding.generation === undefined ? {} : { generation: binding.generation }),
    },
  }
}

function changeLeadRefusal(
  binding: ChangeLeadBinding,
  request: {
    readonly change: string
    readonly workspace: string
    readonly operation: Parameters<typeof authorizeChangeLeadOperation>[1]['operation']
  },
): { readonly code: string; readonly reason: string } | undefined {
  const decision = authorizeChangeLeadOperation(binding.assignment, {
    change: request.change,
    workspace: request.workspace,
    generation: binding.generation ?? binding.assignment.generation,
    operation: request.operation,
  })
  if (decision.allowed) return undefined
  return { code: decision.code.toLowerCase(), reason: decision.reason }
}

const queues = new Map<string, Promise<unknown>>()

function serialized<T>(key: string, action: () => Promise<T>): Promise<T> {
  const previous = queues.get(key) ?? Promise.resolve()
  const next = previous.then(action, action)
  queues.set(
    key,
    next.catch(() => undefined),
  )
  return next
}

async function withHandoffStoreLock<T>(workspace: string, action: () => Promise<T>): Promise<T> {
  let root: string
  try {
    root = await laneRootStoreRoot(workspace)
  } catch {
    throw new Error('the shared handoff store root cannot be resolved')
  }
  return serialized(`handoff-store:${foldPath(root)}`, async () => {
    const release = await acquireFileLock(root, 'review-handoffs', {
      timeoutMs: 15_000,
      pollMs: 10,
      staleMs: 60 * 60 * 1000,
    })
    try {
      return await action()
    } finally {
      await release()
    }
  })
}

async function readPlan(workspace: string, change: string): Promise<string | undefined> {
  if (!CHANGE_NAME.test(change)) return undefined
  const read = await readWorkspaceFile(
    workspace,
    `openspec/changes/${change}/tasks.md`,
    MAX_REVIEW_RECORD_BYTES,
  )
  return read?.text
}

function sectionReviewOf(
  section: ReturnType<typeof resolveTaskSection>,
  recordId: string,
): SectionReview {
  return {
    key: section.key,
    title: section.title,
    headingOrdinal: section.headingOrdinal,
    recordId,
    covered: section.covered.map((task) => ({
      id: task.id,
      number: task.number,
      text: task.text,
    })),
    unchecked: section.unchecked.map((task) => ({
      id: task.id,
      number: task.number,
      text: task.text,
    })),
  }
}

/* ------------------------------------------------------------------ */
/* task document baselines                                             */
/* ------------------------------------------------------------------ */

export interface TaskDocumentBaseline {
  /** Heading/task text with checkbox states normalized away. */
  readonly shapeDigest: string
  /** Numbered task text and checkbox state identity. */
  readonly tickDigest: string
  readonly checkedIds: readonly string[]
}

/** The plan text/heading identity, ignoring checkbox progress. */
export function planShapeDigest(markdown: string): string {
  const shape = markdown.replace(/\r\n/gu, '\n').replace(/^(\s*[-*+]\s*)\[[xX]\]/gmu, '$1[ ]')
  return hashParts(['plan-shape-v1', shape])
}

/** The numbered-task text and checkbox identity. */
export function taskTickDigest(markdown: string): string {
  return hashParts([
    'task-ticks-v1',
    ...numberedTasks(markdown).map(
      (task) => `${task.id}\u0000${task.number}\u0000${task.text}\u0000${task.checked ? 'x' : ' '}`,
    ),
  ])
}

export function taskBaselineOf(markdown: string): TaskDocumentBaseline {
  return {
    shapeDigest: planShapeDigest(markdown),
    tickDigest: taskTickDigest(markdown),
    checkedIds: numberedTasks(markdown)
      .filter((task) => task.checked)
      .map((task) => task.id),
  }
}

/* ------------------------------------------------------------------ */
/* managed explicit review starts                                      */
/* ------------------------------------------------------------------ */

export interface DirectStartPermission {
  readonly definitionId: string
  readonly confirmedBy: 'direct_user'
  readonly direct: true
}

export type ManagedReviewPermission =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: 'OWNER_DECISION_REQUIRED'; readonly reason: string }

/** Apply the existing definition start-permission rules without asking a question. */
export function reviewStartPermission(
  definition: Definition,
  confirmation?: DirectStartPermission,
): ManagedReviewPermission {
  if (!definition.settings.allowModelStart) {
    return {
      ok: false,
      code: 'OWNER_DECISION_REQUIRED',
      reason: `definition "${definition.id}" refuses a model start; the user must run /workflows run ${definition.id}`,
    }
  }
  if (definition.settings.risk === 'high') {
    if (
      confirmation === undefined ||
      confirmation.definitionId !== definition.id ||
      confirmation.confirmedBy !== 'direct_user' ||
      confirmation.direct !== true
    ) {
      return {
        ok: false,
        code: 'OWNER_DECISION_REQUIRED',
        reason: `the high-risk start of "${definition.id}" needs a direct user yes; nothing started`,
      }
    }
  }
  return { ok: true }
}

export interface ManagedReviewStartRequest {
  readonly explicit: true
  readonly action: 'start'
  readonly definitionId: string
  readonly change: string
  /** Section selector value accepted by the existing start tool. */
  readonly section?: string
  /** Task id or text accepted by the existing start tool. */
  readonly task?: string
  readonly unitKey: string
  readonly command: string
  /** Verified checkout the owning start context must be bound to. */
  readonly reviewWorkspace: string
  readonly covered?: readonly string[]
  readonly digest?: string
  readonly scopeDigest?: string
  readonly handoffIds?: readonly string[]
}

export type ManagedReviewStartOutcome =
  | { readonly kind: 'started'; readonly runId?: string }
  | { readonly kind: 'duplicate'; readonly runId?: string }
  | {
      readonly kind: 'blocked'
      readonly code: 'OWNER_DECISION_REQUIRED'
      readonly reason: string
    }
  | { readonly kind: 'rejected'; readonly reason: string }

export interface ManagedReviewTarget {
  readonly definition: Definition
  readonly change: string
  /** Section selector/key for a section-scope task review. */
  readonly section?: string
  /** Task id (or task text) for a per-task review. */
  readonly taskId?: string
  readonly unitKey?: string
  readonly covered?: readonly string[]
  readonly label?: string
  readonly digest?: string
  readonly scopeDigest?: string
  readonly conflictAt?: { readonly baseHead: string; readonly branchHead: string }
  /** Verified checkout for this unit; defaults to the submission workspace. */
  readonly reviewWorkspace?: string
  /** Handoff records backing a reconciled sibling review. */
  readonly handoffIds?: readonly string[]
}

export interface ManualReviewStartObservation {
  readonly runId: string
  readonly change: string
  readonly definitionId: string
  readonly unitKey: string
  readonly digest?: string
  readonly scopeDigest?: string
  readonly status: 'live' | 'waiting' | 'starting' | 'running' | 'interrupted' | 'settled'
  readonly verdict?: 'PASS' | 'FINDINGS' | 'ERROR'
}

export interface ManagedReviewSubmission {
  readonly target: ManagedReviewTarget
  readonly status: 'started' | 'duplicate' | 'live' | 'settled' | 'blocked' | 'refused' | 'failed'
  readonly unitKey?: string
  readonly request?: ManagedReviewStartRequest
  readonly runId?: string
  readonly verdict?: 'PASS' | 'FINDINGS' | 'ERROR'
  readonly code?: 'OWNER_DECISION_REQUIRED'
  readonly reason?: string
  readonly failureClass?: FailureClass
  readonly retryable?: boolean
  readonly retryAfterMs?: number
  readonly handoffIds?: readonly string[]
}

export interface ManagedReviewStartInput {
  readonly workspace: string
  readonly targets: readonly ManagedReviewTarget[]
  /** When supplied, every start is scoped to this authenticated Change Lead binding. */
  readonly changeLead?: ChangeLeadBinding
  /** The workspace's live and waiting reviews. */
  readonly live?: readonly ReviewLiveEntry[]
  /** The current settled reviews, retained for coverage identity only. */
  readonly settled?: readonly ReviewSettledEntry[]
  /** Manual starts observed outside the live feed (e.g. interrupted runs). */
  readonly manualStarts?: readonly ManualReviewStartObservation[]
  /** Host-authenticated direct confirmations for high-risk definitions. */
  readonly confirmations?: readonly DirectStartPermission[]
  readonly start: (request: ManagedReviewStartRequest) => Promise<ManagedReviewStartOutcome>
}

interface ResolvedManagedTarget {
  readonly target: ManagedReviewTarget
  readonly step: Step
  readonly reviewWorkspace: string
  readonly unit: ReviewDueEntry['unit']
  readonly unitKey: string
  readonly selector?: { readonly section?: string; readonly task?: string }
  readonly covered: readonly string[]
  readonly row: ReviewDueEntry
  readonly command: string
}

function resolveManagedTarget(
  workspace: string,
  target: ManagedReviewTarget,
  markdown: string | undefined,
):
  | { readonly ok: true; readonly value: ResolvedManagedTarget }
  | { readonly ok: false; readonly reason: string } {
  if (!CHANGE_NAME.test(target.change)) {
    return { ok: false, reason: `"${target.change.slice(0, 60)}" is not a valid change name` }
  }
  const step = target.definition.steps.find((entry) => entry.executor === 'review')
  const spec = step?.review
  if (step === undefined || spec === undefined) {
    return { ok: false, reason: `definition "${target.definition.id}" has no review step` }
  }
  const reviewWorkspace = target.reviewWorkspace ?? workspace
  const unit: ReviewDueEntry['unit'] =
    spec.scope !== 'task' ? (spec.phase === 'integration' ? 'integration' : 'spec') : 'tasks'
  let unitKey: string
  let covered: readonly string[] = []
  let selector: { readonly section?: string; readonly task?: string } | undefined
  if (spec.scope !== 'task') {
    if (target.section !== undefined || target.taskId !== undefined) {
      return {
        ok: false,
        reason: `definition "${target.definition.id}" reviews the whole scope; omit task and section`,
      }
    }
    unitKey = target.unitKey ?? `whole:${spec.phase ?? 'spec'}`
  } else {
    if (target.section !== undefined && target.taskId !== undefined) {
      return { ok: false, reason: 'a review start accepts a task or a section, not both' }
    }
    if (markdown === undefined) {
      return {
        ok: false,
        reason: `change "${target.change}" has no readable tasks.md in the review checkout`,
      }
    }
    if (target.section !== undefined) {
      let section: ReturnType<typeof resolveTaskSection>
      try {
        section = resolveTaskSection(markdown, target.section, target.change)
      } catch (error) {
        return { ok: false, reason: error instanceof Error ? error.message : String(error) }
      }
      unitKey = target.unitKey ?? `section:${sectionRecordId(section.key)}`
      covered = target.covered ?? section.covered.map((task) => task.id)
      selector = { section: sectionSelector(section.key) }
    } else if (target.taskId !== undefined) {
      const tasks = numberedTasks(markdown)
      const needle = target.taskId.trim()
      const task = tasks.find(
        (entry) =>
          entry.id === needle ||
          `${entry.number} ${entry.text}` === needle ||
          entry.text === needle,
      )
      if (task === undefined) {
        return {
          ok: false,
          reason: `task "${needle.slice(0, 80)}" was not found in change "${target.change}"`,
        }
      }
      if (!task.checked) {
        return {
          ok: false,
          reason: `task "${task.number} ${task.text}" is not checked in change "${target.change}"; only checked tasks can be reviewed`,
        }
      }
      unitKey = target.unitKey ?? `task:${task.id}`
      covered = target.covered ?? [task.id]
      selector = { task: task.id }
    } else {
      return {
        ok: false,
        reason: `a task review start for "${target.definition.id}" needs a section or task selector`,
      }
    }
  }
  const commandSelector =
    selector?.section !== undefined
      ? `section: ${JSON.stringify(selector.section)}`
      : selector?.task !== undefined
        ? `task: ${JSON.stringify(selector.task)}`
        : undefined
  const command = reviewStartCommand(target.change, target.definition.id, commandSelector)
  const row: ReviewDueEntry = {
    session: '',
    change: target.change,
    definition: target.definition.id,
    unit,
    unitKey,
    command,
    ...(target.label === undefined ? {} : { label: target.label }),
    ...(covered.length === 0 ? {} : { covered }),
    ...(target.digest === undefined ? {} : { digest: target.digest }),
    ...(target.conflictAt === undefined ? {} : { conflictAt: target.conflictAt }),
  }
  return {
    ok: true,
    value: {
      target,
      step,
      reviewWorkspace,
      unit,
      unitKey,
      ...(selector === undefined ? {} : { selector }),
      covered,
      row,
      command,
    },
  }
}

function manualStartCovers(
  observation: ManualReviewStartObservation,
  resolved: ResolvedManagedTarget,
): boolean {
  if (
    observation.change !== resolved.target.change ||
    observation.definitionId !== resolved.target.definition.id ||
    observation.unitKey !== resolved.unitKey
  ) {
    return false
  }
  if (resolved.unit !== 'tasks') {
    const wanted = resolved.target.digest
    const digests = [observation.digest, observation.scopeDigest].filter(
      (value): value is string => value !== undefined,
    )
    return wanted === undefined || digests.length === 0 || digests.includes(wanted)
  }
  return true
}

/**
 * Submit scoped explicit named starts for the given managed units. Every
 * eligible request is handed to the host starter before any result is awaited;
 * passive review autostart is irrelevant because each request is explicit. The
 * helper never retries a provider start itself: transient classification and
 * the bounded retry budget remain owned by the existing review queue.
 */
export async function submitManagedReviewStarts(
  input: ManagedReviewStartInput,
): Promise<ManagedReviewSubmission[]> {
  if (input.changeLead !== undefined) {
    const liveBinding = await liveChangeLeadBinding(input.workspace, input.changeLead)
    if (!liveBinding.ok) {
      return input.targets.map((target) => ({
        target,
        status: 'refused' as const,
        ...(target.handoffIds === undefined ? {} : { handoffIds: target.handoffIds }),
        reason: `${liveBinding.code}: ${liveBinding.reason}`,
      }))
    }
    input = { ...input, changeLead: liveBinding.binding }
  }
  const live = input.live ?? []
  const settled = input.settled ?? []
  const manualStarts = input.manualStarts ?? []
  const confirmations = input.confirmations ?? []
  const submissions: Array<
    | {
        readonly kind: 'pending'
        readonly target: ManagedReviewTarget
        readonly request: ManagedReviewStartRequest
        readonly promise: Promise<
          | { readonly ok: true; readonly outcome: ManagedReviewStartOutcome }
          | { readonly ok: false; readonly error: unknown }
        >
      }
    | { readonly kind: 'done'; readonly result: ManagedReviewSubmission }
  > = []
  for (const target of input.targets) {
    if (input.changeLead !== undefined) {
      const refusal = changeLeadRefusal(input.changeLead, {
        change: target.change,
        workspace: input.workspace,
        operation: 'review_request',
      })
      if (refusal !== undefined) {
        submissions.push({
          kind: 'done',
          result: {
            target,
            status: 'refused',
            ...(target.handoffIds === undefined ? {} : { handoffIds: target.handoffIds }),
            reason: refusal.reason,
          },
        })
        continue
      }
    }
    const reviewSpec = target.definition.steps.find((entry) => entry.executor === 'review')?.review
    const canonicalReviewWorkspace =
      input.changeLead?.assignment.canonicalWorkspace ?? input.workspace
    let forcedUnit: HandoffReviewUnit | undefined
    let markdown: string | undefined
    if (
      input.changeLead !== undefined &&
      reviewSpec?.scope === 'task' &&
      target.handoffIds !== undefined &&
      target.handoffIds.length > 0
    ) {
      const assignment = input.changeLead.assignment
      if (assignment.leadSessionId === undefined) {
        submissions.push({
          kind: 'done',
          result: {
            target,
            status: 'refused',
            handoffIds: target.handoffIds,
            reason: 'the Change Lead has no active physical session for this handoff review',
          },
        })
        continue
      }
      const resolvedHandoff = await resolveHandoffReviewUnit({
        workspace: input.workspace,
        handoffIds: target.handoffIds,
        leadSessionId: assignment.leadSessionId,
        definition: target.definition,
        change: target.change,
        changeLead: input.changeLead,
        ...(target.reviewWorkspace === undefined
          ? {}
          : { reviewWorkspace: target.reviewWorkspace }),
      })
      if (!resolvedHandoff.ok) {
        submissions.push({
          kind: 'done',
          result: {
            target,
            status: 'refused',
            handoffIds: target.handoffIds,
            reason: resolvedHandoff.reason,
          },
        })
        continue
      }
      const unit = resolvedHandoff.unit
      const unitMarkdown = await readPlan(unit.reviewWorkspace, target.change)
      const selectorResolved = resolveManagedTarget(input.workspace, target, unitMarkdown)
      const matchesUnit =
        selectorResolved.ok &&
        selectorResolved.value.unitKey === unit.unitKey &&
        sameIdSet(selectorResolved.value.covered, unit.covered) &&
        (target.unitKey === undefined || target.unitKey === unit.unitKey) &&
        (target.covered === undefined || sameIdSet([...target.covered], [...unit.covered]))
      if (!matchesUnit) {
        submissions.push({
          kind: 'done',
          result: {
            target,
            status: 'refused',
            handoffIds: target.handoffIds,
            reason:
              'the requested review selector, unitKey or covered task set does not match the verified handoff unit',
          },
        })
        continue
      }
      forcedUnit = unit
      markdown = unitMarkdown
    } else {
      if (
        target.reviewWorkspace !== undefined &&
        foldPath(target.reviewWorkspace) !== foldPath(canonicalReviewWorkspace)
      ) {
        submissions.push({
          kind: 'done',
          result: {
            target,
            status: 'refused',
            ...(target.handoffIds === undefined ? {} : { handoffIds: target.handoffIds }),
            reason:
              'a review start outside the canonical change workspace is allowed only for a task-review verified against the current handoff assignment; whole-spec and integration reviews stay canonical',
          },
        })
        continue
      }
      if (reviewSpec?.scope === 'task') {
        markdown = await readPlan(target.reviewWorkspace ?? input.workspace, target.change)
      }
    }
    const resolved = resolveManagedTarget(input.workspace, target, markdown)
    if (!resolved.ok) {
      submissions.push({
        kind: 'done',
        result: {
          target,
          status: 'refused',
          ...(target.handoffIds === undefined ? {} : { handoffIds: target.handoffIds }),
          reason: resolved.reason,
        },
      })
      continue
    }
    const value = resolved.value
    const liveEntry = live.find((entry) => liveReviewCovers(entry, value.row))
    if (liveEntry !== undefined) {
      submissions.push({
        kind: 'done',
        result: {
          target,
          status: 'live',
          unitKey: value.unitKey,
          runId: liveEntry.runId,
          ...(target.handoffIds === undefined ? {} : { handoffIds: target.handoffIds }),
          reason: `live review run "${liveEntry.runId}" already covers this unit`,
        },
      })
      continue
    }
    const manual = manualStarts.find((entry) => manualStartCovers(entry, value))
    if (manual !== undefined) {
      submissions.push({
        kind: 'done',
        result: {
          target,
          status: manual.status === 'settled' ? 'settled' : 'duplicate',
          unitKey: value.unitKey,
          runId: manual.runId,
          ...(manual.verdict === undefined ? {} : { verdict: manual.verdict }),
          ...(target.handoffIds === undefined ? {} : { handoffIds: target.handoffIds }),
          reason:
            manual.status === 'settled'
              ? `manual review run "${manual.runId}" already settled this unit`
              : `manual review run "${manual.runId}" already covers this unit`,
        },
      })
      continue
    }
    const settledEntry = settled.find((entry) => settledReviewCovers(entry, value.row))
    if (settledEntry !== undefined) {
      submissions.push({
        kind: 'done',
        result: {
          target,
          status: 'settled',
          unitKey: value.unitKey,
          runId: settledEntry.runId,
          verdict: settledEntry.verdict,
          ...(target.handoffIds === undefined ? {} : { handoffIds: target.handoffIds }),
          reason: `the unit already settled ${settledEntry.verdict} at this obligation; a new round needs separate eligibility`,
        },
      })
      continue
    }
    const permission = reviewStartPermission(
      target.definition,
      confirmations.find((entry) => entry.definitionId === target.definition.id),
    )
    if (!permission.ok) {
      submissions.push({
        kind: 'done',
        result: {
          target,
          status: 'blocked',
          unitKey: value.unitKey,
          code: permission.code,
          reason: permission.reason,
          ...(target.handoffIds === undefined ? {} : { handoffIds: target.handoffIds }),
        },
      })
      continue
    }
    const request: ManagedReviewStartRequest =
      forcedUnit === undefined
        ? {
            explicit: true,
            action: 'start',
            definitionId: target.definition.id,
            change: target.change,
            ...(value.selector?.section === undefined ? {} : { section: value.selector.section }),
            ...(value.selector?.task === undefined ? {} : { task: value.selector.task }),
            unitKey: value.unitKey,
            command: value.command,
            reviewWorkspace: value.reviewWorkspace,
            ...(value.covered.length === 0 ? {} : { covered: value.covered }),
            ...(target.digest === undefined ? {} : { digest: target.digest }),
            ...(target.scopeDigest === undefined ? {} : { scopeDigest: target.scopeDigest }),
            ...(target.handoffIds === undefined ? {} : { handoffIds: target.handoffIds }),
          }
        : {
            explicit: true,
            action: 'start',
            definitionId: forcedUnit.definitionId,
            change: forcedUnit.change,
            section: forcedUnit.selector,
            unitKey: forcedUnit.unitKey,
            command: forcedUnit.command,
            reviewWorkspace: forcedUnit.reviewWorkspace,
            covered: forcedUnit.covered,
            ...(target.digest === undefined ? {} : { digest: target.digest }),
            ...(target.scopeDigest === undefined ? {} : { scopeDigest: target.scopeDigest }),
            handoffIds: forcedUnit.handoffIds,
          }
    // Attach the rejection handler when the request is created so one immediate
    // failure cannot become an unhandled rejection while later targets prepare.
    const promise = Promise.resolve()
      .then(() => input.start(request))
      .then(
        (outcome) => ({ ok: true as const, outcome }),
        (error: unknown) => ({ ok: false as const, error }),
      )
    submissions.push({ kind: 'pending', target, request, promise })
  }
  const results: ManagedReviewSubmission[] = []
  for (const entry of submissions) {
    if (entry.kind === 'done') {
      results.push(entry.result)
      continue
    }
    const base = {
      target: entry.target,
      unitKey: entry.request.unitKey,
      request: entry.request,
      ...(entry.target.handoffIds === undefined ? {} : { handoffIds: entry.target.handoffIds }),
    }
    const settled = await entry.promise
    if (!settled.ok) {
      const failure = classifyFailure(settled.error, 'start')
      results.push({
        ...base,
        status: 'failed',
        reason: settled.error instanceof Error ? settled.error.message : String(settled.error),
        failureClass: failure.failureClass,
        retryable: failure.transient,
        ...(failure.retryAfterMs === undefined ? {} : { retryAfterMs: failure.retryAfterMs }),
      })
      continue
    }
    const outcome = settled.outcome
    if (outcome.kind === 'started') {
      results.push({
        ...base,
        status: 'started',
        ...(outcome.runId === undefined ? {} : { runId: outcome.runId }),
      })
    } else if (outcome.kind === 'duplicate') {
      results.push({
        ...base,
        status: 'duplicate',
        ...(outcome.runId === undefined ? {} : { runId: outcome.runId }),
        reason: 'the existing explicit review round supplies coverage',
      })
    } else if (outcome.kind === 'blocked') {
      results.push({
        ...base,
        status: 'blocked',
        code: outcome.code,
        reason: outcome.reason,
      })
    } else {
      results.push({ ...base, status: 'refused', reason: outcome.reason })
    }
  }
  return results
}

/* ------------------------------------------------------------------ */
/* findings routing and code-only corrections                          */
/* ------------------------------------------------------------------ */

interface CorrectionRoundRecord {
  readonly key: string
  readonly change: string
  readonly definitionId: string
  readonly unitKey: string
  readonly settledRunId: string
  readonly correctedDigest: string
  readonly status: 'intent' | 'started' | 'duplicate' | 'live' | 'published' | 'failed' | 'blocked'
  readonly runId?: string
  readonly verdict?: 'PASS' | 'FINDINGS' | 'ERROR'
  readonly reason?: string
  readonly updatedAt: number
}

export interface ManagedFindingsRoute {
  readonly routeKey: string
  readonly change: string
  readonly definitionId: string
  readonly unitKey: string
  readonly sectionKey?: string
  readonly taskId?: string
  readonly settledRunId: string
  readonly findingsDigest: string
  readonly findings: readonly {
    readonly severity: string
    readonly class?: string
    readonly title: string
  }[]
  readonly accountableOwner: string
  readonly status: 'correction_assigned'
  readonly baseline: TaskDocumentBaseline
  readonly routedAt: number
}

interface CorrectionState {
  version: 1
  routes: Record<string, ManagedFindingsRoute>
  rounds: Record<string, CorrectionRoundRecord>
}

function correctionStatePath(workspace: string): string {
  return join(workspace, ...CORRECTION_STATE_PATH.split('/'))
}

async function readCorrectionState(
  workspace: string,
): Promise<
  | { readonly ok: true; readonly state: CorrectionState }
  | { readonly ok: false; readonly reason: string }
> {
  let text: string
  try {
    text = await readFile(correctionStatePath(workspace), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { ok: true, state: { version: 1, routes: {}, rounds: {} } }
    }
    return { ok: false, reason: 'the managed review correction state is unreadable' }
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return { ok: false, reason: 'the managed review correction state is not valid JSON' }
  }
  if (!isRecord(raw) || raw.version !== 1 || !isRecord(raw.routes) || !isRecord(raw.rounds)) {
    return { ok: false, reason: 'the managed review correction state is malformed' }
  }
  return { ok: true, state: raw as unknown as CorrectionState }
}

async function writeCorrectionState(workspace: string, state: CorrectionState): Promise<void> {
  await writeAtomic(correctionStatePath(workspace), `${JSON.stringify(state, null, 2)}\n`)
}

export function reviewFindingsDigest(record: ReviewRecord, runId: string): string {
  const findings = record.findings.map((finding) => ({
    severity: finding.severity,
    class: finding.class,
    title: finding.title,
    evidence: finding.evidence,
    fix: finding.fix,
  }))
  return hashParts([
    'review-findings-v1',
    runId,
    record.change,
    record.rule,
    record.scope,
    record.taskId ?? '',
    record.section ?? '',
    record.digest,
    JSON.stringify(findings),
  ])
}

function unitIdentityOfRecord(record: ReviewRecord):
  | {
      readonly unitKey: string
      readonly sectionKey?: string
      readonly taskId: string
      readonly section: boolean
    }
  | undefined {
  if (record.scope !== 'task' || record.taskId === undefined || !TASK_ID.test(record.taskId)) {
    return undefined
  }
  if (record.section !== undefined) {
    return {
      unitKey: `section:${record.taskId}`,
      sectionKey: record.section,
      taskId: record.taskId,
      section: true,
    }
  }
  return { unitKey: `task:${record.taskId}`, taskId: record.taskId, section: false }
}

function sameIdSet(left: readonly string[], right: readonly string[]): boolean {
  const leftSet = new Set(left)
  const rightSet = new Set(right)
  return leftSet.size === rightSet.size && [...leftSet].every((id) => rightSet.has(id))
}

function ownedPathMatches(path: string, owned: readonly string[]): boolean {
  const escapeRegex = (text: string): string => text.replace(/[.+^${}()|[\]\\]/gu, '\\$&')
  return owned.some((raw) => {
    const pattern = raw.trim().replaceAll('\\', '/').replace(/^\.\//u, '').replace(/\/+$/u, '')
    if (pattern === '') return false
    const regexText = pattern
      .split('/')
      .map((segment) =>
        segment === '**'
          ? '.*'
          : segment
              .split('*')
              .map((part) => escapeRegex(part))
              .join('[^/]*'),
      )
      .join('/')
    return new RegExp(`^${regexText}(?:/.*)?$`, 'u').test(path)
  })
}

function isCodePath(path: string): boolean {
  if (ignoredForDigest(path)) return false
  if (path === 'docs' || path.startsWith('docs/')) return false
  if (path === 'openspec' || path.startsWith('openspec/')) return false
  if (path === 'market' || path.startsWith('market/')) return false
  return !/\.(?:md|mdx)$/iu.test(path)
}

function validateHandoffPaths(input: {
  readonly change: string
  readonly markdown: string
  readonly sectionKey: string
  readonly paths: readonly string[]
}): { readonly code: string; readonly reason: string } | undefined {
  if (input.paths.length === 0) {
    return { code: 'no_implementation_change', reason: 'the handoff carries no content change' }
  }
  const owned = reviewOwnedPaths(input.markdown, { sectionKey: input.sectionKey })
  if (owned.length === 0) {
    return { code: 'unscoped_unit', reason: 'the plan lane declares no owned paths' }
  }
  const approvalPrefix = `openspec/changes/${input.change}/reviews/`
  for (const path of input.paths) {
    if (path === `openspec/changes/${input.change}/tasks.md`) {
      return {
        code: 'worker_ticked_tasks',
        reason: 'the worker handoff modified tasks.md; only the lead ticks tasks',
      }
    }
    if (path.startsWith(approvalPrefix)) {
      return {
        code: 'worker_published_approval',
        reason:
          'the worker handoff modified review approvals; only independent review publishes them',
      }
    }
    if (!ownedPathMatches(path, owned)) {
      return {
        code: 'unowned_path',
        reason: `the handoff changes a path outside the plan lane: ${path}`,
      }
    }
  }
  if (!input.paths.some(isCodePath)) {
    return {
      code: 'no_implementation_change',
      reason: 'the handoff carries no committed implementation change',
    }
  }
  return undefined
}

export async function verifyHandoffContentPreserved(
  workspace: string,
  handoff: Pick<SiblingHandoffRecord, 'handoffId' | 'implementationRevision' | 'changedPaths'>,
  targetRevision: string,
  runGit: GitRunner,
  signal?: AbortSignal,
): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string }> {
  if (
    !TREE_OR_COMMIT.test(handoff.implementationRevision) ||
    !TREE_OR_COMMIT.test(targetRevision)
  ) {
    return { ok: false, reason: 'the handoff implementation revision is not a commit id' }
  }
  if (!Array.isArray(handoff.changedPaths) || handoff.changedPaths.length === 0) {
    return { ok: false, reason: `handoff "${handoff.handoffId}" records no handed-off paths` }
  }
  try {
    const raw = await runGit(
      [
        'diff',
        '--name-only',
        '-z',
        '--no-renames',
        handoff.implementationRevision,
        targetRevision,
        '--',
        ...handoff.changedPaths,
      ],
      workspace,
      signal,
    )
    const changed = raw
      .toString('utf8')
      .split('\0')
      .filter((path) => path !== '')
    if (changed.length > 0) {
      return {
        ok: false,
        reason: `handoff "${handoff.handoffId}" handed-off code was changed or removed after its implementation revision: ${changed.slice(0, 3).join(', ')}`,
      }
    }
  } catch {
    return {
      ok: false,
      reason: `handoff "${handoff.handoffId}" implementation content cannot be compared with the target revision`,
    }
  }
  return { ok: true }
}

async function treeChanges(
  cwd: string,
  from: string,
  to: string,
  runGit: GitRunner,
  signal?: AbortSignal,
): Promise<Array<{ readonly status: string; readonly path: string }> | undefined> {
  if (!TREE_OR_COMMIT.test(from) || !TREE_OR_COMMIT.test(to)) return undefined
  try {
    const raw = await runGit(['diff', '--name-status', '-z', '--no-renames', from, to], cwd, signal)
    const tokens = raw.toString('utf8').split('\0')
    const changes: Array<{ status: string; path: string }> = []
    for (let index = 0; index < tokens.length; index += 1) {
      const status = tokens[index] ?? ''
      if (status === '') continue
      const path = tokens[index + 1] ?? ''
      if (path === '') return undefined
      changes.push({ status: status[0] ?? '', path })
      index += 1
    }
    return changes
  } catch {
    return undefined
  }
}

async function dirtyWorktreePaths(
  cwd: string,
  runGit: GitRunner,
  signal?: AbortSignal,
): Promise<string[] | undefined> {
  let raw: Buffer
  try {
    raw = await runGit(['status', '--porcelain=v1', '-z', '--untracked-files=all'], cwd, signal)
  } catch {
    return undefined
  }
  const tokens = raw.toString('utf8').split('\0')
  const paths: string[] = []
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] ?? ''
    if (token.length < 4) continue
    const code = token.slice(0, 2)
    const path = token.slice(3)
    if (code.startsWith('R') || code.startsWith('C')) index += 1
    if (path === '' || ignoredForDigest(path)) continue
    paths.push(path)
  }
  return paths.sort()
}

export interface ManagedFindingsInput {
  readonly workspace: string
  readonly change: string
  readonly definition: Definition
  readonly record: ReviewRecord
  readonly accountableOwner: string
  readonly changeLead?: ChangeLeadBinding
  /** The verified handoff worktree the task review actually read, when available. */
  readonly reviewWorkspace?: string
  readonly now?: number
}

export type ManagedFindingsRouteResult =
  | { readonly ok: true; readonly route: ManagedFindingsRoute }
  | { readonly ok: false; readonly reason: string }

/**
 * Route one settled FINDINGS verdict back to its accountable owner. Replaying
 * the same settled run/unit/findings returns the same route and creates no new
 * obligation or approval.
 */
export async function routeManagedFindings(
  input: ManagedFindingsInput,
): Promise<ManagedFindingsRouteResult> {
  let effectiveInput = input
  const { workspace, change, definition, record } = input
  if (!CHANGE_NAME.test(change)) return { ok: false, reason: 'the change name is invalid' }
  if (effectiveInput.changeLead !== undefined) {
    const live = await liveChangeLeadBinding(workspace, effectiveInput.changeLead)
    if (!live.ok) return { ok: false, reason: live.reason }
    const binding = live.binding
    effectiveInput = { ...effectiveInput, changeLead: binding }
    const refusal = changeLeadRefusal(binding, {
      change,
      workspace,
      operation: 'findings_repair',
    })
    if (refusal !== undefined) return { ok: false, reason: refusal.reason }
    if (
      binding.assignment.leadSessionId !== undefined &&
      effectiveInput.accountableOwner !== binding.assignment.leadSessionId
    ) {
      return {
        ok: false,
        reason: 'findings must route to the accountable Change Lead session',
      }
    }
  }
  if (record.change !== change) return { ok: false, reason: 'the record belongs to another change' }
  if (record.verdict !== 'FINDINGS') {
    return { ok: false, reason: 'only a settled FINDINGS verdict is routed for correction' }
  }
  const step = definition.steps.find((entry) => entry.executor === 'review')
  if (step === undefined || step.review === undefined) {
    return { ok: false, reason: `definition "${definition.id}" has no review step` }
  }
  const definitionPhase = reviewPhase(step.review.scope, step.review.phase)
  const taskReview = step.review.scope === 'task' && definitionPhase === 'task'
  const wholeSpec =
    step.review.scope === 'whole' &&
    definitionPhase === 'spec' &&
    record.scope === 'whole' &&
    record.phase === 'spec'
  if (!taskReview && !wholeSpec) {
    return {
      ok: false,
      reason: `definition "${definition.id}" is not a task or whole-spec review`,
    }
  }
  if (record.rule !== reviewIdentityOf(definition, step)) {
    return { ok: false, reason: 'the record rule does not match the review definition' }
  }
  if (record.phase !== definitionPhase) {
    return {
      ok: false,
      reason: `the record phase "${record.phase}" does not match the review definition phase "${definitionPhase}"`,
    }
  }
  if (taskReview && record.scope !== 'task') {
    return { ok: false, reason: 'a task-review FINDINGS record must be task scoped' }
  }
  const unit = taskReview
    ? unitIdentityOfRecord(record)
    : record.scope === 'whole' && record.phase === 'spec'
      ? { unitKey: 'spec:whole', taskId: '', section: false }
      : undefined
  if (unit === undefined) {
    return {
      ok: false,
      reason: taskReview
        ? 'the FINDINGS record does not identify a task or section unit'
        : 'the whole-spec FINDINGS record does not identify the spec scope and phase',
    }
  }
  const runId = record.runId
  if (runId === undefined || runId.trim() === '') {
    return { ok: false, reason: 'the FINDINGS record has no settled run identity' }
  }
  const blocking = record.findings.some(
    (finding) =>
      finding.severity === 'P0' ||
      finding.class === 'spec-conformance' ||
      finding.conformanceId !== undefined,
  )
  if ((wholeSpec || taskReview) && !blocking) {
    return {
      ok: false,
      reason: `${wholeSpec ? 'a whole-spec' : 'a task'} FINDINGS record must carry a reproduced P0 or blocking conformance gap; non-blocking P1 observations do not block a PASS`,
    }
  }
  if (input.accountableOwner.trim() === '') {
    return { ok: false, reason: 'a findings route needs its accountable owner' }
  }
  let planWorkspace = workspace
  if (taskReview) {
    const recordWorkspace =
      typeof record.workspace === 'string' && record.workspace !== '' ? record.workspace : undefined
    const reviewedWorktree =
      typeof record.reviewedWorktree === 'string' && record.reviewedWorktree !== ''
        ? record.reviewedWorktree
        : undefined
    const canonicalOrOwn =
      recordWorkspace !== undefined && foldPath(recordWorkspace) === foldPath(workspace)
    const isSnapshotUnder = (root: string, path: string | undefined): boolean => {
      if (path === undefined) return false
      const foldedRoot = foldPath(root)
      const folded = foldPath(path)
      return folded === foldedRoot || folded.startsWith(`${foldedRoot}/.dsh/workflows/snapshots/`)
    }
    const noProvenance =
      recordWorkspace === undefined &&
      reviewedWorktree === undefined &&
      input.reviewWorkspace === undefined
    if (!noProvenance && (!canonicalOrOwn || input.reviewWorkspace !== undefined)) {
      const handoffs = await readSiblingHandoffs(workspace, change)
      if (!handoffs.ok) return { ok: false, reason: handoffs.reason }
      const activeHandoffs = handoffs.handoffs.filter(
        (entry) => entry.change === change && entry.status === 'active',
      )
      const verifiedHandoff =
        (input.reviewWorkspace === undefined
          ? undefined
          : activeHandoffs.find(
              (entry) => foldPath(entry.worktree) === foldPath(input.reviewWorkspace ?? ''),
            )) ??
        (reviewedWorktree === undefined
          ? undefined
          : activeHandoffs.find(
              (entry) =>
                foldPath(entry.worktree) === foldPath(reviewedWorktree) ||
                (recordWorkspace !== undefined &&
                  foldPath(recordWorkspace) === foldPath(entry.worktree) &&
                  isSnapshotUnder(entry.worktree, reviewedWorktree)),
            )) ??
        (recordWorkspace !== undefined && !canonicalOrOwn
          ? activeHandoffs.find((entry) => foldPath(entry.worktree) === foldPath(recordWorkspace))
          : undefined) ??
        (reviewedWorktree === undefined
          ? activeHandoffs.find((entry) => foldPath(entry.worktree) === foldPath(workspace))
          : undefined)
      if (verifiedHandoff !== undefined) {
        planWorkspace = verifiedHandoff.worktree
      } else if (
        canonicalOrOwn &&
        (input.reviewWorkspace === undefined ||
          (reviewedWorktree !== undefined && isSnapshotUnder(workspace, reviewedWorktree)))
      ) {
        planWorkspace = workspace
      } else if (
        recordWorkspace !== undefined &&
        foldPath(recordWorkspace) === foldPath(workspace) &&
        reviewedWorktree !== undefined &&
        isSnapshotUnder(workspace, reviewedWorktree)
      ) {
        planWorkspace = workspace
      } else {
        return {
          ok: false,
          reason: 'the task-review findings worktree is not a verified handoff for this change',
        }
      }
    }
  }
  const markdown = await readPlan(planWorkspace, change)
  if (taskReview && markdown === undefined) {
    return {
      ok: false,
      reason: `change "${change}" has no readable tasks.md in the owning checkout`,
    }
  }
  const planMarkdown = markdown ?? ''
  if (wholeSpec) {
    const specDigest = await currentSpecDigest(workspace, change)
    if (specDigest === undefined || record.digest !== specDigest) {
      return {
        ok: false,
        reason: 'the whole-spec FINDINGS record is stale for the current change specification',
      }
    }
  } else if (unit.section) {
    let section: ReturnType<typeof resolveTaskSection>
    try {
      section = resolveTaskSection(planMarkdown, `id:${unit.taskId}`, change)
    } catch (error) {
      return { ok: false, reason: error instanceof Error ? error.message : String(error) }
    }
    if (section.key !== record.section) {
      return {
        ok: false,
        reason: 'the settled FINDINGS section no longer resolves in the owning checkout',
      }
    }
    if (
      record.taskIds === undefined ||
      !sameIdSet(
        section.covered.map((task) => task.id),
        record.taskIds,
      )
    ) {
      return { ok: false, reason: 'the checked task set changed since the FINDINGS record' }
    }
  } else {
    const task = findTaskOf(planMarkdown, unit.taskId)
    if (task === undefined) {
      return {
        ok: false,
        reason: 'the settled FINDINGS task no longer exists in the owning checkout',
      }
    }
    if (!numberedTasks(planMarkdown).some((entry) => entry.id === unit.taskId && entry.checked)) {
      return {
        ok: false,
        reason: 'the settled FINDINGS task is no longer checked in the owning checkout',
      }
    }
  }
  const baseline = taskBaselineOf(planMarkdown)
  const findingsDigest = reviewFindingsDigest(record, runId)
  const routeKey = `${runId}:${unit.unitKey}:${findingsDigest}`
  const now = input.now ?? Date.now()
  return serialized(`corrections:${foldPath(workspace)}`, async () => {
    const read = await readCorrectionState(workspace)
    if (!read.ok) return { ok: false, reason: read.reason }
    const existing = read.state.routes[routeKey]
    if (existing !== undefined) {
      if (existing.accountableOwner === input.accountableOwner) {
        return { ok: true, route: existing }
      }
      const rebound: ManagedFindingsRoute = {
        ...existing,
        accountableOwner: input.accountableOwner,
      }
      await writeCorrectionState(workspace, {
        ...read.state,
        routes: { ...read.state.routes, [routeKey]: rebound },
      })
      return { ok: true, route: rebound }
    }
    const route: ManagedFindingsRoute = {
      routeKey,
      change,
      definitionId: definition.id,
      unitKey: unit.unitKey,
      ...(unit.sectionKey === undefined ? {} : { sectionKey: unit.sectionKey }),
      ...(unit.taskId === '' ? {} : { taskId: unit.taskId }),
      settledRunId: runId,
      findingsDigest,
      findings: record.findings.map((finding) => ({
        severity: finding.severity,
        ...(finding.class === undefined ? {} : { class: finding.class }),
        title: finding.title,
      })),
      accountableOwner: input.accountableOwner,
      status: 'correction_assigned',
      baseline,
      routedAt: now,
    }
    const next: CorrectionState = {
      ...read.state,
      routes: { ...read.state.routes, [routeKey]: route },
    }
    await writeCorrectionState(workspace, next)
    return { ok: true, route }
  })
}

export interface CorrectionHandoffProof {
  readonly change: string
  readonly unitKey: string
  readonly settledRunId: string
  readonly findingsDigest: string
  readonly worktree: string
  readonly branch: string
  readonly baseRevision: string
  readonly correctedRevision: string
  readonly changedPaths: readonly string[]
  readonly checks: readonly {
    readonly command: string
    readonly passed: boolean
    readonly result?: string
  }[]
  readonly leadSessionId: string
  readonly verifiedByLead: boolean
  readonly workerExited: boolean
  readonly writingOwnershipResolved: boolean
}

export interface CodeOnlyCorrectionInput {
  readonly workspace: string
  readonly change: string
  readonly definition: Definition
  readonly record: ReviewRecord
  readonly handoff: CorrectionHandoffProof
  readonly leadSessionId: string
  /** Identities of writers still holding a root/lane; any match blocks the fix. */
  readonly liveOwners?: readonly string[]
  readonly runGit?: GitRunner
  readonly signal?: AbortSignal
}

export type CodeOnlyCorrectionVerdict =
  | {
      readonly ok: true
      readonly unitKey: string
      readonly sectionKey?: string
      readonly taskId: string
      readonly recordId: string
      readonly correctedDigest: string
      readonly correctedTree: string
      readonly reviewedTree: string
      readonly reviewedRevision: string
      readonly specDigest: string
      readonly changedPaths: readonly string[]
      readonly baseline: TaskDocumentBaseline
      readonly step: Step
      readonly resolvedSection?: ReturnType<typeof resolveTaskSection>
    }
  | { readonly ok: false; readonly code: string; readonly reason: string }

function refusal(
  code: string,
  reason: string,
): { readonly ok: false; readonly code: string; readonly reason: string } {
  return { ok: false, code, reason }
}

/**
 * Validate one code-only correction against a settled FINDINGS run. The fix
 * must be committed in the owning checkout, change only affected code inside
 * the unit's owned paths, pass targeted lead-observed checks, leave task text
 * and ticks unchanged, and be tied to the settled run and findings digest.
 */
export async function verifyCodeOnlyCorrection(
  input: CodeOnlyCorrectionInput,
): Promise<CodeOnlyCorrectionVerdict> {
  const { workspace, change, definition, record, handoff } = input
  const runGit = input.runGit ?? defaultGit
  const signal = input.signal
  if (!CHANGE_NAME.test(change) || record.change !== change) {
    return refusal('change_mismatch', 'the correction belongs to another change')
  }
  if (record.verdict !== 'FINDINGS') {
    return refusal('not_findings', 'a code-only correction requires a settled FINDINGS verdict')
  }
  if (record.runId === undefined || record.runId.trim() === '') {
    return refusal('missing_run', 'the settled FINDINGS record has no run identity')
  }
  if (handoff.change !== change) {
    return refusal('change_mismatch', 'the handoff belongs to another change')
  }
  if (handoff.settledRunId !== record.runId) {
    return refusal('run_mismatch', 'the handoff is not tied to the settled FINDINGS run')
  }
  const step = definition.steps.find((entry) => entry.executor === 'review')
  if (step === undefined || step.review?.scope !== 'task') {
    return refusal('unsupported_unit', `definition "${definition.id}" is not a task review`)
  }
  if (record.rule !== reviewIdentityOf(definition, step)) {
    return refusal('rule_mismatch', 'the record rule does not match the review definition')
  }
  const unit = unitIdentityOfRecord(record)
  if (unit === undefined) {
    return refusal(
      'unsupported_unit',
      'the FINDINGS record does not identify a task or section unit',
    )
  }
  if (handoff.unitKey !== unit.unitKey) {
    return refusal('unit_mismatch', 'the handoff is not tied to the settled review unit')
  }
  const expectedFindings = reviewFindingsDigest(record, record.runId)
  if (handoff.findingsDigest !== expectedFindings) {
    return refusal('findings_mismatch', 'the handoff is not tied to the settled findings')
  }
  if (!handoff.verifiedByLead) {
    return refusal('lead_verification_missing', 'the lead has not verified this correction handoff')
  }
  if (handoff.leadSessionId.trim() === '' || handoff.leadSessionId !== input.leadSessionId) {
    return refusal('not_lead', 'only the authorized lead verifies and submits a correction')
  }
  if (!handoff.workerExited || !handoff.writingOwnershipResolved) {
    return refusal(
      'ownership_unresolved',
      'the writing worker has not relinquished exclusive ownership',
    )
  }
  const liveOwners = input.liveOwners ?? []
  if (
    liveOwners.some((owner) => {
      const folded = foldPath(owner)
      return (
        folded === foldPath(handoff.worktree) ||
        folded === foldPath(workspace) ||
        owner === handoff.branch ||
        owner === unit.unitKey
      )
    })
  ) {
    return refusal('live_owner', 'a live writer still owns the correction checkout')
  }
  if (!Array.isArray(handoff.checks) || handoff.checks.length === 0) {
    return refusal('checks_missing', 'the correction has no passing targeted check')
  }
  if (handoff.checks.some((check) => check.passed !== true || check.command.trim() === '')) {
    return refusal('checks_failed', 'a targeted correction check did not pass')
  }
  const markdown = await readPlan(workspace, change)
  if (markdown === undefined) {
    return refusal(
      'plan_missing',
      `change "${change}" has no readable tasks.md in the correction checkout`,
    )
  }
  const baseline = taskBaselineOf(markdown)
  let resolvedSection: ReturnType<typeof resolveTaskSection> | undefined
  if (unit.section) {
    try {
      resolvedSection = resolveTaskSection(markdown, `id:${unit.taskId}`, change)
    } catch (error) {
      return refusal('plan_conflict', error instanceof Error ? error.message : String(error))
    }
    if (resolvedSection.key !== record.section) {
      return refusal('plan_conflict', 'the section changed since the settled FINDINGS record')
    }
    if (
      !sameIdSet(
        resolvedSection.covered.map((task) => task.id),
        record.taskIds ?? [],
      )
    ) {
      return refusal(
        'tasks_changed',
        'the checked task set changed since the settled FINDINGS record',
      )
    }
    if (record.reviewedTasks !== undefined) {
      for (const prior of record.reviewedTasks) {
        const current = resolvedSection.covered.find((task) => task.id === prior.id)
        if (
          current === undefined ||
          current.number !== prior.number ||
          current.text !== prior.text
        ) {
          return refusal('tasks_changed', 'task text or numbering changed since the settled review')
        }
      }
    }
  } else {
    const task = findTaskOf(markdown, unit.taskId)
    if (task === undefined) return refusal('plan_conflict', 'the reviewed task no longer exists')
    if (!baseline.checkedIds.includes(unit.taskId)) {
      return refusal('tasks_changed', 'the reviewed task is no longer checked')
    }
  }
  const readState = await readCorrectionState(workspace)
  if (!readState.ok) return refusal('state_unreadable', readState.reason)
  const route = Object.values(readState.state.routes).find(
    (entry) =>
      entry.change === change &&
      entry.unitKey === unit.unitKey &&
      entry.settledRunId === record.runId &&
      entry.findingsDigest === expectedFindings,
  )
  if (route !== undefined) {
    if (
      route.baseline.shapeDigest !== baseline.shapeDigest ||
      route.baseline.tickDigest !== baseline.tickDigest
    ) {
      return refusal('tasks_changed', 'task text or ticks changed since the findings were routed')
    }
  }
  let realWorkspace: string
  try {
    realWorkspace = await realpath(workspace)
  } catch {
    return refusal('worktree_invalid', 'the correction checkout cannot be resolved')
  }
  if (foldPath(handoff.worktree) !== foldPath(realWorkspace)) {
    return refusal(
      'worktree_mismatch',
      'the handoff names another checkout than the correction workspace',
    )
  }
  const root = await repositoryRootStrict(workspace, runGit, signal)
  if (root === undefined || foldPath(root) !== foldPath(realWorkspace)) {
    return refusal('worktree_invalid', 'the correction checkout is not a verified repository root')
  }
  const head = await resolveCommit(workspace, 'HEAD', runGit, signal)
  const corrected = await resolveCommit(workspace, handoff.correctedRevision, runGit, signal)
  if (head === undefined || corrected === undefined || head !== corrected) {
    return refusal('revision_mismatch', 'the correction checkout is not at the handed-off revision')
  }
  const branchHead = await resolveCommit(workspace, handoff.branch, runGit, signal)
  if (branchHead === undefined || branchHead !== corrected) {
    return refusal(
      'branch_mismatch',
      'the correction branch does not resolve to the handed-off revision',
    )
  }
  const base = await resolveCommit(workspace, handoff.baseRevision, runGit, signal)
  if (base === undefined) {
    return refusal('base_mismatch', 'the reviewed base revision cannot be resolved')
  }
  const fromBase = await isAncestor(workspace, base, corrected, runGit, signal)
  if (fromBase !== true) {
    return refusal(
      'base_mismatch',
      'the correction revision does not descend from its reviewed base',
    )
  }
  const dirty = await dirtyWorktreePaths(workspace, runGit, signal)
  if (dirty === undefined)
    return refusal('worktree_unverifiable', 'the correction checkout state cannot be read')
  if (dirty.length > 0) {
    return refusal(
      'dirty_worktree',
      `unrelated uncommitted content is present: ${dirty.slice(0, 3).join(', ')}`,
    )
  }
  const reviewedTree = record.reviewedTree
  if (reviewedTree === undefined || !TREE_OR_COMMIT.test(reviewedTree)) {
    return refusal(
      'missing_reviewed_snapshot',
      'the settled FINDINGS record carries no reviewed content tree',
    )
  }
  try {
    const kind = (await runGit(['cat-file', '-t', reviewedTree], workspace, signal))
      .toString('utf8')
      .trim()
    if (kind !== 'tree')
      return refusal('missing_reviewed_snapshot', 'the reviewed content tree is unavailable')
    const baseKind = (await runGit(['cat-file', '-t', base], workspace, signal))
      .toString('utf8')
      .trim()
    if (baseKind !== 'commit') return refusal('base_mismatch', 'the reviewed base is not a commit')
  } catch {
    return refusal('missing_reviewed_snapshot', 'the reviewed content tree cannot be read')
  }
  const changeDir = join(workspace, 'openspec', 'changes', change)
  const specDigest = await currentSpecDigest(workspace, change)
  if (specDigest === undefined) {
    return refusal('plan_missing', 'the change artifacts cannot be read')
  }
  let baselineDigest: string
  if (resolvedSection !== undefined) {
    baselineDigest = sectionReviewDigest(
      sectionReviewOf(resolvedSection, unit.taskId),
      specDigest,
      reviewedTree,
    )
  } else {
    baselineDigest = reviewDigest({
      scope: 'task',
      specDigest,
      tree: reviewedTree,
      artifactDigest: specDigest,
    })
  }
  if (baselineDigest !== record.digest) {
    return refusal(
      'plan_conflict',
      'the plan or change artifacts changed since the settled FINDINGS snapshot',
    )
  }
  const correctedTree = await reviewInputTree(
    workspace,
    { dir: changeDir },
    runGit,
    signal ?? AbortSignal.timeout(60_000),
  ).catch(() => undefined)
  if (correctedTree === undefined) {
    return refusal('worktree_unverifiable', 'the corrected content tree cannot be computed')
  }
  if (correctedTree === reviewedTree) {
    return refusal('no_content_change', 'the correction does not change the reviewed content')
  }
  const actualChanges = await treeChanges(workspace, reviewedTree, correctedTree, runGit, signal)
  if (actualChanges === undefined) {
    return refusal(
      'diff_unavailable',
      'the correction diff against the reviewed snapshot cannot be read',
    )
  }
  const actualPaths = actualChanges.map((entry) => entry.path).sort()
  if (actualPaths.length === 0) {
    return refusal('no_content_change', 'the correction contains no content change')
  }
  const owned = reviewOwnedPaths(markdown, {
    ...(unit.sectionKey === undefined ? {} : { sectionKey: unit.sectionKey }),
    ...(unit.section ? {} : { taskId: unit.taskId }),
  })
  if (owned.length === 0) {
    return refusal('unscoped_unit', 'the review unit declares no owned code paths')
  }
  for (const path of actualPaths) {
    if (!ownedPathMatches(path, owned)) {
      return refusal('unrelated_edit', `the correction changes a path outside the unit: ${path}`)
    }
    if (!isCodePath(path)) {
      return refusal('unrelated_edit', `the correction changes non-code content: ${path}`)
    }
  }
  const reportedPaths = handoff.changedPaths.map((path) => path.replaceAll('\\', '/')).sort()
  if (!sameIdSet(actualPaths, reportedPaths) || actualPaths.length !== reportedPaths.length) {
    return refusal(
      'changed_paths_mismatch',
      'the handed-off changed paths do not match the committed fix',
    )
  }
  let correctedDigest: string
  if (resolvedSection !== undefined) {
    correctedDigest = sectionReviewDigest(
      sectionReviewOf(resolvedSection, unit.taskId),
      specDigest,
      correctedTree,
    )
  } else {
    correctedDigest = reviewDigest({
      scope: 'task',
      specDigest,
      tree: correctedTree,
      artifactDigest: specDigest,
    })
  }
  if (correctedDigest === record.digest || correctedDigest === record.scopeDigest) {
    return refusal('no_content_change', 'the corrected content digest is unchanged')
  }
  return {
    ok: true,
    unitKey: unit.unitKey,
    ...(unit.sectionKey === undefined ? {} : { sectionKey: unit.sectionKey }),
    taskId: unit.taskId,
    recordId: unit.taskId,
    correctedDigest,
    correctedTree,
    reviewedTree,
    reviewedRevision: handoff.baseRevision,
    specDigest,
    changedPaths: actualPaths,
    baseline,
    step,
    ...(resolvedSection === undefined ? {} : { resolvedSection }),
  }
}

export interface SubmitCodeOnlyCorrectionInput extends CodeOnlyCorrectionInput {
  readonly live?: readonly ReviewLiveEntry[]
  readonly settled?: readonly ReviewSettledEntry[]
  readonly manualStarts?: readonly ManualReviewStartObservation[]
  readonly confirmations?: readonly DirectStartPermission[]
  /** The workspace the start callback runs in; defaults to the correction checkout. */
  readonly stateWorkspace?: string
  readonly now?: number
  readonly start: (request: ManagedReviewStartRequest) => Promise<ManagedReviewStartOutcome>
}

export type SubmitCodeOnlyCorrectionResult =
  | {
      readonly status: 'started'
      readonly key: string
      readonly correctedDigest: string
      readonly request: ManagedReviewStartRequest
      readonly runId?: string
    }
  | {
      readonly status:
        | 'already_started'
        | 'duplicate_manual'
        | 'duplicate'
        | 'already_live'
        | 'published'
        | 'already_interrupted'
      readonly key: string
      readonly correctedDigest: string
      readonly runId?: string
      readonly verdict?: 'PASS' | 'FINDINGS' | 'ERROR'
    }
  | {
      readonly status: 'blocked'
      readonly code: 'OWNER_DECISION_REQUIRED'
      readonly reason: string
    }
  | { readonly status: 'ineligible'; readonly code: string; readonly reason: string }
  | {
      readonly status: 'failed'
      readonly key: string
      readonly correctedDigest: string
      readonly reason: string
      readonly retryable: boolean
      readonly failureClass?: FailureClass
    }

/**
 * Submit exactly one explicit named correction round for a settled FINDINGS
 * run/unit/corrected content digest. Intent is persisted before the start call;
 * replayed or restarted calls reconcile live, interrupted, manual and published
 * rounds before ever starting again.
 */
export async function submitCodeOnlyCorrection(
  input: SubmitCodeOnlyCorrectionInput,
): Promise<SubmitCodeOnlyCorrectionResult> {
  const verdict = await verifyCodeOnlyCorrection(input)
  if (!verdict.ok) {
    return { status: 'ineligible', code: verdict.code, reason: verdict.reason }
  }
  const workspace = input.stateWorkspace ?? input.workspace
  const key = `${input.record.runId ?? ''}:${verdict.unitKey}:${verdict.correctedDigest}`
  const now = input.now ?? Date.now()
  return serialized(`corrections:${foldPath(workspace)}`, async () => {
    const read = await readCorrectionState(workspace)
    if (!read.ok) {
      return { status: 'ineligible', code: 'state_unreadable', reason: read.reason }
    }
    const state = read.state
    const existing = state.rounds[key]
    const adopt = async (
      status: 'duplicate' | 'live' | 'published',
      runId: string | undefined,
      verdictValue?: 'PASS' | 'FINDINGS' | 'ERROR',
      returnStatus: Exclude<
        SubmitCodeOnlyCorrectionResult['status'],
        'started' | 'blocked' | 'ineligible' | 'failed'
      > = 'duplicate_manual',
    ): Promise<SubmitCodeOnlyCorrectionResult> => {
      const round: CorrectionRoundRecord = {
        key,
        change: input.change,
        definitionId: input.definition.id,
        unitKey: verdict.unitKey,
        settledRunId: input.record.runId ?? '',
        correctedDigest: verdict.correctedDigest,
        status,
        ...(runId === undefined ? {} : { runId }),
        ...(verdictValue === undefined ? {} : { verdict: verdictValue }),
        updatedAt: now,
      }
      await writeCorrectionState(workspace, {
        ...state,
        rounds: { ...state.rounds, [key]: round },
      })
      return {
        status: returnStatus,
        key,
        correctedDigest: verdict.correctedDigest,
        ...(runId === undefined ? {} : { runId }),
        ...(verdictValue === undefined ? {} : { verdict: verdictValue }),
      }
    }
    if (existing !== undefined && existing.status === 'published') {
      return {
        status: 'published',
        key,
        correctedDigest: verdict.correctedDigest,
        ...(existing.runId === undefined ? {} : { runId: existing.runId }),
        ...(existing.verdict === undefined ? {} : { verdict: existing.verdict }),
      }
    }
    // Reconcile a verdict already published at the corrected content identity
    // before trusting a started/intent record: the engine may have settled
    // between calls or across a restart.
    const published = await readUnitReviewRecord(
      input.workspace,
      input.definition,
      verdict.step,
      input.change,
      verdict.recordId,
    )
    if (
      published !== undefined &&
      published.change === input.change &&
      published.taskId === verdict.recordId &&
      published.digest === verdict.correctedDigest &&
      (published.verdict === 'PASS' ||
        published.verdict === 'FINDINGS' ||
        published.verdict === 'ERROR')
    ) {
      const round: CorrectionRoundRecord = {
        key,
        change: input.change,
        definitionId: input.definition.id,
        unitKey: verdict.unitKey,
        settledRunId: input.record.runId ?? '',
        correctedDigest: verdict.correctedDigest,
        status: 'published',
        ...(typeof published.runId === 'string' ? { runId: published.runId } : {}),
        verdict: published.verdict,
        updatedAt: now,
      }
      await writeCorrectionState(workspace, {
        ...state,
        rounds: { ...state.rounds, [key]: round },
      })
      return {
        status: 'published',
        key,
        correctedDigest: verdict.correctedDigest,
        ...(round.runId === undefined ? {} : { runId: round.runId }),
        verdict: published.verdict,
      }
    }
    // Reconcile a current settled round feed at the corrected content identity
    // too; a transport ERROR without a delivered verdict is not a publication.
    const settledMatch = (input.settled ?? []).find(
      (entry) =>
        entry.change === input.change &&
        (entry.definition === input.definition.id || entry.store === input.definition.id) &&
        entry.unit === 'tasks' &&
        entry.unitKey === verdict.unitKey &&
        correctionReviewMatches(entry, verdict.correctedDigest) &&
        (entry.verdict === 'PASS' ||
          entry.verdict === 'FINDINGS' ||
          (entry.verdict === 'ERROR' &&
            (entry.failureClass === 'invalid-output' || entry.policyRefusal === true))),
    )
    if (settledMatch !== undefined) {
      return adopt('published', settledMatch.runId, settledMatch.verdict, 'published')
    }
    const live = input.live ?? []
    const liveEntry = live.find(
      (entry) =>
        entry.change === input.change &&
        (entry.definition === input.definition.id || entry.store === input.definition.id) &&
        entry.unitKey === verdict.unitKey &&
        entry.expired !== true &&
        correctionReviewMatches(entry, verdict.correctedDigest),
    )
    const existingLiveIsStale =
      existing?.status === 'live' && (liveEntry === undefined || liveEntry.runId !== existing.runId)
    if (
      existing !== undefined &&
      !existingLiveIsStale &&
      (existing.status === 'started' ||
        existing.status === 'duplicate' ||
        existing.status === 'live')
    ) {
      return {
        status: existing.status === 'duplicate' ? 'duplicate' : 'already_started',
        key,
        correctedDigest: verdict.correctedDigest,
        ...(existing.runId === undefined ? {} : { runId: existing.runId }),
      }
    }
    const manual = (input.manualStarts ?? []).find(
      (entry) =>
        entry.change === input.change &&
        entry.definitionId === input.definition.id &&
        entry.unitKey === verdict.unitKey &&
        entry.status !== 'settled' &&
        correctionManualMatches(entry, verdict.correctedDigest),
    )
    const manualSettled = (input.manualStarts ?? []).find(
      (entry) =>
        entry.change === input.change &&
        entry.definitionId === input.definition.id &&
        entry.unitKey === verdict.unitKey &&
        entry.status === 'settled' &&
        correctionReviewMatches(entry, verdict.correctedDigest) &&
        (entry.verdict === 'PASS' || entry.verdict === 'FINDINGS' || entry.verdict === 'ERROR'),
    )
    if (liveEntry !== undefined) {
      return adopt('live', liveEntry.runId, undefined, 'already_live')
    }
    if (manualSettled !== undefined) {
      return adopt('published', manualSettled.runId, manualSettled.verdict, 'published')
    }
    if (manual !== undefined) {
      return adopt(
        'duplicate',
        manual.runId,
        manual.verdict,
        manual.status === 'interrupted' ? 'already_interrupted' : 'duplicate_manual',
      )
    }
    const permission = reviewStartPermission(
      input.definition,
      (input.confirmations ?? []).find((entry) => entry.definitionId === input.definition.id),
    )
    if (!permission.ok) {
      return { status: 'blocked', code: permission.code, reason: permission.reason }
    }
    const selector = JSON.stringify(sectionSelector(verdict.sectionKey ?? ''))
    const request: ManagedReviewStartRequest = {
      explicit: true,
      action: 'start',
      definitionId: input.definition.id,
      change: input.change,
      ...(verdict.sectionKey === undefined ? {} : { section: sectionSelector(verdict.sectionKey) }),
      unitKey: verdict.unitKey,
      command: reviewStartCommand(
        input.change,
        input.definition.id,
        verdict.sectionKey === undefined
          ? `task: ${JSON.stringify(verdict.taskId)}`
          : `section: ${selector}`,
      ),
      reviewWorkspace: input.workspace,
      covered: input.record.taskIds ?? [verdict.taskId],
      digest: verdict.correctedDigest,
    }
    // A persisted intent (from a crash or transient failure) may retry only
    // after the coverage and verdict reconciliation above found no round.
    const intent: CorrectionRoundRecord = {
      key,
      change: input.change,
      definitionId: input.definition.id,
      unitKey: verdict.unitKey,
      settledRunId: input.record.runId ?? '',
      correctedDigest: verdict.correctedDigest,
      status: 'intent',
      updatedAt: now,
    }
    await writeCorrectionState(workspace, {
      ...state,
      rounds: { ...state.rounds, [key]: intent },
    })
    try {
      const outcome = await input.start(request)
      if (outcome.kind === 'started') {
        const round: CorrectionRoundRecord = {
          ...intent,
          status: 'started',
          ...(outcome.runId === undefined ? {} : { runId: outcome.runId }),
          updatedAt: Date.now(),
        }
        const latest = await readCorrectionState(workspace)
        if (latest.ok) {
          await writeCorrectionState(workspace, {
            ...latest.state,
            rounds: { ...latest.state.rounds, [key]: round },
          })
        }
        return {
          status: 'started',
          key,
          correctedDigest: verdict.correctedDigest,
          request,
          ...(outcome.runId === undefined ? {} : { runId: outcome.runId }),
        }
      }
      if (outcome.kind === 'duplicate') {
        const round: CorrectionRoundRecord = {
          ...intent,
          status: 'duplicate',
          ...(outcome.runId === undefined ? {} : { runId: outcome.runId }),
          updatedAt: Date.now(),
        }
        const latest = await readCorrectionState(workspace)
        if (latest.ok) {
          await writeCorrectionState(workspace, {
            ...latest.state,
            rounds: { ...latest.state.rounds, [key]: round },
          })
        }
        return {
          status: 'duplicate',
          key,
          correctedDigest: verdict.correctedDigest,
          ...(outcome.runId === undefined ? {} : { runId: outcome.runId }),
        }
      }
      if (outcome.kind === 'blocked') {
        const round: CorrectionRoundRecord = {
          ...intent,
          status: 'blocked',
          reason: outcome.reason,
          updatedAt: Date.now(),
        }
        const latest = await readCorrectionState(workspace)
        if (latest.ok) {
          await writeCorrectionState(workspace, {
            ...latest.state,
            rounds: { ...latest.state.rounds, [key]: round },
          })
        }
        return { status: 'blocked', code: outcome.code, reason: outcome.reason }
      }
      const round: CorrectionRoundRecord = {
        ...intent,
        status: 'failed',
        reason: outcome.reason,
        updatedAt: Date.now(),
      }
      const latest = await readCorrectionState(workspace)
      if (latest.ok) {
        await writeCorrectionState(workspace, {
          ...latest.state,
          rounds: { ...latest.state.rounds, [key]: round },
        })
      }
      return {
        status: 'failed',
        key,
        correctedDigest: verdict.correctedDigest,
        reason: outcome.reason,
        retryable: false,
      }
    } catch (error) {
      const failure = classifyFailure(error, 'start')
      const round: CorrectionRoundRecord = {
        ...intent,
        status: 'failed',
        reason: error instanceof Error ? error.message : String(error),
        updatedAt: Date.now(),
      }
      const latest = await readCorrectionState(workspace)
      if (latest.ok) {
        await writeCorrectionState(workspace, {
          ...latest.state,
          rounds: { ...latest.state.rounds, [key]: round },
        })
      }
      return {
        status: 'failed',
        key,
        correctedDigest: verdict.correctedDigest,
        reason: error instanceof Error ? error.message : String(error),
        retryable: failure.transient,
        failureClass: failure.failureClass,
      }
    }
  })
}

/* ------------------------------------------------------------------ */
/* stable per-child handoff keys                                       */
/* ------------------------------------------------------------------ */

/** Stable lane-handoff key for one execution child of a plan lane. */
export function childHandoffKey(
  parentPlanKey: string,
  child: Pick<ExecutionChild, 'childId'> | string,
): string | undefined {
  if (!PLAN_LANE_ID.test(parentPlanKey)) return undefined
  const childId = typeof child === 'string' ? child : child.childId
  if (!CHILD_ID.test(childId)) return undefined
  const key = `${parentPlanKey}:${childId}`
  return key.length <= 200 && HANDOFF_LANE.test(key) ? key : undefined
}

export interface ChildHandoffWriteResult {
  readonly ok: boolean
  readonly key?: string
  readonly reason?: string
}

/** Persist one execution child's dispatch under its stable child-specific key. */
export async function recordChildLaneDispatch(
  workspace: string,
  change: string,
  parentPlanKey: string,
  child: Pick<ExecutionChild, 'childId'> | string,
): Promise<ChildHandoffWriteResult> {
  const key = childHandoffKey(parentPlanKey, child)
  if (key === undefined) {
    return { ok: false, reason: 'the child handoff key is not valid for the lane handoff store' }
  }
  const written = await recordLaneDispatch(workspace, change, key)
  return written.ok ? { ok: true, key } : { ok: false, key, reason: written.reason }
}

/** Persist one execution child's delivered head under its stable key. */
export async function recordChildLaneDelivery(
  workspace: string,
  change: string,
  parentPlanKey: string,
  child: Pick<ExecutionChild, 'childId'> | string,
  head: string,
): Promise<ChildHandoffWriteResult> {
  const key = childHandoffKey(parentPlanKey, child)
  if (key === undefined) {
    return { ok: false, reason: 'the child handoff key is not valid for the lane handoff store' }
  }
  if (!TREE_OR_COMMIT.test(head)) {
    return { ok: false, key, reason: 'the delivered head is not a commit id' }
  }
  const written = await recordLaneDelivery(workspace, change, key, head)
  return written.ok ? { ok: true, key } : { ok: false, key, reason: written.reason }
}

/* ------------------------------------------------------------------ */
/* sibling handoffs and lead-only ticks                                */
/* ------------------------------------------------------------------ */

export interface HandoffCheck {
  readonly command: string
  readonly passed: boolean
  readonly result?: string
  /** The handed-off revision the Host bound this check observation to. */
  readonly revision?: string
  /** True only when the Host itself observed this command's result at the revision. */
  readonly observedByHost?: boolean
}

export interface WorkerHandoffReport {
  readonly laneId: string
  readonly planKey: string
  readonly change: string
  readonly childId?: string
  readonly sectionKey?: string
  readonly owner: string
  readonly worktree: string
  readonly branch: string
  readonly baseRevision: string
  readonly implementationRevision: string
  readonly completedTaskIds: readonly string[]
  readonly changedPaths: readonly string[]
  readonly checks: readonly HandoffCheck[]
  readonly planFingerprint?: string
  readonly relinquished: boolean
}

export interface HandoffLiveOwner {
  readonly root?: string
  readonly laneId?: string
  readonly laneKey?: string
  readonly childId?: string
  readonly owner?: string
}

export interface SiblingHandoffRecord {
  readonly handoffId: string
  readonly change: string
  readonly planKey: string
  readonly laneId: string
  readonly childId?: string
  readonly laneKey: string
  readonly sectionKey: string
  readonly owner: string
  readonly leadSessionId: string
  /** Logical assignment that accepted the handoff, across physical generations. */
  readonly leadAssignmentId?: string
  readonly leadGeneration?: number
  readonly worktree: string
  readonly canonicalRoot: string
  readonly branch: string
  readonly baseRevision: string
  readonly implementationRevision: string
  readonly tickRevision?: string
  readonly completedTaskIds: readonly string[]
  readonly checkedTaskIds?: readonly string[]
  readonly planShapeDigest: string
  readonly tickDigest: string
  readonly changedPaths: readonly string[]
  readonly checks: readonly HandoffCheck[]
  readonly status: 'active' | 'released'
  readonly createdAt: number
  readonly updatedAt: number
  readonly releasedAt?: number
}

interface HandoffStore {
  version: 1
  handoffs: Record<string, SiblingHandoffRecord>
  assembled?: Record<string, { readonly head: string; readonly updatedAt: number }>
}

async function handoffStorePath(workspace: string): Promise<string> {
  const storeRoot = await laneRootStoreRoot(workspace)
  return join(storeRoot, 'dsh-studio', 'execution', HANDOFF_FILE)
}

async function readHandoffStore(
  workspace: string,
): Promise<
  | { readonly ok: true; readonly store: HandoffStore }
  | { readonly ok: false; readonly reason: string }
> {
  let path: string
  try {
    path = await handoffStorePath(workspace)
  } catch {
    return { ok: false, reason: 'the shared handoff store root cannot be resolved' }
  }
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { ok: true, store: { version: 1, handoffs: {} } }
    }
    return { ok: false, reason: 'the sibling handoff store is unreadable' }
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return { ok: false, reason: 'the sibling handoff store is not valid JSON' }
  }
  if (!isRecord(raw) || raw.version !== 1 || !isRecord(raw.handoffs)) {
    return { ok: false, reason: 'the sibling handoff store is malformed' }
  }
  return { ok: true, store: raw as unknown as HandoffStore }
}

async function writeHandoffStore(workspace: string, store: HandoffStore): Promise<void> {
  const path = await handoffStorePath(workspace)
  await writeAtomic(path, `${JSON.stringify(store, null, 2)}\n`)
}

async function recordSiblingAssembly(
  workspace: string,
  change: string,
  head: string,
  now: number,
): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string }> {
  try {
    return await withHandoffStoreLock(workspace, async () => {
      const read = await readHandoffStore(workspace)
      if (!read.ok) return { ok: false as const, reason: read.reason }
      await writeHandoffStore(workspace, {
        ...read.store,
        assembled: {
          ...(read.store.assembled ?? {}),
          [change]: { head, updatedAt: now },
        },
      })
      return { ok: true as const }
    })
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : 'the sibling handoff store is unavailable',
    }
  }
}

async function readSiblingAssembly(workspace: string, change: string): Promise<string | undefined> {
  try {
    return await withHandoffStoreLock(workspace, async () => {
      const read = await readHandoffStore(workspace)
      if (!read.ok) return undefined
      const entry = read.store.assembled?.[change]
      return entry !== undefined &&
        typeof entry.head === 'string' &&
        TREE_OR_COMMIT.test(entry.head)
        ? entry.head
        : undefined
    })
  } catch {
    return undefined
  }
}

async function verifiedAdministrativeDescendant(input: {
  readonly workspace: string
  readonly change: string
  readonly from: string
  readonly to: string
  readonly runGit: GitRunner
  readonly signal?: AbortSignal
}): Promise<boolean> {
  if (input.from === input.to) return true
  const ancestor = await isAncestor(
    input.workspace,
    input.from,
    input.to,
    input.runGit,
    input.signal,
  )
  if (ancestor !== true) return false
  let commits: string[]
  try {
    const raw = await input.runGit(
      ['rev-list', '--reverse', '--first-parent', `${input.from}..${input.to}`],
      input.workspace,
      input.signal,
    )
    commits = raw
      .toString('utf8')
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter((line) => line !== '')
  } catch {
    return false
  }
  const active = `openspec/changes/${input.change}/`
  for (const commit of commits) {
    let parent: string | undefined
    try {
      const raw = await input.runGit(
        ['rev-list', '--parents', '-n', '1', commit],
        input.workspace,
        input.signal,
      )
      const parents = raw.toString('utf8').trim().split(/\s+/u).slice(1)
      if (parents.length !== 1) return false
      parent = parents[0]
    } catch {
      return false
    }
    if (parent === undefined) return false
    let paths: string[]
    try {
      const raw = await input.runGit(
        ['diff', '--name-only', parent, commit],
        input.workspace,
        input.signal,
      )
      paths = raw
        .toString('utf8')
        .split(/\r?\n/u)
        .map((line) => line.trim())
        .filter((line) => line !== '')
    } catch {
      return false
    }
    if (
      paths.length === 0 ||
      paths.some(
        (path) =>
          path !== `${active}tasks.md` &&
          !(path.startsWith(`${active}reviews/`) && path.endsWith('.json')),
      )
    ) {
      return false
    }
  }
  return true
}

/**
 * Adopt one accepted handoff under the current accountable lead generation.
 * The logical assignment owns the handoff; a confirmed replacement generation
 * inherits its reservation, while another assignment or stale generation is refused.
 */
async function adoptHandoffRecord(input: {
  readonly workspace: string
  readonly record: SiblingHandoffRecord
  readonly leadSessionId: string
  readonly changeLead?: ChangeLeadBinding
}): Promise<
  | { readonly ok: true; readonly record: SiblingHandoffRecord; readonly changed: boolean }
  | { readonly ok: false; readonly code: string; readonly reason: string }
> {
  const { record, changeLead } = input
  if (record.status !== 'active') {
    return {
      ok: false,
      code: 'handoff_released',
      reason: 'the sibling handoff has been released',
    }
  }
  const assignment = changeLead?.assignment
  if (changeLead !== undefined && record.change !== changeLead.assignment.change) {
    return {
      ok: false,
      code: 'change_mismatch',
      reason: `handoff "${record.handoffId}" belongs to change "${record.change}", not the assigned change "${changeLead.assignment.change}"`,
    }
  }
  if (assignment !== undefined) {
    if (assignment.leadSessionId !== input.leadSessionId) {
      return {
        ok: false,
        code: 'not_change_lead',
        reason: 'only the current accountable Change Lead session may use this handoff',
      }
    }
    if (
      record.leadAssignmentId !== undefined &&
      record.leadAssignmentId !== assignment.assignmentId
    ) {
      return {
        ok: false,
        code: 'not_lead',
        reason: 'the handoff belongs to another Change Lead assignment',
      }
    }
    if (record.leadGeneration !== undefined && assignment.generation < record.leadGeneration) {
      return {
        ok: false,
        code: 'not_lead',
        reason: 'a stale Change Lead generation cannot finish the handoff',
      }
    }
  } else if (record.leadSessionId !== input.leadSessionId) {
    return {
      ok: false,
      code: 'not_lead',
      reason: 'only the accepting lead may use this handoff',
    }
  }
  if (record.leadSessionId !== input.leadSessionId) {
    const callId = `lead-handoff:${record.handoffId}`
    await releaseLaneRoot(input.workspace, callId, record.leadSessionId).catch(() => undefined)
    const reserved = await reserveLaneRoot(input.workspace, {
      root: record.canonicalRoot,
      callId,
      laneKey: record.laneKey,
      session: input.leadSessionId,
    }).catch(() => ({ ok: false as const, reason: 'the lane reservation transfer failed' }))
    if (!reserved.ok) {
      await reserveLaneRoot(input.workspace, {
        root: record.canonicalRoot,
        callId,
        laneKey: record.laneKey,
        session: record.leadSessionId,
      }).catch(() => undefined)
      return { ok: false, code: 'exclusive_root_conflict', reason: reserved.reason }
    }
  }
  if (
    assignment !== undefined &&
    (record.leadSessionId !== input.leadSessionId ||
      record.leadAssignmentId !== assignment.assignmentId ||
      record.leadGeneration !== assignment.generation)
  ) {
    return {
      ok: true,
      changed: true,
      record: {
        ...record,
        leadSessionId: input.leadSessionId,
        leadAssignmentId: assignment.assignmentId,
        leadGeneration: assignment.generation,
        updatedAt: Date.now(),
      },
    }
  }
  return {
    ok: true,
    changed: false,
    record,
  }
}

export async function readSiblingHandoff(
  workspace: string,
  handoffId: string,
): Promise<SiblingHandoffRecord | undefined> {
  try {
    return await withHandoffStoreLock(workspace, async () => {
      const read = await readHandoffStore(workspace)
      return read.ok ? read.store.handoffs[handoffId] : undefined
    })
  } catch {
    return undefined
  }
}

export async function listSiblingHandoffs(
  workspace: string,
  change: string,
): Promise<readonly SiblingHandoffRecord[]> {
  const read = await readSiblingHandoffs(workspace, change)
  return read.ok ? read.handoffs : []
}

export async function readSiblingHandoffs(
  workspace: string,
  change: string,
): Promise<
  | { readonly ok: true; readonly handoffs: readonly SiblingHandoffRecord[] }
  | { readonly ok: false; readonly reason: string }
> {
  try {
    return await withHandoffStoreLock(workspace, async () => {
      const read = await readHandoffStore(workspace)
      if (!read.ok) return read
      return {
        ok: true as const,
        handoffs: Object.values(read.store.handoffs).filter((entry) => entry.change === change),
      }
    })
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : 'the sibling handoff store is unavailable',
    }
  }
}

function liveOwnerConflict(
  owners: readonly HandoffLiveOwner[],
  record: Pick<SiblingHandoffRecord, 'worktree' | 'laneId' | 'laneKey' | 'childId' | 'owner'>,
): string | undefined {
  for (const owner of owners) {
    if (owner.root !== undefined && foldPath(owner.root) === foldPath(record.worktree)) {
      return `the handoff checkout is still owned by a live writer (${owner.owner ?? owner.laneId ?? 'unknown'})`
    }
    if (owner.laneKey !== undefined && owner.laneKey === record.laneKey) {
      return `the handoff lane "${record.laneKey}" still has a live writer`
    }
    if (owner.laneId !== undefined && owner.laneId === record.laneId) {
      return `the handoff lane "${record.laneId}" still has a live writer`
    }
    if (
      owner.childId !== undefined &&
      record.childId !== undefined &&
      owner.childId === record.childId
    ) {
      return `the handoff child "${record.childId}" still has a live writer`
    }
  }
  return undefined
}

function liveOwnerConflictForReport(
  owners: readonly HandoffLiveOwner[],
  report: WorkerHandoffReport,
  worktree: string,
  laneKey: string,
): string | undefined {
  return liveOwnerConflict(owners, {
    worktree,
    laneId: report.laneId,
    laneKey,
    ...(report.childId === undefined ? {} : { childId: report.childId }),
    owner: report.owner,
  })
}

function sectionForPlanKey(
  markdown: string,
  planKey: string,
):
  | {
      readonly lane: ReturnType<typeof taskLanes>[number]
      readonly section: ReturnType<typeof taskSections>[number]
    }
  | undefined {
  const match = PLAN_LANE_ID.exec(planKey)
  if (match === null) return undefined
  const n = Number(match[2])
  const lanes = taskLanes(markdown)
  const lane = lanes[n - 1]
  const sections = taskSections(markdown)
  const section = sections.find((entry) => entry.headingOrdinal === n)
  if (lane === undefined || section === undefined) return undefined
  return { lane, section }
}

export type SiblingHandoffResult =
  | { readonly ok: true; readonly handoff: SiblingHandoffRecord }
  | {
      readonly ok: false
      readonly code: string
      readonly reason: string
      readonly handoff?: SiblingHandoffRecord
    }

export interface BeginSiblingHandoffInput {
  readonly workspace: string
  readonly report: WorkerHandoffReport
  readonly leadSessionId: string
  readonly changeLead?: ChangeLeadBinding
  readonly liveOwners?: readonly HandoffLiveOwner[]
  readonly runGit?: GitRunner
  readonly signal?: AbortSignal
  readonly now?: number
}

/**
 * Verify a worker's handoff report against Git and the current plan, then
 * acquire an exclusive lead-owned reservation on the sibling root. Any active
 * writer reservation, dirty checkout, mismatched revision or conflicting plan
 * refuses the handoff.
 */
export async function beginSiblingHandoff(
  input: BeginSiblingHandoffInput,
): Promise<SiblingHandoffResult> {
  const { workspace, report } = input
  if (input.changeLead !== undefined) {
    const liveBinding = await liveChangeLeadBinding(workspace, input.changeLead)
    if (!liveBinding.ok) return { ok: false, code: liveBinding.code, reason: liveBinding.reason }
    input = { ...input, changeLead: liveBinding.binding }
  }
  const runGit = input.runGit ?? defaultGit
  const signal = input.signal
  if (input.changeLead !== undefined) {
    const refusal = changeLeadRefusal(input.changeLead, {
      change: report.change,
      workspace: input.workspace,
      operation: 'handoff',
    })
    if (refusal !== undefined) return { ok: false, code: refusal.code, reason: refusal.reason }
    if (
      input.changeLead.assignment.leadSessionId !== undefined &&
      input.changeLead.assignment.leadSessionId !== input.leadSessionId
    ) {
      return {
        ok: false,
        code: 'not_change_lead',
        reason: 'only the accountable Change Lead session may accept this handoff',
      }
    }
  }
  if (!CHANGE_NAME.test(report.change)) {
    return { ok: false, code: 'change_invalid', reason: 'the handoff change name is invalid' }
  }
  const plan = PLAN_LANE_ID.exec(report.planKey)
  if (plan === null || plan[1] !== report.change) {
    return {
      ok: false,
      code: 'plan_invalid',
      reason: 'the handoff plan key does not name its change lane',
    }
  }
  if (report.laneId.trim() === '' || report.owner.trim() === '') {
    return {
      ok: false,
      code: 'report_invalid',
      reason: 'the handoff needs a lane and owner identity',
    }
  }
  if (report.owner === input.leadSessionId) {
    return {
      ok: false,
      code: 'not_worker_handoff',
      reason: 'the accountable lead cannot hand off its own write',
    }
  }
  if (input.leadSessionId.trim() === '') {
    return {
      ok: false,
      code: 'lead_missing',
      reason: 'the handoff needs its authorized lead session',
    }
  }
  if (report.relinquished !== true) {
    return {
      ok: false,
      code: 'worker_not_relinquished',
      reason: 'the writing worker has not relinquished its write access',
    }
  }
  const laneKey =
    report.childId === undefined ? report.planKey : childHandoffKey(report.planKey, report.childId)
  if (laneKey === undefined) {
    return { ok: false, code: 'child_invalid', reason: 'the execution child identity is not valid' }
  }
  let worktree: string
  try {
    worktree = await realpath(report.worktree)
  } catch {
    return { ok: false, code: 'worktree_missing', reason: 'the handoff worktree does not exist' }
  }
  const sibling = await linkedWorktreeRoot(workspace, worktree)
  if ('reason' in sibling) {
    return { ok: false, code: 'worktree_not_sibling', reason: sibling.reason }
  }
  const conflict = liveOwnerConflictForReport(input.liveOwners ?? [], report, worktree, laneKey)
  if (conflict !== undefined) return { ok: false, code: 'live_owner', reason: conflict }
  const implementation = await resolveCommit(
    worktree,
    report.implementationRevision,
    runGit,
    signal,
  )
  const head = await resolveCommit(worktree, 'HEAD', runGit, signal)
  if (implementation === undefined || head === undefined || head !== implementation) {
    return {
      ok: false,
      code: 'revision_mismatch',
      reason: 'the handoff checkout is not at the reported implementation revision',
    }
  }
  const branchHead = await resolveCommit(worktree, report.branch, runGit, signal)
  if (branchHead === undefined || branchHead !== implementation) {
    return {
      ok: false,
      code: 'branch_mismatch',
      reason: 'the handoff branch does not resolve to the implementation revision',
    }
  }
  const base = await resolveCommit(worktree, report.baseRevision, runGit, signal)
  if (base === undefined) {
    return {
      ok: false,
      code: 'base_mismatch',
      reason: 'the handoff base revision cannot be resolved',
    }
  }
  const descendant = await isAncestor(worktree, base, implementation, runGit, signal)
  if (descendant !== true) {
    return {
      ok: false,
      code: 'base_mismatch',
      reason: 'the implementation revision does not descend from the base revision',
    }
  }
  const changes = await treeChanges(worktree, base, implementation, runGit, signal)
  if (changes === undefined) {
    return {
      ok: false,
      code: 'diff_unavailable',
      reason: 'the handoff revision diff cannot be read',
    }
  }
  const actualPaths = changes
    .map((entry) => entry.path)
    .filter((path) => !ignoredForDigest(path))
    .sort()
  const reportedPaths = report.changedPaths.map((path) => path.replaceAll('\\', '/')).sort()
  if (!sameIdSet(actualPaths, reportedPaths) || actualPaths.length !== reportedPaths.length) {
    return {
      ok: false,
      code: 'changed_paths_mismatch',
      reason: 'the reported changed paths do not match the committed handoff diff',
    }
  }
  if (actualPaths.length === 0) {
    return {
      ok: false,
      code: 'no_implementation_change',
      reason: 'the handoff carries no committed implementation change',
    }
  }
  if (actualPaths.some((path) => path.startsWith(`openspec/changes/${report.change}/tasks.md`))) {
    return {
      ok: false,
      code: 'worker_ticked_tasks',
      reason: 'the worker handoff modified tasks.md; only the lead ticks tasks',
    }
  }
  const dirty = await dirtyWorktreePaths(worktree, runGit, signal)
  if (dirty === undefined) {
    return {
      ok: false,
      code: 'worktree_unverifiable',
      reason: 'the handoff checkout state cannot be read',
    }
  }
  if (dirty.length > 0) {
    return {
      ok: false,
      code: 'dirty_worktree',
      reason: `unrelated uncommitted content is present: ${dirty.slice(0, 3).join(', ')}`,
    }
  }
  const markdown = await readPlan(worktree, report.change)
  if (markdown === undefined) {
    return {
      ok: false,
      code: 'plan_missing',
      reason: `change "${report.change}" has no readable tasks.md in the handoff checkout`,
    }
  }
  const shapeDigest = planShapeDigest(markdown)
  const currentMarkdown = await readPlan(workspace, report.change)
  if (currentMarkdown !== undefined && planShapeDigest(currentMarkdown) !== shapeDigest) {
    return {
      ok: false,
      code: 'plan_conflict',
      reason: 'the handoff plan shape differs from the workspace plan',
    }
  }
  let verifiedBase: string | undefined
  try {
    const mergeBase = await runGit(['merge-base', 'HEAD', implementation], workspace, signal)
    verifiedBase = mergeBase.toString('utf8').trim()
  } catch {
    verifiedBase = undefined
  }
  if (verifiedBase === undefined || verifiedBase === '') {
    return {
      ok: false,
      code: 'base_mismatch',
      reason: 'the verified branch point of the handoff implementation cannot be determined',
    }
  }
  if (verifiedBase !== base) {
    return {
      ok: false,
      code: 'base_mismatch',
      reason: 'the reported base revision is not the verified branch point of the implementation',
    }
  }
  const tickDigest = taskTickDigest(markdown)
  const sectionInfo = sectionForPlanKey(markdown, report.planKey)
  if (sectionInfo === undefined) {
    return {
      ok: false,
      code: 'plan_lane_missing',
      reason: `plan lane "${report.planKey}" does not resolve in the handoff checkout`,
    }
  }
  if (
    report.planFingerprint !== undefined &&
    report.planFingerprint !== laneFingerprint(report.change, sectionInfo.lane)
  ) {
    return {
      ok: false,
      code: 'plan_conflict',
      reason: 'the handoff heading fingerprint does not match the current plan',
    }
  }
  if (report.sectionKey !== undefined && report.sectionKey !== sectionInfo.section.key) {
    return {
      ok: false,
      code: 'plan_conflict',
      reason: 'the handoff section identity does not match the plan lane',
    }
  }
  const pathViolation = validateHandoffPaths({
    change: report.change,
    markdown,
    sectionKey: sectionInfo.section.key,
    paths: actualPaths,
  })
  if (pathViolation !== undefined) {
    return { ok: false, code: pathViolation.code, reason: pathViolation.reason }
  }
  if (!Array.isArray(report.checks) || report.checks.length === 0) {
    return {
      ok: false,
      code: 'checks_missing',
      reason: 'the handoff has no targeted verification checks for the handed-off revision',
    }
  }
  if (
    report.checks.some(
      (check) =>
        typeof check.command !== 'string' || check.command.trim() === '' || check.passed !== true,
    )
  ) {
    return {
      ok: false,
      code: 'checks_failed',
      reason: 'the handoff verification checks did not pass for the handed-off revision',
    }
  }
  if (
    report.checks.some(
      (check) => typeof check.revision !== 'string' || check.revision.trim() === '',
    )
  ) {
    return {
      ok: false,
      code: 'checks_missing_revision',
      reason: 'the handoff checks are not bound to a verified implementation revision',
    }
  }
  for (const check of report.checks) {
    const checkRevision = await resolveCommit(worktree, check.revision ?? '', runGit, signal)
    if (checkRevision !== implementation) {
      return {
        ok: false,
        code: 'checks_stale_revision',
        reason: 'a handoff check was verified against another revision than the implementation',
      }
    }
  }
  if (report.checks.some((check) => check.observedByHost !== true)) {
    return {
      ok: false,
      code: 'checks_unverified',
      reason:
        'the handoff verification checks are executor claims without a Host observation at the handed-off revision',
    }
  }
  if (!Array.isArray(report.completedTaskIds) || report.completedTaskIds.length === 0) {
    return { ok: false, code: 'no_completed_tasks', reason: 'the handoff names no completed tasks' }
  }
  if (new Set(report.completedTaskIds).size !== report.completedTaskIds.length) {
    return {
      ok: false,
      code: 'task_duplicate',
      reason: 'the handoff repeats a completed task identity',
    }
  }
  const tasks = numberedTasks(markdown)
  for (const taskId of report.completedTaskIds) {
    const task = tasks.find((entry) => entry.id === taskId)
    if (task === undefined) {
      return {
        ok: false,
        code: 'task_missing',
        reason: `task "${taskId}" is not present in the handoff plan`,
      }
    }
    if (!sectionInfo.section.tasks.some((entry) => entry.id === taskId)) {
      return {
        ok: false,
        code: 'task_not_in_lane',
        reason: `task "${taskId}" does not belong to plan lane "${report.planKey}"`,
      }
    }
    if (task.checked) {
      return {
        ok: false,
        code: 'task_already_checked',
        reason: `task "${task.number} ${task.text}" is already checked in the worker checkout`,
      }
    }
  }
  const handoffId = `handoff-${randomUUID()}`
  const now = input.now ?? Date.now()
  const callId = `lead-handoff:${handoffId}`
  const reserved = await reserveLaneRoot(workspace, {
    root: sibling.root,
    callId,
    laneKey,
    session: input.leadSessionId,
  }).catch(() => ({ ok: false as const, reason: 'the lane root store is unavailable' }))
  if (!reserved.ok) {
    return { ok: false, code: 'exclusive_root_conflict', reason: reserved.reason }
  }
  try {
    const result = await withHandoffStoreLock(workspace, async () => {
      const read = await readHandoffStore(workspace)
      if (!read.ok) return { ok: false as const, code: 'store_unreadable', reason: read.reason }
      const active = Object.values(read.store.handoffs).filter((entry) => entry.status === 'active')
      for (const existing of active) {
        if (foldPath(existing.worktree) === foldPath(worktree)) {
          return {
            ok: false as const,
            code: 'handoff_conflict',
            reason: `the sibling already has an active handoff "${existing.handoffId}"`,
          }
        }
        if (existing.change === report.change && existing.planShapeDigest !== shapeDigest) {
          return {
            ok: false as const,
            code: 'plan_conflict',
            reason: 'the sibling plan conflicts with another active handoff for this change',
          }
        }
        if (existing.change === report.change && existing.laneKey === laneKey) {
          return {
            ok: false as const,
            code: 'handoff_conflict',
            reason: `the lane "${laneKey}" already has an active handoff`,
          }
        }
      }
      const record: SiblingHandoffRecord = {
        handoffId,
        change: report.change,
        planKey: report.planKey,
        laneId: report.laneId,
        ...(report.childId === undefined ? {} : { childId: report.childId }),
        laneKey,
        sectionKey: report.sectionKey ?? sectionInfo.section.key,
        owner: report.owner,
        leadSessionId: input.leadSessionId,
        ...(input.changeLead === undefined
          ? {}
          : {
              leadAssignmentId: input.changeLead.assignment.assignmentId,
              leadGeneration: input.changeLead.assignment.generation,
            }),
        worktree,
        canonicalRoot: sibling.root,
        branch: report.branch,
        baseRevision: base,
        implementationRevision: implementation,
        completedTaskIds: [...report.completedTaskIds],
        planShapeDigest: shapeDigest,
        tickDigest,
        changedPaths: actualPaths,
        checks: report.checks.map((check) => ({
          command: check.command,
          passed: check.passed,
          ...(check.result === undefined ? {} : { result: check.result }),
          revision: implementation,
          observedByHost: true,
        })),
        status: 'active',
        createdAt: now,
        updatedAt: now,
      }
      await writeHandoffStore(workspace, {
        ...read.store,
        handoffs: { ...read.store.handoffs, [handoffId]: record },
      })
      return { ok: true as const, handoff: record }
    })
    if (!result.ok) {
      await releaseLaneRoot(workspace, callId, input.leadSessionId).catch(() => undefined)
    }
    return result
  } catch (error) {
    await releaseLaneRoot(workspace, callId, input.leadSessionId).catch(() => undefined)
    return {
      ok: false,
      code: 'store_unreadable',
      reason: error instanceof Error ? error.message : String(error),
    }
  }
}

export interface LeadTickInput {
  readonly workspace: string
  readonly handoffId: string
  readonly leadSessionId: string
  readonly changeLead?: ChangeLeadBinding
  readonly taskIds?: readonly string[]
  readonly liveOwners?: readonly HandoffLiveOwner[]
  readonly runGit?: GitRunner
  readonly signal?: AbortSignal
  readonly now?: number
}

export type LeadTickResult =
  | {
      readonly ok: true
      readonly revision: string
      readonly taskIds: readonly string[]
      readonly handoff: SiblingHandoffRecord
    }
  | { readonly ok: false; readonly code: string; readonly reason: string }

/**
 * Apply the lead's checkbox ticks in the exclusively handed-off sibling. Writes
 * for one change serialize across worktrees; only the recorded lead session
 * may tick, and only the handoff's completed tasks.
 */
export async function applyLeadTick(input: LeadTickInput): Promise<LeadTickResult> {
  if (input.changeLead !== undefined) {
    const liveBinding = await liveChangeLeadBinding(input.workspace, input.changeLead)
    if (!liveBinding.ok) return { ok: false, code: liveBinding.code, reason: liveBinding.reason }
    input = { ...input, changeLead: liveBinding.binding }
  }
  const runGit = input.runGit ?? defaultGit
  const signal = input.signal
  if (input.changeLead !== undefined) {
    const assignment = input.changeLead.assignment
    const refusal = changeLeadRefusal(input.changeLead, {
      change: assignment.change,
      workspace: input.workspace,
      operation: 'task_tick',
    })
    if (refusal !== undefined) return { ok: false, code: refusal.code, reason: refusal.reason }
    if (
      assignment.leadSessionId !== undefined &&
      assignment.leadSessionId !== input.leadSessionId
    ) {
      return {
        ok: false,
        code: 'not_change_lead',
        reason: 'only the accountable Change Lead session may tick tasks',
      }
    }
  }
  try {
    return await withHandoffStoreLock(input.workspace, async (): Promise<LeadTickResult> => {
      const read = await readHandoffStore(input.workspace)
      if (!read.ok) return { ok: false, code: 'store_unreadable', reason: read.reason }
      let record = read.store.handoffs[input.handoffId]
      if (record === undefined) {
        return {
          ok: false,
          code: 'handoff_missing',
          reason: `handoff "${input.handoffId}" is not recorded`,
        }
      }
      if (record.status !== 'active') {
        return {
          ok: false,
          code: 'handoff_released',
          reason: 'the sibling handoff has been released',
        }
      }
      const adopted = await adoptHandoffRecord({
        workspace: input.workspace,
        record,
        leadSessionId: input.leadSessionId,
        ...(input.changeLead === undefined ? {} : { changeLead: input.changeLead }),
      })
      if (!adopted.ok) return adopted
      if (adopted.changed) {
        const latest = await readHandoffStore(input.workspace)
        if (!latest.ok) {
          return { ok: false, code: 'store_unreadable', reason: latest.reason }
        }
        record = adopted.record
        await writeHandoffStore(input.workspace, {
          ...latest.store,
          handoffs: { ...latest.store.handoffs, [record.handoffId]: record },
        })
      }
      const conflict = liveOwnerConflict(input.liveOwners ?? [], record)
      if (conflict !== undefined) return { ok: false, code: 'live_owner', reason: conflict }
      const worktree = record.worktree
      const head = await resolveCommit(worktree, 'HEAD', runGit, signal)
      if (head === undefined) {
        return {
          ok: false,
          code: 'worktree_invalid',
          reason: 'the handed-off worktree revision cannot be read',
        }
      }
      const requested = input.taskIds ?? record.completedTaskIds
      if (requested.length === 0 || new Set(requested).size !== requested.length) {
        return {
          ok: false,
          code: 'task_invalid',
          reason: 'the tick request must name distinct completed tasks',
        }
      }
      for (const taskId of requested) {
        if (!record.completedTaskIds.includes(taskId)) {
          return {
            ok: false,
            code: 'task_not_authorized',
            reason: `task "${taskId}" was not completed by this handoff`,
          }
        }
      }
      if (record.tickRevision !== undefined && head === record.tickRevision) {
        const already = record.checkedTaskIds ?? []
        if (requested.every((id) => already.includes(id))) {
          return { ok: true, revision: head, taskIds: [...requested], handoff: record }
        }
      }
      if (head !== record.implementationRevision) {
        return {
          ok: false,
          code: 'revision_changed',
          reason: 'the sibling revision moved before the lead tick',
        }
      }
      const dirty = await dirtyWorktreePaths(worktree, runGit, signal)
      if (dirty === undefined) {
        return {
          ok: false,
          code: 'worktree_unverifiable',
          reason: 'the sibling worktree state cannot be read',
        }
      }
      if (dirty.length > 0) {
        return {
          ok: false,
          code: 'dirty_worktree',
          reason: `unrelated uncommitted content is present: ${dirty.slice(0, 3).join(', ')}`,
        }
      }
      const planPath = `openspec/changes/${record.change}/tasks.md`
      const original = await readFile(join(worktree, ...planPath.split('/')), 'utf8').catch(
        () => undefined,
      )
      if (original === undefined) {
        return {
          ok: false,
          code: 'plan_missing',
          reason: `change "${record.change}" has no readable tasks.md in the sibling`,
        }
      }
      if (planShapeDigest(original) !== record.planShapeDigest) {
        return {
          ok: false,
          code: 'plan_conflict',
          reason: 'the sibling plan changed since the handoff',
        }
      }
      const pathViolation = validateHandoffPaths({
        change: record.change,
        markdown: original,
        sectionKey: record.sectionKey,
        paths: record.changedPaths,
      })
      if (pathViolation !== undefined) {
        return { ok: false, code: pathViolation.code, reason: pathViolation.reason }
      }
      if (!Array.isArray(record.checks) || record.checks.length === 0) {
        return {
          ok: false,
          code: 'checks_missing',
          reason: 'the handoff has no Host-verified checks for the handed-off revision',
        }
      }
      if (
        record.checks.some(
          (check) =>
            check.passed !== true ||
            check.observedByHost !== true ||
            typeof check.command !== 'string' ||
            check.command.trim() === '' ||
            check.revision !== record.implementationRevision,
        )
      ) {
        return {
          ok: false,
          code: 'checks_failed',
          reason: 'the handoff checks are not verified successes for the handed-off revision',
        }
      }
      const lines = original.split(/\r?\n/u)
      const tasks = numberedTasks(original)
      for (const taskId of requested) {
        const task = tasks.find((entry) => entry.id === taskId)
        if (task === undefined) {
          return {
            ok: false,
            code: 'task_missing',
            reason: `task "${taskId}" is not present in the sibling plan`,
          }
        }
        if (task.checked) {
          return {
            ok: false,
            code: 'already_checked',
            reason: `task "${task.number} ${task.text}" is already checked in the sibling`,
          }
        }
        let found = -1
        for (let index = 0; index < lines.length; index += 1) {
          const line = lines[index] ?? ''
          const match = /^(\s*-\s*)\[ \]\s+(\d+(?:\.\d+)*)\s+(\S.*?)\s*$/u.exec(line)
          if (match === null) continue
          if (match[3] !== task.text) continue
          found = index
          break
        }
        if (found === -1) {
          return {
            ok: false,
            code: 'task_missing',
            reason: `task "${taskId}" could not be located for ticking`,
          }
        }
        const line = lines[found] as string
        lines[found] = line.replace(/^(\s*-\s*)\[ \]/u, '$1[x]')
      }
      const updated = lines.join(original.includes('\r\n') ? '\r\n' : '\n')
      if (planShapeDigest(updated) !== record.planShapeDigest) {
        return {
          ok: false,
          code: 'plan_conflict',
          reason: 'the tick edit changed more than task checkboxes',
        }
      }
      const target = join(worktree, ...planPath.split('/'))
      const temporary = `${target}.${String(process.pid)}-${String(Date.now())}.tmp`
      try {
        await mkdir(dirname(target), { recursive: true })
        await writeFile(temporary, updated, 'utf8')
        await rename(temporary, target)
      } catch (error) {
        await unlink(temporary).catch(() => undefined)
        return {
          ok: false,
          code: 'write_failed',
          reason: error instanceof Error ? error.message : String(error),
        }
      }
      try {
        await runGit(['add', '--', planPath], worktree, signal)
        await runGit(
          [
            '-c',
            'user.name=dsh-workflows',
            '-c',
            'user.email=workflows@localhost',
            'commit',
            '-m',
            `workflows: lead tick for ${record.change}`,
            '--',
            planPath,
          ],
          worktree,
          signal,
        )
      } catch (error) {
        await writeFile(target, original, 'utf8').catch(() => undefined)
        await runGit(['reset', '-q', '--', planPath], worktree, signal).catch(() => undefined)
        return {
          ok: false,
          code: 'tick_commit_failed',
          reason: error instanceof Error ? error.message : String(error),
        }
      }
      const revision = await resolveCommit(worktree, 'HEAD', runGit, signal)
      if (revision === undefined) {
        return {
          ok: false,
          code: 'tick_commit_failed',
          reason: 'the lead tick revision cannot be resolved',
        }
      }
      const checked = [...new Set([...(record.checkedTaskIds ?? []), ...requested])]
      const nextRecord: SiblingHandoffRecord = {
        ...record,
        tickRevision: revision,
        checkedTaskIds: checked,
        updatedAt: input.now ?? Date.now(),
      }
      const latest = await readHandoffStore(input.workspace)
      if (!latest.ok) {
        return { ok: false, code: 'store_unreadable', reason: latest.reason }
      }
      await writeHandoffStore(input.workspace, {
        ...latest.store,
        handoffs: { ...latest.store.handoffs, [record.handoffId]: nextRecord },
      })
      return { ok: true, revision, taskIds: [...requested], handoff: nextRecord }
    })
  } catch (error) {
    return {
      ok: false,
      code: 'store_unreadable',
      reason: error instanceof Error ? error.message : 'the shared handoff store is unavailable',
    }
  }
}

export interface ReleaseSiblingHandoffInput {
  readonly workspace: string
  readonly handoffId: string
  readonly leadSessionId: string
  readonly changeLead?: ChangeLeadBinding
  readonly now?: number
}

export async function releaseSiblingHandoff(
  input: ReleaseSiblingHandoffInput,
): Promise<
  | { readonly ok: true; readonly handoff: SiblingHandoffRecord }
  | { readonly ok: false; readonly code: string; readonly reason: string }
> {
  if (input.changeLead !== undefined) {
    const liveBinding = await liveChangeLeadBinding(input.workspace, input.changeLead)
    if (!liveBinding.ok) return { ok: false, code: liveBinding.code, reason: liveBinding.reason }
    input = { ...input, changeLead: liveBinding.binding }
  }
  if (input.changeLead !== undefined) {
    const refusal = changeLeadRefusal(input.changeLead, {
      change: input.changeLead.assignment.change,
      workspace: input.workspace,
      operation: 'handoff',
    })
    if (refusal !== undefined) return { ok: false, code: refusal.code, reason: refusal.reason }
  }
  try {
    const result = await withHandoffStoreLock(
      input.workspace,
      async (): Promise<
        | { readonly ok: true; readonly handoff: SiblingHandoffRecord }
        | { readonly ok: false; readonly code: string; readonly reason: string }
      > => {
        const read = await readHandoffStore(input.workspace)
        if (!read.ok) return { ok: false, code: 'store_unreadable', reason: read.reason }
        let record = read.store.handoffs[input.handoffId]
        if (record === undefined)
          return { ok: false, code: 'handoff_missing', reason: 'the handoff is not recorded' }
        if (record.status === 'released' && record.leadSessionId !== input.leadSessionId) {
          return {
            ok: false,
            code: 'not_lead',
            reason: 'only the accepting lead may use this handoff',
          }
        }
        const adopted = await adoptHandoffRecord({
          workspace: input.workspace,
          record,
          leadSessionId: input.leadSessionId,
          ...(input.changeLead === undefined ? {} : { changeLead: input.changeLead }),
        })
        if (!adopted.ok) return adopted
        if (adopted.changed) {
          record = adopted.record
          await writeHandoffStore(input.workspace, {
            ...read.store,
            handoffs: { ...read.store.handoffs, [record.handoffId]: record },
          })
        }
        if (record.status === 'released') return { ok: true, handoff: record }
        const next: SiblingHandoffRecord = {
          ...record,
          status: 'released',
          releasedAt: input.now ?? Date.now(),
          updatedAt: input.now ?? Date.now(),
        }
        await writeHandoffStore(input.workspace, {
          ...read.store,
          handoffs: { ...read.store.handoffs, [record.handoffId]: next },
        })
        return { ok: true, handoff: next }
      },
    )
    if (result.ok && result.handoff.status === 'released') {
      await releaseLaneRoot(
        input.workspace,
        `lead-handoff:${result.handoff.handoffId}`,
        input.leadSessionId,
      ).catch(() => undefined)
    }
    return result
  } catch (error) {
    return {
      ok: false,
      code: 'store_unreadable',
      reason: error instanceof Error ? error.message : 'the shared handoff store is unavailable',
    }
  }
}

export interface HandoffReviewUnit {
  readonly change: string
  readonly definitionId: string
  readonly unitKey: string
  readonly sectionKey: string
  readonly selector: string
  readonly covered: readonly string[]
  readonly command: string
  readonly reviewWorkspace: string
  readonly handoffIds: readonly string[]
  readonly tickRevisions: readonly string[]
}

export interface ResolveHandoffReviewInput {
  readonly workspace: string
  readonly handoffIds: readonly string[]
  readonly leadSessionId: string
  readonly definition: Definition
  readonly change: string
  readonly changeLead?: ChangeLeadBinding
  /** The one verified checkout containing every reconciled child subset. */
  readonly reviewWorkspace?: string
  readonly liveOwners?: readonly HandoffLiveOwner[]
  readonly runGit?: GitRunner
  readonly signal?: AbortSignal
}

export type ResolveHandoffReviewResult =
  | { readonly ok: true; readonly unit: HandoffReviewUnit }
  | { readonly ok: false; readonly code: string; readonly reason: string }

/**
 * Validate the handed-off sibling(s) as the review input: local lead ticks,
 * unchanged plan text, present implementation revisions, exclusive ownership
 * and — for multiple children of one section — one reconciled review checkout
 * and one current section unit.
 */
export async function resolveHandoffReviewUnit(
  input: ResolveHandoffReviewInput,
): Promise<ResolveHandoffReviewResult> {
  if (input.changeLead !== undefined) {
    const liveBinding = await liveChangeLeadBinding(input.workspace, input.changeLead)
    if (!liveBinding.ok) return { ok: false, code: liveBinding.code, reason: liveBinding.reason }
    input = { ...input, changeLead: liveBinding.binding }
  }
  const runGit = input.runGit ?? defaultGit
  const signal = input.signal
  if (input.changeLead !== undefined) {
    const refusal = changeLeadRefusal(input.changeLead, {
      change: input.change,
      workspace: input.workspace,
      operation: 'review_request',
    })
    if (refusal !== undefined) return { ok: false, code: refusal.code, reason: refusal.reason }
  }
  if (input.handoffIds.length === 0 || new Set(input.handoffIds).size !== input.handoffIds.length) {
    return {
      ok: false,
      code: 'handoff_invalid',
      reason: 'the review submission needs distinct handoff identities',
    }
  }
  let read: Awaited<ReturnType<typeof readHandoffStore>>
  try {
    read = await withHandoffStoreLock(input.workspace, () => readHandoffStore(input.workspace))
  } catch (error) {
    return {
      ok: false,
      code: 'store_unreadable',
      reason: error instanceof Error ? error.message : 'the shared handoff store is unavailable',
    }
  }
  if (!read.ok) return { ok: false, code: 'store_unreadable', reason: read.reason }
  let reservedOwners: HandoffLiveOwner[]
  try {
    const reservations = await laneRootReservations(input.workspace)
    const handoffCalls = new Set(
      Object.values(read.store.handoffs).map((entry) => `lead-handoff:${entry.handoffId}`),
    )
    reservedOwners = reservations
      .filter((entry) => !handoffCalls.has(entry.callId))
      .map((entry) => ({
        root: entry.root,
        laneKey: entry.laneKey,
        owner: entry.session,
        ...(entry.child === undefined ? {} : { childId: entry.child }),
      }))
  } catch {
    return {
      ok: false,
      code: 'worktree_invalid',
      reason: 'the lane-root reservation store cannot be verified',
    }
  }
  const liveOwners: readonly HandoffLiveOwner[] = [...(input.liveOwners ?? []), ...reservedOwners]
  const records: SiblingHandoffRecord[] = []
  for (const handoffId of input.handoffIds) {
    const record = read.store.handoffs[handoffId]
    if (record === undefined) {
      return {
        ok: false,
        code: 'handoff_missing',
        reason: `handoff "${handoffId}" is not recorded`,
      }
    }
    if (record.change !== input.change) {
      return {
        ok: false,
        code: 'change_mismatch',
        reason: `handoff "${handoffId}" belongs to another change`,
      }
    }
    if (input.changeLead !== undefined) {
      const assignment = input.changeLead.assignment
      if (assignment.leadSessionId !== input.leadSessionId) {
        return {
          ok: false,
          code: 'not_change_lead',
          reason: `handoff "${handoffId}" can be reviewed only by the current accountable lead session`,
        }
      }
      if (
        record.leadAssignmentId !== undefined &&
        record.leadAssignmentId !== assignment.assignmentId
      ) {
        return {
          ok: false,
          code: 'not_lead',
          reason: `handoff "${handoffId}" belongs to another Change Lead assignment`,
        }
      }
      if (record.leadGeneration !== undefined && assignment.generation < record.leadGeneration) {
        return {
          ok: false,
          code: 'not_lead',
          reason: `handoff "${handoffId}" belongs to a newer Change Lead generation`,
        }
      }
    }
    if (record.leadSessionId !== input.leadSessionId) {
      const assignment = input.changeLead?.assignment
      const inherited =
        assignment !== undefined &&
        assignment.leadSessionId === input.leadSessionId &&
        (record.leadAssignmentId === undefined ||
          record.leadAssignmentId === assignment.assignmentId) &&
        (record.leadGeneration === undefined || assignment.generation >= record.leadGeneration)
      if (!inherited) {
        return {
          ok: false,
          code: 'not_lead',
          reason: `handoff "${handoffId}" belongs to another lead session`,
        }
      }
    }
    if (record.status !== 'active') {
      return {
        ok: false,
        code: 'handoff_released',
        reason: `handoff "${handoffId}" has been released`,
      }
    }
    for (const owner of liveOwners) {
      const conflict =
        (owner.root !== undefined && foldPath(owner.root) === foldPath(record.worktree)) ||
        (owner.laneKey !== undefined && owner.laneKey === record.laneKey) ||
        (owner.laneId !== undefined && owner.laneId === record.laneId) ||
        (owner.childId !== undefined &&
          record.childId !== undefined &&
          owner.childId === record.childId)
      if (conflict) {
        return {
          ok: false,
          code: 'live_owner',
          reason: `handoff "${handoffId}" still has a live writer`,
        }
      }
    }
    records.push(record)
  }
  const sectionKeys = new Set(records.map((entry) => entry.sectionKey))
  if (sectionKeys.size !== 1) {
    return {
      ok: false,
      code: 'mixed_sections',
      reason: 'one review submission cannot mix different plan sections',
    }
  }
  const sectionKey = [...sectionKeys][0] as string
  const activeForSection = Object.values(read.store.handoffs).filter(
    (entry) =>
      entry.change === input.change && entry.status === 'active' && entry.sectionKey === sectionKey,
  )
  for (const sibling of activeForSection) {
    if (!input.handoffIds.includes(sibling.handoffId)) {
      return {
        ok: false,
        code: 'reconciliation_required',
        reason: `active child handoff "${sibling.handoffId}" for section "${sectionKey}" must be reconciled in the same verified checkout`,
      }
    }
  }
  const step = input.definition.steps.find((entry) => entry.executor === 'review')
  if (step === undefined || step.review === undefined) {
    return {
      ok: false,
      code: 'definition_invalid',
      reason: `definition "${input.definition.id}" has no review step`,
    }
  }
  if (step.review.scope !== 'task') {
    return {
      ok: false,
      code: 'definition_invalid',
      reason:
        'a sibling handoff review resolves the task-review section unit, not a whole-scope review',
    }
  }
  const reviewWorkspaceInput = input.reviewWorkspace ?? records[0]?.worktree
  if (reviewWorkspaceInput === undefined) {
    return { ok: false, code: 'worktree_invalid', reason: 'the review checkout cannot be resolved' }
  }
  let reviewWorkspace: string
  try {
    reviewWorkspace = await realpath(reviewWorkspaceInput)
  } catch {
    return { ok: false, code: 'worktree_invalid', reason: 'the review checkout does not exist' }
  }
  if (records.length === 1 && foldPath(reviewWorkspace) !== foldPath(records[0]?.worktree ?? '')) {
    return {
      ok: false,
      code: 'worktree_mismatch',
      reason: 'a single-handoff review must run in its handed-off sibling',
    }
  }
  const root = await repositoryRootStrict(reviewWorkspace, runGit, signal)
  if (root === undefined || foldPath(root) !== foldPath(reviewWorkspace)) {
    return {
      ok: false,
      code: 'worktree_invalid',
      reason: 'the review workspace is not a verified repository root',
    }
  }
  // A reconciled checkout must belong to the same repository as the lead.
  try {
    const leadRoot = await laneRootStoreRoot(input.workspace)
    const reviewRoot = await laneRootStoreRoot(reviewWorkspace)
    if (foldPath(leadRoot) !== foldPath(reviewRoot)) {
      return {
        ok: false,
        code: 'worktree_mismatch',
        reason: 'the review workspace belongs to another repository',
      }
    }
  } catch {
    return {
      ok: false,
      code: 'worktree_invalid',
      reason: 'the repository relationship cannot be verified',
    }
  }
  for (const owner of liveOwners) {
    if (owner.root !== undefined && foldPath(owner.root) === foldPath(reviewWorkspace)) {
      return {
        ok: false,
        code: 'live_owner',
        reason: `the review checkout "${reviewWorkspace}" still has a live writer`,
      }
    }
  }
  const markdown = await readPlan(reviewWorkspace, input.change)
  if (markdown === undefined) {
    return {
      ok: false,
      code: 'plan_missing',
      reason: `change "${input.change}" has no readable tasks.md in the review checkout`,
    }
  }
  const shapeDigest = planShapeDigest(markdown)
  for (const record of records) {
    if (record.planShapeDigest !== shapeDigest) {
      return {
        ok: false,
        code: 'plan_conflict',
        reason: `the review checkout plan conflicts with handoff "${record.handoffId}"`,
      }
    }
  }
  for (const record of Object.values(read.store.handoffs)) {
    if (
      record.change === input.change &&
      record.status === 'active' &&
      record.planShapeDigest !== shapeDigest
    ) {
      return {
        ok: false,
        code: 'plan_conflict',
        reason: `an active sibling handoff "${record.handoffId}" has a conflicting plan`,
      }
    }
  }
  const reviewHead = await resolveCommit(reviewWorkspace, 'HEAD', runGit, signal)
  if (reviewHead === undefined) {
    return {
      ok: false,
      code: 'worktree_invalid',
      reason: 'the review checkout revision cannot be read',
    }
  }
  const dirty = await dirtyWorktreePaths(reviewWorkspace, runGit, signal)
  if (dirty === undefined) {
    return {
      ok: false,
      code: 'worktree_unverifiable',
      reason: 'the review checkout state cannot be read',
    }
  }
  if (dirty.length > 0) {
    return {
      ok: false,
      code: 'dirty_worktree',
      reason: `unrelated uncommitted content is present: ${dirty.slice(0, 3).join(', ')}`,
    }
  }
  for (const record of records) {
    const implementation = await resolveCommit(
      reviewWorkspace,
      record.implementationRevision,
      runGit,
      signal,
    )
    if (implementation === undefined) {
      return {
        ok: false,
        code: 'revision_missing',
        reason: `implementation revision of handoff "${record.handoffId}" cannot be resolved`,
      }
    }
    const included = await isAncestor(reviewWorkspace, implementation, reviewHead, runGit, signal)
    if (included !== true) {
      return {
        ok: false,
        code: 'reconciliation_required',
        reason: `handoff "${record.handoffId}" implementation is not included in the review checkout`,
      }
    }
    const pathViolation = validateHandoffPaths({
      change: input.change,
      markdown,
      sectionKey: record.sectionKey,
      paths: record.changedPaths,
    })
    if (pathViolation !== undefined) {
      return { ok: false, code: pathViolation.code, reason: pathViolation.reason }
    }
    const content = await verifyHandoffContentPreserved(
      reviewWorkspace,
      record,
      reviewHead,
      runGit,
      signal,
    )
    if (!content.ok) {
      return { ok: false, code: 'revision_changed', reason: content.reason }
    }
  }
  const matchingSections = taskSections(markdown).filter((entry) => entry.key === sectionKey)
  if (matchingSections.length !== 1) {
    return {
      ok: false,
      code: 'plan_conflict',
      reason:
        matchingSections.length === 0
          ? `section "${sectionKey}" is no longer present in the review checkout`
          : `section "${sectionKey}" is no longer unique in the review checkout`,
    }
  }
  const section = matchingSections[0] as ReturnType<typeof taskSections>[number]
  const checkedIds = new Set(section.covered.map((task) => task.id))
  const expectedTicks = records.flatMap((record) => record.completedTaskIds)
  for (const taskId of expectedTicks) {
    if (!checkedIds.has(taskId)) {
      return {
        ok: false,
        code: 'missing_local_tick',
        reason: `task "${taskId}" is not checked in the review checkout; only the lead ticks the reviewed sibling`,
      }
    }
  }
  for (const record of records) {
    if (record.tickRevision === undefined || !TREE_OR_COMMIT.test(record.tickRevision)) {
      return {
        ok: false,
        code: 'missing_lead_tick',
        reason: `handoff "${record.handoffId}" has no confirmed lead tick revision`,
      }
    }
    if (
      !Array.isArray(record.checkedTaskIds) ||
      !record.completedTaskIds.every((taskId) => record.checkedTaskIds?.includes(taskId) === true)
    ) {
      return {
        ok: false,
        code: 'missing_lead_tick',
        reason: `handoff "${record.handoffId}" has checked tasks without a confirmed lead tick`,
      }
    }
    const tickCommit = await resolveCommit(reviewWorkspace, record.tickRevision, runGit, signal)
    if (
      tickCommit === undefined ||
      tickCommit !== record.tickRevision ||
      tickCommit === record.implementationRevision
    ) {
      return {
        ok: false,
        code: 'missing_lead_tick',
        reason: `handoff "${record.handoffId}" lead tick revision cannot be resolved`,
      }
    }
    const tickIncluded = await isAncestor(reviewWorkspace, tickCommit, reviewHead, runGit, signal)
    if (tickIncluded !== true) {
      return {
        ok: false,
        code: 'reconciliation_required',
        reason: `handoff "${record.handoffId}" lead tick revision is not included in the review checkout`,
      }
    }
    let tickPlan: string
    try {
      tickPlan = (
        await runGit(
          ['show', `${record.tickRevision}:openspec/changes/${input.change}/tasks.md`],
          reviewWorkspace,
          signal,
        )
      ).toString('utf8')
    } catch {
      return {
        ok: false,
        code: 'worktree_unverifiable',
        reason: `handoff "${record.handoffId}" lead tick revision plan cannot be read`,
      }
    }
    if (planShapeDigest(tickPlan) !== record.planShapeDigest) {
      return {
        ok: false,
        code: 'plan_conflict',
        reason: `handoff "${record.handoffId}" lead tick revision has a conflicting plan`,
      }
    }
    const tickTasks = numberedTasks(tickPlan)
    for (const taskId of record.completedTaskIds) {
      if (tickTasks.find((entry) => entry.id === taskId)?.checked !== true) {
        return {
          ok: false,
          code: 'missing_lead_tick',
          reason: `task "${taskId}" is not confirmed by the lead tick revision of handoff "${record.handoffId}"`,
        }
      }
    }
  }
  for (const scope of [...checkedIds]) {
    if (expectedTicks.includes(scope)) continue
    const approvalPath = `openspec/changes/${input.change}/reviews/${scope}.json`
    const approval = await readWorkspaceFile(reviewWorkspace, approvalPath, MAX_REVIEW_RECORD_BYTES)
    if (approval === undefined) {
      return {
        ok: false,
        code: 'missing_implementation_inputs',
        reason: `checked task "${scope}" in section "${sectionKey}" has neither a delivered child handoff nor a portable approval in this checkout`,
      }
    }
  }
  const recordId = sectionRecordId(section.key)
  const unitKey = `section:${recordId}`
  const selector = sectionSelector(section.key)
  const covered = section.covered.map((task) => task.id)
  const tickRevisions = records
    .map((record) => record.tickRevision)
    .filter((value): value is string => value !== undefined)
  return {
    ok: true,
    unit: {
      change: input.change,
      definitionId: input.definition.id,
      unitKey,
      sectionKey: section.key,
      selector,
      covered,
      command: reviewStartCommand(
        input.change,
        input.definition.id,
        `section: ${JSON.stringify(selector)}`,
      ),
      reviewWorkspace,
      handoffIds: [...input.handoffIds],
      tickRevisions,
    },
  }
}

/** Accept a verified worker handoff for the accountable physical lead session. */
export async function acceptChangeLeadHandoff(
  input: Omit<BeginSiblingHandoffInput, 'changeLead' | 'leadSessionId'> & {
    readonly changeLead: ChangeLeadBinding
  },
): Promise<SiblingHandoffResult> {
  const liveBinding = await liveChangeLeadBinding(input.workspace, input.changeLead)
  if (!liveBinding.ok) return { ok: false, code: liveBinding.code, reason: liveBinding.reason }
  input = { ...input, changeLead: liveBinding.binding }
  const leadSessionId = input.changeLead.assignment.leadSessionId
  if (leadSessionId === undefined) {
    return {
      ok: false,
      code: 'inactive_assignment',
      reason: 'the Change Lead has no active physical session to accept this handoff',
    }
  }
  return beginSiblingHandoff({
    ...input,
    leadSessionId,
    changeLead: input.changeLead,
  })
}

/** Apply lead-exclusive task ticks through the accountable Change Lead binding. */
export async function applyChangeLeadTick(
  input: Omit<LeadTickInput, 'changeLead' | 'leadSessionId'> & {
    readonly changeLead: ChangeLeadBinding
  },
): Promise<LeadTickResult> {
  const liveBinding = await liveChangeLeadBinding(input.workspace, input.changeLead)
  if (!liveBinding.ok) return { ok: false, code: liveBinding.code, reason: liveBinding.reason }
  input = { ...input, changeLead: liveBinding.binding }
  const leadSessionId = input.changeLead.assignment.leadSessionId
  if (leadSessionId === undefined) {
    return {
      ok: false,
      code: 'inactive_assignment',
      reason: 'the Change Lead has no active physical session to tick tasks',
    }
  }
  return applyLeadTick({
    ...input,
    leadSessionId,
    changeLead: input.changeLead,
  })
}

export interface AssembleChangeLeadLanesInput {
  readonly workspace: string
  readonly change: string
  readonly changeLead: ChangeLeadBinding
  readonly runGit?: GitRunner
  readonly signal?: AbortSignal
}

export type AssembleChangeLeadLanesResult =
  | {
      readonly ok: true
      readonly head: string
      readonly included: readonly {
        readonly handoffId: string
        readonly laneKey: string
        readonly revision: string
      }[]
    }
  | {
      readonly ok: false
      readonly code: string
      readonly reason: string
      readonly handoffId?: string
    }

/**
 * Assemble delivered sibling lane heads into the canonical change branch. A
 * merge conflict is aborted and returned to the accountable lead; delivered
 * lane heads are recorded for the existing readiness evaluator.
 */
export async function assembleChangeLeadLanes(
  input: AssembleChangeLeadLanesInput,
): Promise<AssembleChangeLeadLanesResult> {
  {
    const liveBinding = await liveChangeLeadBinding(input.workspace, input.changeLead)
    if (!liveBinding.ok) return { ok: false, code: liveBinding.code, reason: liveBinding.reason }
    input = { ...input, changeLead: liveBinding.binding }
  }
  const runGit = input.runGit ?? defaultGit
  const signal = input.signal
  const refusal = changeLeadRefusal(input.changeLead, {
    change: input.change,
    workspace: input.workspace,
    operation: 'handoff',
  })
  if (refusal !== undefined) return { ok: false, ...refusal }
  const assignment = input.changeLead.assignment
  const read = await readSiblingHandoffs(input.workspace, input.change)
  if (!read.ok) return { ok: false, code: 'store_unreadable', reason: read.reason }
  const handoffRecords = read.handoffs
  const delivered = await readLaneHandoffWithReservations(input.workspace, input.change)
  const assignmentByLane = new Map<string, string | undefined>()
  if (delivered.ok) {
    for (const delivery of delivered.deliveries) {
      assignmentByLane.set(delivery.lane, delivery.assignment)
    }
  }

  /**
   * Confirm that everything after the verified lead tick on the handoff branch
   * consists only of committed portable review approvals for this change.
   */
  async function verifiedApprovalBranchHead(input: {
    readonly workspace: string
    readonly change: string
    readonly from: string
    readonly to: string
    readonly runGit: GitRunner
    readonly signal?: AbortSignal
  }): Promise<string | undefined> {
    const ancestor = await isAncestor(
      input.workspace,
      input.from,
      input.to,
      input.runGit,
      input.signal,
    )
    if (ancestor !== true) return undefined
    let commits: string[]
    try {
      const raw = await input.runGit(
        ['rev-list', '--reverse', '--first-parent', `${input.from}..${input.to}`],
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
    if (commits.length === 0) return undefined
    const prefix = `openspec/changes/${input.change}/reviews/`
    for (const commit of commits) {
      let parents: string[]
      try {
        const raw = await input.runGit(
          ['rev-list', '--parents', '-n', '1', commit],
          input.workspace,
          input.signal,
        )
        parents = raw.toString('utf8').trim().split(/\s+/u).slice(1)
      } catch {
        return undefined
      }
      const parent = parents[0]
      if (parent === undefined || parents.length !== 1) return undefined
      let paths: string[]
      try {
        const raw = await input.runGit(
          ['diff', '--name-only', parent, commit],
          input.workspace,
          input.signal,
        )
        paths = raw
          .toString('utf8')
          .split(/\r?\n/u)
          .map((line) => line.trim())
          .filter((line) => line !== '')
      } catch {
        return undefined
      }
      if (
        paths.length === 0 ||
        paths.some((path) => !(path.startsWith(prefix) && path.endsWith('.json')))
      ) {
        return undefined
      }
      for (const path of paths) {
        const taskId = path.slice(prefix.length, -'.json'.length)
        let content: Buffer
        try {
          content = await input.runGit(['show', `${commit}:${path}`], input.workspace, input.signal)
        } catch {
          return undefined
        }
        let approval: unknown
        try {
          approval = JSON.parse(content.toString('utf8'))
        } catch {
          return undefined
        }
        if (
          !isRecord(approval) ||
          strictPortableApprovalError(approval) !== undefined ||
          approval.change !== input.change ||
          approval.scope !== 'task' ||
          approval.taskId !== taskId ||
          approval.verdict !== 'PASS'
        ) {
          return undefined
        }
        const recordRoots = [
          input.workspace,
          ...handoffRecords
            .filter((entry) => entry.change === input.change)
            .map((entry) => entry.worktree),
        ]
        let authoritative = false
        for (const root of recordRoots) {
          for (const rule of [...new Set([String(approval.rule), 'task-review'])]) {
            try {
              const local = JSON.parse(
                await readFile(
                  join(
                    root,
                    '.dsh',
                    'workflows',
                    'records',
                    rule,
                    input.change,
                    'tasks',
                    `${taskId}.json`,
                  ),
                  'utf8',
                ),
              ) as unknown
              if (
                isRecord(local) &&
                local.verdict === 'PASS' &&
                local.rule === approval.rule &&
                local.change === approval.change &&
                local.scope === 'task' &&
                local.taskId === approval.taskId &&
                local.digest === approval.digest &&
                (approval.worktreeDigest === undefined ||
                  local.worktreeDigest === approval.worktreeDigest)
              ) {
                authoritative = true
                break
              }
            } catch {
              // A missing or unreadable local record cannot authorize the commitment.
            }
          }
          if (authoritative) break
        }
        if (!authoritative) return undefined
      }
    }
    return input.to
  }
  const expectedRef = `refs/heads/${input.changeLead.assignment.branch.replace(/^refs\/heads\//u, '')}`
  let symbolic: string | undefined
  try {
    symbolic = (await runGit(['symbolic-ref', '-q', 'HEAD'], input.workspace, signal))
      .toString('utf8')
      .trim()
  } catch (error) {
    if (signal?.aborted === true) throw error
    symbolic = undefined
  }
  const checkoutHead = await resolveCommit(input.workspace, 'HEAD', runGit, signal)
  const assignmentHead = await resolveCommit(
    input.workspace,
    input.changeLead.assignment.branch,
    runGit,
    signal,
  )
  if (symbolic !== expectedRef || checkoutHead === undefined || assignmentHead !== checkoutHead) {
    return {
      ok: false,
      code: 'worktree_mismatch',
      reason: `the canonical checkout is not on change branch "${input.changeLead.assignment.branch}"; assembly runs nothing`,
    }
  }
  const unmerged = await runGit(
    ['diff', '--name-only', '--diff-filter=U'],
    input.workspace,
    signal,
  ).catch(() => undefined)
  if (unmerged === undefined) {
    return {
      ok: false,
      code: 'worktree_unverifiable',
      reason: 'the canonical checkout index state cannot be read',
    }
  }
  if (unmerged.toString('utf8').trim() !== '') {
    return {
      ok: false,
      code: 'MERGE_IN_PROGRESS',
      reason:
        'the canonical checkout has unresolved merge entries; complete or abort that merge before assembly',
    }
  }
  const readMergeHead = async (): Promise<
    { readonly readable: true; readonly head?: string } | { readonly readable: false }
  > => {
    try {
      const raw = (
        await runGit(['rev-parse', '--verify', '--quiet', 'MERGE_HEAD'], input.workspace, signal)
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
  const pendingBefore = await readMergeHead()
  if (!pendingBefore.readable) {
    return {
      ok: false,
      code: 'worktree_unverifiable',
      reason: 'the canonical checkout merge state cannot be read',
    }
  }
  if (pendingBefore.head !== undefined) {
    return {
      ok: false,
      code: 'MERGE_IN_PROGRESS',
      reason:
        'the canonical checkout already has an unfinished merge; the pre-existing merge was left untouched',
    }
  }
  const checkoutState = await runGit(
    ['status', '--porcelain', '--untracked-files=no'],
    input.workspace,
    signal,
  ).catch(() => undefined)
  if (checkoutState === undefined) {
    return {
      ok: false,
      code: 'worktree_unverifiable',
      reason: 'the canonical checkout index state cannot be read',
    }
  }
  if (checkoutState.toString('utf8').trim() !== '') {
    return {
      ok: false,
      code: 'DIRTY_WORKTREE',
      reason:
        'the canonical checkout has uncommitted changes; assembly left the checkout untouched',
    }
  }
  const included: Array<{
    readonly handoffId: string
    readonly laneKey: string
    readonly revision: string
  }> = []
  let mergedAny = false
  for (const handoff of handoffRecords
    .filter((entry) => entry.status === 'active')
    .sort(
      (left, right) =>
        left.createdAt - right.createdAt || left.handoffId.localeCompare(right.handoffId),
    )) {
    if (
      handoff.leadAssignmentId !== undefined &&
      handoff.leadAssignmentId !== assignment.assignmentId
    ) {
      return {
        ok: false,
        code: 'not_lead',
        reason: `handoff "${handoff.handoffId}" belongs to another Change Lead assignment`,
        handoffId: handoff.handoffId,
      }
    }
    if (handoff.leadGeneration !== undefined && handoff.leadGeneration > assignment.generation) {
      return {
        ok: false,
        code: 'not_lead',
        reason: `handoff "${handoff.handoffId}" belongs to a newer Change Lead generation`,
        handoffId: handoff.handoffId,
      }
    }
    if (handoff.tickRevision === undefined) {
      return {
        ok: false,
        code: 'MISSING_LEAD_TICK',
        reason: `handoff "${handoff.handoffId}" has not confirmed its lead task ticks`,
        handoffId: handoff.handoffId,
      }
    }
    const branchHead = await resolveCommit(input.workspace, handoff.branch, runGit, signal)
    const tickRevision = handoff.tickRevision
    let revision = tickRevision
    if (branchHead !== undefined && branchHead !== tickRevision) {
      const approvalHead = await verifiedApprovalBranchHead({
        workspace: input.workspace,
        change: input.change,
        from: tickRevision,
        to: branchHead,
        runGit,
        ...(signal === undefined ? {} : { signal }),
      })
      if (approvalHead === undefined) {
        return {
          ok: false,
          code: 'REVISION_CHANGED',
          reason: `handoff "${handoff.handoffId}" branch has changes beyond its verified lead tick that are not portable approvals`,
          handoffId: handoff.handoffId,
        }
      }
      revision = approvalHead
    }
    const implementationIncluded = await isAncestor(
      input.workspace,
      handoff.implementationRevision,
      revision,
      runGit,
      signal,
    )
    const branchIncludes = await isAncestor(
      input.workspace,
      revision,
      branchHead ?? revision,
      runGit,
      signal,
    )
    if (implementationIncluded !== true || branchIncludes !== true) {
      return {
        ok: false,
        code: 'REVISION_CHANGED',
        reason: `handoff "${handoff.handoffId}" verified tick revision does not include the accepted implementation or is not on its branch`,
        handoffId: handoff.handoffId,
      }
    }
    const headBefore = await resolveCommit(input.workspace, 'HEAD', runGit, signal)
    if (headBefore === undefined) {
      return {
        ok: false,
        code: 'revision_unavailable',
        reason: 'the canonical change branch HEAD cannot be resolved',
        handoffId: handoff.handoffId,
      }
    }
    const already = await isAncestor(input.workspace, revision, headBefore, runGit, signal)
    if (already === true) {
      included.push({ handoffId: handoff.handoffId, laneKey: handoff.laneKey, revision })
      continue
    }
    try {
      await runGit(['merge', '--no-ff', '--no-edit', revision], input.workspace, signal)
      mergedAny = true
    } catch {
      const pendingAfter = await readMergeHead()
      // Abort only a merge this assembly attempt started.
      if (pendingAfter.readable && pendingAfter.head === revision) {
        await runGit(['merge', '--abort'], input.workspace, signal).catch(() => undefined)
      }
      return {
        ok: false,
        code: 'MERGE_CONFLICT',
        reason: `assembling handoff "${handoff.handoffId}" into the canonical change branch conflicted; the merge was aborted and returned to the Change Lead`,
        handoffId: handoff.handoffId,
      }
    }
    const merged = await resolveCommit(input.workspace, 'HEAD', runGit, signal)
    if (merged === undefined) {
      return {
        ok: false,
        code: 'revision_unavailable',
        reason: 'the assembled change revision cannot be resolved',
        handoffId: handoff.handoffId,
      }
    }
    included.push({ handoffId: handoff.handoffId, laneKey: handoff.laneKey, revision })
    const written = await recordLaneDelivery(
      input.workspace,
      input.change,
      handoff.laneKey,
      handoff.implementationRevision,
      handoff.childId ?? handoff.owner,
    )
    if (!written.ok) {
      return {
        ok: false,
        code: 'store_unreadable',
        reason: written.reason,
        handoffId: handoff.handoffId,
      }
    }
  }
  const head = await resolveCommit(input.workspace, 'HEAD', runGit, signal)
  if (head === undefined) {
    return {
      ok: false,
      code: 'revision_unavailable',
      reason: 'the assembled head cannot be resolved',
    }
  }
  const previousAssembly = await readSiblingAssembly(input.workspace, input.change)
  if (previousAssembly !== undefined && !mergedAny && head !== previousAssembly) {
    const administrative = await verifiedAdministrativeDescendant({
      workspace: input.workspace,
      change: input.change,
      from: previousAssembly,
      to: head,
      runGit,
      ...(signal === undefined ? {} : { signal }),
    })
    if (!administrative) {
      return {
        ok: false,
        code: 'REVISION_CHANGED',
        reason:
          'the canonical change branch moved past its recorded assembled candidate without a verified administrative transition',
      }
    }
  }
  for (const entry of included) {
    const handoff = handoffRecords.find((candidate) => candidate.handoffId === entry.handoffId)
    if (handoff === undefined) continue
    const content = await verifyHandoffContentPreserved(
      input.workspace,
      handoff,
      head,
      runGit,
      signal,
    )
    if (!content.ok) {
      return {
        ok: false,
        code: 'REVISION_CHANGED',
        reason: content.reason,
        handoffId: entry.handoffId,
      }
    }
  }
  const recorded = await recordSiblingAssembly(input.workspace, input.change, head, Date.now())
  if (!recorded.ok) {
    return { ok: false, code: 'store_unreadable', reason: recorded.reason }
  }
  return { ok: true, head, included }
}

export type ChangeLeadExitReadinessResult =
  | { readonly ok: true; readonly head: string }
  | { readonly ok: false; readonly code: string; readonly reason: string; readonly remedy?: string }

/**
 * Reuse the existing integration readiness evaluator before a Change Lead
 * starts the exit integration review. Every active handoff needs a confirmed
 * lead tick and an ancestry path into the assembled canonical branch.
 */
export async function verifyChangeLeadExitReadiness(input: {
  readonly workspace: string
  readonly change: string
  readonly changeLead: ChangeLeadBinding
  readonly branch?: string
  readonly live?: readonly ReviewLiveEntry[]
  readonly settled?: readonly ReviewSettledEntry[]
  readonly runGit?: GitRunner
  readonly signal?: AbortSignal
}): Promise<ChangeLeadExitReadinessResult> {
  {
    const liveBinding = await liveChangeLeadBinding(input.workspace, input.changeLead)
    if (!liveBinding.ok) return { ok: false, code: liveBinding.code, reason: liveBinding.reason }
    input = { ...input, changeLead: liveBinding.binding }
  }
  const runGit = input.runGit ?? defaultGit
  const signal = input.signal
  const refusal = changeLeadRefusal(input.changeLead, {
    change: input.change,
    workspace: input.workspace,
    operation: 'integration_review',
  })
  if (refusal !== undefined) return { ok: false, ...refusal }
  const branch = input.branch ?? 'HEAD'
  const currentHead = await resolveCommit(input.workspace, branch, runGit, signal)
  if (currentHead === undefined) {
    return {
      ok: false,
      code: 'UNVERIFIABLE',
      reason: 'the assembled change branch cannot be resolved',
    }
  }
  const assembled = await readSiblingAssembly(input.workspace, input.change)
  const head = assembled ?? currentHead
  if (assembled !== undefined && currentHead !== assembled) {
    const administrative = await verifiedAdministrativeDescendant({
      workspace: input.workspace,
      change: input.change,
      from: assembled,
      to: currentHead,
      runGit,
      ...(signal === undefined ? {} : { signal }),
    })
    if (!administrative) {
      return {
        ok: false,
        code: 'REVISION_CHANGED',
        reason:
          'the change branch moved past its recorded assembled candidate without a verified administrative transition',
      }
    }
  }
  const read = await readSiblingHandoffs(input.workspace, input.change)
  if (!read.ok) return { ok: false, code: 'UNVERIFIABLE', reason: read.reason }
  const delivered = await readLaneHandoffWithReservations(input.workspace, input.change)
  if (!delivered.ok) return { ok: false, code: 'UNVERIFIABLE', reason: delivered.reason }
  const laneHeads = new Map<string, string | undefined>()
  for (const delivery of delivered.deliveries) laneHeads.set(delivery.lane, delivery.head)
  for (const handoff of read.handoffs) {
    if (handoff.status === 'released') {
      return {
        ok: false,
        code: 'RELEASED_HANDOFF',
        reason: `handoff "${handoff.handoffId}" has been released and blocks integration readiness`,
      }
    }
    if (handoff.tickRevision === undefined) {
      return {
        ok: false,
        code: 'MISSING_LEAD_TICK',
        reason: `handoff "${handoff.handoffId}" has not confirmed its lead task ticks`,
      }
    }
    const implementationIncluded = await isAncestor(
      input.workspace,
      handoff.implementationRevision,
      head,
      runGit,
      signal,
    )
    const tickIncluded = await isAncestor(
      input.workspace,
      handoff.tickRevision,
      head,
      runGit,
      signal,
    )
    if (implementationIncluded !== true || tickIncluded !== true) {
      return {
        ok: false,
        code: 'INCOMPLETE_LANE_ANCESTRY',
        reason: `handoff "${handoff.handoffId}" verified implementation or tick revision is not included in the assembled change branch`,
      }
    }
    const registeredDelivery = delivered.deliveries.find((entry) => entry.lane === handoff.laneKey)
    if (registeredDelivery === undefined || registeredDelivery.head === undefined) {
      return {
        ok: false,
        code: 'MISSING_LANE_HEAD',
        reason: `lane "${handoff.laneKey}" has a registered dispatch without a delivered head`,
      }
    }
    if (registeredDelivery.head !== handoff.implementationRevision) {
      return {
        ok: false,
        code: 'REVISION_CHANGED',
        reason: `lane "${handoff.laneKey}" delivered executor revision differs from the accepted implementation revision`,
      }
    }
    if (
      handoff.childId !== undefined &&
      registeredDelivery.assignment !== undefined &&
      registeredDelivery.assignment !== handoff.childId &&
      registeredDelivery.assignment !== handoff.owner
    ) {
      return {
        ok: false,
        code: 'REVISION_CHANGED',
        reason: `lane "${handoff.laneKey}" is owned by a different executor assignment than the accepted handoff`,
      }
    }
    const recorded = laneHeads.get(handoff.laneKey)
    if (recorded !== undefined && recorded !== handoff.implementationRevision) {
      return {
        ok: false,
        code: 'REVISION_CHANGED',
        reason: `lane "${handoff.laneKey}" delivered executor revision differs from the accepted implementation revision`,
      }
    }
    laneHeads.set(handoff.laneKey, handoff.implementationRevision)
  }
  const lanes: Array<{ readonly lane: string; readonly head?: string }> = []
  for (const [lane, laneHead] of laneHeads.entries()) {
    if (laneHead !== undefined) {
      const included = await isAncestor(input.workspace, laneHead, head, runGit, signal)
      if (included !== true) {
        return {
          ok: false,
          code: 'INCOMPLETE_LANE_ANCESTRY',
          reason: `lane "${lane}" delivered revision is not included in the assembled change branch`,
        }
      }
    }
    lanes.push({ lane, ...(laneHead === undefined ? {} : { head: laneHead }) })
  }
  const evaluationHead = currentHead
  const readiness = await evaluateIntegrationReadiness({
    workspace: input.workspace,
    change: input.change,
    branch: evaluationHead,
    lanes,
    ...(input.live === undefined ? {} : { live: input.live }),
    ...(input.settled === undefined ? {} : { settled: input.settled }),
    runGit,
    ...(signal === undefined ? {} : { signal }),
  })
  if (!readiness.ready) {
    const code = /is (?:live|starting|waiting)\b/u.test(readiness.detail)
      ? 'LIVE_REVIEW'
      : /approval|PASS/u.test(readiness.detail)
        ? 'MISSING_APPROVAL'
        : readiness.state === 'unverifiable'
          ? 'UNVERIFIABLE'
          : 'NOT_READY'
    return {
      ok: false,
      code,
      reason: readiness.detail,
      ...(readiness.remedy === '' ? {} : { remedy: readiness.remedy }),
    }
  }
  return { ok: true, head: evaluationHead }
}

export type ArchivedChangeLeadCandidateResult =
  | {
      readonly ok: true
      readonly change: string
      readonly archivedHead: string
      readonly archivedPath: string
      readonly canonicalWorkspace: string
      readonly readyForMergeReport: true
    }
  | { readonly ok: false; readonly code: string; readonly reason: string }

/**
 * Verify the lead's archived candidate before reporting merge readiness: the
 * standard archive transition preserves the reviewed implementation, portable
 * approvals and synchronized main specs, and the canonical workspace keeps the
 * workspace-local integration PASS evidence.
 */
export async function verifyArchivedChangeLeadCandidate(input: {
  readonly workspace: string
  readonly change: string
  readonly changeLead: ChangeLeadBinding
  /** Expected actual reviewed revision; omitted to read it from the record. */
  readonly reviewedHead?: string
  readonly archivedHead: string
  readonly baseHead?: string
  readonly baseRef?: string
  readonly runGit?: GitRunner
  readonly signal?: AbortSignal
}): Promise<ArchivedChangeLeadCandidateResult> {
  {
    const liveBinding = await liveChangeLeadBinding(input.workspace, input.changeLead)
    if (!liveBinding.ok) return { ok: false, code: liveBinding.code, reason: liveBinding.reason }
    input = { ...input, changeLead: liveBinding.binding }
  }
  const runGit = input.runGit ?? defaultGit
  const signal = input.signal
  const refusal = changeLeadRefusal(input.changeLead, {
    change: input.change,
    workspace: input.workspace,
    operation: 'archive',
  })
  if (refusal !== undefined) return { ok: false, ...refusal }
  const resolvedArchived = await resolveCommit(input.workspace, input.archivedHead, runGit, signal)
  if (resolvedArchived === undefined) {
    return {
      ok: false,
      code: 'ARCHIVE_TRANSITION_INVALID',
      reason: 'the reviewed or archived commit cannot be resolved',
    }
  }
  const archivedIdentity = await commitIdentity(input.workspace, resolvedArchived, runGit, signal)
  const archiveParent =
    archivedIdentity?.parents.length === 1 ? archivedIdentity.parents[0] : undefined
  if (archiveParent === undefined) {
    return {
      ok: false,
      code: 'ARCHIVE_TRANSITION_INVALID',
      reason: 'the archived candidate is not a single-parent archive commit',
    }
  }
  const transition = await verifyArchiveTransition({
    workspace: input.workspace,
    change: input.change,
    reviewedHead: archiveParent,
    archivedHead: resolvedArchived,
    runGit,
    ...(signal === undefined ? {} : { signal }),
  })
  if (!transition.ok) {
    return { ok: false, code: 'ARCHIVE_TRANSITION_INVALID', reason: transition.reason }
  }
  const recordPath = `.dsh/workflows/records/integration-review/${input.change}/integration.json`
  const record = await readWorkspaceFile(input.workspace, recordPath, MAX_REVIEW_RECORD_BYTES)
  if (record === undefined) {
    return {
      ok: false,
      code: 'MISSING_INTEGRATION_PASS',
      reason:
        'the canonical workspace has no workspace-local integration review record; a copied record or claim cannot substitute',
    }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(record.text)
  } catch {
    return {
      ok: false,
      code: 'MISSING_INTEGRATION_PASS',
      reason: 'the workspace-local integration review record is not valid JSON',
    }
  }
  if (
    !isRecord(parsed) ||
    parsed.change !== input.change ||
    parsed.rule !== 'integration-review' ||
    parsed.phase !== 'integration' ||
    parsed.scope !== 'whole' ||
    parsed.verdict !== 'PASS'
  ) {
    return {
      ok: false,
      code: 'MISSING_INTEGRATION_PASS',
      reason:
        'the canonical workspace does not hold a current whole-scope integration-review PASS in the integration phase',
    }
  }
  const ownership = await integrationWorkspaceError(parsed, input.workspace)
  if (ownership !== undefined) {
    return { ok: false, code: 'MISSING_INTEGRATION_PASS', reason: ownership }
  }
  if (
    Array.isArray(parsed.findings) &&
    parsed.findings.some((finding) => isRecord(finding) && finding.severity === 'P0')
  ) {
    return {
      ok: false,
      code: 'MISSING_INTEGRATION_PASS',
      reason: 'an integration-review PASS cannot carry an unresolved P0 finding',
    }
  }
  const recordReviewedHead =
    typeof parsed.reviewedHead === 'string' ? parsed.reviewedHead : undefined
  if (
    recordReviewedHead === undefined ||
    (input.reviewedHead !== undefined && recordReviewedHead !== input.reviewedHead)
  ) {
    return {
      ok: false,
      code: 'STALE_INTEGRATION_PASS',
      reason:
        'the integration-review PASS does not name the reviewed implementation revision being archived',
    }
  }
  const digestError = await reviewedDigestError({
    workspace: input.workspace,
    change: input.change,
    reviewedHead: recordReviewedHead,
    record: parsed,
    runGit,
    ...(signal === undefined ? {} : { signal }),
  })
  if (digestError !== undefined) {
    return {
      ok: false,
      code: 'STALE_INTEGRATION_PASS',
      reason: `the current integration-review PASS is stale or invalid: ${digestError}`,
    }
  }
  const activePlan = await readPlan(input.workspace, input.change)
  if (activePlan !== undefined) {
    const conformance = await integrationConformanceStatus({
      workspace: input.workspace,
      change: input.change,
      runGit,
    })
    if (!conformance.ok) {
      return {
        ok: false,
        code: 'ARCHIVE_BOUNDARY_UNVERIFIED',
        reason: `the integration-review PASS does not satisfy the archive boundary: ${conformance.detail}`,
      }
    }
  } else {
    const archivedDir = join(
      input.workspace,
      ...transition.archivedPath.replaceAll('\\', '/').split('/'),
    )
    const skipSpecs = await declaresSkipSpecs(archivedDir).catch(() => false)
    const derived = await readExpectedConformance(archivedDir, { skipSpecs })
    if (!derived.ok) {
      return {
        ok: false,
        code: 'ARCHIVE_BOUNDARY_UNVERIFIED',
        reason: `the archived delta specs' conformance IDs cannot be derived: ${derived.error}`,
      }
    }
    const ledgerError = integrationConformanceLedgerDetail(parsed, derived.expected)
    if (ledgerError !== undefined) {
      return {
        ok: false,
        code: 'ARCHIVE_BOUNDARY_UNVERIFIED',
        reason: `the integration-review PASS does not satisfy the archive boundary: ${ledgerError}`,
      }
    }
  }
  const prereq = await archivedChangeReadiness({
    workspace: input.workspace,
    change: input.change,
    reviewedHead: recordReviewedHead,
    runGit,
    ...(signal === undefined ? {} : { signal }),
  })
  if (!prereq.ready) {
    return {
      ok: false,
      code: 'ARCHIVE_PREREQUISITES_UNMET',
      reason: `${prereq.detail}; ${prereq.remedy}`,
    }
  }
  const baseHead =
    input.baseHead ??
    (input.baseRef === undefined && archiveParent === recordReviewedHead
      ? recordReviewedHead
      : undefined)
  const clean = await verifyCleanIntegrationCoverage({
    workspace: input.workspace,
    change: input.change,
    record: parsed,
    branchHead: resolvedArchived,
    ...(baseHead === undefined ? {} : { baseHead }),
    ...(input.baseRef === undefined ? {} : { baseRef: input.baseRef }),
    runGit,
    ...(signal === undefined ? {} : { signal }),
  })
  if (!clean.ok) {
    return {
      ok: false,
      code: 'ARCHIVE_TRANSITION_INVALID',
      reason: `the archived candidate is not a verified clean transition from the reviewed revision: ${clean.detail ?? 'the clean transition cannot be verified'}`,
    }
  }
  return {
    ok: true,
    change: input.change,
    archivedHead: resolvedArchived,
    archivedPath: transition.archivedPath,
    canonicalWorkspace: input.changeLead.assignment.canonicalWorkspace,
    readyForMergeReport: true,
  }
}
