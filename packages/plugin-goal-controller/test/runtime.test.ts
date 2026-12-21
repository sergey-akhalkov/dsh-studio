import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { GoalView } from '@deepseek-ai/dsh-goal'
import { describe, expect, it } from 'vitest'
import {
  type Config,
  coldSessionHasUnfinishedGoal,
  createRecord,
  DEFAULT_CONFIG,
  detectExplicitRoundLimit,
  detectOwnerStop,
  type ExecutionRecord,
  GoalControllerRuntime,
  inspectAttempt,
  inspectProgress,
  MemoryRecordStore,
  type RecordStore,
  type ResolvedConfig,
  resolveConfig,
  verifyMechanicalEvidence,
} from '../lib/index.js'

const T0 = 2_000_000

interface FakeAgent {
  id: string
  status: 'idle' | 'running'
  session: {
    id: string
    header: { origin?: string; cwd?: string }
    events: Array<Record<string, unknown>>
    snapshotEvents(): Array<Record<string, unknown>>
  }
  inbox: {
    nextTurn: Array<{ id: string }>
    nextStep: Array<{ id: string }>
    remove(id: string): boolean
  }
  messages: Array<{
    id: string
    role: string
    content: unknown
    source: { kind: string; goalId?: string; revision?: number; round?: number }
  }>
  cancels: Array<unknown>
  followup(message: unknown): void
  cancel(cause: unknown, options?: unknown): void
}

function createGoal(overrides: Partial<Omit<GoalView, 'id'>> & { id?: string } = {}): GoalView {
  return {
    id: 'goal-1',
    revision: 1,
    objective: 'Reach verified completion',
    phase: 'active',
    roundsStarted: 0,
    maxGoalRounds: 10,
    createdAt: T0 - 10,
    updatedAt: T0 - 10,
    activation: 'armed',
    ...overrides,
  } as GoalView
}

function makeAgent(id = 'session-1', status: 'idle' | 'running' = 'idle'): FakeAgent {
  const events: Array<Record<string, unknown>> = []
  const agent: FakeAgent = {
    id,
    status,
    session: { id, header: {}, events, snapshotEvents: () => events },
    inbox: {
      nextTurn: [],
      nextStep: [],
      remove(messageId) {
        const before = this.nextTurn.length
        this.nextTurn = this.nextTurn.filter((item) => item.id !== messageId)
        return before !== this.nextTurn.length
      },
    },
    messages: [],
    cancels: [],
    followup(message) {
      const typed = message as FakeAgent['messages'][number]
      this.messages.push(typed)
      this.inbox.nextTurn.push({ id: typed.id })
    },
    cancel(cause) {
      this.cancels.push(cause)
      this.status = 'idle'
    },
  }
  return agent
}

function createHarness(
  options: {
    now?: () => number
    store?: MemoryRecordStore
    failFollowup?: boolean
    verify?: (input: unknown) => unknown
    resolveBlocker?: (input: unknown) => unknown
    config?: Partial<ResolvedConfig>
    goal?: Partial<GoalView>
  } = {},
) {
  const agent = makeAgent()
  let goal: GoalView | undefined = createGoal(options.goal)
  const calls: Array<{ op: string; request?: unknown }> = []
  const putOrder: string[] = []
  const timers = new Map<number, { at: number; callback: () => void }>()
  let timerId = 0
  let now = T0
  const clock = options.now ?? (() => now)
  const store = options.store ?? new MemoryRecordStore()
  const spyStore: RecordStore = {
    get: (id) => store.get(id),
    put: async (record) => {
      putOrder.push('put')
      await store.put(record)
    },
    delete: async (id) => {
      putOrder.push('delete')
      await store.delete(id)
    },
  }
  const update = (changes: Partial<GoalView>): GoalView => {
    goal = {
      ...(goal as GoalView),
      ...changes,
      revision: (goal as GoalView).revision + 1,
      updatedAt: clock(),
    }
    return goal
  }
  const goals = {
    get: (candidate: FakeAgent) => (candidate === agent ? goal : undefined),
    edit: (
      _agent: FakeAgent,
      _ref: unknown,
      request: { maxGoalRounds?: number; objective?: string },
    ) => {
      calls.push({ op: 'edit', request })
      return update({
        ...(request.maxGoalRounds === undefined ? {} : { maxGoalRounds: request.maxGoalRounds }),
        ...(request.objective === undefined ? {} : { objective: request.objective }),
      })
    },
    pause: (_agent: FakeAgent, _ref: unknown) => {
      calls.push({ op: 'pause' })
      return update({ phase: 'paused' })
    },
    resume: (_agent: FakeAgent, _ref: unknown) => {
      calls.push({ op: 'resume' })
      return update({ phase: 'active' })
    },
    block: (_agent: FakeAgent, _ref: unknown, reason: { code: string; message: string }) => {
      calls.push({ op: 'block', request: reason })
      return update({ phase: 'blocked', blockedReason: reason })
    },
    complete: (_agent: FakeAgent, _ref: unknown) => {
      calls.push({ op: 'complete' })
      return update({ phase: 'complete' })
    },
  }
  const warnings: string[] = []
  const runtime = new GoalControllerRuntime(
    {
      agents: {
        get: (id: string) => (id === agent.id ? (agent as never) : undefined),
        list: () => [agent as never],
        withoutInitiator: (task: () => unknown) => task(),
      },
      goals: goals as never,
      sessions: { flush: async () => true },
      logger: { warn: (message: string) => warnings.push(message) },
    } as never,
    {
      ...DEFAULT_CONFIG,
      retryDelaysMs: [...DEFAULT_CONFIG.retryDelaysMs],
      reconcileIntervalMs: 1000,
      ...options.config,
    } as Config,
    {
      store: spyStore,
      now: clock,
      random: () => 0.5,
      nextId: (() => {
        let n = 0
        return () => `gc-${++n}`
      })(),
      setTimer: (callback, ms) => {
        const id = ++timerId
        timers.set(id, { at: clock() + ms, callback })
        return id
      },
      clearTimer: (handle) => {
        timers.delete(handle as number)
      },
      ...(options.verify === undefined ? {} : { verify: options.verify as never }),
      ...(options.resolveBlocker === undefined
        ? {}
        : { resolveBlocker: options.resolveBlocker as never }),
    },
  )
  if (options.failFollowup === true) {
    agent.followup = function (message) {
      this.messages.push(message as never)
      throw new Error('queue full')
    }
  }
  const flush = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  const setNow = (value: number): void => {
    now = value
  }
  const fireTimers = async (): Promise<void> => {
    for (const [id, timer] of [...timers.entries()]) {
      if (timer.at <= clock()) {
        timers.delete(id)
        timer.callback()
      }
    }
    await flush()
  }
  const admit = async (turn = 1): Promise<void> => {
    const message = agent.messages.at(-1)
    if (message === undefined) throw new Error('no goal message')
    agent.inbox.nextTurn = agent.inbox.nextTurn.filter((item) => item.id !== message.id)
    if (message.source.round !== undefined)
      goal = { ...(goal as GoalView), roundsStarted: message.source.round } as GoalView
    const startEvent = {
      type: 'turn/start',
      seq: agent.session.events.length,
      time: clock(),
      data: { turn },
    }
    agent.session.events.push(startEvent)
    runtime.onSessionEvent(agent.session as never, startEvent as never)
    const messageEvent = {
      type: 'user/message',
      seq: agent.session.events.length,
      time: clock(),
      data: message,
    }
    agent.session.events.push(messageEvent)
    runtime.onSessionEvent(agent.session as never, messageEvent as never)
    await flush()
  }
  const endTurn = async (
    turn = 1,
    reason: Record<string, unknown> = { kind: 'completed' },
  ): Promise<void> => {
    const event = {
      type: 'turn/end',
      seq: agent.session.events.length,
      time: clock(),
      data: { turn, reason },
    }
    agent.session.events.push(event)
    runtime.onSessionEvent(agent.session as never, event as never)
    await flush()
  }
  return {
    agent,
    runtime,
    store,
    calls,
    putOrder,
    warnings,
    timers,
    flush,
    setNow,
    fireTimers,
    admit,
    endTurn,
    get goal() {
      return goal as GoalView
    },
    setGoal: (next: GoalView) => {
      goal = next
    },
  }
}

describe('GoalControllerRuntime dispatch and fencing', () => {
  it('persists intent before dispatch and queues a native goal round with objective, revision, and next action', async () => {
    const h = createHarness()
    await h.runtime.attach(h.agent as never)
    await h.flush()
    const record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RUNNING')
    expect(record.attempt?.status).toBe('queued')
    expect(record.attempt?.round).toBe(1)
    expect(h.putOrder.indexOf('put')).toBe(0)
    expect(h.agent.messages).toHaveLength(1)
    const message = h.agent.messages[0] as FakeAgent['messages'][number]
    expect(message.source).toEqual({ kind: 'goal', goalId: 'goal-1', revision: 1, round: 1 })
    const text = JSON.stringify(message.content)
    expect(text).toContain('Reach verified completion')
    expect(text).toContain('Acceptance criteria:')
    expect(text).toContain('revision 1')
    expect(text).toContain('Concrete next action:')
  })

  it('fences goal rounds: accepts only the current persisted attempt and rejects forged or stale messages', async () => {
    const h = createHarness()
    await h.runtime.attach(h.agent as never)
    await h.flush()
    const message = h.agent.messages[0] as FakeAgent['messages'][number]
    let nextCalled = 0
    const allowed = await h.runtime.preStep(
      { agent: h.agent as never, messages: [message as never] },
      async () => {
        nextCalled += 1
        return { kind: 'enter', messages: [message as never] }
      },
    )
    expect(allowed).toMatchObject({ kind: 'enter', startsRequestSeries: true })
    expect(nextCalled).toBe(1)

    const forged = { ...message, id: 'forged-id' }
    const rejected = await h.runtime.preStep(
      { agent: h.agent as never, messages: [forged as never] },
      async () => {
        nextCalled += 1
        return { kind: 'enter', messages: [forged as never] }
      },
    )
    expect(rejected).toEqual({ kind: 'reject' })
    expect(nextCalled).toBe(1)

    const stale = { ...message, source: { ...message.source, revision: 9 } }
    const staleDecision = await h.runtime.preStep(
      { agent: h.agent as never, messages: [stale as never] },
      async () => ({ kind: 'enter', messages: [stale as never] }),
    )
    expect(staleDecision).toEqual({ kind: 'reject' })

    const ordinary = {
      id: 'user-1',
      role: 'user',
      content: [{ type: 'text', text: 'hi' }],
      source: { kind: 'user' },
    }
    const normal = await h.runtime.preStep(
      { agent: h.agent as never, messages: [ordinary as never] },
      async () => ({ kind: 'enter', messages: [ordinary as never] }),
    )
    expect(normal).toEqual({ kind: 'enter', messages: [ordinary] })
  })

  it('turns queue rejection and pre-step rejection into scheduled retry without a live claim', async () => {
    const failing = createHarness({ failFollowup: true })
    await failing.runtime.attach(failing.agent as never)
    await failing.flush()
    const record = failing.runtime.record(failing.agent.id) as ExecutionRecord
    expect(record.state).toBe('RETRY_WAIT')
    expect(record.attempt).toBeUndefined()
    expect(record.lastDecision.code).toBe('technical-retry')
    expect(record.nextAction).toContain('queue-rejected')

    const h = createHarness()
    await h.runtime.attach(h.agent as never)
    await h.flush()
    const message = h.agent.messages[0] as FakeAgent['messages'][number]
    const rejected = await h.runtime.preStep(
      { agent: h.agent as never, messages: [message as never] },
      async () => ({ kind: 'reject' }),
    )
    expect(rejected).toEqual({ kind: 'reject' })
    await h.flush()
    const after = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(after.state).toBe('RETRY_WAIT')
    expect(after.attempt).toBeUndefined()
    expect(after.lastDecision.reason).toContain('prompt-rejected')
  })

  it('records admission and drives the next round after a completed goal round', async () => {
    const h = createHarness()
    await h.runtime.attach(h.agent as never)
    await h.flush()
    await h.admit(1)
    let record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.attempt?.status).toBe('admitted')
    expect(record.attempt?.turn).toBe(1)
    expect(h.goal.roundsStarted).toBe(1)
    h.setNow(T0 + 50)
    await h.endTurn(1, { kind: 'completed' })
    record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RUNNING')
    expect(record.attempt?.round).toBe(2)
    expect(record.attempt?.status).toBe('queued')
    expect(h.agent.messages).toHaveLength(2)
    expect(h.agent.messages[1]?.source.round).toBe(2)
  })

  it('projects active states onto Goal Service phases and status exposes the next action without side effects', async () => {
    const h = createHarness()
    await h.runtime.attach(h.agent as never)
    await h.flush()
    let record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RUNNING')
    expect(h.goal.phase).toBe('active')
    expect(h.runtime.status(h.agent.id)).toEqual({
      state: 'RUNNING',
      phase: 'active',
      attemptId: record.attempt?.id,
      nextAction: record.nextAction,
      revision: 1,
    })
    const calls = h.calls.length
    const puts = h.putOrder.length
    const timerIds = [...h.timers.keys()]
    const frozen = JSON.stringify(record)
    expect(h.runtime.status(h.agent.id)).toEqual(h.runtime.status(h.agent.id))
    expect(h.calls).toHaveLength(calls)
    expect(h.putOrder).toHaveLength(puts)
    expect([...h.timers.keys()]).toEqual(timerIds)
    expect(JSON.stringify(h.runtime.record(h.agent.id))).toBe(frozen)

    await h.admit(1)
    await h.endTurn(1, {
      kind: 'error',
      error: { code: 'TEMPORARY', message: 'provider unavailable' },
    })
    record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RETRY_WAIT')
    expect(h.goal.phase).toBe('active')
    const retryStatus = h.runtime.status(h.agent.id)
    expect(retryStatus).toEqual({
      state: 'RETRY_WAIT',
      phase: 'active',
      nextDueAt: record.nextDueAt,
      nextAction: record.nextAction,
      revision: 1,
    })
    expect(record.nextDueAt).toBeGreaterThan(h.agent.session.events.at(-1)?.time as number)
    expect(retryStatus.nextAction).toContain('provider-error')
    const retryCalls = h.calls.length
    const retryPuts = h.putOrder.length
    const retryTimers = [...h.timers.entries()].map(([id, timer]) => [id, timer.at])
    expect(h.runtime.status(h.agent.id)).toEqual(retryStatus)
    expect(h.calls).toHaveLength(retryCalls)
    expect(h.putOrder).toHaveLength(retryPuts)
    expect([...h.timers.entries()].map(([id, timer]) => [id, timer.at])).toEqual(retryTimers)
  })

  it('projects pause and completion phases and keeps unattached status reads side-effect free', async () => {
    const h = createHarness()
    await h.runtime.attach(h.agent as never)
    await h.flush()
    await h.admit(1)
    h.runtime.onGoalChanged(
      h.agent as never,
      {
        operation: 'pause',
        ref: { id: h.goal.id, revision: h.goal.revision },
        goal: { ...h.goal, phase: 'paused' },
      } as never,
    )
    await h.flush()
    const paused = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(paused.state).toBe('PAUSED')
    expect(h.calls.some((call) => call.op === 'pause')).toBe(true)
    expect(h.goal.phase).toBe('paused')
    const pausedStatus = {
      state: 'PAUSED',
      phase: 'paused',
      revision: paused.revision,
    }
    expect(h.runtime.status(h.agent.id)).toEqual(pausedStatus)
    const calls = h.calls.length
    const puts = h.putOrder.length
    expect(h.runtime.status(h.agent.id)).toEqual(pausedStatus)
    expect(h.calls).toHaveLength(calls)
    expect(h.putOrder).toHaveLength(puts)

    const store = new MemoryRecordStore()
    const stored: ExecutionRecord = {
      ...createRecord('stored-session', createGoal({ id: 'stored-goal' }), T0),
      state: 'WAITING_USER',
      nextAction: undefined,
      blocker: {
        category: 'payment',
        action: 'Top up the provider balance',
        ownerOnlyReason: 'Only the owner can pay',
        alternativesChecked: ['no automatic recovery remains'],
        dependentWork: ['run the paid endpoint'],
        evidence: ['HTTP 402 payment required'],
        validatedAt: T0,
        revision: 1,
      },
    }
    await store.put(stored)
    const cold = createHarness({ store })
    expect(cold.runtime.status('stored-session')).toEqual({
      state: 'WAITING_USER',
      phase: 'blocked',
      requiredOwnerAction: 'Top up the provider balance',
      revision: 1,
    })
    expect(cold.calls).toHaveLength(0)
    expect(cold.putOrder).toHaveLength(0)
    expect(cold.timers.size).toBe(0)
    expect(cold.agent.messages).toHaveLength(0)
  })

  it('persists durable Stop on an aborted goal round and does not resume on ordinary input', async () => {
    const h = createHarness()
    await h.runtime.attach(h.agent as never)
    await h.flush()
    await h.admit(1)
    await h.endTurn(1, { kind: 'aborted', reason: { kind: 'user' } })
    let record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('PAUSED')
    expect(record.stoppedAt).toBe(T0)
    expect(h.calls.some((call) => call.op === 'pause')).toBe(true)
    expect(h.agent.messages).toHaveLength(1)
    await h.runtime.notify(h.agent.id, { kind: 'owner-message' })
    await h.flush()
    record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('PAUSED')
    expect(h.agent.messages).toHaveLength(1)
  })

  it('handles guard reset notifications through retry policy without a competing wake', async () => {
    const h = createHarness()
    await h.runtime.attach(h.agent as never)
    await h.flush()
    await h.admit(1)
    await h.runtime.notify(h.agent.id, {
      kind: 'guard-reset',
      detail: 'loop guard reset the round',
    })
    await h.flush()
    // While the attempt is live, the controller preserves it rather than starting a competing wake.
    expect(h.agent.messages).toHaveLength(1)
    await h.endTurn(1, {
      kind: 'aborted',
      reason: { kind: 'hook', reason: 'loop-guard:reset:abc' },
    })
    const record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RETRY_WAIT')
    expect(record.lastFailureSignature).toContain('aborted-technical')
    expect(h.agent.messages).toHaveLength(1)
  })

  it('admits one automatic starter across racing worker, guard, checkpoint, timer and round-end notifications', async () => {
    const h = createHarness()
    await h.runtime.attach(h.agent as never)
    await h.flush()
    await h.admit(1)
    await Promise.all([
      h.runtime.notify(h.agent.id, { kind: 'worker-event', detail: 'worker completed' }),
      h.runtime.notify(h.agent.id, { kind: 'guard-reset', detail: 'guard reset' }),
      h.runtime.notify(h.agent.id, { kind: 'checkpoint', detail: 'checkpoint recorded' }),
      h.fireTimers(),
      h.endTurn(1, { kind: 'completed' }),
    ])
    // A duplicate round-end for the settled attempt is stale and must not start another round.
    await h.endTurn(1, { kind: 'completed' })
    await h.flush()
    const record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RUNNING')
    expect(record.attempt?.round).toBe(2)
    expect(record.attempt?.status).toBe('queued')
    expect(h.agent.messages).toHaveLength(2)
    expect(h.agent.messages.map((message) => message.source.round)).toEqual([1, 2])
  })
})

describe('GoalControllerRuntime tool mediation and verification', () => {
  it('mediates update_goal complete as a verification proposal and never lets the tool commit', async () => {
    const h = createHarness()
    await h.runtime.attach(h.agent as never)
    await h.flush()
    let nextCalled = 0
    const result = await h.runtime.preTool(
      {
        name: 'update_goal',
        agent: h.agent as never,
        arguments: { goal_id: 'goal-1', revision: 1, action: 'complete' },
      } as never,
      async () => {
        nextCalled += 1
        return { kind: 'allow' }
      },
    )
    expect(result.kind).toBe('deny')
    expect(nextCalled).toBe(0)
    expect(h.calls.some((call) => call.op === 'complete')).toBe(false)
    const record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RUNNING')
    expect(record.verification?.source).toBe('model')
  })

  it('accepts a structured owner-only blocker, projects WAITING_USER to the Goal Service, and denies the raw tool call', async () => {
    const h = createHarness()
    await h.runtime.attach(h.agent as never)
    await h.flush()
    const proposal = {
      category: 'login',
      action: 'Sign in to the provider portal and complete MFA',
      ownerOnlyReason: 'Only the owner holds the credentials and MFA device',
      alternativesChecked: ['existing token expired and cannot be refreshed'],
      dependentWork: ['download the protected dataset for the report'],
      evidence: ['provider returned HTTP 401 session expired'],
      independentWorkRemaining: false,
      revision: 1,
    }
    const result = await h.runtime.preTool(
      {
        name: 'update_goal',
        agent: h.agent as never,
        arguments: {
          goal_id: 'goal-1',
          revision: 1,
          action: 'blocked',
          blocked_reason: JSON.stringify(proposal),
        },
      } as never,
      async () => ({ kind: 'allow' }),
    )
    expect(result.kind).toBe('deny')
    expect((result as { reason: string }).reason).toContain('Blocker proposal accepted')
    const record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('WAITING_USER')
    expect(record.blocker?.category).toBe('login')
    expect(h.calls.some((call) => call.op === 'block')).toBe(true)
    expect(h.goal.phase).toBe('blocked')
    expect(h.goal.blockedReason?.code).toBe('owner-action-required')
    expect(h.goal.blockedReason?.message).toContain('Sign in to the provider portal')
    expect(h.goal.blockedReason?.message).toContain('owner holds the credentials and MFA device')

    // No model rounds while waiting, and status reads are side-effect free.
    const before = JSON.stringify(h.runtime.record(h.agent.id))
    const callsBefore = h.calls.length
    const putsBefore = h.putOrder.length
    const timerIdsBefore = [...h.timers.keys()]
    expect(h.runtime.status(h.agent.id)).toMatchObject({
      state: 'WAITING_USER',
      phase: 'blocked',
      requiredOwnerAction: 'Sign in to the provider portal and complete MFA',
    })
    expect(h.calls).toHaveLength(callsBefore)
    expect(h.putOrder).toHaveLength(putsBefore)
    expect([...h.timers.keys()]).toEqual(timerIdsBefore)
    expect(JSON.stringify(h.runtime.record(h.agent.id))).toBe(before)
    expect(h.agent.messages).toHaveLength(1)
  })

  it('rejects unsupported or incomplete blocker proposals with a corrective reason', async () => {
    const h = createHarness()
    await h.runtime.attach(h.agent as never)
    await h.flush()
    const result = await h.runtime.preTool(
      {
        name: 'update_goal',
        agent: h.agent as never,
        arguments: {
          goal_id: 'goal-1',
          revision: 1,
          action: 'blocked',
          blocked_reason: JSON.stringify({
            category: 'uncertainty',
            action: 'help me',
            independentWorkRemaining: true,
          }),
        },
      } as never,
      async () => ({ kind: 'allow' }),
    )
    expect(result.kind).toBe('deny')
    expect((result as { reason: string }).reason).toContain('Blocker proposal rejected')
    expect(h.calls.some((call) => call.op === 'block')).toBe(false)
    expect((h.runtime.record(h.agent.id) as ExecutionRecord).blocker).toBeUndefined()
  })

  it('lets non-terminal update_goal actions and other tools continue through the normal tool path', async () => {
    const h = createHarness()
    await h.runtime.attach(h.agent as never)
    await h.flush()
    let next = 0
    const edit = await h.runtime.preTool(
      {
        name: 'update_goal',
        agent: h.agent as never,
        arguments: { goal_id: 'goal-1', revision: 1, action: 'edit', objective: 'x' },
      } as never,
      async () => {
        next += 1
        return { kind: 'allow' }
      },
    )
    expect(edit).toEqual({ kind: 'allow' })
    const other = await h.runtime.preTool(
      { name: 'bash', agent: h.agent as never, arguments: {} } as never,
      async () => {
        next += 1
        return { kind: 'allow' }
      },
    )
    expect(other).toEqual({ kind: 'allow' })
    expect(next).toBe(2)
  })

  it('treats work_checkpoint done as a verification request, runs the verifier, and completes only when verified', async () => {
    let observed: unknown
    const h = createHarness({
      verify: (input: unknown) => {
        observed = input
        return { verified: false, missing: ['tests pass evidence missing'] }
      },
    })
    await h.runtime.attach(h.agent as never)
    await h.flush()
    await h.admit(1)
    h.runtime.onToolResult(
      {
        name: 'work_checkpoint',
        agent: h.agent as never,
        arguments: { outcome: 'done', verified: ['tests pass'], next: 'complete' },
      } as never,
      { isError: false } as never,
    )
    await h.flush()
    await h.endTurn(1, { kind: 'completed' })
    await h.flush()
    expect(observed).toBeDefined()
    // A rejected verification returns concrete missing criteria as corrective work.
    expect(h.runtime.record(h.agent.id)?.state).not.toBe('COMPLETED')
    expect(h.runtime.record(h.agent.id)?.nextAction).toContain('tests pass evidence missing')
  })

  it('completes after an independent verifier confirms evidence and never starts another round', async () => {
    const h = createHarness({ verify: () => ({ verified: true }) })
    await h.runtime.attach(h.agent as never)
    await h.flush()
    await h.admit(1)
    await h.runtime.preTool(
      {
        name: 'update_goal',
        agent: h.agent as never,
        arguments: { goal_id: 'goal-1', revision: 1, action: 'complete' },
      } as never,
      async () => ({ kind: 'allow' }),
    )
    await h.endTurn(1, { kind: 'completed' })
    await h.flush()
    const record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('COMPLETED')
    expect(h.calls.some((call) => call.op === 'complete')).toBe(true)
    expect(h.goal.phase).toBe('complete')
    expect(h.runtime.status(h.agent.id)).toEqual({
      state: 'COMPLETED',
      phase: 'complete',
      revision: record.revision,
    })
    await h.fireTimers()
    await h.flush()
    expect(h.agent.messages).toHaveLength(1)
  })
})

describe('GoalControllerRuntime recovery and cold discovery', () => {
  it('recovers an admitted attempt from session history and never resubmits it', async () => {
    const store = new MemoryRecordStore()
    const first = createHarness({ store })
    await first.runtime.attach(first.agent as never)
    await first.flush()
    const attempt = (first.runtime.record(first.agent.id) as ExecutionRecord).attempt
    const message = first.agent.messages[0] as FakeAgent['messages'][number]
    const events = first.agent.session.events
    events.push({ type: 'turn/start', seq: events.length, time: T0, data: { turn: 1 } })
    events.push({ type: 'user/message', seq: events.length, time: T0, data: message })
    store.put({
      ...(first.runtime.record(first.agent.id) as ExecutionRecord),
      attempt: {
        ...(attempt as NonNullable<ExecutionRecord['attempt']>),
        status: 'admitted',
        admittedAt: T0,
        turn: 1,
      },
    })
    await first.flush()
    // Crash after admission, before the controller recorded the result: cold runtime sees the admitted attempt.
    const second = createHarness({ store })
    second.agent.session.events.push(...events)
    second.setGoal(createGoal({ roundsStarted: 1 }))
    await second.runtime.attach(second.agent as never)
    await second.flush()
    const recovered = second.runtime.record(second.agent.id) as ExecutionRecord
    expect(recovered.state).toBe('RETRY_WAIT')
    expect(recovered.attempt).toBeUndefined()
    expect(recovered.lastDecision.code).toBe('technical-retry')
    expect(second.agent.messages).toHaveLength(0)
  })

  it('retries an unaccepted intent safely with a single new claim after a crash before admission', async () => {
    const store = new MemoryRecordStore()
    const first = createHarness({ store })
    await first.runtime.attach(first.agent as never)
    await first.flush()
    // Crash before admission left a queued intent and no user/message in the log.
    const second = createHarness({ store })
    await second.runtime.attach(second.agent as never)
    await second.flush()
    const recovered = second.runtime.record(second.agent.id) as ExecutionRecord
    expect(recovered.state).toBe('RUNNING')
    expect(recovered.attempt?.status).toBe('queued')
    expect(second.agent.messages).toHaveLength(1)
    expect(second.agent.messages[0]?.source.round).toBe(1)
  })

  it('reconstructs a durable owner Stop from the session log before admitting work', async () => {
    const store = new MemoryRecordStore()
    const h = createHarness({ store })
    h.setGoal(createGoal({ roundsStarted: 1 }))
    const events = h.agent.session.events
    events.push({
      type: 'goal/change',
      seq: events.length,
      time: T0 - 10,
      data: {
        operation: 'create',
        goal: { id: 'goal-1', revision: 1, phase: 'active', objective: 'x', maxGoalRounds: 10 },
      },
    })
    events.push({ type: 'turn/start', seq: events.length, time: T0, data: { turn: 1 } })
    events.push({
      type: 'user/message',
      seq: events.length,
      time: T0,
      data: {
        id: 'm1',
        role: 'user',
        content: [{ type: 'text', text: 'goal' }],
        source: { kind: 'goal', goalId: 'goal-1', revision: 1, round: 1 },
      },
    })
    events.push({
      type: 'turn/end',
      seq: events.length,
      time: T0 + 5,
      data: { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } },
    })
    await h.runtime.attach(h.agent as never)
    await h.flush()
    const record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('PAUSED')
    expect(h.calls.some((call) => call.op === 'pause')).toBe(true)
    expect(h.agent.messages).toHaveLength(0)
  })

  it('honors a confirmed owner Stop on a migrated legacy-blocked goal without resuming it', async () => {
    const h = createHarness({
      goal: {
        phase: 'blocked',
        revision: 2,
        roundsStarted: 1,
        blockedReason: { code: 'continuity-stopped', message: 'legacy hold' },
      },
    })
    const events = h.agent.session.events
    events.push(
      {
        type: 'goal/change',
        seq: events.length,
        time: T0 - 10,
        data: {
          operation: 'create',
          goal: {
            id: 'goal-1',
            revision: 1,
            phase: 'active',
            objective: 'Reach verified completion',
            maxGoalRounds: 10,
          },
        },
      },
      { type: 'turn/start', seq: events.length, time: T0 - 9, data: { turn: 1 } },
      {
        type: 'user/message',
        seq: events.length,
        time: T0 - 8,
        data: {
          id: 'm1',
          role: 'user',
          content: [{ type: 'text', text: 'goal' }],
          source: { kind: 'goal', goalId: 'goal-1', revision: 1, round: 1 },
        },
      },
      {
        type: 'turn/end',
        seq: events.length,
        time: T0 - 7,
        data: { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } },
      },
      {
        type: 'goal/change',
        seq: events.length,
        time: T0 - 6,
        data: {
          operation: 'block',
          ref: { id: 'goal-1', revision: 2 },
          goal: {
            id: 'goal-1',
            revision: 2,
            phase: 'blocked',
            objective: 'Reach verified completion',
            maxGoalRounds: 10,
            blockedReason: { code: 'continuity-stopped', message: 'legacy hold' },
          },
        },
      },
    )
    await h.runtime.attach(h.agent as never)
    await h.flush()
    const record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('PAUSED')
    expect(h.calls.some((call) => call.op === 'resume')).toBe(false)
    expect(h.agent.messages).toHaveLength(0)
    let nextCalled = 0
    const synthetic = {
      id: 'goal-round-2',
      role: 'user',
      content: [{ type: 'text', text: 'continue' }],
      source: { kind: 'goal', goalId: 'goal-1', revision: 2, round: 2 },
    }
    const decision = await h.runtime.preStep(
      { agent: h.agent as never, messages: [synthetic as never] },
      async () => {
        nextCalled += 1
        return { kind: 'enter', messages: [synthetic as never] }
      },
    )
    expect(decision).toEqual({ kind: 'reject' })
    expect(nextCalled).toBe(0)
  })

  it('retries unavailable session history after a Stop without launching a round', async () => {
    const h = createHarness({ goal: { roundsStarted: 1 } })
    const events = h.agent.session.events
    events.push(
      {
        type: 'goal/change',
        seq: events.length,
        time: T0 - 10,
        data: {
          operation: 'create',
          goal: {
            id: 'goal-1',
            revision: 1,
            phase: 'active',
            objective: 'Reach verified completion',
            maxGoalRounds: 10,
          },
        },
      },
      { type: 'turn/start', seq: events.length, time: T0 - 9, data: { turn: 1 } },
      {
        type: 'user/message',
        seq: events.length,
        time: T0 - 8,
        data: {
          id: 'm1',
          role: 'user',
          content: [{ type: 'text', text: 'goal' }],
          source: { kind: 'goal', goalId: 'goal-1', revision: 1, round: 1 },
        },
      },
      {
        type: 'turn/end',
        seq: events.length,
        time: T0 - 7,
        data: { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } },
      },
    )
    const original = h.agent.session.snapshotEvents
    let failures = 2
    h.agent.session.snapshotEvents = () => {
      if (failures > 0) {
        failures -= 1
        throw new Error('session history unavailable')
      }
      return original()
    }
    await h.runtime.attach(h.agent as never)
    await h.flush()
    expect(h.agent.messages).toHaveLength(0)
    expect(h.runtime.record(h.agent.id)).toBeUndefined()
    expect(h.timers.size).toBeGreaterThan(0)
    h.setNow(T0 + 1001)
    await h.fireTimers()
    await h.flush()
    const record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('PAUSED')
    expect(h.agent.messages).toHaveLength(0)
    let nextCalled = 0
    const synthetic = {
      id: 'goal-round-2',
      role: 'user',
      content: [{ type: 'text', text: 'continue' }],
      source: { kind: 'goal', goalId: 'goal-1', revision: 1, round: 2 },
    }
    const decision = await h.runtime.preStep(
      { agent: h.agent as never, messages: [synthetic as never] },
      async () => {
        nextCalled += 1
        return { kind: 'enter', messages: [synthetic as never] }
      },
    )
    expect(decision).toEqual({ kind: 'reject' })
    expect(nextCalled).toBe(0)
  })

  it('rejects a goal round when session history remains unavailable at pre-step', async () => {
    const h = createHarness({ config: { reconcileIntervalMs: 1000 } })
    const original = h.agent.session.snapshotEvents
    h.agent.session.snapshotEvents = () => {
      throw new Error('session history unavailable')
    }
    await h.runtime.attach(h.agent as never)
    await h.flush()
    expect(h.agent.messages).toHaveLength(0)
    expect(h.runtime.record(h.agent.id)).toBeUndefined()
    let nextCalled = 0
    const synthetic = {
      id: 'queued-goal',
      role: 'user',
      content: [{ type: 'text', text: 'continue' }],
      source: { kind: 'goal', goalId: 'goal-1', revision: 1, round: 1 },
    }
    const decision = await h.runtime.preStep(
      { agent: h.agent as never, messages: [synthetic as never] },
      async () => {
        nextCalled += 1
        return { kind: 'enter', messages: [synthetic as never] }
      },
    )
    expect(decision).toEqual({ kind: 'reject' })
    expect(nextCalled).toBe(0)
    h.agent.session.snapshotEvents = original
  })

  it('does not leak an explicit round limit from a completed goal to a new goal', async () => {
    const h = createHarness({
      goal: { id: 'goal-2' as GoalView['id'], roundsStarted: 4, maxGoalRounds: 10 },
    })
    const events = h.agent.session.events
    events.push(
      {
        type: 'tool/call',
        seq: events.length,
        time: T0 - 10,
        data: {
          callId: 'call-create-g1',
          name: 'create_goal',
          arguments: JSON.stringify({ objective: 'old goal', max_goal_rounds: 4 }),
        },
      },
      {
        type: 'tool/result',
        seq: events.length,
        time: T0 - 9,
        data: { message: { toolCallId: 'call-create-g1', isError: false } },
      },
      {
        type: 'goal/change',
        seq: events.length,
        time: T0 - 8,
        data: {
          operation: 'create',
          goal: { id: 'goal-1', phase: 'active', maxGoalRounds: 4 },
        },
      },
      {
        type: 'goal/change',
        seq: events.length,
        time: T0 - 7,
        data: {
          operation: 'complete',
          goal: { id: 'goal-1', phase: 'complete', maxGoalRounds: 4 },
        },
      },
      {
        type: 'goal/change',
        seq: events.length,
        time: T0 - 6,
        data: {
          operation: 'create',
          goal: { id: 'goal-2', phase: 'active', maxGoalRounds: 10 },
        },
      },
    )
    await h.runtime.attach(h.agent as never)
    await h.flush()
    const record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.explicitRoundLimit).toBeUndefined()
    expect(record.state).toBe('RUNNING')
    expect(h.agent.messages).toHaveLength(1)
    expect(h.agent.messages[0]?.source.round).toBe(5)
  })

  it('does not extend a possibly owner-set limit when create confirmation was interrupted', async () => {
    const h = createHarness({ goal: { roundsStarted: 4, maxGoalRounds: 4 } })
    const events = h.agent.session.events
    events.push(
      {
        type: 'tool/call',
        seq: events.length,
        time: T0 - 10,
        data: {
          callId: 'call-create',
          name: 'create_goal',
          arguments: JSON.stringify({ objective: 'Reach verified completion', max_goal_rounds: 4 }),
        },
      },
      {
        type: 'goal/change',
        seq: events.length,
        time: T0 - 9,
        data: {
          operation: 'create',
          goal: {
            id: 'goal-1',
            revision: 1,
            phase: 'active',
            objective: 'Reach verified completion',
            maxGoalRounds: 4,
          },
        },
      },
      {
        type: 'tool/result',
        seq: events.length,
        time: T0 - 8,
        data: {
          message: {
            toolCallId: 'call-create',
            isError: true,
            id: 'interrupted-tool-result-1',
          },
        },
      },
    )
    await h.runtime.attach(h.agent as never)
    await h.flush()
    const record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('WAITING_USER')
    expect(record.lastDecision.code).toBe('owner-limit-reached')
    expect(h.calls.some((call) => call.op === 'edit')).toBe(false)
    expect(h.agent.messages).toHaveLength(0)
    expect(h.goal.phase).toBe('blocked')
  })

  it('raises the technical round ceiling through Goal Service edit and re-keys the record to the new revision', async () => {
    const store = new MemoryRecordStore()
    const h = createHarness({ store })
    h.setGoal(createGoal({ roundsStarted: 10, maxGoalRounds: 10 }))
    const prior: ExecutionRecord = {
      v: 1,
      sessionId: h.agent.id,
      goalId: 'goal-1',
      revision: 1,
      objective: 'Reach verified completion',
      criteria: ['Reach verified completion'],
      state: 'READY',
      nextDueAt: T0,
      lastDecision: { at: T0, code: 'created', reason: 'test' },
      corrections: [],
      progress: [],
      retryCount: 0,
      repeatedFailureCount: 0,
    }
    await store.put(prior)
    await h.runtime.attach(h.agent as never)
    await h.flush()
    const record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(
      h.calls.some(
        (call) =>
          call.op === 'edit' && (call.request as { maxGoalRounds?: number }).maxGoalRounds === 1010,
      ),
    ).toBe(true)
    expect(record.revision).toBe(2)
    expect(record.state).toBe('RUNNING')
    expect(record.attempt?.revision).toBe(2)
    expect(record.attempt?.round).toBe(11)
  })

  it('discovers and restores a cold unfinished session without an owner message', async () => {
    const h = createHarness()
    const resolved: string[] = []
    const observed: string[] = []
    const newAgent = makeAgent('cold-active')
    let liveAgent: FakeAgent | undefined
    h.runtime = new GoalControllerRuntime(
      {
        agents: {
          get: (id: string) => (liveAgent?.id === id ? (liveAgent as never) : undefined),
          list: () => [],
          withoutInitiator: (task: () => unknown) => task(),
        },
        goals: {
          get: () => createGoal({ id: 'cold-goal' }),
          edit: () => createGoal(),
          pause: () => createGoal(),
          resume: () => createGoal(),
          block: () => createGoal(),
          complete: () => createGoal(),
        } as never,
        sessions: { flush: async () => true },
        logger: { warn: (message: string) => h.warnings.push(message) },
      } as never,
      { ...DEFAULT_CONFIG, retryDelaysMs: [...DEFAULT_CONFIG.retryDelaysMs] },
      {
        store: new MemoryRecordStore(),
        now: () => T0,
        random: () => 0.5,
        nextId: (() => {
          let n = 0
          return () => `cold-${++n}`
        })(),
        setTimer: () => 1,
        clearTimer: () => undefined,
      },
    )
    const count = await h.runtime.discoverUnfinishedSessions({
      sessionController: {
        list: async () => ({
          items: [
            {
              sessionId: 'cold-active',
              running: false,
              agentAvailable: false,
              cwd: '/workspace',
            },
            {
              sessionId: 'cold-complete',
              running: false,
              agentAvailable: false,
              cwd: '/workspace',
            },
            {
              sessionId: 'running-session',
              running: true,
              agentAvailable: true,
              cwd: '/workspace',
            },
            {
              sessionId: 'subagent-session',
              running: false,
              agentAvailable: false,
              cwd: '/workspace',
              origin: 'subagent',
            },
          ],
        }),
        resolveAgent: async (sessionId: string) => {
          resolved.push(sessionId)
          liveAgent = newAgent
          return { agent: newAgent as never }
        },
      },
      sessionQuery: {
        observeSession: async (sessionId: string) => {
          observed.push(sessionId)
          const events =
            sessionId === 'cold-active'
              ? [{ type: 'goal/change', data: { operation: 'create', goal: { phase: 'active' } } }]
              : [
                  {
                    type: 'goal/change',
                    data: { operation: 'create', goal: { phase: 'complete' } },
                  },
                ]
          return { header: {}, events: events as never, [Symbol.dispose]: () => undefined }
        },
      },
    })
    expect(count).toBe(1)
    expect(resolved).toEqual(['cold-active'])
    expect(observed).toEqual(['cold-active', 'cold-complete'])
    await h.flush()
    expect(h.runtime.record('cold-active')).toBeDefined()
  })

  it('exposes a notify service that resumes eligible work once a dependency clears', async () => {
    const h = createHarness({ resolveBlocker: () => 'resolved' })
    await h.runtime.attach(h.agent as never)
    await h.flush()
    await h.admit(1)
    const proposal = {
      category: 'mfa',
      action: 'Complete MFA for the provider session',
      ownerOnlyReason: 'Only the owner owns the MFA device',
      alternativesChecked: ['no authorized alternative exists'],
      dependentWork: ['call the protected API'],
      evidence: ['HTTP 403 mfa_required'],
      independentWorkRemaining: false,
      revision: 1,
    }
    await h.runtime.preTool(
      {
        name: 'update_goal',
        agent: h.agent as never,
        arguments: {
          goal_id: 'goal-1',
          revision: 1,
          action: 'blocked',
          blocked_reason: JSON.stringify(proposal),
        },
      } as never,
      async () => ({ kind: 'allow' }),
    )
    await h.endTurn(1, { kind: 'completed' })
    await h.flush()
    // The model turn cannot commit the blocker while an attempt is live; after the turn ends, submit the blocker again.
    await h.runtime.preTool(
      {
        name: 'update_goal',
        agent: h.agent as never,
        arguments: {
          goal_id: h.goal.id,
          revision: h.goal.revision,
          action: 'blocked',
          blocked_reason: JSON.stringify(proposal),
        },
      } as never,
      async () => ({ kind: 'allow' }),
    )
    await h.flush()
    expect(h.runtime.record(h.agent.id)?.state).toBe('WAITING_USER')
    await h.runtime.notify(h.agent.id, {
      kind: 'dependency-cleared',
      blockerResolved: true,
      evidence: ['owner completed MFA'],
    })
    await h.flush()
    expect(h.calls.some((call) => call.op === 'resume')).toBe(true)
    const record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RUNNING')
    expect(record.blocker).toBeUndefined()
  })
})

describe('goal-controller helpers', () => {
  it('rejects stale duplicate goal messages from marking a replacement attempt admitted', async () => {
    const h = createHarness()
    await h.runtime.attach(h.agent as never)
    await h.flush()
    const first = h.agent.messages[0] as FakeAgent['messages'][number]
    const admitted = await h.runtime.preStep(
      { agent: h.agent as never, messages: [first as never] },
      async () => ({ kind: 'enter', messages: [first as never] }),
    )
    expect(admitted).toMatchObject({ kind: 'enter' })
    // A second event whose source matches the round but whose message id is stale must not admit the attempt.
    const before = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(before.attempt?.status).toBe('queued')
    const forged = { ...first, id: 'stale-message-id' }
    const event = { type: 'user/message', seq: 0, time: T0, data: forged }
    h.runtime.onSessionEvent(h.agent.session as never, event as never)
    await h.flush()
    expect((h.runtime.record(h.agent.id) as ExecutionRecord).attempt?.status).toBe('queued')
  })

  it('replaces a stranded queued attempt when the agent is idle and removes the old inbox message', async () => {
    const h = createHarness()
    await h.runtime.attach(h.agent as never)
    await h.flush()
    const first = (h.runtime.record(h.agent.id) as ExecutionRecord).attempt
    expect(first).toBeDefined()
    expect(h.agent.inbox.nextTurn.map((item) => item.id)).toContain(first?.messageId)
    // The agent became idle without admitting the queued message; a timer reconciliation must re-claim once.
    h.setNow(T0 + 2000)
    await h.fireTimers()
    await h.flush()
    const record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.attempt?.id).not.toBe(first?.id)
    expect(record.attempt?.round).toBe(1)
    expect(h.agent.messages).toHaveLength(2)
    expect(h.agent.inbox.nextTurn.map((item) => item.id)).not.toContain(first?.messageId)
  })

  it('verifies mechanical file and Workflows PASS-record evidence, including digests and traversal guards', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'gc-evidence-'))
    try {
      writeFileSync(join(workspace, 'artifact.txt'), 'verified artifact\n', 'utf8')
      mkdirSync(join(workspace, '.dsh', 'workflows', 'records', 'review'), { recursive: true })
      writeFileSync(
        join(workspace, '.dsh', 'workflows', 'records', 'review', 'pass.json'),
        JSON.stringify({ verdict: 'PASS' }),
        'utf8',
      )
      writeFileSync(
        join(workspace, '.dsh', 'workflows', 'records', 'review', 'fail.json'),
        JSON.stringify({ verdict: 'FAIL' }),
        'utf8',
      )
      const goal: GoalView = createGoal({
        objective: 'Reach verified completion with artifact.txt',
      })
      const criterion = goal.objective
      expect(
        await verifyMechanicalEvidence({
          workspace,
          goal,
          criteria: [criterion],
          evidence: [
            { criterion, evidence: 'artifact', kind: 'file', ref: 'artifact.txt', current: true },
          ],
        }),
      ).toEqual({ verified: true })
      expect(
        await verifyMechanicalEvidence({
          workspace,
          goal,
          criteria: [criterion],
          evidence: [
            {
              criterion,
              evidence: 'workflow review',
              kind: 'workflow',
              ref: '.dsh/workflows/records/review/pass.json',
              current: true,
            },
          ],
        }),
      ).toEqual({ verified: true })
      const failedWorkflow = await verifyMechanicalEvidence({
        workspace,
        goal,
        criteria: [criterion],
        evidence: [
          {
            criterion,
            evidence: 'workflow review',
            kind: 'workflow',
            ref: '.dsh/workflows/records/review/fail.json',
            current: true,
          },
        ],
      })
      expect(failedWorkflow.verified).toBe(false)
      expect(failedWorkflow.missing).toEqual([criterion])
      for (const evidence of [
        [
          {
            criterion,
            evidence: 'missing',
            kind: 'file' as const,
            ref: 'missing.txt',
            current: true,
          },
        ],
        [
          {
            criterion,
            evidence: 'traversal',
            kind: 'file' as const,
            ref: '../outside.txt',
            current: true,
          },
        ],
        [
          {
            criterion,
            evidence: 'wrong digest',
            kind: 'file' as const,
            ref: 'artifact.txt',
            digest: 'deadbeef',
            current: true,
          },
        ],
        [
          {
            criterion,
            evidence: 'stale',
            kind: 'file' as const,
            ref: 'artifact.txt',
            current: true,
            revision: 99,
          },
        ],
        [{ criterion, evidence: 'self claim', kind: 'checkpoint' as const, current: true }],
        [
          {
            criterion,
            evidence: 'outside workflow path',
            kind: 'workflow' as const,
            ref: 'artifact.txt',
            current: true,
          },
        ],
      ]) {
        const result = await verifyMechanicalEvidence({
          workspace,
          goal,
          criteria: [criterion],
          evidence,
        })
        expect(result.verified).toBe(false)
        expect(result.missing).toEqual([criterion])
      }
    } finally {
      rmSync(workspace, { recursive: true, force: true })
    }
  })

  it('completes a goal only after the mechanical verifier accepts a current file artifact', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'gc-artifact-'))
    try {
      writeFileSync(join(workspace, 'done.txt'), 'objective artifact', 'utf8')
      const h = createHarness({ goal: { objective: 'Reach verified completion with done.txt' } })
      h.agent.session.header.cwd = workspace
      await h.runtime.attach(h.agent as never)
      await h.flush()
      await h.admit(1)
      await h.runtime.submitCompletionProposal(h.agent as never, [
        {
          criterion: 'Reach verified completion with done.txt',
          evidence: 'done.txt written',
          kind: 'file',
          ref: 'done.txt',
          current: true,
          revision: 1,
        },
      ])
      await h.endTurn(1, { kind: 'completed' })
      for (
        let attempt = 0;
        attempt < 50 && h.runtime.record(h.agent.id)?.state !== 'COMPLETED';
        attempt += 1
      ) {
        await h.flush()
      }
      const record = h.runtime.record(h.agent.id) as ExecutionRecord
      expect(record.state).toBe('COMPLETED')
      expect(h.calls.some((call) => call.op === 'complete')).toBe(true)
    } finally {
      rmSync(workspace, { recursive: true, force: true })
    }
  })

  it('retries unavailable and malformed verification results before accepting verified completion', async () => {
    const results = [
      { verified: false, unavailable: true, missing: ['quota exhausted'] },
      { verified: false, malformed: true, missing: ['malformed result'] },
      { verified: true },
    ]
    const h = createHarness({ verify: async () => results.shift() })
    await h.runtime.attach(h.agent as never)
    await h.flush()
    await h.admit(1)
    const messageCount = h.agent.messages.length
    await h.runtime.submitCompletionProposal(h.agent as never, [
      {
        criterion: 'Reach verified completion',
        evidence: 'artifact',
        kind: 'file',
        ref: 'done.txt',
        current: true,
        revision: 1,
      },
    ])
    await h.endTurn(1, { kind: 'completed' })
    await h.flush()
    let record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RETRY_WAIT')
    expect(record.verification?.result).toMatchObject({ unavailable: true })
    expect(h.agent.messages).toHaveLength(messageCount)
    for (let retry = 0; retry < 2; retry += 1) {
      h.setNow((record.nextDueAt ?? T0) + 1)
      await h.fireTimers()
      record = h.runtime.record(h.agent.id) as ExecutionRecord
    }
    expect(record.state).toBe('COMPLETED')
    expect(record.verification?.result).toEqual({ verified: true })
    expect(h.agent.messages).toHaveLength(messageCount)
    expect(h.calls.some((call) => call.op === 'complete')).toBe(true)
  })

  it('times out a hanging verifier and retries verification automatically', async () => {
    let calls = 0
    const h = createHarness({
      config: { verificationTimeoutMs: 15 },
      verify: async () => {
        calls += 1
        if (calls === 1) return new Promise(() => undefined)
        return { verified: true }
      },
    })
    await h.runtime.attach(h.agent as never)
    await h.flush()
    await h.admit(1)
    await h.runtime.submitCompletionProposal(h.agent as never, [
      {
        criterion: 'Reach verified completion',
        evidence: 'artifact',
        kind: 'file',
        current: true,
        revision: 1,
      },
    ])
    await h.endTurn(1, { kind: 'completed' })
    await new Promise((resolve) => setTimeout(resolve, 35))
    await h.flush()
    let record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RETRY_WAIT')
    expect(record.verification?.result).toMatchObject({
      unavailable: true,
      missing: ['verifier timeout'],
    })
    h.setNow((record.nextDueAt ?? T0) + 1)
    await h.fireTimers()
    record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('COMPLETED')
    expect(calls).toBe(2)
  })

  it('detects explicit owner round limits only from goal tool calls', () => {
    const events = [
      {
        type: 'tool/call',
        data: {
          callId: 'call-create',
          name: 'create_goal',
          arguments: JSON.stringify({ objective: 'x', max_goal_rounds: 4 }),
        },
      },
      {
        type: 'tool/result',
        data: { message: { toolCallId: 'call-create', isError: false } },
      },
      {
        type: 'goal/change',
        data: { operation: 'create', goal: { id: 'goal-1', phase: 'active' } },
      },
    ] as never
    expect(detectExplicitRoundLimit(events)).toBe(4)
    const raised = [
      ...events,
      {
        type: 'tool/call',
        data: {
          callId: 'call-edit',
          name: 'update_goal',
          arguments: JSON.stringify({
            goal_id: 'goal-1',
            action: 'edit',
            max_goal_rounds: 9,
          }),
        },
      },
      { type: 'tool/result', data: { message: { toolCallId: 'call-edit', isError: false } } },
    ] as never
    expect(detectExplicitRoundLimit(raised)).toBe(4)
    const defaultCreate = [
      {
        type: 'goal/change',
        data: { operation: 'create', goal: { phase: 'active', maxGoalRounds: 5 } },
      },
    ] as never
    expect(detectExplicitRoundLimit(defaultCreate)).toBeUndefined()
    const cleared = [
      ...events,
      { type: 'goal/change', data: { operation: 'clear' } },
      {
        type: 'goal/change',
        data: { operation: 'create', goal: { id: 'goal-2', phase: 'active', maxGoalRounds: 10 } },
      },
    ] as never
    expect(detectExplicitRoundLimit(cleared)).toBeUndefined()
    const interrupted = [
      events[0],
      {
        type: 'goal/change',
        data: { operation: 'create', goal: { id: 'goal-1', phase: 'active', maxGoalRounds: 4 } },
      },
      {
        type: 'tool/result',
        data: {
          message: { toolCallId: 'call-create', isError: true, id: 'interrupted-tool-result-1' },
        },
      },
    ] as never
    expect(detectExplicitRoundLimit(interrupted)).toBe(4)
  })

  it('detects confirmed owner Stop and cold unfinished goals from event history', () => {
    const base = [
      { type: 'turn/start', data: { turn: 1 } },
      { type: 'user/message', data: { source: { kind: 'goal' } } },
    ] as never
    expect(detectOwnerStop(base)).toBe(false)
    expect(
      detectOwnerStop([
        ...base,
        { type: 'turn/end', data: { reason: { kind: 'aborted', reason: { kind: 'user' } } } },
      ] as never),
    ).toBe(true)
    expect(
      detectOwnerStop([
        ...base,
        { type: 'turn/end', data: { reason: { kind: 'aborted', reason: { kind: 'user' } } } },
        { type: 'goal/change', data: { operation: 'resume' } },
      ] as never),
    ).toBe(false)
    expect(
      coldSessionHasUnfinishedGoal([
        { type: 'goal/change', data: { operation: 'create', goal: { phase: 'active' } } },
      ] as never),
    ).toBe(true)
    expect(
      coldSessionHasUnfinishedGoal([
        { type: 'goal/change', data: { operation: 'create', goal: { phase: 'complete' } } },
      ] as never),
    ).toBe(false)
    expect(
      coldSessionHasUnfinishedGoal([
        { type: 'goal/change', data: { operation: 'create', goal: { phase: 'active' } } },
        { type: 'goal/change', data: { operation: 'clear' } },
      ] as never),
    ).toBe(false)
  })

  it('resolves config validation and rejects invalid settings', () => {
    expect(resolveConfig(undefined)).toEqual(DEFAULT_CONFIG)
    expect(Object.isFrozen(resolveConfig({}))).toBe(true)
    expect(() => resolveConfig({ retryDelaysMs: [] })).toThrow(/retryDelaysMs/u)
    expect(() => resolveConfig({ leaseMs: 0 })).toThrow(/leaseMs/u)
    expect(() => resolveConfig({ roundCeilingIncrement: 1.5 })).toThrow(/roundCeilingIncrement/u)
    expect(() => resolveConfig({ verificationTimeoutMs: 0 })).toThrow(/verificationTimeoutMs/u)
    expect(() => resolveConfig({ enabled: true, reconcileIntervalMs: -1 })).toThrow(
      /reconcileIntervalMs/u,
    )
  })

  it('exposes progress and attempt inspection helpers', () => {
    const h = createHarness()
    h.agent.session.events.push(
      {
        type: 'user/message',
        seq: 0,
        time: T0,
        data: {
          id: 'm1',
          role: 'user',
          content: [{ type: 'text', text: 'goal' }],
          source: { kind: 'goal', goalId: 'g', revision: 1, round: 1 },
        },
      },
      { type: 'tool/call', seq: 1, time: T0 + 1, data: { name: 'read' } },
      {
        type: 'tool/result',
        seq: 2,
        time: T0 + 2,
        data: { message: { isError: false, content: [{ type: 'text', text: 'ok' }] } },
      },
      {
        type: 'assistant/message',
        seq: 3,
        time: T0 + 3,
        data: { message: { content: [{ type: 'text', text: 'investigated the issue' }] } },
      },
    )
    const attempt = {
      id: 'a1',
      messageId: 'other',
      goalId: 'g',
      revision: 1,
      round: 1,
      claimedAt: T0,
      leaseExpiresAt: T0 + 100,
      status: 'queued' as const,
    }
    const record: ExecutionRecord = {
      v: 1,
      sessionId: 'session-1',
      goalId: 'g',
      revision: 1,
      objective: 'x',
      criteria: ['x'],
      state: 'RUNNING',
      attempt,
      lastDecision: { at: T0, code: 'x', reason: 'x' },
      corrections: [],
      progress: [],
      retryCount: 0,
      repeatedFailureCount: 0,
    }
    expect(inspectAttempt(h.agent as never, record)).toEqual({ state: 'not-admitted' })
    h.agent.status = 'running'
    expect(
      inspectAttempt(h.agent as never, {
        ...record,
        attempt: { ...attempt, messageId: 'm1' },
      })?.state,
    ).toBe('admitted')
    expect(inspectProgress(h.agent as never, 0).join(' ')).toContain('investigated the issue')
  })
})
