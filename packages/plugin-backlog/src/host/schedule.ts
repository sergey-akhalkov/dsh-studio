import type { BacklogConfig, JobConfig } from './config.js'

/**
 * The Harness schedule boundary. The bootstrap creates exactly one task per
 * enabled job plus exactly one monitor task from the registry, and the sync
 * updates a changed cadence or deletes a disabled job's task. The Host
 * `schedule` service backs this shape in production; tests replace it.
 */

/** One scheduled task as this plugin reads it. */
export interface ScheduleTask {
  readonly id: string
  readonly title: string
  readonly prompt?: string
  readonly rrule?: string
  readonly status?: string
}

/** A fresh-session delivery target that captures the automation checkout. */
export interface NewSessionTarget {
  readonly kind: 'new'
  readonly create: { readonly cwd: string }
}

/** The rrule timing form; the schedule subset requires one DTSTART and one RRULE line. */
export interface RruleTiming {
  readonly kind: 'rrule'
  readonly rrule: string
}

/** The schedule operations the bootstrap and sync use. */
export interface ScheduleApi {
  create(
    request: {
      readonly title: string
      readonly prompt: string
      readonly timing: RruleTiming
      readonly target: NewSessionTarget
    },
    actorSessionId?: string,
    signal?: AbortSignal,
  ): Promise<ScheduleTask>
  list(request: {
    readonly active?: boolean
    readonly limit?: number
    readonly offset?: number
  }): Promise<{ readonly items: readonly ScheduleTask[]; readonly total?: number }>
  edit(
    request:
      | { readonly id: string; readonly action: 'delete' }
      | {
          readonly id: string
          readonly action: 'update'
          readonly patch: {
            readonly title?: string
            readonly prompt?: string
            readonly timing?: RruleTiming
            readonly target?: NewSessionTarget
          }
        },
    actorSessionId?: string,
    signal?: AbortSignal,
  ): Promise<unknown>
}

/** Stable prefix that identifies a backlog task by its job id. */
export const TASK_TITLE_PREFIX = 'Backlog: '

/** The task title of one job: the sync's one identity. */
export function backlogTaskTitle(jobId: string): string {
  return `${TASK_TITLE_PREFIX}${jobId}`
}

/** The job prompt: the skill, its registry entry, and the shared boundaries. */
export function jobPrompt(job: JobConfig): string {
  const kindNote =
    job.kind === 'monitor'
      ? 'Process every open automation pull request through the monitor protocol.'
      : `Run its discovery or implementation protocol for kind "${job.kind}" and stop at the owner gate.`
  return [
    `Run the "${job.skill}" skill in this checkout for the backlog job "${job.id}".`,
    kindNote,
    'Read the registry from .dsh/backlog.json, mint the app token for each write, acquire the checkout lock through backlog_lock before any HEAD or index work, and never write to another checkout.',
  ].join(' ')
}

export interface TaskPlanInput {
  readonly config: BacklogConfig
  readonly checkoutPath: string
  readonly schedule: ScheduleApi
  readonly actorSessionId?: string
  readonly signal?: AbortSignal
}

export interface TaskPlan {
  readonly created: readonly string[]
  readonly updated: readonly string[]
  readonly removed: readonly string[]
  readonly tasks: readonly ScheduleTask[]
}

const PAGE_SIZE = 100
const MAX_PAGES = 20

async function listAll(schedule: ScheduleApi, signal?: AbortSignal): Promise<ScheduleTask[]> {
  const tasks: ScheduleTask[] = []
  let offset = 0
  for (let page = 0; page < MAX_PAGES; page += 1) {
    signal?.throwIfAborted()
    const result = await schedule.list({ limit: PAGE_SIZE, offset })
    tasks.push(...result.items)
    offset += result.items.length
    if (result.items.length < PAGE_SIZE) break
    if (result.total !== undefined && offset >= result.total) break
  }
  return tasks
}

/**
 * Apply the registry to the schedule. `remove` deletes tasks whose job is no
 * longer enabled (sync); bootstrap leaves them alone so a first run never
 * deletes state it did not create.
 */
export async function applyBacklogTasks(
  input: TaskPlanInput & { readonly remove: boolean },
): Promise<TaskPlan> {
  const existing = await listAll(input.schedule, input.signal)
  const backlog = new Map<string, ScheduleTask[]>()
  for (const task of existing) {
    if (!task.title.startsWith(TASK_TITLE_PREFIX)) continue
    const title = task.title
    const list = backlog.get(title) ?? []
    list.push(task)
    backlog.set(title, list)
  }

  const created: string[] = []
  const updated: string[] = []
  const removed: string[] = []
  const enabled = new Set<string>()

  for (const job of input.config.jobs) {
    if (!job.enabled) continue
    enabled.add(job.id)
    const title = backlogTaskTitle(job.id)
    const prompt = jobPrompt(job)
    const matches = backlog.get(title) ?? []
    const task = matches[0]
    if (task === undefined) {
      await input.schedule.create(
        {
          title,
          prompt,
          timing: { kind: 'rrule', rrule: job.rrule },
          target: { kind: 'new', create: { cwd: input.checkoutPath } },
        },
        input.actorSessionId,
        input.signal,
      )
      created.push(job.id)
      continue
    }
    // One job owns one task; a duplicate left by an older install is removed.
    for (const duplicate of matches.slice(1)) {
      await input.schedule.edit(
        { id: duplicate.id, action: 'delete' },
        input.actorSessionId,
        input.signal,
      )
      removed.push(job.id)
    }
    if (task.prompt !== prompt || task.rrule !== job.rrule) {
      // shortcut: sync compares the prompt and rrule, not the delivery cwd;
      // recreate the task after changing the checkout path.
      await input.schedule.edit(
        {
          id: task.id,
          action: 'update',
          patch: { prompt, timing: { kind: 'rrule', rrule: job.rrule } },
        },
        input.actorSessionId,
        input.signal,
      )
      updated.push(job.id)
    }
  }

  if (input.remove) {
    for (const job of input.config.jobs) {
      if (job.enabled) continue
      const title = backlogTaskTitle(job.id)
      for (const task of backlog.get(title) ?? []) {
        await input.schedule.edit(
          { id: task.id, action: 'delete' },
          input.actorSessionId,
          input.signal,
        )
        removed.push(job.id)
      }
    }
  }

  const tasks = await listAll(input.schedule, input.signal)
  return { created, updated, removed, tasks }
}
