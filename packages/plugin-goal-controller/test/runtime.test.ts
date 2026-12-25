import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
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
  EVALUATOR_TOOLS,
  type ExecutionRecord,
  GoalControllerRuntime,
  inspectAttempt,
  inspectProgress,
  installEvaluatorScope,
  installGoalStatusExtension,
  MemoryRecordStore,
  type RecordStore,
  type ResolvedConfig,
  resolveConfig,
  verifyMechanicalEvidence,
} from '../lib/index.js'
import { createGoalEvaluatorServices } from '../lib/services.js'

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
    blockerCheck?: (input: unknown) => unknown
    independentWorkCheck?: (input: unknown) => unknown
    failEdit?: number
    failEditAt?: number
    failResume?: number
    strictTransitions?: boolean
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
  let editFailuresRemaining = options.failEdit ?? 0
  let editCalls = 0
  let resumeFailuresRemaining = options.failResume ?? 0
  const goals = {
    get: (candidate: FakeAgent) => (candidate === agent ? goal : undefined),
    edit: (
      _agent: FakeAgent,
      _ref: unknown,
      request: { maxGoalRounds?: number; objective?: string },
    ) => {
      calls.push({ op: 'edit', request })
      editCalls += 1
      if (editFailuresRemaining > 0) {
        editFailuresRemaining -= 1
        throw new Error('temporary goal edit failure')
      }
      if (options.failEditAt === editCalls) {
        editFailuresRemaining = 0
        throw new Error('temporary goal edit failure at requested call')
      }
      return update({
        ...(request.maxGoalRounds === undefined ? {} : { maxGoalRounds: request.maxGoalRounds }),
        ...(request.objective === undefined ? {} : { objective: request.objective }),
      })
    },
    pause: (_agent: FakeAgent, _ref: unknown) => {
      calls.push({ op: 'pause' })
      if (options.strictTransitions === true && goal?.phase !== 'active') {
        throw new Error('goal pause requires an active goal')
      }
      return update({ phase: 'paused' })
    },
    resume: (_agent: FakeAgent, _ref: unknown) => {
      calls.push({ op: 'resume' })
      if (resumeFailuresRemaining > 0) {
        resumeFailuresRemaining -= 1
        throw new Error('temporary goal resume failure')
      }
      if (options.strictTransitions === true) {
        if (goal === undefined || goal.phase === 'complete')
          throw new Error('goal resume requires a resumable goal')
        if (goal.roundsStarted >= goal.maxGoalRounds)
          throw new Error('goal resume refused: exhausted maxGoalRounds')
      }
      return update({ phase: 'active' })
    },
    block: (_agent: FakeAgent, _ref: unknown, reason: { code: string; message: string }) => {
      calls.push({ op: 'block', request: reason })
      if (options.strictTransitions === true && goal?.phase !== 'active') {
        throw new Error('goal block requires an active goal')
      }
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
      ...(options.blockerCheck === undefined
        ? {}
        : { blockerCheck: options.blockerCheck as never }),
      ...(options.independentWorkCheck === undefined
        ? {}
        : { independentWorkCheck: options.independentWorkCheck as never }),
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
  const fireTimers = async (): Promise<number> => {
    let fired = 0
    for (const [id, timer] of [...timers.entries()]) {
      if (timer.at <= clock()) {
        timers.delete(id)
        fired += 1
        timer.callback()
      }
    }
    await flush()
    return fired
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
    h.setNow(T0 + 1000)
    let timerFired = 0
    await Promise.all([
      h.runtime.notify(h.agent.id, { kind: 'worker-event', detail: 'worker completed' }),
      h.runtime.notify(h.agent.id, { kind: 'guard-reset', detail: 'guard reset' }),
      h.runtime.notify(h.agent.id, { kind: 'checkpoint', detail: 'checkpoint recorded' }),
      h.fireTimers().then((count) => {
        timerFired = count
      }),
      h.endTurn(1, { kind: 'completed' }),
    ])
    expect(timerFired).toBeGreaterThan(0)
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
    const h = createHarness({ blockerCheck: () => ({ ok: true }) })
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

  it('does not accept a non-mechanical assessment criterion through the mechanical fallback', async () => {
    const criterion = 'The prepared release text is understandable to a new operator'
    const h = createHarness({ goal: { objective: criterion } })
    await h.runtime.attach(h.agent as never)
    await h.flush()
    await h.admit(1)
    await h.runtime.submitCompletionProposal(h.agent as never, [
      {
        criterion,
        evidence: 'The author says the released text is understandable',
        kind: 'assessment',
        current: true,
        revision: 1,
      },
    ])
    await h.endTurn(1, { kind: 'completed' })
    await h.flush()
    const record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).not.toBe('COMPLETED')
    expect(record.corrections.some((entry) => entry.includes('Unmet completion criterion'))).toBe(
      true,
    )
    expect(h.calls.some((call) => call.op === 'complete')).toBe(false)
  })

  it('uses an independent assessment refusal as corrective work and completes after recovery', async () => {
    const criterion = 'The prepared release text is understandable to a new operator'
    const seen: Array<{ evidence: readonly { kind: string }[] }> = []
    let calls = 0
    const h = createHarness({
      goal: { objective: criterion },
      verify: async (input: unknown) => {
        calls += 1
        seen.push(input as { evidence: readonly { kind: string }[] })
        return calls === 1
          ? {
              verified: false,
              missing: ['The opening paragraph still uses unexplained jargon'],
            }
          : { verified: true }
      },
    })
    await h.runtime.attach(h.agent as never)
    await h.flush()
    await h.admit(1)
    const evidence = {
      criterion,
      evidence: 'Independent assessment against the accepted objective',
      kind: 'assessment' as const,
      current: true,
      revision: 1,
    }
    await h.runtime.submitCompletionProposal(h.agent as never, [evidence])
    await h.endTurn(1, { kind: 'completed' })
    await h.flush()
    let record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).not.toBe('COMPLETED')
    expect(record.nextAction).toContain('unexplained jargon')
    expect(h.agent.messages).toHaveLength(2)
    await h.admit(2)
    await h.runtime.submitCompletionProposal(h.agent as never, [
      { ...evidence, evidence: 'Reassessment after removing unexplained jargon' },
    ])
    await h.endTurn(2, { kind: 'completed' })
    for (let attempt = 0; attempt < 50 && record.state !== 'COMPLETED'; attempt += 1) {
      await h.flush()
      record = h.runtime.record(h.agent.id) as ExecutionRecord
    }
    expect(calls).toBe(2)
    expect(seen[0]?.evidence[0]?.kind).toBe('assessment')
    expect(record.state).toBe('COMPLETED')
    expect(h.calls.some((call) => call.op === 'complete')).toBe(true)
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
    expect(h.goal.phase).toBe('paused')
    expect(h.calls.some((call) => call.op === 'pause')).toBe(true)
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
    let resolution: 'unresolved' | 'resolved' = 'unresolved'
    const h = createHarness({
      resolveBlocker: () => resolution,
      blockerCheck: () => ({ ok: true }),
    })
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
    resolution = 'resolved'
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

  it('rechecks only the current dependency for unbound notices and ignores stale bound proofs', async () => {
    const resolvedInputs: Array<{ blocker: { action: string } }> = []
    let resolution: 'resolved' | 'unresolved' = 'unresolved'
    const h = createHarness({
      resolveBlocker: (input: unknown) => {
        resolvedInputs.push(input as { blocker: { action: string } })
        return resolution
      },
      blockerCheck: () => ({ ok: true }),
    })
    await h.runtime.attach(h.agent as never)
    await h.flush()
    await h.admit(1)
    const proposal = {
      category: 'mfa',
      action: 'Approve the current goal MFA prompt',
      ownerOnlyReason: 'Only the owner holds the MFA device for this account',
      alternativesChecked: ['no authorized alternative exists'],
      dependentWork: ['publish the protected report'],
      evidence: ['HTTP 403 mfa_required'],
      independentWorkRemaining: false,
      revision: 1,
    }
    const blockedCall = {
      name: 'update_goal',
      agent: h.agent as never,
      arguments: {
        goal_id: h.goal.id,
        revision: h.goal.revision,
        action: 'blocked',
        blocked_reason: JSON.stringify(proposal),
      },
    } as never
    await h.runtime.preTool(blockedCall, async () => ({ kind: 'allow' }))
    await h.endTurn(1, { kind: 'completed' })
    await h.flush()
    await h.runtime.preTool(blockedCall, async () => ({ kind: 'allow' }))
    await h.flush()
    expect(h.runtime.record(h.agent.id)?.state).toBe('WAITING_USER')
    await h.runtime.notify(h.agent.id, {
      kind: 'dependency-cleared',
      blockerResolved: true,
      evidence: ['owner completed a different goal dependency'],
    })
    await h.flush()
    expect(resolvedInputs.at(-1)?.blocker.action).toBe(proposal.action)
    expect(h.runtime.record(h.agent.id)?.state).toBe('WAITING_USER')
    expect(h.runtime.record(h.agent.id)?.blocker?.action).toBe(proposal.action)
    expect(h.calls.some((call) => call.op === 'resume')).toBe(false)

    resolution = 'resolved'
    const before = resolvedInputs.length
    await h.runtime.notify(h.agent.id, {
      kind: 'dependency-cleared',
      goalId: 'goal-cleared-A',
      revision: 9,
      dependency: { category: 'payment', action: 'Top up the cleared goal invoice' },
      blockerResolved: true,
      evidence: ['late proof for cleared goal A'],
    })
    await h.flush()
    expect(resolvedInputs).toHaveLength(before)
    expect(h.runtime.record(h.agent.id)?.state).toBe('WAITING_USER')
    expect(h.calls.some((call) => call.op === 'resume')).toBe(false)

    await h.runtime.notify(h.agent.id, {
      kind: 'dependency-cleared',
      goalId: h.goal.id,
      revision: h.goal.revision,
      dependency: { category: 'mfa', action: proposal.action },
      blockerResolved: true,
      evidence: ['owner completed the current MFA prompt'],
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

  it('verifies mechanical file and current Workflows evidence bound to change, scope, criterion, and tree', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'gc-evidence-'))
    const git = (...args: string[]): string => {
      const result = spawnSync('git', args, { cwd: workspace, encoding: 'utf8' })
      expect(result.status, result.stderr).toBe(0)
      return result.stdout.trim()
    }
    try {
      writeFileSync(join(workspace, 'artifact.txt'), 'verified artifact\n', 'utf8')
      writeFileSync(join(workspace, 'README.md'), '# Architecture\n', 'utf8')
      writeFileSync(join(workspace, 'task-review.md'), '# local notes\n', 'utf8')
      writeFileSync(join(workspace, 'spec-review.md'), '# local notes\n', 'utf8')
      writeFileSync(join(workspace, '.gitignore'), '.dsh/\nopenspec/\n', 'utf8')
      git('init')
      git('config', 'user.email', 'goal-test@example.invalid')
      git('config', 'user.name', 'Goal Test')
      git('add', '.gitignore', 'artifact.txt', 'README.md', 'task-review.md', 'spec-review.md')
      git('commit', '-m', 'fixture')
      const tree = git('rev-parse', 'HEAD^{tree}')
      expect(tree).toMatch(/^[0-9a-f]{40}$/u)
      const digestParts = (parts: readonly string[]): string => {
        const hash = createHash('sha256')
        for (const part of parts) {
          hash.update(part)
          hash.update('\0')
        }
        return hash.digest('hex')
      }
      for (const [change, proposal] of [
        ['alpha', 'alpha proposal\n'],
        ['beta', 'beta proposal\n'],
      ] as const) {
        mkdirSync(join(workspace, 'openspec', 'changes', change), { recursive: true })
        writeFileSync(
          join(workspace, 'openspec', 'changes', change, 'proposal.md'),
          proposal,
          'utf8',
        )
      }
      const specDigest = (change: string): string =>
        digestParts(['change-artifacts-v1', 'proposal.md', `${change} proposal\n`])
      const taskId = '0123456789abcdef'
      const workflowRecord = (overrides: Record<string, unknown> = {}) => ({
        definition: 'task-review',
        rule: 'task-review',
        change: 'alpha',
        phase: 'task',
        scope: 'task',
        taskId,
        taskIds: [taskId],
        reviewedRevision: tree,
        reviewedTree: tree,
        digest: digestParts(['task-review-snapshot-v2', tree, specDigest('alpha')]),
        worktreeDigest: 'b'.repeat(64),
        verdict: 'PASS',
        findings: [],
        target: { provider: 'codex', model: 'gpt', reasoningEffort: 'xhigh' },
        time: '2026-12-25T00:00:00.000Z',
        ...overrides,
      })
      const recordFor = (overrides: Record<string, unknown> = {}) => {
        const record = workflowRecord(overrides)
        const change = typeof record.change === 'string' ? record.change : 'alpha'
        if (overrides.digest === undefined) {
          record.digest =
            record.rule === 'spec-review'
              ? specDigest(change)
              : digestParts([
                  'task-review-snapshot-v2',
                  typeof record.reviewedTree === 'string' ? record.reviewedTree : tree,
                  specDigest(change),
                ])
        }
        if (record.rule === 'spec-review' && overrides.reviewedRevision === undefined) {
          record.reviewedRevision = specDigest(change)
        }
        return record
      }
      const alphaRecord = `.dsh/workflows/records/task-review/alpha/tasks/${taskId}.json`
      const betaRecord = `.dsh/workflows/records/task-review/beta/tasks/${taskId}.json`
      const bareRecord = '.dsh/workflows/records/review/pass.json'
      const incompleteRecord =
        '.dsh/workflows/records/task-review/alpha/tasks/fedcba0987654321.json'
      const wrongTreeId = '1111111111111111'
      const wrongTreeRecord = `.dsh/workflows/records/task-review/alpha/tasks/${wrongTreeId}.json`
      const failRecord = `.dsh/workflows/records/task-review/alpha/tasks/2222222222222222.json`
      const p1Record = `.dsh/workflows/records/task-review/alpha/tasks/3333333333333333.json`
      const p0Record = `.dsh/workflows/records/task-review/alpha/tasks/4444444444444444.json`
      const conformanceP1Record =
        '.dsh/workflows/records/task-review/alpha/tasks/5555555555555555.json'
      const secondTaskRecord =
        '.dsh/workflows/records/task-review/alpha/tasks/7777777777777777.json'
      for (const file of [
        alphaRecord,
        betaRecord,
        bareRecord,
        incompleteRecord,
        wrongTreeRecord,
        failRecord,
        p1Record,
        p0Record,
        conformanceP1Record,
        secondTaskRecord,
      ]) {
        mkdirSync(join(workspace, file, '..'), { recursive: true })
      }
      writeFileSync(join(workspace, alphaRecord), JSON.stringify(recordFor()), 'utf8')
      writeFileSync(
        join(workspace, betaRecord),
        JSON.stringify(recordFor({ change: 'beta' })),
        'utf8',
      )
      writeFileSync(join(workspace, bareRecord), JSON.stringify({ verdict: 'PASS' }), 'utf8')
      writeFileSync(
        join(workspace, incompleteRecord),
        JSON.stringify(
          recordFor({
            taskId: 'fedcba0987654321',
            taskIds: ['fedcba0987654321'],
            reviewedTree: undefined,
            reviewedRevision: undefined,
          }),
        ),
        'utf8',
      )
      writeFileSync(
        join(workspace, wrongTreeRecord),
        JSON.stringify(
          recordFor({
            taskId: wrongTreeId,
            taskIds: [wrongTreeId],
            reviewedTree: 'c'.repeat(40),
            reviewedRevision: 'c'.repeat(40),
          }),
        ),
        'utf8',
      )
      writeFileSync(
        join(workspace, failRecord),
        JSON.stringify(
          recordFor({
            taskId: '2222222222222222',
            taskIds: ['2222222222222222'],
            verdict: 'FAIL',
            findings: [{ severity: 'P1' }],
          }),
        ),
        'utf8',
      )
      writeFileSync(
        join(workspace, p1Record),
        JSON.stringify(
          recordFor({
            taskId: '3333333333333333',
            taskIds: ['3333333333333333'],
            findings: [{ severity: 'P1', class: 'other', title: 'minor observation' }],
          }),
        ),
        'utf8',
      )
      writeFileSync(
        join(workspace, p0Record),
        JSON.stringify(
          recordFor({
            taskId: '4444444444444444',
            taskIds: ['4444444444444444'],
            findings: [{ severity: 'P0', class: 'other', title: 'blocking finding' }],
          }),
        ),
        'utf8',
      )
      writeFileSync(
        join(workspace, conformanceP1Record),
        JSON.stringify(
          recordFor({
            taskId: '5555555555555555',
            taskIds: ['5555555555555555'],
            findings: [{ severity: 'P1', class: 'spec-conformance', title: 'conformance gap' }],
          }),
        ),
        'utf8',
      )
      writeFileSync(
        join(workspace, secondTaskRecord),
        JSON.stringify(recordFor({ taskId: '7777777777777777', taskIds: ['7777777777777777'] })),
        'utf8',
      )
      const specRecordPath = '.dsh/workflows/records/spec-review/alpha/spec.json'
      mkdirSync(join(workspace, specRecordPath, '..'), { recursive: true })
      writeFileSync(
        join(workspace, specRecordPath),
        JSON.stringify(
          recordFor({
            definition: 'spec-review',
            rule: 'spec-review',
            phase: 'spec',
            scope: 'whole',
            taskId: undefined,
            taskIds: undefined,
            reviewedTree: undefined,
            reviewedRevision: specDigest('alpha'),
            digest: specDigest('alpha'),
          }),
        ),
        'utf8',
      )
      const sectionA = 'aaaaaaaaaaaaaaaa'
      const sectionB = 'bbbbbbbbbbbbbbbb'
      const sectionRecordId = 'efaae6536926e379'
      const sectionTitle = '2. Test section'
      const sectionTasks = [
        { id: sectionB, number: '2.2', text: 'Second task' },
        { id: sectionA, number: '2.1', text: 'First task' },
      ]
      const sortedSectionTasks = [...sectionTasks].sort((left, right) => {
        const leftKey = `${left.id}\u0000${left.number}`
        const rightKey = `${right.id}\u0000${right.number}`
        return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0
      })
      const sectionDigest = digestParts([
        'section-review-v2',
        '2',
        sectionTitle,
        ...sortedSectionTasks.flatMap((task) => [task.id, task.number, task.text]),
        specDigest('alpha'),
        tree,
      ])
      const sectionWorktreeDigest = digestParts(['section-review-snapshot-v1', tree])
      const sectionRecordPath = `.dsh/workflows/records/task-review/alpha/tasks/${sectionRecordId}.json`
      mkdirSync(join(workspace, sectionRecordPath, '..'), { recursive: true })
      const sectionRecordValue = recordFor({
        scope: 'task',
        taskId: sectionRecordId,
        taskIds: [sectionA, sectionB],
        section: '2',
        sectionTitle,
        reviewedTasks: sectionTasks,
        reviewedTree: tree,
        reviewedRevision: tree,
        digest: sectionDigest,
        worktreeDigest: sectionWorktreeDigest,
      })
      writeFileSync(join(workspace, sectionRecordPath), JSON.stringify(sectionRecordValue), 'utf8')
      const sectionPortable = (task: string) => `openspec/changes/alpha/reviews/${task}.json`
      mkdirSync(join(workspace, 'openspec', 'changes', 'alpha', 'reviews'), { recursive: true })
      for (const task of [sectionA, sectionB]) {
        writeFileSync(
          join(workspace, sectionPortable(task)),
          JSON.stringify({
            rule: 'task-review',
            change: 'alpha',
            scope: 'task',
            taskId: task,
            digest: sectionDigest,
            worktreeDigest: sectionWorktreeDigest,
            verdict: 'PASS',
            findings: [],
            target: sectionRecordValue.target,
            time: sectionRecordValue.time,
          }),
          'utf8',
        )
      }
      const portableAlpha = `openspec/changes/alpha/reviews/${taskId}.json`
      const portableBeta = `openspec/changes/beta/reviews/${taskId}.json`
      mkdirSync(join(workspace, 'openspec', 'changes', 'alpha', 'reviews'), { recursive: true })
      mkdirSync(join(workspace, 'openspec', 'changes', 'beta', 'reviews'), { recursive: true })
      const alphaLocal = recordFor()
      const betaLocal = recordFor({ change: 'beta' })
      const portable = {
        rule: 'task-review',
        change: 'alpha',
        scope: 'task',
        taskId,
        digest: alphaLocal.digest,
        worktreeDigest: alphaLocal.worktreeDigest,
        verdict: 'PASS',
        findings: [],
        target: alphaLocal.target,
        time: alphaLocal.time,
      }
      writeFileSync(join(workspace, portableAlpha), JSON.stringify(portable), 'utf8')
      writeFileSync(
        join(workspace, portableBeta),
        JSON.stringify({ ...portable, change: 'beta', digest: betaLocal.digest }),
        'utf8',
      )
      const goal: GoalView = createGoal({
        objective: 'Run task-review for alpha with artifact.txt',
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
      ).toMatchObject({ verified: false, missing: [criterion], mechanicalGaps: [criterion] })
      const simpleFileGoal = createGoal({ objective: 'Create artifact.txt' })
      expect(
        await verifyMechanicalEvidence({
          workspace,
          goal: simpleFileGoal,
          criteria: [simpleFileGoal.objective],
          evidence: [
            {
              criterion: simpleFileGoal.objective,
              evidence: 'artifact',
              kind: 'file',
              ref: 'artifact.txt',
              current: true,
            },
          ],
        }),
      ).toEqual({ verified: true })
      for (const ref of [alphaRecord, portableAlpha, p1Record]) {
        expect(
          await verifyMechanicalEvidence({
            workspace,
            goal,
            criteria: [criterion],
            evidence: [
              {
                criterion,
                evidence: 'current task-review PASS for alpha',
                kind: 'workflow',
                ref,
                current: true,
              },
            ],
          }),
        ).toEqual({ verified: true })
      }
      const specCriterion = 'Run spec-review for alpha'
      expect(
        await verifyMechanicalEvidence({
          workspace,
          goal: createGoal({ objective: specCriterion }),
          criteria: [specCriterion],
          evidence: [
            {
              criterion: specCriterion,
              evidence: 'current spec review PASS for alpha',
              kind: 'workflow',
              ref: specRecordPath,
              current: true,
            },
          ],
        }),
      ).toEqual({ verified: true })
      const sectionCriterion = 'Run task-review for alpha'
      expect(
        await verifyMechanicalEvidence({
          workspace,
          goal: createGoal({ objective: sectionCriterion }),
          criteria: [sectionCriterion],
          evidence: [
            {
              criterion: sectionCriterion,
              evidence: 'current section task-review PASS for alpha',
              kind: 'workflow',
              ref: sectionRecordPath,
              current: true,
            },
          ],
        }),
      ).toEqual({ verified: true })
      const sectionTaskCriterion = `Run task-review for alpha task ${sectionA}`
      expect(
        await verifyMechanicalEvidence({
          workspace,
          goal: createGoal({ objective: sectionTaskCriterion }),
          criteria: [sectionTaskCriterion],
          evidence: [
            {
              criterion: sectionTaskCriterion,
              evidence: 'portable section approval for the covered task',
              kind: 'workflow',
              ref: sectionPortable(sectionA),
              current: true,
            },
          ],
        }),
      ).toEqual({ verified: true })
      for (const [criterionText, refs] of [
        ['Run task-review for alpha and beta task 7777777777777777', [alphaRecord, betaRecord]],
        ['Run task-review task fedcba0987654321 for alpha and beta', [alphaRecord, betaRecord]],
        ['Verify that integration-review for alpha passed', [alphaRecord]],
      ] as const) {
        const failed = await verifyMechanicalEvidence({
          workspace,
          goal: createGoal({ objective: criterionText }),
          criteria: [criterionText],
          evidence: refs.map((ref) => ({
            criterion: criterionText,
            evidence: 'claim without the requested review coverage',
            kind: 'workflow' as const,
            ref,
            current: true,
          })),
        })
        expect(failed.verified, criterionText).toBe(false)
        expect(failed.mechanicalGaps, criterionText).toEqual([criterionText])
      }
      const multiTaskCriterion =
        'Run task-review for alpha tasks 0123456789abcdef and 7777777777777777'
      const multiTaskGoal = createGoal({ objective: multiTaskCriterion })
      const oneTask = await verifyMechanicalEvidence({
        workspace,
        goal: multiTaskGoal,
        criteria: [multiTaskCriterion],
        evidence: [
          {
            criterion: multiTaskCriterion,
            evidence: 'first task review PASS',
            kind: 'workflow',
            ref: alphaRecord,
            current: true,
          },
        ],
      })
      expect(oneTask.verified).toBe(false)
      expect(oneTask.missing).toEqual([multiTaskCriterion])
      expect(oneTask.mechanicalGaps).toEqual([multiTaskCriterion])
      const allTasks = await verifyMechanicalEvidence({
        workspace,
        goal: multiTaskGoal,
        criteria: [multiTaskCriterion],
        evidence: [
          {
            criterion: multiTaskCriterion,
            evidence: 'first task review PASS',
            kind: 'workflow',
            ref: alphaRecord,
            current: true,
          },
          {
            criterion: multiTaskCriterion,
            evidence: 'first task review PASS',
            kind: 'workflow',
            ref: secondTaskRecord,
            current: true,
          },
        ],
      })
      expect(allTasks).toEqual({ verified: true })
      const prefixGoal = createGoal({
        objective: 'Run task-review for alpha-docs with artifact.txt',
      })
      const prefixResult = await verifyMechanicalEvidence({
        workspace,
        goal: prefixGoal,
        criteria: [prefixGoal.objective],
        evidence: [
          {
            criterion: prefixGoal.objective,
            evidence: 'workflow review evidence',
            kind: 'workflow',
            ref: alphaRecord,
            current: true,
          },
        ],
      })
      expect(prefixResult.verified).toBe(false)
      expect(prefixResult.mechanicalGaps).toEqual([prefixGoal.objective])
      const periodGoal = createGoal({ objective: 'Run task-review for alpha.' })
      expect(
        await verifyMechanicalEvidence({
          workspace,
          goal: periodGoal,
          criteria: [periodGoal.objective],
          evidence: [
            {
              criterion: periodGoal.objective,
              evidence: 'workflow review evidence',
              kind: 'workflow',
              ref: alphaRecord,
              current: true,
            },
          ],
        }),
      ).toEqual({ verified: true })
      const referenceGoal = createGoal({
        objective: 'Run task-review for alpha-docs using alpha as the reference',
      })
      const referenceResult = await verifyMechanicalEvidence({
        workspace,
        goal: referenceGoal,
        criteria: [referenceGoal.objective],
        evidence: [
          {
            criterion: referenceGoal.objective,
            evidence: 'workflow review evidence',
            kind: 'workflow',
            ref: alphaRecord,
            current: true,
          },
        ],
      })
      expect(referenceResult.verified).toBe(false)
      expect(referenceResult.mechanicalGaps).toEqual([referenceGoal.objective])
      const twoRuleCriterion = 'Run task-review and integration-review for alpha'
      const twoRuleGoal = createGoal({ objective: twoRuleCriterion })
      const oneRuleResult = await verifyMechanicalEvidence({
        workspace,
        goal: twoRuleGoal,
        criteria: [twoRuleCriterion],
        evidence: [
          {
            criterion: twoRuleCriterion,
            evidence: 'task review only',
            kind: 'workflow',
            ref: alphaRecord,
            current: true,
          },
        ],
      })
      expect(oneRuleResult.verified).toBe(false)
      expect(oneRuleResult.mechanicalGaps).toEqual([twoRuleCriterion])
      const descriptiveGoal = createGoal({ objective: 'Explain the task-review process' })
      expect(
        await verifyMechanicalEvidence({
          workspace,
          goal: descriptiveGoal,
          criteria: [descriptiveGoal.objective],
          evidence: [
            {
              criterion: descriptiveGoal.objective,
              evidence: 'assessment explains the process',
              kind: 'assessment',
              current: true,
            },
          ],
        }),
      ).toMatchObject({ verified: false, semanticNeeded: [descriptiveGoal.objective] })
      writeFileSync(join(workspace, 'README.md'), '# Architecture\n', 'utf8')
      const digestCriterion = 'Explain the architecture in README.md'
      const digestGoal = createGoal({ objective: digestCriterion })
      const digestResult = await verifyMechanicalEvidence({
        workspace,
        goal: digestGoal,
        criteria: [digestCriterion],
        evidence: [
          {
            criterion: digestCriterion,
            evidence: 'mismatched file digest',
            kind: 'file',
            ref: 'README.md',
            digest: '0'.repeat(64),
            current: true,
          },
          {
            criterion: digestCriterion,
            evidence: 'assessment claims explanation',
            kind: 'assessment',
            current: true,
          },
        ],
      })
      expect(digestResult.verified).toBe(false)
      expect(digestResult.mechanicalGaps).toEqual([digestCriterion])
      for (const filename of ['task-review.md', 'spec-review.md']) {
        writeFileSync(join(workspace, filename), '# local notes\n', 'utf8')
        const fileGoal = createGoal({ objective: `Create ${filename}` })
        expect(
          await verifyMechanicalEvidence({
            workspace,
            goal: fileGoal,
            criteria: [fileGoal.objective],
            evidence: [
              {
                criterion: fileGoal.objective,
                evidence: 'current non-empty local file',
                kind: 'file',
                ref: filename,
                current: true,
              },
            ],
          }),
        ).toEqual({ verified: true })
      }
      for (const ref of [
        betaRecord,
        portableBeta,
        bareRecord,
        incompleteRecord,
        wrongTreeRecord,
        failRecord,
        p0Record,
        conformanceP1Record,
      ]) {
        const result = await verifyMechanicalEvidence({
          workspace,
          goal,
          criteria: [criterion],
          evidence: [
            {
              criterion,
              evidence: 'workflow review evidence',
              kind: 'workflow',
              ref,
              current: true,
            },
          ],
        })
        expect(result.verified, ref).toBe(false)
        expect(result.missing, ref).toEqual([criterion])
      }
      const unboundCriterion: GoalView = createGoal({
        objective: 'Run the acceptance tests for alpha and publish alpha',
      })
      const onlyReview = await verifyMechanicalEvidence({
        workspace,
        goal: unboundCriterion,
        criteria: ['Run task-review for alpha', 'publish alpha'],
        evidence: [
          {
            criterion: 'Run task-review for alpha',
            evidence: 'current task-review PASS for alpha',
            kind: 'workflow',
            ref: alphaRecord,
            current: true,
          },
        ],
      })
      expect(onlyReview.verified).toBe(false)
      expect(onlyReview.missing).toEqual(['publish alpha'])
      for (const criterionText of [
        'Run the acceptance tests for alpha',
        'Run task-review for beta with artifact.txt',
      ]) {
        const result = await verifyMechanicalEvidence({
          workspace,
          goal: createGoal({ objective: criterionText }),
          criteria: [criterionText],
          evidence: [
            {
              criterion: criterionText,
              evidence: 'workflow review evidence',
              kind: 'workflow',
              ref: alphaRecord,
              current: true,
            },
          ],
        })
        expect(result.verified, criterionText).toBe(false)
      }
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
      const h = createHarness({ goal: { objective: 'Create done.txt' } })
      h.agent.session.header.cwd = workspace
      await h.runtime.attach(h.agent as never)
      await h.flush()
      await h.admit(1)
      await h.runtime.submitCompletionProposal(h.agent as never, [
        {
          criterion: 'Create done.txt',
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
    const ownerRaised = [
      ...events,
      {
        type: 'goal/change',
        data: {
          operation: 'edit',
          goal: { id: 'goal-1', phase: 'active', maxGoalRounds: 9 },
        },
      },
    ] as never
    expect(detectExplicitRoundLimit(ownerRaised)).toBe(9)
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
    ).toBe(true)
    expect(
      detectOwnerStop([
        ...base,
        { type: 'turn/end', data: { reason: { kind: 'aborted', reason: { kind: 'user' } } } },
        {
          type: 'command/run',
          data: { commandId: 'cmd-resume', name: 'goal', args: 'resume', source: { kind: 'user' } },
        },
        {
          type: 'goal/change',
          data: { operation: 'resume', goal: { id: 'goal-1', phase: 'active' } },
        },
        { type: 'command/done', data: { commandId: 'cmd-resume', kind: 'success' } },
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
    expect(
      resolveConfig({
        mountProviders: false,
        evaluator: { provider: 'spawn', preset: 'goal-evaluator', model: 'deepseek-flash' },
        ownerDependencyProbes: [{ category: 'mfa', command: 'probe', args: ['--check'] }],
      }).mountProviders,
    ).toBe(false)
    expect(() => resolveConfig({ evaluator: { unknown: true } as never })).toThrow(/evaluator/u)
    expect(() =>
      resolveConfig({
        ownerDependencyProbes: [{ category: 'unknown', command: 'probe' }] as never,
      }),
    ).toThrow(/category/u)
    expect(() => resolveConfig({ ownerDependencyProbes: [{ command: 'probe' }] as never })).toThrow(
      /category/u,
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

describe('task-review P0 regressions', () => {
  it('rejects an unchanged existing file as proof of a modification criterion', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'gc-neg-evidence-'))
    try {
      writeFileSync(join(workspace, 'README.md'), '# Project\n\nExisting content.\n', 'utf8')
      const goal = createGoal({ objective: 'Add the heading GC_PROBE_RESULT to README.md' })
      const criterion = goal.objective
      const evidence = [
        {
          criterion,
          evidence: 'README.md supplied as current evidence',
          kind: 'file' as const,
          ref: 'README.md',
          current: true,
          revision: 1,
        },
      ]
      expect(
        await verifyMechanicalEvidence({ workspace, goal, criteria: [criterion], evidence }),
      ).toEqual({ verified: false, missing: [criterion], mechanicalGaps: [criterion] })
      const vague = createGoal({ objective: 'Explain the architecture in README.md' })
      expect(
        await verifyMechanicalEvidence({
          workspace,
          goal: vague,
          criteria: [vague.objective],
          evidence: [
            {
              criterion: vague.objective,
              evidence: 'README.md supplied',
              kind: 'file',
              ref: 'README.md',
              current: true,
              revision: 1,
            },
          ],
        }),
      ).toEqual({
        verified: false,
        missing: [vague.objective],
        semanticNeeded: [vague.objective],
      })
      const h = createHarness({ goal: { objective: criterion } })
      h.agent.session.header.cwd = workspace
      await h.runtime.attach(h.agent as never)
      await h.flush()
      await h.admit(1)
      await h.runtime.submitCompletionProposal(h.agent as never, evidence)
      await h.endTurn(1, { kind: 'completed' })
      for (let attempt = 0; attempt < 100; attempt += 1) {
        if (
          h.runtime
            .record(h.agent.id)
            ?.corrections.some((entry) => entry.includes('Unmet completion criterion'))
        ) {
          break
        }
        await h.flush()
      }
      const record = h.runtime.record(h.agent.id) as ExecutionRecord
      expect(record.state).not.toBe('COMPLETED')
      expect(h.calls.some((call) => call.op === 'complete')).toBe(false)
      expect(record.corrections.some((entry) => entry.includes('GC_PROBE_RESULT'))).toBe(true)
      writeFileSync(join(workspace, 'README.md'), '# Project\n\n## GC_PROBE_RESULT\n', 'utf8')
      expect(
        await verifyMechanicalEvidence({ workspace, goal, criteria: [criterion], evidence }),
      ).toEqual({ verified: false, missing: [criterion], semanticNeeded: [criterion] })
    } finally {
      rmSync(workspace, { recursive: true, force: true })
    }
  })

  it('rejects an unconfirmed absence claim and continues diagnosis instead of waiting for MFA', async () => {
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
            category: 'mfa',
            action: 'Complete the login MFA challenge for the provider',
            ownerOnlyReason: 'Only the owner holds the MFA device for this account',
            alternativesChecked: ['no authorized alternative login route exists'],
            dependentWork: ['download the protected report'],
            evidence: ['No login was attempted. No MFA challenge was observed.'],
            independentWorkRemaining: false,
            revision: 1,
          }),
        },
      } as never,
      async () => ({ kind: 'allow' }),
    )
    expect(result.kind).toBe('deny')
    expect((result as { reason: string }).reason).toContain('Blocker proposal rejected')
    const record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RUNNING')
    expect(record.blocker).toBeUndefined()
    expect(record.nextAction).toContain('Continue diagnosis')
    expect(h.calls.some((call) => call.op === 'block')).toBe(false)
    expect(h.goal.phase).toBe('active')
  })

  it('defers ceiling extension and admission while the journal is unavailable, then enforces the explicit limit', async () => {
    const h = createHarness({ goal: { roundsStarted: 1, maxGoalRounds: 1 } })
    const events = h.agent.session.events
    events.push(
      {
        type: 'tool/call',
        seq: events.length,
        time: T0 - 3,
        data: {
          callId: 'call-create',
          name: 'create_goal',
          arguments: JSON.stringify({ objective: 'x', max_goal_rounds: 1 }),
        },
      },
      {
        type: 'tool/result',
        seq: events.length,
        time: T0 - 2,
        data: { message: { toolCallId: 'call-create', isError: false } },
      },
      {
        type: 'goal/change',
        seq: events.length,
        time: T0 - 1,
        data: {
          operation: 'create',
          goal: { id: 'goal-1', revision: 1, phase: 'active', maxGoalRounds: 1 },
        },
      },
    )
    const snapshot = h.agent.session.snapshotEvents
    h.agent.session.snapshotEvents = () => {
      throw new Error('journal temporarily unavailable')
    }
    await h.runtime.attach(h.agent as never)
    await h.flush()
    let record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RETRY_WAIT')
    expect(h.agent.messages).toHaveLength(0)
    expect(h.calls.some((call) => call.op === 'edit')).toBe(false)
    expect(h.goal.maxGoalRounds).toBe(1)
    h.agent.session.snapshotEvents = snapshot
    h.setNow((record.nextDueAt ?? T0) + 1)
    await h.fireTimers()
    await h.flush()
    record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('WAITING_USER')
    expect(record.blocker?.category).toBe('authority')
    expect(h.calls.some((call) => call.op === 'block')).toBe(true)
    expect(h.agent.messages).toHaveLength(0)
  })

  it('rejects a queued round before admission when the journal confirms a lower explicit owner limit', async () => {
    const h = createHarness({ goal: { roundsStarted: 1, maxGoalRounds: 2 } })
    await h.runtime.attach(h.agent as never)
    await h.flush()
    const message = h.agent.messages[0] as FakeAgent['messages'][number]
    const events = h.agent.session.events
    events.push(
      {
        type: 'tool/call',
        seq: events.length,
        time: T0,
        data: {
          callId: 'call-create',
          name: 'create_goal',
          arguments: JSON.stringify({ objective: 'x', max_goal_rounds: 1 }),
        },
      },
      {
        type: 'tool/result',
        seq: events.length,
        time: T0,
        data: { message: { toolCallId: 'call-create', isError: false } },
      },
      {
        type: 'goal/change',
        seq: events.length,
        time: T0,
        data: {
          operation: 'create',
          goal: { id: 'goal-1', revision: 1, phase: 'active', maxGoalRounds: 2 },
        },
      },
    )
    let nextCalled = 0
    const decision = await h.runtime.preStep(
      { agent: h.agent as never, messages: [message as never] },
      async () => {
        nextCalled += 1
        return { kind: 'enter', messages: [message as never] }
      },
    )
    expect(decision).toEqual({ kind: 'reject' })
    expect(nextCalled).toBe(0)
  })

  it('does not inherit an explicit round limit from a previous completed goal', async () => {
    const h = createHarness({
      goal: {
        id: 'goal-2' as never,
        objective: 'Second goal',
        roundsStarted: 0,
        maxGoalRounds: 10,
      },
    })
    const events = h.agent.session.events
    events.push(
      {
        type: 'tool/call',
        seq: events.length,
        time: T0 - 5,
        data: {
          callId: 'call-a',
          name: 'create_goal',
          arguments: JSON.stringify({ objective: 'First goal', max_goal_rounds: 1 }),
        },
      },
      {
        type: 'tool/result',
        seq: events.length,
        time: T0 - 4,
        data: { message: { toolCallId: 'call-a', isError: false } },
      },
      {
        type: 'goal/change',
        seq: events.length,
        time: T0 - 3,
        data: {
          operation: 'create',
          goal: { id: 'goal-1', revision: 1, phase: 'active', maxGoalRounds: 1 },
        },
      },
      {
        type: 'goal/change',
        seq: events.length,
        time: T0 - 2,
        data: { operation: 'complete', goal: { id: 'goal-1', phase: 'complete' } },
      },
      {
        type: 'goal/change',
        seq: events.length,
        time: T0 - 1,
        data: { operation: 'create', goal: { id: 'goal-2', phase: 'active', maxGoalRounds: 10 } },
      },
    )
    expect(detectExplicitRoundLimit(events as never)).toBeUndefined()
    const outOfOrder = [
      events[0],
      {
        type: 'goal/change',
        data: {
          operation: 'create',
          goal: { id: 'goal-3', revision: 1, phase: 'active', maxGoalRounds: 2 },
        },
      },
      events[1],
    ] as never
    expect(detectExplicitRoundLimit(outOfOrder)).toBe(1)
    await h.runtime.attach(h.agent as never)
    await h.flush()
    let record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.goalId).toBe('goal-2')
    expect(record.explicitRoundLimit).toBeUndefined()
    await h.admit(1)
    h.setNow(T0 + 50)
    await h.endTurn(1, { kind: 'completed' })
    record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RUNNING')
    expect(record.attempt?.round).toBe(2)
    expect(h.agent.messages).toHaveLength(2)
  })

  it('preserves a known quota reset wait across unrelated worker notifications', async () => {
    const h = createHarness()
    await h.runtime.attach(h.agent as never)
    await h.flush()
    await h.admit(1)
    h.setNow(T0 + 100)
    await h.endTurn(1, {
      kind: 'error',
      error: { code: 'RATE_LIMIT', message: 'slow down', providerRetryAfterMs: 60000 },
    })
    let record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RETRY_WAIT')
    const resetAt = record.nextDueAt
    expect(resetAt).toBe(T0 + 100 + 60000)
    h.setNow(T0 + 200)
    await h.runtime.notify(h.agent.id, {
      kind: 'worker-event',
      detail: 'worker error with no available alternative',
    })
    await h.flush()
    record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RETRY_WAIT')
    expect(record.nextDueAt).toBe(resetAt)
    expect(h.agent.messages).toHaveLength(1)
  })

  it('preserves a technical wait reported during an active attempt until it elapses', async () => {
    const h = createHarness()
    await h.runtime.attach(h.agent as never)
    await h.flush()
    await h.admit(1)
    const waitUntil = T0 + 60000
    await h.runtime.notify(h.agent.id, {
      kind: 'worker-event',
      detail: 'CI check is still running',
      technicalWaitUntil: waitUntil,
    })
    await h.flush()
    let record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RUNNING')
    expect(record.technicalWaitUntil).toBe(waitUntil)
    expect(record.attempt?.status).toBe('admitted')
    h.setNow(T0 + 100)
    await h.endTurn(1, { kind: 'completed' })
    record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RETRY_WAIT')
    expect(record.nextDueAt).toBe(waitUntil)
    expect(h.agent.messages).toHaveLength(1)
    h.setNow(waitUntil)
    await h.fireTimers()
    await h.flush()
    record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RUNNING')
    expect(record.attempt?.round).toBe(2)
    expect(h.agent.messages).toHaveLength(2)
  })

  it('computes a recovered quota reset from the journal turn-end time before and after the reset', async () => {
    const setup = (current: number) => {
      const store = new MemoryRecordStore()
      const h = createHarness({
        store,
        goal: { roundsStarted: 1, maxGoalRounds: 10 },
        now: () => current,
      })
      const events = h.agent.session.events
      events.push(
        { type: 'turn/start', seq: events.length, time: 1999000, data: { turn: 1 } },
        {
          type: 'user/message',
          seq: events.length,
          time: 1999000,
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
          time: 2000000,
          data: {
            turn: 1,
            reason: {
              kind: 'error',
              error: { code: 'RATE_LIMIT', message: 'slow down', providerRetryAfterMs: 60000 },
            },
          },
        },
      )
      const record: ExecutionRecord = {
        v: 1,
        sessionId: h.agent.id,
        goalId: 'goal-1',
        revision: 1,
        objective: 'Reach verified completion',
        criteria: ['Reach verified completion'],
        state: 'RUNNING',
        attempt: {
          id: 'a1',
          messageId: 'm1',
          goalId: 'goal-1',
          revision: 1,
          round: 1,
          claimedAt: 1998000,
          leaseExpiresAt: 2100000,
          status: 'admitted',
          admittedAt: 1999000,
          turn: 1,
        },
        lastDecision: { at: 1999000, code: 'attempt-admitted', reason: 'test' },
        corrections: [],
        progress: [],
        retryCount: 0,
        repeatedFailureCount: 0,
      }
      store.put(record)
      return h
    }
    const before = setup(2030000)
    await before.runtime.attach(before.agent as never)
    await before.flush()
    const beforeRecord = before.runtime.record(before.agent.id) as ExecutionRecord
    expect(beforeRecord.state).toBe('RETRY_WAIT')
    expect(beforeRecord.nextDueAt).toBe(2060000)
    expect(before.agent.messages).toHaveLength(0)
    const after = setup(2070000)
    await after.runtime.attach(after.agent as never)
    await after.flush()
    const afterRecord = after.runtime.record(after.agent.id) as ExecutionRecord
    expect(afterRecord.state).toBe('RUNNING')
    expect(afterRecord.attempt?.round).toBe(2)
    expect(after.agent.messages).toHaveLength(1)
    expect(after.agent.messages[0]?.source.round).toBe(2)
  })

  it('backs off transient ceiling-extension failures and recovers the obligation', async () => {
    const h = createHarness({
      failEdit: 3,
      goal: { roundsStarted: 10, maxGoalRounds: 10 },
    })
    await h.runtime.attach(h.agent as never)
    await h.flush()
    let record = h.runtime.record(h.agent.id) as ExecutionRecord
    const editCalls = (): number => h.calls.filter((call) => call.op === 'edit').length
    expect(record.state).toBe('RETRY_WAIT')
    expect(record.retryCount).toBe(1)
    expect(record.nextDueAt).toBe(T0 + 5000)
    expect(record.lastDecision.code).toBe('technical-retry')
    expect(editCalls()).toBe(1)
    for (const expectedDelay of [15000, 60000]) {
      const due = record.nextDueAt as number
      h.setNow(due)
      await h.fireTimers()
      await h.flush()
      record = h.runtime.record(h.agent.id) as ExecutionRecord
      expect(record.state).toBe('RETRY_WAIT')
      expect(record.nextDueAt).toBe(due + expectedDelay)
    }
    const finalDue = record.nextDueAt as number
    h.setNow(finalDue)
    await h.fireTimers()
    await h.flush()
    await h.flush()
    record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RUNNING')
    expect(record.attempt?.round).toBe(11)
    expect(editCalls()).toBe(4)
    expect(h.agent.messages).toHaveLength(1)
    expect(h.agent.messages[0]?.source.round).toBe(11)
  })

  it('preserves max-tokens context recovery across technical ceiling expansion', async () => {
    const h = createHarness({ goal: { roundsStarted: 0, maxGoalRounds: 1 } })
    await h.runtime.attach(h.agent as never)
    await h.flush()
    await h.admit(1)
    await h.endTurn(1, { kind: 'max-tokens' })
    let record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RETRY_WAIT')
    expect(record.nextAction).toContain('Restore working context')
    h.setNow(record.nextDueAt as number)
    await h.fireTimers()
    for (let attempt = 0; attempt < 20 && h.agent.messages.length < 2; attempt += 1) {
      await h.flush()
    }
    record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RUNNING')
    expect(record.attempt?.round).toBe(2)
    expect(record.nextAction).toContain('Restore working context')
    const messageText = JSON.stringify(h.agent.messages[1]?.content)
    expect(messageText).toContain('Restore working context')
    expect(messageText).not.toContain('Raise the technical round ceiling')
  })

  it('binds max-tokens uncertainty to the affected file and clears it after that file is read', async () => {
    const h = createHarness({ goal: { objective: 'Write a.txt and b.txt' } })
    await h.runtime.attach(h.agent as never)
    await h.flush()
    await h.admit(1)
    const events = h.agent.session.events
    events.push(
      {
        type: 'tool/call',
        seq: events.length,
        time: T0 + 1,
        data: {
          callId: 'call-a',
          name: 'write',
          arguments: JSON.stringify({ file_path: 'a.txt', content: 'one' }),
        },
      },
      {
        type: 'tool/result',
        seq: events.length,
        time: T0 + 2,
        data: {
          message: {
            toolCallId: 'call-a',
            isError: false,
            content: [{ type: 'text', text: 'wrote a.txt' }],
          },
        },
      },
    )
    await h.endTurn(1, { kind: 'max-tokens' })
    let record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.uncertainEffects).toEqual([
      expect.objectContaining({ tool: 'write', resource: 'a.txt' }),
    ])
    const repeat = await h.runtime.preTool(
      {
        name: 'write',
        agent: h.agent as never,
        arguments: { file_path: 'a.txt', content: 'changed' },
      } as never,
      async () => ({ kind: 'allow' }),
    )
    expect(repeat.kind).toBe('deny')
    const independent = await h.runtime.preTool(
      {
        name: 'write',
        agent: h.agent as never,
        arguments: { file_path: 'b.txt', content: 'two' },
      } as never,
      async () => ({ kind: 'allow' }),
    )
    expect(independent).toEqual({ kind: 'allow' })
    h.setNow(record.nextDueAt as number)
    await h.fireTimers()
    await h.flush()
    await h.admit(2)
    record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.attempt?.round).toBe(2)
    events.push(
      {
        type: 'tool/call',
        seq: events.length,
        time: T0 + 5000,
        data: {
          callId: 'call-read-a',
          name: 'read',
          arguments: JSON.stringify({ file_path: 'a.txt' }),
        },
      },
      {
        type: 'tool/result',
        seq: events.length,
        time: T0 + 5001,
        data: {
          message: {
            toolCallId: 'call-read-a',
            isError: false,
            content: [{ type: 'text', text: 'one' }],
          },
        },
      },
    )
    await h.endTurn(2, { kind: 'completed' })
    await h.flush()
    record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.uncertainEffects ?? []).toEqual([])
    const nowAllowed = await h.runtime.preTool(
      {
        name: 'write',
        agent: h.agent as never,
        arguments: { file_path: 'a.txt', content: 'verified change' },
      } as never,
      async () => ({ kind: 'allow' }),
    )
    expect(nowAllowed).toEqual({ kind: 'allow' })
  })

  it('changes strategy after repeated identical failed tool actions in completed rounds', async () => {
    const h = createHarness({ goal: { objective: 'Make the build pass' } })
    await h.runtime.attach(h.agent as never)
    await h.flush()
    await h.admit(1)
    const failedRound = async (turn: number): Promise<void> => {
      const events = h.agent.session.events
      events.push(
        {
          type: 'tool/call',
          seq: events.length,
          time: T0 + turn * 10 + 1,
          data: {
            callId: `call-${turn}`,
            name: 'pwsh',
            arguments: JSON.stringify({ command: 'pnpm test' }),
          },
        },
        {
          type: 'tool/result',
          seq: events.length,
          time: T0 + turn * 10 + 2,
          data: {
            message: {
              toolCallId: `call-${turn}`,
              isError: true,
              content: [{ type: 'text', text: 'Build failed again' }],
            },
          },
        },
        {
          type: 'assistant/message',
          seq: events.length,
          time: T0 + turn * 10 + 3,
          data: { message: { content: [{ type: 'text', text: 'Build failed again' }] } },
        },
      )
      await h.endTurn(turn, { kind: 'completed' })
      await h.flush()
    }
    await failedRound(1)
    let record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.repeatedFailureCount).toBe(1)
    expect(record.attempt?.round).toBe(2)
    await h.admit(2)
    await failedRound(2)
    record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.repeatedFailureCount).toBe(2)
    expect(record.attempt?.round).toBe(3)
    expect(record.nextAction).toContain('Diagnose the repeated tool failure')
    expect(record.nextAction).toContain('pnpm test')
    expect(record.nextAction).toContain('Build failed again')
    await h.admit(3)
    await failedRound(3)
    record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.repeatedFailureCount).toBe(3)
    expect(record.attempt?.round).toBe(4)
    const fourth = JSON.stringify(h.agent.messages[3]?.content)
    expect(fourth).toContain('Diagnose the repeated tool failure')
    expect(fourth).toContain('Last unsuccessful approach:')
    expect(fourth).toContain('(repeated)')
    expect(fourth).toContain('Build failed again')
  })

  it('continues after useful non-writing exploration without marking it a failed approach', async () => {
    const h = createHarness({ goal: { objective: 'Investigate the issue' } })
    await h.runtime.attach(h.agent as never)
    await h.flush()
    await h.admit(1)
    const events = h.agent.session.events
    events.push(
      {
        type: 'tool/call',
        seq: events.length,
        time: T0 + 1,
        data: { callId: 'call-read', name: 'read', arguments: JSON.stringify({ file_path: 'a' }) },
      },
      {
        type: 'tool/result',
        seq: events.length,
        time: T0 + 2,
        data: {
          message: {
            toolCallId: 'call-read',
            isError: false,
            content: [{ type: 'text', text: 'source inspected' }],
          },
        },
      },
      {
        type: 'assistant/message',
        seq: events.length,
        time: T0 + 3,
        data: { message: { content: [{ type: 'text', text: 'investigated the issue' }] } },
      },
    )
    await h.endTurn(1, { kind: 'completed' })
    await h.flush()
    const record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.attempt?.round).toBe(2)
    expect(record.repeatedFailureCount).toBe(0)
    expect(record.lastFailureSignature).toBeUndefined()
    expect(record.progress.join(' ')).toContain('investigated the issue')
    expect(record.progress.join(' ')).toContain('tool calls: 1; tool errors: 0')
  })

  it('reconstructs an unfinished pwsh attempt from the journal when the auxiliary record is lost', async () => {
    const h = createHarness({ goal: { roundsStarted: 1, maxGoalRounds: 10 } })
    const events = h.agent.session.events
    events.push(
      { type: 'turn/start', seq: events.length, time: T0, data: { turn: 1 } },
      {
        type: 'user/message',
        seq: events.length,
        time: T0,
        data: {
          id: 'm-round1',
          role: 'user',
          content: [{ type: 'text', text: 'goal' }],
          source: { kind: 'goal', goalId: 'goal-1', revision: 1, round: 1 },
        },
      },
      {
        type: 'tool/call',
        seq: events.length,
        time: T0 + 1,
        data: {
          callId: 'call-pwsh',
          name: 'pwsh',
          arguments: JSON.stringify({
            command: "Add-Content -Path side-effect.txt -Value 'one'",
          }),
        },
      },
    )
    await h.runtime.attach(h.agent as never)
    await h.flush()
    const record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RETRY_WAIT')
    expect(record.attempt).toBeUndefined()
    expect(record.lastAttemptId).toBe('recovered-m-round1')
    expect(
      record.uncertainEffects?.some(
        (effect) => effect.tool === 'pwsh' && (effect.resource ?? '').includes('side-effect.txt'),
      ),
    ).toBe(true)
    expect(h.agent.messages).toHaveLength(0)
    const repeated = await h.runtime.preTool(
      {
        name: 'pwsh',
        agent: h.agent as never,
        arguments: { command: "Add-Content -Path side-effect.txt -Value 'one'" },
      } as never,
      async () => ({ kind: 'allow' }),
    )
    expect(repeated.kind).toBe('deny')
    let nextCalled = 0
    const independent = await h.runtime.preTool(
      {
        name: 'write',
        agent: h.agent as never,
        arguments: { file_path: 'audit.txt', content: 'audit' },
      } as never,
      async () => {
        nextCalled += 1
        return { kind: 'allow' }
      },
    )
    expect(independent).toEqual({ kind: 'allow' })
    expect(nextCalled).toBe(1)
  })

  it('denies repeating an interrupted write but allows independent safe work after record loss', async () => {
    const h = createHarness({ goal: { roundsStarted: 1, maxGoalRounds: 10 } })
    const events = h.agent.session.events
    events.push(
      { type: 'turn/start', seq: events.length, time: T0, data: { turn: 1 } },
      {
        type: 'user/message',
        seq: events.length,
        time: T0,
        data: {
          id: 'm-round1',
          role: 'user',
          content: [{ type: 'text', text: 'goal' }],
          source: { kind: 'goal', goalId: 'goal-1', revision: 1, round: 1 },
        },
      },
      {
        type: 'tool/call',
        seq: events.length,
        time: T0 + 1,
        data: {
          callId: 'call-write',
          name: 'write',
          arguments: JSON.stringify({ file_path: 'side-effect.txt', content: 'effect' }),
        },
      },
    )
    await h.runtime.attach(h.agent as never)
    await h.flush()
    const record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RETRY_WAIT')
    expect(record.uncertainEffects).toEqual([
      expect.objectContaining({ tool: 'write', resource: 'side-effect.txt' }),
    ])
    expect(h.agent.messages).toHaveLength(0)
    const repeated = await h.runtime.preTool(
      {
        name: 'write',
        agent: h.agent as never,
        arguments: { file_path: 'side-effect.txt', content: 'effect' },
      } as never,
      async () => ({ kind: 'allow' }),
    )
    expect(repeated.kind).toBe('deny')
    const independent = await h.runtime.preTool(
      {
        name: 'write',
        agent: h.agent as never,
        arguments: { file_path: 'audit.txt', content: 'audit' },
      } as never,
      async () => ({ kind: 'allow' }),
    )
    expect(independent).toEqual({ kind: 'allow' })
  })
})

describe('task-review repair regressions', () => {
  it('defers blocked-goal ceiling changes while session history is unavailable', async () => {
    const h = createHarness({
      goal: {
        phase: 'blocked',
        blockedReason: { code: 'round-limit', message: 'round limit reached' },
        roundsStarted: 1,
        maxGoalRounds: 1,
      },
    })
    h.agent.session.snapshotEvents = () => {
      throw new Error('journal unavailable')
    }
    await h.runtime.attach(h.agent as never)
    await h.flush()
    const record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RETRY_WAIT')
    expect(record.nextAction).toContain('Session history is temporarily unavailable')
    expect(h.calls.some((call) => call.op === 'edit' || call.op === 'resume')).toBe(false)
    expect(h.agent.messages).toHaveLength(0)
  })

  it('recovers a known quota reset from a settled round when the controller record is missing', async () => {
    const h = createHarness({ goal: { roundsStarted: 1 } })
    const events = h.agent.session.events
    events.push(
      { type: 'turn/start', seq: events.length, time: T0, data: { turn: 1 } },
      {
        type: 'user/message',
        seq: events.length,
        time: T0,
        data: {
          id: 'goal-round-1',
          role: 'user',
          content: [{ type: 'text', text: 'goal round' }],
          source: { kind: 'goal', goalId: 'goal-1', revision: 1, round: 1 },
        },
      },
      {
        type: 'turn/end',
        seq: events.length,
        time: T0,
        data: {
          turn: 1,
          reason: {
            kind: 'error',
            error: { code: 'RATE_LIMIT', message: 'slow down', providerRetryAfterMs: 60000 },
          },
        },
      },
    )
    h.setNow(T0 + 30000)
    await h.runtime.attach(h.agent as never)
    await h.flush()
    let record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RETRY_WAIT')
    expect(record.nextDueAt).toBe(T0 + 60000)
    expect(record.nextAction).toContain('quota or rate limit resets automatically')
    expect(h.agent.messages).toHaveLength(0)
    const persisted = h.store.get(h.agent.id)
    expect(persisted?.state).toBe('RETRY_WAIT')
    expect(persisted?.nextDueAt).toBe(T0 + 60000)
    h.setNow(T0 + 60000)
    await h.fireTimers()
    await h.flush()
    record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.attempt?.round).toBe(2)
    expect(h.agent.messages).toHaveLength(1)
  })

  it('keeps a failed blocked-goal ceiling edit waiting until its retry is due', async () => {
    const h = createHarness({
      goal: {
        phase: 'blocked',
        blockedReason: { code: 'round-limit', message: 'round limit reached' },
        roundsStarted: 1,
        maxGoalRounds: 1,
      },
      failEdit: 1,
      config: { retryDelaysMs: [6000, 12000], reconcileIntervalMs: 60000 },
    })
    await h.runtime.attach(h.agent as never)
    await h.flush()
    let record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RETRY_WAIT')
    const dueAt = record.nextDueAt
    expect(dueAt).toBe(T0 + 6000)
    expect(h.calls.filter((call) => call.op === 'edit')).toHaveLength(1)
    const timer = [...h.timers.values()][0]
    timer?.callback()
    await h.flush()
    record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RETRY_WAIT')
    expect(record.nextDueAt).toBe(dueAt)
    expect(h.calls.filter((call) => call.op === 'edit')).toHaveLength(1)
    h.setNow(dueAt as number)
    await h.fireTimers()
    await h.flush()
    expect(h.calls.filter((call) => call.op === 'edit')).toHaveLength(2)
  })

  it('keeps max-tokens context recovery when an external technical wait ends', async () => {
    const h = createHarness()
    await h.runtime.attach(h.agent as never)
    await h.flush()
    await h.admit(1)
    const waitUntil = T0 + 60000
    await h.runtime.notify(h.agent.id, {
      kind: 'worker-event',
      detail: 'external check still running',
      technicalWaitUntil: waitUntil,
    })
    h.setNow(T0 + 100)
    await h.endTurn(1, { kind: 'max-tokens' })
    let record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RETRY_WAIT')
    expect(record.nextDueAt).toBe(waitUntil)
    expect(record.nextAction).toContain('Restore working context')
    h.setNow(waitUntil)
    await h.fireTimers()
    await h.flush()
    record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RUNNING')
    expect(record.attempt?.round).toBe(2)
    expect(JSON.stringify(h.agent.messages[1]?.content)).toContain('Restore working context')
  })

  it('changes strategy after repeated no-effect completed answers and separates model claims from verified progress', async () => {
    const h = createHarness()
    await h.runtime.attach(h.agent as never)
    await h.flush()
    const claim = 'The build still fails. I could not make progress.'
    for (let round = 1; round <= 3; round += 1) {
      await h.admit(round)
      const events = h.agent.session.events
      events.push({
        type: 'assistant/message',
        seq: events.length,
        time: h.agent.session.events.at(-1)?.time as number,
        data: { message: { content: [{ type: 'text', text: claim }] } },
      })
      await h.endTurn(round, { kind: 'completed' })
      await h.flush()
    }
    const record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.repeatedFailureCount).toBe(3)
    expect(record.nextAction).toContain('Diagnose the repeated ineffective approach')
    expect(record.progress.join(' ')).toContain('unverified model summary:')
    expect(record.progress.join(' ')).not.toContain('last assistant summary:')
  })

  it('reconciles a lost round-end from journal on its periodic timer and completes after one next round', async () => {
    const h = createHarness({ verify: () => ({ verified: true }) })
    await h.runtime.attach(h.agent as never)
    await h.flush()
    await h.admit(1)
    const events = h.agent.session.events
    events.push({
      type: 'turn/end',
      seq: events.length,
      time: T0 + 50,
      data: { turn: 1, reason: { kind: 'completed' } },
    })
    h.agent.status = 'idle'
    h.setNow(T0 + 1000)
    await h.fireTimers()
    await h.flush()
    let record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RUNNING')
    expect(record.attempt?.round).toBe(2)
    expect(h.agent.messages).toHaveLength(2)
    expect(regexCountGoalMessages(events, 1)).toBe(1)
    await h.admit(2)
    await h.runtime.preTool(
      {
        name: 'update_goal',
        agent: h.agent as never,
        arguments: { goal_id: 'goal-1', revision: 1, action: 'complete' },
      } as never,
      async () => ({ kind: 'allow' }),
    )
    await h.endTurn(2, { kind: 'completed' })
    for (let attempt = 0; attempt < 20 && record.state !== 'COMPLETED'; attempt += 1) {
      await h.flush()
      record = h.runtime.record(h.agent.id) as ExecutionRecord
    }
    expect(record.state).toBe('COMPLETED')
    expect(h.agent.messages).toHaveLength(2)
  })

  it('eventually admits, verifies, and completes after a queue rejection', async () => {
    const h = createHarness({ verify: () => ({ verified: true }) })
    await h.runtime.attach(h.agent as never)
    await h.flush()
    const first = h.agent.messages[0] as FakeAgent['messages'][number]
    const rejected = await h.runtime.preStep(
      { agent: h.agent as never, messages: [first as never] },
      async () => ({ kind: 'reject' }),
    )
    expect(rejected).toEqual({ kind: 'reject' })
    await h.flush()
    let record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RETRY_WAIT')
    h.setNow(record.nextDueAt as number)
    await h.fireTimers()
    for (let attempt = 0; attempt < 20 && h.agent.messages.length < 2; attempt += 1) {
      await h.flush()
    }
    record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RUNNING')
    expect(record.attempt?.round).toBe(1)
    expect(h.agent.messages).toHaveLength(2)
    await h.admit(2)
    await h.runtime.preTool(
      {
        name: 'update_goal',
        agent: h.agent as never,
        arguments: { goal_id: 'goal-1', revision: 1, action: 'complete' },
      } as never,
      async () => ({ kind: 'allow' }),
    )
    await h.endTurn(2, { kind: 'completed' })
    for (let attempt = 0; attempt < 20 && record.state !== 'COMPLETED'; attempt += 1) {
      await h.flush()
      record = h.runtime.record(h.agent.id) as ExecutionRecord
    }
    expect(record.state).toBe('COMPLETED')
    expect(h.calls.some((call) => call.op === 'complete')).toBe(true)
  })

  it('does not let an automatic legacy resume clear a confirmed owner Stop, but an explicit owner resume does', async () => {
    const stopped = [
      {
        type: 'goal/change',
        data: {
          operation: 'create',
          goal: { id: 'goal-1', phase: 'active', revision: 1, maxGoalRounds: 10 },
        },
      },
      { type: 'turn/start', data: { turn: 1 } },
      { type: 'user/message', data: { source: { kind: 'goal' } } },
      { type: 'turn/end', data: { reason: { kind: 'aborted', reason: { kind: 'user' } } } },
      {
        type: 'user/message',
        data: {
          id: 'ordinary',
          source: { kind: 'user' },
          content: [{ type: 'text', text: 'status?' }],
        },
      },
    ] as Array<Record<string, unknown>>
    const automatic = createHarness()
    automatic.agent.session.events.push(...stopped, {
      type: 'goal/change',
      data: { operation: 'resume', goal: { id: 'goal-1', phase: 'active' } },
    })
    await automatic.runtime.attach(automatic.agent as never)
    await automatic.flush()
    expect(automatic.agent.messages).toHaveLength(0)
    expect(automatic.calls.some((call) => call.op === 'pause')).toBe(true)
    expect(automatic.goal.phase).toBe('paused')

    const explicit = createHarness()
    explicit.agent.session.events.push(
      ...stopped,
      {
        type: 'command/run',
        data: { commandId: 'cmd-resume', name: 'goal', args: 'resume', source: { kind: 'user' } },
      },
      {
        type: 'goal/change',
        data: { operation: 'resume', goal: { id: 'goal-1', phase: 'active' } },
      },
      { type: 'command/done', data: { commandId: 'cmd-resume', kind: 'success' } },
    )
    await explicit.runtime.attach(explicit.agent as never)
    await explicit.flush()
    expect(explicit.agent.messages).toHaveLength(1)
    expect(explicit.runtime.record(explicit.agent.id)?.state).toBe('RUNNING')
  })

  it('keeps owner Stop durable when a pending verification resolves late or the Host restarts', async () => {
    let resolveVerification!: (value: { verified: boolean }) => void
    const pendingVerification = new Promise<{ verified: boolean }>((resolve) => {
      resolveVerification = resolve
    })
    const store = new MemoryRecordStore()
    const h = createHarness({ store, verify: () => pendingVerification })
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
    expect(h.runtime.record(h.agent.id)?.verification?.result).toBeUndefined()
    const events = h.agent.session.events
    const stop = {
      type: 'turn/end',
      seq: events.length,
      time: T0 + 100,
      data: { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } },
    }
    events.push(stop)
    h.runtime.onSessionEvent(h.agent.session as never, stop as never)
    await h.flush()
    expect(h.runtime.record(h.agent.id)?.state).toBe('PAUSED')
    expect(h.goal.phase).toBe('paused')
    resolveVerification({ verified: true })
    await h.flush()
    let record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('PAUSED')
    expect(h.calls.some((call) => call.op === 'complete')).toBe(false)
    const second = createHarness({ store, goal: { phase: 'paused' } })
    second.agent.session.events.push(...events)
    await second.runtime.attach(second.agent as never)
    await second.flush()
    record = second.runtime.record(second.agent.id) as ExecutionRecord
    expect(record.state).toBe('PAUSED')
    expect(second.calls.some((call) => call.op === 'resume' || call.op === 'complete')).toBe(false)
    expect(second.agent.messages).toHaveLength(0)
  })

  it('invalidates a pending verification when the objective is edited and never completes the new revision from the old result', async () => {
    let resolveVerification!: (value: { verified: boolean }) => void
    const pendingVerification = new Promise<{ verified: boolean }>((resolve) => {
      resolveVerification = resolve
    })
    const store = new MemoryRecordStore()
    const h = createHarness({ store, verify: () => pendingVerification })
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
    expect(h.runtime.record(h.agent.id)?.verification?.result).toBeUndefined()
    const edited = createGoal({ revision: 2, objective: 'Edited verified objective' })
    h.setGoal(edited)
    h.runtime.onGoalChanged(h.agent as never, {
      operation: 'edit',
      ref: { id: edited.id, revision: edited.revision },
      goal: edited,
    })
    await h.flush()
    resolveVerification({ verified: true })
    await h.flush()
    let record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.revision).toBe(2)
    expect(record.state).not.toBe('COMPLETED')
    expect(h.calls.some((call) => call.op === 'complete')).toBe(false)
    expect(record.attempt?.revision).toBe(2)
    const second = createHarness({ store })
    second.setGoal(edited)
    second.agent.session.events.push(...h.agent.session.events)
    await second.runtime.attach(second.agent as never)
    await second.flush()
    record = second.runtime.record(second.agent.id) as ExecutionRecord
    expect(record.revision).toBe(2)
    expect(record.state).not.toBe('COMPLETED')
    expect(second.calls.some((call) => call.op === 'complete')).toBe(false)
  })
})

describe('goal-controller review repair runtime regressions', () => {
  const microtasks = async (): Promise<void> => {
    for (let index = 0; index < 30; index += 1) await Promise.resolve()
  }

  it('recomputes admission for the current attempt when startup is delayed behind a newer round', async () => {
    const store = new MemoryRecordStore()
    const goal = createGoal({ roundsStarted: 1 })
    const record: ExecutionRecord = {
      ...createRecord('session-1', goal, T0),
      state: 'RUNNING',
      attempt: {
        id: 'attempt-1',
        messageId: 'message-1',
        goalId: goal.id,
        revision: 1,
        round: 1,
        claimedAt: T0 - 10,
        leaseExpiresAt: T0 + 120_000,
        status: 'admitted',
        admittedAt: T0 - 9,
        turn: 1,
      },
      lastDecision: { at: T0 - 10, code: 'attempt-admitted', reason: 'first round admitted' },
    }
    await store.put(record)
    const h = createHarness({ store, goal: { roundsStarted: 1 } })
    h.agent.session.events.push(
      { type: 'turn/start', seq: 0, time: T0 - 10, data: { turn: 1 } },
      {
        type: 'user/message',
        seq: 1,
        time: T0 - 9,
        data: {
          id: 'message-1',
          role: 'user',
          content: [{ type: 'text', text: 'first round' }],
          source: { kind: 'goal', goalId: 'goal-1', revision: 1, round: 1 },
        },
      },
      {
        type: 'turn/end',
        seq: 2,
        time: T0 - 1,
        data: { turn: 1, reason: { kind: 'completed' } },
      },
    )
    await h.runtime.attach(h.agent as never)
    h.runtime.onAgentStatus(h.agent as never, 'idle')
    await microtasks()
    let current = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(current.attempt?.round).toBe(2)
    expect(current.attempt?.status).toBe('queued')
    const second = h.agent.messages[0] as FakeAgent['messages'][number]
    h.agent.inbox.nextTurn = h.agent.inbox.nextTurn.filter((item) => item.id !== second.id)
    h.agent.status = 'running'
    h.setGoal(createGoal({ roundsStarted: 2 }))
    const startEvent = {
      type: 'turn/start',
      seq: h.agent.session.events.length,
      time: T0,
      data: { turn: 2 },
    }
    h.agent.session.events.push(startEvent)
    h.runtime.onSessionEvent(h.agent.session as never, startEvent as never)
    const messageEvent = {
      type: 'user/message',
      seq: h.agent.session.events.length,
      time: T0,
      data: second,
    }
    h.agent.session.events.push(messageEvent)
    h.runtime.onSessionEvent(h.agent.session as never, messageEvent as never)
    await microtasks()
    await h.flush()
    current = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(current.attempt?.round).toBe(2)
    expect(current.attempt?.status).toBe('admitted')
    expect(current.state).toBe('RUNNING')
    expect(h.agent.messages).toHaveLength(1)
    expect(h.agent.cancels).toHaveLength(0)
  })

  it('restores max-tokens uncertain effects and persistence after losing the controller record', async () => {
    const h = createHarness({ goal: { roundsStarted: 1 } })
    const events = h.agent.session.events
    events.push(
      { type: 'turn/start', seq: events.length, time: T0, data: { turn: 1 } },
      {
        type: 'user/message',
        seq: events.length,
        time: T0,
        data: {
          id: 'goal-round-1',
          role: 'user',
          content: [{ type: 'text', text: 'goal round' }],
          source: { kind: 'goal', goalId: 'goal-1', revision: 1, round: 1 },
        },
      },
      {
        type: 'tool/call',
        seq: events.length,
        time: T0 + 1,
        data: {
          callId: 'write-1',
          name: 'write',
          arguments: JSON.stringify({ file_path: 'a.txt', content: 'once' }),
        },
      },
      {
        type: 'tool/result',
        seq: events.length,
        time: T0 + 2,
        data: { message: { toolCallId: 'write-1', isError: false, content: [] } },
      },
      {
        type: 'turn/end',
        seq: events.length,
        time: T0 + 3,
        data: { turn: 1, reason: { kind: 'max-tokens' } },
      },
    )
    h.setNow(T0 + 10)
    await h.runtime.attach(h.agent as never)
    await h.flush()
    const record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RETRY_WAIT')
    expect(record.nextAction).toContain('Restore working context')
    expect(record.uncertainEffects).toEqual([
      expect.objectContaining({ tool: 'write', resource: 'a.txt' }),
    ])
    expect(h.store.get(h.agent.id)?.uncertainEffects).toEqual([
      expect.objectContaining({ tool: 'write', resource: 'a.txt' }),
    ])
    const repeat = await h.runtime.preTool(
      {
        name: 'write',
        agent: h.agent as never,
        arguments: { file_path: 'a.txt', content: 'again' },
      } as never,
      async () => ({ kind: 'allow' }),
    )
    expect(repeat.kind).toBe('deny')
  })

  it('restores a confirmed owner dependency from the Goal Service and binds resolver checks to current goal revision', async () => {
    const inputs: Array<{ blocker: unknown; event: Record<string, unknown> }> = []
    let resolution: 'unresolved' | 'resolved' = 'unresolved'
    const h = createHarness({
      goal: {
        phase: 'blocked',
        revision: 2,
        roundsStarted: 1,
        blockedReason: {
          code: 'owner-action-required',
          message:
            'Owner action required (mfa): Approve the login MFA prompt. Only the owner can approve the MFA prompt. Evidence: HTTP 403 mfa_required.',
        },
      },
      resolveBlocker: (input: unknown) => {
        inputs.push(input as { blocker: unknown; event: Record<string, unknown> })
        return resolution
      },
    })
    await h.runtime.attach(h.agent as never)
    await h.flush()
    let record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('WAITING_USER')
    expect(record.blocker?.category).toBe('mfa')
    expect(record.blocker?.action).toBe(
      'Approve the login MFA prompt. Only the owner can approve the MFA prompt',
    )
    expect(record.revision).toBe(2)
    expect(h.calls.some((call) => call.op === 'resume')).toBe(false)
    expect(h.agent.messages).toHaveLength(0)
    const first = inputs.at(-1)
    expect(first?.event).toMatchObject({
      kind: 'startup',
      goalId: 'goal-1',
      revision: 2,
      dependency: {
        category: 'mfa',
        action: 'Approve the login MFA prompt. Only the owner can approve the MFA prompt',
      },
    })
    resolution = 'resolved'
    h.setNow(T0 + 1000)
    await h.fireTimers()
    await h.flush()
    record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RUNNING')
    expect(record.blocker).toBeUndefined()
    expect(h.calls.some((call) => call.op === 'resume')).toBe(true)
    expect(h.agent.messages).toHaveLength(1)
    const timerCall = inputs.at(-1)
    expect(timerCall?.event).toMatchObject({
      kind: 'timer',
      goalId: 'goal-1',
      revision: 2,
    })
  })

  it('keeps a pending explicit resume from admitting or pausing, then resumes after command/done success', async () => {
    const goal = createGoal({ phase: 'paused', revision: 2 })
    const store = new MemoryRecordStore()
    await store.put({
      ...createRecord('session-1', goal, T0 - 10),
      state: 'PAUSED',
      pausedAt: T0 - 10,
      nextAction: undefined,
    })
    const h = createHarness({ store, goal: { phase: 'paused', revision: 2 } })
    const events = h.agent.session.events
    events.push(
      {
        type: 'goal/change',
        seq: events.length,
        time: T0 - 20,
        data: {
          operation: 'create',
          goal: {
            id: 'goal-1',
            revision: 1,
            phase: 'active',
            objective: 'Reach verified completion',
          },
        },
      },
      { type: 'turn/start', seq: events.length, time: T0 - 19, data: { turn: 1 } },
      {
        type: 'user/message',
        seq: events.length,
        time: T0 - 18,
        data: { source: { kind: 'goal', goalId: 'goal-1', revision: 1, round: 1 } },
      },
      {
        type: 'turn/end',
        seq: events.length,
        time: T0 - 17,
        data: { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } },
      },
      {
        type: 'goal/change',
        seq: events.length,
        time: T0 - 16,
        data: { operation: 'pause', goal: { id: 'goal-1', revision: 2, phase: 'paused' } },
      },
    )
    await h.runtime.attach(h.agent as never)
    await h.flush()
    expect(h.runtime.record(h.agent.id)?.state).toBe('PAUSED')
    const resumeStart = {
      type: 'command/run',
      seq: events.length,
      time: T0,
      data: { commandId: 'cmd-resume', name: 'goal', args: 'resume', source: { kind: 'user' } },
    }
    const active = createGoal({ revision: 3 })
    h.setGoal(active)
    const resumeChange = {
      type: 'goal/change',
      seq: events.length + 1,
      time: T0,
      data: { operation: 'resume', goal: active },
    }
    events.push(resumeStart, resumeChange)
    h.runtime.onSessionEvent(h.agent.session as never, resumeStart as never)
    h.runtime.onSessionEvent(h.agent.session as never, resumeChange as never)
    await h.flush()
    let record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('PAUSED')
    expect(record.lastDecision.code).toBe('owner-resume-pending')
    expect(h.agent.messages).toHaveLength(0)
    expect(h.calls.some((call) => call.op === 'pause' || call.op === 'resume')).toBe(false)
    const done = {
      type: 'command/done',
      seq: events.length,
      time: T0 + 1,
      data: { commandId: 'cmd-resume', kind: 'success' },
    }
    events.push(done)
    h.runtime.onSessionEvent(h.agent.session as never, done as never)
    await h.flush()
    record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RUNNING')
    expect(record.attempt?.round).toBe(1)
    expect(h.agent.messages).toHaveLength(1)
    expect(h.calls.some((call) => call.op === 'pause')).toBe(false)
  })

  it('rejects model update_goal resume without lifting an owner pause', async () => {
    const goal = createGoal({ phase: 'paused', revision: 2 })
    const store = new MemoryRecordStore()
    await store.put({
      ...createRecord('session-1', goal, T0 - 10),
      state: 'PAUSED',
      pausedAt: T0 - 10,
      nextAction: undefined,
    })
    const h = createHarness({ store, goal: { phase: 'paused', revision: 2 } })
    await h.runtime.attach(h.agent as never)
    await h.flush()
    let nextCalled = 0
    const denied = await h.runtime.preTool(
      {
        name: 'update_goal',
        agent: h.agent as never,
        arguments: { goal_id: 'goal-1', revision: 2, action: 'resume' },
      } as never,
      async () => {
        nextCalled += 1
        return { kind: 'allow' }
      },
    )
    expect(denied.kind).toBe('deny')
    expect(nextCalled).toBe(0)
    expect(h.calls.some((call) => call.op === 'resume')).toBe(false)
    expect(h.runtime.record(h.agent.id)?.state).toBe('PAUSED')
    expect(h.agent.messages).toHaveLength(0)
  })

  it('discovers a lost goal creation from the journal and from the periodic fallback', async () => {
    const journaled = createHarness()
    journaled.setGoal(undefined as never)
    await journaled.runtime.attach(journaled.agent as never)
    await journaled.flush()
    expect(journaled.runtime.record(journaled.agent.id)).toBeUndefined()
    const created = createGoal()
    journaled.setGoal(created)
    const createEvent = {
      type: 'goal/change',
      seq: 0,
      time: T0,
      data: { operation: 'create', goal: created },
    }
    journaled.agent.session.events.push(createEvent)
    journaled.runtime.onSessionEvent(journaled.agent.session as never, createEvent as never)
    await journaled.flush()
    expect(journaled.runtime.record(journaled.agent.id)?.state).toBe('RUNNING')
    expect(journaled.agent.messages).toHaveLength(1)

    const periodic = createHarness()
    periodic.setGoal(undefined as never)
    await periodic.runtime.attach(periodic.agent as never)
    await periodic.flush()
    periodic.setGoal(createGoal())
    periodic.setNow(T0 + 1000)
    const fired = await periodic.fireTimers()
    await periodic.flush()
    expect(fired).toBeGreaterThan(0)
    expect(periodic.runtime.record(periodic.agent.id)?.state).toBe('RUNNING')
    expect(periodic.agent.messages).toHaveLength(1)
  })

  it('keeps a pending verification from old revision and clears the attempt when a blocker advances revision', async () => {
    const h = createHarness({ blockerCheck: () => ({ ok: true }) })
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
    await h.flush()
    expect(h.runtime.record(h.agent.id)?.verification).toBeDefined()
    const proposal = {
      category: 'mfa',
      action: 'Approve the login MFA prompt',
      ownerOnlyReason: 'Only the owner can approve the MFA prompt',
      alternativesChecked: ['no authorized alternative exists'],
      dependentWork: ['call the protected API'],
      evidence: ['HTTP 403 mfa_required'],
      independentWorkRemaining: false,
      revision: 1,
    }
    h.setNow(T0 + 200)
    const decision = await h.runtime.preTool(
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
    expect(decision.kind).toBe('deny')
    await h.flush()
    const record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('WAITING_USER')
    expect(record.blocker?.revision).toBe(2)
    expect(record.revision).toBe(2)
    expect(record.attempt).toBeUndefined()
    expect(record.verification).toBeUndefined()
    expect(h.goal.phase).toBe('blocked')
  })

  it('continues independent work after worker evidence while preserving the protected dependency', async () => {
    let resolution: 'unresolved' | 'resolved' = 'unresolved'
    const h = createHarness({
      blockerCheck: () => ({ ok: true }),
      resolveBlocker: () => resolution,
    })
    await h.runtime.attach(h.agent as never)
    await h.flush()
    await h.admit(1)
    const proposal = {
      category: 'mfa',
      action: 'Approve the release MFA prompt',
      ownerOnlyReason: 'Only the owner can approve the MFA prompt',
      alternativesChecked: ['no authorized alternative exists'],
      dependentWork: ['publish the protected release'],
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
    await h.flush()
    expect(h.runtime.record(h.agent.id)?.state).toBe('WAITING_USER')
    const blockedRevision = h.goal.revision
    await h.runtime.notify(h.agent.id, {
      kind: 'worker-event',
      independentWork: true,
      detail: 'local test failure is independently fixable without the protected release API',
    })
    await h.flush()
    const record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RUNNING')
    expect(record.attempt?.round).toBe(2)
    expect(h.goal.phase).toBe('active')
    expect(h.goal.revision).toBeGreaterThan(blockedRevision)
    expect(record.outstandingDependency?.category).toBe('mfa')
    const text = JSON.stringify(h.agent.messages[1]?.content)
    expect(text).toContain('Outstanding owner dependency (do not perform protected action)')
    expect(text).toContain('Approve the release MFA prompt')
    resolution = 'resolved'
  })

  it('preserves a corrective action across repeated worker notifications and rejects stale attempt events', async () => {
    const h = createHarness({
      config: { retryDelaysMs: [60000, 120000], reconcileIntervalMs: 60000 },
    })
    await h.runtime.attach(h.agent as never)
    await h.flush()
    await h.admit(1)
    await h.runtime.notify(h.agent.id, {
      kind: 'worker-event',
      detail: 'external check pending',
      technicalWaitUntil: T0 + 60000,
    })
    h.setNow(T0 + 100)
    await h.endTurn(1, { kind: 'max-tokens' })
    let record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RETRY_WAIT')
    expect(record.nextAction).toContain('Restore working context')
    h.setNow(T0 + 200)
    await h.runtime.notify(h.agent.id, {
      kind: 'worker-event',
      detail: 'worker still pending',
      technicalWaitUntil: T0 + 60000,
    })
    await h.flush()
    record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.nextAction).toContain('Restore working context')
    h.setNow(record.nextDueAt as number)
    await h.fireTimers()
    await h.flush()
    await h.admit(2)
    record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(JSON.stringify(h.agent.messages[1]?.content)).toContain('Restore working context')
    expect(record.attempt?.round).toBe(2)
    h.setNow(T0 + 70000)
    const staleAttempt = record.attempt?.id
    await h.runtime.notify(h.agent.id, {
      kind: 'worker-event',
      attemptId: 'older-attempt',
      detail: 'stale late notification',
      technicalWaitUntil: T0 + 900000,
    })
    await h.flush()
    const afterStale = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(afterStale.attempt?.id).toBe(staleAttempt)
    expect(afterStale.technicalWaitUntil).toBeUndefined()
    expect(afterStale.nextDueAt).toBeUndefined()
  })

  it('keeps parent settlement notices inside the controller without starting a separate turn', async () => {
    const h = createHarness({
      config: { retryDelaysMs: [60000], reconcileIntervalMs: 60000 },
    })
    await h.runtime.attach(h.agent as never)
    await h.flush()
    await h.admit(1)
    await h.endTurn(1, {
      kind: 'error',
      error: { code: 'PROVIDER_ERROR', message: 'worker provider failed' },
    })
    expect(h.runtime.record(h.agent.id)?.state).toBe('RETRY_WAIT')
    const notice = {
      id: 'child-notice-1',
      role: 'user',
      content: [{ type: 'text', text: 'child finished with report contents' }],
      source: {
        kind: 'subagent-settled',
        form: 'notice',
        senderSessionId: 'child-1',
        summary: 'Background subagent finished',
        stopReason: 'completed',
      },
    }
    h.agent.inbox.nextTurn.push({ id: notice.id })
    h.runtime.onInboxInserted(h.agent as never, notice as never)
    await h.flush()
    expect(h.agent.inbox.nextTurn.some((entry) => entry.id === notice.id)).toBe(false)
    expect(h.agent.messages).toHaveLength(1)
    const record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RETRY_WAIT')
    expect(record.nextDueAt).toBe(T0 + 60000)
    expect(record.progress.join(' ')).toContain('child finished with report contents')

    let directNext = 0
    const direct = await h.runtime.preStep(
      { agent: h.agent as never, messages: [notice as never] },
      async () => {
        directNext += 1
        return { kind: 'enter', messages: [notice as never] }
      },
    )
    expect(direct).toEqual({ kind: 'reject' })
    expect(directNext).toBe(0)
    await h.flush()
    expect(h.agent.messages).toHaveLength(1)
    expect((h.runtime.record(h.agent.id) as ExecutionRecord).progress.join(' ')).toContain(
      'Background subagent finished',
    )

    const running = {
      ...notice,
      id: 'child-notice-2',
    }
    h.agent.inbox.nextStep.push({ id: running.id })
    h.runtime.onInboxInserted(h.agent as never, running as never)
    expect(h.agent.inbox.nextStep.some((entry) => entry.id === running.id)).toBe(true)

    const ordinary = createHarness()
    ordinary.setGoal(undefined as never)
    await ordinary.runtime.attach(ordinary.agent as never)
    await ordinary.flush()
    const undelivered = { ...notice, id: 'child-notice-3' }
    ordinary.agent.inbox.nextTurn.push({ id: undelivered.id })
    ordinary.runtime.onInboxInserted(ordinary.agent as never, undelivered as never)
    expect(ordinary.agent.inbox.nextTurn.some((entry) => entry.id === undelivered.id)).toBe(true)

    const active = createHarness()
    await active.runtime.attach(active.agent as never)
    await active.flush()
    await active.admit(1)
    let activeNext = 0
    const delivered = await active.runtime.preStep(
      { agent: active.agent as never, messages: [{ ...notice, id: 'child-notice-4' } as never] },
      async () => {
        activeNext += 1
        return { kind: 'enter', messages: [{ ...notice, id: 'child-notice-4' } as never] }
      },
    )
    expect(delivered).toMatchObject({ kind: 'enter' })
    expect(activeNext).toBe(1)
  })

  it('formats corrupt persisted retry times safely in the /goal command extension and recovers from the journal', async () => {
    const goal = createGoal({ roundsStarted: 1 })
    const h = createHarness({ goal: { roundsStarted: 1 } })
    await h.store.put({
      ...createRecord('session-1', goal, T0),
      state: 'RETRY_WAIT',
      nextDueAt: 10_000_000_000_000_000,
    })
    const events = h.agent.session.events
    events.push(
      { type: 'turn/start', seq: events.length, time: T0, data: { turn: 1 } },
      {
        type: 'user/message',
        seq: events.length,
        time: T0,
        data: {
          id: 'recovered-round',
          role: 'user',
          content: [{ type: 'text', text: 'goal round' }],
          source: { kind: 'goal', goalId: 'goal-1', revision: 1, round: 1 },
        },
      },
      {
        type: 'turn/end',
        seq: events.length,
        time: T0,
        data: {
          turn: 1,
          reason: {
            kind: 'error',
            error: { code: 'RATE_LIMIT', message: 'slow down', providerRetryAfterMs: 60000 },
          },
        },
      },
    )
    h.setNow(T0 + 1000)
    await h.runtime.attach(h.agent as never)
    await h.flush()
    const record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RETRY_WAIT')
    expect(record.nextDueAt).toBe(T0 + 60000)
    expect(h.store.get(h.agent.id)?.nextDueAt).toBe(T0 + 60000)
    expect(h.runtime.status(h.agent.id).nextDueAt).toBe(T0 + 60000)
    expect(() => new Date(record.nextDueAt as number).toISOString()).not.toThrow()

    const calls: Array<{ line: string }> = []
    const execute = async (_agent: unknown, line: string) => {
      calls.push({ line })
      return {
        commandId: 'cmd-1',
        result: { kind: 'success' as const, text: 'Goal created\nStatus: active' },
      }
    }
    const commands = { execute }
    let cleanup: (() => void) | undefined
    installGoalStatusExtension(
      {
        get: (name: string) => (name === 'commands' ? commands : undefined),
        effect: (callback: () => () => void) => {
          cleanup = callback()
        },
      } as never,
      {
        status: () => ({ state: 'RETRY_WAIT', phase: 'active', nextDueAt: 10_000_000_000_000_000 }),
      } as never,
    )
    const bad = await (
      commands.execute as never as (
        agent: unknown,
        line: string,
        attachments: unknown[],
        signal: AbortSignal,
      ) => Promise<{ result: { text: string } }>
    )(h.agent, '/goal', [], new AbortController().signal)
    expect(bad.result.text).toBe('Goal created\nStatus: active\nExecution: RETRY_WAIT')
    expect(calls).toHaveLength(1)
    cleanup?.()
    expect(commands.execute).toBe(execute)
  })

  it('restricts evaluator children to read-only tools before their first step and fails closed', () => {
    const handlers: Array<(payload: { agent: unknown }) => unknown> = []
    const restricted: unknown[] = []
    installEvaluatorScope(
      {
        on: (name: string, callback: (payload: { agent: unknown }) => unknown) => {
          if (name === 'agent/created') handlers.push(callback)
        },
      } as never,
      'goal-evaluator',
    )
    const parentTools = {
      write: true,
      edit: true,
      restrict: (options: unknown) => {
        restricted.push(options)
        return () => undefined
      },
    }
    const child = {
      session: { header: { origin: 'subagent', agentPreset: 'goal-evaluator' } },
      ctx: { tools: parentTools },
    }
    expect(() => handlers[0]?.({ agent: child })).not.toThrow()
    expect(restricted).toEqual([{ allow: [...EVALUATOR_TOOLS] }])
    expect(EVALUATOR_TOOLS).toEqual(['read', 'grep', 'glob'])
    expect(() =>
      handlers[0]?.({
        agent: {
          session: { header: { origin: 'subagent', agentPreset: 'goal-evaluator' } },
          ctx: { tools: {} },
        },
      }),
    ).toThrow(/evaluator scope restriction failed/u)
    expect(() =>
      handlers[0]?.({
        agent: {
          session: { header: { origin: 'subagent', agentPreset: 'goal-evaluator' } },
          ctx: {
            tools: {
              restrict: () => {
                throw new Error('restriction refused')
              },
            },
          },
        },
      }),
    ).toThrow(/restriction refused/u)
    expect(() =>
      handlers[0]?.({
        agent: {
          session: { header: { origin: 'root', agentPreset: 'goal-evaluator' } },
          ctx: { tools: {} },
        },
      }),
    ).not.toThrow()
  })

  it('does not re-run the owner evaluator on multiple passive timers after an insufficient reply', async () => {
    let activations = 0
    const agent = {
      id: 'session-1',
      session: {
        header: { cwd: '/fake/workspace' },
        snapshotEvents: () => [
          {
            type: 'user/message',
            seq: 1,
            time: T0 + 10,
            data: {
              id: 'owner-reply-1',
              role: 'user',
              content: [{ type: 'text', text: 'I am still working on that.' }],
              source: { kind: 'user' },
            },
          },
        ],
      },
    }
    const services = createGoalEvaluatorServices({
      policy: { provider: 'spawn', preset: 'goal-evaluator' },
      timeoutMs: 500,
      probes: [],
      getAgent: () => agent,
      getSubagents: () => ({
        getProvider: () => ({
          name: 'spawn',
          capabilities: { agentPreset: true, agentOptions: true },
          inheritsParentContext: false,
        }),
        startActivation: () => {
          activations += 1
          return Promise.resolve({
            result: Promise.resolve({
              output: [
                {
                  type: 'text',
                  text: JSON.stringify({
                    resolved: false,
                    reason: 'The owner did not supply the registration number',
                  }),
                },
              ],
              stopReason: 'completed',
            }),
            dispose: () => undefined,
          })
        },
      }),
      mechanicalVerify: () => ({ verified: false }),
    })
    const h = createHarness({
      blockerCheck: () => ({ ok: true }),
      resolveBlocker: (input: unknown) => {
        const request = input as {
          agent: unknown
          blocker: NonNullable<ExecutionRecord['blocker']>
          event: unknown
        }
        return services.blockerResolver.resolve(request)
      },
      config: { reconcileIntervalMs: 1000 },
    })
    await h.runtime.attach(h.agent as never)
    await h.flush()
    await h.admit(1)
    const proposal = {
      category: 'owner-held-data',
      action: 'Owner must provide the project registration number',
      ownerOnlyReason: 'The registration number is held only by the owner',
      alternativesChecked: ['no authorized alternative source exists'],
      dependentWork: ['submit the registration form'],
      evidence: ['the form requires the registration number'],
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
    await h.flush()
    expect(h.runtime.record(h.agent.id)?.state).toBe('WAITING_USER')
    const ownerMessage = {
      type: 'user/message',
      seq: h.agent.session.events.length,
      time: T0 + 100,
      data: {
        id: 'owner-reply-1',
        role: 'user',
        content: [{ type: 'text', text: 'I am still working on that.' }],
        source: { kind: 'user' },
      },
    }
    h.agent.session.events.push(ownerMessage)
    for (let timer = 1; timer <= 3; timer += 1) {
      h.setNow(T0 + timer * 1000)
      await h.fireTimers()
      await h.flush()
    }
    expect(h.runtime.record(h.agent.id)?.state).toBe('WAITING_USER')
    expect(activations).toBe(1)
  })

  it('does not let a read before a write clear restored max-tokens uncertainty', async () => {
    const h = createHarness({ goal: { roundsStarted: 1 } })
    const events = h.agent.session.events
    events.push(
      { type: 'turn/start', seq: events.length, time: T0, data: { turn: 1 } },
      {
        type: 'user/message',
        seq: events.length,
        time: T0,
        data: {
          id: 'goal-round-1',
          role: 'user',
          content: [{ type: 'text', text: 'goal round' }],
          source: { kind: 'goal', goalId: 'goal-1', revision: 1, round: 1 },
        },
      },
      {
        type: 'tool/call',
        seq: events.length,
        time: T0 + 1,
        data: {
          callId: 'read-before',
          name: 'read',
          arguments: JSON.stringify({ file_path: 'a.txt' }),
        },
      },
      {
        type: 'tool/result',
        seq: events.length,
        time: T0 + 2,
        data: { message: { toolCallId: 'read-before', isError: false, content: [] } },
      },
      {
        type: 'tool/call',
        seq: events.length,
        time: T0 + 3,
        data: {
          callId: 'write-after',
          name: 'write',
          arguments: JSON.stringify({ file_path: 'a.txt', content: 'changed' }),
        },
      },
      {
        type: 'tool/result',
        seq: events.length,
        time: T0 + 4,
        data: { message: { toolCallId: 'write-after', isError: false, content: [] } },
      },
      {
        type: 'turn/end',
        seq: events.length,
        time: T0 + 5,
        data: { turn: 1, reason: { kind: 'max-tokens' } },
      },
    )
    h.setNow(T0 + 10)
    await h.runtime.attach(h.agent as never)
    await h.flush()
    const record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.uncertainEffects).toEqual([
      expect.objectContaining({ tool: 'write', resource: 'a.txt' }),
    ])
    const repeat = await h.runtime.preTool(
      {
        name: 'write',
        agent: h.agent as never,
        arguments: { file_path: 'a.txt', content: 'again' },
      } as never,
      async () => ({ kind: 'allow' }),
    )
    expect(repeat.kind).toBe('deny')
  })

  it('restores the full structured blocker action instead of truncating at sentence punctuation', async () => {
    const h = createHarness({
      blockerCheck: () => ({ ok: true }),
      resolveBlocker: () => 'unresolved',
    })
    await h.runtime.attach(h.agent as never)
    await h.flush()
    await h.admit(1)
    const action = 'Approve the login prompt. Use only request 1234'
    const proposal = {
      category: 'mfa',
      action,
      ownerOnlyReason: 'Only the owner controls the MFA device. Use the registered phone.',
      alternativesChecked: ['no authorized local bypass exists'],
      dependentWork: ['submit the protected request'],
      evidence: ['portal returned HTTP 403 mfa_required'],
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
    await h.flush()
    expect(h.runtime.record(h.agent.id)?.state).toBe('WAITING_USER')
    const blockedGoal = JSON.parse(JSON.stringify(h.goal)) as GoalView
    const seen: Array<{ action: string; category: string }> = []
    const restarted = createHarness({
      goal: blockedGoal,
      resolveBlocker: (input: unknown) => {
        const request = input as { blocker: { action: string; category: string } }
        seen.push({ action: request.blocker.action, category: request.blocker.category })
        return request.blocker.action === action && request.blocker.category === 'mfa'
          ? 'resolved'
          : 'unresolved'
      },
    })
    restarted.agent.session.events.push(...h.agent.session.events)
    await restarted.runtime.attach(restarted.agent as never)
    await restarted.flush()
    expect(seen).toContainEqual({ action, category: 'mfa' })
    expect(seen.every((entry) => entry.action === action)).toBe(true)
    const record = restarted.runtime.record(restarted.agent.id) as ExecutionRecord
    expect(record.state).toBe('RUNNING')
    expect(record.blocker).toBeUndefined()
  })

  it('scopes an unfinished owner resume to its goal and lets a later successful resume win', async () => {
    const goal = createGoal({ phase: 'paused', revision: 2 })
    const store = new MemoryRecordStore()
    await store.put({
      ...createRecord('session-1', goal, T0 - 10),
      state: 'PAUSED',
      pausedAt: T0 - 10,
      stoppedAt: T0 - 10,
      nextAction: undefined,
      lastDecision: { at: T0 - 10, code: 'owner-stop', reason: 'owner stopped goal execution' },
    })
    const h = createHarness({ store, goal: { phase: 'paused', revision: 2 } })
    const events = h.agent.session.events
    events.push(
      {
        type: 'goal/change',
        seq: events.length,
        time: T0 - 30,
        data: {
          operation: 'create',
          goal: {
            id: 'goal-1',
            revision: 1,
            phase: 'active',
            objective: 'Reach verified completion',
          },
        },
      },
      { type: 'turn/start', seq: events.length, time: T0 - 29, data: { turn: 1 } },
      {
        type: 'user/message',
        seq: events.length,
        time: T0 - 28,
        data: { source: { kind: 'goal', goalId: 'goal-1', revision: 1, round: 1 } },
      },
      {
        type: 'turn/end',
        seq: events.length,
        time: T0 - 27,
        data: { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } },
      },
      {
        type: 'goal/change',
        seq: events.length,
        time: T0 - 26,
        data: { operation: 'pause', goal: { id: 'goal-1', revision: 2, phase: 'paused' } },
      },
    )
    await h.runtime.attach(h.agent as never)
    await h.flush()
    const push = (event: Record<string, unknown>) => {
      const full = { ...event, seq: events.length, time: T0 }
      events.push(full)
      h.runtime.onSessionEvent(h.agent.session as never, full as never)
    }
    push({
      type: 'command/run',
      data: { commandId: 'cmd-old', name: 'goal', args: ' resume', source: { kind: 'user' } },
    })
    const rev3 = createGoal({ revision: 3 })
    h.setGoal(rev3)
    push({ type: 'goal/change', data: { operation: 'resume', goal: rev3 } })
    await h.flush()
    expect(h.runtime.record(h.agent.id)?.state).toBe('PAUSED')
    expect(h.agent.messages).toHaveLength(0)
    push({
      type: 'command/run',
      data: { commandId: 'cmd-new', name: 'goal', args: ' resume', source: { kind: 'user' } },
    })
    const rev4 = createGoal({ revision: 4 })
    h.setGoal(rev4)
    push({ type: 'goal/change', data: { operation: 'resume', goal: rev4 } })
    await h.flush()
    expect(h.runtime.record(h.agent.id)?.state).toBe('PAUSED')
    expect(h.agent.messages).toHaveLength(0)
    push({ type: 'command/done', data: { commandId: 'cmd-new', kind: 'success' } })
    await h.flush()
    const record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RUNNING')
    expect(h.agent.messages).toHaveLength(1)
    expect(h.calls.some((call) => call.op === 'pause')).toBe(false)
  })

  it('ends an interrupted resume scope on clear and starts the replacement goal', async () => {
    const h = createHarness({ goal: { revision: 1, phase: 'active' } })
    const events = h.agent.session.events
    const goalA = createGoal({ id: 'goal-a', revision: 1, phase: 'active' })
    const activeA = createGoal({ id: 'goal-a', revision: 3, phase: 'active' })
    const goalB = createGoal({ id: 'goal-b', revision: 1, phase: 'active' })
    events.push(
      { type: 'goal/change', seq: 0, time: T0 - 20, data: { operation: 'create', goal: goalA } },
      {
        type: 'command/run',
        seq: 1,
        time: T0 - 19,
        data: { commandId: 'cmd-a', name: 'goal', args: ' resume', source: { kind: 'user' } },
      },
      {
        type: 'goal/change',
        seq: 2,
        time: T0 - 18,
        data: { operation: 'resume', goal: activeA },
      },
      {
        type: 'goal/change',
        seq: 3,
        time: T0 - 17,
        data: { operation: 'clear', cleared: { id: 'goal-a', revision: 4 } },
      },
      { type: 'goal/change', seq: 4, time: T0 - 16, data: { operation: 'create', goal: goalB } },
    )
    h.setGoal(goalB)
    await h.runtime.attach(h.agent as never)
    await h.flush()
    const record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.goalId).toBe('goal-b')
    expect(record.state).toBe('RUNNING')
    expect(h.agent.messages).toHaveLength(1)
    expect(h.agent.messages[0]?.source.goalId).toBe('goal-b')
  })

  it('keeps read-only /goal status free of observer calls, mutations, or goal rounds', async () => {
    let resolution: 'unresolved' | 'resolved' = 'unresolved'
    const h = createHarness({
      blockerCheck: () => ({ ok: true }),
      resolveBlocker: () => resolution,
    })
    await h.runtime.attach(h.agent as never)
    await h.flush()
    await h.admit(1)
    const proposal = {
      category: 'mfa',
      action: 'Approve the MFA prompt',
      ownerOnlyReason: 'Only the owner can approve MFA',
      alternativesChecked: ['no authorized bypass exists'],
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
    await h.flush()
    expect(h.runtime.record(h.agent.id)?.state).toBe('WAITING_USER')
    resolution = 'resolved'
    const before = JSON.stringify(h.runtime.record(h.agent.id))
    const writesBefore = h.putOrder.filter((entry) => entry === 'put').length
    const callsBefore = h.calls.length
    const messagesBefore = h.agent.messages.length
    const runEvent = {
      type: 'command/run',
      seq: h.agent.session.events.length,
      time: T0 + 100,
      data: { commandId: 'cmd-status', name: 'goal', args: '', source: { kind: 'user' } },
    }
    const doneEvent = {
      type: 'command/done',
      seq: h.agent.session.events.length + 1,
      time: T0 + 101,
      data: { commandId: 'cmd-status', kind: 'success' },
    }
    h.agent.session.events.push(runEvent, doneEvent)
    h.runtime.onSessionEvent(h.agent.session as never, runEvent as never)
    h.runtime.onSessionEvent(h.agent.session as never, doneEvent as never)
    await h.flush()
    expect(JSON.stringify(h.runtime.record(h.agent.id))).toBe(before)
    expect(h.putOrder.filter((entry) => entry === 'put').length).toBe(writesBefore)
    expect(h.calls.length).toBe(callsBefore)
    expect(h.agent.messages).toHaveLength(messagesBefore)
  })

  it('invalidates a stale owner-action block after objective edit when recovering without a record', async () => {
    const edited = createGoal({
      revision: 3,
      objective: 'Write a local summary only',
      phase: 'blocked',
      blockedReason: {
        code: 'owner-action-required',
        message:
          'Owner action required (mfa): Confirm login. Only the owner can confirm login. Evidence: mfa_required.',
      },
      roundsStarted: 1,
      maxGoalRounds: 10,
    })
    const h = createHarness({ goal: edited })
    const events = h.agent.session.events
    events.push(
      {
        type: 'goal/change',
        seq: 0,
        time: T0 - 30,
        data: {
          operation: 'create',
          goal: { id: 'goal-1', revision: 1, phase: 'active', objective: 'Publish release' },
        },
      },
      {
        type: 'goal/change',
        seq: 1,
        time: T0 - 20,
        data: {
          operation: 'block',
          goal: {
            id: 'goal-1',
            revision: 2,
            phase: 'blocked',
            objective: 'Publish release',
            blockedReason: edited.blockedReason,
          },
        },
      },
      {
        type: 'goal/change',
        seq: 2,
        time: T0 - 10,
        data: {
          operation: 'edit',
          goal: {
            id: 'goal-1',
            revision: 3,
            phase: 'blocked',
            objective: edited.objective,
            blockedReason: edited.blockedReason,
          },
        },
      },
    )
    await h.runtime.attach(h.agent as never)
    await h.flush()
    const record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RUNNING')
    expect(record.blocker).toBeUndefined()
    expect(h.goal.phase).toBe('active')
    expect(JSON.stringify(h.agent.messages[0]?.content)).toContain('Write a local summary only')
  })

  it('projects owner Stop on a blocked exhausted goal to paused using real Goal Service transitions', async () => {
    const blocked = createGoal({
      phase: 'blocked',
      revision: 2,
      roundsStarted: 1,
      maxGoalRounds: 1,
      blockedReason: {
        code: 'owner-action-required',
        message:
          'Owner action required (mfa): Approve MFA. Only the owner can approve MFA. Evidence: mfa_required.',
      },
    })
    const h = createHarness({
      goal: blocked,
      strictTransitions: true,
      resolveBlocker: () => 'unresolved',
    })
    const events = h.agent.session.events
    events.push(
      {
        type: 'goal/change',
        seq: 0,
        time: T0 - 20,
        data: {
          operation: 'create',
          goal: { id: 'goal-1', revision: 1, phase: 'active', objective: blocked.objective },
        },
      },
      { type: 'turn/start', seq: 1, time: T0 - 19, data: { turn: 1 } },
      {
        type: 'user/message',
        seq: 2,
        time: T0 - 18,
        data: { source: { kind: 'goal', goalId: 'goal-1', revision: 1, round: 1 } },
      },
      {
        type: 'turn/end',
        seq: 3,
        time: T0 - 17,
        data: { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } },
      },
      {
        type: 'goal/change',
        seq: 4,
        time: T0 - 16,
        data: { operation: 'block', goal: blocked },
      },
    )
    await h.runtime.attach(h.agent as never)
    await h.flush()
    const record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('PAUSED')
    expect(h.goal.phase).toBe('paused')
    expect(h.goal.maxGoalRounds).toBe(1)
    expect(h.agent.messages).toHaveLength(0)
  })

  it('raises the technical ceiling and resumes automatically when MFA resolves on an exhausted goal', async () => {
    const blocked = createGoal({
      phase: 'blocked',
      revision: 2,
      roundsStarted: 1,
      maxGoalRounds: 1,
      blockedReason: {
        code: 'owner-action-required',
        message:
          'Owner action required (mfa): Approve MFA. Only the owner can approve MFA. Evidence: mfa_required.',
      },
    })
    const h = createHarness({
      goal: blocked,
      strictTransitions: true,
      resolveBlocker: () => 'resolved',
    })
    await h.runtime.attach(h.agent as never)
    await h.flush()
    const record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RUNNING')
    expect(record.attempt?.round).toBe(2)
    expect(record.blocker).toBeUndefined()
    expect(h.goal.phase).toBe('active')
    expect(h.goal.maxGoalRounds).toBe(1001)
    expect(h.agent.messages).toHaveLength(1)
  })

  it('persists a quota retry recovered through preTool before the deferred startup runs', async () => {
    const h = createHarness({ goal: { roundsStarted: 1 } })
    const events = h.agent.session.events
    events.push(
      { type: 'turn/start', seq: events.length, time: T0, data: { turn: 1 } },
      {
        type: 'user/message',
        seq: events.length,
        time: T0,
        data: {
          id: 'recovered-round',
          role: 'user',
          content: [{ type: 'text', text: 'goal round' }],
          source: { kind: 'goal', goalId: 'goal-1', revision: 1, round: 1 },
        },
      },
      {
        type: 'turn/end',
        seq: events.length,
        time: T0,
        data: {
          turn: 1,
          reason: {
            kind: 'error',
            error: { code: 'RATE_LIMIT', message: 'slow down', providerRetryAfterMs: 60000 },
          },
        },
      },
    )
    h.setNow(T0 + 30000)
    await h.runtime.attach(h.agent as never)
    const decision = await h.runtime.preTool(
      {
        name: 'read',
        agent: h.agent as never,
        arguments: { file_path: 'read-only.txt' },
      } as never,
      async () => ({ kind: 'allow' }),
    )
    expect(decision).toEqual({ kind: 'allow' })
    await h.flush()
    const persisted = h.store.get(h.agent.id)
    expect(persisted?.state).toBe('RETRY_WAIT')
    expect(persisted?.nextDueAt).toBe(T0 + 60000)
  })

  it('preserves ordinary parent settlement delivery after the controlled goal is completed', async () => {
    const h = createHarness({ goal: { phase: 'complete', revision: 2 } })
    await h.runtime.attach(h.agent as never)
    await h.flush()
    expect(h.runtime.record(h.agent.id)?.state).toBe('COMPLETED')
    const notice = {
      id: 'completed-child-notice',
      role: 'user',
      content: [{ type: 'text', text: 'ordinary follow-up result after completed goal' }],
      source: {
        kind: 'subagent-settled',
        form: 'notice',
        senderSessionId: 'child-after-complete',
        summary: 'Background subagent finished',
        stopReason: 'completed',
      },
    }
    h.agent.inbox.nextTurn.push({ id: notice.id })
    h.runtime.onInboxInserted(h.agent as never, notice as never)
    expect(h.agent.inbox.nextTurn.some((entry) => entry.id === notice.id)).toBe(true)
    let nextCalled = 0
    const delivered = await h.runtime.preStep(
      { agent: h.agent as never, messages: [notice as never] },
      async () => {
        nextCalled += 1
        return { kind: 'enter', messages: [notice as never] }
      },
    )
    expect(delivered).toMatchObject({ kind: 'enter' })
    expect(nextCalled).toBe(1)
    expect(h.runtime.record(h.agent.id)?.progress).toEqual([])
  })

  it('keeps WAITING_USER when a parent subagent result reports no independent work', async () => {
    const h = createHarness({ blockerCheck: () => ({ ok: true }) })
    await h.runtime.attach(h.agent as never)
    await h.flush()
    await h.admit(1)
    await h.runtime.preTool(
      {
        name: 'update_goal',
        agent: h.agent as never,
        arguments: {
          goal_id: 'goal-1',
          revision: 1,
          action: 'blocked',
          blocked_reason: JSON.stringify({
            category: 'mfa',
            action: 'Approve the MFA prompt',
            ownerOnlyReason: 'Only the owner can approve the MFA prompt',
            alternativesChecked: ['no authorized bypass exists'],
            dependentWork: ['publish the protected release'],
            evidence: ['portal returned mfa_required'],
            independentWorkRemaining: false,
            revision: 1,
          }),
        },
      } as never,
      async () => ({ kind: 'allow' }),
    )
    await h.flush()
    expect(h.runtime.record(h.agent.id)?.state).toBe('WAITING_USER')
    const notice = {
      id: 'blocked-child-notice',
      role: 'user',
      content: [
        { type: 'text', text: 'Still blocked on the same MFA. No independent work remains.' },
      ],
      source: {
        kind: 'subagent-settled',
        form: 'notice',
        senderSessionId: 'blocked-child',
        summary: 'Background subagent finished',
        stopReason: 'completed',
      },
    }
    h.agent.inbox.nextTurn.push({ id: notice.id })
    h.runtime.onInboxInserted(h.agent as never, notice as never)
    await h.flush()
    const record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('WAITING_USER')
    expect(record.blocker?.category).toBe('mfa')
    expect(record.progress.join(' ')).toContain('No independent work remains')
    expect(h.agent.messages).toHaveLength(1)
    expect(h.calls.some((call) => call.op === 'resume')).toBe(false)
  })

  it('denies repeating an interrupted write even after an earlier read of the same resource', async () => {
    const h = createHarness({ goal: { roundsStarted: 1 } })
    const events = h.agent.session.events
    events.push(
      { type: 'turn/start', seq: events.length, time: T0, data: { turn: 1 } },
      {
        type: 'user/message',
        seq: events.length,
        time: T0,
        data: {
          id: 'round-read-interrupt',
          role: 'user',
          content: [{ type: 'text', text: 'goal' }],
          source: { kind: 'goal', goalId: 'goal-1', revision: 1, round: 1 },
        },
      },
      {
        type: 'tool/call',
        seq: events.length,
        time: T0 + 1,
        data: { callId: 'read-a', name: 'read', arguments: JSON.stringify({ file_path: 'a.txt' }) },
      },
      {
        type: 'tool/result',
        seq: events.length,
        time: T0 + 2,
        data: { message: { toolCallId: 'read-a', isError: false, content: [] } },
      },
      {
        type: 'tool/call',
        seq: events.length,
        time: T0 + 3,
        data: {
          callId: 'write-a',
          name: 'write',
          arguments: JSON.stringify({ file_path: 'a.txt', content: 'x' }),
        },
      },
      {
        type: 'tool/result',
        seq: events.length,
        time: T0 + 4,
        data: {
          message: {
            toolCallId: 'write-a',
            isError: true,
            id: 'interrupted-tool-result-1',
            content: [{ type: 'text', text: 'interrupted' }],
          },
        },
      },
      {
        type: 'turn/end',
        seq: events.length,
        time: T0 + 5,
        data: { turn: 1, reason: { kind: 'aborted', reason: { kind: 'hook' } } },
      },
    )
    await h.runtime.attach(h.agent as never)
    await h.flush()
    const record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.uncertainEffects).toEqual([
      expect.objectContaining({ tool: 'write', resource: 'a.txt' }),
    ])
    const repeat = await h.runtime.preTool(
      {
        name: 'write',
        agent: h.agent as never,
        arguments: { file_path: 'a.txt', content: 'x' },
      } as never,
      async () => ({ kind: 'allow' }),
    )
    expect(repeat.kind).toBe('deny')
  })

  it('does not confirm a truncated legacy blocker action from Goal Service recovery', async () => {
    const seen: string[] = []
    const h = createHarness({
      goal: {
        phase: 'blocked',
        revision: 2,
        blockedReason: {
          code: 'owner-action-required',
          message:
            'Owner action required (mfa): Approve the login prompt. Use only request 1234. Only the owner controls the MFA device. Evidence: mfa_required.',
        },
      },
      resolveBlocker: (input: unknown) => {
        seen.push((input as { blocker: { action: string } }).blocker.action)
        return 'unresolved'
      },
    })
    await h.runtime.attach(h.agent as never)
    await h.flush()
    const record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('WAITING_USER')
    expect(record.blocker?.action).toContain('Approve the login prompt. Use only request 1234')
    expect(seen.every((action) => action.includes('Use only request 1234'))).toBe(true)
    expect(h.calls.some((call) => call.op === 'resume')).toBe(false)
  })

  it('invalidates a persisted stale blocker on objective edit at the same revision', async () => {
    const oldMessage =
      'Owner action required (mfa): Confirm login. Only the owner can confirm login. Evidence: mfa_required.'
    const edited = createGoal({
      revision: 3,
      objective: 'Write an offline summary only',
      phase: 'blocked',
      roundsStarted: 1,
      maxGoalRounds: 10,
      blockedReason: { code: 'owner-action-required', message: oldMessage },
    })
    const store = new MemoryRecordStore()
    const stale: ExecutionRecord = {
      ...createRecord('session-1', edited, T0 - 5),
      state: 'WAITING_USER',
      blocker: {
        category: 'mfa',
        action: 'Confirm login',
        ownerOnlyReason: 'Only the owner can confirm login',
        alternativesChecked: ['no authorized bypass exists'],
        dependentWork: ['publish the release'],
        evidence: ['mfa_required'],
        validatedAt: T0 - 4,
        revision: 3,
      },
      lastDecision: { at: T0 - 4, code: 'waiting-user', reason: 'validated mfa' },
    }
    await store.put(stale)
    const h = createHarness({ goal: edited, store })
    const events = h.agent.session.events
    events.push(
      {
        type: 'goal/change',
        seq: 0,
        time: T0 - 30,
        data: {
          operation: 'create',
          goal: { id: 'goal-1', revision: 1, phase: 'active', objective: 'Publish release' },
        },
      },
      {
        type: 'goal/change',
        seq: 1,
        time: T0 - 20,
        data: {
          operation: 'block',
          goal: { id: 'goal-1', revision: 2, phase: 'blocked', objective: 'Publish release' },
        },
      },
      {
        type: 'goal/change',
        seq: 2,
        time: T0 - 10,
        data: {
          operation: 'edit',
          goal: { id: 'goal-1', revision: 3, phase: 'blocked', objective: edited.objective },
        },
      },
    )
    await h.runtime.attach(h.agent as never)
    await h.flush()
    const record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RUNNING')
    expect(record.blocker).toBeUndefined()
    expect(record.objective).toBe('Write an offline summary only')
    expect(h.goal.phase).toBe('active')
  })

  it('retries a failed owner resume with backoff and never restores the old blocker', async () => {
    const edited = createGoal({
      revision: 3,
      objective: 'Write offline notes only',
      phase: 'blocked',
      roundsStarted: 1,
      maxGoalRounds: 10,
      blockedReason: {
        code: 'owner-action-required',
        message:
          'Owner action required (mfa): Confirm old login. Only the owner can confirm old login. Evidence: mfa_required.',
      },
    })
    const h = createHarness({
      goal: edited,
      strictTransitions: true,
      failResume: 1,
      resolveBlocker: () => 'resolved',
    })
    const events = h.agent.session.events
    events.push(
      {
        type: 'goal/change',
        seq: 0,
        time: T0 - 20,
        data: {
          operation: 'create',
          goal: { id: 'goal-1', revision: 1, phase: 'active', objective: 'Publish release' },
        },
      },
      {
        type: 'goal/change',
        seq: 1,
        time: T0 - 10,
        data: {
          operation: 'block',
          goal: { id: 'goal-1', revision: 2, phase: 'blocked', objective: 'Publish release' },
        },
      },
      {
        type: 'goal/change',
        seq: 2,
        time: T0 - 5,
        data: {
          operation: 'edit',
          goal: { id: 'goal-1', revision: 3, phase: 'blocked', objective: edited.objective },
        },
      },
    )
    await h.runtime.attach(h.agent as never)
    await h.flush()
    let record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RETRY_WAIT')
    expect(record.pendingGoalAction).toEqual({ kind: 'resume' })
    expect(record.nextDueAt).toBeGreaterThan(T0)
    expect(h.goal.phase).toBe('blocked')
    expect(h.agent.messages).toHaveLength(0)
    h.setNow(record.nextDueAt as number)
    await h.fireTimers()
    await h.flush()
    record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RUNNING')
    expect(record.blocker).toBeUndefined()
    expect(h.agent.messages).toHaveLength(1)
  })

  it('persists temporary Stop cap restoration, survives restart, and restores the explicit limit', async () => {
    const blocked = createGoal({
      phase: 'blocked',
      revision: 2,
      roundsStarted: 1,
      maxGoalRounds: 1,
      blockedReason: {
        code: 'owner-action-required',
        message:
          'Owner action required (mfa): Approve MFA. Only the owner can approve MFA. Evidence: mfa_required.',
      },
    })
    const h = createHarness({
      goal: blocked,
      strictTransitions: true,
      failEditAt: 2,
      resolveBlocker: () => 'unresolved',
    })
    const events = h.agent.session.events
    events.push(
      {
        type: 'goal/change',
        seq: 0,
        time: T0 - 20,
        data: {
          operation: 'create',
          goal: { id: 'goal-1', revision: 1, phase: 'active', objective: blocked.objective },
        },
      },
      { type: 'turn/start', seq: 1, time: T0 - 19, data: { turn: 1 } },
      {
        type: 'user/message',
        seq: 2,
        time: T0 - 18,
        data: { source: { kind: 'goal', goalId: 'goal-1', revision: 1, round: 1 } },
      },
      {
        type: 'turn/end',
        seq: 3,
        time: T0 - 17,
        data: { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } },
      },
      { type: 'goal/change', seq: 4, time: T0 - 16, data: { operation: 'block', goal: blocked } },
    )
    await h.runtime.attach(h.agent as never)
    await h.flush()
    const pending = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(pending.state).toBe('PAUSED')
    expect(pending.pendingGoalAction).toEqual({ kind: 'pause' })
    expect(pending.restoreMaxGoalRounds).toBe(1)
    expect(pending.nextDueAt).toBeGreaterThan(T0)
    expect(h.goal.phase).toBe('paused')
    expect(h.goal.maxGoalRounds).toBe(2)
    const restoredStore = new MemoryRecordStore()
    await restoredStore.put(JSON.parse(JSON.stringify(pending)) as ExecutionRecord)
    const h2 = createHarness({
      goal: JSON.parse(JSON.stringify(h.goal)) as GoalView,
      store: restoredStore,
      strictTransitions: true,
      resolveBlocker: () => 'unresolved',
    })
    h2.agent.session.events.push(...(JSON.parse(JSON.stringify(events)) as typeof events))
    h2.setNow(pending.nextDueAt as number)
    await h2.runtime.attach(h2.agent as never)
    await h2.flush()
    const restored = h2.runtime.record(h2.agent.id) as ExecutionRecord
    expect(restored.state).toBe('PAUSED')
    expect(restored.pendingGoalAction).toBeUndefined()
    expect(h2.goal.phase).toBe('paused')
    expect(h2.goal.maxGoalRounds).toBe(1)
    expect(h2.agent.messages).toHaveLength(0)
  })

  it('backs off repeated technical ceiling edit failures before resuming a blocked goal', async () => {
    const h = createHarness({
      goal: {
        phase: 'blocked',
        revision: 2,
        roundsStarted: 1,
        maxGoalRounds: 1,
        blockedReason: {
          code: 'owner-action-required',
          message:
            'Owner action required (mfa): Approve MFA. Only the owner can approve MFA. Evidence: mfa_required.',
        },
      },
      strictTransitions: true,
      failEdit: 2,
      resolveBlocker: () => 'resolved',
    })
    await h.runtime.attach(h.agent as never)
    await h.flush()
    let record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RETRY_WAIT')
    expect(record.pendingGoalAction).toEqual({ kind: 'resume' })
    const firstDue = record.nextDueAt as number
    expect(firstDue).toBeGreaterThan(T0)
    expect(h.calls.filter((call) => call.op === 'edit')).toHaveLength(1)
    expect(h.agent.messages).toHaveLength(0)
    h.setNow(firstDue)
    await h.fireTimers()
    await h.flush()
    record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RETRY_WAIT')
    const secondDue = record.nextDueAt as number
    expect(secondDue).toBeGreaterThan(firstDue)
    expect(h.calls.filter((call) => call.op === 'edit')).toHaveLength(2)
    h.setNow(secondDue)
    await h.fireTimers()
    await h.flush()
    record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RUNNING')
    expect(h.goal.phase).toBe('active')
    expect(h.goal.maxGoalRounds).toBe(1001)
    expect(h.agent.messages).toHaveLength(1)
  })

  it('does not raise an owner limit while history is unavailable and never edits it after recovery', async () => {
    const h = createHarness({
      goal: {
        phase: 'blocked',
        revision: 2,
        roundsStarted: 1,
        maxGoalRounds: 1,
        blockedReason: {
          code: 'owner-action-required',
          message:
            'Owner action required (mfa): Approve MFA. Only the owner can approve MFA. Evidence: mfa_required.',
        },
      },
      strictTransitions: true,
      resolveBlocker: () => 'resolved',
    })
    const events = h.agent.session.events
    events.push(
      {
        type: 'tool/call',
        seq: 0,
        time: T0 - 30,
        data: {
          callId: 'create-1',
          name: 'create_goal',
          arguments: JSON.stringify({ objective: 'Ship', max_goal_rounds: 1 }),
        },
      },
      {
        type: 'tool/result',
        seq: 1,
        time: T0 - 29,
        data: { message: { toolCallId: 'create-1', isError: false, content: [] } },
      },
      {
        type: 'goal/change',
        seq: 2,
        time: T0 - 28,
        data: {
          operation: 'create',
          goal: { id: 'goal-1', revision: 1, phase: 'active', objective: 'Ship', maxGoalRounds: 1 },
        },
      },
    )
    const snapshot = h.agent.session.snapshotEvents
    h.agent.session.snapshotEvents = () => {
      throw new Error('journal offline')
    }
    await h.runtime.attach(h.agent as never)
    await h.flush()
    expect(h.calls.some((call) => call.op === 'edit' || call.op === 'resume')).toBe(false)
    expect(h.goal.maxGoalRounds).toBe(1)
    h.agent.session.snapshotEvents = snapshot
    h.setNow(T0 + 5000)
    await h.fireTimers()
    await h.flush()
    expect(h.calls.some((call) => call.op === 'edit')).toBe(false)
    expect(h.goal.maxGoalRounds).toBe(1)
    expect(h.goal.phase).toBe('blocked')
    expect(h.runtime.record(h.agent.id)?.state).toBe('WAITING_USER')
  })

  it('ignores a completion proposal submitted while an owner dependency is unresolved', async () => {
    const h = createHarness({
      blockerCheck: () => ({ ok: true }),
      resolveBlocker: () => 'unresolved',
    })
    await h.runtime.attach(h.agent as never)
    await h.flush()
    await h.admit(1)
    await h.runtime.preTool(
      {
        name: 'update_goal',
        agent: h.agent as never,
        arguments: {
          goal_id: 'goal-1',
          revision: 1,
          action: 'blocked',
          blocked_reason: JSON.stringify({
            category: 'mfa',
            action: 'Approve the MFA prompt',
            ownerOnlyReason: 'Only the owner can approve MFA',
            alternativesChecked: ['no authorized bypass'],
            dependentWork: ['publish release'],
            evidence: ['portal requires MFA'],
            independentWorkRemaining: false,
            revision: 1,
          }),
        },
      } as never,
      async () => ({ kind: 'allow' }),
    )
    await h.flush()
    expect(h.runtime.record(h.agent.id)?.state).toBe('WAITING_USER')
    await h.runtime.submitCompletionProposal(h.agent as never, [
      {
        criterion: 'Ship the verified goal controller',
        evidence: 'model claims the objective is done',
        kind: 'assessment',
        current: true,
        revision: h.goal.revision,
      },
    ])
    await h.flush()
    const record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('WAITING_USER')
    expect(record.blocker?.category).toBe('mfa')
    expect(record.verification).toBeUndefined()
    expect(h.goal.phase).toBe('blocked')
    expect(h.calls.some((call) => call.op === 'complete')).toBe(false)
  })

  it('resumes only after the independent work assessor confirms a concrete next action', async () => {
    const assessments: unknown[] = []
    const h = createHarness({
      blockerCheck: () => ({ ok: true }),
      resolveBlocker: () => 'unresolved',
      independentWorkCheck: (input: unknown) => {
        assessments.push(input)
        return {
          independentWork: true,
          nextAction: 'Fix the local settings.test JSON fixture without touching MFA',
        }
      },
    })
    await h.runtime.attach(h.agent as never)
    await h.flush()
    await h.admit(1)
    await h.runtime.preTool(
      {
        name: 'update_goal',
        agent: h.agent as never,
        arguments: {
          goal_id: 'goal-1',
          revision: 1,
          action: 'blocked',
          blocked_reason: JSON.stringify({
            category: 'mfa',
            action: 'Approve the MFA prompt',
            ownerOnlyReason: 'Only the owner can approve MFA',
            alternativesChecked: ['no authorized bypass'],
            dependentWork: ['publish release'],
            evidence: ['portal requires MFA'],
            independentWorkRemaining: false,
            revision: 1,
          }),
        },
      } as never,
      async () => ({ kind: 'allow' }),
    )
    await h.flush()
    expect(h.runtime.record(h.agent.id)?.state).toBe('WAITING_USER')
    await h.runtime.notify(h.agent.id, {
      kind: 'worker-event',
      detail: 'Local settings.test JSON fixture is independently fixable.',
    })
    await h.flush()
    const record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(assessments).toHaveLength(1)
    expect(record.state).toBe('RUNNING')
    expect(record.blocker).toBeUndefined()
    expect(record.outstandingDependency?.category).toBe('mfa')
    expect(record.outstandingDependency?.revision).toBe(record.revision)
    expect(record.nextAction).toContain(
      'Fix the local settings.test JSON fixture without touching MFA',
    )
    expect(h.agent.messages).toHaveLength(2)
    expect(h.calls.some((call) => call.op === 'resume')).toBe(true)
  })

  it('discards a positive dependency verdict when the owner revokes authority during evaluation', async () => {
    let calls = 0
    let release: ((value: 'resolved' | 'unresolved') => void) | undefined
    const h = createHarness({
      blockerCheck: () => ({ ok: true }),
      resolveBlocker: async (input: unknown) => {
        calls += 1
        if (calls === 1) return 'unresolved'
        if (calls === 2) {
          return await new Promise<'resolved' | 'unresolved'>((resolve) => {
            release = resolve
          })
        }
        const events = (input as { agent: FakeAgent }).agent.session.events
        return JSON.stringify(events).includes('I revoke approval. Do not publish.')
          ? 'unresolved'
          : 'resolved'
      },
    })
    const authorityProposal = {
      category: 'authority',
      action: 'Approve publishing the release',
      ownerOnlyReason: 'Only the owner can authorize publication',
      alternativesChecked: ['no delegated publication authority exists'],
      dependentWork: ['publish the release'],
      evidence: ['release publication requires owner authorization'],
      independentWorkRemaining: false,
      revision: 1,
    }
    await h.runtime.attach(h.agent as never)
    await h.flush()
    await h.admit(1)
    await h.runtime.preTool(
      {
        name: 'update_goal',
        agent: h.agent as never,
        arguments: {
          goal_id: 'goal-1',
          revision: 1,
          action: 'blocked',
          blocked_reason: JSON.stringify(authorityProposal),
        },
      } as never,
      async () => ({ kind: 'allow' }),
    )
    await h.flush()
    expect(h.runtime.record(h.agent.id)?.state).toBe('WAITING_USER')
    const pushOwner = async (id: string, text: string) => {
      const event = {
        type: 'user/message',
        seq: h.agent.session.events.length,
        time: T0 + h.agent.session.events.length,
        data: {
          id,
          role: 'user',
          content: [{ type: 'text', text }],
          source: { kind: 'user' },
        },
      }
      h.agent.session.events.push(event)
      h.runtime.onSessionEvent(h.agent.session as never, event as never)
    }
    await pushOwner('owner-grant', 'I authorize publication of this release.')
    for (let attempt = 0; attempt < 20 && release === undefined; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
    expect(release).toBeDefined()
    await pushOwner('owner-revoke', 'I revoke approval. Do not publish.')
    release?.('resolved')
    await new Promise((resolve) => setTimeout(resolve, 0))
    await h.flush()
    const record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('WAITING_USER')
    expect(record.blocker?.category).toBe('authority')
    expect(record.verification).toBeUndefined()
    expect(h.agent.messages).toHaveLength(1)
    expect(h.calls.some((call) => call.op === 'resume')).toBe(false)
    expect(calls).toBeGreaterThanOrEqual(3)
  })

  it('preserves an unresolved dependency across restart after a confirmed owner resume', async () => {
    const base = createGoal({ revision: 2, phase: 'blocked' })
    const blocker = {
      category: 'mfa' as const,
      action: 'Approve the login MFA prompt',
      ownerOnlyReason: 'Only the owner can approve the MFA prompt',
      alternativesChecked: ['no authorized bypass exists'],
      dependentWork: ['publish the release'],
      evidence: ['mfa_required'],
      validatedAt: T0 - 20,
      revision: 2,
    }
    const store = new MemoryRecordStore()
    await store.put({
      ...createRecord('session-1', base, T0 - 20),
      state: 'WAITING_USER',
      blocker,
      lastDecision: { at: T0 - 20, code: 'waiting-user', reason: 'validated mfa' },
    })
    const resumedGoal = createGoal({ revision: 3, phase: 'active' })
    const h = createHarness({ goal: resumedGoal, store, resolveBlocker: () => 'unresolved' })
    const events = h.agent.session.events
    events.push(
      {
        type: 'goal/change',
        seq: 0,
        time: T0 - 30,
        data: {
          operation: 'create',
          goal: { id: 'goal-1', revision: 1, phase: 'active', objective: base.objective },
        },
      },
      {
        type: 'goal/change',
        seq: 1,
        time: T0 - 20,
        data: { operation: 'block', goal: { ...base, objective: base.objective } },
      },
      {
        type: 'command/run',
        seq: 2,
        time: T0 - 10,
        data: { commandId: 'cmd-resume', name: 'goal', args: ' resume', source: { kind: 'user' } },
      },
      {
        type: 'goal/change',
        seq: 3,
        time: T0 - 9,
        data: { operation: 'resume', goal: resumedGoal },
      },
      {
        type: 'command/done',
        seq: 4,
        time: T0 - 8,
        data: { commandId: 'cmd-resume', kind: 'success' },
      },
    )
    await h.runtime.attach(h.agent as never)
    await h.flush()
    const record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('WAITING_USER')
    expect(record.blocker?.category).toBe('mfa')
    expect(record.outstandingDependency).toBeUndefined()
    expect(h.goal.maxGoalRounds).toBe(10)
    expect(h.agent.messages).toHaveLength(0)
    expect(h.calls.some((call) => call.op === 'resume')).toBe(false)
  })

  it('invalidates old pending verification when restoring a confirmed blocker after record loss', async () => {
    const stored = createGoal({ revision: 1, phase: 'active' })
    const blocked = createGoal({
      revision: 2,
      phase: 'blocked',
      roundsStarted: 1,
      maxGoalRounds: 10,
      blockedReason: {
        code: 'owner-action-required',
        message:
          'Owner action required (mfa): Approve MFA. Only the owner can approve MFA. Evidence: mfa_required.',
      },
    })
    const store = new MemoryRecordStore()
    await store.put({
      ...createRecord('session-1', stored, T0 - 30),
      state: 'READY',
      attempt: undefined,
      verification: {
        proposalId: 'old-proposal',
        proposalRevision: 1,
        source: 'model',
        evidence: [
          {
            criterion: stored.objective,
            evidence: 'old revision evidence',
            kind: 'assessment',
            current: true,
            revision: 1,
          },
        ],
        requestedAt: T0 - 25,
        attempt: 1,
      },
      lastDecision: {
        at: T0 - 25,
        code: 'completion-proposed',
        reason: 'pending old verification',
      },
    })
    const h = createHarness({ goal: blocked, store, resolveBlocker: () => 'resolved' })
    await h.runtime.attach(h.agent as never)
    await h.flush()
    const record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RUNNING')
    expect(record.verification).toBeUndefined()
    expect(record.blocker).toBeUndefined()
    expect(h.goal.phase).toBe('active')
    expect(h.agent.messages).toHaveLength(1)
  })

  it('cancels a deferred resume when a later authoritative owner pause is recorded', async () => {
    const h = createHarness({
      goal: {
        phase: 'blocked',
        revision: 2,
        roundsStarted: 1,
        maxGoalRounds: 10,
        blockedReason: {
          code: 'owner-action-required',
          message:
            'Owner action required (mfa): Approve MFA. Only the owner can approve MFA. Evidence: mfa_required.',
        },
      },
      failResume: 1,
      resolveBlocker: () => 'resolved',
    })
    await h.runtime.attach(h.agent as never)
    await h.flush()
    const pending = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(pending.state).toBe('RETRY_WAIT')
    expect(pending.pendingGoalAction).toEqual({ kind: 'resume' })
    const due = pending.nextDueAt as number
    h.setNow(T0 + 10)
    const pausedGoal = createGoal({
      phase: 'paused',
      revision: 3,
      roundsStarted: 1,
      maxGoalRounds: 10,
      objective: h.goal.objective,
    })
    h.setGoal(pausedGoal)
    const pauseEvent = {
      type: 'goal/change',
      seq: h.agent.session.events.length,
      time: T0 + 10,
      data: { operation: 'pause', goal: pausedGoal },
    }
    h.agent.session.events.push(pauseEvent)
    h.runtime.onSessionEvent(h.agent.session as never, pauseEvent as never)
    await h.flush()
    let record = h.runtime.record(h.agent.id) as ExecutionRecord
    const messages = h.agent.messages.length
    h.setNow(due)
    await h.fireTimers()
    await h.flush()
    record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('PAUSED')
    expect(record.pendingGoalAction).toBeUndefined()
    expect(h.goal.phase).toBe('paused')
    expect(h.agent.messages).toHaveLength(messages)
  })

  it('rechecks an owner revocation before retrying a deferred resume', async () => {
    let granted = false
    const h = createHarness({
      blockerCheck: () => ({ ok: true }),
      failResume: 1,
      resolveBlocker: (input: unknown) => {
        const events = (input as { agent: FakeAgent }).agent.session.events
        if (JSON.stringify(events).includes('I revoke approval. Do not publish.'))
          return 'unresolved'
        return granted ? 'resolved' : 'unresolved'
      },
    })
    await h.runtime.attach(h.agent as never)
    await h.flush()
    await h.admit(1)
    await h.runtime.preTool(
      {
        name: 'update_goal',
        agent: h.agent as never,
        arguments: {
          goal_id: 'goal-1',
          revision: 1,
          action: 'blocked',
          blocked_reason: JSON.stringify({
            category: 'authority',
            action: 'Publish this release',
            ownerOnlyReason: 'Only the owner can approve publication',
            alternativesChecked: ['no delegated publication authority exists'],
            dependentWork: ['publish the release'],
            evidence: ['publication requires explicit owner approval'],
            independentWorkRemaining: false,
            revision: 1,
          }),
        },
      } as never,
      async () => ({ kind: 'allow' }),
    )
    await h.flush()
    expect(h.runtime.record(h.agent.id)?.state).toBe('WAITING_USER')
    granted = true
    const grant = {
      type: 'user/message',
      seq: h.agent.session.events.length,
      time: T0 + 1,
      data: {
        id: 'grant',
        role: 'user',
        content: [{ type: 'text', text: 'Publish this release.' }],
        source: { kind: 'user' },
      },
    }
    h.agent.session.events.push(grant)
    h.runtime.onSessionEvent(h.agent.session as never, grant as never)
    await h.flush()
    const pending = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(pending.state).toBe('RETRY_WAIT')
    expect(pending.pendingGoalAction).toEqual({ kind: 'resume' })
    expect(pending.blocker?.category).toBe('authority')
    const revoke = {
      type: 'user/message',
      seq: h.agent.session.events.length,
      time: T0 + 2,
      data: {
        id: 'revoke',
        role: 'user',
        content: [{ type: 'text', text: 'I revoke approval. Do not publish.' }],
        source: { kind: 'user' },
      },
    }
    h.agent.session.events.push(revoke)
    h.runtime.onSessionEvent(h.agent.session as never, revoke as never)
    h.setNow(pending.nextDueAt as number)
    await h.fireTimers()
    await h.flush()
    const record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('WAITING_USER')
    expect(record.blocker?.category).toBe('authority')
    expect(record.pendingGoalAction).toBeUndefined()
    expect(record.outstandingDependency).toBeUndefined()
    expect(h.agent.messages).toHaveLength(1)
    expect(h.calls.filter((call) => call.op === 'resume')).toHaveLength(1)
  })

  it('clears a deferred resume once a later manual owner resume succeeds', async () => {
    const h = createHarness({
      goal: {
        phase: 'blocked',
        revision: 2,
        roundsStarted: 1,
        maxGoalRounds: 10,
        blockedReason: {
          code: 'owner-action-required',
          message:
            'Owner action required (mfa): Approve MFA. Only the owner can approve MFA. Evidence: mfa_required.',
        },
      },
      failResume: 1,
      resolveBlocker: () => 'resolved',
    })
    await h.runtime.attach(h.agent as never)
    await h.flush()
    const pending = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(pending.pendingGoalAction).toEqual({ kind: 'resume' })
    const activeGoal = createGoal({
      phase: 'active',
      revision: 3,
      roundsStarted: 1,
      maxGoalRounds: 10,
      objective: h.goal.objective,
    })
    h.setGoal(activeGoal)
    const resumeEvent = {
      type: 'goal/change',
      seq: h.agent.session.events.length,
      time: T0 + 10,
      data: { operation: 'resume', goal: activeGoal },
    }
    h.agent.session.events.push(resumeEvent)
    h.runtime.onSessionEvent(h.agent.session as never, resumeEvent as never)
    h.setNow(pending.nextDueAt as number)
    await h.fireTimers()
    await h.flush()
    await h.flush()
    const record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RUNNING')
    expect(record.pendingGoalAction).toBeUndefined()
    expect(record.blocker).toBeUndefined()
    expect(h.agent.messages).toHaveLength(1)
  })

  it('retries a failed temporary Stop cap restoration without restart or another owner event', async () => {
    const blocked = createGoal({
      phase: 'blocked',
      revision: 2,
      roundsStarted: 1,
      maxGoalRounds: 1,
      blockedReason: {
        code: 'owner-action-required',
        message:
          'Owner action required (mfa): Approve MFA. Only the owner can approve MFA. Evidence: mfa_required.',
      },
    })
    const h = createHarness({
      goal: blocked,
      strictTransitions: true,
      failEditAt: 2,
      resolveBlocker: () => 'unresolved',
    })
    const events = h.agent.session.events
    events.push(
      {
        type: 'goal/change',
        seq: 0,
        time: T0 - 20,
        data: {
          operation: 'create',
          goal: { id: 'goal-1', revision: 1, phase: 'active', objective: blocked.objective },
        },
      },
      { type: 'turn/start', seq: 1, time: T0 - 19, data: { turn: 1 } },
      {
        type: 'user/message',
        seq: 2,
        time: T0 - 18,
        data: { source: { kind: 'goal', goalId: 'goal-1', revision: 1, round: 1 } },
      },
      {
        type: 'turn/end',
        seq: 3,
        time: T0 - 17,
        data: { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } },
      },
      { type: 'goal/change', seq: 4, time: T0 - 16, data: { operation: 'block', goal: blocked } },
    )
    await h.runtime.attach(h.agent as never)
    await h.flush()
    const pending = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(pending.state).toBe('PAUSED')
    expect(pending.pendingGoalAction).toEqual({ kind: 'pause' })
    expect(h.goal.maxGoalRounds).toBe(2)
    h.setNow(pending.nextDueAt as number)
    await h.fireTimers()
    await h.flush()
    const restored = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(restored.state).toBe('PAUSED')
    expect(restored.pendingGoalAction).toBeUndefined()
    expect(h.goal.phase).toBe('paused')
    expect(h.goal.maxGoalRounds).toBe(1)
    expect(h.agent.messages).toHaveLength(0)
  })

  it('retries an unavailable independent-work assessment while preserving the evidence', async () => {
    let calls = 0
    const h = createHarness({
      blockerCheck: () => ({ ok: true }),
      resolveBlocker: () => 'unresolved',
      independentWorkCheck: () => {
        calls += 1
        return calls === 1
          ? undefined
          : { independentWork: true, nextAction: 'Fix the local settings.test JSON fixture' }
      },
    })
    await h.runtime.attach(h.agent as never)
    await h.flush()
    await h.admit(1)
    await h.runtime.preTool(
      {
        name: 'update_goal',
        agent: h.agent as never,
        arguments: {
          goal_id: 'goal-1',
          revision: 1,
          action: 'blocked',
          blocked_reason: JSON.stringify({
            category: 'mfa',
            action: 'Approve the MFA prompt',
            ownerOnlyReason: 'Only the owner can approve MFA',
            alternativesChecked: ['no authorized bypass'],
            dependentWork: ['publish release'],
            evidence: ['portal requires MFA'],
            independentWorkRemaining: false,
            revision: 1,
          }),
        },
      } as never,
      async () => ({ kind: 'allow' }),
    )
    await h.flush()
    await h.runtime.notify(h.agent.id, {
      kind: 'worker-event',
      detail: 'Local settings.test JSON fixture is independently fixable.',
    })
    await h.flush()
    let record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('WAITING_USER')
    expect(record.pendingWorkerEvidence?.[0]?.detail).toContain('settings.test')
    expect(calls).toBe(1)
    h.setNow(T0 + 5000)
    await h.fireTimers()
    await h.flush()
    record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(calls).toBeGreaterThanOrEqual(2)
    expect(record.state).toBe('RUNNING')
    expect(record.pendingWorkerEvidence).toBeUndefined()
    expect(record.outstandingDependency?.category).toBe('mfa')
    expect(h.agent.messages).toHaveLength(2)
  })

  it('restores an authoritative objective and criteria when both stored fields are corrupted', async () => {
    const authoritative = createGoal({ objective: 'Create a.txt and write b.txt' })
    const store = new MemoryRecordStore()
    await store.put({
      ...createRecord('session-1', authoritative, T0 - 10),
      state: 'READY',
      objective: 'Create a.txt',
      criteria: ['Create a.txt'],
      verification: {
        proposalId: 'old',
        proposalRevision: 1,
        source: 'model',
        evidence: [
          {
            criterion: 'Create a.txt',
            evidence: 'old evidence',
            kind: 'assessment',
            current: true,
            revision: 1,
          },
        ],
        requestedAt: T0 - 9,
        attempt: 1,
      },
      lastDecision: { at: T0 - 9, code: 'completion-proposed', reason: 'old proposal' },
    })
    const h = createHarness({ goal: authoritative, store })
    await h.runtime.attach(h.agent as never)
    await h.flush()
    const record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.objective).toBe('Create a.txt and write b.txt')
    expect(record.criteria).toEqual(['Create a.txt', 'write b.txt'])
    expect(record.verification).toBeUndefined()
    expect(h.calls.some((call) => call.op === 'complete')).toBe(false)
  })
})

describe('twelfth-wave runtime review regressions', () => {
  const dependency = {
    category: 'mfa' as const,
    action: 'Approve the MFA prompt',
    ownerOnlyReason: 'Only the account owner can approve MFA',
    alternativesChecked: ['no authorized bypass'],
    dependentWork: ['publish release'],
    evidence: ['mfa_required'],
    validatedAt: T0 - 10,
    revision: 1,
  }

  it('replays a confirmed owner resume from the journal after a lost command/done notification', async () => {
    const h = createHarness({ goal: { phase: 'paused' } })
    await h.runtime.attach(h.agent as never)
    await h.flush()
    const active = createGoal({ revision: 2, phase: 'active' })
    h.setGoal(active)
    const events = h.agent.session.events
    events.push(
      {
        type: 'command/run',
        seq: events.length,
        time: T0,
        data: { commandId: 'cmd-resume', name: 'goal', args: ' resume', source: { kind: 'user' } },
      },
      {
        type: 'goal/change',
        seq: events.length,
        time: T0,
        data: { operation: 'resume', goal: active },
      },
    )
    h.runtime.onGoalChanged(
      h.agent as never,
      {
        operation: 'resume',
        ref: { id: active.id, revision: active.revision },
        goal: active,
      } as never,
    )
    await h.flush()
    let record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('PAUSED')
    expect(record.lastDecision.code).toBe('owner-resume-pending')
    expect(h.timers.size).toBeGreaterThan(0)
    events.push({
      type: 'command/done',
      seq: events.length,
      time: T0 + 1,
      data: { commandId: 'cmd-resume', kind: 'success' },
    })
    h.setNow(T0 + 1000)
    await h.fireTimers()
    await h.flush()
    record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RUNNING')
    expect(h.agent.messages).toHaveLength(1)
  })

  it('defers a pending resume while the journal is unavailable and then honors the newer journal block', async () => {
    const blockedRev2 = createGoal({
      revision: 2,
      phase: 'blocked',
      roundsStarted: 1,
      blockedReason: {
        code: 'owner-action-required',
        message:
          'Owner action required (mfa): Approve MFA. Only the owner can approve MFA. Evidence: mfa_required.',
      },
    })
    const store = new MemoryRecordStore()
    await store.put({
      ...createRecord('session-1', blockedRev2, T0 - 10),
      state: 'RETRY_WAIT',
      revision: 2,
      blocker: { ...dependency, revision: 2 },
      outstandingDependency: { ...dependency, revision: 2 },
      pendingGoalAction: { kind: 'resume', independent: true },
      nextDueAt: T0 + 500,
      lastDecision: { at: T0 - 5, code: 'technical-retry', reason: 'resume failed' },
    })
    const current = createGoal({
      revision: 4,
      phase: 'blocked',
      roundsStarted: 1,
      maxGoalRounds: 10,
      blockedReason: {
        code: 'owner-action-required',
        message:
          'Owner action required (authority): Approve the new deployment credential. Only the owner can approve it. Evidence: authority_required.',
      },
    })
    const h = createHarness({
      goal: current,
      store,
      resolveBlocker: () => 'unresolved',
      config: { reconcileIntervalMs: 1000 },
    })
    const events = h.agent.session.events
    events.push(
      {
        type: 'goal/change',
        seq: events.length,
        time: T0 - 30,
        data: {
          operation: 'create',
          goal: { id: 'goal-1', revision: 1, phase: 'active', objective: current.objective },
        },
      },
      {
        type: 'goal/change',
        seq: events.length,
        time: T0 - 20,
        data: { operation: 'block', goal: blockedRev2 },
      },
      {
        type: 'goal/change',
        seq: events.length,
        time: T0 - 15,
        data: { operation: 'resume', goal: createGoal({ revision: 3, phase: 'active' }) },
      },
      {
        type: 'goal/change',
        seq: events.length,
        time: T0 - 10,
        data: { operation: 'block', goal: current },
      },
    )
    const snapshot = h.agent.session.snapshotEvents
    h.agent.session.snapshotEvents = () => {
      throw new Error('journal temporarily unavailable')
    }
    await h.runtime.attach(h.agent as never)
    await h.flush()
    let record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.revision).toBe(2)
    expect(record.pendingGoalAction).toEqual({ kind: 'resume', independent: true })
    expect(record.outstandingDependency?.revision).toBe(2)
    expect(h.calls.some((call) => call.op === 'resume')).toBe(false)
    expect(h.agent.messages).toHaveLength(0)
    h.agent.session.snapshotEvents = snapshot
    h.setNow(T0 + 1000)
    await h.fireTimers()
    await h.flush()
    record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.revision).toBe(4)
    expect(record.state).toBe('WAITING_USER')
    expect(record.blocker?.category).toBe('authority')
    expect(record.blocker?.action).toContain('deployment credential')
    expect(record.pendingGoalAction).toBeUndefined()
    expect(h.calls.some((call) => call.op === 'resume')).toBe(false)
    expect(h.agent.messages).toHaveLength(0)
  })

  it('invalidates an old dependency when the objective was edited away and back before recovery', async () => {
    const oldGoal = createGoal({ revision: 2, phase: 'blocked' })
    const store = new MemoryRecordStore()
    await store.put({
      ...createRecord('session-1', oldGoal, T0 - 10),
      state: 'WAITING_USER',
      revision: 2,
      blocker: { ...dependency, revision: 2 },
      lastDecision: { at: T0 - 10, code: 'waiting-user', reason: 'mfa' },
    })
    const current = createGoal({ revision: 5, phase: 'active' })
    const h = createHarness({ goal: current, store })
    const events = h.agent.session.events
    events.push(
      {
        type: 'goal/change',
        seq: events.length,
        time: T0 - 40,
        data: {
          operation: 'create',
          goal: { id: 'goal-1', revision: 1, phase: 'active', objective: current.objective },
        },
      },
      {
        type: 'goal/change',
        seq: events.length,
        time: T0 - 35,
        data: { operation: 'block', goal: oldGoal },
      },
      {
        type: 'goal/change',
        seq: events.length,
        time: T0 - 30,
        data: {
          operation: 'edit',
          goal: createGoal({ revision: 3, phase: 'active', objective: 'Different objective' }),
        },
      },
      {
        type: 'goal/change',
        seq: events.length,
        time: T0 - 25,
        data: { operation: 'edit', goal: createGoal({ revision: 4, phase: 'active' }) },
      },
      {
        type: 'goal/change',
        seq: events.length,
        time: T0 - 20,
        data: { operation: 'resume', goal: current },
      },
    )
    await h.runtime.attach(h.agent as never)
    await h.flush()
    const record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.blocker).toBeUndefined()
    expect(record.outstandingDependency).toBeUndefined()
    expect(record.state).toBe('RUNNING')
    expect(h.agent.messages).toHaveLength(1)
    expect(JSON.stringify(h.agent.messages[0]?.content)).not.toContain(dependency.action)
  })

  it('restores uncertain effects chronologically instead of resurrecting cleared writes', async () => {
    const h = createHarness({ goal: { objective: 'Write a.txt' } })
    const events = h.agent.session.events
    events.push(
      {
        type: 'user/message',
        seq: events.length,
        time: T0 - 90,
        data: {
          id: 'goal-round-1',
          role: 'user',
          content: [{ type: 'text', text: 'goal' }],
          source: { kind: 'goal', goalId: 'goal-1', revision: 1, round: 1 },
        },
      },
      {
        type: 'tool/call',
        seq: events.length,
        time: T0 - 89,
        data: {
          callId: 'w1',
          name: 'write',
          arguments: JSON.stringify({ file_path: 'a.txt', content: 'x' }),
        },
      },
      {
        type: 'tool/result',
        seq: events.length,
        time: T0 - 88,
        data: {
          message: {
            id: 'interrupted-tool-result-1',
            toolCallId: 'w1',
            isError: true,
            content: [],
          },
        },
      },
      {
        type: 'turn/end',
        seq: events.length,
        time: T0 - 87,
        data: { turn: 1, reason: { kind: 'error', error: { code: 'X', message: 'interrupted' } } },
      },
      {
        type: 'user/message',
        seq: events.length,
        time: T0 - 80,
        data: {
          id: 'goal-round-2',
          role: 'user',
          content: [{ type: 'text', text: 'goal' }],
          source: { kind: 'goal', goalId: 'goal-1', revision: 1, round: 2 },
        },
      },
      {
        type: 'tool/call',
        seq: events.length,
        time: T0 - 79,
        data: { callId: 'r1', name: 'read', arguments: JSON.stringify({ file_path: 'a.txt' }) },
      },
      {
        type: 'tool/result',
        seq: events.length,
        time: T0 - 78,
        data: {
          message: { toolCallId: 'r1', isError: false, content: [{ type: 'text', text: 'x' }] },
        },
      },
      {
        type: 'turn/end',
        seq: events.length,
        time: T0 - 77,
        data: { turn: 2, reason: { kind: 'completed' } },
      },
      {
        type: 'user/message',
        seq: events.length,
        time: T0 - 70,
        data: {
          id: 'goal-round-3',
          role: 'user',
          content: [{ type: 'text', text: 'goal' }],
          source: { kind: 'goal', goalId: 'goal-1', revision: 1, round: 3 },
        },
      },
      {
        type: 'tool/call',
        seq: events.length,
        time: T0 - 69,
        data: {
          callId: 'w2',
          name: 'write',
          arguments: JSON.stringify({ file_path: 'a.txt', content: 'y' }),
        },
      },
      {
        type: 'tool/result',
        seq: events.length,
        time: T0 - 68,
        data: { message: { toolCallId: 'w2', isError: false, content: [] } },
      },
      {
        type: 'turn/end',
        seq: events.length,
        time: T0 - 67,
        data: { turn: 3, reason: { kind: 'completed' } },
      },
    )
    await h.runtime.attach(h.agent as never)
    await h.flush()
    const record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.uncertainEffects).toBeUndefined()
    const decision = await h.runtime.preTool(
      {
        name: 'write',
        agent: h.agent as never,
        arguments: { file_path: 'a.txt', content: 'z' },
      } as never,
      async () => ({ kind: 'allow' }),
    )
    expect(decision.kind).toBe('allow')
  })

  it('restores a temporary controller cap from the journal limit after losing the record', async () => {
    const h = createHarness({
      goal: { phase: 'paused', revision: 5, roundsStarted: 1, maxGoalRounds: 2 },
      strictTransitions: true,
      failEditAt: 1,
    })
    const events = h.agent.session.events
    events.push(
      {
        type: 'tool/call',
        seq: events.length,
        time: T0 - 30,
        data: {
          callId: 'create-1',
          name: 'create_goal',
          arguments: JSON.stringify({ objective: h.goal.objective, max_goal_rounds: 1 }),
        },
      },
      {
        type: 'tool/result',
        seq: events.length,
        time: T0 - 29,
        data: { message: { toolCallId: 'create-1', isError: false, content: [] } },
      },
      {
        type: 'goal/change',
        seq: events.length,
        time: T0 - 28,
        data: {
          operation: 'create',
          goal: {
            id: 'goal-1',
            revision: 1,
            phase: 'active',
            objective: h.goal.objective,
            maxGoalRounds: 1,
          },
        },
      },
    )
    await h.runtime.attach(h.agent as never)
    await h.flush()
    let record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('PAUSED')
    expect(record.pendingGoalAction).toEqual({ kind: 'edit-cap', maxGoalRounds: 1 })
    expect(h.goal.maxGoalRounds).toBe(2)
    expect(h.timers.size).toBeGreaterThan(0)
    h.setNow(record.nextDueAt as number)
    await h.fireTimers()
    await h.flush()
    await h.flush()
    record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(h.goal.maxGoalRounds).toBe(1)
    expect(record.state).toBe('PAUSED')
    expect(h.agent.messages).toHaveLength(0)
  })

  it('never resumes an exhausted explicit owner limit on a blocked goal', async () => {
    const h = createHarness({
      goal: {
        phase: 'blocked',
        revision: 2,
        roundsStarted: 1,
        maxGoalRounds: 1,
        blockedReason: { code: 'technical', message: 'legacy round ceiling reached' },
      },
      strictTransitions: true,
    })
    const events = h.agent.session.events
    events.push(
      {
        type: 'tool/call',
        seq: events.length,
        time: T0 - 30,
        data: {
          callId: 'create-1',
          name: 'create_goal',
          arguments: JSON.stringify({ objective: h.goal.objective, max_goal_rounds: 1 }),
        },
      },
      {
        type: 'tool/result',
        seq: events.length,
        time: T0 - 29,
        data: { message: { toolCallId: 'create-1', isError: false, content: [] } },
      },
      {
        type: 'goal/change',
        seq: events.length,
        time: T0 - 28,
        data: {
          operation: 'create',
          goal: {
            id: 'goal-1',
            revision: 1,
            phase: 'active',
            objective: h.goal.objective,
            maxGoalRounds: 1,
          },
        },
      },
    )
    await h.runtime.attach(h.agent as never)
    await h.flush()
    for (let index = 0; index < 5; index += 1) {
      h.setNow(T0 + 1000 * (index + 1))
      await h.fireTimers()
      await h.flush()
    }
    const record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('WAITING_USER')
    expect(record.pendingGoalAction).toBeUndefined()
    expect(h.calls.some((call) => call.op === 'resume')).toBe(false)
    expect(h.agent.messages).toHaveLength(0)
  })

  it('preserves a live admitted round over a contradictory stored completion', async () => {
    const goal = createGoal()
    const store = new MemoryRecordStore()
    await store.put({
      ...createRecord('session-1', goal, T0 - 20),
      state: 'COMPLETED',
      completedAt: T0 - 10,
      verification: {
        proposalId: 'stale-proposal',
        proposalRevision: 1,
        source: 'model',
        evidence: [
          {
            criterion: goal.objective,
            evidence: 'evidence',
            kind: 'assessment',
            current: true,
            revision: 1,
          },
        ],
        requestedAt: T0 - 15,
        attempt: 1,
        result: { verified: true },
      },
      lastDecision: { at: T0 - 10, code: 'verified-complete', reason: 'stored completion' },
    })
    const h = createHarness({ goal, store, verify: () => ({ verified: true }) })
    const events = h.agent.session.events
    events.push(
      { type: 'turn/start', seq: events.length, time: T0 - 5, data: { turn: 1 } },
      {
        type: 'user/message',
        seq: events.length,
        time: T0 - 5,
        data: {
          id: 'live-goal-message',
          role: 'user',
          content: [{ type: 'text', text: 'goal' }],
          source: { kind: 'goal', goalId: 'goal-1', revision: 1, round: 1 },
        },
      },
    )
    h.agent.status = 'running'
    await h.runtime.attach(h.agent as never)
    await h.flush()
    const record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RUNNING')
    expect(record.attempt?.id).toContain('live-goal-message')
    expect(record.verification).toBeUndefined()
    expect(h.agent.messages).toHaveLength(0)
    expect(h.calls.some((call) => call.op === 'complete')).toBe(false)
  })

  it('selects due queued worker evidence independently and advances after an unavailable assessment', async () => {
    const goal = createGoal()
    const store = new MemoryRecordStore()
    await store.put({
      ...createRecord('session-1', goal, T0 - 20),
      state: 'WAITING_USER',
      blocker: dependency,
      pendingWorkerEvidence: [
        { detail: 'first', failures: 1, retryAt: T0 + 1000 },
        { detail: 'second', failures: 1, retryAt: T0 + 2000 },
      ],
      lastDecision: { at: T0 - 10, code: 'waiting-user', reason: 'mfa' },
    })
    const assessed: string[] = []
    const h = createHarness({
      goal,
      store,
      resolveBlocker: () => 'unresolved',
      independentWorkCheck: (input: unknown) => {
        const event = (input as { event: { detail?: string } }).event
        assessed.push(event.detail ?? '')
        return event.detail === 'second'
          ? { independentWork: true, nextAction: 'Fix the local fixture' }
          : undefined
      },
    })
    await h.runtime.attach(h.agent as never)
    await h.flush()
    h.setNow(T0 + 1000)
    await h.fireTimers()
    await h.flush()
    let record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('WAITING_USER')
    expect(record.pendingWorkerEvidence).toHaveLength(2)
    expect(record.pendingWorkerEvidence?.[0]?.retryAt).toBeGreaterThan(T0 + 2000)
    h.setNow(T0 + 2000)
    await h.fireTimers()
    await h.flush()
    record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(assessed).toEqual(['first', 'second'])
    expect(record.state).toBe('RUNNING')
    expect(record.outstandingDependency?.category).toBe('mfa')
    expect(record.pendingWorkerEvidence?.map((entry) => entry.detail)).toEqual(['first'])
    expect(h.agent.messages).toHaveLength(1)
    const timerAts = [...h.timers.values()].map((timer) => timer.at)
    expect(timerAts.every((at) => at > T0 + 2000)).toBe(true)
  })

  it('rejects stale bound worker notifications before assessing them', async () => {
    const goal = createGoal()
    const store = new MemoryRecordStore()
    await store.put({
      ...createRecord('session-1', goal, T0 - 20),
      state: 'WAITING_USER',
      blocker: dependency,
      lastDecision: { at: T0 - 10, code: 'waiting-user', reason: 'mfa' },
    })
    let assessCalls = 0
    const h = createHarness({
      goal,
      store,
      resolveBlocker: () => 'unresolved',
      independentWorkCheck: () => {
        assessCalls += 1
        return { independentWork: true, nextAction: 'Do independent work' }
      },
    })
    await h.runtime.attach(h.agent as never)
    await h.flush()
    await h.runtime.notify(h.agent.id, {
      kind: 'worker-event',
      detail: 'stale evidence',
      goalId: goal.id,
      revision: goal.revision,
      attemptId: 'older-attempt',
    })
    await h.flush()
    expect(assessCalls).toBe(0)
    expect(h.runtime.record(h.agent.id)?.state).toBe('WAITING_USER')
    expect(h.agent.messages).toHaveLength(0)
  })

  it('accepts a valid stored completion once without starting another round', async () => {
    const goal = createGoal()
    const store = new MemoryRecordStore()
    await store.put({
      ...createRecord('session-1', goal, T0 - 20),
      state: 'COMPLETED',
      completedAt: T0 - 10,
      verification: {
        proposalId: 'valid-proposal',
        proposalRevision: 1,
        source: 'model',
        evidence: [
          {
            criterion: goal.objective,
            evidence: 'assessment evidence',
            kind: 'assessment',
            current: true,
            revision: 1,
          },
        ],
        requestedAt: T0 - 15,
        attempt: 1,
      },
      lastDecision: { at: T0 - 10, code: 'verified-complete', reason: 'stored completion' },
    })
    let calls = 0
    const h = createHarness({
      goal,
      store,
      verify: async () => {
        calls += 1
        return { verified: true }
      },
    })
    await h.runtime.attach(h.agent as never)
    await h.flush()
    const record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(calls).toBe(1)
    expect(record.state).toBe('COMPLETED')
    expect(record.verification?.result).toEqual({ verified: true })
    expect(h.calls.filter((call) => call.op === 'complete')).toHaveLength(1)
    expect(h.agent.messages).toHaveLength(0)
  })

  it('retries a temporarily failed independent resume while preserving its work and dependency', async () => {
    const h = createHarness({
      blockerCheck: () => ({ ok: true }),
      resolveBlocker: () => 'unresolved',
      independentWorkCheck: () => ({
        independentWork: true,
        nextAction: 'Fix the independent parser.test fixture',
      }),
      failResume: 1,
    })
    await h.runtime.attach(h.agent as never)
    await h.flush()
    await h.admit(1)
    await h.runtime.preTool(
      {
        name: 'update_goal',
        agent: h.agent as never,
        arguments: {
          goal_id: 'goal-1',
          revision: 1,
          action: 'blocked',
          blocked_reason: JSON.stringify({
            category: 'mfa',
            action: 'Approve the MFA prompt',
            ownerOnlyReason: 'Only the owner can approve MFA',
            alternativesChecked: ['no authorized bypass'],
            dependentWork: ['publish release'],
            evidence: ['portal requires MFA'],
            independentWorkRemaining: false,
            revision: 1,
          }),
        },
      } as never,
      async () => ({ kind: 'allow' }),
    )
    await h.flush()
    await h.runtime.notify(h.agent.id, {
      kind: 'worker-event',
      detail: 'Local parser.test fixture is independently fixable.',
    })
    await h.flush()
    let record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RETRY_WAIT')
    expect(record.pendingGoalAction).toEqual({ kind: 'resume', independent: true })
    expect(record.nextAction).toContain('parser.test')
    expect(record.outstandingDependency?.category).toBe('mfa')
    h.setNow(record.nextDueAt as number)
    await h.fireTimers()
    await h.flush()
    await h.flush()
    record = h.runtime.record(h.agent.id) as ExecutionRecord
    expect(record.state).toBe('RUNNING')
    expect(record.pendingGoalAction).toBeUndefined()
    expect(record.blocker).toBeUndefined()
    expect(record.outstandingDependency?.category).toBe('mfa')
    expect(h.calls.filter((call) => call.op === 'resume')).toHaveLength(2)
    expect(h.agent.messages).toHaveLength(2)
  })
})

function regexCountGoalMessages(events: readonly Record<string, unknown>[], round: number): number {
  return events.filter((event) => {
    if (event.type !== 'user/message') return false
    const source = (event.data as { source?: { kind?: string; round?: number } }).source
    return source?.kind === 'goal' && source.round === round
  }).length
}
