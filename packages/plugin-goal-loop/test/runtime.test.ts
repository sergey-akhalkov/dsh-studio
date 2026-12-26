import type { Agent } from '@deepseek-ai/dsh-agent'
import type { GoalRef, GoalView } from '@deepseek-ai/dsh-goal'
import { describe, expect, it } from 'vitest'
import {
  buildValidationPrompt,
  coldSessionHasUnfinishedGoal,
  correctiveMessage,
  createSubagentValidator,
  GoalLoopRuntime,
  parseValidationVerdict,
  type ValidationOutcome,
  type ValidationRequest,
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
const agent = (): Agent => {
  const value = {
    id: 'session-1',
    status: 'idle',
    session: {
      id: 'session-1',
      header: { origin: 'root', cwd: '/workspace' },
      snapshotEvents: () => [],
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
  current = goal()
  agent = agent()
  sent: Array<{ id: string; content: Array<{ text: string }>; source: { kind: string } }> = []
  validateCalls: ValidationRequest[] = []
  validator: (request: ValidationRequest) => Promise<ValidationOutcome> = async () => ({
    kind: 'unavailable',
    detail: 'not configured',
  })
  runtime: GoalLoopRuntime

  constructor() {
    ;(this.agent as unknown as { sent: unknown[] }).sent = this.sent
    let id = 0
    this.runtime = new GoalLoopRuntime(
      {
        agents: {
          list: () => [this.agent],
          get: (key) => (key === this.agent.id ? this.agent : undefined),
        },
        goals: {
          get: (target) => (target === this.agent ? this.current : undefined),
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
    expect(h.scheduled).toEqual([0, ...delays])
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

  it('applies a valid stop as validated-stop and resumes it only after the owner responds', async () => {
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
    h.runtime.onAgentError(h.agent)
    await h.advance(86_400_000)
    expect(h.resumes).toHaveLength(1)
    ;(h.agent as unknown as { status: string }).status = 'running'
    h.runtime.onSessionEvent('session-1', {
      type: 'user/message',
      data: { source: { kind: 'user' } },
    } as never)
    expect(h.current.phase).toBe('active')
    expect(h.current.activation).toBe('armed')
    expect(h.resumes).toHaveLength(2)
  })

  it('caches an invalid stop verdict for the same goal revision and reason', async () => {
    const h = new Harness()
    h.validator = async () => ({
      kind: 'continue',
      reason: 'Not blocked.',
      nextAction: 'Use a different diagnostic command.',
    })
    const exec = {
      name: 'update_goal',
      agent: h.agent,
      arguments: { action: 'blocked', blocked_reason: 'same failure' },
    } as never
    const next = async () => ({ kind: 'enter', messages: [] }) as never
    await h.runtime.preTool(exec, next)
    await h.runtime.preTool(exec, next)
    expect(h.validateCalls).toHaveLength(1)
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
