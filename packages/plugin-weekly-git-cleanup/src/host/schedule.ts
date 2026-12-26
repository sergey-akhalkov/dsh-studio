import type { Options } from './config.js'
import { TASK_MARKER, TEMPLATE_VERSION } from './prompt.js'
import {
  type Binding,
  type BindingState,
  clearBinding,
  readBinding,
  withScopeLock,
  writeBinding,
} from './state.js'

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

function withState(binding: Binding, state: BindingState): Binding {
  return {
    version: 1,
    taskId: binding.taskId,
    templateVersion: binding.templateVersion,
    lastAppliedPrompt: binding.lastAppliedPrompt,
    promptOwned: binding.promptOwned,
    state,
  }
}

async function resumeTask(
  input: ReconcileInput,
  current: Binding,
  task: ScheduleTask,
  log: Logger,
  actions: string[],
): Promise<{ readonly binding: Binding; readonly task: ScheduleTask } | undefined> {
  if (task.status !== 'paused') {
    // The owner resumed or ended it while the plugin was inactive.
    const next = withState(current, 'bound')
    writeBinding(input.bindingFile, next)
    return { binding: next, task }
  }
  const resumed = await updateTaskIf(
    input.schedule,
    current.taskId,
    (fresh) => (fresh.status === 'paused' ? { active: true } : undefined),
    log,
  )
  if (resumed.kind === 'missing') {
    writeBinding(input.bindingFile, withState(current, 'absent'))
    return undefined
  }
  if (resumed.kind === 'failed') {
    actions.push('resume-failed')
    return undefined
  }
  const next = withState(current, 'bound')
  writeBinding(input.bindingFile, next)
  if (resumed.kind === 'updated') actions.push('resumed')
  return { binding: next, task: resumed.task }
}

async function reconcileLocked(input: ReconcileInput): Promise<ReconcileResult> {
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
    const created = task === undefined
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
      // Creation proves authorship; adoption only when the text already matches.
      promptOwned: created || task.prompt === input.prompt,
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
    writeBinding(input.bindingFile, withState(binding, 'absent'))
    return { actions: [...actions, 'absent'], taskId: binding.taskId }
  }

  let current = binding
  if (current.state === 'removing') {
    clearPendingRemovalTimer(input.bindingFile)
    if (current.removalPaused === true) {
      const resumed = await resumeTask(input, current, task, log, actions)
      if (resumed === undefined) {
        return {
          actions: actions.includes('resume-failed') ? actions : [...actions, 'absent'],
          taskId: current.taskId,
        }
      }
      current = resumed.binding
      task = resumed.task
    } else {
      const next = withState(current, 'bound')
      writeBinding(input.bindingFile, next)
      current = next
    }
    actions.push('reattached')
  } else if (current.state === 'paused-by-plugin') {
    const resumed = await resumeTask(input, current, task, log, actions)
    if (resumed === undefined) {
      return {
        actions: actions.includes('resume-failed') ? actions : [...actions, 'absent'],
        taskId: current.taskId,
      }
    }
    current = resumed.binding
    task = resumed.task
  }

  if (
    task.status !== 'ended' &&
    current.promptOwned &&
    task.prompt === current.lastAppliedPrompt &&
    task.prompt !== input.prompt
  ) {
    const updated = await updateTaskIf(
      input.schedule,
      current.taskId,
      (fresh) =>
        fresh.status !== 'ended' &&
        current.promptOwned &&
        fresh.prompt === current.lastAppliedPrompt &&
        fresh.prompt !== input.prompt
          ? { prompt: input.prompt }
          : undefined,
      log,
    )
    if (updated.kind === 'missing') {
      writeBinding(input.bindingFile, withState(current, 'absent'))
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
        promptOwned: true,
      }
      writeBinding(input.bindingFile, current)
      actions.push('prompt-updated')
    } else {
      task = updated.task
      if (task.prompt !== current.lastAppliedPrompt && task.prompt !== input.prompt) {
        actions.push('owner-edited')
      }
    }
  } else if (
    current.promptOwned &&
    task.prompt !== current.lastAppliedPrompt &&
    task.prompt !== input.prompt
  ) {
    actions.push('owner-edited')
  }
  return { actions, taskId: current.taskId }
}

/**
 * Ensure the one marked task matches this installation's binding and template.
 * A missing owner-deleted task is recorded absent and never recreated. A
 * `deleting` binding first retries removal; only a confirmed delete clears the
 * binding for a fresh task. Concurrent calls for one scope serialize.
 */
export async function reconcile(input: ReconcileInput): Promise<ReconcileResult> {
  return withScopeLock(input.bindingFile, () => reconcileLocked(input))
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

export interface RemovalScope {
  readonly schedule: ScheduleApi
  readonly bindingFile: string
  readonly log: Logger
}

interface PendingRemoval {
  readonly timer: ReturnType<typeof setTimeout>
  readonly scope: RemovalScope
}

const TIMERS_KEY = Symbol.for('dsh-studio.weekly-git-cleanup.timers.v1')
const COORDINATORS_KEY = Symbol.for('dsh-studio.weekly-git-cleanup.coordinators.v1')
const DEFAULT_REMOVAL_GRACE_MS = 5 * 60 * 1000

function pendingRemovals(): Map<string, PendingRemoval> {
  const store = globalThis as unknown as Record<symbol, Map<string, PendingRemoval> | undefined>
  let timers = store[TIMERS_KEY]
  if (timers === undefined) {
    timers = new Map()
    store[TIMERS_KEY] = timers
  }
  return timers
}

function clearPendingRemovalTimer(bindingFile: string): void {
  const timers = pendingRemovals()
  const pending = timers.get(bindingFile)
  if (pending === undefined) return
  clearTimeout(pending.timer)
  timers.delete(bindingFile)
}

/** Grace before a removed bundle's task is deleted; lets a Plugin Manager update reattach. */
export function removalGraceMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.DSH_SETUP_WEEKLY_GIT_CLEANUP_REMOVAL_GRACE_MS?.trim()
  if (raw === undefined || raw === '') return DEFAULT_REMOVAL_GRACE_MS
  const value = Number(raw)
  return Number.isFinite(value) && value >= 0 ? value : DEFAULT_REMOVAL_GRACE_MS
}

async function finalizePendingRemoval(bindingFile: string): Promise<boolean> {
  const timers = pendingRemovals()
  const pending = timers.get(bindingFile)
  if (pending === undefined) return false
  clearTimeout(pending.timer)
  timers.delete(bindingFile)
  const { schedule, log } = pending.scope
  return withScopeLock(bindingFile, async () => {
    let binding: Binding | undefined
    try {
      binding = readBinding(bindingFile)
    } catch (error) {
      log(`binding could not be read during removal: ${errorText(error)}`)
      return false
    }
    if (binding === undefined) return true
    if (binding.state === 'absent') {
      clearBinding(bindingFile)
      return true
    }
    if (binding.state !== 'removing' && binding.state !== 'deleting') return true
    writeBinding(bindingFile, withState(binding, 'deleting'))
    const removed = await deleteTaskIfPresent(schedule, binding.taskId, log)
    if (removed) {
      clearBinding(bindingFile)
    } else {
      log(`task ${binding.taskId} was not deleted; the binding is kept for retry`)
    }
    return removed
  })
}

/** Complete every pending removal immediately; used by tests and Host shutdown. */
export async function flushPendingRemovals(): Promise<void> {
  const files = [...pendingRemovals().keys()]
  await Promise.all(files.map((file) => finalizePendingRemoval(file)))
}

/**
 * Begin a graceful bundle removal: pause an active task immediately, record
 * `removing`, and delete it after the grace window unless the plugin
 * reactivates first. A Plugin Manager update is remove+install, so the fresh
 * activation cancels this pending deletion and keeps the same task and Session.
 */
export async function beginRemoval(
  input: RemovalScope & { readonly graceMs?: number },
): Promise<'scheduled' | 'already' | 'none'> {
  return withScopeLock(input.bindingFile, async () => {
    const log = input.log
    let binding: Binding | undefined
    try {
      binding = readBinding(input.bindingFile)
    } catch (error) {
      log(`binding could not be read during removal: ${errorText(error)}`)
      return 'none'
    }
    if (binding === undefined) return 'none'
    if (binding.state === 'absent') {
      clearBinding(input.bindingFile)
      return 'none'
    }
    if (binding.state === 'deleting') {
      const removed = await deleteTaskIfPresent(input.schedule, binding.taskId, log)
      if (removed) clearBinding(input.bindingFile)
      return 'none'
    }
    const timers = pendingRemovals()
    if (timers.has(input.bindingFile) && binding.state === 'removing') return 'already'
    let task: ScheduleTask | undefined
    try {
      task = await findTask(input.schedule, binding.taskId)
    } catch (error) {
      log(`task ${binding.taskId} could not be read before removal: ${errorText(error)}`)
      return 'none'
    }
    if (task === undefined) {
      clearBinding(input.bindingFile)
      return 'none'
    }
    let removalPaused = binding.removalPaused === true
    if (task.status === 'active') {
      const paused = await updateTaskIf(
        input.schedule,
        binding.taskId,
        (fresh) => (fresh.status === 'active' ? { active: false } : undefined),
        log,
      )
      removalPaused = paused.kind === 'updated'
    } else if (task.status === 'paused') {
      removalPaused = binding.state === 'paused-by-plugin' || removalPaused
    } else {
      removalPaused = false
    }
    if (binding.state !== 'removing') {
      writeBinding(input.bindingFile, {
        ...withState(binding, 'removing'),
        removalPaused,
      })
    }
    const grace = input.graceMs ?? removalGraceMs()
    const timer = setTimeout(() => {
      void finalizePendingRemoval(input.bindingFile).catch((error: unknown) => {
        log(`pending removal failed: ${errorText(error)}`)
      })
    }, grace)
    timer.unref?.()
    timers.set(input.bindingFile, {
      timer,
      scope: { schedule: input.schedule, bindingFile: input.bindingFile, log },
    })
    return 'scheduled'
  })
}

async function pauseForDisable(input: TeardownInput, log: Logger): Promise<void> {
  return withScopeLock(input.bindingFile, async () => {
    let binding: Binding | undefined
    try {
      binding = readBinding(input.bindingFile)
    } catch (error) {
      log(`binding could not be read during disable: ${errorText(error)}`)
      return
    }
    if (binding === undefined || binding.state === 'absent') return
    if (binding.state === 'removing') {
      clearPendingRemovalTimer(input.bindingFile)
      const paused = await updateTaskIf(
        input.schedule,
        binding.taskId,
        (task) => (task.status === 'active' ? { active: false } : undefined),
        log,
      )
      if (paused.kind === 'missing') {
        writeBinding(input.bindingFile, withState(binding, 'absent'))
      } else {
        writeBinding(input.bindingFile, withState(binding, 'paused-by-plugin'))
      }
      return
    }
    if (binding.state === 'deleting') {
      const removed = await deleteTaskIfPresent(input.schedule, binding.taskId, log)
      if (removed) clearBinding(input.bindingFile)
      return
    }
    const outcome = await updateTaskIf(
      input.schedule,
      binding.taskId,
      (task) => (task.status === 'active' ? { active: false } : undefined),
      log,
    )
    if (outcome.kind === 'updated') {
      writeBinding(input.bindingFile, withState(binding, 'paused-by-plugin'))
      return
    }
    if (outcome.kind === 'missing') {
      writeBinding(input.bindingFile, withState(binding, 'absent'))
    }
  })
}

/**
 * A live row disable pauses immediately. Bundle removal starts the graceful
 * removal path; Host shutdown and HMR replacement never call this.
 */
export async function teardown(input: TeardownInput): Promise<void> {
  const log = input.log ?? (() => undefined)
  if (input.kind === 'row-disabled') await pauseForDisable(input, log)
  else await beginRemoval({ schedule: input.schedule, bindingFile: input.bindingFile, log })
}

/** Root Cordis context surface needed for the independent removal observer. */
export interface RootLifecycleContext {
  on(event: string, listener: (...args: any[]) => void, options?: unknown): unknown
  effect(execute: () => (() => unknown) | void): unknown
}

/** Row id of the opt-in bootstrap that creates and maintains the task. */
export const WORKER_ROW_ID = 'dsh-studio-weekly-git-cleanup'

/** Loader service shape used by the always-active lifecycle companion. */
export interface LoaderEntriesLike {
  entries(): Iterable<unknown>
}

interface Coordinator {
  readonly scopes: Set<RemovalScope>
  loader?: LoaderEntriesLike
  attached: boolean
  poll?: ReturnType<typeof setInterval>
}

function coordinators(): WeakMap<object, Coordinator> {
  const store = globalThis as unknown as Record<symbol, WeakMap<object, Coordinator> | undefined>
  let map = store[COORDINATORS_KEY]
  if (map === undefined) {
    map = new WeakMap()
    store[COORDINATORS_KEY] = map
  }
  return map
}

function isWorkerEntry(entry: unknown): boolean {
  if (typeof entry !== 'object' || entry === null) return false
  const options = (entry as { readonly options?: { readonly id?: unknown } }).options
  return options?.id === WORKER_ROW_ID
}

function workerEntryPresent(loader: LoaderEntriesLike | undefined): boolean {
  if (loader === undefined) return false
  try {
    for (const entry of loader.entries()) {
      if (isWorkerEntry(entry)) return true
    }
  } catch {
    return false
  }
  return false
}

function stopPolling(coordinator: Coordinator): void {
  if (coordinator.poll === undefined) return
  clearInterval(coordinator.poll)
  coordinator.poll = undefined
}

function hasPendingScope(coordinator: Coordinator): boolean {
  const timers = pendingRemovals()
  for (const scope of coordinator.scopes) {
    if (timers.has(scope.bindingFile)) return true
  }
  return false
}

/**
 * A replacement entry created by a Plugin Manager update may be disabled, so
 * its plugin `apply()` never runs. Its presence in Loader is still proof that
 * the bundle returned: cancel the pending delete and retain the paused task
 * for a later row enable.
 */
async function settleDisabledReturn(scope: RemovalScope): Promise<boolean> {
  return withScopeLock(scope.bindingFile, async () => {
    let binding: Binding | undefined
    try {
      binding = readBinding(scope.bindingFile)
    } catch (error) {
      scope.log(`binding could not be read during update reattach: ${errorText(error)}`)
      return false
    }
    if (binding?.state !== 'removing') return false
    clearPendingRemovalTimer(scope.bindingFile)
    writeBinding(
      scope.bindingFile,
      withState(binding, binding.removalPaused === true ? 'paused-by-plugin' : 'bound'),
    )
    return true
  })
}

async function recheckWorkerPresence(coordinator: Coordinator): Promise<void> {
  if (!workerEntryPresent(coordinator.loader)) return
  let settled = false
  for (const scope of coordinator.scopes) {
    if (await settleDisabledReturn(scope)) settled = true
  }
  if (settled && !hasPendingScope(coordinator)) stopPolling(coordinator)
}

function ensureRemovalPoll(coordinator: Coordinator): void {
  if (coordinator.poll !== undefined || coordinator.loader === undefined) return
  coordinator.poll = setInterval(() => {
    void recheckWorkerPresence(coordinator).then(
      () => {
        if (!hasPendingScope(coordinator)) stopPolling(coordinator)
      },
      () => undefined,
    )
  }, 50)
  coordinator.poll.unref?.()
}

/**
 * Install one root-scoped lifecycle owner for this Host from the always-active
 * companion row. It survives worker disable, Host restart with a disabled
 * worker, and bundle updates, so removing a disabled bundle still schedules
 * deletion and a disabled replacement cancels that deletion.
 */
export function attachLifecycle(
  root: RootLifecycleContext | undefined,
  scope: RemovalScope,
  loader: LoaderEntriesLike | undefined,
): void {
  if (root === undefined) return
  const map = coordinators()
  let coordinator = map.get(root as object)
  if (coordinator === undefined) {
    coordinator = { scopes: new Set(), attached: false }
    map.set(root as object, coordinator)
  }
  if (![...coordinator.scopes].some((item) => item.bindingFile === scope.bindingFile)) {
    coordinator.scopes.add(scope)
  }
  if (loader !== undefined) coordinator.loader = loader
  const owner = coordinator
  void recheckWorkerPresence(owner)
  if (hasPendingScope(owner)) ensureRemovalPoll(owner)
  if (coordinator.attached) return
  coordinator.attached = true
  root.on(
    'loader/partial-dispose',
    (removed: unknown, _legacy: unknown, active: unknown) => {
      if (active !== false || typeof removed !== 'object' || removed === null) return
      if (!isWorkerEntry(removed)) return
      if (classifyDisposal(removed as LoaderEntryLike) === 'shutdown') return
      for (const mapped of owner.scopes) {
        void beginRemoval(mapped).then(
          (result) => {
            if (result === 'scheduled') ensureRemovalPoll(owner)
          },
          (error: unknown) => {
            mapped.log(`removal scheduling failed: ${errorText(error)}`)
          },
        )
      }
    },
    { global: true },
  )
  for (const event of ['loader/config-update', 'plugin-manager/changed', 'hmr/reload']) {
    root.on(
      event,
      () => {
        void recheckWorkerPresence(owner)
      },
      { global: true },
    )
  }
  root.effect(() => async (): Promise<void> => {
    stopPolling(owner)
    await flushPendingRemovals()
  })
}
