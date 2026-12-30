import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import {
  type AgentLike,
  AutomationPlacementError,
  createAutomationPlacement,
  filterScheduleMessages,
  installAutomationPlacement,
  type MessageLike,
  type PlacementHost,
  type PlacementLeadershipSnapshot,
  type PreStepDecisionLike,
  parseScheduleMessage,
  type ScheduleApiLike,
  type ScheduleCreateRequestLike,
  type ScheduleTaskLike,
} from '../../src/host/automation-placement.js'
import { apply as applyCanary } from '../../src/host/canary.js'
import {
  type LeadReplicationStatus,
  leadershipSnapshotFromReplication,
} from '../../src/host/lead.js'

const tempDirs: string[] = []
const contexts: Context[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-placement-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  for (const ctx of contexts.splice(0)) {
    await ctx.fiber.dispose().catch(() => undefined)
  }
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function request(overrides: Partial<ScheduleCreateRequestLike> = {}): ScheduleCreateRequestLike {
  return {
    title: 'Canary',
    prompt: 'Reply LEADER_OK',
    timing: { kind: 'every', every_seconds: 60 },
    ...overrides,
  }
}

function harness(initial: readonly ScheduleTaskLike[] = []) {
  const tasks = new Map(initial.map((task) => [task.id, task]))
  const creates: ScheduleCreateRequestLike[] = []
  const edits: unknown[] = []
  let nextId = 1
  const schedule: ScheduleApiLike = {
    async create(input) {
      creates.push(input)
      const id = `schedule-${nextId++}`
      const task: ScheduleTaskLike = { id, ...input }
      tasks.set(id, task)
      return task
    },
    async edit(input) {
      edits.push(input)
      const record = input as { readonly id?: unknown; readonly action?: unknown }
      if (record.action === 'delete' && typeof record.id === 'string') {
        return tasks.delete(record.id)
          ? { id: record.id, deleted: true }
          : { id: record.id, code: 'schedule_not_found' }
      }
      return { id: record.id, status: 'active' }
    },
    async view(input) {
      const task = tasks.get(input.id)
      return task ?? { id: input.id, code: 'schedule_not_found' }
    },
    async catalog() {
      return [...tasks.values()]
    },
  }
  return { schedule, tasks, creates, edits }
}

function mount(stateDir: string, schedule: ScheduleApiLike | undefined) {
  return createAutomationPlacement({
    stateDir,
    getSchedule: () => schedule,
    isActiveLeader: () => true,
    warn: () => undefined,
  })
}

describe('automationPlacement service', () => {
  it('creates a leader-only task with a default new_once target and persists the mark', async () => {
    const dir = tempDir()
    const { schedule, creates, tasks } = harness()
    const runtime = mount(dir, schedule)
    const created = await runtime.service.createLeaderTask(request())
    expect(created.id).toBe('schedule-1')
    expect(creates[0]?.target).toEqual({ kind: 'new_once' })
    expect(tasks.has(created.id)).toBe(true)
    expect(runtime.service.isLeaderOnly(created.id)).toBe(true)
    expect(runtime.service.list()).toEqual([created.id])
    expect(existsSync(join(dir, 'automation-placement.json'))).toBe(true)
    const reopened = mount(dir, schedule)
    expect(reopened.service.list()).toEqual([created.id])
  })

  it('marks and clears an existing task without editing Schedule', async () => {
    const dir = tempDir()
    const { schedule, tasks, edits } = harness([{ id: 'existing-task' }])
    const runtime = mount(dir, schedule)
    await runtime.service.setLeaderOnly('existing-task')
    expect(runtime.service.isLeaderOnly('existing-task')).toBe(true)
    expect(edits).toEqual([])
    await runtime.service.clear('existing-task')
    expect(runtime.service.isLeaderOnly('existing-task')).toBe(false)
    expect(runtime.service.list()).toEqual([])
    expect(tasks.has('existing-task')).toBe(true)
    expect(edits).toEqual([])
  })

  it('refuses an existing-session target before creating a task', async () => {
    const dir = tempDir()
    const { schedule, creates } = harness()
    const runtime = mount(dir, schedule)
    await expect(
      runtime.service.createLeaderTask(
        request({ target: { kind: 'session', sessionId: 'session-1' } }),
      ),
    ).rejects.toMatchObject({ code: 'session-target-unsupported' })
    expect(creates).toEqual([])
    expect(runtime.service.list()).toEqual([])
  })

  it('refuses to mark a task that Schedule does not contain', async () => {
    const dir = tempDir()
    const { schedule } = harness()
    const runtime = mount(dir, schedule)
    await expect(runtime.service.setLeaderOnly('missing-task')).rejects.toMatchObject({
      code: 'task-not-found',
    })
    expect(runtime.service.list()).toEqual([])
  })

  it('rejects with a named error when Schedule is unavailable', async () => {
    const dir = tempDir()
    const runtime = mount(dir, undefined)
    await expect(runtime.service.createLeaderTask(request())).rejects.toMatchObject({
      code: 'schedule-unavailable',
    })
    await expect(runtime.service.setLeaderOnly('task-1')).rejects.toMatchObject({
      code: 'schedule-unavailable',
    })
    expect(runtime.service.list()).toEqual([])
  })

  it('removes a newly created task when persisting the mark fails', async () => {
    const dir = tempDir()
    const { schedule, tasks, edits } = harness()
    const runtime = mount(dir, schedule)
    mkdirSync(join(dir, 'automation-placement.json'))
    await expect(runtime.service.createLeaderTask(request())).rejects.toMatchObject({
      code: 'registry-failed',
    })
    expect(tasks.size).toBe(0)
    expect(edits).toEqual([{ id: 'schedule-1', action: 'delete' }])
    expect(runtime.service.list()).toEqual([])
  })

  it('rejects an invalid task id and a corrupt registry', async () => {
    const dir = tempDir()
    const { schedule } = harness()
    const runtime = mount(dir, schedule)
    await expect(runtime.service.setLeaderOnly('')).rejects.toBeInstanceOf(AutomationPlacementError)
    await expect(runtime.service.setLeaderOnly('')).rejects.toMatchObject({
      code: 'invalid-request',
    })

    const corruptDir = tempDir()
    writeFileSync(join(corruptDir, 'automation-placement.json'), '{"version":1}', 'utf8')
    expect(() => mount(corruptDir, schedule)).toThrowError(
      expect.objectContaining({ code: 'registry-failed' }),
    )
  })

  it('writes a normalized durable registry file', async () => {
    const dir = tempDir()
    const { schedule } = harness([{ id: 'b-task' }, { id: 'a-task' }])
    const runtime = mount(dir, schedule)
    await runtime.service.setLeaderOnly('b-task')
    await runtime.service.setLeaderOnly('a-task')
    const saved = JSON.parse(readFileSync(join(dir, 'automation-placement.json'), 'utf8')) as {
      readonly version: number
      readonly leaderOnly: readonly string[]
    }
    expect(saved).toEqual({ version: 1, leaderOnly: ['a-task', 'b-task'] })
  })
})

interface BatchReminder {
  readonly schedule_id: string
  readonly occurrence_at: string
  readonly reminder_prompt: string
}

function scheduleMessage(id: string, text: string): MessageLike {
  return {
    id,
    source: { kind: 'schedule' },
    content: [{ type: 'text', text }],
  }
}

function oneShot(id: string, taskId: string, extra = ''): MessageLike {
  const text = [
    '[SCHEDULE REMINDER]',
    'This is a scheduled message from the user',
    `schedule_id_json: ${JSON.stringify(taskId)}`,
    'occurrence_at: 2026-12-29T10:00:00.000Z',
    `reminder_prompt_json: ${JSON.stringify('Do the thing')}`,
    ...(extra === '' ? [] : [extra]),
  ].join('\n')
  return scheduleMessage(id, text)
}

function batch(id: string, reminders: readonly BatchReminder[]): MessageLike {
  const text = [
    '[SCHEDULE REMINDER BATCH]',
    'This is a scheduled message from the user',
    `reminders_json: ${JSON.stringify(reminders)}`,
  ].join('\n')
  return scheduleMessage(id, text)
}

const ordinaryReminder: BatchReminder = {
  schedule_id: 'ordinary',
  occurrence_at: '2026-12-29T10:00:00.000Z',
  reminder_prompt: 'Ordinary work',
}

const leaderReminder: BatchReminder = {
  schedule_id: 'leader-task',
  occurrence_at: '2026-12-29T10:00:00.000Z',
  reminder_prompt: 'Leader work',
}

describe('Schedule reminder parsing and filtering', () => {
  it('parses one-shot and batch framing and leaves non-schedule messages unparsed', () => {
    expect(parseScheduleMessage(oneShot('m1', 'leader-task', 'source_input_json: "x"'))).toEqual({
      kind: 'one-shot',
      taskId: 'leader-task',
      occurrenceAt: '2026-12-29T10:00:00.000Z',
    })
    expect(parseScheduleMessage(batch('m2', [ordinaryReminder]))).toEqual({
      kind: 'batch',
      reminders: [ordinaryReminder],
    })
    const userMessage: MessageLike = {
      id: 'm3',
      source: { kind: 'user' },
      content: [{ type: 'text', text: 'hello' }],
    }
    expect(parseScheduleMessage(userMessage)).toBeUndefined()
  })

  it('omits occurrenceAt when a one-shot message has no occurrence line', () => {
    const message = scheduleMessage(
      'm-no-occurrence',
      [
        '[SCHEDULE REMINDER]',
        'This is a scheduled message from the user',
        `schedule_id_json: ${JSON.stringify('leader-task')}`,
        `reminder_prompt_json: ${JSON.stringify('Do the thing')}`,
      ].join('\n'),
    )
    const parsed = parseScheduleMessage(message)
    expect(parsed).toEqual({ kind: 'one-shot', taskId: 'leader-task' })
    if (parsed?.kind !== 'one-shot') return
    expect('occurrenceAt' in parsed).toBe(false)
  })

  it('reports suppressed reminders with message and occurrence metadata', () => {
    const withoutOccurrence = scheduleMessage(
      'm-batch-extra',
      [
        '[SCHEDULE REMINDER BATCH]',
        'This is a scheduled message from the user',
        `reminders_json: ${JSON.stringify([
          { schedule_id: 'leader-task', reminder_prompt: 'No occurrence' },
          leaderReminder,
          ordinaryReminder,
        ])}`,
      ].join('\n'),
    )
    const oneShotFiltered = filterScheduleMessages(
      [oneShot('m-one', 'leader-task'), oneShot('m-ordinary', 'ordinary')],
      (id) => id === 'leader-task',
      () => undefined,
    )
    expect(oneShotFiltered.suppressedReminders).toEqual([
      {
        messageId: 'm-one',
        taskId: 'leader-task',
        occurrenceAt: '2026-12-29T10:00:00.000Z',
      },
    ])
    const batchFiltered = filterScheduleMessages(
      [withoutOccurrence],
      (id) => id === 'leader-task',
      () => undefined,
    )
    expect(batchFiltered.suppressedReminders).toEqual([
      { messageId: 'm-batch-extra', taskId: 'leader-task' },
      {
        messageId: 'm-batch-extra',
        taskId: 'leader-task',
        occurrenceAt: '2026-12-29T10:00:00.000Z',
      },
    ])
    expect(parseScheduleMessage(batchFiltered.messages[0] as MessageLike)).toEqual({
      kind: 'batch',
      reminders: [ordinaryReminder],
    })
  })

  it('drops a fully leader-only one-shot and leaves an ordinary one-shot unchanged', () => {
    const leader = oneShot('m1', 'leader-task')
    const ordinary = oneShot('m2', 'ordinary')
    const dropped = filterScheduleMessages(
      [leader],
      (id) => id === 'leader-task',
      () => undefined,
    )
    expect(dropped.messages).toEqual([])
    expect(dropped.droppedIds.has('m1')).toBe(true)
    expect(dropped.suppressed).toBe(true)

    const kept = filterScheduleMessages(
      [ordinary],
      (id) => id === 'leader-task',
      () => undefined,
    )
    expect(kept.messages).toEqual([ordinary])
    expect(kept.suppressed).toBe(false)
  })

  it('keeps source observation text on an allowed one-shot reminder', () => {
    const message = oneShot('m1', 'ordinary', 'source_input_json: "observation"')
    const result = filterScheduleMessages(
      [message],
      (id) => id === 'leader-task',
      () => undefined,
    )
    expect(result.messages).toEqual([message])
    expect(result.suppressed).toBe(false)
  })

  it('rewrites a mixed batch without changing its Message id or source', () => {
    const message = batch('mixed-1', [leaderReminder, ordinaryReminder])
    const result = filterScheduleMessages(
      [message],
      (id) => id === 'leader-task',
      () => undefined,
    )
    expect(result.suppressed).toBe(true)
    expect(result.messages).toHaveLength(1)
    const kept = result.messages[0]
    expect(kept?.id).toBe('mixed-1')
    expect(kept?.source).toEqual({ kind: 'schedule' })
    expect(parseScheduleMessage(kept as MessageLike)).toEqual({
      kind: 'batch',
      reminders: [ordinaryReminder],
    })
  })

  it('rewrites only the batch payload and preserves other text lines and blocks', () => {
    const message: MessageLike = {
      id: 'mixed-context',
      source: { kind: 'schedule' },
      content: [
        {
          type: 'text',
          text: [
            'LISTENER_PREFACE',
            '[SCHEDULE REMINDER BATCH]',
            'This is a scheduled message from the user',
            `reminders_json: ${JSON.stringify([leaderReminder, ordinaryReminder])}`,
            'LISTENER_SUFFIX',
          ].join('\n'),
        },
        { type: 'text', text: 'SECOND_LISTENER_BLOCK' },
      ],
    }
    const result = filterScheduleMessages(
      [message],
      (id) => id === 'leader-task',
      () => undefined,
    )
    expect(result.suppressed).toBe(true)
    expect(result.messages).toHaveLength(1)
    const kept = result.messages[0]
    expect(kept?.id).toBe('mixed-context')
    expect(kept?.source).toEqual({ kind: 'schedule' })
    expect(kept?.content).toHaveLength(2)
    expect(kept?.content[0]?.text).toContain('LISTENER_PREFACE')
    expect(kept?.content[0]?.text).toContain('LISTENER_SUFFIX')
    expect(kept?.content[1]?.text).toBe('SECOND_LISTENER_BLOCK')
    expect(parseScheduleMessage(kept as MessageLike)).toEqual({
      kind: 'batch',
      reminders: [ordinaryReminder],
    })
  })

  it('suppresses a leader-only reminder with an additional content block', () => {
    const message: MessageLike = {
      ...oneShot('multi-block', 'leader-task'),
      content: [
        ...oneShot('multi-block', 'leader-task').content,
        { type: 'text', text: 'LATE_LISTENER_BLOCK' },
      ],
    }
    const result = filterScheduleMessages(
      [message],
      (id) => id === 'leader-task',
      () => undefined,
    )
    expect(result.suppressed).toBe(true)
    expect(result.droppedIds.has('multi-block')).toBe(false)
    expect(result.messages).toHaveLength(1)
    expect(result.messages[0]?.id).toBe('multi-block')
    expect(result.messages[0]?.source).toEqual({ kind: 'schedule' })
    expect(result.messages[0]?.content).toEqual([{ type: 'text', text: 'LATE_LISTENER_BLOCK' }])
  })

  it('drops a batch containing only leader-only reminders', () => {
    const message = batch('leader-batch', [leaderReminder])
    const result = filterScheduleMessages(
      [message],
      (id) => id === 'leader-task',
      () => undefined,
    )
    expect(result.messages).toEqual([])
    expect(result.droppedIds.has('leader-batch')).toBe(true)
  })

  it('leaves ordinary user messages untouched and warns on unrecognized Schedule framing', () => {
    const warnings: string[] = []
    const userMessage: MessageLike = {
      id: 'user-1',
      source: { kind: 'user' },
      content: [{ type: 'text', text: 'ordinary user text' }],
    }
    const malformed = scheduleMessage('bad-1', 'This has no pinned reminder framing')
    const result = filterScheduleMessages(
      [userMessage, malformed],
      () => true,
      (message) => warnings.push(message),
    )
    expect(result.messages).toEqual([userMessage, malformed])
    expect(result.suppressed).toBe(false)
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('bad-1')
  })

  it('leaves Schedule change notices unchanged on a follower', () => {
    const warnings: string[] = []
    const notice = scheduleMessage(
      'notice-1',
      [
        '[SCHEDULE CHANGE]',
        'A scheduled task involving this session was changed outside this session. This notice is not a delivery of the task and needs no action.',
        'change: created',
        `schedule_id_json: ${JSON.stringify('leader-task')}`,
        `schedule_title_json: ${JSON.stringify('Leader task')}`,
      ].join('\n'),
    )
    const result = filterScheduleMessages(
      [notice],
      () => true,
      (message) => warnings.push(message),
    )
    expect(result.messages).toEqual([notice])
    expect(result.suppressed).toBe(false)
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('notice-1')
  })
})

interface TestAgent extends AgentLike {
  readonly id: string
  readonly inbox: { nextTurn: MessageLike[]; nextStep: MessageLike[] }
  wakeCount: number
  wake(): void
}

function testAgent(id: string, onWake?: () => void): TestAgent {
  const agent: TestAgent = {
    id,
    inbox: { nextTurn: [], nextStep: [] },
    wakeCount: 0,
    wake() {
      agent.wakeCount += 1
      onWake?.()
    },
  }
  return agent
}

interface PreStepOptions {
  readonly defaultMessages?: readonly MessageLike[]
  readonly onNext?: () => void
}

async function runPreStep(
  ctx: Context,
  agent: AgentLike,
  messages: readonly MessageLike[],
  options: PreStepOptions = {},
): Promise<PreStepDecisionLike> {
  const waterfall = (
    ctx as unknown as {
      waterfall(
        name: string,
        payload: unknown,
        next: () => Promise<PreStepDecisionLike>,
      ): Promise<PreStepDecisionLike>
    }
  ).waterfall.bind(ctx)
  return await waterfall(
    'agent/pre-step',
    {
      agent,
      messages,
      turn: 1,
      step: 1,
      signal: new AbortController().signal,
      modelSelection: { provider: 'test', model: 'test' },
    },
    () => {
      options.onNext?.()
      return Promise.resolve({
        kind: 'enter',
        messages: options.defaultMessages ?? messages,
      })
    },
  )
}

function emitStatus(ctx: Context, agent: AgentLike, status: 'idle' | 'running'): void {
  ;(ctx as unknown as { emit(name: string, payload: unknown): void }).emit('agent/status', {
    agent,
    status,
  })
}

function installOnContext(
  schedule: ScheduleApiLike,
  stateDir: string,
  isActiveLeader: () => boolean,
  warnings: string[] = [],
  beforeInstall?: (ctx: Context) => void,
  getLeadershipSnapshot?: () => PlacementLeadershipSnapshot,
) {
  const ctx = new Context()
  contexts.push(ctx)
  ;(ctx.provide as unknown as (name: string, value: unknown) => unknown)('schedule', schedule)
  beforeInstall?.(ctx)
  const runtime = installAutomationPlacement(ctx as unknown as PlacementHost, {
    stateDir,
    isActiveLeader,
    warn: (message) => warnings.push(message),
    ...(getLeadershipSnapshot === undefined ? {} : { getLeadershipSnapshot }),
  })
  return { ctx, runtime }
}

async function waitFor(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    if (predicate()) return
    await new Promise((resolve) => setImmediate(resolve))
  }
  throw new Error('condition was not reached')
}

function loopAgent(ctx: Context, id: string, holdFirstModel?: Promise<void>) {
  const userMessages: MessageLike[] = []
  const modelCalls: MessageLike[][] = []
  let stepStarts = 0
  let running = false
  let held = false
  let activeCtx = ctx
  const agent = testAgent(id, () => {
    if (running) return
    running = true
    void (async () => {
      try {
        for (;;) {
          const message = agent.inbox.nextTurn.shift()
          if (message === undefined) break
          const decision = await runPreStep(activeCtx, agent, [message])
          if (decision.kind === 'reject' || decision.messages.length === 0) break
          for (const accepted of decision.messages) {
            if (accepted.source.kind !== 'runtime-context') userMessages.push(accepted)
          }
          stepStarts += 1
          modelCalls.push(
            decision.messages.filter((item) => item.source.kind !== 'runtime-context'),
          )
          if (holdFirstModel !== undefined && !held) {
            held = true
            await holdFirstModel
          }
        }
      } finally {
        running = false
        emitStatus(activeCtx, agent, 'idle')
      }
    })()
  })
  return {
    agent,
    userMessages,
    modelCalls,
    get stepStarts() {
      return stepStarts
    },
    isIdle() {
      return !running && agent.inbox.nextTurn.length === 0
    },
    setContext(next: Context) {
      activeCtx = next
    },
    enqueue(message: MessageLike) {
      agent.inbox.nextTurn.push(message)
    },
  }
}

describe('automationPlacement pre-step gate', () => {
  it('passes a leader-only reminder on the active leader without touching Schedule state', async () => {
    const dir = tempDir()
    const scheduled = {
      id: 'leader-task',
      scheduledAt: '2026-12-30T10:00:00.000Z',
      lastDelivery: { messageId: 'prior', targetSessionId: 'session-1' },
    }
    const { schedule, tasks } = harness([scheduled])
    const before = JSON.stringify([...tasks.values()])
    const { ctx, runtime } = installOnContext(schedule, dir, () => true)
    await runtime.service.setLeaderOnly('leader-task')
    const agent = testAgent('leader-session')
    const message = oneShot('m-leader', 'leader-task')
    let nextCalls = 0
    const decision = await runPreStep(ctx, agent, [message], {
      onNext: () => {
        nextCalls += 1
      },
    })
    expect(nextCalls).toBe(1)
    expect(decision).toEqual({ kind: 'enter', messages: [message] })
    expect(JSON.stringify([...tasks.values()])).toBe(before)
  })

  it('warns about an unrecognized Schedule message on the leader', async () => {
    const dir = tempDir()
    const warnings: string[] = []
    const { schedule } = harness([{ id: 'leader-task' }])
    const { ctx, runtime } = installOnContext(schedule, dir, () => true, warnings)
    await runtime.service.setLeaderOnly('leader-task')
    const malformed = scheduleMessage('bad-leader', 'unrecognized Schedule framing')
    const decision = await runPreStep(ctx, testAgent('a'), [malformed])
    expect(decision).toEqual({ kind: 'enter', messages: [malformed] })
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('bad-leader')
  })

  it('warns about an unrecognized Schedule message when the registry is empty on a follower', async () => {
    const dir = tempDir()
    const warnings: string[] = []
    const { schedule } = harness()
    const { ctx } = installOnContext(schedule, dir, () => false, warnings)
    const malformed = scheduleMessage('bad-empty', 'unrecognized Schedule framing')
    const decision = await runPreStep(ctx, testAgent('a'), [malformed])
    expect(decision).toEqual({ kind: 'enter', messages: [malformed] })
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('bad-empty')
  })

  it('uses one registry snapshot across next() and applies concurrent clears to later steps', async () => {
    const dir = tempDir()
    const { schedule } = harness([{ id: 'leader-task' }])
    const { ctx, runtime } = installOnContext(schedule, dir, () => false)
    await runtime.service.setLeaderOnly('leader-task')
    ;(
      ctx as unknown as {
        on(
          name: string,
          listener: (
            payload: unknown,
            next: () => Promise<PreStepDecisionLike>,
          ) => Promise<PreStepDecisionLike>,
        ): unknown
      }
    ).on('agent/pre-step', async (_payload, next) => {
      const decision = await next()
      await runtime.service.clear('leader-task')
      return decision
    })
    const leaderMessage = oneShot('m-leader', 'leader-task')
    const ordinaryMessage: MessageLike = {
      id: 'm-user',
      source: { kind: 'user' },
      content: [{ type: 'text', text: 'ordinary' }],
    }
    const decision = await runPreStep(ctx, testAgent('a'), [leaderMessage, ordinaryMessage])
    expect(decision).toEqual({ kind: 'enter', messages: [ordinaryMessage] })
    expect(runtime.service.isLeaderOnly('leader-task')).toBe(false)
    const laterDecision = await runPreStep(ctx, testAgent('a'), [leaderMessage])
    expect(laterDecision).toEqual({ kind: 'enter', messages: [leaderMessage] })
  })

  it('suppresses a leader-only reminder on a follower without calling next()', async () => {
    const dir = tempDir()
    const { schedule } = harness([{ id: 'leader-task' }])
    const { ctx, runtime } = installOnContext(schedule, dir, () => false)
    await runtime.service.setLeaderOnly('leader-task')
    const agent = testAgent('follower-session')
    let nextCalls = 0
    const decision = await runPreStep(ctx, agent, [oneShot('m-follower', 'leader-task')], {
      onNext: () => {
        nextCalls += 1
      },
    })
    expect(nextCalls).toBe(0)
    expect(decision).toEqual({ kind: 'enter', messages: [] })
  })

  it('registers the gate ahead of listeners installed before placement', async () => {
    const dir = tempDir()
    const { schedule } = harness([{ id: 'leader-task' }])
    let earlierCalls = 0
    const contextMessage: MessageLike = {
      id: 'runtime-context',
      source: { kind: 'runtime-context' },
      content: [{ type: 'text', text: 'context' }],
    }
    const { ctx, runtime } = installOnContext(
      schedule,
      dir,
      () => false,
      [],
      (raw) => {
        ;(
          raw as unknown as {
            on(
              name: string,
              listener: (
                payload: unknown,
                next: () => Promise<PreStepDecisionLike>,
              ) => Promise<PreStepDecisionLike>,
            ): unknown
          }
        ).on('agent/pre-step', async (_payload, next) => {
          earlierCalls += 1
          const decision = await next()
          if (decision.kind !== 'enter') return decision
          return { ...decision, messages: [...decision.messages, contextMessage] }
        })
      },
    )
    await runtime.service.setLeaderOnly('leader-task')
    const suppressed = await runPreStep(ctx, testAgent('follower'), [
      oneShot('m-follower', 'leader-task'),
    ])
    expect(earlierCalls).toBe(0)
    expect(suppressed).toEqual({ kind: 'enter', messages: [] })

    const ordinaryMessage: MessageLike = {
      id: 'm-user',
      source: { kind: 'user' },
      content: [{ type: 'text', text: 'hello' }],
    }
    const allowed = await runPreStep(ctx, testAgent('follower'), [ordinaryMessage])
    expect(earlierCalls).toBe(1)
    expect(allowed).toEqual({ kind: 'enter', messages: [ordinaryMessage, contextMessage] })
  })

  it('suppresses when leadership is missing or the lookup throws', async () => {
    const dirA = tempDir()
    const { schedule: scheduleA } = harness([{ id: 'leader-task' }])
    const absent = installOnContext(scheduleA, dirA, () => false)
    await absent.runtime.service.setLeaderOnly('leader-task')
    expect(await runPreStep(absent.ctx, testAgent('a'), [oneShot('m1', 'leader-task')])).toEqual({
      kind: 'enter',
      messages: [],
    })

    const dirB = tempDir()
    const { schedule: scheduleB } = harness([{ id: 'leader-task' }])
    const throwing = installOnContext(scheduleB, dirB, () => {
      throw new Error('cluster unavailable')
    })
    await throwing.runtime.service.setLeaderOnly('leader-task')
    expect(await runPreStep(throwing.ctx, testAgent('b'), [oneShot('m2', 'leader-task')])).toEqual({
      kind: 'enter',
      messages: [],
    })
  })

  it('leaves ordinary tasks and non-schedule user Messages unchanged on a follower', async () => {
    const dir = tempDir()
    const { schedule } = harness([{ id: 'leader-task' }, { id: 'ordinary-task' }])
    const { ctx, runtime } = installOnContext(schedule, dir, () => false)
    await runtime.service.setLeaderOnly('leader-task')
    const ordinary = oneShot('m-ordinary', 'ordinary-task')
    const userMessage: MessageLike = {
      id: 'm-user',
      source: { kind: 'user' },
      content: [{ type: 'text', text: 'hello' }],
    }
    let nextCalls = 0
    const decision = await runPreStep(ctx, testAgent('a'), [ordinary, userMessage], {
      onNext: () => {
        nextCalls += 1
      },
    })
    expect(nextCalls).toBe(1)
    expect(decision).toEqual({ kind: 'enter', messages: [ordinary, userMessage] })
  })

  it('keeps ordinary reminders and later listener context from a mixed batch', async () => {
    const dir = tempDir()
    const { schedule } = harness([{ id: 'leader-task' }, { id: 'ordinary-task' }])
    const { ctx, runtime } = installOnContext(schedule, dir, () => false)
    await runtime.service.setLeaderOnly('leader-task')
    const contextMessage: MessageLike = {
      id: 'runtime-context',
      source: { kind: 'runtime-context' },
      content: [{ type: 'text', text: 'context' }],
    }
    ;(
      ctx as unknown as {
        on(
          name: string,
          listener: (
            payload: unknown,
            next: () => Promise<PreStepDecisionLike>,
          ) => Promise<PreStepDecisionLike>,
        ): unknown
      }
    ).on('agent/pre-step', async (_payload, next) => {
      const decision = await next()
      if (decision.kind !== 'enter') return decision
      return { ...decision, messages: [...decision.messages, contextMessage] }
    })
    const message = batch('m-mixed', [leaderReminder, ordinaryReminder])
    const decision = await runPreStep(ctx, testAgent('a'), [message])
    expect(decision.kind).toBe('enter')
    if (decision.kind !== 'enter') return
    expect(decision.messages).toHaveLength(2)
    const first = decision.messages[0]
    expect(first?.id).toBe('m-mixed')
    expect(first?.source).toEqual({ kind: 'schedule' })
    expect(parseScheduleMessage(first as MessageLike)).toEqual({
      kind: 'batch',
      reminders: [ordinaryReminder],
    })
    expect(decision.messages[1]).toBe(contextMessage)
  })

  it('preserves later listener changes to an allowed reminder in a mixed batch', async () => {
    const dir = tempDir()
    const { schedule } = harness([{ id: 'leader-task' }, { id: 'ordinary-task' }])
    const { ctx, runtime } = installOnContext(schedule, dir, () => false)
    await runtime.service.setLeaderOnly('leader-task')
    ;(
      ctx as unknown as {
        on(
          name: string,
          listener: (
            payload: unknown,
            next: () => Promise<PreStepDecisionLike>,
          ) => Promise<PreStepDecisionLike>,
        ): unknown
      }
    ).on('agent/pre-step', async (_payload, next) => {
      const decision = await next()
      if (decision.kind !== 'enter') return decision
      return {
        ...decision,
        messages: decision.messages.map((item) => {
          const parsed = parseScheduleMessage(item)
          if (parsed?.kind !== 'batch') return item
          const reminders = parsed.reminders.map((reminder) =>
            reminder.schedule_id === 'ordinary'
              ? { ...reminder, reminder_prompt: 'Changed by a later listener' }
              : reminder,
          )
          const text = [
            '[SCHEDULE REMINDER BATCH]',
            'This is a scheduled message from the user',
            `reminders_json: ${JSON.stringify(reminders)}`,
          ].join('\n')
          return { ...item, content: [{ type: 'text', text }] }
        }),
      }
    })
    const message = batch('m-mixed', [leaderReminder, ordinaryReminder])
    const decision = await runPreStep(ctx, testAgent('a'), [message])
    expect(decision.kind).toBe('enter')
    if (decision.kind !== 'enter') return
    expect(decision.messages).toHaveLength(1)
    expect(parseScheduleMessage(decision.messages[0] as MessageLike)).toEqual({
      kind: 'batch',
      reminders: [{ ...ordinaryReminder, reminder_prompt: 'Changed by a later listener' }],
    })
  })

  it('preserves later listener lines and blocks while filtering a mixed batch', async () => {
    const dir = tempDir()
    const { schedule } = harness([{ id: 'leader-task' }, { id: 'ordinary-task' }])
    const { ctx, runtime } = installOnContext(schedule, dir, () => false)
    await runtime.service.setLeaderOnly('leader-task')
    ;(
      ctx as unknown as {
        on(
          name: string,
          listener: (
            payload: unknown,
            next: () => Promise<PreStepDecisionLike>,
          ) => Promise<PreStepDecisionLike>,
        ): unknown
      }
    ).on('agent/pre-step', async (_payload, next) => {
      const decision = await next()
      if (decision.kind !== 'enter') return decision
      return {
        ...decision,
        messages: decision.messages.map((item) => {
          if (item.id !== 'm-mixed') return item
          const [first, ...rest] = item.content
          if (first === undefined) return item
          const text = first.text ?? ''
          return {
            ...item,
            content: [
              { ...first, type: 'text', text: `LISTENER_PREFACE\n${text}\nLISTENER_SUFFIX` },
              ...rest,
              { type: 'text', text: 'LATE_LISTENER_BLOCK' },
            ],
          }
        }),
      }
    })
    const message = batch('m-mixed', [leaderReminder, ordinaryReminder])
    const decision = await runPreStep(ctx, testAgent('a'), [message])
    expect(decision.kind).toBe('enter')
    if (decision.kind !== 'enter') return
    expect(decision.messages).toHaveLength(1)
    const kept = decision.messages[0] as MessageLike
    expect(kept.content).toHaveLength(2)
    expect(kept.content[0]?.text).toContain('LISTENER_PREFACE')
    expect(kept.content[0]?.text).toContain('LISTENER_SUFFIX')
    expect(kept.content[1]?.text).toBe('LATE_LISTENER_BLOCK')
    expect(parseScheduleMessage(kept)).toEqual({
      kind: 'batch',
      reminders: [ordinaryReminder],
    })
  })

  it('suppresses a leader-only reminder after a later listener adds a content block', async () => {
    const dir = tempDir()
    const { schedule } = harness([{ id: 'leader-task' }])
    const { ctx, runtime } = installOnContext(schedule, dir, () => false)
    await runtime.service.setLeaderOnly('leader-task')
    ;(
      ctx as unknown as {
        on(
          name: string,
          listener: (
            payload: unknown,
            next: () => Promise<PreStepDecisionLike>,
          ) => Promise<PreStepDecisionLike>,
        ): unknown
      }
    ).on('agent/pre-step', async (_payload, next) => {
      const decision = await next()
      if (decision.kind !== 'enter') return decision
      return {
        ...decision,
        messages: decision.messages.map((item) =>
          item.id === 'm-multi'
            ? {
                ...item,
                content: [...item.content, { type: 'text', text: 'LATE_LISTENER_BLOCK' }],
              }
            : item,
        ),
      }
    })
    const message = oneShot('m-multi', 'leader-task')
    const userMessage: MessageLike = {
      id: 'm-user',
      source: { kind: 'user' },
      content: [{ type: 'text', text: 'ordinary user input' }],
    }
    const decision = await runPreStep(ctx, testAgent('a'), [message, userMessage])
    expect(decision.kind).toBe('enter')
    if (decision.kind !== 'enter') return
    expect(decision.messages).toHaveLength(2)
    expect(decision.messages[0]?.content).toEqual([{ type: 'text', text: 'LATE_LISTENER_BLOCK' }])
    expect(decision.messages[1]).toEqual(userMessage)
    expect(JSON.stringify(decision.messages)).not.toContain('schedule_id_json')
  })

  it('applies the same gate to manual and source-observation reminders', async () => {
    const dir = tempDir()
    const { schedule } = harness([{ id: 'leader-task' }])
    let leader = false
    const { ctx, runtime } = installOnContext(schedule, dir, () => leader)
    await runtime.service.setLeaderOnly('leader-task')
    const message = oneShot('m-source', 'leader-task', 'source_input_json: "observed"')
    const agent = testAgent('a')
    expect(await runPreStep(ctx, agent, [message])).toEqual({ kind: 'enter', messages: [] })
    leader = true
    const decision = await runPreStep(ctx, agent, [message])
    expect(decision).toEqual({ kind: 'enter', messages: [message] })
  })

  it('continues queued ordinary next-turn input after a suppressed reminder becomes idle', async () => {
    const dir = tempDir()
    const { schedule } = harness([{ id: 'leader-task' }])
    const { ctx, runtime } = installOnContext(schedule, dir, () => false)
    await runtime.service.setLeaderOnly('leader-task')
    const loop = loopAgent(ctx, 'queued-session')
    const leaderReminder = oneShot('m-reminder', 'leader-task')
    const ordinary: MessageLike = {
      id: 'm-ordinary',
      source: { kind: 'user' },
      content: [{ type: 'text', text: 'ordinary queued input' }],
    }
    loop.enqueue(leaderReminder)
    loop.enqueue(ordinary)
    loop.agent.wake()
    await waitFor(() => loop.isIdle())
    expect(loop.agent.wakeCount).toBe(2)
    expect(loop.stepStarts).toBe(1)
    expect(loop.userMessages).toEqual([ordinary])
    expect(loop.modelCalls).toEqual([[ordinary]])
  })

  it('wakes once idle for an ordinary message appended before idle, and not when inbox is empty', async () => {
    const dir = tempDir()
    const { schedule } = harness([{ id: 'leader-task' }])
    const { ctx, runtime } = installOnContext(schedule, dir, () => false)
    await runtime.service.setLeaderOnly('leader-task')
    const agent = testAgent('arriving')
    expect(await runPreStep(ctx, agent, [oneShot('m1', 'leader-task')])).toEqual({
      kind: 'enter',
      messages: [],
    })
    agent.inbox.nextTurn.push({
      id: 'arrived',
      source: { kind: 'user' },
      content: [{ type: 'text', text: 'arrived before idle' }],
    })
    emitStatus(ctx, agent, 'running')
    expect(agent.wakeCount).toBe(0)
    emitStatus(ctx, agent, 'idle')
    expect(agent.wakeCount).toBe(1)

    const emptyAgent = testAgent('empty')
    await runPreStep(ctx, emptyAgent, [oneShot('m2', 'leader-task')])
    emitStatus(ctx, emptyAgent, 'idle')
    expect(emptyAgent.wakeCount).toBe(0)
  })

  it('removes the service and deferred wake on unload', async () => {
    const dir = tempDir()
    const { schedule } = harness([{ id: 'leader-task' }])
    const { ctx, runtime } = installOnContext(schedule, dir, () => false)
    await runtime.service.setLeaderOnly('leader-task')
    const agent = testAgent('unloaded')
    await runPreStep(ctx, agent, [oneShot('m1', 'leader-task')])
    agent.inbox.nextTurn.push({
      id: 'arrived',
      source: { kind: 'user' },
      content: [{ type: 'text', text: 'pending' }],
    })
    await ctx.fiber.dispose()
    expect(
      (ctx as unknown as { get(name: string): unknown }).get('automationPlacement'),
    ).toBeUndefined()
    emitStatus(ctx, agent, 'idle')
    runtime.onAgentStatus({ agent, status: 'idle' })
    expect(agent.wakeCount).toBe(0)
  })

  it('makes no user message, step, or model call for a fully suppressed turn', async () => {
    const dir = tempDir()
    const { schedule } = harness([{ id: 'leader-task' }])
    const { ctx, runtime } = installOnContext(schedule, dir, () => false)
    await runtime.service.setLeaderOnly('leader-task')
    const loop = loopAgent(ctx, 'suppressed-only')
    loop.enqueue(oneShot('m-only', 'leader-task'))
    loop.agent.wake()
    await waitFor(() => loop.isIdle())
    expect(loop.stepStarts).toBe(0)
    expect(loop.userMessages).toEqual([])
    expect(loop.modelCalls).toEqual([])
    expect(loop.agent.wakeCount).toBe(1)
  })

  it('handles the full multi-session lifecycle across PCs, queueing, mixed batches, failover, and reload', async () => {
    const { schedule, tasks } = harness([
      {
        id: 'leader-task',
        scheduledAt: '2026-12-30T10:00:00.000Z',
        lastDelivery: { messageId: 'prior' },
      },
      { id: 'ordinary-task' },
    ])
    const before = JSON.stringify([...tasks.values()])
    const dirA = tempDir()
    const dirB = tempDir()
    const leadership = { leader: 'A' as 'A' | 'B' }
    const isLeader = (pc: 'A' | 'B') => () => leadership.leader === pc
    const pcA = installOnContext(schedule, dirA, isLeader('A'))
    let pcB = installOnContext(schedule, dirB, isLeader('B'))
    await pcA.runtime.service.setLeaderOnly('leader-task')
    await pcB.runtime.service.setLeaderOnly('leader-task')

    let releaseBusy: () => void = () => undefined
    const busyGate = new Promise<void>((resolve) => {
      releaseBusy = resolve
    })
    const loopA = loopAgent(pcA.ctx, 'session-A', busyGate)
    const loopB = loopAgent(pcB.ctx, 'session-B')
    const busyUser: MessageLike = {
      id: 'busy-user',
      source: { kind: 'user' },
      content: [{ type: 'text', text: 'busy turn' }],
    }
    loopA.enqueue(busyUser)
    loopA.agent.wake()
    await waitFor(() => loopA.modelCalls.length === 1)

    const queuedLeader = oneShot('queued-leader', 'leader-task')
    const queuedOrdinary: MessageLike = {
      id: 'queued-ordinary',
      source: { kind: 'user' },
      content: [{ type: 'text', text: 'queued ordinary after reminder' }],
    }
    loopA.enqueue(queuedLeader)
    loopA.enqueue(queuedOrdinary)
    leadership.leader = 'B'
    releaseBusy()
    await waitFor(() => loopA.isIdle())
    expect(loopA.stepStarts).toBe(2)
    expect(loopA.userMessages).toEqual([busyUser, queuedOrdinary])
    expect(loopA.modelCalls).toEqual([[busyUser], [queuedOrdinary]])

    const bLeaderReminder = oneShot('b-leader', 'leader-task')
    loopB.enqueue(bLeaderReminder)
    loopB.agent.wake()
    await waitFor(() => loopB.isIdle())
    expect(loopB.stepStarts).toBe(1)
    expect(loopB.modelCalls).toEqual([[bLeaderReminder]])

    const sourceMessage = oneShot('b-source', 'leader-task', 'source_input_json: "observed"')
    loopB.enqueue(sourceMessage)
    loopB.agent.wake()
    await waitFor(() => loopB.isIdle())
    expect(loopB.modelCalls.at(-1)).toEqual([sourceMessage])

    const bMixed = batch('b-mixed', [leaderReminder, ordinaryReminder])
    loopB.enqueue(bMixed)
    loopB.agent.wake()
    await waitFor(() => loopB.isIdle())
    expect(loopB.modelCalls.at(-1)).toEqual([bMixed])

    const aMixed = batch('a-mixed', [leaderReminder, ordinaryReminder])
    const aCallsBefore = loopA.modelCalls.length
    loopA.enqueue(aMixed)
    loopA.agent.wake()
    await waitFor(() => loopA.isIdle())
    expect(loopA.modelCalls).toHaveLength(aCallsBefore + 1)
    const filteredBatch = loopA.modelCalls.at(-1)?.[0]
    expect(filteredBatch?.id).toBe('a-mixed')
    expect(parseScheduleMessage(filteredBatch as MessageLike)).toEqual({
      kind: 'batch',
      reminders: [ordinaryReminder],
    })

    leadership.leader = 'A'
    const regainedLeader = oneShot('a-regained', 'leader-task')
    const bLostLeader = oneShot('b-lost', 'leader-task')
    loopA.enqueue(regainedLeader)
    loopA.agent.wake()
    await waitFor(() => loopA.isIdle())
    expect(loopA.modelCalls.at(-1)).toEqual([regainedLeader])
    const bCallsBefore = loopB.modelCalls.length
    loopB.enqueue(bLostLeader)
    loopB.agent.wake()
    await waitFor(() => loopB.isIdle())
    expect(loopB.modelCalls).toHaveLength(bCallsBefore)

    leadership.leader = 'B'
    const pendingReload = oneShot('b-reloaded', 'leader-task')
    loopB.enqueue(pendingReload)
    await pcB.ctx.fiber.dispose()
    pcB = installOnContext(schedule, dirB, isLeader('B'))
    loopB.setContext(pcB.ctx)
    expect(pcB.runtime.service.list()).toEqual(['leader-task'])
    loopB.agent.wake()
    await waitFor(() => loopB.isIdle())
    expect(loopB.modelCalls.at(-1)).toEqual([pendingReload])

    expect(JSON.stringify([...tasks.values()])).toBe(before)
  })
})

describe('automationPlacement suppression observations', () => {
  it('reports injected or fallback leadership snapshots', () => {
    const dir = tempDir()
    const { schedule } = harness()
    const fallback = createAutomationPlacement({
      stateDir: dir,
      getSchedule: () => schedule,
      isActiveLeader: () => true,
      warn: () => undefined,
    })
    expect(fallback.service.leadershipSnapshot()).toEqual({ activeLeader: true })
    expect(fallback.service.suppressionObservations()).toEqual([])

    let current: PlacementLeadershipSnapshot | undefined = {
      activeLeader: false,
      quorum: true,
      leaderNodeId: 'leader-node',
      term: 3,
      epoch: 1,
    }
    const withGetter = createAutomationPlacement({
      stateDir: dir,
      getSchedule: () => schedule,
      isActiveLeader: () => true,
      getLeadershipSnapshot: () => {
        if (current === undefined) throw new Error('lease unavailable')
        return current
      },
      warn: () => undefined,
    })
    expect(withGetter.service.leadershipSnapshot()).toEqual(current)
    current = undefined
    expect(withGetter.service.leadershipSnapshot()).toEqual({ activeLeader: true })
  })

  it('does not attribute unconfirmed follower leader contact to an active leader', async () => {
    const dir = tempDir()
    const { schedule } = harness([{ id: 'leader-task' }])
    const status: LeadReplicationStatus = {
      id: 'w1',
      role: 'follower',
      term: 7,
      leaderId: 'n1',
      voters: ['n1', 'n2', 'n3'],
      workers: ['w1'],
      activeLeader: false,
      lease: null,
      stopped: false,
    }
    const { ctx, runtime } = installOnContext(
      schedule,
      dir,
      () => false,
      [],
      undefined,
      () => leadershipSnapshotFromReplication(status, 'w1', { quorumConfirmedAt: () => null }),
    )
    await runtime.service.setLeaderOnly('leader-task')
    expect(
      await runPreStep(ctx, testAgent('follower'), [oneShot('m-stale', 'leader-task')]),
    ).toEqual({ kind: 'enter', messages: [] })
    expect(runtime.service.suppressionObservations()).toMatchObject([
      {
        messageId: 'm-stale',
        cause: 'no-quorum',
        leadership: { activeLeader: false, quorum: false, leaderNodeId: null },
      },
    ])
  })

  it('records causes and leadership snapshots per suppressed reminder, replays after restart, and acknowledges', async () => {
    const dir = tempDir()
    const { schedule, tasks } = harness([{ id: 'leader-task' }, { id: 'ordinary-task' }])
    const before = JSON.stringify([...tasks.values()])
    let leadership: PlacementLeadershipSnapshot = {
      activeLeader: false,
      quorum: true,
      leaderNodeId: 'leader-node',
      term: 4,
      epoch: 2,
    }
    let failSnapshot = false
    const getter = (): PlacementLeadershipSnapshot => {
      if (failSnapshot) throw new Error('lease unavailable')
      return leadership
    }
    const { ctx, runtime } = installOnContext(schedule, dir, () => false, [], undefined, getter)
    await runtime.service.setLeaderOnly('leader-task')
    expect(runtime.service.leadershipSnapshot()).toEqual(leadership)
    expect(runtime.service.suppressionObservations()).toEqual([])

    expect(await runPreStep(ctx, testAgent('follower'), [oneShot('m-one', 'leader-task')])).toEqual(
      {
        kind: 'enter',
        messages: [],
      },
    )
    const mixed = batch('m-mixed', [leaderReminder, ordinaryReminder])
    const decision = await runPreStep(ctx, testAgent('follower'), [mixed])
    expect(decision.kind).toBe('enter')
    if (decision.kind !== 'enter') return
    expect(decision.messages).toHaveLength(1)
    expect(parseScheduleMessage(decision.messages[0] as MessageLike)).toEqual({
      kind: 'batch',
      reminders: [ordinaryReminder],
    })

    let observations = runtime.service.suppressionObservations()
    expect(observations).toHaveLength(2)
    expect(observations[0]).toMatchObject({
      taskId: 'leader-task',
      messageId: 'm-one',
      occurrenceAt: '2026-12-29T10:00:00.000Z',
      cause: 'non-leader-active-leader',
      leadership: {
        activeLeader: false,
        quorum: true,
        leaderNodeId: 'leader-node',
        term: 4,
        epoch: 2,
      },
    })
    expect(observations[1]).toMatchObject({
      taskId: 'leader-task',
      messageId: 'm-mixed',
      occurrenceAt: '2026-12-29T10:00:00.000Z',
      cause: 'non-leader-active-leader',
      leadership: leadership,
    })
    for (const observation of observations) {
      expect(observation.id).toBeTruthy()
      expect(Number.isNaN(Date.parse(observation.recordedAt))).toBe(false)
    }
    expect(observations[0]?.id).not.toBe(observations[1]?.id)
    expect(
      JSON.parse(readFileSync(join(dir, 'placement-observations.json'), 'utf8')),
    ).toMatchObject({
      version: 1,
      observations: expect.arrayContaining([expect.objectContaining({ messageId: 'm-one' })]),
    })

    leadership = { activeLeader: false, quorum: false, leaderNodeId: null, term: 5, epoch: null }
    expect(
      await runPreStep(ctx, testAgent('follower'), [oneShot('m-no-quorum', 'leader-task')]),
    ).toEqual({ kind: 'enter', messages: [] })
    leadership = { activeLeader: false, quorum: true, leaderNodeId: null, term: 6, epoch: null }
    expect(
      await runPreStep(ctx, testAgent('follower'), [oneShot('m-no-leader', 'leader-task')]),
    ).toEqual({ kind: 'enter', messages: [] })
    leadership = { activeLeader: false, quorum: true, leaderNodeId: '', term: 6, epoch: null }
    expect(
      await runPreStep(ctx, testAgent('follower'), [oneShot('m-empty-leader', 'leader-task')]),
    ).toEqual({ kind: 'enter', messages: [] })
    leadership = { activeLeader: false }
    expect(
      await runPreStep(ctx, testAgent('follower'), [oneShot('m-unknown', 'leader-task')]),
    ).toEqual({ kind: 'enter', messages: [] })
    failSnapshot = true
    expect(runtime.service.leadershipSnapshot()).toEqual({ activeLeader: false })
    expect(
      await runPreStep(ctx, testAgent('follower'), [oneShot('m-throwing', 'leader-task')]),
    ).toEqual({ kind: 'enter', messages: [] })
    observations = runtime.service.suppressionObservations()
    expect(observations.map((observation) => observation.cause)).toEqual([
      'non-leader-active-leader',
      'non-leader-active-leader',
      'no-quorum',
      'no-active-leader',
      'no-active-leader',
      'unknown',
      'unknown',
    ])
    expect(observations.at(-1)?.leadership).toEqual({ activeLeader: false })
    expect(JSON.stringify([...tasks.values()])).toBe(before)

    failSnapshot = false
    leadership = {
      activeLeader: false,
      quorum: true,
      leaderNodeId: 'leader-node',
      term: 7,
      epoch: 3,
    }
    const replayed = createAutomationPlacement({
      stateDir: dir,
      getSchedule: () => schedule,
      isActiveLeader: () => false,
      getLeadershipSnapshot: () => leadership,
      warn: () => undefined,
    })
    expect(replayed.service.suppressionObservations()).toEqual(observations)
    await replayed.service.acknowledgeSuppressions([
      observations[0]?.id ?? '',
      observations[1]?.id ?? '',
    ])
    expect(replayed.service.suppressionObservations()).toHaveLength(5)
    expect(replayed.service.suppressionObservations().map((item) => item.messageId)).toEqual([
      'm-no-quorum',
      'm-no-leader',
      'm-empty-leader',
      'm-unknown',
      'm-throwing',
    ])
    const reloaded = createAutomationPlacement({
      stateDir: dir,
      getSchedule: () => schedule,
      isActiveLeader: () => false,
      warn: () => undefined,
    })
    expect(reloaded.service.suppressionObservations()).toEqual(
      replayed.service.suppressionObservations(),
    )
    await replayed.service.acknowledgeSuppressions(
      replayed.service.suppressionObservations().map((item) => item.id),
    )
    expect(replayed.service.suppressionObservations()).toEqual([])
    expect(JSON.parse(readFileSync(join(dir, 'placement-observations.json'), 'utf8'))).toEqual({
      version: 1,
      observations: [],
    })
  })

  it('keeps the step and Schedule state unchanged when observation storage fails', async () => {
    const dir = tempDir()
    mkdirSync(join(dir, 'placement-observations.json'))
    const { schedule, tasks } = harness([{ id: 'leader-task' }])
    const before = JSON.stringify([...tasks.values()])
    const warnings: string[] = []
    const { ctx, runtime } = installOnContext(
      schedule,
      dir,
      () => false,
      warnings,
      undefined,
      () => ({ activeLeader: false, quorum: true, leaderNodeId: 'leader-node' }),
    )
    await runtime.service.setLeaderOnly('leader-task')
    const decision = await runPreStep(ctx, testAgent('follower'), [oneShot('m-one', 'leader-task')])
    expect(decision).toEqual({ kind: 'enter', messages: [] })
    expect(runtime.service.suppressionObservations()).toMatchObject([
      { taskId: 'leader-task', messageId: 'm-one' },
    ])
    expect(warnings.some((message) => message.includes('suppression observation'))).toBe(true)
    expect(JSON.stringify([...tasks.values()])).toBe(before)
  })

  it('retains old observations across a temporary read failure and merges new ones after recovery', async () => {
    const dir = tempDir()
    const { schedule } = harness([{ id: 'leader-task' }])
    const snapshot = () => ({ activeLeader: false, quorum: true, leaderNodeId: 'leader-node' })
    const first = createAutomationPlacement({
      stateDir: dir,
      getSchedule: () => schedule,
      isActiveLeader: () => false,
      getLeadershipSnapshot: snapshot,
      warn: () => undefined,
    })
    await first.service.setLeaderOnly('leader-task')
    const oldMessage = oneShot('m-old', 'leader-task')
    expect(
      await first.onPreStep({ messages: [oldMessage] }, async () => ({
        kind: 'enter',
        messages: [oldMessage],
      })),
    ).toEqual({ kind: 'enter', messages: [] })
    const oldObservation = first.service.suppressionObservations()[0]
    expect(oldObservation).toMatchObject({ messageId: 'm-old' })
    if (oldObservation === undefined) return
    const file = join(dir, 'placement-observations.json')
    const original = readFileSync(file, 'utf8')
    expect(JSON.parse(original)).toMatchObject({
      version: 1,
      observations: [expect.objectContaining({ messageId: 'm-old' })],
    })

    rmSync(file)
    mkdirSync(file)
    const warnings: string[] = []
    const second = createAutomationPlacement({
      stateDir: dir,
      getSchedule: () => schedule,
      isActiveLeader: () => false,
      getLeadershipSnapshot: snapshot,
      warn: (message) => warnings.push(message),
    })
    expect(second.service.suppressionObservations()).toEqual([])
    expect(warnings.some((message) => message.includes('suppression observation'))).toBe(true)

    const duringMessage = oneShot('m-during', 'leader-task')
    expect(
      await second.onPreStep({ messages: [duringMessage] }, async () => ({
        kind: 'enter',
        messages: [duringMessage],
      })),
    ).toEqual({ kind: 'enter', messages: [] })
    expect(second.service.suppressionObservations().map((item) => item.messageId)).toEqual([
      'm-during',
    ])

    await second.service.acknowledgeSuppressions([oldObservation.id])
    expect(warnings.some((message) => message.includes('suppression observation'))).toBe(true)

    rmSync(file, { recursive: true, force: true })
    writeFileSync(file, original, 'utf8')
    const newMessage = oneShot('m-new', 'leader-task')
    expect(
      await second.onPreStep({ messages: [newMessage] }, async () => ({
        kind: 'enter',
        messages: [newMessage],
      })),
    ).toEqual({ kind: 'enter', messages: [] })
    const recovered = second.service.suppressionObservations()
    expect(recovered.map((item) => item.messageId)).toEqual(['m-old', 'm-during', 'm-new'])
    const persisted = readFileSync(file, 'utf8')
    expect(persisted).toContain('m-old')
    expect(persisted).toContain('m-during')
    expect(persisted).toContain('m-new')

    const replayed = createAutomationPlacement({
      stateDir: dir,
      getSchedule: () => schedule,
      isActiveLeader: () => false,
      warn: () => undefined,
    })
    expect(replayed.service.suppressionObservations()).toEqual(recovered)
    await replayed.service.acknowledgeSuppressions([oldObservation.id])
    expect(replayed.service.suppressionObservations().map((item) => item.messageId)).toEqual([
      'm-during',
      'm-new',
    ])
    const replayedAgain = createAutomationPlacement({
      stateDir: dir,
      getSchedule: () => schedule,
      isActiveLeader: () => false,
      warn: () => undefined,
    })
    expect(replayedAgain.service.suppressionObservations().map((item) => item.messageId)).toEqual([
      'm-during',
      'm-new',
    ])
  })

  it('retains unacknowledged observations when acknowledgement persistence fails', async () => {
    const dir = tempDir()
    const { schedule } = harness([{ id: 'leader-task' }])
    const warnings: string[] = []
    const { ctx, runtime } = installOnContext(
      schedule,
      dir,
      () => false,
      warnings,
      undefined,
      () => ({ activeLeader: false, quorum: true, leaderNodeId: 'leader-node' }),
    )
    await runtime.service.setLeaderOnly('leader-task')
    await runPreStep(ctx, testAgent('follower'), [oneShot('m-one', 'leader-task')])
    const [observation] = runtime.service.suppressionObservations()
    expect(observation).toBeDefined()
    if (observation === undefined) return
    rmSync(join(dir, 'placement-observations.json'))
    mkdirSync(join(dir, 'placement-observations.json'))
    await expect(runtime.service.acknowledgeSuppressions([observation.id])).resolves.toBeUndefined()
    expect(runtime.service.suppressionObservations()).toEqual([observation])
    expect(warnings.some((message) => message.includes('suppression observation'))).toBe(true)
  })
})

function taskWithMarker(
  tasks: ReadonlyMap<string, ScheduleTaskLike>,
  marker: string,
): ScheduleTaskLike | undefined {
  return [...tasks.values()].find(
    (task) => typeof task['prompt'] === 'string' && task['prompt'].includes(marker),
  )
}

describe('test-only canary fixture', () => {
  it('creates one leader-only and one all-PC canary and preserves its binding across reload', async () => {
    const dir = tempDir()
    const { schedule, creates, tasks } = harness()
    const pc = installOnContext(schedule, dir, () => true)
    await applyCanary(pc.ctx as never, { stateDir: dir, intervalSeconds: 60 })
    expect(creates).toHaveLength(2)
    const leader = taskWithMarker(tasks, '[automation-canary:leader]')
    const all = taskWithMarker(tasks, '[automation-canary:all]')
    expect(leader).toBeDefined()
    expect(all).toBeDefined()
    const leaderRequest = creates.find(
      (request) =>
        typeof request.prompt === 'string' && request.prompt.includes('[automation-canary:leader]'),
    )
    expect(leaderRequest?.target).toEqual({ kind: 'new_once' })
    expect(leaderRequest?.timing).toEqual({ kind: 'every', every_seconds: 60 })
    expect(pc.runtime.service.list()).toEqual([leader?.id])
    expect(leader?.prompt).toContain('LEADER_OK')
    expect(all?.prompt).toContain('ALL_OK')

    await applyCanary(pc.ctx as never, { stateDir: dir, intervalSeconds: 60 })
    expect(creates).toHaveLength(2)
    expect(pc.runtime.service.list()).toEqual([leader?.id])
  })

  it('is exported for test profiles but absent from the shipped setup', () => {
    const pkg = JSON.parse(
      readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
    ) as {
      readonly exports: Record<string, unknown>
    }
    expect(pkg.exports['./canary']).toBeDefined()
    expect(
      readFileSync(new URL('../../cordis.fragment.yml', import.meta.url), 'utf8'),
    ).not.toContain('canary')
    expect(
      readFileSync(new URL('../../../../packages/setup/defaults.yml', import.meta.url), 'utf8'),
    ).not.toContain('canary')
  })
})
