import { describe, expect, it } from 'vitest'
import { parseBacklogConfig } from '../src/host/config.ts'
import {
  applyBacklogTasks,
  backlogTaskTitle,
  jobPrompt,
  type ScheduleApi,
  type ScheduleTask,
} from '../src/host/schedule.ts'

interface RecordedCreate {
  title: string
  prompt: string
  rrule: string
  cwd: string
}

interface RecordedEdit {
  id: string
  action: 'delete' | 'update'
  patch?: Record<string, unknown>
}

class FakeSchedule implements ScheduleApi {
  tasks: ScheduleTask[] = []
  creates: RecordedCreate[] = []
  edits: RecordedEdit[] = []
  private next = 1

  create(request: {
    readonly title: string
    readonly prompt: string
    readonly timing: { readonly kind: 'rrule'; readonly rrule: string }
    readonly target: { readonly kind: 'new'; readonly create: { readonly cwd: string } }
  }): Promise<ScheduleTask> {
    this.creates.push({
      title: request.title,
      prompt: request.prompt,
      rrule: request.timing.rrule,
      cwd: request.target.create.cwd,
    })
    const task: ScheduleTask = {
      id: `task-${String(this.next)}`,
      title: request.title,
      prompt: request.prompt,
      rrule: request.timing.rrule,
      status: 'active',
    }
    this.next += 1
    this.tasks.push(task)
    return Promise.resolve(task)
  }

  list(request: { readonly limit?: number; readonly offset?: number }): Promise<{
    readonly items: readonly ScheduleTask[]
    readonly total: number
  }> {
    const offset = request.offset ?? 0
    const limit = request.limit ?? 100
    return Promise.resolve({
      items: this.tasks.slice(offset, offset + limit),
      total: this.tasks.length,
    })
  }

  edit(
    request:
      | {
          readonly id: string
          readonly action: 'delete'
        }
      | {
          readonly id: string
          readonly action: 'update'
          readonly patch: {
            readonly title?: string
            readonly prompt?: string
            readonly timing?: { readonly kind: 'rrule'; readonly rrule: string }
            readonly target?: { readonly kind: 'new'; readonly create: { readonly cwd: string } }
          }
        },
  ): Promise<unknown> {
    this.edits.push({
      id: request.id,
      action: request.action,
      ...(request.action === 'update' ? { patch: request.patch } : {}),
    })
    const task = this.tasks.find((entry) => entry.id === request.id)
    if (request.action === 'delete') {
      this.tasks = this.tasks.filter((entry) => entry.id !== request.id)
    } else if (task !== undefined) {
      if (request.patch.prompt !== undefined) {
        this.tasks = this.tasks.map((entry) =>
          entry.id === task.id ? { ...entry, prompt: request.patch.prompt } : entry,
        )
      }
      if (request.patch.timing !== undefined) {
        this.tasks = this.tasks.map((entry) =>
          entry.id === task.id ? { ...entry, rrule: request.patch.timing?.rrule } : entry,
        )
      }
    }
    return Promise.resolve(task)
  }
}

const ROOT = 'work/checkout'
const CHECKOUT = 'work/checkout-automation'

function configWith(jobs: unknown[], text = '{}') {
  const parsed = JSON.parse(text) as Record<string, unknown>
  return parseBacklogConfig(JSON.stringify({ ...parsed, jobs }), ROOT)
}

describe('bootstrap and sync', () => {
  it('creates one task per enabled job and exactly one monitor task', async () => {
    const schedule = new FakeSchedule()
    const config = parseBacklogConfig(undefined, ROOT)
    const plan = await applyBacklogTasks({
      config,
      checkoutPath: CHECKOUT,
      schedule,
      remove: false,
    })
    const enabled = config.jobs.filter((job) => job.enabled)
    expect(plan.created).toEqual(enabled.map((job) => job.id))
    expect(schedule.creates).toHaveLength(enabled.length)
    expect(
      schedule.creates.filter((create) => create.title === backlogTaskTitle('monitor')),
    ).toHaveLength(1)
    expect(schedule.creates.every((create) => create.cwd === CHECKOUT)).toBe(true)
    expect(schedule.tasks.every((task) => task.title.startsWith('Backlog: '))).toBe(true)
    const monitor = schedule.creates.find((create) => create.title === backlogTaskTitle('monitor'))
    expect(monitor?.rrule).toBe('DTSTART:20260101T000000Z\nRRULE:FREQ=MINUTELY;INTERVAL=30')
    expect(monitor?.prompt).toContain('backlog-monitor')
  })

  it('removes the monitor task when the monitor is disabled', async () => {
    const schedule = new FakeSchedule()
    const before = parseBacklogConfig(undefined, ROOT)
    await applyBacklogTasks({ config: before, checkoutPath: CHECKOUT, schedule, remove: false })
    const createsBefore = schedule.creates.length
    const after = parseBacklogConfig(
      JSON.stringify({ jobs: [{ id: 'monitor', enabled: false }] }),
      ROOT,
    )
    const plan = await applyBacklogTasks({
      config: after,
      checkoutPath: CHECKOUT,
      schedule,
      remove: true,
    })
    expect(plan.created).toEqual([])
    expect(plan.removed).toEqual(['monitor'])
    expect(schedule.creates).toHaveLength(createsBefore)
    expect(schedule.edits).toEqual([{ id: 'task-5', action: 'delete' }])
    expect(schedule.tasks.some((task) => task.title === backlogTaskTitle('monitor'))).toBe(false)
  })

  it('updates a changed cadence in place and creates no second task', async () => {
    const schedule = new FakeSchedule()
    const rrule = 'DTSTART:20270101T120000Z\nRRULE:FREQ=WEEKLY'
    const before = parseBacklogConfig(undefined, ROOT)
    await applyBacklogTasks({ config: before, checkoutPath: CHECKOUT, schedule, remove: false })
    const after = parseBacklogConfig(JSON.stringify({ jobs: [{ id: 'proposal', rrule }] }), ROOT)
    const plan = await applyBacklogTasks({
      config: after,
      checkoutPath: CHECKOUT,
      schedule,
      remove: true,
    })
    expect(plan.created).toEqual([])
    expect(plan.updated).toEqual(['proposal'])
    expect(schedule.creates).toHaveLength(before.jobs.filter((job) => job.enabled).length)
    const proposal = after.jobs.find((job) => job.id === 'proposal')
    if (proposal === undefined) throw new Error('the proposal job is missing')
    expect(schedule.edits).toEqual([
      {
        id: 'task-1',
        action: 'update',
        patch: { prompt: jobPrompt(proposal), timing: { kind: 'rrule', rrule } },
      },
    ])
    expect(schedule.tasks.find((task) => task.title === backlogTaskTitle('proposal'))?.rrule).toBe(
      rrule,
    )
  })

  it('creates only the new job and leaves the existing tasks unchanged', async () => {
    const schedule = new FakeSchedule()
    const before = parseBacklogConfig(undefined, ROOT)
    await applyBacklogTasks({ config: before, checkoutPath: CHECKOUT, schedule, remove: false })
    const after = configWith([
      {
        id: 'docs',
        kind: 'discovery',
        skill: 'backlog-docs',
        rrule: 'DTSTART:20270101T130000Z\nRRULE:FREQ=DAILY',
        cap: 2,
      },
    ])
    const plan = await applyBacklogTasks({
      config: after,
      checkoutPath: CHECKOUT,
      schedule,
      remove: true,
    })
    expect(plan.created).toEqual(['docs'])
    expect(plan.updated).toEqual([])
    expect(plan.removed).toEqual([])
  })
})
