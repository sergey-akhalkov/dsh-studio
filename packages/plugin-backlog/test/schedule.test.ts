import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseBacklogConfig } from '../src/host/config.ts'
import {
  assignSharedChange,
  deliverIssueWork,
  deliverSharedDecision,
  ensureIssueTask,
  type IssueSessionApi,
  issueTaskMarker,
  verifyIssueSessionMarker,
} from '../src/host/issue-delivery.ts'
import {
  applyBacklogTasks,
  backlogTaskMarker,
  backlogTaskTitle,
  jobPrompt,
  parseScheduledReminderText,
  registryIdOf,
  type ScheduleApi,
  type ScheduleTask,
  scheduledReminderFromEvents,
  scheduledReminderMatches,
} from '../src/host/schedule.ts'
import {
  completeIssueBinding,
  readIssueBinding,
  readTaskBinding,
  recordIssueSession,
} from '../src/host/state.ts'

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

/** A real filesystem location for the automation checkout, cleaned with its parent. */
let checkoutCount = 0
async function tempCheckout(): Promise<string> {
  checkoutCount += 1
  return join(await tempState(), `automation-${String(checkoutCount)}`)
}

interface RecordedCreate {
  title: string
  prompt: string
  rrule: string
  cwd: string
  targetKind: string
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
  sessionId?: string
}

class FakeSchedule implements ScheduleApi {
  tasks: FakeTask[] = []
  targets = new Map<string, string>()
  creates: RecordedCreate[] = []
  edits: RecordedEdit[] = []
  private next = 1
  nextSessionId?: string
  createDelayMs = 0

  async create(request: {
    readonly title: string
    readonly prompt: string
    readonly timing: { readonly kind: 'rrule'; readonly rrule: string }
    readonly target: { readonly kind: 'new'; readonly create: { readonly cwd: string } }
  }): Promise<ScheduleTask> {
    if (this.createDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.createDelayMs))
    }
    this.creates.push({
      title: request.title,
      prompt: request.prompt,
      rrule: request.timing.rrule,
      cwd: request.target.create.cwd,
      targetKind: request.target.kind,
    })
    const task: FakeTask = {
      id: `task-${String(this.next)}`,
      title: request.title,
      prompt: request.prompt,
      rrule: request.timing.rrule,
      status: 'active',
      ...(this.nextSessionId === undefined ? {} : { sessionId: this.nextSessionId }),
    }
    this.next += 1
    this.tasks.push(task)
    this.targets.set(task.id, request.target.create.cwd)
    return task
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
const REGISTRY = registryIdOf(ROOT)

function configWith(jobs: unknown[], text = '{}') {
  const parsed = JSON.parse(text) as Record<string, unknown>
  return parseBacklogConfig(JSON.stringify({ ...parsed, jobs }), ROOT)
}

describe('bootstrap and sync', () => {
  it('creates one task per enabled job and exactly one monitor task', async () => {
    const schedule = new FakeSchedule()
    const checkout = await tempCheckout()
    const config = parseBacklogConfig(undefined, ROOT)
    const plan = await applyBacklogTasks({
      config,
      checkoutPath: checkout,
      registryRoot: ROOT,
      schedule,
    })
    const enabled = config.jobs.filter((job) => job.enabled)
    expect(plan.created).toEqual(enabled.map((job) => job.id))
    expect(schedule.creates).toHaveLength(enabled.length)
    expect(
      schedule.creates.filter((create) => create.title === backlogTaskTitle('monitor')),
    ).toHaveLength(1)
    expect(schedule.creates.every((create) => create.cwd === checkout)).toBe(true)
    // Every managed task carries its registry, job, and checkout marker, and
    // the ids are persisted so a later sync never identifies a task by title.
    for (const create of schedule.creates) {
      const job = enabled.find((entry) => backlogTaskTitle(entry.id) === create.title)
      expect(create.prompt).toContain(backlogTaskMarker(job?.id ?? '', checkout, REGISTRY))
    }
    const binding = await readTaskBinding(checkout)
    expect(binding?.checkout).toBe(checkout)
    expect(Object.keys(binding?.jobs ?? {})).toEqual(enabled.map((job) => job.id))
    expect(schedule.tasks.every((task) => task.title.startsWith('Backlog: '))).toBe(true)
    const monitor = schedule.creates.find((create) => create.title === backlogTaskTitle('monitor'))
    expect(monitor?.rrule).toBe('DTSTART:20260101T000000Z\nRRULE:FREQ=MINUTELY;INTERVAL=30')
    expect(monitor?.prompt).toContain('backlog-monitor')
  })

  it('names the main checkout only on the retro job prompt', async () => {
    const schedule = new FakeSchedule()
    const checkout = await tempCheckout()
    const config = parseBacklogConfig(
      JSON.stringify({ jobs: [{ id: 'retro', enabled: true }] }),
      ROOT,
    )
    await applyBacklogTasks({ config, checkoutPath: checkout, registryRoot: ROOT, schedule })
    const retro = schedule.creates.find((create) => create.title === backlogTaskTitle('retro'))
    expect(retro?.prompt).toContain(`Evidence root and publisher progress: ${ROOT}.`)
    expect(retro?.prompt).toContain('session_retro_publish')
    for (const create of schedule.creates) {
      if (create.title !== backlogTaskTitle('retro')) {
        expect(create.prompt).not.toContain('Evidence root and publisher progress')
      }
    }
  })

  it('withholds the daily retro task while the old weekly task is active', async () => {
    const schedule = new FakeSchedule()
    schedule.tasks.push({
      id: 'owner-weekly',
      title: 'Weekly session-retro',
      prompt: 'Run the session-retro skill in this checkout weekly.',
      rrule: 'DTSTART:20260104T010000Z\nRRULE:FREQ=WEEKLY',
      status: 'active',
    })
    const checkout = await tempCheckout()
    const config = parseBacklogConfig(
      JSON.stringify({ jobs: [{ id: 'retro', enabled: true }] }),
      ROOT,
    )
    const plan = await applyBacklogTasks({
      config,
      checkoutPath: checkout,
      registryRoot: ROOT,
      schedule,
    })
    expect(plan.blocked).toEqual(['retro'])
    expect(schedule.creates.some((create) => create.title === backlogTaskTitle('retro'))).toBe(
      false,
    )
    // Disabling the owner's old task stays the owner's decision.
    expect(schedule.edits).toEqual([])
    expect(schedule.tasks.find((task) => task.id === 'owner-weekly')?.status).toBe('active')
    expect((await readTaskBinding(checkout))?.jobs.retro).toBeUndefined()
  })

  it('withholds retro on bootstrap and sync for explicit old weekly invocations', async () => {
    for (const prompt of [
      'Run the skill "session-retro" in this checkout.',
      'Run /session-retro in this checkout.',
      'Run .dsh/skills/session-retro/SKILL.md in this checkout.',
      'Run the weekly session-retro skill in this checkout.',
      'Execute the session-retro skill in this checkout.',
    ]) {
      const schedule = new FakeSchedule()
      schedule.tasks.push({
        id: 'owner-weekly',
        title: 'Retrospective',
        prompt,
        rrule: 'DTSTART:20260104T010000Z\nRRULE:FREQ=WEEKLY',
        status: 'active',
      })
      const checkout = await tempCheckout()
      const config = parseBacklogConfig(
        JSON.stringify({ jobs: [{ id: 'retro', enabled: true }] }),
        ROOT,
      )
      for (let sync = 0; sync < 2; sync += 1) {
        const plan = await applyBacklogTasks({
          config,
          checkoutPath: checkout,
          registryRoot: ROOT,
          schedule,
        })
        expect(plan.blocked).toEqual(['retro'])
        expect(schedule.creates.some((create) => create.title === backlogTaskTitle('retro'))).toBe(
          false,
        )
        expect(schedule.edits).toEqual([])
        expect(schedule.tasks.find((task) => task.id === 'owner-weekly')?.status).toBe('active')
      }
    }
  })

  it('does not let a foreign daily schedule block the retro job', async () => {
    const schedule = new FakeSchedule()
    schedule.tasks.push({
      id: 'owner-digest',
      title: 'Daily issue digest',
      prompt: 'List open issues for plugin-session-retro, read only.',
      rrule: 'DTSTART:20260104T010000Z\nRRULE:FREQ=DAILY',
      status: 'active',
    })
    const checkout = await tempCheckout()
    const config = parseBacklogConfig(
      JSON.stringify({ jobs: [{ id: 'retro', enabled: true }] }),
      ROOT,
    )
    const plan = await applyBacklogTasks({
      config,
      checkoutPath: checkout,
      registryRoot: ROOT,
      schedule,
    })
    expect(plan.blocked).toEqual([])
    expect(schedule.creates.some((create) => create.title === backlogTaskTitle('retro'))).toBe(true)
    expect(schedule.edits).toEqual([])
  })

  it('does not let a foreign weekly schedule that only mentions the package block the retro job', async () => {
    const schedule = new FakeSchedule()
    schedule.tasks.push({
      id: 'owner-weekly-digest',
      title: 'Weekly issue digest',
      prompt: 'List open issues for plugin-session-retro, read only.',
      rrule: 'DTSTART:20260104T010000Z\nRRULE:FREQ=WEEKLY',
      status: 'active',
    })
    const checkout = await tempCheckout()
    const config = parseBacklogConfig(
      JSON.stringify({ jobs: [{ id: 'retro', enabled: true }] }),
      ROOT,
    )
    const plan = await applyBacklogTasks({
      config,
      checkoutPath: checkout,
      registryRoot: ROOT,
      schedule,
    })
    expect(plan.blocked).toEqual([])
    expect(schedule.creates.some((create) => create.title === backlogTaskTitle('retro'))).toBe(true)
    expect(schedule.edits).toEqual([])
  })

  it('does not let a foreign weekly schedule that mentions the method in a report block retro', async () => {
    const schedule = new FakeSchedule()
    schedule.tasks.push({
      id: 'owner-weekly-digest',
      title: 'Weekly issue digest',
      prompt: 'List open issues for the session-retro skill, read only.',
      rrule: 'DTSTART:20260104T010000Z\nRRULE:FREQ=WEEKLY',
      status: 'active',
    })
    const checkout = await tempCheckout()
    const config = parseBacklogConfig(
      JSON.stringify({ jobs: [{ id: 'retro', enabled: true }] }),
      ROOT,
    )
    const plan = await applyBacklogTasks({
      config,
      checkoutPath: checkout,
      registryRoot: ROOT,
      schedule,
    })
    expect(plan.blocked).toEqual([])
    expect(schedule.creates.some((create) => create.title === backlogTaskTitle('retro'))).toBe(true)
    expect(schedule.edits).toEqual([])
  })

  it('keeps the daily retro task when a weekly report uses the skill file as a source', async () => {
    const schedule = new FakeSchedule()
    const checkout = await tempCheckout()
    const config = parseBacklogConfig(
      JSON.stringify({ jobs: [{ id: 'retro', enabled: true }] }),
      ROOT,
    )
    await applyBacklogTasks({ config, checkoutPath: checkout, registryRoot: ROOT, schedule })
    const daily = schedule.tasks.find((task) => task.title === backlogTaskTitle('retro'))
    expect(daily).toBeDefined()
    schedule.tasks.push({
      id: 'owner-weekly-docs',
      title: 'Weekly documentation digest',
      prompt:
        'Use packages/plugin-session-retro/assets/session-retro/SKILL.md as a source for the documentation summary. Do not execute it.',
      rrule: 'DTSTART:20260104T010000Z\nRRULE:FREQ=WEEKLY',
      status: 'active',
    })
    const plan = await applyBacklogTasks({
      config,
      checkoutPath: checkout,
      registryRoot: ROOT,
      schedule,
    })
    expect(plan.blocked).toEqual([])
    expect(plan.removed).toEqual([])
    expect(schedule.edits).toEqual([])
    expect(schedule.tasks.find((task) => task.id === daily?.id)?.status).toBe('active')
    expect(schedule.tasks.some((task) => task.id === 'owner-weekly-docs')).toBe(true)
  })

  it('recognizes a seven-day daily interval as the old weekly task', async () => {
    const schedule = new FakeSchedule()
    schedule.tasks.push({
      id: 'owner-weekly-interval',
      title: 'Session-retro',
      prompt: 'Run the session-retro skill in this checkout.',
      rrule: 'DTSTART:20260104T010000Z\nRRULE:FREQ=DAILY;INTERVAL=7',
      status: 'active',
    })
    const checkout = await tempCheckout()
    const config = parseBacklogConfig(
      JSON.stringify({ jobs: [{ id: 'retro', enabled: true }] }),
      ROOT,
    )
    const plan = await applyBacklogTasks({
      config,
      checkoutPath: checkout,
      registryRoot: ROOT,
      schedule,
    })
    expect(plan.blocked).toEqual(['retro'])
    expect(schedule.creates.some((create) => create.title === backlogTaskTitle('retro'))).toBe(
      false,
    )
  })

  it('recognizes a reordered seven-day rrule as the old weekly task', async () => {
    const schedule = new FakeSchedule()
    schedule.tasks.push({
      id: 'owner-weekly-reordered',
      title: 'Retrospective',
      prompt: 'Run the session-retro skill in this checkout.',
      rrule: 'DTSTART:20260104T010000Z\nRRULE:FREQ=DAILY;COUNT=52;INTERVAL=7',
      status: 'active',
    })
    const checkout = await tempCheckout()
    const config = parseBacklogConfig(
      JSON.stringify({ jobs: [{ id: 'retro', enabled: true }] }),
      ROOT,
    )
    const plan = await applyBacklogTasks({
      config,
      checkoutPath: checkout,
      registryRoot: ROOT,
      schedule,
    })
    expect(plan.blocked).toEqual(['retro'])
    expect(schedule.creates.some((create) => create.title === backlogTaskTitle('retro'))).toBe(
      false,
    )
  })

  it('creates the daily retro task after the old weekly task is disabled', async () => {
    const schedule = new FakeSchedule()
    schedule.tasks.push({
      id: 'owner-weekly',
      title: 'Weekly session-retro',
      prompt: 'Run the session-retro skill in this checkout weekly.',
      rrule: 'DTSTART:20260104T010000Z\nRRULE:FREQ=WEEKLY',
      status: 'paused',
    })
    const checkout = await tempCheckout()
    const config = parseBacklogConfig(
      JSON.stringify({ jobs: [{ id: 'retro', enabled: true }] }),
      ROOT,
    )
    const plan = await applyBacklogTasks({
      config,
      checkoutPath: checkout,
      registryRoot: ROOT,
      schedule,
    })
    expect(plan.blocked).toEqual([])
    const retro = schedule.creates.find((create) => create.title === backlogTaskTitle('retro'))
    expect(retro).toBeDefined()
    expect(schedule.tasks.find((task) => task.id === 'owner-weekly')?.status).toBe('paused')
    expect((await readTaskBinding(checkout))?.jobs.retro).toBeDefined()
  })

  it('stops an already-created daily retro task when the old weekly task returns', async () => {
    const schedule = new FakeSchedule()
    const checkout = await tempCheckout()
    const config = parseBacklogConfig(
      JSON.stringify({ jobs: [{ id: 'retro', enabled: true }] }),
      ROOT,
    )
    await applyBacklogTasks({ config, checkoutPath: checkout, registryRoot: ROOT, schedule })
    expect((await readTaskBinding(checkout))?.jobs.retro).toBeDefined()
    schedule.tasks.push({
      id: 'owner-weekly',
      title: 'Weekly session-retro',
      prompt: 'Run the session-retro skill in this checkout weekly.',
      rrule: 'DTSTART:20260104T010000Z\nRRULE:FREQ=WEEKLY',
      status: 'active',
    })
    const plan = await applyBacklogTasks({
      config,
      checkoutPath: checkout,
      registryRoot: ROOT,
      schedule,
    })
    expect(plan.blocked).toEqual(['retro'])
    expect(plan.removed).toEqual(['retro'])
    expect(schedule.tasks.some((task) => task.title === backlogTaskTitle('retro'))).toBe(false)
    expect(schedule.tasks.some((task) => task.id === 'owner-weekly')).toBe(true)
    expect((await readTaskBinding(checkout))?.jobs.retro).toBeUndefined()
  })

  it('removes the monitor task on a re-bootstrap, then leaves it removed on sync', async () => {
    const schedule = new FakeSchedule()
    const checkout = await tempCheckout()
    const before = parseBacklogConfig(undefined, ROOT)
    await applyBacklogTasks({
      config: before,
      checkoutPath: checkout,
      registryRoot: ROOT,
      schedule,
    })
    const createsBefore = schedule.creates.length
    const after = parseBacklogConfig(
      JSON.stringify({ jobs: [{ id: 'monitor', enabled: false }] }),
      ROOT,
    )
    const reBootstrap = await applyBacklogTasks({
      config: after,
      checkoutPath: checkout,
      registryRoot: ROOT,
      schedule,
    })
    expect(reBootstrap.created).toEqual([])
    expect(reBootstrap.removed).toEqual(['monitor'])
    expect(schedule.creates).toHaveLength(createsBefore)
    expect(schedule.tasks.some((task) => task.title === backlogTaskTitle('monitor'))).toBe(false)
    const sync = await applyBacklogTasks({
      config: after,
      checkoutPath: checkout,
      registryRoot: ROOT,
      schedule,
    })
    expect(sync.removed).toEqual([])
    expect((await readTaskBinding(checkout))?.jobs.monitor).toBeUndefined()
  })

  it('updates a changed cadence in place and creates no second task', async () => {
    const schedule = new FakeSchedule()
    const checkout = await tempCheckout()
    const rrule = 'DTSTART:20270101T120000Z\nRRULE:FREQ=WEEKLY'
    const before = parseBacklogConfig(undefined, ROOT)
    await applyBacklogTasks({
      config: before,
      checkoutPath: checkout,
      registryRoot: ROOT,
      schedule,
    })
    const after = parseBacklogConfig(JSON.stringify({ jobs: [{ id: 'proposal', rrule }] }), ROOT)
    const plan = await applyBacklogTasks({
      config: after,
      checkoutPath: checkout,
      registryRoot: ROOT,
      schedule,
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
          prompt: jobPrompt(proposal, checkout, REGISTRY),
          timing: { kind: 'rrule', rrule },
          target: { kind: 'new', create: { cwd: checkout } },
        },
      },
    ])
    expect(schedule.tasks.find((task) => task.title === backlogTaskTitle('proposal'))?.rrule).toBe(
      rrule,
    )
  })

  it('creates only the new job and leaves the existing tasks unchanged', async () => {
    const schedule = new FakeSchedule()
    const checkout = await tempCheckout()
    const before = parseBacklogConfig(undefined, ROOT)
    await applyBacklogTasks({
      config: before,
      checkoutPath: checkout,
      registryRoot: ROOT,
      schedule,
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
      checkoutPath: checkout,
      registryRoot: ROOT,
      schedule,
    })
    expect(plan.created).toEqual(['docs'])
    expect(plan.updated).toEqual([])
    expect(plan.removed).toEqual([])
  })

  it('keeps two projects with one task title apart', async () => {
    const schedule = new FakeSchedule()
    const checkoutA = await tempCheckout()
    const checkoutB = await tempCheckout()
    const configA = parseBacklogConfig(undefined, 'work/a')
    const configB = parseBacklogConfig(undefined, 'work/b')
    await applyBacklogTasks({
      config: configA,
      checkoutPath: checkoutA,
      registryRoot: 'work/a',
      schedule,
    })
    const tasksAfterA = schedule.tasks.length
    await applyBacklogTasks({
      config: configB,
      checkoutPath: checkoutB,
      registryRoot: 'work/b',
      schedule,
    })
    // Project B creates its own monitor and never adopts or deletes A's task.
    expect(schedule.tasks).toHaveLength(
      tasksAfterA + configB.jobs.filter((job) => job.enabled).length,
    )
    expect(schedule.edits).toEqual([])
    const monitorA = (await readTaskBinding(checkoutA))?.jobs.monitor
    const monitorB = (await readTaskBinding(checkoutB))?.jobs.monitor
    expect(monitorA).toBeDefined()
    expect(monitorB).toBeDefined()
    expect(monitorA).not.toBe(monitorB)

    const disabled = parseBacklogConfig(
      JSON.stringify({ jobs: [{ id: 'monitor', enabled: false }] }),
      'work/a',
    )
    const plan = await applyBacklogTasks({
      config: disabled,
      checkoutPath: checkoutA,
      registryRoot: 'work/a',
      schedule,
    })
    // A's sync deletes only A's task; B's same-titled task survives.
    expect(plan.removed).toEqual(['monitor'])
    expect(schedule.tasks.some((task) => task.id === monitorA)).toBe(false)
    expect(schedule.tasks.some((task) => task.id === monitorB)).toBe(true)
  })

  it('moves every task to a changed checkout path', async () => {
    const schedule = new FakeSchedule()
    const checkoutA = await tempCheckout()
    const checkoutB = await tempCheckout()
    const config = parseBacklogConfig(undefined, ROOT)
    await applyBacklogTasks({
      config,
      checkoutPath: checkoutA,
      registryRoot: ROOT,
      schedule,
    })
    const before = (await readTaskBinding(checkoutA))?.jobs ?? {}
    const plan = await applyBacklogTasks({
      config,
      checkoutPath: checkoutB,
      registryRoot: ROOT,
      schedule,
    })
    expect(plan.created).toEqual([])
    expect(plan.removed).toEqual([])
    expect(plan.updated).toEqual(config.jobs.filter((job) => job.enabled).map((job) => job.id))
    for (const [jobId, taskId] of Object.entries(before)) {
      expect(schedule.targets.get(taskId)).toBe(checkoutB)
      expect(schedule.tasks.find((task) => task.id === taskId)?.prompt).toContain(
        backlogTaskMarker(jobId, checkoutB, REGISTRY),
      )
    }
    expect((await readTaskBinding(checkoutB))?.checkout).toBe(checkoutB)
  })

  it('keeps the moved tasks and removes the disabled monitor across a checkout move', async () => {
    const schedule = new FakeSchedule()
    const checkoutA = await tempCheckout()
    const checkoutB = await tempCheckout()
    const all = parseBacklogConfig(undefined, ROOT)
    await applyBacklogTasks({
      config: all,
      checkoutPath: checkoutA,
      registryRoot: ROOT,
      schedule,
    })
    const monitorTask = (await readTaskBinding(checkoutA))?.jobs.monitor
    const monitorDisabled = parseBacklogConfig(
      JSON.stringify({ jobs: [{ id: 'monitor', enabled: false }] }),
      ROOT,
    )
    const moved = await applyBacklogTasks({
      config: monitorDisabled,
      checkoutPath: checkoutB,
      registryRoot: ROOT,
      schedule,
    })
    expect(moved.created).toEqual([])
    expect(moved.updated).toEqual(
      all.jobs.filter((job) => job.enabled && job.id !== 'monitor').map((job) => job.id),
    )
    expect(moved.removed).toEqual(['monitor'])
    expect(schedule.tasks.some((task) => task.id === monitorTask)).toBe(false)
    // A sync on the same registry and checkout has nothing left to remove.
    const sync = await applyBacklogTasks({
      config: monitorDisabled,
      checkoutPath: checkoutB,
      registryRoot: ROOT,
      schedule,
    })
    expect(sync.removed).toEqual([])
    // Enabling the monitor again creates exactly one task, in the new checkout.
    const monitorEnabled = parseBacklogConfig(undefined, ROOT)
    const reEnabled = await applyBacklogTasks({
      config: monitorEnabled,
      checkoutPath: checkoutB,
      registryRoot: ROOT,
      schedule,
    })
    expect(reEnabled.created).toEqual(['monitor'])
    const monitors = schedule.tasks.filter((task) => task.title === backlogTaskTitle('monitor'))
    expect(monitors).toHaveLength(1)
    expect(schedule.targets.get(monitors[0]?.id ?? '')).toBe(checkoutB)
    expect((await readTaskBinding(checkoutB))?.jobs.monitor).toBe(monitors[0]?.id)
  })

  it('deletes the task of a job removed from the registry', async () => {
    const schedule = new FakeSchedule()
    const checkout = await tempCheckout()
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
      checkoutPath: checkout,
      registryRoot: ROOT,
      schedule,
    })
    const docsTask = (await readTaskBinding(checkout))?.jobs.docs
    expect(docsTask).toBeDefined()
    const plan = await applyBacklogTasks({
      config: parseBacklogConfig(undefined, ROOT),
      checkoutPath: checkout,
      registryRoot: ROOT,
      schedule,
    })
    expect(plan.removed).toEqual(['docs'])
    expect(schedule.tasks.some((task) => task.id === docsTask)).toBe(false)
    expect((await readTaskBinding(checkout))?.jobs.docs).toBeUndefined()
  })

  it('creates exactly one dependency task when the dependency job is enabled', async () => {
    const schedule = new FakeSchedule()
    const checkout = await tempCheckout()
    const before = parseBacklogConfig(undefined, ROOT)
    await applyBacklogTasks({
      config: before,
      checkoutPath: checkout,
      registryRoot: ROOT,
      schedule,
    })
    const tasksBefore = schedule.tasks.map((task) => task.id)
    expect(
      schedule.tasks.some((task) => task.title === backlogTaskTitle('dependency-update')),
    ).toBe(false)

    const enabled = parseBacklogConfig(
      JSON.stringify({ jobs: [{ id: 'dependency-update', enabled: true }] }),
      ROOT,
    )
    const plan = await applyBacklogTasks({
      config: enabled,
      checkoutPath: checkout,
      registryRoot: ROOT,
      schedule,
    })
    expect(plan.created).toEqual(['dependency-update'])
    expect(plan.updated).toEqual([])
    expect(plan.removed).toEqual([])
    const creates = schedule.creates.filter(
      (create) => create.title === backlogTaskTitle('dependency-update'),
    )
    expect(creates).toHaveLength(1)
    expect(creates[0]?.rrule).toBe('DTSTART:20260101T000000Z\nRRULE:FREQ=DAILY')
    expect(creates[0]?.prompt).toContain('"backlog-dependency-update" skill')
    expect(creates[0]?.prompt).toContain('backlog_dependency')
    expect(creates[0]?.prompt).toContain('let backlog_dependency acquire and release')
    expect(creates[0]?.prompt).not.toContain('backlog_lock')
    expect(creates[0]?.prompt).toContain(backlogTaskMarker('dependency-update', checkout, REGISTRY))
    expect(creates[0]?.cwd).toBe(checkout)
    // The already scheduled jobs keep their tasks and are neither rewritten nor removed.
    expect(schedule.edits).toEqual([])
    expect(schedule.tasks.slice(0, tasksBefore.length).map((task) => task.id)).toEqual(tasksBefore)
    expect((await readTaskBinding(checkout))?.jobs['dependency-update']).toBeDefined()
  })

  it('edits the dependency task cadence in place and creates no second task', async () => {
    const schedule = new FakeSchedule()
    const checkout = await tempCheckout()
    const enabled = parseBacklogConfig(
      JSON.stringify({ jobs: [{ id: 'dependency-update', enabled: true }] }),
      ROOT,
    )
    await applyBacklogTasks({
      config: enabled,
      checkoutPath: checkout,
      registryRoot: ROOT,
      schedule,
    })
    const rrule = 'DTSTART:20270101T000000Z\nRRULE:FREQ=WEEKLY'
    const edited = parseBacklogConfig(
      JSON.stringify({ jobs: [{ id: 'dependency-update', enabled: true, rrule }] }),
      ROOT,
    )
    const plan = await applyBacklogTasks({
      config: edited,
      checkoutPath: checkout,
      registryRoot: ROOT,
      schedule,
    })
    expect(plan.created).toEqual([])
    expect(plan.updated).toEqual(['dependency-update'])
    expect(plan.removed).toEqual([])
    const tasks = schedule.tasks.filter(
      (task) => task.title === backlogTaskTitle('dependency-update'),
    )
    expect(tasks).toHaveLength(1)
    expect(tasks[0]?.rrule).toBe(rrule)
    expect(
      schedule.creates.filter((create) => create.title === backlogTaskTitle('dependency-update')),
    ).toHaveLength(1)
  })

  it('removes the dependency task when the job is disabled again', async () => {
    const schedule = new FakeSchedule()
    const checkout = await tempCheckout()
    const enabled = parseBacklogConfig(
      JSON.stringify({ jobs: [{ id: 'dependency-update', enabled: true }] }),
      ROOT,
    )
    await applyBacklogTasks({
      config: enabled,
      checkoutPath: checkout,
      registryRoot: ROOT,
      schedule,
    })
    const taskId = (await readTaskBinding(checkout))?.jobs['dependency-update']
    expect(taskId).toBeDefined()
    const plan = await applyBacklogTasks({
      config: parseBacklogConfig(undefined, ROOT),
      checkoutPath: checkout,
      registryRoot: ROOT,
      schedule,
    })
    expect(plan.removed).toEqual(['dependency-update'])
    expect(schedule.tasks.some((task) => task.id === taskId)).toBe(false)
    expect(
      schedule.tasks.some((task) => task.title === backlogTaskTitle('dependency-update')),
    ).toBe(false)
    expect((await readTaskBinding(checkout))?.jobs['dependency-update']).toBeUndefined()
  })
})

describe('scheduled delivery proof', () => {
  const mainRoot = '/bound-main'
  const checkout = '/automation'
  const jobId = 'tokenomics'
  const prompt = `Run the tokenomics job. Task marker: ${backlogTaskMarker(jobId, checkout, registryIdOf(mainRoot))}.`

  const reminderText = (taskId: string, text: string): string =>
    [
      '[SCHEDULE REMINDER]',
      'This is a scheduled message from the user',
      `schedule_id_json: ${JSON.stringify(taskId)}`,
      'occurrence_at: 2027-01-01T04:00:00Z',
      `reminder_prompt_json: ${JSON.stringify(text)}`,
    ].join('\n')

  const message = (text: string, kind = 'schedule'): Record<string, unknown> => ({
    type: 'user/message',
    data: { source: { kind }, content: [{ type: 'text', text }] },
  })

  it('parses only a schedule-produced one-shot reminder and ignores runtime context before it', () => {
    const events = [
      message('runtime context', 'runtime-context'),
      message(reminderText('task-1', prompt)),
    ]
    expect(scheduledReminderFromEvents(events)).toEqual({ taskId: 'task-1', prompt })
    expect(
      scheduledReminderFromEvents([message(reminderText('task-1', prompt), 'user')]),
    ).toBeUndefined()
    expect(
      scheduledReminderFromEvents([
        message(`[SCHEDULE REMINDER BATCH]\n${reminderText('task-1', prompt)}`),
      ]),
    ).toBeUndefined()
    expect(scheduledReminderFromEvents([message(`Copied marker: ${prompt}`)])).toBeUndefined()
    expect(parseScheduledReminderText(reminderText('task-1', prompt))).toEqual({
      taskId: 'task-1',
      prompt,
    })
  })

  it('requires the active bound managed task whose stored prompt equals the delivered reminder', () => {
    const delivery = { taskId: 'task-1', prompt }
    const binding = { checkout, jobs: { [jobId]: 'task-1' } }
    const task = { id: 'task-1', title: 'Backlog: tokenomics', prompt, status: 'active' }
    const base = { delivery, jobId, checkoutPath: checkout, mainRoot, binding, tasks: [task] }
    expect(scheduledReminderMatches(base)).toBe(true)
    expect(
      scheduledReminderMatches({ ...base, delivery: { ...delivery, taskId: 'task-other' } }),
    ).toBe(false)
    expect(
      scheduledReminderMatches({
        ...base,
        binding: { checkout, jobs: { [jobId]: 'task-other' } },
      }),
    ).toBe(false)
    expect(scheduledReminderMatches({ ...base, tasks: [{ ...task, status: 'paused' }] })).toBe(
      false,
    )
    expect(
      scheduledReminderMatches({
        ...base,
        delivery: { ...delivery, prompt: 'ordinary session with copied marker' },
      }),
    ).toBe(false)
    expect(
      scheduledReminderMatches({
        ...base,
        tasks: [
          {
            ...task,
            prompt: `Run another job. Task marker: ${backlogTaskMarker('performance-tuning', checkout, registryIdOf(mainRoot))}.`,
          },
        ],
        delivery: {
          taskId: 'task-1',
          prompt: `Run another job. Task marker: ${backlogTaskMarker('performance-tuning', checkout, registryIdOf(mainRoot))}.`,
        },
      }),
    ).toBe(false)
  })
})

describe('tokenomics bootstrap and sync', () => {
  it('creates no tokenomics task for the disabled default or installation, preserving unrelated enabled tasks', async () => {
    const schedule = new FakeSchedule()
    const checkout = await tempCheckout()
    const config = parseBacklogConfig(undefined, ROOT)
    const plan = await applyBacklogTasks({
      config,
      checkoutPath: checkout,
      registryRoot: ROOT,
      schedule,
    })
    expect(config.jobs.find((job) => job.id === 'tokenomics')?.enabled).toBe(false)
    expect(plan.tasks.some((task) => task.title === 'Backlog: tokenomics')).toBe(false)
    expect(schedule.creates.some((create) => create.title === 'Backlog: tokenomics')).toBe(false)
    expect(schedule.creates.map((create) => create.title)).toEqual(
      expect.arrayContaining([
        'Backlog: proposal',
        'Backlog: exploratory',
        'Backlog: implementation',
        'Backlog: monitor',
      ]),
    )
  })

  it('creates one fresh-session tokenomics task in the automation checkout with the exact recurrence, private marker, and bound main-project context', async () => {
    const schedule = new FakeSchedule()
    const checkout = await tempCheckout()
    const config = configWith([{ id: 'tokenomics', enabled: true }])
    const plan = await applyBacklogTasks({
      config,
      checkoutPath: checkout,
      registryRoot: ROOT,
      schedule,
    })
    expect(plan.created.filter((id) => id === 'tokenomics')).toHaveLength(1)
    const creates = schedule.creates.filter((create) => create.title === 'Backlog: tokenomics')
    expect(creates).toHaveLength(1)
    const created = creates[0]
    expect(created).toMatchObject({
      title: 'Backlog: tokenomics',
      rrule: 'DTSTART:20260101T040000Z\nRRULE:FREQ=DAILY',
      cwd: checkout,
      targetKind: 'new',
    })
    expect(created?.prompt).toContain(
      'Run the "backlog-tokenomics" skill in this checkout for the backlog job "tokenomics".',
    )
    expect(created?.prompt).toContain(backlogTaskMarker('tokenomics', checkout, REGISTRY))
    expect(created?.prompt).toContain(`Evidence root: ${ROOT}.`)
    expect(created?.prompt).toContain('tokenomics_evidence')
    expect(created?.prompt).toContain('tokenomics_window')
    expect(created?.prompt).not.toContain('performance_evidence')
    const binding = await readTaskBinding(checkout)
    const tokenomicsTaskId = binding?.jobs.tokenomics
    expect(tokenomicsTaskId).toBeDefined()
    const otherIds = schedule.tasks
      .filter((task) => task.id !== tokenomicsTaskId)
      .map((task) => task.id)
      .sort()
    // Repeated bootstrap is idempotent and retains ownership.
    const repeat = await applyBacklogTasks({
      config,
      checkoutPath: checkout,
      registryRoot: ROOT,
      schedule,
    })
    expect(repeat.created).toEqual([])
    expect(repeat.updated).toEqual([])
    expect(repeat.removed).toEqual([])
    expect((await readTaskBinding(checkout))?.jobs.tokenomics).toBe(tokenomicsTaskId)
    expect(schedule.tasks.filter((task) => task.title === 'Backlog: tokenomics')).toHaveLength(1)
    // Sync updates only the owned task on a cadence change.
    const changed = configWith([
      { id: 'tokenomics', enabled: true, rrule: 'DTSTART:20260101T050000Z\nRRULE:FREQ=DAILY' },
    ])
    const updated = await applyBacklogTasks({
      config: changed,
      checkoutPath: checkout,
      registryRoot: ROOT,
      schedule,
    })
    expect(updated.updated).toEqual(['tokenomics'])
    expect(updated.created).toEqual([])
    expect(schedule.tasks.find((task) => task.id === tokenomicsTaskId)?.rrule).toBe(
      'DTSTART:20260101T050000Z\nRRULE:FREQ=DAILY',
    )
    expect(
      schedule.tasks
        .filter((task) => task.id !== tokenomicsTaskId)
        .map((task) => task.id)
        .sort(),
    ).toEqual(otherIds)
    // Sync removes only the owned task when disabled, preserving unrelated schedules.
    const disabled = configWith([{ id: 'tokenomics', enabled: false }])
    const removed = await applyBacklogTasks({
      config: disabled,
      checkoutPath: checkout,
      registryRoot: ROOT,
      schedule,
    })
    expect(removed.removed).toEqual(['tokenomics'])
    expect(schedule.tasks.some((task) => task.id === tokenomicsTaskId)).toBe(false)
    expect(schedule.tasks.map((task) => task.id).sort()).toEqual(otherIds)
    expect((await readTaskBinding(checkout))?.jobs.tokenomics).toBeUndefined()
  })
})

describe('persistent issue sessions', () => {
  const repository = 'owner/name'

  async function issueSetup() {
    const schedule = new FakeSchedule()
    const checkout = await tempCheckout()
    const config = parseBacklogConfig(undefined, ROOT)
    const first = await ensureIssueTask({
      root: checkout,
      registryRoot: ROOT,
      repository,
      issue: 7,
      schedule,
    })
    return { schedule, checkout, config, first }
  }

  it('reserves the issue before creating one persistent new_once task', async () => {
    const { schedule, checkout, first } = await issueSetup()
    const second = await ensureIssueTask({
      root: checkout,
      registryRoot: ROOT,
      repository,
      issue: 7,
      schedule,
    })
    expect(first.created).toBe(true)
    expect(second.created).toBe(false)
    expect(second.taskId).toBe(first.taskId)
    expect(schedule.creates).toHaveLength(1)
    expect(schedule.creates[0]?.targetKind).toBe('new_once')
    expect(schedule.creates[0]?.cwd).toBe(checkout)
    expect(schedule.creates[0]?.title).toBe('Backlog issue #7')
    const binding = await readIssueBinding(checkout, 7)
    expect(binding).toMatchObject({
      repository,
      issue: 7,
      checkout,
      taskId: first.taskId,
      status: 'reserved',
    })
  })

  it('records the first delivery session before accepting further work', async () => {
    const { checkout, first } = await issueSetup()
    const prompts: Array<{ requestId: string; sessionId: string; text: string }> = []
    let created = 0
    const session: IssueSessionApi = {
      prompt: (request) => {
        prompts.push({
          requestId: request.requestId,
          sessionId: request.sessionId,
          text: request.content[0]?.text ?? '',
        })
        return Promise.resolve({ accepted: true })
      },
      create: (request) => {
        created += 1
        expect(request.cwd).toBe(checkout)
        return Promise.resolve({ sessionId: 'session-first-7' })
      },
    }
    const firstDelivery = await deliverIssueWork({
      root: checkout,
      repository,
      issue: 7,
      stage: 'explore',
      event: 'issue-label-event-1',
      prompt: 'explore https://github.com/owner/name/issues/7',
      session,
    })
    expect(firstDelivery.sessionId).toBe('session-first-7')
    expect(created).toBe(1)
    expect(prompts).toHaveLength(0)
    expect((await readIssueBinding(checkout, 7))?.sessionId).toBe('session-first-7')
    const second = await deliverIssueWork({
      root: checkout,
      repository,
      issue: 7,
      stage: 'propose',
      event: 'issue-label-event-2',
      prompt: 'propose https://github.com/owner/name/issues/7',
      session,
    })
    expect(second.sessionId).toBe('session-first-7')
    expect(created).toBe(1)
    expect(prompts).toHaveLength(1)
    expect(prompts[0]?.sessionId).toBe('session-first-7')
    expect(prompts[0]?.text).toContain('/issues/7')
    // A replay of the same stage event is idempotent.
    const replay = await deliverIssueWork({
      root: checkout,
      repository,
      issue: 7,
      stage: 'propose',
      event: 'issue-label-event-2',
      prompt: 'propose https://github.com/owner/name/issues/7',
      session,
    })
    expect(replay.repeated).toBe(true)
    expect(prompts).toHaveLength(1)
    expect(first.taskId).toBeTruthy()
  })

  it('serializes deliveries per issue and runs independent issues in parallel', async () => {
    const { schedule, checkout } = await issueSetup()
    const second = await ensureIssueTask({
      root: checkout,
      registryRoot: ROOT,
      repository,
      issue: 8,
      schedule,
    })
    await recordIssueSession(checkout, 7, 'session-issue-7')
    await recordIssueSession(checkout, 8, 'session-issue-8')
    const order: string[] = []
    let activeIssue7 = 0
    let maxIssue7 = 0
    const gates: Array<() => void> = []
    const waitFor = async (predicate: () => boolean, timeoutMs = 15_000): Promise<void> => {
      const deadline = Date.now() + timeoutMs
      while (!predicate()) {
        if (Date.now() > deadline) throw new Error('timed out waiting for deliveries')
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
    }
    const session: IssueSessionApi = {
      prompt: (request) => {
        const issue = request.sessionId === 'session-issue-7' ? 7 : 8
        order.push(`start-${String(issue)}-${request.requestId.split('/')[1] ?? ''}`)
        if (issue === 7) {
          activeIssue7 += 1
          maxIssue7 = Math.max(maxIssue7, activeIssue7)
        }
        return new Promise((resolve) => {
          gates.push(() => {
            if (issue === 7) activeIssue7 -= 1
            order.push(`end-${String(issue)}-${request.requestId.split('/')[1] ?? ''}`)
            resolve({ accepted: true })
          })
        })
      },
    }
    const first = deliverIssueWork({
      root: checkout,
      repository,
      issue: 7,
      stage: 'explore',
      event: 'event-a',
      prompt: 'first',
      session,
    })
    // Make the order deterministic: the second issue-7 delivery is queued only
    // after the first has acquired the active delivery slot.
    await waitFor(() => order.some((entry) => entry.startsWith('start-7-explore')))
    const second7 = deliverIssueWork({
      root: checkout,
      repository,
      issue: 7,
      stage: 'propose',
      event: 'event-b',
      prompt: 'second',
      session,
    })
    const independent = deliverIssueWork({
      root: checkout,
      repository,
      issue: 8,
      stage: 'explore',
      event: 'event-c',
      prompt: 'other issue',
      session,
    })
    const all = Promise.allSettled([first, second7, independent])
    let settled = false
    void all.then(() => {
      settled = true
    })
    try {
      await waitFor(() => gates.length >= 2)
      // Issue 7 has one active delivery; the independent issue started in parallel.
      expect(order.some((entry) => entry.startsWith('start-7'))).toBe(true)
      expect(order.some((entry) => entry.startsWith('start-8'))).toBe(true)
      expect(maxIssue7).toBe(1)
      await waitFor(() => {
        while (gates.length > 0) gates.shift()?.()
        return settled
      }, 15_000)
    } finally {
      while (gates.length > 0) gates.shift()?.()
      await all
    }
    const results = await all
    expect(results.every((result) => result.status === 'fulfilled')).toBe(true)
    // The second issue-7 delivery started only after the first finished.
    const startA = order.findIndex((entry) => entry.startsWith('start-7-explore'))
    const endA = order.findIndex((entry) => entry.startsWith('end-7-explore'))
    const startB = order.findIndex((entry) => entry.startsWith('start-7-propose'))
    expect(startA).toBeGreaterThanOrEqual(0)
    expect(endA).toBeGreaterThan(startA)
    expect(startB).toBeGreaterThan(endA)
    expect(maxIssue7).toBe(1)
    expect((await readIssueBinding(checkout, 8))?.deliveries[0]?.status).toBe('confirmed')
    expect(second.taskId).toBeTruthy()
  })

  it('suspends a missing or inconsistent bound session without replacement', async () => {
    const { schedule, checkout, first } = await issueSetup()
    await recordIssueSession(checkout, 7, 'session-bound-7')
    const session: IssueSessionApi = {
      prompt: () => Promise.resolve({ accepted: true }),
      list: () => Promise.resolve({ items: [] }),
    }
    await expect(
      deliverIssueWork({
        root: checkout,
        repository,
        issue: 7,
        stage: 'explore',
        event: 'event-1',
        prompt: 'explore',
        session,
      }),
    ).rejects.toThrow(/suspended without creating a replacement/u)
    const suspended = await readIssueBinding(checkout, 7)
    expect(suspended?.status).toBe('suspended')
    expect(suspended?.sessionId).toBe('session-bound-7')
    expect(suspended?.taskId).toBe(first.taskId)
    const createsBefore = schedule.creates.length
    await expect(
      ensureIssueTask({
        root: checkout,
        registryRoot: ROOT,
        repository,
        issue: 7,
        schedule,
      }),
    ).rejects.toThrow(/suspended/u)
    expect(schedule.creates).toHaveLength(createsBefore)
    expect((await readIssueBinding(checkout, 7))?.sessionId).toBe('session-bound-7')
  })

  it('suspends the issue when its bound task reports a different session id', async () => {
    const schedule = new FakeSchedule()
    schedule.nextSessionId = 'session-task-7'
    const checkout = await tempCheckout()
    const first = await ensureIssueTask({
      root: checkout,
      registryRoot: ROOT,
      repository,
      issue: 7,
      schedule,
    })
    expect(first.binding.sessionId).toBe('session-task-7')
    const task = schedule.tasks.find((entry) => entry.id === first.taskId)
    if (task === undefined) throw new Error('the issue task was not created')
    ;(task as { sessionId?: string }).sessionId = 'session-conflicting-7'
    await expect(
      ensureIssueTask({
        root: checkout,
        registryRoot: ROOT,
        repository,
        issue: 7,
        schedule,
      }),
    ).rejects.toThrow(/sessionId|session/u)
    const binding = await readIssueBinding(checkout, 7)
    expect(binding?.status).toBe('suspended')
    expect(binding?.sessionId).toBe('session-task-7')
    expect(schedule.creates).toHaveLength(1)
  })

  it('rejects a copied, malformed or unverifiable sessionId marker', async () => {
    const { checkout, first } = await issueSetup()
    await recordIssueSession(checkout, 7, 'session-original-7')
    const binding = await readIssueBinding(checkout, 7)
    expect(
      verifyIssueSessionMarker({
        body: 'Issue text\n\n<!-- dsh-studio:backlog-session sessionId=session-other-9 -->',
        binding,
        repository,
        issue: 7,
        checkout,
      }),
    ).toMatchObject({ ok: false })
    expect(
      verifyIssueSessionMarker({
        body: 'Issue text\n\n<!-- dsh-studio:backlog-session sessionId=bad id -->',
        binding,
        repository,
        issue: 7,
        checkout,
      }),
    ).toMatchObject({ ok: false })
    expect(
      verifyIssueSessionMarker({
        body: '<!-- dsh-studio:backlog-session sessionId=session-original-7 -->',
        binding: undefined,
        repository,
        issue: 7,
        checkout,
      }),
    ).toMatchObject({ ok: false })
    expect(
      verifyIssueSessionMarker({
        body: '<!-- dsh-studio:backlog-session sessionId=session-original-7 -->',
        binding,
        repository,
        issue: 7,
        checkout,
      }),
    ).toEqual({ ok: true })
    let prompted = 0
    await expect(
      deliverIssueWork({
        root: checkout,
        repository,
        issue: 7,
        stage: 'explore',
        event: 'event-copied',
        prompt: 'explore',
        issueBody: 'Copied\n\n<!-- dsh-studio:backlog-session sessionId=session-copied-2 -->',
        session: {
          prompt: () => {
            prompted += 1
            return Promise.resolve({ accepted: true })
          },
        },
      }),
    ).rejects.toThrow(/conflicts with the locally bound session/u)
    expect(prompted).toBe(0)
    const after = await readIssueBinding(checkout, 7)
    expect(after?.sessionId).toBe('session-original-7')
    expect(after?.status).toBe('suspended')
    expect(first.taskId).toBe(after?.taskId)
  })

  it('reopening a completed issue reuses its original session', async () => {
    const { schedule, checkout, first } = await issueSetup()
    await recordIssueSession(checkout, 7, 'session-original-7')
    await completeIssueBinding(checkout, 7)
    expect((await readIssueBinding(checkout, 7))?.status).toBe('completed')
    const repeated = await ensureIssueTask({
      root: checkout,
      registryRoot: ROOT,
      repository,
      issue: 7,
      schedule,
    })
    expect(repeated.created).toBe(false)
    expect(repeated.taskId).toBe(first.taskId)
    expect(repeated.binding.sessionId).toBe('session-original-7')
    expect(schedule.creates).toHaveLength(1)
    const prompts: string[] = []
    const result = await deliverIssueWork({
      root: checkout,
      repository,
      issue: 7,
      stage: 'apply',
      event: 'event-reopened',
      prompt: 'openspec-apply',
      session: {
        prompt: (request) => {
          prompts.push(request.sessionId)
          return Promise.resolve({ accepted: true })
        },
      },
    })
    expect(result.sessionId).toBe('session-original-7')
    expect(prompts).toEqual(['session-original-7'])
  })

  it('groups compatible issues into one change with one coordinator session and separate bindings', async () => {
    const { schedule, checkout } = await issueSetup()
    await ensureIssueTask({
      root: checkout,
      registryRoot: ROOT,
      repository,
      issue: 8,
      schedule,
    })
    await recordIssueSession(checkout, 7, 'session-issue-7')
    await recordIssueSession(checkout, 8, 'session-issue-8')
    const bindings = await assignSharedChange({
      root: checkout,
      change: 'shared-change',
      issues: [7, 8],
      coordinatorIssue: 7,
    })
    expect(bindings).toHaveLength(2)
    expect(bindings.map((binding) => binding.issue)).toEqual([7, 8])
    expect(bindings.every((binding) => binding.change === 'shared-change')).toBe(true)
    expect(bindings.every((binding) => binding.coordinator === 'session-issue-7')).toBe(true)
    expect(bindings.map((binding) => binding.sessionId)).toEqual([
      'session-issue-7',
      'session-issue-8',
    ])
    expect(bindings.map((binding) => binding.taskId)).toEqual(['task-1', 'task-2'])
    await expect(
      assignSharedChange({
        root: checkout,
        change: 'another-change',
        issues: [7],
        coordinatorIssue: 7,
      }),
    ).rejects.toThrow(/already participates in change "shared-change"/u)
  })

  it('registry sync preserves issue tasks and installation creates no schedules', async () => {
    const schedule = new FakeSchedule()
    const checkout = await tempCheckout()
    const issue = await ensureIssueTask({
      root: checkout,
      registryRoot: ROOT,
      repository,
      issue: 7,
      schedule,
    })
    expect(schedule.creates).toHaveLength(1)
    expect(schedule.creates[0]?.targetKind).toBe('new_once')
    const config = parseBacklogConfig(
      JSON.stringify({
        jobs: [
          { id: 'proposal', enabled: true },
          { id: 'exploratory', enabled: false },
          { id: 'refactoring', enabled: false },
          { id: 'implementation', enabled: false },
          { id: 'monitor', enabled: true },
        ],
      }),
      ROOT,
    )
    const first = await applyBacklogTasks({
      config,
      checkoutPath: checkout,
      registryRoot: ROOT,
      schedule,
    })
    expect([...first.created].sort()).toEqual(['monitor', 'proposal'])
    expect(schedule.tasks.some((task) => task.id === issue.taskId)).toBe(true)
    expect((await readIssueBinding(checkout, 7))?.taskId).toBe(issue.taskId)
    const disabled = parseBacklogConfig(
      JSON.stringify({
        jobs: [
          { id: 'proposal', enabled: false },
          { id: 'exploratory', enabled: false },
          { id: 'refactoring', enabled: false },
          { id: 'implementation', enabled: false },
          { id: 'monitor', enabled: false },
        ],
      }),
      ROOT,
    )
    const removed = await applyBacklogTasks({
      config: disabled,
      checkoutPath: checkout,
      registryRoot: ROOT,
      schedule,
    })
    expect([...removed.removed].sort()).toEqual(['monitor', 'proposal'])
    expect(schedule.tasks.map((task) => task.id)).toEqual([issue.taskId])
    // Disabling registry jobs preserves the issue binding and session for recovery.
    expect(await readIssueBinding(checkout, 7)).toMatchObject({
      taskId: issue.taskId,
      repository,
      issue: 7,
    })
  })

  it('serializes concurrent selectors and reconciles an interrupted session creation before binding persistence', async () => {
    const schedule = new FakeSchedule()
    schedule.createDelayMs = 20
    const checkout = await tempCheckout()
    const first = await Promise.all([
      ensureIssueTask({
        root: checkout,
        registryRoot: ROOT,
        repository,
        issue: 7,
        schedule,
      }),
      ensureIssueTask({
        root: checkout,
        registryRoot: ROOT,
        repository,
        issue: 7,
        schedule,
      }),
    ])
    expect(schedule.creates).toHaveLength(1)
    expect(first.map((entry) => entry.taskId)).toEqual(['task-1', 'task-1'])
    expect(first.filter((entry) => entry.created)).toHaveLength(1)
    expect((await readIssueBinding(checkout, 7))?.taskId).toBe('task-1')

    // Crash point: the new_once task exists with its established session, but
    // the local binding was never updated. A restart reconciles it in place.
    const interruptedCheckout = await tempCheckout()
    const interrupted = new FakeSchedule()
    interrupted.nextSessionId = 'session-restored-9'
    await interrupted.create({
      title: 'Backlog issue #9',
      prompt: `Persistent task. ${issueTaskMarker({ registry: registryIdOf(ROOT), issue: 9, checkoutPath: interruptedCheckout })}`,
      timing: { kind: 'rrule', rrule: 'DTSTART:20260101T000000Z\nRRULE:FREQ=DAILY' },
      target: { kind: 'new_once', create: { cwd: interruptedCheckout } },
    } as never)
    const recovered = await ensureIssueTask({
      root: interruptedCheckout,
      registryRoot: ROOT,
      repository,
      issue: 9,
      schedule: interrupted,
    })
    expect(recovered.created).toBe(false)
    expect(recovered.taskId).toBe('task-1')
    expect(recovered.binding.sessionId).toBe('session-restored-9')
    expect(interrupted.creates).toHaveLength(1)
  })

  it('delivers shared decisions to every affected issue session and keeps the coordinator across restart', async () => {
    const { schedule, checkout } = await issueSetup()
    await ensureIssueTask({
      root: checkout,
      registryRoot: ROOT,
      repository,
      issue: 8,
      schedule,
    })
    await recordIssueSession(checkout, 7, 'session-issue-7')
    await recordIssueSession(checkout, 8, 'session-issue-8')
    await assignSharedChange({
      root: checkout,
      change: 'shared-change',
      issues: [7, 8],
      coordinatorIssue: 7,
    })
    const prompts: Array<{ sessionId: string; text: string }> = []
    const session: IssueSessionApi = {
      prompt: (request) => {
        prompts.push({ sessionId: request.sessionId, text: request.content[0]?.text ?? '' })
        return Promise.resolve({ accepted: true })
      },
    }
    const delivered = await deliverSharedDecision({
      root: checkout,
      repository,
      change: 'shared-change',
      stage: 'apply',
      event: 'shared-decision-1',
      session,
      promptForIssue: (binding) =>
        `Shared decision for change shared-change on issue #${String(binding.issue)}: https://github.com/${repository}/issues/${String(binding.issue)}`,
    })
    expect(delivered.map((entry) => entry.issue)).toEqual([7, 8])
    expect(delivered.every((entry) => entry.coordinator === 'session-issue-7')).toBe(true)
    expect(prompts.map((entry) => entry.sessionId).sort()).toEqual([
      'session-issue-7',
      'session-issue-8',
    ])
    expect(prompts.find((entry) => entry.sessionId === 'session-issue-7')?.text).toContain(
      'issues/7',
    )
    expect(prompts.find((entry) => entry.sessionId === 'session-issue-8')?.text).toContain(
      'issues/8',
    )
    // Restart: coordinator binding persists and a replay of the same event is
    // idempotent for every issue.
    expect((await readIssueBinding(checkout, 8))?.coordinator).toBe('session-issue-7')
    const replay = await deliverSharedDecision({
      root: checkout,
      repository,
      change: 'shared-change',
      stage: 'apply',
      event: 'shared-decision-1',
      session,
      promptForIssue: (binding) =>
        `Shared decision for change shared-change on issue #${String(binding.issue)}`,
    })
    expect(replay.every((entry) => entry.result.repeated)).toBe(true)
    expect(prompts).toHaveLength(2)
  })

  it('delivers a shared outcome only to the other sessions and targets explicit covered issues', async () => {
    const { schedule, checkout } = await issueSetup()
    await ensureIssueTask({
      root: checkout,
      registryRoot: ROOT,
      repository,
      issue: 8,
      schedule,
    })
    await recordIssueSession(checkout, 7, 'session-issue-7')
    await recordIssueSession(checkout, 8, 'session-issue-8')
    await assignSharedChange({
      root: checkout,
      change: 'shared-change',
      issues: [7, 8],
      coordinatorIssue: 7,
    })
    const prompts: Array<{ sessionId: string; text: string }> = []
    const session: IssueSessionApi = {
      prompt: (request) => {
        prompts.push({ sessionId: request.sessionId, text: request.content[0]?.text ?? '' })
        return Promise.resolve({ accepted: true })
      },
    }
    const delivered = await deliverSharedDecision({
      root: checkout,
      repository,
      change: 'other-change',
      issues: [8],
      stage: 'implementation-result',
      event: 'implementation-pull-request:12@head',
      excludeSessionId: 'session-issue-7',
      session,
      promptForIssue: (binding) => `Published result for issue #${String(binding.issue)}`,
    })
    expect(delivered.map((entry) => entry.issue)).toEqual([8])
    expect(prompts).toEqual([
      { sessionId: 'session-issue-8', text: 'Published result for issue #8' },
    ])
    const none = await deliverSharedDecision({
      root: checkout,
      repository,
      change: 'other-change',
      issues: [],
      stage: 'implementation-result',
      event: 'implementation-pull-request:13@head',
      session,
      promptForIssue: () => 'unused',
    })
    expect(none).toEqual([])
    expect(prompts).toHaveLength(1)
  })
})

describe('performance-tuning task delivery', () => {
  it('ships disabled by default and creates no performance task', async () => {
    const schedule = new FakeSchedule()
    const checkout = await tempCheckout()
    const config = parseBacklogConfig(undefined, ROOT)
    const plan = await applyBacklogTasks({
      config,
      checkoutPath: checkout,
      registryRoot: ROOT,
      schedule,
    })
    expect(config.jobs.find((job) => job.id === 'performance-tuning')?.enabled).toBe(false)
    expect(plan.created).not.toContain('performance-tuning')
    expect(
      schedule.tasks.some((task) => task.title === backlogTaskTitle('performance-tuning')),
    ).toBe(false)
    expect((await readTaskBinding(checkout))?.mainRoot).toBe(ROOT)
  })

  it('creates exactly one enabled performance task with marker, main root, and binding', async () => {
    const schedule = new FakeSchedule()
    const checkout = await tempCheckout()
    const config = parseBacklogConfig(
      JSON.stringify({ jobs: [{ id: 'performance-tuning', enabled: true }] }),
      ROOT,
    )
    const plan = await applyBacklogTasks({
      config,
      checkoutPath: checkout,
      registryRoot: ROOT,
      schedule,
    })
    expect(plan.created).toContain('performance-tuning')
    const created = schedule.creates.filter(
      (entry) => entry.title === backlogTaskTitle('performance-tuning'),
    )
    expect(created).toHaveLength(1)
    const task = created[0]
    expect(task?.rrule).toBe('DTSTART:20260101T030000Z\nRRULE:FREQ=DAILY')
    expect(task?.cwd).toBe(checkout)
    expect(task?.prompt).toContain(backlogTaskMarker('performance-tuning', checkout, REGISTRY))
    expect(task?.prompt).toContain(`Evidence root: ${ROOT}`)
    expect(task?.prompt).toContain('performance_evidence')
    expect(task?.prompt).toContain('performance_window')
    expect(task?.prompt).toContain('backlog-performance-tuning')
    const binding = await readTaskBinding(checkout)
    expect(binding?.mainRoot).toBe(ROOT)
    expect(binding?.jobs['performance-tuning']).toBeDefined()
    const taskId = binding?.jobs['performance-tuning']
    const repeated = await applyBacklogTasks({
      config,
      checkoutPath: checkout,
      registryRoot: ROOT,
      schedule,
    })
    expect(repeated.created).toEqual([])
    expect(repeated.updated).toEqual([])
    expect(
      schedule.tasks.filter((entry) => entry.title === backlogTaskTitle('performance-tuning')),
    ).toHaveLength(1)
    expect((await readTaskBinding(checkout))?.jobs['performance-tuning']).toBe(taskId)
  })

  it('sync updates or removes only the owned performance task', async () => {
    const schedule = new FakeSchedule()
    const checkout = await tempCheckout()
    const enabled = parseBacklogConfig(
      JSON.stringify({ jobs: [{ id: 'performance-tuning', enabled: true }] }),
      ROOT,
    )
    const first = await applyBacklogTasks({
      config: enabled,
      checkoutPath: checkout,
      registryRoot: ROOT,
      schedule,
    })
    const performanceId = (await readTaskBinding(checkout))?.jobs['performance-tuning']
    const otherIds = schedule.tasks
      .filter((task) => task.title !== backlogTaskTitle('performance-tuning'))
      .map((task) => task.id)
    expect(first.created).toContain('performance-tuning')
    const changed = parseBacklogConfig(
      JSON.stringify({
        jobs: [
          {
            id: 'performance-tuning',
            enabled: true,
            rrule: 'DTSTART:20260101T040000Z\nRRULE:FREQ=DAILY',
          },
        ],
      }),
      ROOT,
    )
    const updated = await applyBacklogTasks({
      config: changed,
      checkoutPath: checkout,
      registryRoot: ROOT,
      schedule,
    })
    expect(updated.updated).toEqual(['performance-tuning'])
    expect(updated.created).toEqual([])
    const updatedTask = schedule.tasks.find((task) => task.id === performanceId)
    expect(updatedTask?.rrule).toBe('DTSTART:20260101T040000Z\nRRULE:FREQ=DAILY')
    expect(
      schedule.tasks.filter((task) => task.id !== performanceId).map((task) => task.id),
    ).toEqual(otherIds)
    const disabled = parseBacklogConfig(
      JSON.stringify({ jobs: [{ id: 'performance-tuning', enabled: false }] }),
      ROOT,
    )
    const removed = await applyBacklogTasks({
      config: disabled,
      checkoutPath: checkout,
      registryRoot: ROOT,
      schedule,
    })
    expect(removed.removed).toEqual(['performance-tuning'])
    expect(schedule.tasks.some((task) => task.id === performanceId)).toBe(false)
    expect((await readTaskBinding(checkout))?.jobs['performance-tuning']).toBeUndefined()
    expect(schedule.tasks.map((task) => task.id).sort()).toEqual(otherIds.sort())
  })
})

describe('daily release scheduling', () => {
  it('creates one release task on explicit enable, updates it on sync, and removes it when disabled', async () => {
    const schedule = new FakeSchedule()
    const checkout = await tempCheckout()
    const disabled = parseBacklogConfig(undefined, ROOT)
    const initial = await applyBacklogTasks({
      config: disabled,
      checkoutPath: checkout,
      registryRoot: ROOT,
      schedule,
    })
    expect(initial.created).not.toContain('release')
    expect(schedule.creates.some((create) => create.title === backlogTaskTitle('release'))).toBe(
      false,
    )
    expect(initial.tasks.filter((task) => task.title === backlogTaskTitle('monitor'))).toHaveLength(
      1,
    )
    const enabled = configWith([{ id: 'release', enabled: true }])
    const created = await applyBacklogTasks({
      config: enabled,
      checkoutPath: checkout,
      registryRoot: ROOT,
      schedule,
    })
    expect(created.created).toEqual(['release'])
    const releaseCreate = schedule.creates.filter(
      (create) => create.title === backlogTaskTitle('release'),
    )
    expect(releaseCreate).toHaveLength(1)
    expect(releaseCreate[0]).toMatchObject({
      title: 'Backlog: release',
      rrule: 'DTSTART:20260101T061500Z\nRRULE:FREQ=DAILY',
      cwd: checkout,
      targetKind: 'new',
    })
    expect(releaseCreate[0]?.prompt).toContain(backlogTaskMarker('release', checkout, REGISTRY))
    expect(releaseCreate[0]?.prompt).toContain('scheduled release protocol')
    expect(releaseCreate[0]?.prompt).toContain('Never create tags or GitHub Releases')
    expect(releaseCreate[0]?.prompt).toContain('backlog_release')
    const rrule = 'DTSTART:20270101T061500Z\nRRULE:FREQ=WEEKLY'
    const changed = configWith([{ id: 'release', enabled: true, rrule }])
    const updated = await applyBacklogTasks({
      config: changed,
      checkoutPath: checkout,
      registryRoot: ROOT,
      schedule,
    })
    expect(updated.updated).toEqual(['release'])
    expect(updated.created).toEqual([])
    expect(
      schedule.tasks.filter((task) => task.title === backlogTaskTitle('release')),
    ).toHaveLength(1)
    expect(schedule.tasks.find((task) => task.title === backlogTaskTitle('release'))?.rrule).toBe(
      rrule,
    )
    const off = configWith([{ id: 'release', enabled: false }])
    const removed = await applyBacklogTasks({
      config: off,
      checkoutPath: checkout,
      registryRoot: ROOT,
      schedule,
    })
    expect(removed.removed).toEqual(['release'])
    expect(schedule.tasks.some((task) => task.title === backlogTaskTitle('release'))).toBe(false)
    expect(
      schedule.tasks.filter((task) => task.title === backlogTaskTitle('monitor')),
    ).toHaveLength(1)
  })
})
