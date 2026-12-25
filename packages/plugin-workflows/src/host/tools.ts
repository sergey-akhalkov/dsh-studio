import { adoptChange } from './adoption.js'
import { CHANGE_NAME } from './command-parse.js'
import type { Definition, Step } from './definitions.js'
import { collectEvidencePaths, type EvidenceContext, verifyEvidence } from './evidence.js'
import type { CompletionBoundary, ExecutionResponse, ScopeInput } from './execution/contracts.js'
import { type ExecutionCaller, type ExecutionService, executionFailure } from './execution/scope.js'
import type { HumanQuestionService } from './executors.js'
import type { HostAuth } from './host-auth.js'
import type {
  WorkflowsMutationAdmission,
  WorkflowsMutationEnqueueResult,
  WorkflowsMutationOperation,
  WorkflowsQueuedMutation,
} from './mutation-receipts.js'
import { type NoteInput, PROGRESS_STATUSES, type ProgressStatus } from './notes.js'
import { FINDINGS_REPAIR_GUIDANCE } from './review-guidance.js'
import { snapshotFallbackCategoryOf } from './review-snapshot.js'
import { liveSlotCount, reviewDurationsView, type WorkflowRun } from './runs.js'

/**
 * The model-facing `workflows` tool. It is a bounded control surface: list,
 * start an allowed definition, resume, status, host-verified evidence, cancel,
 * a progress note, and a user-confirmed adoption of an existing change. It never
 * accepts a script, a definition body, an install, a receipt write outside the
 * adoption path, or a text claim.
 */

export const WORKFLOWS_TOOL_ACTIONS = [
  'list',
  'start',
  'resume',
  'status',
  'evidence',
  'cancel',
  'adopt',
  'note',
  'execution_begin',
  'execution_status',
  'execution_stop',
  'integration_enqueue',
  'integration_status',
  'integration_verify',
  'integration_integrate',
] as const
export type WorkflowsToolAction = (typeof WORKFLOWS_TOOL_ACTIONS)[number]

export interface WorkflowsToolRequest {
  readonly action: WorkflowsToolAction
  /** Idempotency identity for a start/resume/cancel retry; omitted allocates a fresh one. */
  readonly requestId?: string
  /** The batch form of `start`: every due review unit of the calling workspace. */
  readonly all?: boolean
  readonly definitionId?: string
  readonly runId?: string
  readonly stepId?: string
  /** The existing change whose adoption the user must confirm, or the note's change. */
  readonly change?: string
  /** The host resolves and verifies the declared evidence; text is never it. */
  readonly evidence?: { readonly kind: string; readonly ref: string }
  /** The note action's task text or stable task id, or a review start's selector. */
  readonly task?: string
  /** A task-scoped review start's section selector (the tasks.md level-2 key). */
  readonly section?: string
  /**
   * Review start only: ask the owner directly for one exceptional unchanged
   * round when a current FINDINGS or terminal ERROR settlement would suppress it.
   */
  readonly requestOwnerOverride?: boolean
  readonly status?: ProgressStatus
  readonly reason?: string
  /** execution_begin only: the scope proposed for reconciliation with owner intake. */
  readonly scope?: ScopeInput
  /** execution_begin only: the requested completion boundary. */
  readonly completion?: CompletionBoundary
  /** execution_begin only: a stricter delegation choice; never relaxes owner limits. */
  readonly parallel?: boolean
  /** execution_status and execution_stop only: the execution to inspect or stop. */
  readonly executionId?: string
  /** integration_enqueue only: the prepared changes to freeze; omitted selects every prepared change. */
  readonly changes?: readonly string[]
  /** integration_enqueue and integration_integrate: the target base reference. */
  readonly base?: string
  /** integration_status, integration_verify and integration_integrate: one recorded batch. */
  readonly batchId?: string
  /** execution_status only: bounded portfolio pagination offset. */
  readonly offset?: number
}

export interface WorkflowsOrchestrationHost {
  enqueueIntegrationBatches(input: {
    readonly base: string
    readonly changes?: readonly string[]
  }): Promise<unknown>
  integrationQueueStatus(input: { readonly batchId?: string }): Promise<unknown>
  verifyIntegrationBatch(input: { readonly batchId: string }): Promise<unknown>
  integrateChange(input: {
    readonly change: string
    readonly base: string
    readonly batchId?: string
  }): Promise<unknown>
}

/** The read-time liveness of one review step: the executor, its unit, or nothing. */
export interface ReviewLiveness {
  readonly state: 'live' | 'waiting' | 'orphaned'
  /** The current attempt count for a live review. */
  readonly attempt?: number
  /** The live covering review a waiting run waits on. */
  readonly waitingOn?: string
  /** The bounded reason a pending review step has no executor. */
  readonly reason?: string
}

/**
 * One due review unit the batch form selects: how its explicit start is
 * addressed and how the bounded report names it.
 */
export interface DueReviewStart {
  /** The installed definition whose explicit start reviews the unit. */
  readonly definition: string
  /** The change the unit belongs to. */
  readonly change: string
  /** The unit within the change: a section title, a numbered task, or the scope. */
  readonly unit: string
  /** The explicit start's selector. */
  readonly selection: {
    readonly change: string
    readonly task?: string
    readonly section?: string
  }
  /** A live or waiting review already covers the unit: report it, never start it. */
  readonly live?: boolean
  /**
   * A current blocking settlement suppresses ordinary dispatch: the batch
   * reports it with its stored disposition and never starts a reviewer.
   */
  readonly disposition?: 'needs_repair' | 'review_error'
  /** Bounded stored-verdict detail (verdict, digest, finding count). */
  readonly detail?: string
  /** The applicable recovery path for a terminal review_error settlement. */
  readonly recovery?: 'owner_exception' | 'operator_policy'
}

export interface WorkflowsToolHost {
  readonly workspace: string
  readonly session: string
  readonly definitions: readonly Definition[]
  readonly auth: HostAuth
  readonly questions?: HumanQuestionService
  readonly maxRuns?: number
  readonly now?: () => number
  /** Whether a session is executing a turn; absent means "treat it as executing". */
  readonly sessionExecuting?: (session: string) => boolean
  /** The host's review-step liveness; absent means the status line has no token. */
  readonly reviewLiveness?: (run: WorkflowRun) => ReviewLiveness | undefined
  /** The due review units of the calling workspace; absent means no batch form. */
  dueReviewStarts?(): Promise<readonly DueReviewStart[]>
  /** The host-owned starter; it persists the run before returning. */
  /** The durable integration merge state for an integration-review run. */
  integrationState?(run: WorkflowRun): Promise<string | undefined>
  /** The host-owned starter; it persists the run before returning. */
  startRun(
    definition: Definition,
    at: number,
    selection?: {
      readonly change?: string
      readonly task?: string
      readonly section?: string
    },
    options?: WorkflowsToolRunOptions,
  ): Promise<{ readonly run: WorkflowRun; readonly firstStep: string; readonly reused?: boolean }>
  resumeRun(
    runId: string,
    at: number,
    options?: WorkflowsToolRunOptions,
  ): Promise<{ readonly run: WorkflowRun; readonly stepId: string }>
  cancelRun(runId: string, at: number, options?: WorkflowsToolRunOptions): Promise<WorkflowRun>
  /**
   * Optional queued mutation admission. Present means start/resume/cancel return
   * the immediate submitted receipt and admit in the background; absent keeps
   * synchronous admission.
   */
  enqueueWorkflowsMutation?(mutation: WorkflowsQueuedMutation): WorkflowsMutationEnqueueResult
  /** Whether the originating turn/session was stopped before this call mutates. */
  mutationStopped?(): boolean
  /** Every authenticated run in the workspace. */
  listRuns(): Promise<readonly WorkflowRun[]>
  /** One authenticated run in the workspace, or undefined. */
  readRun(runId: string): Promise<WorkflowRun | undefined>
  /**
   * One authenticated run read without initiating or retrying recovery, for
   * the observational `status` action.
   */
  readRunForStatus?(runId: string): Promise<WorkflowRun | undefined>
  /** Trusted session observations the evidence verifier may consume. */
  evidenceContext?(run: WorkflowRun, step: Step): Partial<EvidenceContext>
  /** Write the owned progress note; absent means this host cannot record one. */
  note?(input: NoteInput): Promise<string>
  /** The continuous execution facade; absent means the capability is unavailable. */
  readonly execution?: ExecutionService
  /** Host-bound Change Lead orchestration and root integration queue facade. */
  readonly orchestration?: WorkflowsOrchestrationHost
  /** Host-verified caller identity for execution actions. */
  readonly executionCaller?: ExecutionCaller
}

/** Admission binding passed to a host run mutation from the queued request. */
export interface WorkflowsToolRunOptions {
  readonly signal?: AbortSignal
  readonly requestId?: string
  readonly requestOwnerOverride?: boolean
}

function fail(message: string): never {
  throw new Error(`workflows: ${message}`)
}

function objectArgs(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    fail('the arguments must be an object')
  }
  return value as Record<string, unknown>
}

/** Parse and validate the tool arguments; an unknown field is refused. */
export function parseWorkflowsToolArgs(value: unknown): WorkflowsToolRequest {
  const args = objectArgs(value)
  const allowed = new Set([
    'action',
    'requestId',
    'all',
    'definitionId',
    'runId',
    'stepId',
    'change',
    'evidence',
    'task',
    'section',
    'requestOwnerOverride',
    'status',
    'reason',
    'scope',
    'completion',
    'parallel',
    'executionId',
    'changes',
    'base',
    'batchId',
    'offset',
  ])
  for (const key of Object.keys(args)) {
    if (!allowed.has(key)) {
      fail(`unknown field "${key}"; the tool has no raw script or definition input`)
    }
  }
  const action = args.action
  if (
    typeof action !== 'string' ||
    !WORKFLOWS_TOOL_ACTIONS.includes(action as WorkflowsToolAction)
  ) {
    fail(`action must be one of: ${WORKFLOWS_TOOL_ACTIONS.join(', ')}`)
  }
  const text = (field: string): string | undefined => {
    const entry = args[field]
    if (entry === undefined) return undefined
    if (typeof entry !== 'string' || entry.trim() === '')
      fail(`${field} must be a non-empty string`)
    return entry
  }
  let evidence: WorkflowsToolRequest['evidence']
  if (args.evidence !== undefined) {
    const raw = objectArgs(args.evidence)
    if (Object.keys(raw).some((key) => key !== 'kind' && key !== 'ref')) {
      fail('evidence has unknown fields; pass {kind, ref}')
    }
    if (
      typeof raw.kind !== 'string' ||
      typeof raw.ref !== 'string' ||
      raw.kind === '' ||
      raw.ref === ''
    ) {
      fail('evidence needs a kind and a workspace-relative ref')
    }
    evidence = { kind: raw.kind, ref: raw.ref }
  }
  let status: ProgressStatus | undefined
  if (args.status !== undefined) {
    if (
      typeof args.status !== 'string' ||
      !PROGRESS_STATUSES.includes(args.status as ProgressStatus)
    ) {
      fail(`status must be one of: ${PROGRESS_STATUSES.join(', ')}`)
    }
    status = args.status as ProgressStatus
  }
  const definitionId = text('definitionId')
  const requestId = text('requestId')
  const runId = text('runId')
  const stepId = text('stepId')
  const change = text('change')
  const task = text('task')
  const section = text('section')
  const reason = text('reason')
  const executionId = text('executionId')
  const base = text('base')
  const batchId = text('batchId')
  if (requestId !== undefined) {
    if (requestId.length > 200 || !/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/u.test(requestId)) {
      fail('requestId must be a bounded plain identity')
    }
    if (action !== 'start' && action !== 'resume' && action !== 'cancel') {
      fail('requestId is available only to start, resume, and cancel')
    }
  }
  if (base !== undefined && (/\s/u.test(base) || base.length > 200)) {
    fail('base must be a single Git ref or commit id')
  }
  if (batchId !== undefined && (/\s/u.test(batchId) || batchId.length > 200)) {
    fail('batchId must be a single recorded batch identity')
  }
  let changes: string[] | undefined
  if (args.changes !== undefined) {
    if (!Array.isArray(args.changes) || args.changes.length === 0) {
      fail('changes must be a non-empty array of change names')
    }
    const unique: string[] = []
    for (const entry of args.changes) {
      if (typeof entry !== 'string' || !CHANGE_NAME.test(entry)) {
        fail('changes entries must be plain kebab-case change names')
      }
      if (!unique.includes(entry)) unique.push(entry)
    }
    changes = unique
  }
  const all = args.all
  if (all !== undefined && typeof all !== 'boolean') fail('all must be a boolean')
  const requestOwnerOverride = args.requestOwnerOverride
  if (requestOwnerOverride !== undefined && typeof requestOwnerOverride !== 'boolean') {
    fail('requestOwnerOverride must be a boolean')
  }
  if (requestOwnerOverride === true) {
    if (action !== 'start') fail('requestOwnerOverride is available only to the start action')
    if (all === true) fail('requestOwnerOverride is not available to batch starts')
    if (definitionId === undefined) fail('requestOwnerOverride needs a review definitionId')
    if (change === undefined) fail('requestOwnerOverride needs the change it reviews')
  }
  let scope: ScopeInput | undefined
  if (args.scope !== undefined) {
    const raw = objectArgs(args.scope)
    if (raw.kind === 'changes') {
      if (Object.keys(raw).some((key) => key !== 'kind' && key !== 'changes')) {
        fail('scope with kind changes accepts only kind and changes')
      }
      if (!Array.isArray(raw.changes) || raw.changes.length === 0) {
        fail('scope.changes must be a non-empty array of change names')
      }
      const changes: string[] = []
      for (const entry of raw.changes) {
        if (typeof entry !== 'string' || !CHANGE_NAME.test(entry)) {
          fail('scope.changes entries must be plain kebab-case change names')
        }
        if (!changes.includes(entry)) changes.push(entry)
      }
      scope = { kind: 'changes', changes }
    } else if (raw.kind === 'active_changes') {
      if (Object.keys(raw).some((key) => key !== 'kind')) {
        fail('scope with kind active_changes accepts only kind')
      }
      scope = { kind: 'active_changes' }
    } else if (raw.kind === 'task') {
      if (
        Object.keys(raw).some((key) => key !== 'kind' && key !== 'description' && key !== 'paths')
      ) {
        fail('scope with kind task accepts only kind, description, and paths')
      }
      if (typeof raw.description !== 'string' || raw.description.trim() === '') {
        fail('scope.description must be a non-empty string')
      }
      if (!Array.isArray(raw.paths) || raw.paths.length === 0) {
        fail('scope.paths must be a non-empty array of repository-relative paths')
      }
      const paths: string[] = []
      for (const entry of raw.paths) {
        if (typeof entry !== 'string' || entry.trim() === '') {
          fail('scope.paths entries must be non-empty repository-relative paths')
        }
        paths.push(entry)
      }
      scope = { kind: 'task', description: raw.description, paths }
    } else {
      fail('scope.kind must be changes, active_changes, or task')
    }
  }
  let completion: CompletionBoundary | undefined
  if (args.completion !== undefined) {
    if (
      args.completion !== 'implement' &&
      args.completion !== 'archive' &&
      args.completion !== 'integrate'
    ) {
      fail('completion must be implement, archive, or integrate')
    }
    completion = args.completion
  }
  if (args.parallel !== undefined && typeof args.parallel !== 'boolean') {
    fail('parallel must be a boolean')
  }
  let offset: number | undefined
  if (args.offset !== undefined) {
    if (typeof args.offset !== 'number' || !Number.isSafeInteger(args.offset) || args.offset < 0) {
      fail('offset must be a non-negative safe integer')
    }
    offset = args.offset
  }
  if (offset !== undefined && action !== 'execution_status') {
    fail('offset is available only to execution_status')
  }
  const parallel = args.parallel as boolean | undefined
  // The batch form owns the selection, so a named definition or selector is
  // refused instead of being silently ignored.
  if (all === true) {
    if (action !== 'start') fail('all is available only to the start action')
    if (requestId !== undefined) fail('requestId is not available to the batch start form')
    if (
      definitionId !== undefined ||
      change !== undefined ||
      task !== undefined ||
      section !== undefined
    ) {
      fail('all: true starts every due review unit; omit definitionId, change, task, and section')
    }
  }
  if ((task !== undefined || section !== undefined) && change === undefined) {
    fail('a task or section selector needs the change it reviews')
  }
  if (task !== undefined && section !== undefined) {
    fail('a review start accepts a task or a section, not both')
  }
  if (section !== undefined && action !== 'start') {
    fail('a section selector is available only to the start action')
  }
  if (action === 'execution_begin') {
    if (scope === undefined) fail('execution_begin needs a scope')
    if (completion === undefined) {
      fail('execution_begin needs a completion boundary: implement, archive, or integrate')
    }
  }
  if (action === 'execution_status' || action === 'execution_stop') {
    if (executionId === undefined) fail(`${action} needs an executionId`)
  }
  if (
    action !== 'execution_begin' &&
    (scope !== undefined || completion !== undefined || parallel !== undefined)
  ) {
    fail('scope, completion, and parallel are available only to execution_begin')
  }
  if (action !== 'execution_status' && action !== 'execution_stop' && executionId !== undefined) {
    fail('executionId is available only to execution_status and execution_stop')
  }
  if (changes !== undefined && action !== 'integration_enqueue') {
    fail('changes is available only to integration_enqueue')
  }
  if (
    base !== undefined &&
    action !== 'integration_enqueue' &&
    action !== 'integration_integrate'
  ) {
    fail('base is available only to integration_enqueue and integration_integrate')
  }
  if (
    batchId !== undefined &&
    action !== 'integration_verify' &&
    action !== 'integration_integrate'
  ) {
    fail('batchId is available only to integration_verify and integration_integrate')
  }
  if (action === 'integration_enqueue' && base === undefined) {
    fail('integration_enqueue needs a target base')
  }
  if (action === 'integration_verify' && batchId === undefined) {
    fail('integration_verify needs a batchId')
  }
  if (action === 'integration_integrate' && (change === undefined || base === undefined)) {
    fail('integration_integrate needs a change and a target base')
  }
  return {
    action: action as WorkflowsToolAction,
    ...(requestId === undefined ? {} : { requestId }),
    ...(all === undefined ? {} : { all }),
    ...(definitionId === undefined ? {} : { definitionId }),
    ...(runId === undefined ? {} : { runId }),
    ...(stepId === undefined ? {} : { stepId }),
    ...(change === undefined ? {} : { change }),
    ...(evidence === undefined ? {} : { evidence }),
    ...(task === undefined ? {} : { task }),
    ...(section === undefined ? {} : { section }),
    ...(requestOwnerOverride === undefined ? {} : { requestOwnerOverride }),
    ...(status === undefined ? {} : { status }),
    ...(reason === undefined ? {} : { reason }),
    ...(scope === undefined ? {} : { scope }),
    ...(completion === undefined ? {} : { completion }),
    ...(parallel === undefined ? {} : { parallel }),
    ...(executionId === undefined ? {} : { executionId }),
    ...(changes === undefined ? {} : { changes }),
    ...(base === undefined ? {} : { base }),
    ...(batchId === undefined ? {} : { batchId }),
    ...(offset === undefined ? {} : { offset }),
  }
}

/** Collect the host-verified references of one contract, including all children. */
type EvidenceContract = Parameters<typeof verifyEvidence>[0]

async function verifiedReferences(
  evidence: EvidenceContract,
  context: EvidenceContext,
): Promise<string[]> {
  const refs: string[] = []
  const visit = async (entry: EvidenceContract): Promise<void> => {
    if (entry.kind === 'all') {
      for (const child of entry.items) await visit(child)
      return
    }
    const checked = await verifyEvidence(entry, context)
    if (!checked.ok) return
    if (checked.evidence.path !== undefined) {
      refs.push(checked.evidence.path.replaceAll('\\', '/'))
    }
    if (checked.evidence.callId !== undefined) refs.push(checked.evidence.callId)
    if (typeof checked.evidence.answer === 'string') refs.push(checked.evidence.answer)
  }
  await visit(evidence)
  return refs
}

function bounded(text: string, max = 1200): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`
}

/** Most unit lines one batch report shows; the rest is a single remainder line. */
const MAX_BATCH_UNIT_LINES = 12
/** Longest one batch report line, label and refusal reason included. */
const MAX_BATCH_LINE_CHARS = 200
/** Per-field room a unit line reserves so the outcome never hides an identity. */
const MAX_BATCH_CHANGE_CHARS = 48
const MAX_BATCH_UNIT_CHARS = 52
const MAX_BATCH_REASON_CHARS = 60

/** One single-line field clipped to its own budget. */
function clipField(text: string, max: number): string {
  const single = text.replace(/\s+/gu, ' ').trim()
  return single.length <= max ? single : `${single.slice(0, max - 1)}…`
}

/** A final whole-line guard; the field clips already keep lines inside the bound. */
function batchLine(text: string, max = MAX_BATCH_LINE_CHARS): string {
  return clipField(text, max)
}

interface BatchOutcome {
  readonly outcome: 'started' | 'live' | 'refused' | 'suppressed'
  readonly change: string
  readonly definition: string
  readonly unit: string
  readonly reason?: string
  readonly disposition?: 'needs_repair' | 'review_error'
  readonly recovery?: 'owner_exception' | 'operator_policy'
}

/**
 * One unit line. Every field keeps its own share, so a long change name or
 * reason never clips away the definition, the unit, or the outcome.
 */
function batchUnitLine(entry: BatchOutcome): string {
  const reason = clipField(
    entry.reason ?? 'no reason',
    entry.outcome === 'suppressed' ? 110 : MAX_BATCH_REASON_CHARS,
  )
  const tail =
    entry.outcome === 'refused'
      ? `: refused (${reason})`
      : entry.outcome === 'suppressed'
        ? `: suppressed (${entry.disposition ?? 'blocked'}: ${reason})`
        : `: ${entry.outcome}`
  const head = `- ${clipField(entry.change, MAX_BATCH_CHANGE_CHARS)} ${clipField(entry.definition, 24)} ${clipField(entry.unit, MAX_BATCH_UNIT_CHARS)}`
  return batchLine(`${head}${tail}`)
}

/**
 * The batch form of `start`: every selected unit's start is issued before any
 * is awaited, so the call's wall clock is the slowest admission instead of the
 * sum. The per-unit start gates run first, and a refused or failed unit stays
 * one bounded line instead of failing the call.
 */
async function startDueReviews(host: WorkflowsToolHost, at: number): Promise<string> {
  if (host.dueReviewStarts === undefined) fail('this host cannot select the due review units')
  const due = await host.dueReviewStarts()
  if (due.length === 0) return 'no due review units'
  const fields = (unit: DueReviewStart): Pick<BatchOutcome, 'change' | 'definition' | 'unit'> => ({
    change: unit.change,
    definition: unit.definition,
    unit: unit.unit,
  })
  const issued = due.map(async (unit): Promise<BatchOutcome> => {
    if (unit.live === true) return { ...fields(unit), outcome: 'live' }
    if (unit.disposition !== undefined) {
      return {
        ...fields(unit),
        outcome: 'suppressed',
        disposition: unit.disposition,
        ...(unit.recovery === undefined ? {} : { recovery: unit.recovery }),
        ...(unit.detail === undefined ? {} : { reason: unit.detail }),
      }
    }
    const definition = host.definitions.find((entry) => entry.id === unit.definition)
    if (definition === undefined) {
      return {
        ...fields(unit),
        outcome: 'refused',
        reason: `no definition "${unit.definition}" is installed`,
      }
    }
    if (!definition.settings.allowModelStart) {
      return {
        ...fields(unit),
        outcome: 'refused',
        reason: `definition "${definition.id}" refuses a model start; the user must run /workflows run ${definition.id}`,
      }
    }
    // A batch never asks: a high-risk unit is reported refused and stays for
    // the per-unit form's direct user yes.
    if (definition.settings.risk === 'high') {
      return {
        ...fields(unit),
        outcome: 'refused',
        reason: `the high-risk start of "${definition.id}" needs a direct user yes; nothing started`,
      }
    }
    try {
      const started = await host.startRun(definition, at, unit.selection)
      // A review whose activation failed resolves with the failed run instead
      // of throwing: its step carries the refusal reason.
      const failed = started.run.steps.find((step) => step.state === 'failed')
      if (failed !== undefined || started.run.status === 'failed') {
        return {
          ...fields(unit),
          outcome: 'refused',
          reason:
            failed?.reason ??
            started.run.reason ??
            `run ${started.run.id} failed before its reviewer started`,
        }
      }
      return { ...fields(unit), outcome: started.reused === true ? 'live' : 'started' }
    } catch (error) {
      return {
        ...fields(unit),
        outcome: 'refused',
        reason: error instanceof Error ? error.message : String(error),
      }
    }
  })
  const settled = await Promise.allSettled(issued)
  const outcomes = settled.map(
    (result, index): BatchOutcome =>
      result.status === 'fulfilled'
        ? result.value
        : {
            change: due[index]?.change ?? '',
            definition: due[index]?.definition ?? '',
            unit: due[index]?.unit ?? '',
            outcome: 'refused',
            reason: result.reason instanceof Error ? result.reason.message : String(result.reason),
          },
  )
  const started = outcomes.filter((entry) => entry.outcome === 'started').length
  const live = outcomes.filter((entry) => entry.outcome === 'live').length
  const suppressed = outcomes.filter((entry) => entry.outcome === 'suppressed').length
  const refused = outcomes.length - started - live - suppressed
  const summary =
    suppressed === 0
      ? `${String(outcomes.length)} due review unit${outcomes.length === 1 ? '' : 's'}: ${String(started)} started, ${String(refused)} refused, ${String(live)} already live`
      : `${String(outcomes.length)} due review unit${outcomes.length === 1 ? '' : 's'}: ${String(started)} started, ${String(suppressed)} suppressed, ${String(refused)} refused, ${String(live)} already live`
  const lines = [summary]
  const allSuppressed = outcomes.length > 0 && suppressed === outcomes.length
  const shown = allSuppressed ? outcomes : outcomes.slice(0, MAX_BATCH_UNIT_LINES)
  for (const entry of shown) {
    lines.push(batchUnitLine(entry))
  }
  const hidden = outcomes.length - shown.length
  if (hidden > 0) lines.push(`- and ${String(hidden)} more due review units not shown`)
  if (outcomes.length > 0 && suppressed === outcomes.length) {
    lines.push(
      '0 reviews started: every due review unit is suppressed at its current reviewed inputs.',
    )
  }
  const suppressedOutcomes = outcomes.filter((entry) => entry.outcome === 'suppressed')
  if (suppressedOutcomes.some((entry) => entry.disposition === 'needs_repair')) {
    lines.push(`- needs_repair: ${FINDINGS_REPAIR_GUIDANCE}.`)
  }
  const reviewErrors = suppressedOutcomes.filter((entry) => entry.disposition === 'review_error')
  if (reviewErrors.some((entry) => entry.recovery === 'operator_policy')) {
    lines.push(
      '- review_error (confirmed CYBER_POLICY refusal): use operator-confirmed /workflows retry-policy for the refused run after external resolution; no approval is granted.',
    )
  }
  if (reviewErrors.some((entry) => entry.recovery !== 'operator_policy')) {
    lines.push(
      '- review_error (invalid-output): request the separate host-mediated owner exception for one unchanged round; it grants no approval and is not an ordinary retry.',
    )
  }
  return lines.join('\n')
}

async function confirmHighRisk(host: WorkflowsToolHost, title: string): Promise<boolean> {
  if (host.questions === undefined) return false
  const asked = await host.questions.ask({
    question: `Start the high-risk workflow "${title}"?`,
    accepted: ['yes'],
    timeoutAction: 'block',
  })
  return asked.timedOut !== true && (asked.answer ?? '').trim().toLowerCase() === 'yes'
}

function definitionById(host: WorkflowsToolHost, id: string): Definition {
  const definition = host.definitions.find((entry) => entry.id === id)
  if (definition === undefined) fail(`no definition "${id}" is installed`)
  return definition
}

/**
 * The run must authenticate. A change also requires this session, unless the
 * owning agent is not executing a turn and the action allows clearing its run.
 */
async function sessionRun(
  host: WorkflowsToolHost,
  runId: string,
  options: { readonly allowDeadOwner?: boolean } = {},
): Promise<WorkflowRun> {
  const run = await host.readRun(runId)
  if (run === undefined) fail(`run "${runId}" is unsigned, modified, or unreadable`)
  if (run.session !== host.session) {
    const executing = host.sessionExecuting?.(run.session) ?? true
    if (!executing && options.allowDeadOwner === true) return run
    fail(`run "${runId}" belongs to another session; it can be viewed but not changed here`)
  }
  return run
}

/** Stable identity of one requested mutation; the same requestId must not describe another. */
function mutationFingerprint(
  operation: WorkflowsMutationOperation,
  request: WorkflowsToolRequest,
): string {
  return JSON.stringify([
    operation,
    request.definitionId ?? null,
    request.runId ?? null,
    request.change ?? null,
    request.task ?? null,
    request.section ?? null,
    request.requestOwnerOverride === true ? true : null,
  ])
}

function abortReason(signal: AbortSignal): string {
  const reason: unknown = signal.reason
  if (typeof reason === 'string' && reason.trim() !== '') return reason
  if (reason instanceof Error && reason.message.trim() !== '') return reason.message
  return 'the workflow mutation was cancelled'
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) throw new Error(abortReason(signal))
}

function throwIfStopped(host: WorkflowsToolHost, signal: AbortSignal | undefined): void {
  throwIfAborted(signal)
  if (host.mutationStopped?.() === true) throw new Error('the workflow mutation was stopped')
}

/** Queue one mutation through the host capability and serialize its immediate receipt. */
function queueMutation(
  host: WorkflowsToolHost,
  operation: WorkflowsMutationOperation,
  request: WorkflowsToolRequest,
  admit: (signal: AbortSignal, requestId: string) => Promise<WorkflowsMutationAdmission>,
): string {
  const enqueue = host.enqueueWorkflowsMutation
  if (enqueue === undefined) fail('this host cannot queue workflow mutations')
  if (host.mutationStopped?.() === true) {
    fail('the workflow mutation was stopped before it was queued')
  }
  // Admission starts on a later timer, after this synchronous assignment.
  let requestId = ''
  const result = enqueue({
    scope: { workspace: host.workspace, session: host.session },
    ...(request.requestId === undefined ? {} : { requestId: request.requestId }),
    operation,
    fingerprint: mutationFingerprint(operation, request),
    admit: async (signal) => await admit(signal, requestId),
  })
  if (!result.ok) fail(result.message)
  requestId = result.receipt.requestId
  return JSON.stringify(result.receipt)
}

/** The admission half of a start: bounded run-limit check, user confirmation, durable start. */
async function admitStartRun(
  host: WorkflowsToolHost,
  definition: Definition,
  at: number,
  selection:
    | {
        readonly change?: string
        readonly task?: string
        readonly section?: string
      }
    | undefined,
  signal?: AbortSignal,
  requestId?: string,
  requestOwnerOverride?: boolean,
): Promise<{ readonly run: WorkflowRun; readonly firstStep: string; readonly reused?: boolean }> {
  throwIfStopped(host, signal)
  const maxRuns = host.maxRuns ?? 20
  // A review start is bounded by the plan, not by the run history, so it
  // reads no store listing for the generic limit.
  if (definition.settings.gate !== 'review') {
    const runs = await host.listRuns()
    throwIfStopped(host, signal)
    if (liveSlotCount(runs) >= maxRuns) {
      fail(`the run limit (${String(maxRuns)}) is reached; finish or cancel an open run first`)
    }
  }
  throwIfStopped(host, signal)
  if (definition.settings.risk === 'high' && !(await confirmHighRisk(host, definition.name))) {
    fail(`the high-risk start of "${definition.id}" needs a direct user yes; nothing started`)
  }
  throwIfStopped(host, signal)
  if (signal === undefined && requestId === undefined) {
    if (requestOwnerOverride === true) {
      return await host.startRun(definition, at, selection, { requestOwnerOverride: true })
    }
    return await host.startRun(definition, at, selection)
  }
  return await host.startRun(definition, at, selection, {
    ...(signal === undefined ? {} : { signal }),
    ...(requestId === undefined ? {} : { requestId }),
    ...(requestOwnerOverride === true ? { requestOwnerOverride: true } : {}),
  })
}

/** Execute one tool action. */
export async function executeWorkflowsTool(
  value: unknown,
  host: WorkflowsToolHost,
  requestedAt?: number,
): Promise<string> {
  let request: WorkflowsToolRequest
  try {
    request = parseWorkflowsToolArgs(value)
  } catch (error) {
    const rawAction =
      typeof value === 'object' && value !== null && !Array.isArray(value)
        ? (value as { readonly action?: unknown }).action
        : undefined
    if (
      typeof rawAction === 'string' &&
      (rawAction === 'execution_begin' ||
        rawAction === 'execution_status' ||
        rawAction === 'execution_stop')
    ) {
      return serializeExecutionResponse(
        executionFailure(
          'OWNER_DECISION_REQUIRED',
          error instanceof Error ? error.message : String(error),
          { details: { field: 'arguments' } },
        ),
      )
    }
    throw error
  }
  const at = requestedAt ?? host.now?.() ?? Date.now()
  switch (request.action) {
    case 'list': {
      const lines = host.definitions.map(
        (definition) =>
          `- ${definition.id} (${definition.settings.risk}, ${definition.trigger.mode}, ${
            definition.settings.allowModelStart ? 'model-start allowed' : 'user-started'
          })`,
      )
      return bounded(lines.length === 0 ? 'no definitions are installed' : lines.join('\n'))
    }
    case 'start': {
      if (request.all === true) return await startDueReviews(host, at)
      if (request.definitionId === undefined) fail('start needs a definitionId')
      if (!CHANGE_NAME.test(request.definitionId))
        fail('definitionId must be a plain id, not a script or path')
      const definition = definitionById(host, request.definitionId)
      if (!definition.settings.allowModelStart) {
        fail(
          `definition "${definition.id}" refuses a model start; the user must run /workflows run ${definition.id}`,
        )
      }
      if (request.requestOwnerOverride === true) {
        const reviewStep = definition.steps.find((step) => step.executor === 'review')
        if (reviewStep === undefined) {
          fail(`requestOwnerOverride is available only to a review start, not "${definition.id}"`)
        }
        const taskScoped = reviewStep.review?.scope === 'task'
        if (taskScoped && request.task === undefined && request.section === undefined) {
          fail(
            'requestOwnerOverride needs one explicit task or section selector for a task-scoped review',
          )
        }
        if (!taskScoped && (request.task !== undefined || request.section !== undefined)) {
          fail(`definition "${definition.id}" reviews the whole scope; omit task and section`)
        }
      }
      const selection =
        request.change === undefined && request.task === undefined && request.section === undefined
          ? undefined
          : {
              ...(request.change === undefined ? {} : { change: request.change }),
              ...(request.task === undefined ? {} : { task: request.task }),
              ...(request.section === undefined ? {} : { section: request.section }),
            }
      if (host.enqueueWorkflowsMutation !== undefined) {
        return queueMutation(host, 'start', request, async (signal, requestId) => {
          const started = await admitStartRun(
            host,
            definition,
            at,
            selection,
            signal,
            requestId,
            request.requestOwnerOverride === true,
          )
          const failedStep = started.run.steps.find((step) => step.state === 'failed')
          if (failedStep !== undefined || started.run.status === 'failed') {
            return {
              status: 'failed',
              reason:
                failedStep?.reason ??
                started.run.reason ??
                `run ${started.run.id} failed before its reviewer started`,
            }
          }
          if (started.run.status === 'cancelled') {
            return {
              status: 'cancelled',
              reason:
                started.run.reason ??
                `run ${started.run.id} was cancelled before its receipt was published`,
            }
          }
          if (started.run.status === 'interrupted') {
            return {
              status: 'failed',
              reason:
                started.run.reason ??
                `run ${started.run.id} was interrupted before its receipt was published`,
            }
          }
          return {
            status: 'accepted',
            runId: started.run.id,
            stepId: started.firstStep,
            phase: 'admitted',
          }
        })
      }
      const started = await admitStartRun(
        host,
        definition,
        at,
        selection,
        undefined,
        undefined,
        request.requestOwnerOverride === true,
      )
      return `run ${started.run.id} started at step "${started.firstStep}"`
    }
    case 'resume': {
      if (request.runId === undefined) fail('resume needs a runId')
      const runId = request.runId
      if (host.enqueueWorkflowsMutation !== undefined) {
        return queueMutation(host, 'resume', request, async (signal, requestId) => {
          throwIfStopped(host, signal)
          await sessionRun(host, runId)
          throwIfStopped(host, signal)
          const resumed = await host.resumeRun(runId, at, { signal, requestId })
          if (resumed.run.status === 'failed') {
            return {
              status: 'failed',
              reason:
                resumed.run.steps.find((step) => step.state === 'failed')?.reason ??
                resumed.run.reason ??
                `run ${runId} failed before its resume was admitted`,
            }
          }
          if (resumed.run.status === 'cancelled') {
            return {
              status: 'cancelled',
              reason:
                resumed.run.steps.find((step) => step.state === 'failed')?.reason ??
                resumed.run.reason ??
                `run ${runId} was cancelled before its resume was admitted`,
            }
          }
          return { status: 'accepted', runId, stepId: resumed.stepId, phase: 'admitted' }
        })
      }
      await sessionRun(host, runId)
      const resumed = await host.resumeRun(runId, at)
      return `run ${runId} resumed at step "${resumed.stepId}"`
    }
    case 'status': {
      if (request.runId === undefined) fail('status needs a runId')
      // A status read never retries a failed recovery: the durable state is
      // reported as written, and the next eligible engine event still owns it.
      if (host.readRunForStatus === undefined) {
        fail('status needs an authenticated run lookup')
      }
      const run = await host.readRunForStatus(request.runId)
      if (run === undefined) fail(`run "${request.runId}" is not authenticated`)
      const current = run.steps.find((step) => step.state === 'open' || step.state === 'blocked')
      // The liveness token follows the unchanged prefix so an older parser keeps
      // reading the same run, status, name, and next-step fields.
      const liveness = host.reviewLiveness?.(run)
      const livenessText =
        liveness === undefined
          ? ''
          : `; review ${
              liveness.state === 'live'
                ? `live (attempt ${String(liveness.attempt ?? 1)})`
                : liveness.state === 'waiting'
                  ? `waiting on ${liveness.waitingOn ?? 'a live review'}`
                  : `orphaned${liveness.reason === undefined ? '' : `: ${liveness.reason}`}`
            }`
      const definition = host.definitions.find((entry) => entry.id === run.definition.id)
      const reviewStepIds = new Set(
        (definition?.steps ?? [])
          .filter((step) => step.executor === 'review')
          .map((step) => step.id),
      )
      const review =
        (current !== undefined && reviewStepIds.has(current.id)
          ? run.steps.find((step) => step.id === current.id)
          : undefined) ??
        run.steps.find(
          (step) =>
            reviewStepIds.has(step.id) && (step.state === 'open' || step.state === 'blocked'),
        ) ??
        [...run.steps].reverse().find((step) => reviewStepIds.has(step.id)) ??
        run.steps.find(
          (step) =>
            step.id === current?.id &&
            (step.reviewMode !== undefined ||
              step.fallbackReason !== undefined ||
              (step.phases !== undefined && Object.keys(step.phases).length > 0)),
        ) ??
        run.steps.find(
          (step) =>
            (step.state === 'open' || step.state === 'blocked') &&
            (step.reviewMode !== undefined ||
              (step.phases !== undefined && Object.keys(step.phases).length > 0)),
        ) ??
        run.steps.find(
          (step) =>
            step.reviewMode !== undefined ||
            (step.phases !== undefined && Object.keys(step.phases).length > 0),
        )
      const diagnostics: string[] = []
      if (review !== undefined) {
        const mode =
          review.reviewMode === 'snapshot' || review.reviewMode === 'live'
            ? review.reviewMode
            : undefined
        const category = snapshotFallbackCategoryOf(review.fallbackReason)
        const coverageObligation =
          review.phases?.coverageAt !== undefined ||
          run.steps.some((step) => step.id === 'complete-review') ||
          (definition?.steps ?? []).some(
            (step) =>
              step.evidence?.kind === 'check' && step.evidence.source === 'task-review-coverage',
          )
        const measured = Object.entries(reviewDurationsView(review.phases, coverageObligation))
          .map(
            ([interval, value]) =>
              `${interval}=${value === 'unknown' ? 'unknown' : `${String(value)}ms`}`,
          )
          .join(' ')
        diagnostics.push(
          `mode ${mode ?? 'unknown'}${category === undefined ? '' : ` (${category})`}`,
        )
        if (measured !== '') diagnostics.push(`cycle ${measured}`)
      }
      const integrationState =
        host.integrationState === undefined
          ? undefined
          : await host.integrationState(run).catch(() => undefined)
      return bounded(
        `run ${run.id} [${run.status}] ${run.definition.name} (${run.definition.id}); next ${current?.id ?? 'end'}${livenessText}; ${run.steps
          .map(
            (step) =>
              `${step.id}:${step.state}${
                step.attempts === undefined ? '' : ` (attempts ${String(step.attempts)})`
              }`,
          )
          .join(' ')}${diagnostics.length === 0 ? '' : `; review ${diagnostics.join('; ')}`}${
          integrationState === undefined ? '' : `; merge ${integrationState}`
        }`,
      )
    }
    case 'evidence': {
      if (
        request.runId === undefined ||
        request.stepId === undefined ||
        request.evidence === undefined
      ) {
        fail('evidence needs a runId, a stepId, and {kind, ref}; a text claim is not evidence')
      }
      const run = await sessionRun(host, request.runId)
      const step = host.definitions
        .find((definition) => definition.id === run.definition.id)
        ?.steps.find((entry) => entry.id === request.stepId)
      if (step === undefined || step.evidence === undefined)
        fail('the step has no evidence contract')
      if (request.evidence.kind !== step.evidence.kind) {
        fail(`the evidence kind must be "${step.evidence.kind}"`)
      }
      const context: EvidenceContext = {
        workspace: host.workspace,
        values: run.context,
        ...(host.evidenceContext === undefined ? {} : host.evidenceContext(run, step)),
      }
      const checked = await verifyEvidence(step.evidence, context)
      if (!checked.ok) {
        fail(
          `the host verifier refused the evidence: ${checked.failure.reason} (${checked.failure.detail})`,
        )
      }
      // The submitted reference must be the evidence the host just verified.
      const ref = request.evidence.ref.replaceAll('\\', '/').replace(/^\.\//u, '')
      if (
        ref === '' ||
        ref.startsWith('/') ||
        /^[A-Za-z]:\//u.test(ref) ||
        ref.split('/').some((part) => part === '..')
      ) {
        fail(`the evidence reference "${request.evidence.ref}" is not workspace-relative`)
      }
      const accepted = new Set<string>()
      for (const path of collectEvidencePaths(step.evidence, context)) {
        accepted.add(path.replaceAll('\\', '/').replace(/^\.\//u, ''))
      }
      for (const childRef of await verifiedReferences(step.evidence, context)) {
        accepted.add(childRef)
      }
      if (checked.evidence.path !== undefined) {
        accepted.add(checked.evidence.path.replaceAll('\\', '/'))
      }
      if (checked.evidence.callId !== undefined) accepted.add(checked.evidence.callId)
      if (typeof checked.evidence.answer === 'string') accepted.add(checked.evidence.answer)
      if (!accepted.has(ref)) {
        fail(
          `the submitted reference "${request.evidence.ref}" is not the host-verified evidence for step "${request.stepId}"`,
        )
      }
      return `evidence verified for step "${request.stepId}"`
    }
    case 'adopt': {
      if (request.change === undefined) fail('adopt needs a change name')
      if (!CHANGE_NAME.test(request.change)) {
        fail('change must be a plain change name, not a script or path')
      }
      const adopted = await adoptChange({
        workspace: host.workspace,
        change: request.change,
        auth: host.auth,
        ...(host.questions === undefined ? {} : { questions: host.questions }),
        ...(host.now === undefined ? {} : { now: host.now() }),
      })
      if (!adopted.ok) fail(adopted.reason)
      return `change "${request.change}" adopted`
    }
    case 'note': {
      if (
        request.change === undefined ||
        request.task === undefined ||
        request.status === undefined
      ) {
        fail('note needs a change, a task (text or stable id), and a status')
      }
      if (!CHANGE_NAME.test(request.change)) {
        fail('change must be a plain change name, not a script or path')
      }
      if (host.note === undefined) fail('this host cannot record a progress note')
      return host.note({
        change: request.change,
        task: request.task,
        status: request.status,
        ...(request.reason === undefined ? {} : { reason: request.reason }),
      })
    }
    case 'cancel': {
      if (request.runId === undefined) fail('cancel needs a runId')
      const runId = request.runId
      if (host.enqueueWorkflowsMutation !== undefined) {
        return queueMutation(host, 'cancel', request, async (signal, requestId) => {
          throwIfStopped(host, signal)
          await sessionRun(host, runId, { allowDeadOwner: true })
          throwIfStopped(host, signal)
          const cancelledRun = await host.cancelRun(runId, at, { signal, requestId })
          if (cancelledRun.status === 'failed') {
            return {
              status: 'failed',
              reason:
                cancelledRun.steps.find((step) => step.state === 'failed')?.reason ??
                cancelledRun.reason ??
                `run ${runId} could not be cancelled`,
            }
          }
          return { status: 'accepted', runId: cancelledRun.id, phase: 'cancelled' }
        })
      }
      await sessionRun(host, runId, { allowDeadOwner: true })
      await host.cancelRun(runId, at)
      return `run ${runId} cancelled`
    }
    case 'execution_begin':
    case 'execution_status':
    case 'execution_stop': {
      const caller: ExecutionCaller = host.executionCaller ?? {
        sessionId: host.session,
        workspace: host.workspace,
      }
      const execution = host.execution
      if (execution === undefined) {
        return serializeExecutionResponse(
          executionFailure(
            'CAPABILITY_UNAVAILABLE',
            'continuous execution is not available on this Host',
          ),
        )
      }
      if (request.action === 'execution_begin') {
        if (request.scope === undefined || request.completion === undefined) {
          fail('execution_begin needs a scope and a completion boundary')
        }
        return serializeExecutionResponse(
          await execution.begin(caller, {
            scope: request.scope,
            completion: request.completion,
            ...(request.parallel === undefined ? {} : { parallel: request.parallel }),
          }),
        )
      }
      if (request.executionId === undefined) fail(`${request.action} needs an executionId`)
      if (request.action === 'execution_status') {
        return serializeExecutionResponse(
          await execution.status(caller, {
            executionId: request.executionId,
            ...(request.offset === undefined ? {} : { offset: request.offset }),
          }),
        )
      }
      return serializeExecutionResponse(
        await execution.stop(caller, { executionId: request.executionId }),
      )
    }
    case 'integration_enqueue':
    case 'integration_status':
    case 'integration_verify':
    case 'integration_integrate': {
      if (host.orchestration === undefined) {
        return serializeOrchestrationResponse({
          ok: false,
          code: 'CAPABILITY_UNAVAILABLE',
          reason: 'Change Lead orchestration is not available on this Host',
        })
      }
      if (request.action === 'integration_enqueue') {
        if (request.base === undefined) fail('integration_enqueue needs a target base')
        return serializeOrchestrationResponse(
          await host.orchestration.enqueueIntegrationBatches({
            base: request.base,
            ...(request.changes === undefined ? {} : { changes: request.changes }),
          }),
        )
      }
      if (request.action === 'integration_status') {
        return serializeOrchestrationResponse(
          await host.orchestration.integrationQueueStatus(
            request.batchId === undefined ? {} : { batchId: request.batchId },
          ),
        )
      }
      if (request.action === 'integration_verify') {
        if (request.batchId === undefined) fail('integration_verify needs a batchId')
        return serializeOrchestrationResponse(
          await host.orchestration.verifyIntegrationBatch({ batchId: request.batchId }),
        )
      }
      if (request.change === undefined || request.base === undefined) {
        fail('integration_integrate needs a change and a target base')
      }
      return serializeOrchestrationResponse(
        await host.orchestration.integrateChange({
          change: request.change,
          base: request.base,
          ...(request.batchId === undefined ? {} : { batchId: request.batchId }),
        }),
      )
    }
  }
}

const MAX_EXECUTION_RESPONSE_CHARS = 16_000

/** Serialize one bounded execution response for the existing text tool transport. */
function serializeExecutionResponse(response: ExecutionResponse<unknown>): string {
  const text = JSON.stringify(response)
  if (text.length <= MAX_EXECUTION_RESPONSE_CHARS) return text
  if (
    typeof response === 'object' &&
    response !== null &&
    !Array.isArray(response) &&
    (response as { readonly ok?: unknown }).ok === true
  ) {
    const record = response as Record<string, unknown>
    const portfolio = record.changePortfolio
    if (typeof portfolio === 'object' && portfolio !== null) {
      const view = portfolio as {
        readonly offset?: unknown
        readonly nextOffset?: unknown
        readonly totalChanges?: unknown
        readonly changes?: { readonly items?: unknown; readonly total?: unknown }
      }
      const items = Array.isArray(view.changes?.items) ? view.changes.items : []
      if (items.length > 1) {
        const originalOffset = typeof view.offset === 'number' ? view.offset : 0
        const total =
          typeof view.changes?.total === 'number'
            ? view.changes.total
            : typeof view.totalChanges === 'number'
              ? view.totalChanges
              : items.length
        for (let keep = items.length - 1; keep >= 1; keep -= 1) {
          const kept = items.slice(0, keep)
          const nextOffset = originalOffset + keep < total ? originalOffset + keep : undefined
          const compressedPortfolio: Record<string, unknown> = {
            ...(portfolio as Record<string, unknown>),
            changes: {
              ...(view.changes as Record<string, unknown>),
              items: kept,
              truncated: true,
            },
            offset: originalOffset,
          }
          if (nextOffset === undefined) delete compressedPortfolio.nextOffset
          else compressedPortfolio.nextOffset = nextOffset
          const candidate = JSON.stringify({
            ...record,
            changePortfolio: compressedPortfolio,
            bounded: true,
            omitted: { changePortfolio: items.length - keep },
          })
          if (candidate.length <= MAX_EXECUTION_RESPONSE_CHARS) return candidate
        }
      }
    }
    const boundedFields = [
      'outcomes',
      'units',
      'lanes',
      'assignments',
      'assessmentsDue',
      'blockers',
    ] as const
    for (const cap of [8, 6, 4, 3, 2, 1, 0]) {
      const compact: Record<string, unknown> = { ...record }
      const omitted: Record<string, number> = {}
      for (const field of boundedFields) {
        const value = record[field]
        if (Array.isArray(value) && value.length > cap) {
          compact[field] = value.slice(0, cap)
          omitted[field] = value.length - cap
        }
      }
      if (Object.keys(omitted).length === 0) continue
      compact.bounded = true
      compact.omitted = omitted
      const candidate = JSON.stringify(compact)
      if (candidate.length <= MAX_EXECUTION_RESPONSE_CHARS) return candidate
    }
  }
  return JSON.stringify(
    executionFailure(
      'INTERNAL_ERROR',
      'the execution response exceeded the bounded tool transport limit',
      { retryable: true },
    ),
  )
}

/** Serialize one bounded orchestration/queue response for the existing text tool transport. */
function serializeOrchestrationResponse(response: unknown): string {
  let text: string
  try {
    text = JSON.stringify(response)
  } catch {
    text = JSON.stringify({
      ok: false,
      code: 'INTERNAL_ERROR',
      reason: 'the orchestration response is not serializable',
    })
  }
  if (typeof text !== 'string') text = 'null'
  if (text.length <= MAX_EXECUTION_RESPONSE_CHARS) return text
  return JSON.stringify({
    ok: false,
    code: 'INTERNAL_ERROR',
    reason: 'the orchestration response exceeded the bounded tool transport limit',
  })
}
