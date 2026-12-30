import type { Agent } from '@deepseek-ai/dsh-agent'
import type { GoalRef, GoalView } from '@deepseek-ai/dsh-goal'
import { describe, expect, it } from 'vitest'
import {
  buildValidationPrompt,
  classifyGoalContinuation,
  coldSessionHasUnfinishedGoal,
  correctiveMessage,
  createSubagentValidator,
  GoalLoopRuntime,
  parseResumeVerdict,
  parseScheduleReminder,
  parseValidationVerdict,
  type ValidationOutcome,
  type ValidationRequest,
  type ValidatorOutcome,
} from '../src/host/index.js'

const flush = async (): Promise<void> => {
  for (let i = 0; i < 8; i += 1) await Promise.resolve()
}
const goal = (overrides: Partial<GoalView> = {}): GoalView =>
  ({
    id: 'goal-1' as GoalView['id'],
    revision: 1,
    objective: 'Ship the working feature',
    phase: 'active',
    roundsStarted: 0,
    maxGoalRounds: 1_000_000,
    createdAt: 0,
    updatedAt: 0,
    activation: 'disarmed',
    ...overrides,
  }) as GoalView
const agent = (origin: 'root' | 'subagent' | 'side' = 'root'): Agent => {
  const value = {
    id: 'session-1',
    status: 'idle',
    session: {
      id: 'session-1',
      header: { origin, cwd: '/workspace' },
      snapshotEvents: () => [],
      readEvents: async () => [],
    },
    sent: [] as unknown[],
    followup(message: unknown) {
      ;(value as unknown as { sent: unknown[] }).sent.push(message)
    },
  }
  return value as unknown as Agent
}

class Harness {
  now = 0
  timers = new Map<number, { at: number; run: () => void }>()
  scheduled: number[] = []
  resumes: GoalRef[] = []
  blocks: Array<{ ref: GoalRef; reason: { code: string; message: string } }> = []
  disarms = 0
  failResume = false
  failCreate = false
  current = goal()
  noGoal = false
  created: Array<{ objective: string; maxGoalRounds?: number }> = []
  edits: Array<{ ref: GoalRef; objective?: string; maxGoalRounds?: number }> = []
  agent: Agent
  sent: Array<{ id: string; content: Array<{ text: string }>; source: { kind: string } }> = []
  events: Array<{ type: string; data: Record<string, unknown> }> = []
  scheduleKinds = new Map<string, string>()
  scheduleView: ((request: { readonly id: string }) => Promise<unknown>) | undefined
  failScheduleView = false
  readEventsGate: Promise<void> | undefined
  failReadEvents = 0
  validateCalls: ValidationRequest[] = []
  validator: (request: ValidationRequest) => Promise<ValidatorOutcome> = async () => ({
    kind: 'unavailable',
    detail: 'not configured',
  })
  runtime: GoalLoopRuntime

  constructor(
    origin: 'root' | 'subagent' | 'side' = 'root',
    options: { readonly readEventsGate?: Promise<void>; readonly failReadEvents?: number } = {},
  ) {
    this.readEventsGate = options.readEventsGate
    this.failReadEvents = options.failReadEvents ?? 0
    this.agent = agent(origin)
    ;(this.agent as unknown as { sent: unknown[] }).sent = this.sent
    const session = this.agent.session as unknown as {
      snapshotEvents: () => readonly unknown[]
      readEvents: () => Promise<readonly unknown[]>
    }
    session.snapshotEvents = () => this.events
    session.readEvents = async () => {
      if (this.readEventsGate !== undefined) await this.readEventsGate
      if (this.failReadEvents > 0) {
        this.failReadEvents -= 1
        throw new Error('history unavailable')
      }
      return this.events
    }
    let id = 0
    this.runtime = new GoalLoopRuntime(
      {
        agents: {
          list: () => [this.agent],
          get: (key) => (key === this.agent.id ? this.agent : undefined),
        },
        goals: {
          get: (target) => (target === this.agent && !this.noGoal ? this.current : undefined),
          create: (_target, request) => {
            if (this.failCreate) throw new Error('create unavailable')
            this.created.push(request)
            this.noGoal = false
            this.current = goal({
              id: `goal-created-${this.created.length}` as GoalView['id'],
              revision: 1,
              objective: request.objective,
              phase: 'active',
              activation: 'armed',
              ...(request.maxGoalRounds === undefined
                ? {}
                : { maxGoalRounds: request.maxGoalRounds }),
            })
            return this.current
          },
          edit: (_target, ref, request) => {
            this.edits.push({ ref, ...request })
            this.current = {
              ...this.current,
              revision: this.current.revision + 1,
              ...(request.objective === undefined ? {} : { objective: request.objective }),
              ...(request.maxGoalRounds === undefined
                ? {}
                : { maxGoalRounds: request.maxGoalRounds }),
            }
            return this.current
          },
          resume: (_target, ref) => {
            this.resumes.push(ref)
            if (this.failResume) throw new Error('provider unavailable')
            this.current = {
              ...this.current,
              revision: this.current.revision + 1,
              phase: 'active',
              activation: 'armed',
            }
            return this.current
          },
          disarm: (target) => {
            if (target !== this.agent) return undefined
            this.disarms += 1
            this.current = { ...this.current, activation: 'disarmed' }
            return this.current
          },
          block: (_target, ref, reason) => {
            this.blocks.push({ ref, reason })
            this.current = {
              ...this.current,
              revision: this.current.revision + 1,
              phase: 'blocked',
              activation: 'disarmed',
              blockedReason: reason,
            }
            return this.current
          },
        },
        getSchedule: () => ({
          view: async ({ id }: { readonly id: string }) => {
            if (this.scheduleView !== undefined) return await this.scheduleView({ id })
            if (this.failScheduleView) throw new Error('schedule unavailable')
            const kind = this.scheduleKinds.get(id)
            return kind === undefined
              ? { id, code: 'schedule_not_found' }
              : { id, target: { kind } }
          },
        }),
      },
      {
        now: () => this.now,
        setTimer: (run, ms) => {
          this.scheduled.push(ms)
          id += 1
          this.timers.set(id, { at: this.now + ms, run })
          return id
        },
        clearTimer: (handle) => {
          this.timers.delete(handle as number)
        },
        validate: (request) => {
          this.validateCalls.push(request)
          return this.validator(request)
        },
      },
    )
    this.runtime.attach(this.agent)
  }

  async advance(ms: number): Promise<void> {
    this.now += ms
    for (const [id, timer] of [...this.timers]) {
      if (timer.at > this.now) continue
      this.timers.delete(id)
      timer.run()
    }
    await flush()
  }

  event(type: string, data: Record<string, unknown> = {}): void {
    this.events.push({ type, data })
    this.runtime.onSessionEvent('session-1', { type, data } as never)
    if (type === 'turn/end') this.runtime.onTurnEnd('session-1', data.reason as never)
  }

  roundStart(): void {
    this.event('turn/start')
    this.event('user/message', { source: { kind: 'goal' } })
  }

  roundEnd(reason: Record<string, unknown> = { kind: 'completed' }): void {
    this.event('turn/end', { reason })
  }

  tool(callId: string, name: string, args: unknown, ok = true, output = 'ok'): void {
    this.event('tool/call', { callId, name, arguments: args })
    this.event('tool/result', {
      message: { toolCallId: callId, isError: !ok, content: [{ type: 'text', text: output }] },
    })
  }

  direct(id: string, text: string, extra: unknown[] = []): void {
    this.event('user/message', {
      id,
      source: { kind: 'user' },
      content: [{ type: 'text', text }, ...extra],
    })
  }

  schedule(
    id: string,
    taskId: string,
    occurrenceAt: string,
    prompt: string,
    trigger = '[SCHEDULE REMINDER]',
  ): void {
    const text = [
      trigger,
      'This is a scheduled message from the user',
      `schedule_id_json: ${JSON.stringify(taskId)}`,
      `occurrence_at: ${occurrenceAt}`,
      `reminder_prompt_json: ${JSON.stringify(prompt)}`,
    ].join('\n')
    this.event('user/message', {
      id,
      source: { kind: 'schedule' },
      content: [{ type: 'text', text }],
    })
  }

  goalEvent(operation: string, value: Record<string, unknown>): void {
    this.events.push({ type: 'goal/change', data: { operation, goal: value } })
  }

  async modelAsync(options: { sessionId?: string; aborted?: boolean } = {}): Promise<{
    nextCalled: number
  }> {
    let nextCalled = 0
    const signal = options.aborted === true ? AbortSignal.abort() : new AbortController().signal
    const stream = this.runtime.onLlmStream(
      { sessionId: options.sessionId ?? 'session-1', signal },
      () => {
        nextCalled += 1
        return (async function* () {})()
      },
    )
    for await (const _chunk of stream) {
      // consume the wrapped schedule stream
    }
    return { nextCalled }
  }

  model(options: { sessionId?: string; aborted?: boolean } = {}): { nextCalled: number } {
    let nextCalled = 0
    const signal = options.aborted === true ? AbortSignal.abort() : new AbortController().signal
    this.runtime.onLlmStream({ sessionId: options.sessionId ?? 'session-1', signal }, () => {
      nextCalled += 1
      return (async function* () {})()
    })
    return { nextCalled }
  }
}

describe('Goal Loop native wrapper', () => {
  it('re-arms an active disarmed goal once and leaves an armed goal to the driver', async () => {
    const h = new Harness()
    await h.advance(0)
    expect(h.resumes).toHaveLength(1)
    h.runtime.onAgentStatus(h.agent, 'idle')
    expect(h.resumes).toHaveLength(1)
  })

  it('never auto-resumes owner pause, completion, or a round-limit block', async () => {
    for (const value of [
      goal({ phase: 'paused' }),
      goal({ phase: 'complete' }),
      goal({ phase: 'blocked', blockedReason: { code: 'round-limit', message: 'cap' } }),
    ]) {
      const h = new Harness()
      h.current = value
      await h.advance(86_400_000)
      h.runtime.onAgentError(h.agent)
      await h.advance(86_400_000)
      expect(h.resumes).toEqual([])
    }
  })

  it('retries a technical failure forever with a capped delay', async () => {
    const h = new Harness()
    await h.advance(0)
    h.failResume = true
    h.current = goal({ activation: 'disarmed' })
    h.runtime.onTurnEnd('session-1', { kind: 'max-tokens' } as never)
    for (let i = 0; i < 12; i += 1) await h.advance(3_600_000)
    expect(h.resumes.length).toBeGreaterThan(8)
    expect(h.scheduled.slice(-1)[0]).toBe(3_600_000)
  })

  it('does not reset exponential backoff until a goal round actually completes', async () => {
    const h = new Harness()
    await h.advance(0)
    const delays = [5_000, 10_000, 20_000, 40_000, 80_000, 160_000]
    for (const delay of delays) {
      h.current = { ...h.current, phase: 'active', activation: 'disarmed' }
      h.runtime.onTurnEnd('session-1', { kind: 'max-tokens' } as never)
      await h.advance(delay)
    }
    expect(h.scheduled).toEqual(delays)
    expect(h.resumes).toHaveLength(delays.length + 1)
  })

  it('keeps an owner Stop and a technically paused goal distinct', async () => {
    const stopped = new Harness()
    stopped.roundStart()
    stopped.roundEnd({ kind: 'aborted', reason: { kind: 'user' } })
    stopped.current = goal({ phase: 'paused' })
    stopped.runtime.onGoalChanged(stopped.agent, { operation: 'pause', goal: stopped.current })
    await stopped.advance(3_600_000)
    expect(stopped.resumes).toEqual([])

    const technical = new Harness()
    technical.current = goal({ activation: 'armed' })
    technical.roundStart()
    technical.roundEnd({ kind: 'aborted', reason: { kind: 'hook', reason: 'provider reset' } })
    technical.current = goal({ phase: 'paused' })
    technical.runtime.onGoalChanged(technical.agent, {
      operation: 'pause',
      goal: technical.current,
    })
    await technical.advance(5_000)
    expect(technical.resumes).toHaveLength(1)

    const ownerPausedDuringBackoff = new Harness()
    await ownerPausedDuringBackoff.advance(0)
    ownerPausedDuringBackoff.runtime.onTurnEnd('session-1', { kind: 'max-tokens' } as never)
    ownerPausedDuringBackoff.current = goal({ phase: 'paused' })
    ownerPausedDuringBackoff.runtime.onGoalChanged(ownerPausedDuringBackoff.agent, {
      operation: 'pause',
      goal: ownerPausedDuringBackoff.current,
    })
    await ownerPausedDuringBackoff.advance(3_600_000)
    expect(ownerPausedDuringBackoff.resumes).toHaveLength(1)
  })
})

describe('direct-message goal hook', () => {
  it('creates a goal from a published direct message only at the model boundary', () => {
    const h = new Harness()
    h.noGoal = true
    h.direct('m1', 'Fix the failing test')
    expect(h.created).toEqual([])
    const { nextCalled } = h.model()
    expect(nextCalled).toBe(1)
    expect(h.created).toHaveLength(1)
    expect(h.created[0]?.objective).toBe('Fix the failing test')
    expect(h.current.phase).toBe('active')
    expect(h.current.activation).toBe('armed')
  })

  it('applies the direct-message state policy', async () => {
    const cases: Array<{
      name: string
      setup: (h: Harness) => void
      created: number
      resumes: number
    }> = [
      {
        name: 'absent',
        setup: (h) => {
          h.noGoal = true
        },
        created: 1,
        resumes: 0,
      },
      {
        name: 'complete',
        setup: (h) => {
          h.current = goal({ phase: 'complete' })
        },
        created: 1,
        resumes: 0,
      },
      {
        name: 'active armed',
        setup: (h) => {
          h.current = goal({ activation: 'armed' })
        },
        created: 0,
        resumes: 0,
      },
      {
        name: 'active disarmed',
        setup: (h) => {
          h.current = goal({ activation: 'disarmed' })
        },
        created: 0,
        resumes: 1,
      },
      {
        name: 'paused',
        setup: (h) => {
          h.current = goal({ phase: 'paused', activation: 'disarmed' })
        },
        created: 0,
        resumes: 0,
      },
      {
        name: 'validated stop',
        setup: (h) => {
          h.current = goal({
            phase: 'blocked',
            blockedReason: { code: 'validated-stop', message: 'Waiting for you: enter MFA' },
          })
        },
        created: 0,
        resumes: 0,
      },
      {
        name: 'round limit',
        setup: (h) => {
          h.current = goal({
            phase: 'blocked',
            blockedReason: { code: 'round-limit', message: 'cap' },
          })
        },
        created: 0,
        resumes: 0,
      },
      {
        name: 'technical block',
        setup: (h) => {
          h.current = goal({
            phase: 'blocked',
            blockedReason: { code: 'queue-failed', message: 'queue error' },
          })
        },
        created: 0,
        resumes: 0,
      },
    ]
    for (const item of cases) {
      const h = new Harness()
      h.noGoal = true
      await flush()
      h.noGoal = false
      item.setup(h)
      h.direct('m1', 'Continue the work')
      h.model()
      expect(h.created, item.name).toHaveLength(item.created)
      expect(h.resumes, item.name).toHaveLength(item.resumes)
    }
  })

  it('ignores non-direct sources and subagent or side sessions', () => {
    for (const source of [
      { kind: 'goal-loop' },
      { kind: 'goal' },
      { kind: 'runtime-context' },
      undefined,
    ]) {
      const h = new Harness()
      h.noGoal = true
      h.event('user/message', {
        id: 'm1',
        source,
        content: [{ type: 'text', text: 'not a direct message' }],
      })
      h.model()
      expect(h.created).toEqual([])
    }
    for (const origin of ['subagent', 'side'] as const) {
      const h = new Harness(origin)
      h.noGoal = true
      h.direct('m1', 'subagent message')
      h.model()
      expect(h.created).toEqual([])
    }
  })

  it('uses a neutral objective for an attachment-only message', () => {
    const h = new Harness()
    h.noGoal = true
    h.event('user/message', {
      id: 'm1',
      source: { kind: 'user' },
      content: [{ type: 'image' }],
    })
    h.model()
    expect(h.created).toHaveLength(1)
    expect(h.created[0]?.objective.toLowerCase()).toContain('attachments')
  })

  it('skips mutation when the model request is aborted and clears the trigger', () => {
    const h = new Harness()
    h.noGoal = true
    h.direct('m1', 'Do the work')
    h.model({ aborted: true })
    expect(h.created).toEqual([])
    h.model()
    expect(h.created).toEqual([])
  })

  it('contains a failed goal creation and still dispatches the model request', () => {
    const h = new Harness()
    h.noGoal = true
    h.failCreate = true
    h.direct('m1', 'Do the work')
    const { nextCalled } = h.model()
    expect(nextCalled).toBe(1)
    expect(h.created).toEqual([])
  })

  it('does not rearm after an owner Stop', async () => {
    const h = new Harness()
    await h.advance(0)
    const resumes = h.resumes.length
    h.current = goal({ activation: 'disarmed' })
    h.roundStart()
    h.roundEnd({ kind: 'aborted', reason: { kind: 'user' } })
    h.direct('m1', 'status?')
    h.model()
    expect(h.resumes).toHaveLength(resumes)
    expect(h.created).toEqual([])
    expect(h.current.activation).toBe('disarmed')
  })

  it('creates a new goal from a direct message after owner Stop with a cleared or completed goal', async () => {
    for (const outcome of ['clear', 'complete'] as const) {
      const h = new Harness()
      await h.advance(0)
      h.current = goal({ activation: 'disarmed' })
      h.roundStart()
      h.roundEnd({ kind: 'aborted', reason: { kind: 'user' } })
      if (outcome === 'clear') {
        h.noGoal = true
        h.runtime.onGoalChanged(h.agent, { operation: 'clear' })
      } else {
        h.current = goal({ phase: 'complete' })
        h.runtime.onGoalChanged(h.agent, { operation: 'complete', goal: h.current })
      }
      h.direct('m1', 'Start a new task')
      h.model()
      expect(h.created, outcome).toHaveLength(1)
      expect(h.created[0]?.objective, outcome).toBe('Start a new task')
    }
  })

  it('keeps an in-flight audit hold and its retry wait across direct messages', async () => {
    const h = new Harness()
    await h.advance(0)
    let resolveAudit!: (outcome: ValidatorOutcome) => void
    h.validator = () =>
      new Promise<ValidatorOutcome>((resolve) => {
        resolveAudit = resolve
      })
    for (let i = 0; i < 8; i += 1) {
      h.roundStart()
      h.roundEnd()
    }
    await flush()
    const resumes = h.resumes.length
    expect(h.current.activation).toBe('disarmed')
    h.direct('m1', 'status?')
    h.model()
    expect(h.resumes).toHaveLength(resumes)
    expect(h.current.activation).toBe('disarmed')
    resolveAudit({ kind: 'continue', reason: 'continue', nextAction: 'keep working' })
    await flush()
    expect(h.resumes).toHaveLength(resumes + 1)
    expect(h.current.activation).toBe('armed')

    const wait = new Harness()
    await wait.advance(0)
    wait.validator = async () => ({ kind: 'unavailable', detail: 'timeout' })
    for (let i = 0; i < 8; i += 1) {
      wait.roundStart()
      wait.roundEnd()
    }
    await flush()
    const waitingResumes = wait.resumes.length
    expect(wait.current.activation).toBe('disarmed')
    wait.direct('m1', 'status?')
    wait.model()
    expect(wait.resumes).toHaveLength(waitingResumes)
    expect(wait.current.activation).toBe('disarmed')
  })

  it('bounds the pending trigger, objective, and turn evidence', () => {
    const h = new Harness()
    h.noGoal = true
    h.direct('m1', 'x'.repeat(9_000))
    h.model()
    expect(h.created).toHaveLength(1)
    expect(h.created[0]?.objective.length).toBeLessThanOrEqual(8_000)

    const evidence = new Harness()
    evidence.current = goal({
      phase: 'blocked',
      blockedReason: { code: 'validated-stop', message: 'Waiting for you: enter MFA' },
    })
    for (let i = 0; i < 10; i += 1) evidence.direct(`m${i}`, `message-${i}`)
    evidence.model()
    let captured: readonly string[] | undefined
    evidence.validator = async (request) => {
      captured = request.directMessages
      return { kind: 'deny', reason: 'not resolved' }
    }
    return evidence.runtime
      .preTool(
        { name: 'update_goal', agent: evidence.agent, arguments: { action: 'resume' } } as never,
        async () => ({ kind: 'enter', messages: [] }) as never,
      )
      .then(() => {
        expect(captured).toHaveLength(8)
        expect(captured).toContain('message-9')
        expect(captured).not.toContain('message-0')
      })
  })

  it('clears pending triggers on turn end and disposal', () => {
    const ended = new Harness()
    ended.noGoal = true
    ended.direct('m1', 'do the work')
    ended.event('turn/end', { reason: { kind: 'completed' } })
    ended.model()
    expect(ended.created).toEqual([])

    const disposed = new Harness()
    disposed.noGoal = true
    disposed.direct('m1', 'do the work')
    disposed.runtime.detach('session-1')
    disposed.model()
    expect(disposed.created).toEqual([])
  })
})

describe('independent validation of model stops', () => {
  it('rejects an invalid blocked proposal with the validator plan and never commits blocked', async () => {
    const h = new Harness()
    await h.advance(0)
    h.validator = async () => ({
      kind: 'continue',
      reason: 'A failing test is difficulty, not an owner-only dependency.',
      nextAction:
        'Run the failing test, inspect stack trace, patch the cause, rerun; do not repeat the same command.',
    })
    const result = await h.runtime.preTool(
      {
        name: 'update_goal',
        agent: h.agent,
        arguments: { action: 'blocked', blocked_reason: 'tests fail' },
      } as never,
      async () => ({ kind: 'enter', messages: [] }) as never,
    )
    expect(result.kind).toBe('deny')
    if (result.kind === 'deny') {
      expect(result.reason).toContain('independent stop review: CONTINUE')
      expect(result.reason).toContain('Run the failing test')
    }
    expect(h.blocks).toEqual([])
    expect(h.current.phase).toBe('active')
    expect(h.validateCalls[0]?.kind).toBe('blocked')
  })

  it('applies a valid stop as validated-stop and waits for confirmed resume', async () => {
    const h = new Harness()
    await h.advance(0)
    h.validator = async () => ({
      kind: 'stop',
      reason: 'Only the owner knows the account password.',
    })
    const result = await h.runtime.preTool(
      {
        name: 'update_goal',
        agent: h.agent,
        arguments: { action: 'blocked', blocked_reason: 'need password' },
      } as never,
      async () => ({ kind: 'enter', messages: [] }) as never,
    )
    expect(result.kind).toBe('deny')
    expect(h.blocks[0]?.reason.code).toBe('validated-stop')
    expect(h.blocks[0]?.reason.message).toContain('Waiting for you:')
    h.runtime.onAgentError(h.agent)
    await h.advance(86_400_000)
    expect(h.resumes).toHaveLength(1)
    h.direct('m1', 'I still cannot log in')
    h.model()
    expect(h.current.phase).toBe('blocked')
    expect(h.resumes).toHaveLength(1)

    let nextCalled = 0
    h.validator = async (request) => {
      expect(request.kind).toBe('resume')
      expect(request.directMessages).toContain('I still cannot log in')
      return { kind: 'deny', reason: 'The user has not confirmed login.' }
    }
    const denied = await h.runtime.preTool(
      {
        name: 'update_goal',
        agent: h.agent,
        arguments: { action: 'resume' },
      } as never,
      async () => {
        nextCalled += 1
        return { kind: 'enter', messages: [] } as never
      },
    )
    expect(denied.kind).toBe('deny')
    expect(nextCalled).toBe(0)
    expect(h.current.phase).toBe('blocked')

    h.direct('m2', 'I logged in; continue')
    h.model()
    h.model()
    expect(h.current.phase).toBe('blocked')
    h.validator = async (request) => {
      expect(request.kind).toBe('resume')
      expect(request.directMessages).toContain('I still cannot log in')
      expect(request.directMessages).toContain('I logged in; continue')
      return { kind: 'allow', reason: 'The user confirmed login is complete.' }
    }
    const allowed = await h.runtime.preTool(
      {
        name: 'update_goal',
        agent: h.agent,
        arguments: { action: 'resume' },
      } as never,
      async () => {
        nextCalled += 1
        h.current = {
          ...h.current,
          revision: h.current.revision + 1,
          phase: 'active',
          activation: 'armed',
        }
        return { kind: 'enter', messages: [] } as never
      },
    )
    expect(allowed.kind).toBe('enter')
    expect(nextCalled).toBe(1)
    expect(h.current.phase).toBe('active')
    expect(h.current.activation).toBe('armed')

    h.roundEnd()
    h.validator = async (request) => {
      expect(request.directMessages).toEqual([])
      return { kind: 'deny', reason: 'No direct confirmation in this turn.' }
    }
    h.current = {
      ...h.current,
      phase: 'blocked',
      activation: 'disarmed',
      blockedReason: { code: 'validated-stop', message: 'Waiting for you: enter MFA' },
    }
    const nextTurn = await h.runtime.preTool(
      {
        name: 'update_goal',
        agent: h.agent,
        arguments: { action: 'resume' },
      } as never,
      async () => ({ kind: 'enter', messages: [] }) as never,
    )
    expect(nextTurn.kind).toBe('deny')
  })

  it('reviews every repeated block proposal freshly with current validator evidence', async () => {
    const h = new Harness()
    await h.advance(0)
    let calls = 0
    h.validator = async () => {
      calls += 1
      return calls === 1
        ? {
            kind: 'continue',
            reason: 'Not blocked.',
            nextAction: 'Use a different diagnostic command.',
          }
        : { kind: 'stop', reason: 'Only the owner can enter the MFA code now.' }
    }
    const exec = {
      name: 'update_goal',
      agent: h.agent,
      arguments: { action: 'blocked', blocked_reason: 'same failure' },
    } as never
    const next = async () => ({ kind: 'enter', messages: [] }) as never
    const first = await h.runtime.preTool(exec, next)
    expect(h.validateCalls).toHaveLength(1)
    expect(first.kind).toBe('deny')
    if (first.kind === 'deny') expect(first.reason).toContain('Use a different diagnostic command.')
    expect(h.current.phase).toBe('active')

    const second = await h.runtime.preTool(exec, next)
    expect(h.validateCalls).toHaveLength(2)
    expect(second.kind).toBe('deny')
    if (second.kind === 'deny') expect(second.reason).toContain('waiting for the user')
    expect(h.blocks[0]?.reason.code).toBe('validated-stop')
    expect(h.current.phase).toBe('blocked')
  })

  it('refuses a stop when the validator is unavailable', async () => {
    const h = new Harness()
    h.validator = async () => ({ kind: 'unavailable', detail: 'model timed out' })
    const result = await h.runtime.preTool(
      {
        name: 'update_goal',
        agent: h.agent,
        arguments: { action: 'blocked', blocked_reason: 'stuck' },
      } as never,
      async () => ({ kind: 'enter', messages: [] }) as never,
    )
    expect(result.kind).toBe('deny')
    if (result.kind === 'deny') expect(result.reason).toContain('validation is unavailable')
    expect(h.blocks).toEqual([])
  })

  it('allows complete and other tools to continue through the native tool', async () => {
    const h = new Harness()
    let called = 0
    const result = await h.runtime.preTool(
      { name: 'update_goal', arguments: { action: 'complete' } } as never,
      async () => {
        called += 1
        return { kind: 'enter', messages: [] } as never
      },
    )
    expect(result.kind).toBe('enter')
    expect(called).toBe(1)
  })

  it('denies an agent resume when resume validation is unavailable', async () => {
    const h = new Harness()
    h.current = goal({
      phase: 'blocked',
      activation: 'disarmed',
      blockedReason: { code: 'validated-stop', message: 'Waiting for you: enter MFA' },
    })
    h.direct('m1', 'I logged in; continue')
    h.model()
    h.validator = async () => ({ kind: 'unavailable', detail: 'validator timed out' })
    const result = await h.runtime.preTool(
      {
        name: 'update_goal',
        agent: h.agent,
        arguments: { action: 'resume' },
      } as never,
      async () => ({ kind: 'enter', messages: [] }) as never,
    )
    expect(result.kind).toBe('deny')
    if (result.kind === 'deny') expect(result.reason).toContain('unavailable')
    expect(h.current.phase).toBe('blocked')
  })

  it('maps round-limit status separately from waiting for the user', () => {
    const h = new Harness()
    h.current = goal({
      phase: 'blocked',
      blockedReason: { code: 'round-limit', message: 'cap' },
    })
    expect(h.runtime.service().status('session-1')).toEqual({ state: 'LIMIT_REACHED' })
    h.current = goal({
      phase: 'blocked',
      blockedReason: { code: 'validated-stop', message: 'Waiting for you: enter MFA' },
    })
    expect(h.runtime.service().status('session-1')).toEqual({ state: 'WAITING_USER' })
  })
})

describe('periodic independent audit', () => {
  const continueVerdict: ValidationOutcome = {
    kind: 'continue',
    reason: 'The same failing command is repeating; an alternative exists.',
    nextAction:
      'Inspect the failing test with read, run only that test verbosely, change the failing assertion, then rerun.',
  }

  function audit(h: Harness): void {
    h.roundStart()
    h.roundEnd()
  }

  it('audits every 8 completed goal rounds and injects a concrete plan, not a heuristic progress guess', async () => {
    const h = new Harness()
    await h.advance(0)
    h.validator = async () => continueVerdict
    for (let i = 0; i < 7; i += 1) audit(h)
    expect(h.validateCalls).toHaveLength(0)
    audit(h)
    await flush()
    expect(h.validateCalls).toHaveLength(1)
    expect(h.validateCalls[0]?.kind).toBe('audit')
    expect(h.disarms).toBe(1)
    expect(h.sent).toHaveLength(1)
    expect(h.sent[0]?.source.kind).toBe('goal-loop')
    expect(h.sent[0]?.content[0]?.text).toContain('Inspect the failing test with read')
    // The corrective followup is queued first; re-arming immediately lets the native driver yield to it.
    expect(h.current.activation).toBe('armed')
    expect(h.resumes).toHaveLength(2)
  })

  it('turns a validated audit stop into a blocking validated-stop without injection', async () => {
    const h = new Harness()
    await h.advance(0)
    h.validator = async () => ({
      kind: 'stop',
      reason: 'The only remaining step is the owner entering an SMS code.',
    })
    for (let i = 0; i < 8; i += 1) audit(h)
    await flush()
    expect(h.blocks[0]?.reason.code).toBe('validated-stop')
    expect(h.sent).toEqual([])
    expect(h.current.phase).toBe('blocked')
  })

  it('holds the goal without model rounds when the audit validator is unavailable, then retries', async () => {
    const h = new Harness()
    await h.advance(0)
    let calls = 0
    h.validator = async () => {
      calls += 1
      return calls === 1 ? { kind: 'unavailable', detail: 'timeout' } : continueVerdict
    }
    for (let i = 0; i < 8; i += 1) audit(h)
    await flush()
    expect(calls).toBe(1)
    expect(h.current.activation).toBe('disarmed')
    expect(h.sent).toEqual([])
    expect(h.resumes).toHaveLength(1)
    await h.advance(5_000)
    expect(calls).toBe(2)
    expect(h.sent).toHaveLength(1)
    expect(h.resumes).toHaveLength(2)
  })

  it('does not retry or re-arm an audit after the owner explicitly pauses during it', async () => {
    const h = new Harness()
    await h.advance(0)
    let resolveAudit!: (outcome: ValidationOutcome) => void
    h.validator = () =>
      new Promise<ValidationOutcome>((resolve) => {
        resolveAudit = resolve
      })
    for (let i = 0; i < 8; i += 1) audit(h)
    expect(h.validateCalls).toHaveLength(1)
    h.current = goal({ phase: 'paused', revision: 2 })
    h.runtime.onGoalChanged(h.agent, { operation: 'pause', goal: h.current })
    resolveAudit({ kind: 'unavailable', detail: 'timeout' })
    await flush()
    await h.advance(3_600_000)
    expect(h.validateCalls).toHaveLength(1)
    expect(h.sent).toEqual([])
    expect(h.resumes).toHaveLength(1)
    expect(h.current.phase).toBe('paused')
  })

  it('re-arms after a corrective turn fails technically, without tracking a special corrective lifecycle', async () => {
    const h = new Harness()
    await h.advance(0)
    h.validator = async () => continueVerdict
    for (let i = 0; i < 8; i += 1) audit(h)
    await flush()
    expect(h.sent).toHaveLength(1)
    h.event('turn/start')
    h.event('user/message', { id: h.sent[0]?.id, source: { kind: 'goal-loop' } })
    ;(h.agent as unknown as { status: string }).status = 'running'
    h.roundEnd({ kind: 'max-tokens' })
    ;(h.agent as unknown as { status: string }).status = 'idle'
    h.current = { ...h.current, activation: 'disarmed' }
    await h.advance(5_000)
    expect(h.resumes).toHaveLength(3)
    expect(h.current.activation).toBe('armed')
  })

  it('respects the owner Stop inside the corrective turn', async () => {
    const h = new Harness()
    await h.advance(0)
    h.validator = async () => continueVerdict
    for (let i = 0; i < 8; i += 1) audit(h)
    await flush()
    h.current = { ...h.current, activation: 'disarmed' }
    h.event('turn/start')
    h.event('user/message', { id: h.sent[0]?.id, source: { kind: 'goal-loop' } })
    h.roundEnd({ kind: 'aborted', reason: { kind: 'user' } })
    await h.advance(86_400_000)
    expect(h.resumes).toHaveLength(2)
    expect(h.current.phase).toBe('active')
  })

  it('does not treat an explicit pause after a non-goal technical abort as technical', async () => {
    const h = new Harness()
    await h.advance(0)
    h.event('turn/start')
    h.roundEnd({ kind: 'aborted', reason: { kind: 'hook', reason: 'provider reset' } })
    h.current = goal({ phase: 'paused' })
    h.runtime.onGoalChanged(h.agent, { operation: 'pause', goal: h.current })
    await h.advance(3_600_000)
    expect(h.resumes).toHaveLength(1)
    expect(h.current.phase).toBe('paused')
  })

  it('exposes an audit prompt with the objective, recent actions, and strict plan contract', () => {
    const request: ValidationRequest = {
      kind: 'audit',
      agent: agent(),
      goal: goal({ objective: 'Fix flaky test' }),
      reason: '8 rounds elapsed.',
      diagnostics: [{ name: 'write', arguments: '{"path":"a.ts"}', ok: true, output: 'done' }],
    }
    const prompt = buildValidationPrompt(request)
    expect(prompt).toContain('password/secret/2FA, payment, physical-world action')
    expect(prompt).toContain('8 goal rounds completed since the last audit')
    expect(prompt).toContain('Verdict "continue" is required for difficulty')
    expect(prompt).toContain('Review findings, FAIL verdicts, missing tests')
    expect(prompt).not.toContain('Completion with current evidence is also a stop')
    expect(prompt).toContain('Completed work must use update_goal complete')
    expect(prompt).toContain('Fix flaky test')
    expect(prompt).toContain('write({"path":"a.ts"})')
    const message = correctiveMessage(continueVerdict, request.goal, request.diagnostics)
    expect(message).toContain('independent stop review: CONTINUE')
    expect(message).toContain('Inspect the failing test with read')
    expect(message).toContain('Fix flaky test')
  })

  it('parses only exactly one strict validator object and never treats prose as stop', () => {
    expect(
      parseValidationVerdict('{"verdict":"continue","reason":"r","nextAction":"do x"}'),
    ).toEqual({
      kind: 'continue',
      reason: 'r',
      nextAction: 'do x',
    })
    expect(parseValidationVerdict('{"verdict":"stop","reason":"need password"}')).toEqual({
      kind: 'stop',
      reason: 'need password',
    })
    expect(parseValidationVerdict('{"verdict":"stop","reason":""}').kind).toBe('unavailable')
    expect(parseValidationVerdict('{"verdict":"continue","reason":"r"}').kind).toBe('unavailable')
    expect(parseValidationVerdict('result: {"verdict":"stop","reason":"x"}').kind).toBe(
      'unavailable',
    )
    expect(parseValidationVerdict('not json').kind).toBe('unavailable')
    expect(parseResumeVerdict('{"verdict":"allow","reason":"login complete"}')).toEqual({
      kind: 'allow',
      reason: 'login complete',
    })
    expect(parseResumeVerdict('{"verdict":"deny","reason":"not confirmed"}')).toEqual({
      kind: 'deny',
      reason: 'not confirmed',
    })
    expect(parseResumeVerdict('{"verdict":"allow","reason":""}').kind).toBe('unavailable')
    expect(parseResumeVerdict('continue').kind).toBe('unavailable')
    const resumePrompt = buildValidationPrompt({
      kind: 'resume',
      agent: agent(),
      goal: goal({
        phase: 'blocked',
        blockedReason: { code: 'validated-stop', message: 'Login required' },
      }),
      reason: 'Waiting for you: Login required',
      diagnostics: [],
      directMessages: ['I logged in; continue'],
    })
    expect(resumePrompt).toContain('I logged in; continue')
    expect(resumePrompt).toContain('Verdict "allow" is valid ONLY when')
  })

  it('runs the production validator boundary on a fresh read-only preset', async () => {
    let spec: Record<string, unknown> | undefined
    const validator = createSubagentValidator(() => ({
      getProvider: () => ({
        name: 'spawn',
        capabilities: { agentPreset: true, agentOptions: true },
      }),
      startActivation: async (input: Record<string, unknown>) => {
        spec = input
        return {
          result: Promise.resolve({
            stopReason: 'completed',
            output: [
              { type: 'text', text: '{"verdict":"continue","reason":"r","nextAction":"do x"}' },
            ],
          }),
          dispose: async () => {},
        }
      },
    }))
    const outcome = await validator({
      kind: 'blocked',
      agent: agent(),
      goal: goal(),
      reason: 'stuck',
      diagnostics: [],
    })
    expect(outcome).toEqual({ kind: 'continue', reason: 'r', nextAction: 'do x' })
    expect(spec?.agentPreset).toBe('goal-validator')
    expect(spec?.agentOptions).toEqual({ model: 'deepseek-flash', reasoningEffort: 'max' })
    expect(spec?.provider).toBe('spawn')
  })
})
describe('restart discovery', () => {
  it('finds only unfinished persisted goals', () => {
    expect(coldSessionHasUnfinishedGoal([])).toBe(false)
    expect(
      coldSessionHasUnfinishedGoal([
        { type: 'goal/change', data: { operation: 'create', goal: { phase: 'active' } } },
      ] as never),
    ).toBe(true)
    expect(
      coldSessionHasUnfinishedGoal([
        { type: 'goal/change', data: { operation: 'complete', goal: { phase: 'complete' } } },
      ] as never),
    ).toBe(false)
  })

  it('attaches an unloaded session with an unfinished goal', async () => {
    const h = new Harness()
    const target = {
      ...h.agent,
      id: 'session-2',
      session: { ...h.agent.session, id: 'session-2' },
    } as Agent
    const count = await h.runtime.discover({
      sessionController: {
        list: async () => ({
          items: [
            { sessionId: 'session-2', running: false, agentAvailable: false, cwd: '/workspace' },
          ],
        }),
        resolveAgent: async () => ({ agent: target }),
      },
      sessionQuery: {
        observeSession: async () => ({
          header: { origin: 'root' },
          events: [
            { type: 'goal/change', data: { operation: 'create', goal: { phase: 'active' } } },
          ] as never,
          [Symbol.dispose]: () => {},
        }),
      },
    })
    expect(count).toBe(1)
  })
})

describe('scheduled automation goals', () => {
  const occurrence = '2026-12-30T13:14:57.106Z'
  const reminderText = (taskId: string, prompt: string, trigger = '[SCHEDULE REMINDER]') =>
    [
      trigger,
      'This is a scheduled message from the user',
      `schedule_id_json: ${JSON.stringify(taskId)}`,
      `occurrence_at: ${occurrence}`,
      `reminder_prompt_json: ${JSON.stringify(prompt)}`,
    ].join('\n')

  it('creates one active armed goal before the model request after async Schedule lookup', async () => {
    const h = new Harness()
    h.noGoal = true
    h.scheduleKinds.set('task-1', 'new')
    h.schedule('m1', 'task-1', occurrence, 'Complete the whole scheduled task')
    const { nextCalled } = await h.modelAsync()
    expect(nextCalled).toBe(1)
    expect(h.created).toHaveLength(1)
    expect(h.created[0]?.objective).toContain('Complete the whole scheduled task')
    expect(h.created[0]?.objective).toContain('follow-up instructions')
    expect(h.current.phase).toBe('active')
    expect(h.current.activation).toBe('armed')
  })

  it('excludes session/new_once targets, batches, deferred prompts, unknown ids, and view failures', async () => {
    const cases: Array<(h: Harness) => void> = [
      (h) => {
        h.scheduleKinds.set('task-1', 'session')
        h.schedule('m1', 'task-1', occurrence, 'reminder')
      },
      (h) => {
        h.scheduleKinds.set('task-1', 'new_once')
        h.schedule('m1', 'task-1', occurrence, 'reminder')
      },
      (h) => {
        h.scheduleKinds.set('task-1', 'new')
        h.schedule('m1', 'task-1', occurrence, 'reminder', '[SCHEDULE REMINDER BATCH]')
      },
      (h) => {
        h.scheduleKinds.set('task-1', 'new')
        h.schedule('m1', 'task-1', occurrence, '<!-- dsh-studio:goal-deferred -->')
      },
      (h) => {
        h.schedule('m1', 'missing-task', occurrence, 'reminder')
      },
      (h) => {
        h.failScheduleView = true
        h.scheduleKinds.set('task-1', 'new')
        h.schedule('m1', 'task-1', occurrence, 'reminder')
      },
    ]
    for (const setup of cases) {
      const h = new Harness()
      h.noGoal = true
      setup(h)
      await h.modelAsync()
      expect(h.created).toEqual([])
      expect(h.resumes).toEqual([])
    }
  })

  it('does not create a goal when the request is aborted before mutation', async () => {
    const h = new Harness()
    h.noGoal = true
    h.scheduleKinds.set('task-1', 'new')
    h.schedule('m1', 'task-1', occurrence, 'Do the work')
    await h.modelAsync({ aborted: true })
    expect(h.created).toEqual([])
    await h.modelAsync()
    expect(h.created).toEqual([])
  })

  it('applies the scheduled state policy and never revives an owner-stopped active goal', async () => {
    const active = new Harness()
    active.current = goal({ phase: 'active', activation: 'armed' })
    active.goalEvent('create', { id: 'goal-1', objective: 'Ship', phase: 'active' })
    active.scheduleKinds.set('task-1', 'new')
    active.schedule('m1', 'task-1', occurrence, 'Do the work')
    await active.modelAsync()
    expect(active.created).toEqual([])
    expect(active.resumes).toEqual([])

    for (const value of [
      goal({ phase: 'paused', activation: 'disarmed' }),
      goal({
        phase: 'blocked',
        activation: 'disarmed',
        blockedReason: { code: 'validated-stop', message: 'Waiting for you: login' },
      }),
    ]) {
      const h = new Harness()
      h.current = value
      h.goalEvent('create', { id: value.id, objective: value.objective, phase: value.phase })
      h.scheduleKinds.set('task-1', 'new')
      h.schedule('m1', 'task-1', occurrence, 'Do the work')
      await h.modelAsync()
      expect(h.created).toEqual([])
      expect(h.resumes).toEqual([])
    }

    const recoverable = new Harness()
    recoverable.current = goal({ phase: 'active', activation: 'disarmed' })
    recoverable.goalEvent('create', {
      id: 'goal-1',
      objective: 'Ship',
      phase: 'active',
    })
    recoverable.scheduleKinds.set('task-1', 'new')
    recoverable.schedule('m1', 'task-1', occurrence, 'Do the work')
    await recoverable.modelAsync()
    expect(recoverable.resumes).toHaveLength(1)

    const stopped = new Harness()
    stopped.current = goal({ phase: 'active', activation: 'disarmed' })
    stopped.goalEvent('create', { id: 'goal-1', objective: 'Ship', phase: 'active' })
    stopped.event('turn/end', { reason: { kind: 'aborted', reason: { kind: 'user' } } })
    stopped.scheduleKinds.set('task-1', 'new')
    stopped.schedule('m1', 'task-1', occurrence, 'Do the work')
    await stopped.modelAsync()
    expect(stopped.resumes).toEqual([])
    expect(stopped.created).toEqual([])
    expect(await stopped.runtime.service().continuation('session-1')).toMatchObject({
      recoverable: false,
      reason: 'owner-stopped',
    })
  })

  it('rejects a duplicate target-new occurrence before model dispatch', async () => {
    const h = new Harness()
    h.noGoal = true
    h.scheduleKinds.set('task-1', 'new')
    h.schedule('m1', 'task-1', occurrence, 'Do the work')
    await h.modelAsync()
    expect(h.created).toHaveLength(1)
    const duplicate = {
      source: { kind: 'schedule' },
      content: [{ type: 'text', text: reminderText('task-1', 'Do the work') }],
    }
    const duplicateDecision = await h.runtime.onPreStep(
      { agent: h.agent, messages: [duplicate] },
      async () => ({ kind: 'enter', messages: [] }),
    )
    expect(duplicateDecision).toEqual({ kind: 'reject' })
    const fresh = {
      source: { kind: 'schedule' },
      content: [
        {
          type: 'text',
          text: reminderText('task-1', 'Do the work').replace(
            occurrence,
            '2026-12-31T13:14:57.106Z',
          ),
        },
      ],
    }
    const freshDecision = await h.runtime.onPreStep(
      { agent: h.agent, messages: [fresh] },
      async () => ({ kind: 'enter', messages: [] }),
    )
    expect(freshDecision).toEqual({ kind: 'enter', messages: [] })
  })

  it('keeps schedule triggers out of direct-human resume evidence', async () => {
    const h = new Harness()
    h.current = goal({
      phase: 'blocked',
      activation: 'disarmed',
      blockedReason: { code: 'validated-stop', message: 'Waiting for you: login' },
    })
    h.scheduleKinds.set('task-1', 'new')
    h.schedule('m1', 'task-1', occurrence, 'Do the work')
    await h.modelAsync()
    let captured: readonly string[] | undefined
    h.validator = async (request) => {
      captured = request.directMessages
      return { kind: 'deny', reason: 'not resolved' }
    }
    await h.runtime.preTool(
      { name: 'update_goal', agent: h.agent, arguments: { action: 'resume' } } as never,
      async () => ({ kind: 'enter', messages: [] }) as never,
    )
    expect(captured).toEqual([])
  })

  it('keeps durable continuation classification across owner stop, technical pause, retryable blocks, and resume', () => {
    expect(parseScheduleReminder(reminderText('task-1', 'x'))?.taskId).toBe('task-1')
    expect(
      classifyGoalContinuation([
        {
          type: 'goal/change',
          data: { operation: 'create', goal: { id: 'g', objective: 'o', phase: 'active' } },
        },
        { type: 'turn/end', data: { reason: { kind: 'aborted', reason: { kind: 'user' } } } },
      ] as never),
    ).toMatchObject({ present: true, recoverable: false, reason: 'owner-stopped' })
    expect(
      classifyGoalContinuation([
        {
          type: 'goal/change',
          data: {
            operation: 'create',
            goal: { id: 'g', revision: 1, objective: 'o', phase: 'active' },
          },
        },
        {
          type: 'user/message',
          data: { source: { kind: 'goal', goalId: 'g', revision: 1, round: 1 } },
        },
        {
          type: 'turn/end',
          data: { reason: { kind: 'aborted', reason: { kind: 'hook', reason: 'reset' } } },
        },
        {
          type: 'goal/change',
          data: {
            operation: 'pause',
            goal: { id: 'g', revision: 2, objective: 'o', phase: 'paused' },
          },
        },
      ] as never),
    ).toMatchObject({ recoverable: true, reason: 'technical-pause' })
    expect(
      classifyGoalContinuation([
        {
          type: 'goal/change',
          data: {
            operation: 'create',
            goal: { id: 'g', revision: 1, objective: 'o', phase: 'active' },
          },
        },
        {
          type: 'turn/end',
          data: { reason: { kind: 'aborted', reason: { kind: 'hook', reason: 'reset' } } },
        },
        {
          type: 'goal/change',
          data: {
            operation: 'pause',
            goal: { id: 'g', revision: 2, objective: 'o', phase: 'paused' },
          },
        },
      ] as never),
    ).toMatchObject({ recoverable: false, reason: 'owner-paused' })
    expect(
      classifyGoalContinuation([
        {
          type: 'goal/change',
          data: {
            operation: 'create',
            goal: { id: 'g', revision: 1, objective: 'o', phase: 'active' },
          },
        },
        {
          type: 'user/message',
          data: { source: { kind: 'goal', goalId: 'g', revision: 1, round: 1 } },
        },
        { type: 'turn/end', data: { reason: { kind: 'max-tokens' } } },
        {
          type: 'goal/change',
          data: {
            operation: 'pause',
            goal: { id: 'g', revision: 2, objective: 'o', phase: 'paused' },
          },
        },
      ] as never),
    ).toMatchObject({ recoverable: false, reason: 'owner-paused' })
    for (const code of ['queue-failed', 'prompt-rejected']) {
      expect(
        classifyGoalContinuation([
          {
            type: 'goal/change',
            data: {
              operation: 'create',
              goal: { id: 'g', objective: 'o', phase: 'blocked', blockedReason: { code } },
            },
          },
        ] as never),
      ).toMatchObject({ recoverable: true, reason: 'retryable-block' })
    }
    expect(
      classifyGoalContinuation([
        {
          type: 'goal/change',
          data: {
            operation: 'create',
            goal: {
              id: 'g',
              objective: 'o',
              phase: 'blocked',
              blockedReason: { code: 'validated-stop' },
            },
          },
        },
      ] as never),
    ).toMatchObject({ recoverable: true, waitingUser: true })
    expect(
      classifyGoalContinuation([
        {
          type: 'goal/change',
          data: {
            operation: 'create',
            goal: { id: 'g', revision: 1, objective: 'o', phase: 'active' },
          },
        },
        { type: 'turn/end', data: { reason: { kind: 'aborted', reason: { kind: 'user' } } } },
        {
          type: 'goal/change',
          data: {
            operation: 'resume',
            goal: { id: 'g', revision: 2, objective: 'o', phase: 'active' },
          },
        },
      ] as never),
    ).toMatchObject({ recoverable: true, reason: 'active' })
  })

  it('rejects ambiguous schedule framing and aborts during the async read without mutation', async () => {
    expect(
      parseScheduleReminder(
        [
          '[SCHEDULE REMINDER]',
          'This is a scheduled message from the user',
          'schedule_id_json: "task-1"',
          'schedule_id_json: "task-2"',
          `occurrence_at: ${occurrence}`,
          'reminder_prompt_json: "Do the work"',
        ].join('\n'),
      ),
    ).toBeUndefined()
    expect(
      parseScheduleReminder(
        `${reminderText('task-1', 'Do the work')}\n${reminderText('task-2', 'Do it again')}`,
      ),
    ).toBeUndefined()

    const h = new Harness()
    h.current = goal({ phase: 'active', activation: 'armed' })
    await flush()
    h.current = goal({ phase: 'active', activation: 'disarmed' })
    h.goalEvent('create', {
      id: 'goal-1',
      revision: 1,
      objective: 'Ship',
      phase: 'active',
    })
    h.scheduleKinds.set('task-1', 'new')
    h.schedule('m1', 'task-1', occurrence, 'Do the work')
    let release!: () => void
    h.readEventsGate = new Promise<void>((resolve) => {
      release = resolve
    })
    const abort = new AbortController()
    const stream = h.runtime.onLlmStream({ sessionId: 'session-1', signal: abort.signal }, () =>
      (async function* () {})(),
    )
    const consumed = (async () => {
      for await (const _chunk of stream) {
        // wait for stream completion
      }
    })()
    await flush()
    abort.abort()
    release()
    await consumed
    expect(h.resumes).toEqual([])
    expect(h.created).toEqual([])
  })

  it('rejects a target-new delivery when durable history cannot be checked', async () => {
    const h = new Harness()
    await flush()
    h.failReadEvents = 1
    h.scheduleKinds.set('task-1', 'new')
    const reminder = {
      source: { kind: 'schedule' },
      content: [{ type: 'text', text: reminderText('task-1', 'Do the work') }],
    }
    let forwarded = 0
    const decision = await h.runtime.onPreStep(
      { agent: h.agent, messages: [reminder] },
      async () => {
        forwarded += 1
        return { kind: 'enter', messages: [] }
      },
    )
    expect(decision).toEqual({ kind: 'reject' })
    expect(forwarded).toBe(0)
  })

  it('reserves objective space for the task completion contract on long prompts', async () => {
    const h = new Harness()
    h.noGoal = true
    h.scheduleKinds.set('task-1', 'new')
    h.schedule('m1', 'task-1', occurrence, 'x'.repeat(8_000))
    await h.modelAsync()
    expect(h.created).toHaveLength(1)
    const objective = h.created[0]?.objective ?? ''
    expect(objective.length).toBeLessThanOrEqual(8_000)
    expect(objective).toContain('follow-up instructions returned by tools')
  })

  it('bounds Schedule lookup and cancels it without late mutation', async () => {
    const timedOut = new Harness()
    timedOut.noGoal = true
    timedOut.scheduleView = () => new Promise(() => undefined)
    timedOut.schedule('m1', 'task-1', occurrence, 'Do the work')
    const pending = timedOut.modelAsync()
    await flush()
    await timedOut.advance(2_000)
    const result = await pending
    expect(result.nextCalled).toBe(1)
    expect(timedOut.created).toEqual([])

    let releaseLate!: (value: unknown) => void
    const late = new Promise<unknown>((resolve) => {
      releaseLate = resolve
    })
    const cancelled = new Harness()
    cancelled.noGoal = true
    cancelled.scheduleView = () => late
    cancelled.schedule('m1', 'task-1', occurrence, 'Do the work')
    const abort = new AbortController()
    const stream = cancelled.runtime.onLlmStream(
      { sessionId: 'session-1', signal: abort.signal },
      () => (async function* () {})(),
    )
    const consumed = (async () => {
      for await (const _chunk of stream) {
        // consume
      }
    })()
    await flush()
    abort.abort()
    await consumed
    releaseLate({ id: 'task-1', target: { kind: 'new' } })
    await flush()
    expect(cancelled.created).toEqual([])
  })

  it('rejects a duplicate delivery when Schedule lookup times out but allows a fresh reminder', async () => {
    const duplicate = new Harness()
    await flush()
    duplicate.scheduleView = () => new Promise(() => undefined)
    duplicate.events.push({
      type: 'user/message',
      data: {
        source: { kind: 'schedule' },
        content: [{ type: 'text', text: reminderText('task-1', 'Do the work') }],
      },
    })
    const reminder = {
      source: { kind: 'schedule' },
      content: [{ type: 'text', text: reminderText('task-1', 'Do the work') }],
    }
    let forwarded = 0
    const pending = duplicate.runtime.onPreStep(
      { agent: duplicate.agent, messages: [reminder] },
      async () => {
        forwarded += 1
        return { kind: 'enter', messages: [] }
      },
    )
    await flush()
    await duplicate.advance(2_000)
    expect(await pending).toEqual({ kind: 'reject' })
    expect(forwarded).toBe(0)

    const fresh = new Harness()
    await flush()
    fresh.scheduleView = () => new Promise(() => undefined)
    const freshPending = fresh.runtime.onPreStep(
      { agent: fresh.agent, messages: [reminder] },
      async () => {
        forwarded += 1
        return { kind: 'enter', messages: [] }
      },
    )
    await flush()
    await fresh.advance(2_000)
    expect(await freshPending).toEqual({ kind: 'enter', messages: [] })
    expect(forwarded).toBe(1)
  })

  it('applies durable classification to an already-attached restored agent', async () => {
    const stopped = new Harness()
    stopped.current = goal({ phase: 'active', activation: 'disarmed' })
    stopped.goalEvent('create', {
      id: 'goal-1',
      revision: 1,
      objective: 'Ship',
      phase: 'active',
    })
    stopped.events.push({
      type: 'turn/end',
      data: { reason: { kind: 'aborted', reason: { kind: 'user' } } },
    })
    stopped.runtime.attach(stopped.agent, classifyGoalContinuation(stopped.events as never))
    await stopped.advance(86_400_000)
    expect(stopped.resumes).toEqual([])

    const technical = new Harness()
    technical.current = goal({ phase: 'paused', activation: 'disarmed' })
    technical.events.push(
      {
        type: 'goal/change',
        data: {
          operation: 'create',
          goal: { id: 'goal-1', revision: 1, objective: 'Ship', phase: 'active' },
        },
      },
      {
        type: 'user/message',
        data: { source: { kind: 'goal', goalId: 'goal-1', revision: 1, round: 1 } },
      },
      {
        type: 'turn/end',
        data: { reason: { kind: 'aborted', reason: { kind: 'hook', reason: 'reset' } } },
      },
      {
        type: 'goal/change',
        data: {
          operation: 'pause',
          goal: { id: 'goal-1', revision: 2, objective: 'Ship', phase: 'paused' },
        },
      },
    )
    technical.runtime.attach(technical.agent, classifyGoalContinuation(technical.events as never))
    await technical.advance(4_999)
    expect(technical.resumes).toEqual([])
    await technical.advance(1)
    expect(technical.resumes).toHaveLength(1)
  })

  it('does not cancel initialization on goal change and fails closed on history errors', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const changed = new Harness('root', { readEventsGate: gate })
    changed.current = goal({ phase: 'active', activation: 'disarmed' })
    changed.events.push({
      type: 'goal/change',
      data: {
        operation: 'create',
        goal: { id: 'goal-1', revision: 1, objective: 'Ship', phase: 'active' },
      },
    })
    changed.runtime.onGoalChanged(changed.agent, { operation: 'create', goal: changed.current })
    await changed.advance(0)
    release()
    await flush()
    expect(changed.resumes).toHaveLength(1)

    const failing = new Harness('root', { failReadEvents: 1 })
    failing.current = goal({ phase: 'active', activation: 'disarmed' })
    failing.events.push({
      type: 'goal/change',
      data: {
        operation: 'create',
        goal: { id: 'goal-1', revision: 1, objective: 'Ship', phase: 'active' },
      },
    })
    await flush()
    expect(failing.resumes).toEqual([])
    await failing.advance(5_000)
    expect(failing.resumes).toHaveLength(1)
  })

  it('honors the retryable blocked backoff on restore and goal change without double delay', async () => {
    const restored = new Harness()
    restored.current = goal({
      phase: 'blocked',
      activation: 'disarmed',
      blockedReason: { code: 'prompt-rejected', message: 'retry' },
    })
    await flush()
    expect(restored.resumes).toEqual([])
    await restored.advance(4_999)
    expect(restored.resumes).toEqual([])
    await restored.advance(1)
    expect(restored.resumes).toHaveLength(1)

    const changed = new Harness()
    changed.current = goal({ phase: 'active', activation: 'armed' })
    await flush()
    changed.current = goal({
      phase: 'blocked',
      activation: 'disarmed',
      blockedReason: { code: 'queue-failed', message: 'retry' },
    })
    changed.runtime.onGoalChanged(changed.agent, {
      operation: 'block',
      goal: changed.current,
    })
    expect(changed.scheduled.at(-1)).toBe(5_000)
    await changed.advance(4_999)
    expect(changed.resumes).toEqual([])
    await changed.advance(1)
    expect(changed.resumes).toHaveLength(1)
  })
})

describe('goal-loop durable guard regressions', () => {
  it('does not resume through scheduled fallback when durable classification is absent', async () => {
    const h = new Harness()
    h.current = goal({ phase: 'active', activation: 'armed' })
    await h.advance(0)
    h.events.length = 0
    h.current = goal({ phase: 'active', activation: 'disarmed' })
    h.scheduleKinds.set('task-1', 'new')
    h.schedule('m1', 'task-1', '2026-12-30T13:14:57.106Z', 'Do the work')
    await h.modelAsync()
    expect(h.resumes).toEqual([])
  })

  it('fails closed when lookup fails and durable history is unavailable', async () => {
    const h = new Harness()
    await flush()
    h.failReadEvents = 1
    h.scheduleView = async () => {
      throw new Error('view failed')
    }
    const reminder = {
      source: { kind: 'schedule' },
      content: [
        {
          type: 'text',
          text: [
            '[SCHEDULE REMINDER]',
            'This is a scheduled message from the user',
            'schedule_id_json: "task-1"',
            'occurrence_at: 2026-12-30T13:14:57.106Z',
            'reminder_prompt_json: "Do the work"',
          ].join('\n'),
        },
      ],
    }
    let forwarded = 0
    const decision = await h.runtime.onPreStep(
      { agent: h.agent, messages: [reminder] },
      async () => {
        forwarded += 1
        return { kind: 'enter', messages: [] }
      },
    )
    expect(decision).toEqual({ kind: 'reject' })
    expect(forwarded).toBe(0)
  })

  it('rejects duplicate deferred reminders when lookup is unavailable but history is readable', async () => {
    const h = new Harness()
    await flush()
    h.scheduleView = async () => {
      throw new Error('view failed')
    }
    const text = [
      '[SCHEDULE REMINDER]',
      'This is a scheduled message from the user',
      'schedule_id_json: "task-1"',
      'occurrence_at: 2026-12-30T13:14:57.106Z',
      'reminder_prompt_json: "<!-- dsh-studio:goal-deferred -->"',
    ].join('\n')
    h.events.push({
      type: 'user/message',
      data: { source: { kind: 'schedule' }, content: [{ type: 'text', text }] },
    })
    const message = {
      source: { kind: 'schedule' },
      content: [{ type: 'text', text }],
    }
    const decision = await h.runtime.onPreStep(
      { agent: h.agent, messages: [message] },
      async () => ({ kind: 'enter', messages: [] }),
    )
    expect(decision).toEqual({ kind: 'reject' })
  })

  it('does not resume an unclassified direct-message goal before owner-stop classification', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const h = new Harness('root', { readEventsGate: gate })
    h.current = goal({ phase: 'active', activation: 'disarmed' })
    h.events.push(
      {
        type: 'goal/change',
        data: {
          operation: 'create',
          goal: { id: 'goal-1', revision: 1, objective: 'Ship', phase: 'active' },
        },
      },
      {
        type: 'turn/end',
        data: { reason: { kind: 'aborted', reason: { kind: 'user' } } },
      },
    )
    h.direct('m1', 'continue')
    h.model()
    expect(h.resumes).toEqual([])
    release()
    await flush()
    expect(h.resumes).toEqual([])
  })

  it('classifies round-limit blocked goals with a terminal reason', () => {
    expect(
      classifyGoalContinuation([
        {
          type: 'goal/change',
          data: {
            operation: 'create',
            goal: {
              id: 'g',
              revision: 1,
              objective: 'o',
              phase: 'blocked',
              blockedReason: { code: 'round-limit' },
            },
          },
        },
      ] as never),
    ).toMatchObject({ recoverable: false, reason: 'round-limit' })
  })
})
