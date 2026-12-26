import type { Options } from './config.js'
import { TASK_MARKER, TEMPLATE_VERSION } from './prompt.js'
import { type Binding, clearBinding, readBinding, writeBinding } from './state.js'

/** Stable title of the one Automation task owned by the plugin. */
export const TASK_TITLE = 'Еженедельная очистка Git worktrees и веток'

export interface WeeklyTiming {
  readonly kind: 'weekly'
  readonly weekly: {
    readonly weekdays: readonly number[]
    readonly time: string
    readonly time_zone: string
  }
}

export interface ScheduleSessionCreateSpec {
  readonly cwd?: string
  readonly agentPreset?: string
}

export type ScheduleTargetRequest =
  | { readonly kind: 'new_once'; readonly create?: ScheduleSessionCreateSpec }
  | { readonly kind: 'new'; readonly create?: ScheduleSessionCreateSpec }
  | { readonly kind: 'session'; readonly sessionId: string }

export interface ScheduleCreateRequest {
  readonly title: string
  readonly prompt: string
  readonly timing: WeeklyTiming
  readonly target: ScheduleTargetRequest
}

export interface ScheduleTask {
  readonly id: string
  readonly title: string
  readonly prompt: string
  readonly status: 'active' | 'paused' | 'ended'
  readonly updatedAt?: string
  readonly target?: { readonly kind: string; readonly sessionId?: string }
}

export interface ScheduleUpdatePatch {
  readonly title?: string
  readonly prompt?: string
  readonly timing?: WeeklyTiming
  readonly target?: ScheduleTargetRequest
  readonly active?: boolean
}

export type ScheduleEditRequest =
  | {
      readonly id: string
      readonly action: 'update'
      readonly patch: ScheduleUpdatePatch
      readonly expectedUpdatedAt?: string | null
    }
  | {
      readonly id: string
      readonly action: 'delete'
      readonly expectedUpdatedAt?: string | null
    }

/** Minimal Host Schedule surface used by this plugin. */
export interface ScheduleApi {
  create(request: ScheduleCreateRequest): Promise<ScheduleTask>
  catalog(): Promise<readonly ScheduleTask[]>
  edit(request: ScheduleEditRequest): Promise<unknown>
}

export type Logger = (message: string) => void

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function scheduleTaskOf(value: unknown): ScheduleTask | undefined {
  if (!isRecord(value)) return undefined
  if (
    typeof value.id !== 'string' ||
    typeof value.title !== 'string' ||
    typeof value.prompt !== 'string' ||
    (value.status !== 'active' && value.status !== 'paused' && value.status !== 'ended')
  ) {
    return undefined
  }
  return value as unknown as ScheduleTask
}

export function isOwnedTask(task: Pick<ScheduleTask, 'prompt'>): boolean {
  return task.prompt.trimStart().startsWith(TASK_MARKER)
}

export function createRequest(options: Options, prompt: string): ScheduleCreateRequest {
  const create: ScheduleSessionCreateSpec = {
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    ...(options.agentPreset === undefined ? {} : { agentPreset: options.agentPreset }),
  }
  return {
    title: TASK_TITLE,
    prompt,
    timing: {
      kind: 'weekly',
      weekly: {
        weekdays: [options.weekday],
        time: options.time,
        time_zone: options.timeZone,
      },
    },
    target: {
      kind: 'new_once',
      ...(Object.keys(create).length === 0 ? {} : { create }),
    },
  }
}

async function findTask(schedule: ScheduleApi, id: string): Promise<ScheduleTask | undefined> {
  return (await schedule.catalog()).find((task) => task.id === id)
}

type UpdateOutcome =
  | { readonly kind: 'updated'; readonly task: ScheduleTask }
  | { readonly kind: 'skipped'; readonly task: ScheduleTask }
  | { readonly kind: 'missing' }
  | { readonly kind: 'failed'; readonly error?: unknown }

/**
 * Apply a patch only while a fresh read still authorizes it. One conflict is
 * retried against the reread task; a second conflict is reported, never
 * forced.
 */
async function updateTaskIf(
  schedule: ScheduleApi,
  taskId: string,
  decide: (task: ScheduleTask) => ScheduleUpdatePatch | undefined,
  log: Logger,
): Promise<UpdateOutcome> {
  let task: ScheduleTask | undefined
  try {
    task = await findTask(schedule, taskId)
  } catch (error) {
    log(`task ${taskId} could not be read: ${errorText(error)}`)
    return { kind: 'failed', error }
  }
  if (task === undefined) return { kind: 'missing' }
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const patch = decide(task)
    if (patch === undefined) return { kind: 'skipped', task }
    try {
      const result = await schedule.edit({
        id: taskId,
        action: 'update',
        patch,
        expectedUpdatedAt: task.updatedAt ?? null,
      })
      const updated = scheduleTaskOf(result)
      if (updated !== undefined) return { kind: 'updated', task: updated }
      if (isRecord(result) && result.code === 'schedule_conflict') {
        task = await findTask(schedule, taskId)
        if (task === undefined) return { kind: 'missing' }
        continue
      }
      log(`task ${taskId} update returned an unexpected result`)
      return { kind: 'failed' }
    } catch (error) {
      log(`task ${taskId} update failed: ${errorText(error)}`)
      return { kind: 'failed', error }
    }
  }
  log(`task ${taskId} update still conflicts after a fresh read`)
  return { kind: 'failed' }
}

/** Delete one task id; a missing task counts as already deleted. */
async function deleteTaskIfPresent(
  schedule: ScheduleApi,
  taskId: string,
  log: Logger,
): Promise<boolean> {
  let task: ScheduleTask | undefined
  try {
    task = await findTask(schedule, taskId)
  } catch (error) {
    log(`task ${taskId} could not be read before deletion: ${errorText(error)}`)
    return false
  }
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (task === undefined) return true
    try {
      const result = await schedule.edit({
        id: taskId,
        action: 'delete',
        expectedUpdatedAt: task.updatedAt ?? null,
      })
      if (isRecord(result) && result.deleted === true) return true
      if (isRecord(result) && result.code === 'schedule_not_found') return true
      if (isRecord(result) && result.code === 'schedule_conflict') {
        task = await findTask(schedule, taskId)
        continue
      }
      log(`task ${taskId} deletion returned an unexpected result`)
      return false
    } catch (error) {
      log(`task ${taskId} deletion failed: ${errorText(error)}`)
      return false
    }
  }
  log(`task ${taskId} deletion still conflicts after a fresh read`)
  return false
}

export interface ReconcileInput {
  readonly schedule: ScheduleApi
  readonly bindingFile: string
  readonly prompt: string
  readonly options: Options
  readonly log?: Logger
}

export interface ReconcileResult {
  readonly actions: readonly string[]
  readonly taskId?: string
}

/**
 * Ensure the one marked task matches this installation's binding and template.
 * A missing owner-deleted task is recorded absent and never recreated. A
 * `deleting` binding first retries removal; only a confirmed delete clears the
 * binding for a fresh task.
 */
export async function reconcile(input: ReconcileInput): Promise<ReconcileResult> {
  const log = input.log ?? (() => undefined)
  const actions: string[] = []
  let binding: Binding | undefined = readBinding(input.bindingFile)
  if (binding?.state === 'deleting') {
    const removed = await deleteTaskIfPresent(input.schedule, binding.taskId, log)
    if (!removed) return { actions: ['delete-retry-failed'], taskId: binding.taskId }
    clearBinding(input.bindingFile)
    binding = undefined
    actions.push('deleted-stale')
  }
  if (binding?.state === 'absent') {
    return { actions: ['absent'], taskId: binding.taskId }
  }
  if (binding === undefined) {
    const tasks = await input.schedule.catalog()
    const owned = tasks.filter(isOwnedTask)
    if (owned.length > 1) {
      log(`found ${String(owned.length)} marked tasks; leaving them untouched`)
      return { actions: ['conflict'] }
    }
    let task = owned[0]
    if (task === undefined) {
      task = await input.schedule.create(createRequest(input.options, input.prompt))
      actions.push('created')
    } else {
      actions.push('adopted')
    }
    const adopted: Binding = {
      version: 1,
      taskId: task.id,
      templateVersion: TEMPLATE_VERSION,
      lastAppliedPrompt: task.prompt,
      state: 'bound',
    }
    writeBinding(input.bindingFile, adopted)
    return { actions, taskId: task.id }
  }

  let task: ScheduleTask | undefined
  try {
    task = await findTask(input.schedule, binding.taskId)
  } catch (error) {
    log(`task ${binding.taskId} could not be read: ${errorText(error)}`)
    return { actions: ['read-failed'], taskId: binding.taskId }
  }
  if (task === undefined) {
    writeBinding(input.bindingFile, { ...binding, state: 'absent' })
    return { actions: [...actions, 'absent'], taskId: binding.taskId }
  }

  let current = binding
  if (current.state === 'paused-by-plugin') {
    if (task.status === 'paused') {
      const resumed = await updateTaskIf(
        input.schedule,
        current.taskId,
        (fresh) => (fresh.status === 'paused' ? { active: true } : undefined),
        log,
      )
      if (resumed.kind === 'missing') {
        writeBinding(input.bindingFile, { ...current, state: 'absent' })
        return { actions: [...actions, 'absent'], taskId: current.taskId }
      }
      if (resumed.kind === 'failed') {
        return { actions: [...actions, 'resume-failed'], taskId: current.taskId }
      }
      task = resumed.task
      current = { ...current, state: 'bound' }
      writeBinding(input.bindingFile, current)
      if (resumed.kind === 'updated') actions.push('resumed')
    } else {
      // The owner resumed it manually (or ended it) while the plugin was off.
      current = { ...current, state: 'bound' }
      writeBinding(input.bindingFile, current)
    }
  }

  if (
    task.status !== 'ended' &&
    task.prompt === current.lastAppliedPrompt &&
    task.prompt !== input.prompt
  ) {
    const updated = await updateTaskIf(
      input.schedule,
      current.taskId,
      (fresh) =>
        fresh.status !== 'ended' &&
        fresh.prompt === current.lastAppliedPrompt &&
        fresh.prompt !== input.prompt
          ? { prompt: input.prompt }
          : undefined,
      log,
    )
    if (updated.kind === 'missing') {
      writeBinding(input.bindingFile, { ...current, state: 'absent' })
      return { actions: [...actions, 'absent'], taskId: current.taskId }
    }
    if (updated.kind === 'failed') {
      actions.push('prompt-update-failed')
    } else if (updated.kind === 'updated') {
      task = updated.task
      current = {
        ...current,
        lastAppliedPrompt: input.prompt,
        templateVersion: TEMPLATE_VERSION,
      }
      writeBinding(input.bindingFile, current)
      actions.push('prompt-updated')
    } else {
      task = updated.task
      if (task.prompt !== current.lastAppliedPrompt && task.prompt !== input.prompt) {
        actions.push('owner-edited')
      }
    }
  } else if (task.prompt !== current.lastAppliedPrompt && task.prompt !== input.prompt) {
    actions.push('owner-edited')
  }
  return { actions, taskId: current.taskId }
}

/** How a live Loader entry looked during the plugin finalizer. */
export type DisposalKind =
  | 'shutdown'
  | 'replacement'
  | 'row-disabled'
  | 'bundle-removed'
  | 'unknown'

/** The subset of Cordis Loader Entry/Fiber state read during disposal. */
export interface LoaderEntryLike {
  readonly options?: { readonly id?: unknown; readonly disabled?: unknown }
  readonly disabled?: unknown
  readonly parent?: {
    readonly tree?: {
      readonly store?: Readonly<Record<string, unknown>>
      readonly ctx?: { readonly fiber?: { readonly uid?: unknown } }
    }
    readonly ctx?: { readonly fiber?: { readonly uid?: unknown } }
  }
}

/**
 * Distinguish a live row disable and bundle removal from Host shutdown or HMR
 * replacement using the DSH 0.3.0-rc.5 Loader entry/tree shape.
 */
export function classifyDisposal(entry: LoaderEntryLike | undefined): DisposalKind {
  if (entry?.parent === undefined) return 'unknown'
  const tree = entry.parent.tree
  const rootUid = tree?.ctx?.fiber?.uid ?? entry.parent.ctx?.fiber?.uid
  if (rootUid === null || rootUid === undefined) return 'shutdown'
  const id = entry.options?.id
  const registered = typeof id === 'string' && tree?.store?.[id] === entry
  if (registered) {
    const disabled = entry.options?.disabled === true || entry.disabled === true
    return disabled ? 'row-disabled' : 'replacement'
  }
  return 'bundle-removed'
}

export interface TeardownInput {
  readonly kind: 'row-disabled' | 'bundle-removed'
  readonly schedule: ScheduleApi
  readonly bindingFile: string
  readonly log?: Logger
}

async function deleteForRemoval(input: TeardownInput, log: Logger): Promise<void> {
  let binding: Binding | undefined
  try {
    binding = readBinding(input.bindingFile)
  } catch (error) {
    log(`binding could not be read during removal: ${errorText(error)}`)
    return
  }
  if (binding === undefined) return
  if (binding.state === 'absent') {
    clearBinding(input.bindingFile)
    return
  }
  const deleting: Binding = { ...binding, state: 'deleting' }
  writeBinding(input.bindingFile, deleting)
  const removed = await deleteTaskIfPresent(input.schedule, binding.taskId, log)
  if (removed) {
    clearBinding(input.bindingFile)
  } else {
    log(`task ${binding.taskId} was not deleted; the binding is kept for retry`)
  }
}

async function pauseForDisable(input: TeardownInput, log: Logger): Promise<void> {
  let binding: Binding | undefined
  try {
    binding = readBinding(input.bindingFile)
  } catch (error) {
    log(`binding could not be read during disable: ${errorText(error)}`)
    return
  }
  if (binding === undefined || binding.state === 'absent') return
  if (binding.state === 'deleting') {
    await deleteForRemoval(input, log)
    return
  }
  const outcome = await updateTaskIf(
    input.schedule,
    binding.taskId,
    (task) => (task.status === 'active' ? { active: false } : undefined),
    log,
  )
  if (outcome.kind === 'updated') {
    writeBinding(input.bindingFile, { ...binding, state: 'paused-by-plugin' })
    return
  }
  if (outcome.kind === 'missing') {
    writeBinding(input.bindingFile, { ...binding, state: 'absent' })
  }
}

/**
 * Couple task lifetime to the plugin: a live row disable pauses it; live
 * bundle removal deletes it. Shutdown and HMR replacement never call this.
 */
export async function teardown(input: TeardownInput): Promise<void> {
  const log = input.log ?? (() => undefined)
  if (input.kind === 'row-disabled') await pauseForDisable(input, log)
  else await deleteForRemoval(input, log)
}
