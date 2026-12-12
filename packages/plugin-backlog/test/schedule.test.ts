import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseBacklogConfig } from '../src/host/config.ts'
import {
  applyBacklogTasks,
  backlogTaskMarker,
  backlogTaskTitle,
  jobPrompt,
  type ScheduleApi,
  type ScheduleTask,
} from '../src/host/schedule.ts'
import { readTaskBinding } from '../src/host/state.ts'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop()
    if (cleanup !== undefined) await cleanup()
  }
})

async function tempState(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'backlog-schedule-'))
  cleanups.push(async () => {
    await rm(root, { recursive: true, force: true })
  })
  return root
}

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

interface FakeTask {
  id: string
  title: string
  prompt?: string
  rrule?: string
  status?: string
}

class FakeSchedule implements ScheduleApi {
  tasks: FakeTask[] = []
  targets = new Map<string, string>()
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
    const task: FakeTask = {
      id: `task-${String(this.next)}`,
      title: request.title,
      prompt: request.prompt,
      rrule: request.timing.rrule,
      status: 'active',
    }
    this.next += 1
    this.tasks.push(task)
    this.targets.set(task.id, request.target.create.cwd)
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
      this.targets.delete(request.id)
    } else if (task !== undefined) {
      if (request.patch.title !== undefined) task.title = request.patch.title
      if (request.patch.prompt !== undefined) task.prompt = request.patch.prompt
      if (request.patch.timing !== undefined) task.rrule = request.patch.timing.rrule
      if (request.patch.target !== undefined) {
        this.targets.set(task.id, request.patch.target.create.cwd)
      }
    }
    return Promise.resolve(task)
  }
}

const ROOT = 'work/checkout'
const CHECKOUT = 'work/checkout-automation'
const OTHER_CHECKOUT = 'work/other-automation'

function configWith(jobs: unknown[], text = '{}') {
  const parsed = JSON.parse(text) as Record<string, unknown>
  return parseBacklogConfig(JSON.stringify({ ...parsed, jobs }), ROOT)
}

describe('bootstrap and sync', () => {
  it('creates one task per enabled job and exactly one monitor task', async () => {
    const schedule = new FakeSchedule()
    const state = await tempState()
    const config = parseBacklogConfig(undefined, ROOT)
    const plan = await applyBacklogTasks({
      config,
      checkoutPath: CHECKOUT,
      stateRoot: state,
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
    // Every managed task carries its job and checkout marker, and the ids are
    // persisted so a later sync never identifies a task by title alone.
    for (const create of schedule.creates) {
      const job = enabled.find((entry) => backlogTaskTitle(entry.id) === create.title)
      expect(create.prompt).toContain(backlogTaskMarker(job?.id ?? '', CHECKOUT))
    }
    const binding = await readTaskBinding(state)
    expect(binding?.checkout).toBe(CHECKOUT)
    expect(Object.keys(binding?.jobs ?? {})).toEqual(enabled.map((job) => job.id))
    expect(schedule.tasks.every((task) => task.title.startsWith('Backlog: '))).toBe(true)
    const monitor = schedule.creates.find((create) => create.title === backlogTaskTitle('monitor'))
    expect(monitor?.rrule).toBe('DTSTART:20260101T000000Z\nRRULE:FREQ=MINUTELY;INTERVAL=30')
    expect(monitor?.prompt).toContain('backlog-monitor')
  })

  it('removes the monitor task when the monitor is disabled', async () => {
    const schedule = new FakeSchedule()
    const state = await tempState()
    const before = parseBacklogConfig(undefined, ROOT)
    await applyBacklogTasks({
      config: before,
      checkoutPath: CHECKOUT,
      stateRoot: state,
      schedule,
      remove: false,
    })
    const createsBefore = schedule.creates.length
    const after = parseBacklogConfig(
      JSON.stringify({ jobs: [{ id: 'monitor', enabled: false }] }),
      ROOT,
    )
    const plan = await applyBacklogTasks({
      config: after,
      checkoutPath: CHECKOUT,
      stateRoot: state,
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
    const state = await tempState()
    const rrule = 'DTSTART:20270101T120000Z\nRRULE:FREQ=WEEKLY'
    const before = parseBacklogConfig(undefined, ROOT)
    await applyBacklogTasks({
      config: before,
      checkoutPath: CHECKOUT,
      stateRoot: state,
      schedule,
      remove: false,
    })
    const after = parseBacklogConfig(JSON.stringify({ jobs: [{ id: 'proposal', rrule }] }), ROOT)
    const plan = await applyBacklogTasks({
      config: after,
      checkoutPath: CHECKOUT,
      stateRoot: state,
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
        patch: {
          title: backlogTaskTitle('proposal'),
          prompt: jobPrompt(proposal, CHECKOUT),
          timing: { kind: 'rrule', rrule },
          target: { kind: 'new', create: { cwd: CHECKOUT } },
        },
      },
    ])
    expect(schedule.tasks.find((task) => task.title === backlogTaskTitle('proposal'))?.rrule).toBe(
      rrule,
    )
  })

  it('creates only the new job and leaves the existing tasks unchanged', async () => {
    const schedule = new FakeSchedule()
    const state = await tempState()
    const before = parseBacklogConfig(undefined, ROOT)
    await applyBacklogTasks({
      config: before,
      checkoutPath: CHECKOUT,
      stateRoot: state,
      schedule,
      remove: false,
    })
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
      stateRoot: state,
      schedule,
      remove: true,
    })
    expect(plan.created).toEqual(['docs'])
    expect(plan.updated).toEqual([])
    expect(plan.removed).toEqual([])
  })

  it('keeps two projects with one task title apart', async () => {
    const schedule = new FakeSchedule()
    const stateA = await tempState()
    const stateB = await tempState()
    const configA = parseBacklogConfig(undefined, 'work/a')
    const configB = parseBacklogConfig(undefined, 'work/b')
    await applyBacklogTasks({
      config: configA,
      checkoutPath: CHECKOUT,
      stateRoot: stateA,
      schedule,
      remove: false,
    })
    const tasksAfterA = schedule.tasks.length
    await applyBacklogTasks({
      config: configB,
      checkoutPath: OTHER_CHECKOUT,
      stateRoot: stateB,
      schedule,
      remove: false,
    })
    // Project B creates its own monitor and never adopts or deletes A's task.
    expect(schedule.tasks).toHaveLength(
      tasksAfterA + configB.jobs.filter((job) => job.enabled).length,
    )
    expect(schedule.edits).toEqual([])
    const monitorA = (await readTaskBinding(stateA))?.jobs.monitor
    const monitorB = (await readTaskBinding(stateB))?.jobs.monitor
    expect(monitorA).toBeDefined()
    expect(monitorB).toBeDefined()
    expect(monitorA).not.toBe(monitorB)

    const disabled = parseBacklogConfig(
      JSON.stringify({ jobs: [{ id: 'monitor', enabled: false }] }),
      'work/a',
    )
    const plan = await applyBacklogTasks({
      config: disabled,
      checkoutPath: CHECKOUT,
      stateRoot: stateA,
      schedule,
      remove: true,
    })
    // A's sync deletes only A's task; B's same-titled task survives.
    expect(plan.removed).toEqual(['monitor'])
    expect(schedule.tasks.some((task) => task.id === monitorA)).toBe(false)
    expect(schedule.tasks.some((task) => task.id === monitorB)).toBe(true)
  })

  it('moves every task to a changed checkout path', async () => {
    const schedule = new FakeSchedule()
    const state = await tempState()
    const config = parseBacklogConfig(undefined, ROOT)
    await applyBacklogTasks({
      config,
      checkoutPath: CHECKOUT,
      stateRoot: state,
      schedule,
      remove: false,
    })
    const before = (await readTaskBinding(state))?.jobs ?? {}
    const plan = await applyBacklogTasks({
      config,
      checkoutPath: OTHER_CHECKOUT,
      stateRoot: state,
      schedule,
      remove: true,
    })
    expect(plan.created).toEqual([])
    expect(plan.removed).toEqual([])
    expect(plan.updated).toEqual(config.jobs.filter((job) => job.enabled).map((job) => job.id))
    for (const [jobId, taskId] of Object.entries(before)) {
      expect(schedule.targets.get(taskId)).toBe(OTHER_CHECKOUT)
      expect(schedule.tasks.find((task) => task.id === taskId)?.prompt).toContain(
        backlogTaskMarker(jobId, OTHER_CHECKOUT),
      )
    }
    expect((await readTaskBinding(state))?.checkout).toBe(OTHER_CHECKOUT)
  })

  it('deletes the task of a job removed from the registry', async () => {
    const schedule = new FakeSchedule()
    const state = await tempState()
    const withDocs = configWith([
      {
        id: 'docs',
        kind: 'discovery',
        skill: 'backlog-docs',
        rrule: 'DTSTART:20270101T130000Z\nRRULE:FREQ=DAILY',
        cap: 1,
      },
    ])
    await applyBacklogTasks({
      config: withDocs,
      checkoutPath: CHECKOUT,
      stateRoot: state,
      schedule,
      remove: false,
    })
    const docsTask = (await readTaskBinding(state))?.jobs.docs
    expect(docsTask).toBeDefined()
    const plan = await applyBacklogTasks({
      config: parseBacklogConfig(undefined, ROOT),
      checkoutPath: CHECKOUT,
      stateRoot: state,
      schedule,
      remove: true,
    })
    expect(plan.removed).toEqual(['docs'])
    expect(schedule.tasks.some((task) => task.id === docsTask)).toBe(false)
    expect((await readTaskBinding(state))?.jobs.docs).toBeUndefined()
  })
})
