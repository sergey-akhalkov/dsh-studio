import { createHash } from 'node:crypto'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { samePath } from './checkout.js'
import type { CommandRunner } from './command.js'
import { type BacklogConfig, readBacklogConfig, trackerBoundaryError } from './config.js'
import { publishStageReport, readIssueSessionMarker, transitionIssueLabels } from './publisher.js'
import type { ScheduleApi, ScheduleTask } from './schedule.js'
import { listAllTasks, registryIdOf } from './schedule.js'
import {
  acquireIssueDispatch,
  appendJournalEntry,
  bindIssueTask,
  type IssueBinding,
  type IssueDeliveryRecord,
  issueBindingFile,
  listIssueBindings,
  readIdentity,
  readIssueBinding,
  reconcileExpiration,
  recordIssueSession,
  releaseIssueDispatch,
  reserveIssueBinding,
  suspendIssueBinding,
  updateIssueBinding,
  withStateLock,
} from './state.js'

/**
 * Persistent issue sessions: one dedicated `new_once` task per participating
 * issue, one local binding authoritative over the public routing marker, and
 * queued deliveries serialized per issue while independent issues run in
 * parallel. Restart never silently creates a replacement conversation.
 */

export const ISSUE_TASK_TITLE_PREFIX = 'Backlog issue #'
export const ISSUE_TASK_RRULE = 'DTSTART:20260101T000000Z\nRRULE:FREQ=YEARLY;INTERVAL=99'

const ISSUE_TASK_MARKER =
  /\[dsh-studio:backlog-issue registry=([0-9a-f]{16}) issue=(\d+) checkout=([^\]\s]+)\]/u

export function issueTaskTitle(issue: number): string {
  return `${ISSUE_TASK_TITLE_PREFIX}${String(issue)}`
}

export function issueTaskMarker(input: {
  readonly registry: string
  readonly issue: number
  readonly checkoutPath: string
}): string {
  return `[dsh-studio:backlog-issue registry=${input.registry} issue=${String(input.issue)} checkout=${encodeURIComponent(input.checkoutPath)}]`
}

function issueTaskMarkerOf(
  task: ScheduleTask,
): { readonly registry: string; readonly issue: number; readonly checkout: string } | undefined {
  const match = typeof task.prompt === 'string' ? ISSUE_TASK_MARKER.exec(task.prompt) : null
  if (
    match === null ||
    match[1] === undefined ||
    match[2] === undefined ||
    match[3] === undefined
  ) {
    return undefined
  }
  try {
    return { registry: match[1], issue: Number(match[2]), checkout: decodeURIComponent(match[3]) }
  } catch {
    return undefined
  }
}

function isActive(task: ScheduleTask): boolean {
  return task.status === undefined || task.status === 'active'
}

export interface IssueTaskInput {
  readonly root: string
  readonly registryRoot: string
  readonly repository: string
  readonly issue: number
  readonly schedule: ScheduleApi
  readonly actorSessionId?: string
  readonly signal?: AbortSignal
  readonly now?: () => number
  readonly promptHeader?: string
}

export interface IssueTaskResult {
  readonly binding: IssueBinding
  readonly taskId: string
  readonly created: boolean
}

/**
 * Reserve the issue before creating its dedicated `new_once` task. A retry
 * reconciles the recorded task, or an interrupted task carrying the issue
 * marker, instead of creating another conversation.
 */
async function ensureIssueTaskLocked(input: IssueTaskInput): Promise<IssueTaskResult> {
  const reservation = await reserveIssueBinding({
    root: input.root,
    repository: input.repository,
    issue: input.issue,
    checkout: input.root,
    ...(input.now === undefined ? {} : { now: input.now }),
  })
  const registry = registryIdOf(input.registryRoot)
  const tasks = await listAllTasks(input.schedule, input.signal)
  let binding = reservation.binding
  if (binding.status === 'suspended') {
    throw new Error(
      `backlog: issue #${String(input.issue)} automatic delivery is suspended: ${binding.blockedReason ?? 'recovery is required'}`,
    )
  }
  if (binding.taskId !== undefined) {
    const bound = tasks.find((task) => task.id === binding.taskId)
    if (bound === undefined || !isActive(bound)) {
      await suspendIssueBinding(
        input.root,
        input.issue,
        `the bound issue task ${binding.taskId} is missing or inactive; recover it without creating a replacement session`,
      )
      throw new Error(
        `backlog: the bound issue task ${binding.taskId} of issue #${String(input.issue)} is missing or inactive; automatic delivery is suspended until the owner recovers it`,
      )
    }
    const marker = issueTaskMarkerOf(bound)
    if (
      marker === undefined ||
      marker.registry !== registry ||
      marker.issue !== input.issue ||
      marker.checkout !== input.root
    ) {
      await suspendIssueBinding(
        input.root,
        input.issue,
        `the bound issue task ${binding.taskId} does not match this issue and checkout`,
      )
      throw new Error(
        `backlog: the bound issue task ${binding.taskId} of issue #${String(input.issue)} is inconsistent with this checkout; automatic delivery is suspended`,
      )
    }
    if (binding.sessionId === undefined && bound.sessionId !== undefined) {
      binding = await recordTaskSession(input.root, input.issue, bound.sessionId, input.now)
    } else if (
      binding.sessionId !== undefined &&
      bound.sessionId !== undefined &&
      bound.sessionId !== binding.sessionId
    ) {
      const reason = `the bound issue task ${binding.taskId} reports session "${bound.sessionId}", which conflicts with the locally bound session "${binding.sessionId}"`
      await suspendIssueBinding(input.root, input.issue, reason)
      throw new Error(
        `backlog: issue #${String(input.issue)} automatic delivery is suspended: ${reason}`,
      )
    }
    return { binding, taskId: bound.id, created: false }
  }
  const existingTask = tasks.find((task) => {
    const marker = issueTaskMarkerOf(task)
    return (
      marker !== undefined &&
      marker.registry === registry &&
      marker.issue === input.issue &&
      marker.checkout === input.root &&
      isActive(task)
    )
  })
  if (existingTask !== undefined) {
    binding = await bindIssueTask(input.root, input.issue, existingTask.id)
    if (binding.sessionId === undefined && existingTask.sessionId !== undefined) {
      binding = await recordTaskSession(input.root, input.issue, existingTask.sessionId, input.now)
    } else if (
      binding.sessionId !== undefined &&
      existingTask.sessionId !== undefined &&
      existingTask.sessionId !== binding.sessionId
    ) {
      const reason = `the issue task ${existingTask.id} reports session "${existingTask.sessionId}", which conflicts with the locally bound session "${binding.sessionId}"`
      await suspendIssueBinding(input.root, input.issue, reason)
      throw new Error(
        `backlog: issue #${String(input.issue)} automatic delivery is suspended: ${reason}`,
      )
    }
    return { binding, taskId: existingTask.id, created: false }
  }
  const marker = issueTaskMarker({
    registry,
    issue: input.issue,
    checkoutPath: input.root,
  })
  const prompt = [
    input.promptHeader ??
      `Persistent issue session for ${input.repository} issue #${String(input.issue)}.`,
    'Deliver every stage, follow-up, and pull-request discussion for this issue in this one conversation; never start a second issue session.',
    `Task marker: ${marker}.`,
  ].join(' ')
  const created = await input.schedule.create(
    {
      title: issueTaskTitle(input.issue),
      prompt,
      timing: { kind: 'rrule', rrule: ISSUE_TASK_RRULE },
      target: { kind: 'new_once', create: { cwd: input.root } },
    },
    input.actorSessionId,
    input.signal,
  )
  binding = await bindIssueTask(input.root, input.issue, created.id)
  if (binding.sessionId === undefined && created.sessionId !== undefined) {
    binding = await recordTaskSession(input.root, input.issue, created.sessionId, input.now)
  }
  return { binding, taskId: created.id, created: true }
}

/** Record the task's first session; a conflict with another issue suspends this binding. */
async function recordTaskSession(
  root: string,
  issue: number,
  sessionId: string,
  now?: () => number,
): Promise<IssueBinding> {
  try {
    return await recordIssueSession(root, issue, sessionId, now)
  } catch (error) {
    await suspendIssueBinding(root, issue, error instanceof Error ? error.message : String(error))
    throw error
  }
}

/**
 * Serialize one issue's reservation, task creation, and binding reconciliation
 * across concurrent selectors so one issue never creates two conversations.
 */
export async function ensureIssueTask(input: IssueTaskInput): Promise<IssueTaskResult> {
  return withStateLock(
    `${issueBindingFile(input.root, input.issue)}.task`,
    () => ensureIssueTaskLocked(input),
    { staleMs: 30_000 },
  )
}

/** Verify a public routing hint against the authoritative local binding. */
export function verifyIssueSessionMarker(input: {
  readonly body: string | undefined
  readonly binding: IssueBinding | undefined
  readonly repository: string
  readonly issue: number
  readonly checkout: string
}): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
  if (input.body === undefined) return { ok: true }
  const parsed = readIssueSessionMarker(input.body)
  if (!parsed.ok) return parsed
  if (parsed.sessionId === undefined) return { ok: true }
  const binding = input.binding
  if (
    binding === undefined ||
    binding.sessionId === undefined ||
    binding.taskId === undefined ||
    binding.repository !== input.repository ||
    binding.issue !== input.issue ||
    binding.checkout !== input.checkout
  ) {
    return {
      ok: false,
      reason:
        'the public sessionId marker has no matching locally owned repository, issue, task, session, and checkout evidence',
    }
  }
  if (binding.sessionId !== parsed.sessionId) {
    return {
      ok: false,
      reason:
        'the public sessionId marker conflicts with the locally bound session; it cannot redirect delivery',
    }
  }
  return { ok: true }
}

/** One delivery destination: the Host session controller prompt seam. */
export const ISSUE_SESSION_SERVICE_UNAVAILABLE =
  'The Host session controller service is unavailable; enable the Host session service and start a fresh session before dispatching the owner request'

export interface IssueSessionApi {
  readonly prompt: (
    request: {
      readonly requestId: string
      readonly sessionId: string
      readonly mode: 'queue'
      readonly content: readonly { readonly type: 'text'; readonly text: string }[]
    },
    signal?: AbortSignal,
  ) => Promise<{ readonly accepted: true }>
  readonly list?: () => Promise<{
    readonly items: readonly {
      readonly sessionId?: string
      readonly id?: string
      readonly status?: string
      readonly archived?: boolean
      readonly cwd?: string
      readonly taskId?: string
    }[]
  }>
  /** Establish the first session of a new_once issue task. */
  readonly create?: (
    request: {
      readonly requestId: string
      readonly cwd: string
      readonly content: readonly { readonly type: 'text'; readonly text: string }[]
    },
    signal?: AbortSignal,
  ) => Promise<{ readonly sessionId: string }>
}

export interface IssueDeliveryInput {
  readonly root: string
  readonly repository: string
  readonly issue: number
  readonly stage: string
  /** The stable GitHub event or revision identity that prompted this delivery. */
  readonly event: string
  readonly prompt: string
  readonly runId?: string
  readonly session: IssueSessionApi
  /** The latest public issue description, when the marker must be checked. */
  readonly issueBody?: string
  readonly ttlMs?: number
  readonly waitMs?: number
  readonly now?: () => number
  readonly signal?: AbortSignal
}

export interface IssueDeliveryResult {
  readonly deliveryId: string
  readonly status: IssueDeliveryRecord['status']
  readonly sessionId: string
  readonly repeated: boolean
}

function deliveryIdOf(issue: number, stage: string, event: string): string {
  const digest = createHash('sha256').update(`${stage}\n${event}`).digest('hex').slice(0, 16)
  return `${String(issue)}/${stage}/${digest}`
}

async function sessionProblem(
  session: IssueSessionApi,
  binding: IssueBinding,
): Promise<string | undefined> {
  if (session.list === undefined) return undefined
  let listed: Awaited<ReturnType<NonNullable<IssueSessionApi['list']>>>
  try {
    listed = await session.list()
  } catch (error) {
    return `the bound issue session could not be listed (${error instanceof Error ? error.message : String(error)}); delivery is suspended without a replacement`
  }
  const sessionId = binding.sessionId
  if (sessionId === undefined) return 'the issue has no recorded session; delivery is suspended'
  const found = listed.items.find((entry) => (entry.sessionId ?? entry.id ?? '') === sessionId)
  if (found === undefined) {
    return `the bound session ${sessionId} is missing; delivery is suspended without creating a replacement`
  }
  if (
    found.archived === true ||
    found.status === 'archived' ||
    found.status === 'deleted' ||
    found.status === 'missing'
  ) {
    return `the bound session ${sessionId} is archived or unavailable; delivery is suspended without creating a replacement`
  }
  if (found.cwd !== undefined && found.cwd !== binding.checkout) {
    return `the bound session ${sessionId} belongs to another checkout; delivery is suspended`
  }
  if (
    found.taskId !== undefined &&
    binding.taskId !== undefined &&
    found.taskId !== binding.taskId
  ) {
    return `the bound session ${sessionId} does not belong to the issue task ${binding.taskId}; delivery is suspended`
  }
  return undefined
}

/**
 * Deliver one stage request or remark to the issue's persistent session. The
 * delivery key is stable per stage and event; a replay returns the recorded
 * result, a missing or inconsistent session suspends the issue, and same-issue
 * deliveries serialize while different issues proceed independently.
 */
export async function deliverIssueWork(input: IssueDeliveryInput): Promise<IssueDeliveryResult> {
  if (input.stage.trim() === '') throw new Error('backlog: an issue delivery needs a stage')
  if (input.event.trim() === '')
    throw new Error('backlog: an issue delivery needs an event identity')
  if (input.prompt.trim() === '') throw new Error('backlog: an issue delivery needs a prompt')
  const clock = input.now ?? Date.now
  const deliveryId = deliveryIdOf(input.issue, input.stage, input.event)
  let binding = await readIssueBinding(input.root, input.issue)
  if (binding === undefined) {
    throw new Error(
      `backlog: issue #${String(input.issue)} has no persistent binding; create its task before delivery`,
    )
  }
  const marker = verifyIssueSessionMarker({
    body: input.issueBody,
    binding,
    repository: input.repository,
    issue: input.issue,
    checkout: input.root,
  })
  if (!marker.ok) {
    await suspendIssueBinding(input.root, input.issue, marker.reason)
    throw new Error(`backlog: issue #${String(input.issue)} delivery refused: ${marker.reason}`)
  }
  if (binding.status === 'suspended') {
    throw new Error(
      `backlog: issue #${String(input.issue)} automatic delivery is suspended: ${binding.blockedReason ?? 'recovery is required'}`,
    )
  }
  if (binding.repository !== input.repository || binding.checkout !== input.root) {
    throw new Error(
      `backlog: issue #${String(input.issue)} is bound to another repository or checkout; refusing delivery`,
    )
  }
  const existing = binding.deliveries.find((delivery) => delivery.id === deliveryId)
  if (existing?.status === 'confirmed' && binding.sessionId !== undefined) {
    return {
      deliveryId,
      status: existing.status,
      sessionId: existing.sessionId ?? binding.sessionId,
      repeated: true,
    }
  }
  const at = new Date(clock()).toISOString()
  binding = await updateIssueBinding(input.root, input.issue, (current) => {
    if (current.status === 'suspended') return current
    const found = current.deliveries.find((delivery) => delivery.id === deliveryId)
    if (found !== undefined) {
      if (found.status === 'confirmed') return current
      return {
        ...current,
        deliveries: current.deliveries.map((delivery) =>
          delivery.id === deliveryId ? { ...delivery, status: 'queued', updatedAt: at } : delivery,
        ),
        updatedAt: at,
      }
    }
    const record: IssueDeliveryRecord = {
      id: deliveryId,
      stage: input.stage,
      event: input.event,
      attempt: `${String(clock())}-${createHash('sha256').update(deliveryId).digest('hex').slice(0, 8)}-${at}`,
      status: 'queued',
      prompt: input.prompt,
      createdAt: at,
      updatedAt: at,
    }
    return {
      ...current,
      stage: input.stage,
      deliveries: [...current.deliveries, record],
      updatedAt: at,
    }
  })
  if (binding.status === 'suspended') {
    throw new Error(
      `backlog: issue #${String(input.issue)} delivery suspended: ${binding.blockedReason ?? 'recovery is required'}`,
    )
  }
  const deadline = Date.now() + (input.waitMs ?? 30_000)
  const runId = input.runId ?? `issue-delivery-${String(input.issue)}`
  // An expired dispatch must be reconciled against the locally recorded
  // delivery/tracker state before a replacement is granted.
  await reconcileExpiration(input.root, {
    clock,
    confirm: async (_fact, unfinished) => {
      let confirmed = true
      for (const work of unfinished) {
        if (work.kind !== 'dispatch' || work.issue === undefined) {
          // This recovery path can verify deliveries only; claims and
          // publications keep the expired lease/run unreconciled.
          confirmed = false
          continue
        }
        const current = await readIssueBinding(input.root, work.issue)
        const prefix = `${String(work.issue)}/`
        const deliveryId = work.key.startsWith(prefix) ? work.key.slice(prefix.length) : work.key
        const recorded = current?.deliveries.find((delivery) => delivery.id === deliveryId)
        const verified = recorded?.status === 'confirmed' && current?.sessionId !== undefined
        await appendJournalEntry(input.root, {
          kind: 'dispatch',
          key: work.key,
          phase: verified ? 'confirmed' : 'refused',
          issue: work.issue,
          ...(work.owner === undefined ? {} : { owner: work.owner }),
          ...(work.attempt === undefined ? {} : { attempt: work.attempt }),
          data: {
            observed: recorded?.status ?? 'missing',
            delivery: deliveryId,
            verified,
          },
        })
      }
      return confirmed
    },
  })
  let acquired: Awaited<ReturnType<typeof acquireIssueDispatch>>
  for (;;) {
    acquired = await acquireIssueDispatch({
      root: input.root,
      issue: input.issue,
      delivery: deliveryId,
      runId,
      stage: input.stage,
      ttlMs: input.ttlMs ?? 10 * 60_000,
      taskId: binding.taskId,
      sessionId: binding.sessionId,
      now: clock,
    })
    if (acquired.acquired) break
    if (input.signal?.aborted === true) throw new Error('backlog: issue delivery was aborted')
    if (Date.now() >= deadline) {
      throw new Error(
        `backlog: issue #${String(input.issue)} has an active delivery; this delivery stays queued`,
      )
    }
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  try {
    binding = await readIssueBinding(input.root, input.issue)
    if (binding === undefined)
      throw new Error('backlog: the issue binding vanished before delivery')
    if (binding.status === 'suspended') {
      throw new Error(
        `backlog: issue #${String(input.issue)} delivery suspended: ${binding.blockedReason ?? 'recovery is required'}`,
      )
    }
    const sessionId = binding.sessionId
    let deliverySessionId = sessionId
    let established = false
    if (deliverySessionId === undefined) {
      if (input.session.create === undefined) {
        throw new Error(
          `backlog: issue #${String(input.issue)} has no first-delivery session yet; establish it through the new_once task before further deliveries`,
        )
      }
      const created = await input.session.create(
        {
          requestId: deliveryId,
          cwd: binding.checkout,
          content: [{ type: 'text', text: input.prompt }],
        },
        input.signal,
      )
      const createdId = created.sessionId
      if (typeof createdId !== 'string' || createdId.trim() === '') {
        throw new Error(
          `backlog: the first delivery of issue #${String(input.issue)} established no readable session id`,
        )
      }
      binding = await recordIssueSession(input.root, input.issue, createdId, clock)
      deliverySessionId = createdId
      established = true
    } else {
      const problem = await sessionProblem(input.session, binding)
      if (problem !== undefined) {
        await suspendIssueBinding(input.root, input.issue, problem)
        throw new Error(`backlog: issue #${String(input.issue)} delivery suspended: ${problem}`)
      }
    }
    if (!established) {
      await input.session.prompt(
        {
          requestId: deliveryId,
          sessionId: deliverySessionId,
          mode: 'queue',
          content: [{ type: 'text', text: input.prompt }],
        },
        input.signal,
      )
    }
    const confirmedAt = new Date(clock()).toISOString()
    await updateIssueBinding(input.root, input.issue, (current) => ({
      ...current,
      sessionId: deliverySessionId,
      status: current.status === 'reserved' ? 'active' : current.status,
      deliveries: current.deliveries.map((delivery) =>
        delivery.id === deliveryId
          ? {
              ...delivery,
              status: 'confirmed',
              sessionId: deliverySessionId,
              updatedAt: confirmedAt,
            }
          : delivery,
      ),
      updatedAt: confirmedAt,
    }))
    return { deliveryId, status: 'confirmed', sessionId: deliverySessionId, repeated: false }
  } finally {
    await releaseIssueDispatch(
      input.root,
      input.issue,
      deliveryId,
      runId,
      acquired.dispatch.attempt,
      clock,
    )
  }
}

export interface IssueStageAdvanceInput {
  readonly root: string
  readonly issue: number
  readonly stage: string
  readonly event: string
  readonly status: 'requested' | 'completed' | 'failed' | 'waiting'
  readonly change?: string
  readonly pullRequest?: number
  readonly report?: string
  readonly now?: () => number
}

/** Record one stage history fact and participation without touching the session. */
export async function recordIssueStage(input: IssueStageAdvanceInput): Promise<IssueBinding> {
  const at = new Date((input.now ?? Date.now)()).toISOString()
  const updated = await updateIssueBinding(input.root, input.issue, (binding) => ({
    ...binding,
    stage: input.stage,
    participation: 'label-driven',
    stageHistory: [
      ...binding.stageHistory,
      {
        stage: input.stage,
        event: input.event,
        status: input.status,
        at,
        ...(input.change === undefined ? {} : { change: input.change }),
        ...(input.pullRequest === undefined ? {} : { pullRequest: input.pullRequest }),
        ...(input.report === undefined ? {} : { report: input.report }),
      },
    ],
    ...(input.change === undefined ? {} : { change: input.change }),
    updatedAt: at,
  }))
  await appendJournalEntry(input.root, {
    kind: 'participation',
    key: `${updated.repository}#${String(input.issue)}/${input.stage}/${input.event}`,
    phase: input.status === 'failed' ? 'refused' : 'confirmed',
    issue: input.issue,
    ...(input.change === undefined ? {} : { change: input.change }),
    data: { stage: input.stage, event: input.event, status: input.status },
    at,
  })
  return updated
}

/**
 * Bind several compatible issues to one shared change while keeping their own
 * sessions and histories. One original issue session coordinates the shared
 * change; every other binding records that same coordinator.
 */
export async function assignSharedChange(input: {
  readonly root: string
  readonly change: string
  readonly issues: readonly number[]
  readonly coordinatorIssue: number
}): Promise<readonly IssueBinding[]> {
  if (input.issues.length === 0)
    throw new Error('backlog: a shared change needs at least one issue')
  if (!input.issues.includes(input.coordinatorIssue)) {
    throw new Error('backlog: the coordinating issue must be one of the shared change issues')
  }
  const bindings: IssueBinding[] = []
  for (const issue of input.issues) {
    const binding = await readIssueBinding(input.root, issue)
    if (binding === undefined) {
      throw new Error(`backlog: issue #${String(issue)} has no binding for the shared change`)
    }
    if (binding.change !== undefined && binding.change !== input.change) {
      throw new Error(
        `backlog: issue #${String(issue)} already participates in change "${binding.change}"`,
      )
    }
    bindings.push(binding)
  }
  const coordinator = bindings.find((binding) => binding.issue === input.coordinatorIssue)
  if (coordinator?.sessionId === undefined) {
    throw new Error('backlog: the coordinating issue has no established session')
  }
  const updated: IssueBinding[] = []
  for (const binding of bindings) {
    updated.push(
      await updateIssueBinding(input.root, binding.issue, (current) => ({
        ...current,
        change: input.change,
        coordinator: coordinator.sessionId,
        updatedAt: new Date().toISOString(),
      })),
    )
  }
  return updated
}

export interface ExploreCompletionInput {
  readonly root: string
  readonly config: BacklogConfig
  readonly issue: number
  readonly event: string
  readonly ownerLogin: string
  readonly body: string
  readonly token: string
  readonly gh: import('./command.js').CommandRunner
  readonly identity?: import('./state.js').IdentityRecord
  readonly signal?: AbortSignal
  readonly now?: () => number
}

/**
 * Publish the sanitized exploration report, confirm its marker, and only then
 * replace the `openspec-explore` request with `openspec-explore-done`. The
 * report is reconciled idempotently, so a retry after either step never posts a
 * duplicate or charges the discovery publication budget.
 */
export async function completeExploreRequest(input: ExploreCompletionInput): Promise<{
  readonly report: { readonly action: 'commented' | 'unchanged'; readonly marker: string }
  readonly labels: { readonly action: 'changed' | 'unchanged'; readonly labels: readonly string[] }
}> {
  const body = input.body.includes(`@${input.ownerLogin}`)
    ? input.body
    : `@${input.ownerLogin} ${input.body}`
  const report = await publishStageReport({
    root: input.root,
    issue: input.issue,
    stage: 'explore',
    event: input.event,
    ownerLogin: input.ownerLogin,
    body,
    token: input.token,
    gh: input.gh,
    ...(input.identity === undefined ? {} : { identity: input.identity }),
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  await recordIssueStage({
    root: input.root,
    issue: input.issue,
    stage: 'explore',
    event: input.event,
    status: 'completed',
    report: report.marker,
    ...(input.now === undefined ? {} : { now: input.now }),
  }).catch(() => undefined)
  const labels = await transitionIssueLabels({
    root: input.root,
    issue: input.issue,
    add: [input.config.labels.exploreDone],
    remove: [input.config.labels.explore],
    token: input.token,
    gh: input.gh,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  return {
    report: { action: report.action, marker: report.marker },
    labels: { action: labels.action, labels: labels.labels },
  }
}

export interface SharedDecisionInput {
  readonly root: string
  readonly repository: string
  readonly change: string
  readonly stage: string
  readonly event: string
  readonly session: IssueSessionApi
  readonly promptForIssue: (binding: IssueBinding) => string
  /** Explicit covered issues; without it every issue bound to the change receives it. */
  readonly issues?: readonly number[]
  /** The session that already handled the decision, when it must not receive the outcome again. */
  readonly excludeSessionId?: string
  readonly now?: () => number
  readonly signal?: AbortSignal
}

/**
 * Deliver one shared decision to every issue bound to the shared change.
 * Each issue keeps its own session and history; the coordinator recorded on
 * every binding survives a restart, and a replay of the same event is
 * idempotent per issue.
 */
export async function deliverSharedDecision(input: SharedDecisionInput): Promise<
  readonly {
    readonly issue: number
    readonly coordinator: string | undefined
    readonly result: IssueDeliveryResult
  }[]
> {
  const bindings = (await listIssueBindings(input.root))
    .filter(
      (binding) =>
        (input.issues === undefined
          ? binding.change === input.change
          : input.issues.includes(binding.issue)) &&
        binding.repository === input.repository &&
        binding.status !== 'suspended' &&
        (input.excludeSessionId === undefined || binding.sessionId !== input.excludeSessionId),
    )
    .sort((left, right) => left.issue - right.issue)
  if (bindings.length === 0) {
    return []
  }
  const results: Array<{
    readonly issue: number
    readonly coordinator: string | undefined
    readonly result: IssueDeliveryResult
  }> = []
  for (const binding of bindings) {
    const result = await deliverIssueWork({
      root: input.root,
      repository: input.repository,
      issue: binding.issue,
      stage: input.stage,
      event: input.event,
      prompt: input.promptForIssue(binding),
      session: input.session,
      ...(input.now === undefined ? {} : { now: input.now }),
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    })
    results.push({ issue: binding.issue, coordinator: binding.coordinator, result })
  }
  return results
}

export interface PublishedChangeInput {
  readonly root: string
  readonly repository: string
  readonly change: string
  readonly issues: readonly number[]
  readonly schedule?: ScheduleApi
  readonly session: IssueSessionApi
  readonly stage: string
  readonly event: string
  readonly promptForIssue: (binding: IssueBinding) => string
  readonly excludeSessionId?: string
  /** The completed stage recorded for every covered issue, when applicable. */
  readonly stageRecord?: {
    readonly stage: string
    readonly pullRequest?: number
  }
  readonly participation?: string
  readonly now?: () => number
  readonly signal?: AbortSignal
}

/**
 * Record a published proposal or implementation pull request against every
 * covered issue: establish missing persistent issue tasks, deliver the result
 * into the covered issue sessions, record the change and stage history, and
 * assign the shared change's coordinator once the covered sessions exist.
 */
export async function deliverPublishedChange(input: PublishedChangeInput): Promise<{
  readonly deliveries: readonly {
    readonly issue: number
    readonly coordinator: string | undefined
    readonly result: IssueDeliveryResult
  }[]
  readonly errors: readonly string[]
}> {
  const issues = [...new Set(input.issues)].sort((left, right) => left - right)
  const errors: string[] = []
  if (input.schedule !== undefined) {
    for (const issue of issues) {
      try {
        await ensureIssueTask({
          root: input.root,
          registryRoot: input.root,
          repository: input.repository,
          issue,
          schedule: input.schedule,
          ...(input.signal === undefined ? {} : { signal: input.signal }),
          ...(input.now === undefined ? {} : { now: input.now }),
        })
      } catch (error) {
        errors.push(
          `issue #${String(issue)}: ${error instanceof Error ? error.message : String(error)}`,
        )
      }
    }
  }
  const deliveries = await deliverSharedDecision({
    root: input.root,
    repository: input.repository,
    change: input.change,
    issues,
    stage: input.stage,
    event: input.event,
    session: input.session,
    promptForIssue: input.promptForIssue,
    ...(input.excludeSessionId === undefined ? {} : { excludeSessionId: input.excludeSessionId }),
    ...(input.now === undefined ? {} : { now: input.now }),
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  const at = new Date((input.now ?? Date.now)()).toISOString()
  for (const issue of issues) {
    const binding = await readIssueBinding(input.root, issue)
    if (binding === undefined) continue
    await updateIssueBinding(input.root, issue, (current) => {
      const event =
        input.stageRecord === undefined
          ? undefined
          : `pull-request:${String(input.stageRecord.pullRequest ?? '')}`
      const recorded =
        event !== undefined &&
        current.stageHistory.some(
          (entry) => entry.stage === input.stageRecord?.stage && entry.event === event,
        )
      return {
        ...current,
        change: input.change,
        ...(input.participation !== undefined && current.participation === undefined
          ? { participation: input.participation }
          : {}),
        ...(input.stageRecord === undefined ? {} : { stage: input.stageRecord.stage }),
        stageHistory:
          event === undefined || recorded
            ? current.stageHistory
            : [
                ...current.stageHistory,
                {
                  stage: input.stageRecord?.stage ?? input.stage,
                  event,
                  status: 'completed',
                  at,
                  change: input.change,
                  ...(input.stageRecord?.pullRequest === undefined
                    ? {}
                    : { pullRequest: input.stageRecord.pullRequest }),
                },
              ],
        updatedAt: at,
      }
    })
  }
  if (issues.length > 1) {
    const bindings = await Promise.all(issues.map((issue) => readIssueBinding(input.root, issue)))
    if (bindings.every((binding) => binding?.sessionId !== undefined)) {
      const coordinatorIssue = issues[0]
      if (coordinatorIssue !== undefined) {
        await assignSharedChange({
          root: input.root,
          change: input.change,
          issues,
          coordinatorIssue,
        })
      }
    }
  }
  return { deliveries, errors }
}

export interface IssueToolDeps {
  readonly resolveRoot: (exec: ToolRunContext) => string
  readonly gh: CommandRunner
  readonly token: (root: string, signal?: AbortSignal) => Promise<string>
  readonly readConfig?: (root: string) => BacklogConfig
  readonly now?: () => number
  /** The calling Host session, checked against the issue's authoritative binding. */
  readonly callerSessionId?: (exec: ToolRunContext) => string | undefined
}

const ISSUE_OUTPUT = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args: unknown, value: unknown) => [
    { type: 'text' as const, text: JSON.stringify(value, null, 2) },
  ],
} satisfies ToolDefinition['output']

/**
 * The persistent issue session's Host action. Only the session recorded on the
 * issue binding may publish that issue's exploration report and complete the
 * verified `openspec-explore` label transition.
 */
export function buildIssueTool(deps: IssueToolDeps): ToolDefinition {
  const readConfig = deps.readConfig ?? readBacklogConfig
  return {
    name: 'backlog_issue',
    description:
      'Complete the owner-requested exploration of the bound issue session. "complete-explore" sanitizes and publishes the findings, evidence, approaches, and questions as an app-authored comment mentioning the owner, verifies the report marker, records the completed stage, and only then adds openspec-explore-done and removes openspec-explore. A retry returns the existing report without posting a duplicate; a wrong issue or session writes nothing.',
    parameters: {
      action: {
        type: 'string',
        required: true,
        enum: ['complete-explore'],
        description: 'Which issue-session step to run.',
      },
      issue: {
        type: 'integer',
        required: true,
        description: 'The bound issue number.',
      },
      event: {
        type: 'string',
        required: true,
        description: 'The owner label event identity the monitor delivered.',
      },
      body: {
        type: 'string',
        required: true,
        description:
          'Public exploration report: findings, relevant evidence, possible approaches, and unresolved questions.',
      },
    },
    output: ISSUE_OUTPUT,
    async execute(args, exec) {
      if (typeof args !== 'object' || args === null) {
        throw new Error('backlog issue: arguments must be an object')
      }
      const record = args as Record<string, unknown>
      const action = typeof record.action === 'string' ? record.action : ''
      if (action !== 'complete-explore') {
        throw new Error('backlog issue: action must be complete-explore')
      }
      const issue = record.issue
      if (typeof issue !== 'number' || !Number.isSafeInteger(issue) || issue <= 0) {
        throw new Error('backlog issue: complete-explore needs a positive issue number')
      }
      const event = typeof record.event === 'string' ? record.event.trim() : ''
      if (event === '') {
        throw new Error('backlog issue: complete-explore needs the owner event identity')
      }
      const body = typeof record.body === 'string' ? record.body.trim() : ''
      if (body === '') {
        throw new Error('backlog issue: complete-explore needs a non-empty report body')
      }
      const root = deps.resolveRoot(exec)
      const config = readConfig(root)
      const trackerError = trackerBoundaryError(config)
      if (trackerError !== undefined) throw new Error(trackerError)
      const binding = await readIssueBinding(root, issue)
      if (binding === undefined || !samePath(binding.checkout, root)) {
        throw new Error(
          `backlog issue: issue #${String(issue)} has no binding for this automation checkout; nothing was sent`,
        )
      }
      const callerSessionId = deps.callerSessionId?.(exec)
      if (
        binding.sessionId === undefined ||
        callerSessionId === undefined ||
        callerSessionId !== binding.sessionId
      ) {
        throw new Error(
          `backlog issue: only the issue's bound session may complete its exploration; nothing was sent`,
        )
      }
      const identity = await readIdentity(root)
      const ownerLogin = identity?.ownerLogin.trim() ?? ''
      if (identity === undefined || ownerLogin === '') {
        throw new Error(
          'backlog issue: the repository owner identity is not recorded in this checkout; nothing was sent',
        )
      }
      const token = await deps.token(root, exec.signal)
      return completeExploreRequest({
        root,
        config,
        issue,
        event,
        ownerLogin,
        body,
        token,
        gh: deps.gh,
        identity,
        ...(exec.signal === undefined ? {} : { signal: exec.signal }),
        ...(deps.now === undefined ? {} : { now: deps.now }),
      })
    },
  }
}
