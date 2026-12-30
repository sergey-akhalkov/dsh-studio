import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import * as CommandGoal from '@deepseek-ai/dsh-command-goal'
import CommandRuntime from '@deepseek-ai/dsh-commands'
import GoalService from '@deepseek-ai/dsh-goal'
import * as GoalRoundDriver from '@deepseek-ai/dsh-goal-round-driver'
import LlmRuntime, {
  createUserMessage,
  type GenerateOptions,
  LlmAdapter,
  type StreamChunk,
} from '@deepseek-ai/dsh-llm'
import { checkSessionLog, type SessionHeader, type SessionId } from '@deepseek-ai/dsh-session'
import {
  ArraySessionData,
  type ReadonlySessionData,
  type SessionData,
  type SessionDataCreateOptions,
  type SessionDataReadOptions,
  SessionDataService,
  type SessionDataWriteOptions,
} from '@deepseek-ai/dsh-session-data'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SessionStore from '@deepseek-ai/dsh-session-store'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as ToolGoal from '@deepseek-ai/dsh-tool-goal'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { afterEach, describe, expect, it } from 'vitest'
import { apply as applyDependencies } from '../../plugin-dependencies/src/host/index.js'
import { readJournal } from '../../plugin-dependencies/src/host/state.js'
import { FakeSchedule, fakeGit, registryOf } from '../../plugin-dependencies/test/host/fakes.js'
import * as GoalLoop from '../src/host/index.js'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    schedule: { kind: 'schedule' }
  }
}

type LifecycleScript = (
  options: GenerateOptions,
  index: number,
  ctx: Context,
) => readonly StreamChunk[] | Promise<readonly StreamChunk[]>

const ROOT_A = 'root-a' as SessionId
const ROOT_B = 'root-b' as SessionId
const SIDE = 'side-child' as SessionId

const tempDirs: string[] = []
const contexts: Context[] = []
const persistedSessions = new Map<SessionId, SessionData>()
const previousDshHome = process.env.DSH_HOME

async function disposeContext(ctx: Context): Promise<void> {
  const index = contexts.indexOf(ctx)
  if (index >= 0) contexts.splice(index, 1)
  await ctx.fiber.dispose().catch(() => undefined)
}

afterEach(async () => {
  for (const ctx of [...contexts]) await disposeContext(ctx)
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  persistedSessions.clear()
  if (previousDshHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousDshHome
})

class MemorySessionDataService extends SessionDataService {
  protected override createData(
    header: SessionHeader,
    options: SessionDataCreateOptions,
  ): Promise<SessionData> {
    return Promise.resolve().then(() => {
      const log = checkSessionLog(
        header.id,
        header,
        options.seed,
        options.inheritedEventCount,
        'snapshot',
      )
      const data = new ArraySessionData(log, this)
      persistedSessions.set(header.id, data)
      return data
    })
  }

  open(id: SessionId, options: SessionDataWriteOptions): Promise<SessionData>
  open(id: SessionId, options: SessionDataReadOptions): Promise<ReadonlySessionData>
  open(
    id: SessionId,
    options: SessionDataWriteOptions | SessionDataReadOptions,
  ): Promise<SessionData | ReadonlySessionData> {
    return Promise.resolve().then(() => {
      const stored = persistedSessions.get(id)
      if (stored === undefined) throw new Error(`session "${id}" is missing from the test store`)
      const log = checkSessionLog(
        id,
        stored.header,
        stored.snapshotEvents(),
        stored.inheritedEventCount,
        'snapshot',
      )
      const data = new ArraySessionData(log, this)
      if (options.mode === 'write') persistedSessions.set(id, data)
      return options.mode === 'write' ? data : data.readonlyView()
    })
  }
}

interface GoalSnapshot {
  readonly id: string
  readonly revision: number
  readonly phase: string
  readonly activation: string
  readonly objective: string
  readonly roundsStarted: number
  readonly maxGoalRounds: number
  readonly blockedCode?: string
}

interface ObservedRequest {
  readonly generation: number
  readonly sessionId: string
  readonly index: number
  readonly goal: GoalSnapshot | undefined
}

interface ValidatorCall {
  readonly generation: number
  readonly kind: 'stop' | 'resume'
  readonly prompt: string
}

interface SharedState {
  generation: number
  readonly counts: Map<string, number>
  readonly requests: ObservedRequest[]
  readonly validatorCalls: ValidatorCall[]
}

function snapshotGoal(goal: ReturnType<Context['goals']['get']>): GoalSnapshot | undefined {
  if (goal === undefined) return undefined
  return {
    id: goal.id,
    revision: goal.revision,
    phase: goal.phase,
    activation: goal.activation,
    objective: goal.objective,
    roundsStarted: goal.roundsStarted,
    maxGoalRounds: goal.maxGoalRounds,
    ...(goal.blockedReason === undefined ? {} : { blockedCode: goal.blockedReason.code }),
  }
}

function outputText(value: unknown): string {
  if (typeof value === 'string') return value
  if (!Array.isArray(value)) return ''
  return value
    .map((block) =>
      typeof block === 'object' && block !== null && (block as { type?: unknown }).type === 'text'
        ? String((block as { text?: unknown }).text ?? '')
        : '',
    )
    .join('\n')
}

function textChunks(text: string): readonly StreamChunk[] {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text },
    { type: 'block-end', index: 0, block: { type: 'text', text } },
    { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
}

function toolCallChunks(id: string, name: string, args: string): readonly StreamChunk[] {
  return [
    { type: 'block-start', index: 0, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 0, id: id as never, name, argumentsDelta: args },
    {
      type: 'block-end',
      index: 0,
      block: { type: 'tool-call', id: id as never, name, arguments: args },
    },
    { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
}

async function waitFor(predicate: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for condition')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

function installValidator(ctx: Context, calls: ValidatorCall[], generation: number): void {
  ;(ctx.provide as unknown as (name: string, value: unknown) => unknown)('subagents', {
    waitForTreeWork: async () => undefined,
    getProvider: () => ({
      name: 'spawn',
      capabilities: { agentPreset: true, agentOptions: true },
      inheritsParentContext: false,
    }),
    startActivation: async (spec: { prompt?: readonly { type?: string; text?: string }[] }) => {
      const prompt = (spec.prompt ?? []).map((block) => block.text ?? '').join('\n')
      const kind = prompt.includes('goal-resume validator') ? 'resume' : 'stop'
      calls.push({ generation, kind, prompt })
      let output: Record<string, string>
      if (kind === 'resume') {
        output = prompt.includes('I completed MFA login; continue.')
          ? { verdict: 'allow', reason: 'User confirmed MFA login is complete.' }
          : { verdict: 'deny', reason: 'User has not confirmed MFA login.' }
      } else if (prompt.includes('enter the MFA code')) {
        output = { verdict: 'stop', reason: 'Enter the MFA code on the device.' }
      } else {
        output = {
          verdict: 'continue',
          reason: 'Review findings are work to continue.',
          nextAction: 'Fix the failing tests and finish the review.',
        }
      }
      return {
        result: Promise.resolve({
          stopReason: 'completed',
          output: [{ type: 'text', text: JSON.stringify(output) }],
        }),
        dispose: async () => undefined,
      }
    },
  })
}

class LifecycleAdapter extends LlmAdapter {
  constructor(
    private readonly shared: SharedState,
    private readonly generation: number,
    private readonly ctxRef: { ctx: Context },
    private readonly script: LifecycleScript,
  ) {
    super()
  }

  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const sessionId = options.sessionId ?? 'missing-session'
    const index = this.shared.counts.get(sessionId) ?? 0
    this.shared.counts.set(sessionId, index + 1)
    const ctx = this.ctxRef.ctx
    const agent = ctx.agents.get(sessionId as SessionId)
    const goal = agent === undefined ? undefined : ctx.goals.get(agent)
    this.shared.requests.push({
      generation: this.generation,
      sessionId,
      index,
      goal: snapshotGoal(goal),
    })
    const chunks = await this.script(options, index, ctx)
    for (const chunk of chunks) {
      if (options.signal?.aborted === true) return
      yield chunk
    }
  }
}

function makeScript(state: { readonly gateA5: Promise<void>; readonly gateA6: Promise<void> }) {
  return async (
    options: GenerateOptions,
    index: number,
    ctx: Context,
  ): Promise<readonly StreamChunk[]> => {
    const sessionId = options.sessionId
    const goalArgs = (target: SessionId, action: string, extra: Record<string, unknown> = {}) => {
      const agent = ctx.agents.get(target)
      const goal = agent === undefined ? undefined : ctx.goals.get(agent)
      if (agent === undefined || goal === undefined) throw new Error(`missing goal for "${target}"`)
      return JSON.stringify({ goal_id: goal.id, revision: goal.revision, action, ...extra })
    }
    if (sessionId === ROOT_A) {
      switch (index) {
        case 0:
          return textChunks('Started the goal; work remains.')
        case 1:
          return toolCallChunks('call-a-complete', 'update_goal', goalArgs(ROOT_A, 'complete'))
        case 2:
          return textChunks('Goal completed.')
        case 3:
          await new Promise((resolve) => setTimeout(resolve, 5))
          throw new Error('transient transport failure')
        case 4:
          await state.gateA5
          return toolCallChunks(
            'call-a-block',
            'update_goal',
            goalArgs(ROOT_A, 'blocked', {
              blocked_reason: 'Review findings remain; tests fail.',
            }),
          )
        case 5:
          await state.gateA6
          return textChunks('Continuing with the plan.')
        case 6:
          return textChunks('Paused; no automatic round.')
        case 7:
          return textChunks('Still paused after restart.')
        default:
          throw new Error(`unexpected root-a request ${index}`)
      }
    }
    if (sessionId === ROOT_B) {
      switch (index) {
        case 0:
          return toolCallChunks(
            'call-b-stop',
            'update_goal',
            goalArgs(ROOT_B, 'blocked', {
              blocked_reason: 'The next step needs the user to enter the MFA code.',
            }),
          )
        case 1:
          return textChunks('Waiting for the user to enter the MFA code.')
        case 2:
          return toolCallChunks('call-b-resume-deny', 'update_goal', goalArgs(ROOT_B, 'resume'))
        case 3:
          return textChunks('Still waiting for the user.')
        case 4:
          return toolCallChunks('call-b-resume-allow', 'update_goal', goalArgs(ROOT_B, 'resume'))
        case 5:
          return textChunks('MFA confirmed; continuing.')
        case 6:
          return textChunks('Round one work.')
        case 7:
          return textChunks('Round two work.')
        default:
          throw new Error(`unexpected root-b request ${index}`)
      }
    }
    if (sessionId === SIDE && index === 0) return textChunks('Side note acknowledged.')
    throw new Error(`unexpected request for "${String(sessionId)}" #${index}`)
  }
}

async function mountHost(
  shared: SharedState,
  ctxRef: { ctx: Context },
  script: LifecycleScript,
  schedule?: unknown,
): Promise<{ ctx: Context; generation: number }> {
  const ctx = new Context()
  contexts.push(ctx)
  shared.generation += 1
  const generation = shared.generation
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, {})
  ctx.llm.registerAdapter(['scripted'], new LifecycleAdapter(shared, generation, ctxRef, script))
  await ctx.plugin(GoalService, { defaultMaxGoalRounds: 2 })
  await ctx.plugin(ToolGoal, { blockedAfterConsecutiveRounds: 1 })
  await ctx.plugin(CommandRuntime)
  await ctx.plugin(CommandGoal)
  await ctx.plugin(GoalRoundDriver)
  await ctx.plugin(GoalLoop)
  if (schedule !== undefined) {
    ;(ctx.provide as unknown as (name: string, value: unknown) => unknown)('schedule', schedule)
  }
  installValidator(ctx, shared.validatorCalls, generation)
  ;(ctx.provide as unknown as (name: string, value: unknown) => unknown)('sessionPersistence', {
    flush: async () => undefined,
  })
  ctxRef.ctx = ctx
  return { ctx, generation }
}

async function addRoot(
  ctx: Context,
  dir: string,
  id: SessionId,
  meta: Record<string, unknown> = { cwd: dir },
): Promise<Agent> {
  const handle = await ctx.agents.create({
    sessionId: id,
    meta: meta as never,
    agentOptions: { provider: 'scripted', model: 'test' },
  })
  return handle.agent
}

function directMessage(text: string) {
  return createUserMessage({
    content: [{ type: 'text', text }],
    source: { kind: 'user' },
  })
}

async function sendDirect(agent: Agent, text: string): Promise<void> {
  agent.followup(directMessage(text))
  await agent.whenIdle().catch(() => undefined)
}

async function mountDependenciesScenario(
  shared: SharedState,
  ctxRef: { ctx: Context },
  workspace: string,
  scheduleRoot: SessionId,
  script: LifecycleScript,
) {
  const stateDir = join(workspace, 'dependencies-state')
  const fakeSchedule = new FakeSchedule()
  const host = await mountHost(shared, ctxRef, script, fakeSchedule)
  const { ctx } = host
  const options = {
    stateDir,
    now: () => Date.parse('2026-12-28T09:05:00.000Z'),
    timeZone: 'UTC',
    git: fakeGit({
      [workspace]: { git: true, remote: 'https://github.com/Org/RepoA.git' },
    }),
    log: () => undefined,
    reconcileIntervalMs: 0,
  }
  ;(ctx.provide as unknown as (name: string, value: unknown) => unknown)(
    'workspaceRegistry',
    registryOf([{ id: 'ws-a', title: 'Repo A', path: workspace }]),
  )
  applyDependencies(
    ctx as never,
    { remoteAgentsStateDir: join(workspace, 'remote-agents') },
    options as never,
  )
  await waitFor(() => fakeSchedule.tasks.length === 1)
  const task = fakeSchedule.tasks[0]
  if (task === undefined) throw new Error('dependencies task missing')
  const root = await addRoot(ctx, workspace, scheduleRoot)
  return { ctx, fakeSchedule, task, root, stateDir }
}

function scheduleMessage(taskId: string, occurrenceAt: string, prompt: string) {
  return createUserMessage({
    content: [
      {
        type: 'text',
        text: [
          '[SCHEDULE REMINDER]',
          'This is a scheduled message from the user',
          `schedule_id_json: ${JSON.stringify(taskId)}`,
          `occurrence_at: ${occurrenceAt}`,
          `reminder_prompt_json: ${JSON.stringify(prompt)}`,
        ].join('\n'),
      },
    ],
    source: { kind: 'schedule' },
  })
}

async function runGoalCommand(
  ctx: Context,
  agent: Agent,
  line: string,
): Promise<{ kind: string; text?: string } | undefined> {
  const commands = (
    ctx as unknown as {
      commands: {
        execute(
          target: unknown,
          line: string,
          attachments: readonly unknown[],
          signal: AbortSignal,
        ): Promise<{ result: { kind: string; text?: string } } | undefined>
      }
    }
  ).commands
  const execution = await commands.execute(agent, line, [], new AbortController().signal)
  return execution?.result
}

function toolResults(agent: Agent): {
  callId: string
  name: string | undefined
  isError: boolean
  text: string
}[] {
  const calls = new Map<string, string>()
  const results: { callId: string; name: string | undefined; isError: boolean; text: string }[] = []
  for (const event of agent.session.snapshotEvents()) {
    if (event.type === 'tool/call') {
      const data = event.data as unknown as { callId?: unknown; name?: unknown }
      if (typeof data.callId === 'string' && typeof data.name === 'string') {
        calls.set(data.callId, data.name)
      }
    } else if (event.type === 'tool/result') {
      const message = (
        event.data as unknown as {
          message?: { toolCallId?: unknown; isError?: unknown; content?: unknown }
        }
      ).message
      if (message === undefined || typeof message.toolCallId !== 'string') continue
      results.push({
        callId: message.toolCallId,
        name: calls.get(message.toolCallId),
        isError: message.isError === true,
        text: outputText(message.content),
      })
    }
  }
  return results
}

function goalCreations(agent: Agent): {
  id: string
  objective: string
  phase: string
  maxGoalRounds: number
}[] {
  const creations: { id: string; objective: string; phase: string; maxGoalRounds: number }[] = []
  for (const event of agent.session.snapshotEvents()) {
    if (event.type !== 'goal/change') continue
    const data = event.data as unknown as {
      operation?: string
      goal?: { id?: string; objective?: string; phase?: string; maxGoalRounds?: number }
    }
    if (
      data.operation === 'create' &&
      data.goal?.id !== undefined &&
      data.goal.objective !== undefined &&
      data.goal.phase !== undefined &&
      data.goal.maxGoalRounds !== undefined
    ) {
      creations.push({
        id: data.goal.id,
        objective: data.goal.objective,
        phase: data.goal.phase,
        maxGoalRounds: data.goal.maxGoalRounds,
      })
    }
  }
  return creations
}

function goalRoundMessages(agent: Agent): { goalId: string; round: number }[] {
  const rounds: { goalId: string; round: number }[] = []
  for (const event of agent.session.snapshotEvents()) {
    if (event.type !== 'user/message') continue
    const source = (event.data.source ?? {}) as unknown as {
      kind?: string
      goalId?: string
      round?: number
    }
    if (
      source.kind === 'goal' &&
      typeof source.goalId === 'string' &&
      typeof source.round === 'number' &&
      source.round > 0
    ) {
      rounds.push({ goalId: source.goalId, round: source.round })
    }
  }
  return rounds
}

function observationAt(shared: SharedState, sessionId: string, index: number): ObservedRequest {
  const observation = shared.requests.find(
    (request) => request.sessionId === sessionId && request.index === index,
  )
  if (observation === undefined) throw new Error(`missing request #${index} for "${sessionId}"`)
  return observation
}

describe('full goal lifecycle over real DSH services', () => {
  it('runs the bounded multi-session lifecycle with one host restart', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'dsh-goal-loop-lifecycle-'))
    const home = mkdtempSync(join(tmpdir(), 'dsh-goal-loop-home-'))
    tempDirs.push(workspace, home)
    process.env.DSH_HOME = home
    let releaseA5!: () => void
    let releaseA6!: () => void
    const gateA5 = new Promise<void>((resolve) => {
      releaseA5 = resolve
    })
    const gateA6 = new Promise<void>((resolve) => {
      releaseA6 = resolve
    })
    const script = makeScript({ gateA5, gateA6 })
    const shared: SharedState = {
      generation: 0,
      counts: new Map(),
      requests: [],
      validatorCalls: [],
    }
    const ctxRef = { ctx: undefined as unknown as Context }
    const first = await mountHost(shared, ctxRef, script)
    const { ctx } = first
    const rootA = await addRoot(ctx, workspace, ROOT_A)
    const rootB = await addRoot(ctx, workspace, ROOT_B)
    const side = await addRoot(ctx, workspace, SIDE, {
      cwd: workspace,
      origin: 'side',
      parentSession: ROOT_A,
    })

    await sendDirect(side, 'Side note without a goal.')
    expect(ctx.goals.get(side)).toBeUndefined()
    expect(goalCreations(side)).toEqual([])
    expect(shared.counts.get(SIDE)).toBe(1)

    let preStepMode: 'normal' | 'reject' | 'remove' | 'throw' = 'normal'
    let abortPublication = false
    let publicationAborted = false
    ctx.on('agent/pre-step', async ({ agent }, next) => {
      if (agent.id === ROOT_A) {
        if (preStepMode === 'reject') return { kind: 'reject' }
        if (preStepMode === 'remove') return { kind: 'enter', messages: [] }
        if (preStepMode === 'throw') throw new Error('pre-step failed')
      }
      return next()
    })
    ctx.on('session/event', (session, event) => {
      if (
        !abortPublication ||
        publicationAborted ||
        session.id !== ROOT_A ||
        event.type !== 'user/message' ||
        ((event.data.source ?? {}) as unknown as { kind?: string }).kind !== 'user'
      )
        return
      publicationAborted = true
      ctx.agents
        .get(session.id)
        ?.cancel({ kind: 'hook', reason: 'test publication abort' }, { keepInbox: false })
    })

    preStepMode = 'reject'
    await sendDirect(rootA, 'Rejected publication.')
    preStepMode = 'remove'
    await sendDirect(rootA, 'Removed publication.')
    preStepMode = 'throw'
    await sendDirect(rootA, 'Thrown pre-step publication.')
    rootA.inbox.clear()
    preStepMode = 'normal'
    abortPublication = true
    await sendDirect(rootA, 'Aborted publication.')
    abortPublication = false
    expect(publicationAborted).toBe(true)
    expect(ctx.goals.get(rootA)).toBeUndefined()
    expect(goalCreations(rootA)).toEqual([])
    expect(shared.counts.get(ROOT_A) ?? 0).toBe(0)

    await sendDirect(rootA, 'Do the first task; work remains.')
    await waitFor(() => (shared.counts.get(ROOT_A) ?? 0) >= 3)
    await rootA.whenIdle()
    await waitFor(() => ctx.goals.get(rootA)?.phase === 'complete')
    expect(shared.counts.get(ROOT_A)).toBe(3)
    const acceptedAtRequest = observationAt(shared, ROOT_A, 0)
    expect(acceptedAtRequest.generation).toBe(1)
    expect(acceptedAtRequest.goal).toMatchObject({
      phase: 'active',
      activation: 'armed',
      objective: 'Do the first task; work remains.',
      roundsStarted: 0,
      maxGoalRounds: 2,
    })
    expect(goalCreations(rootA)).toHaveLength(1)
    expect(goalCreations(rootA)[0]?.objective).toBe('Do the first task; work remains.')
    expect(toolResults(rootA).find((result) => result.callId === 'call-a-complete')).toMatchObject({
      name: 'update_goal',
      isError: false,
    })
    expect(
      toolResults(rootA).find((result) => result.callId === 'call-a-complete')?.text,
    ).toContain('"phase":"complete"')
    expect(goalRoundMessages(rootA)).toEqual([{ goalId: goalCreations(rootA)[0]?.id, round: 1 }])

    await sendDirect(rootA, 'Handle the technical retry.')
    await waitFor(() => (shared.counts.get(ROOT_A) ?? 0) === 4)
    expect(ctx.goals.get(rootA)).toMatchObject({
      objective: 'Handle the technical retry.',
      phase: 'active',
      roundsStarted: 0,
      activation: 'disarmed',
    })
    expect(goalCreations(rootA)).toHaveLength(2)

    await sendDirect(rootB, 'Finish the MFA-dependent task.')
    expect(shared.counts.get(ROOT_B)).toBe(2)
    await rootB.whenIdle()
    expect(snapshotGoal(ctx.goals.get(rootB))).toMatchObject({
      objective: 'Finish the MFA-dependent task.',
      phase: 'blocked',
      blockedCode: 'validated-stop',
      roundsStarted: 0,
    })
    expect(ctx.goals.get(rootB)?.blockedReason?.message).toBe(
      'Waiting for you: Enter the MFA code on the device.',
    )
    expect(observationAt(shared, ROOT_B, 1).goal).toMatchObject({
      phase: 'blocked',
      blockedCode: 'validated-stop',
    })

    await waitFor(
      () => shared.requests.some((r) => r.sessionId === ROOT_A && r.index === 4),
      12_000,
    )
    const rearmed = observationAt(shared, ROOT_A, 4)
    expect(rearmed.goal).toMatchObject({
      phase: 'active',
      activation: 'armed',
      objective: 'Handle the technical retry.',
      roundsStarted: 1,
    })

    await sendDirect(rootB, 'I still cannot log in.')
    expect(shared.counts.get(ROOT_B)).toBe(4)
    await rootB.whenIdle()
    expect(ctx.goals.get(rootB)?.phase).toBe('blocked')
    expect(ctx.goals.get(rootB)?.blockedReason?.code).toBe('validated-stop')
    expect(observationAt(shared, ROOT_B, 3).goal).toMatchObject({
      phase: 'blocked',
      blockedCode: 'validated-stop',
    })
    const negativeResume = toolResults(rootB).find(
      (result) => result.callId === 'call-b-resume-deny',
    )
    expect(negativeResume).toMatchObject({ name: 'update_goal', isError: true })
    expect(negativeResume?.text).toContain('waiting for the user')
    expect(negativeResume?.text).toContain('User has not confirmed MFA login.')
    expect(ctx.goals.get(rootA)?.phase).toBe('active')

    releaseA5()
    await waitFor(() => shared.requests.some((r) => r.sessionId === ROOT_A && r.index === 5))
    await waitFor(() => toolResults(rootA).some((result) => result.callId === 'call-a-block'))
    const blockedProposal = toolResults(rootA).find((result) => result.callId === 'call-a-block')
    expect(blockedProposal).toMatchObject({ name: 'update_goal', isError: true })
    expect(blockedProposal?.text).toContain('Fix the failing tests and finish the review.')
    expect(blockedProposal?.text).toContain('not blockers')
    expect(ctx.goals.get(rootA)).toMatchObject({
      phase: 'active',
      activation: 'armed',
      roundsStarted: 1,
    })

    const pauseResult = await runGoalCommand(ctx, rootA, '/goal pause')
    expect(pauseResult?.kind).toBe('success')
    expect(ctx.goals.get(rootA)).toMatchObject({
      phase: 'paused',
      activation: 'disarmed',
      roundsStarted: 1,
    })
    releaseA6()
    await rootA.whenIdle().catch(() => undefined)
    expect(ctx.goals.get(rootA)).toMatchObject({
      phase: 'paused',
      activation: 'disarmed',
      roundsStarted: 1,
    })
    expect(shared.counts.get(ROOT_A)).toBe(6)

    await sendDirect(rootA, 'Check status while paused.')
    await waitFor(() => shared.counts.get(ROOT_A) === 7)
    await rootA.whenIdle()
    expect(ctx.goals.get(rootA)).toMatchObject({
      phase: 'paused',
      activation: 'disarmed',
      roundsStarted: 1,
    })
    expect(observationAt(shared, ROOT_A, 6).goal).toMatchObject({
      phase: 'paused',
      activation: 'disarmed',
    })

    await sendDirect(rootB, 'I completed MFA login; continue.')
    await waitFor(() => shared.requests.some((r) => r.sessionId === ROOT_B && r.index === 7))
    await rootB.whenIdle()
    await waitFor(() => {
      const goal = ctx.goals.get(rootB)
      return goal?.phase === 'blocked' && goal.blockedReason?.code === 'round-limit'
    })
    expect(shared.counts.get(ROOT_B)).toBe(8)
    expect(observationAt(shared, ROOT_B, 4).goal).toMatchObject({
      phase: 'blocked',
      blockedCode: 'validated-stop',
    })
    expect(observationAt(shared, ROOT_B, 5).goal).toMatchObject({
      phase: 'active',
      activation: 'armed',
    })
    const positiveResume = toolResults(rootB).find(
      (result) => result.callId === 'call-b-resume-allow',
    )
    expect(positiveResume).toMatchObject({ name: 'update_goal', isError: false })
    expect(positiveResume?.text).toContain('"phase":"active"')
    expect(positiveResume?.text).toContain('"activation":"armed"')
    expect(snapshotGoal(ctx.goals.get(rootB))).toMatchObject({
      objective: 'Finish the MFA-dependent task.',
      phase: 'blocked',
      blockedCode: 'round-limit',
      roundsStarted: 2,
    })
    const bCreations = goalCreations(rootB)
    expect(bCreations).toHaveLength(1)
    expect(goalRoundMessages(rootB)).toEqual([
      { goalId: bCreations[0]?.id, round: 1 },
      { goalId: bCreations[0]?.id, round: 2 },
    ])

    const validatorPrompts = shared.validatorCalls.map((call) => call.prompt)
    expect(
      validatorPrompts.find((prompt) => prompt.includes('Review findings remain; tests fail.')),
    ).toContain('Review findings, FAIL verdicts, missing tests')
    expect(validatorPrompts.find((prompt) => prompt.includes('enter the MFA code'))).toContain(
      'Verdict "stop" is valid ONLY',
    )
    expect(validatorPrompts.find((prompt) => prompt.includes('I still cannot log in.'))).toContain(
      'Recorded user-only dependency: Waiting for you: Enter the MFA code on the device.',
    )
    expect(validatorPrompts.find((prompt) => prompt.includes('I still cannot log in.'))).toContain(
      'Direct human messages in the current turn:',
    )
    const positivePrompt = validatorPrompts.find((prompt) =>
      prompt.includes('I completed MFA login; continue.'),
    )
    expect(positivePrompt).toContain(
      'Recorded user-only dependency: Waiting for you: Enter the MFA code on the device.',
    )
    expect(positivePrompt).not.toContain('I still cannot log in.')

    for (const created of [...goalCreations(rootA), ...bCreations]) {
      expect(created.maxGoalRounds).toBeLessThanOrEqual(4)
    }
    expect(shared.counts.size).toBe(3)
    expect([...shared.counts.values()].every((count) => count <= 8)).toBe(true)
    expect(new Set(goalCreations(rootA).map((goal) => goal.id)).size).toBe(2)
    expect(goalRoundMessages(rootA)).toEqual(
      expect.arrayContaining([
        { goalId: goalCreations(rootA)[0]?.id, round: 1 },
        { goalId: goalCreations(rootA)[1]?.id, round: 1 },
      ]),
    )
    expect(goalRoundMessages(rootA)).toHaveLength(2)

    const beforeRestartA = snapshotGoal(ctx.goals.get(rootA))
    const beforeRestartB = snapshotGoal(ctx.goals.get(rootB))
    expect(beforeRestartA).toMatchObject({
      phase: 'paused',
      activation: 'disarmed',
      roundsStarted: 1,
      objective: 'Handle the technical retry.',
    })
    expect(beforeRestartB).toMatchObject({
      phase: 'blocked',
      blockedCode: 'round-limit',
      roundsStarted: 2,
      objective: 'Finish the MFA-dependent task.',
    })
    const sessions = ctx.sessions as unknown as {
      flush(session: Agent['session']): Promise<boolean>
    }
    await sessions.flush(rootA.session).catch(() => false)
    await sessions.flush(rootB.session).catch(() => false)
    await disposeContext(ctx)

    const second = await mountHost(shared, ctxRef, script)
    const resumedA = await second.ctx.agents.resume({
      resumeSessionId: ROOT_A,
      agentOptions: { provider: 'scripted', model: 'test' },
    })
    const resumedB = await second.ctx.agents.resume({
      resumeSessionId: ROOT_B,
      agentOptions: { provider: 'scripted', model: 'test' },
    })
    const rootA2 = resumedA.agent
    const rootB2 = resumedB.agent
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(shared.counts.get(ROOT_A)).toBe(7)
    expect(shared.counts.get(ROOT_B)).toBe(8)
    expect(snapshotGoal(second.ctx.goals.get(rootA2))).toEqual(beforeRestartA)
    expect(snapshotGoal(second.ctx.goals.get(rootB2))).toEqual(beforeRestartB)
    expect(goalCreations(rootA2)).toHaveLength(2)
    expect(goalCreations(rootB2)).toHaveLength(1)
    expect(goalRoundMessages(rootA2)).toHaveLength(2)
    expect(goalRoundMessages(rootB2)).toHaveLength(2)

    await sendDirect(rootA2, 'Are you still paused after restart?')
    await waitFor(() => shared.counts.get(ROOT_A) === 8)
    await rootA2.whenIdle()
    expect(shared.counts.get(ROOT_A)).toBe(8)
    expect(shared.counts.get(ROOT_B)).toBe(8)
    expect(second.ctx.goals.get(rootA2)).toMatchObject({
      phase: 'paused',
      activation: 'disarmed',
      roundsStarted: 1,
    })
    expect(observationAt(shared, ROOT_A, 7).generation).toBe(second.generation)
    expect(observationAt(shared, ROOT_A, 7).goal).toMatchObject({
      phase: 'paused',
      activation: 'disarmed',
    })
    expect(snapshotGoal(second.ctx.goals.get(rootB2))).toMatchObject({
      phase: 'blocked',
      blockedCode: 'round-limit',
      roundsStarted: 2,
    })
    expect(shared.counts.size).toBe(3)
    expect([...shared.counts.values()].every((count) => count <= 8)).toBe(true)
  }, 30_000)

  it('rejects a persisted duplicate target-new scheduled occurrence before model or tool effects', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'dsh-goal-loop-schedule-'))
    tempDirs.push(workspace)
    const scheduleRoot = 'root-schedule' as SessionId
    const shared: SharedState = {
      generation: 0,
      counts: new Map(),
      requests: [],
      validatorCalls: [],
    }
    const ctxRef = { ctx: undefined as unknown as Context }
    const scheduleScript = (
      _options: GenerateOptions,
      index: number,
      ctx: Context,
    ): readonly StreamChunk[] => {
      if (index === 0) return toolCallChunks('call-schedule-effect', 'get_goal', '{}')
      if (index === 1) return textChunks('Done.')
      if (index === 2) {
        const goal = ctx.goals.get(ctx.agents.get(scheduleRoot) as Agent)
        if (goal === undefined) throw new Error('scheduled goal missing')
        return toolCallChunks(
          'call-schedule-complete',
          'update_goal',
          JSON.stringify({ goal_id: goal.id, revision: goal.revision, action: 'complete' }),
        )
      }
      if (index === 3) return textChunks('Goal completed.')
      throw new Error(`unexpected request ${String(index)}`)
    }
    const first = await mountHost(shared, ctxRef, scheduleScript, {
      view: async ({ id }: { readonly id: string }) => ({ id, target: { kind: 'new' } }),
    })
    const root = await addRoot(first.ctx, workspace, scheduleRoot)
    const occurrence = '2026-12-30T13:14:57.106Z'
    const effectCount = (agent: Agent): number =>
      agent.session
        .snapshotEvents()
        .filter(
          (event) =>
            event.type === 'tool/call' && (event.data as { name?: string }).name === 'get_goal',
        ).length
    root.followup(scheduleMessage('task-1', occurrence, 'Run the counted task'))
    await waitFor(() => first.ctx.goals.get(root)?.phase === 'complete')
    await root.whenIdle().catch(() => undefined)
    expect(shared.counts.get(scheduleRoot)).toBe(4)
    expect(effectCount(root)).toBe(1)
    const sessions = first.ctx.sessions as unknown as {
      flush(session: Agent['session']): Promise<boolean>
    }
    await sessions.flush(root.session).catch(() => false)
    await disposeContext(first.ctx)

    const second = await mountHost(shared, ctxRef, scheduleScript, {
      view: async ({ id }: { readonly id: string }) => ({ id, target: { kind: 'new' } }),
    })
    const resumed = await second.ctx.agents.resume({
      resumeSessionId: scheduleRoot,
      agentOptions: { provider: 'scripted', model: 'test' },
    })
    const restored = resumed.agent
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(shared.counts.get(scheduleRoot)).toBe(4)
    expect(effectCount(restored)).toBe(1)
    const goalBefore = snapshotGoal(second.ctx.goals.get(restored))
    restored.followup(scheduleMessage('task-1', occurrence, 'Run the counted task'))
    await restored.whenIdle().catch(() => undefined)
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(shared.counts.get(scheduleRoot)).toBe(4)
    expect(effectCount(restored)).toBe(1)
    expect(snapshotGoal(second.ctx.goals.get(restored))).toEqual(goalBefore)
  })

  it('runs an admitted Dependencies occurrence through the real goal driver and standard round', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'dsh-goal-loop-dependencies-'))
    tempDirs.push(workspace)
    const scheduleRoot = 'root-dependencies' as SessionId
    const shared: SharedState = {
      generation: 0,
      counts: new Map(),
      requests: [],
      validatorCalls: [],
    }
    const ctxRef = { ctx: undefined as unknown as Context }
    const stateDir = join(workspace, 'dependencies-state')
    let occurrenceBeforeFinish: string | undefined
    const script = (
      _options: GenerateOptions,
      index: number,
      ctx: Context,
    ): readonly StreamChunk[] => {
      if (index === 0) return toolCallChunks('call-admit', 'dependencies_admit', '{}')
      if (index === 1) return textChunks('Work remains for a goal round.')
      if (index === 2) {
        occurrenceBeforeFinish = Object.values(readJournal(stateDir).occurrences)[0]?.state
        return toolCallChunks(
          'call-finish',
          'dependencies_finish',
          JSON.stringify({ outcome: 'completed', summary: 'done' }),
        )
      }
      if (index === 3) {
        const goal = ctx.goals.get(ctx.agents.get(scheduleRoot) as Agent)
        if (goal === undefined) throw new Error('dependencies goal missing')
        return toolCallChunks(
          'call-dependencies-complete',
          'update_goal',
          JSON.stringify({ goal_id: goal.id, revision: goal.revision, action: 'complete' }),
        )
      }
      if (index === 4) return textChunks('Goal completed.')
      throw new Error(`unexpected dependencies request ${String(index)}`)
    }
    const fakeSchedule = new FakeSchedule()
    const host = await mountHost(shared, ctxRef, script, fakeSchedule)
    const { ctx } = host
    const options = {
      stateDir,
      now: () => Date.parse('2026-12-28T09:05:00.000Z'),
      timeZone: 'UTC',
      git: fakeGit({
        [workspace]: { git: true, remote: 'https://github.com/Org/RepoA.git' },
      }),
      log: () => undefined,
      reconcileIntervalMs: 0,
    }
    ;(ctx.provide as unknown as (name: string, value: unknown) => unknown)(
      'workspaceRegistry',
      registryOf([{ id: 'ws-a', title: 'Repo A', path: workspace }]),
    )
    applyDependencies(
      ctx as never,
      { remoteAgentsStateDir: join(workspace, 'remote-agents') },
      options as never,
    )
    await waitFor(() => fakeSchedule.tasks.length === 1)
    const task = fakeSchedule.tasks[0]
    if (task === undefined) throw new Error('dependencies task missing')
    const root = await addRoot(ctx, workspace, scheduleRoot)
    const anchor = '2026-12-28T09:00:00.000Z'
    fakeSchedule.deliver(task.id, {
      scheduledAt: anchor,
      targetSessionId: scheduleRoot,
      messageId: 'msg-dependencies',
    })
    root.followup(scheduleMessage(task.id, anchor, task.prompt))
    await waitFor(() => ctx.goals.get(root)?.phase === 'complete', 10_000)
    await root.whenIdle().catch(() => undefined)
    expect(shared.counts.get(scheduleRoot)).toBe(5)
    expect(ctx.goals.get(root)?.phase).toBe('complete')
    if (ctx.goals.get(root) === undefined) throw new Error('expected dependencies goal')
    expect(goalCreations(root)).toHaveLength(1)
    expect(goalRoundMessages(root)).toHaveLength(1)
    expect(occurrenceBeforeFinish).toBe('started')
    const occurrence = Object.values(readJournal(stateDir).occurrences)[0]
    expect(occurrence).toMatchObject({ state: 'completed', summary: 'done' })
    expect(occurrence?.finishedAt).toBeDefined()
    const results = toolResults(root)
    const finishResult = results.find((result) => result.callId === 'call-finish')
    expect(finishResult).toMatchObject({
      name: 'dependencies_finish',
      isError: false,
    })
    const finishPayload = JSON.parse(finishResult?.text ?? '{}') as Record<string, unknown>
    expect(finishPayload).toMatchObject({
      recorded: true,
      outcome: 'completed',
      occurrenceKey: occurrence?.occurrenceKey,
    })
    expect(results.find((result) => result.callId === 'call-dependencies-complete')).toMatchObject({
      name: 'update_goal',
      isError: false,
    })
  }, 30_000)

  it('recovers a technically paused Dependencies occurrence and finishes it once', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'dsh-goal-loop-dependencies-pause-'))
    tempDirs.push(workspace)
    const scheduleRoot = 'root-dependencies-pause' as SessionId
    const shared: SharedState = {
      generation: 0,
      counts: new Map(),
      requests: [],
      validatorCalls: [],
    }
    const ctxRef = { ctx: undefined as unknown as Context }
    const stateDir = join(workspace, 'dependencies-state')
    const script = (_options: GenerateOptions, index: number, ctx: Context) => {
      if (index === 0) return toolCallChunks('call-pause-admit', 'dependencies_admit', '{}')
      if (index === 1) return textChunks('Work remains.')
      if (index === 2) {
        ctx.agents
          .get(scheduleRoot)
          ?.cancel({ kind: 'hook', reason: 'technical reset' }, { keepInbox: false })
        return textChunks('Interrupted.')
      }
      if (index === 3)
        return toolCallChunks(
          'call-pause-finish',
          'dependencies_finish',
          JSON.stringify({ outcome: 'completed', summary: 'resumed' }),
        )
      if (index === 4) {
        const goal = ctx.goals.get(ctx.agents.get(scheduleRoot) as Agent)
        if (goal === undefined) throw new Error('paused dependencies goal missing')
        return toolCallChunks(
          'call-pause-complete',
          'update_goal',
          JSON.stringify({ goal_id: goal.id, revision: goal.revision, action: 'complete' }),
        )
      }
      if (index === 5) return textChunks('Goal completed.')
      throw new Error(`unexpected paused request ${String(index)}`)
    }
    const scenario = await mountDependenciesScenario(
      shared,
      ctxRef,
      workspace,
      scheduleRoot,
      script,
    )
    const { ctx, fakeSchedule, task, root } = scenario
    const anchor = '2026-12-28T09:00:00.000Z'
    fakeSchedule.deliver(task.id, {
      scheduledAt: anchor,
      targetSessionId: scheduleRoot,
      messageId: 'msg-dependencies-pause',
    })
    root.followup(scheduleMessage(task.id, anchor, task.prompt))
    await waitFor(() => ctx.goals.get(root)?.phase === 'complete', 15_000)
    await root.whenIdle().catch(() => undefined)
    const occurrence = Object.values(readJournal(stateDir).occurrences)[0]
    expect(occurrence).toMatchObject({ state: 'completed', summary: 'resumed' })
    expect(ctx.goals.get(root)?.phase).toBe('complete')
    const results = toolResults(root)
    const finish = results.find((result) => result.callId === 'call-pause-finish')
    expect(finish?.isError).toBe(false)
    expect(JSON.parse(finish?.text ?? '{}')).toMatchObject({
      recorded: true,
      occurrenceKey: occurrence?.occurrenceKey,
      outcome: 'completed',
    })
    expect(shared.counts.get(scheduleRoot)).toBe(6)
  }, 30_000)

  it('keeps owner-stopped initial Dependencies work interrupted across later delivery and replay', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'dsh-goal-loop-dependencies-stop-'))
    tempDirs.push(workspace)
    const scheduleRoot = 'root-dependencies-stop' as SessionId
    const shared: SharedState = {
      generation: 0,
      counts: new Map(),
      requests: [],
      validatorCalls: [],
    }
    const ctxRef = { ctx: undefined as unknown as Context }
    const stateDir = join(workspace, 'dependencies-state')
    let liveRoot: Agent | undefined
    const script = (_options: GenerateOptions, index: number, ctx: Context) => {
      if (index === 0) return toolCallChunks('call-stop-admit', 'dependencies_admit', '{}')
      if (index === 1) {
        liveRoot = ctx.agents.get(scheduleRoot)
        liveRoot?.cancel({ kind: 'user' }, { keepInbox: false })
        return textChunks('Stopping.')
      }
      if (index === 2)
        return toolCallChunks(
          'call-interrupted-finish',
          'dependencies_finish',
          JSON.stringify({ outcome: 'completed', summary: 'should not record' }),
        )
      if (index === 3) return textChunks('Nothing to finish.')
      throw new Error(`unexpected stopped request ${String(index)}`)
    }
    const scenario = await mountDependenciesScenario(
      shared,
      ctxRef,
      workspace,
      scheduleRoot,
      script,
    )
    const { ctx, fakeSchedule, task, root } = scenario
    const anchor = '2026-12-28T09:00:00.000Z'
    fakeSchedule.deliver(task.id, {
      scheduledAt: anchor,
      targetSessionId: scheduleRoot,
      messageId: 'msg-dependencies-stop',
    })
    root.followup(scheduleMessage(task.id, anchor, task.prompt))
    await root.whenIdle().catch(() => undefined)
    await waitFor(() => {
      const occurrence = Object.values(readJournal(stateDir).occurrences)[0]
      return occurrence?.state === 'unknown'
    })
    const stoppedGoal = snapshotGoal(ctx.goals.get(root))
    expect(stoppedGoal).toMatchObject({ phase: 'active', activation: 'disarmed' })
    const nextOccurrence = '2026-12-28T10:00:00.000Z'
    fakeSchedule.deliver(task.id, {
      scheduledAt: nextOccurrence,
      targetSessionId: scheduleRoot,
      messageId: 'msg-dependencies-stop-2',
    })
    root.followup(scheduleMessage(task.id, nextOccurrence, task.prompt))
    await root.whenIdle().catch(() => undefined)
    expect(snapshotGoal(ctx.goals.get(root))).toEqual(stoppedGoal)
    const results = toolResults(root)
    const finish = results.find((result) => result.callId === 'call-interrupted-finish')
    expect(finish?.isError).toBe(false)
    const payload = JSON.parse(finish?.text ?? '{}') as Record<string, unknown>
    expect(payload).toMatchObject({ recorded: false, reason: 'interrupted' })
    expect(payload.outcome).toBeUndefined()
    expect(ctx.goals.get(root)?.phase).toBe('active')
  }, 30_000)

  it('interrupts a restarted occurrence from a persisted initial-turn owner Stop without reviving it', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'dsh-goal-loop-dependencies-restart-stop-'))
    tempDirs.push(workspace)
    const scheduleRoot = 'root-dependencies-restart-stop' as SessionId
    const shared: SharedState = {
      generation: 0,
      counts: new Map(),
      requests: [],
      validatorCalls: [],
    }
    const ctxRef = { ctx: undefined as unknown as Context }
    const stateDir = join(workspace, 'dependencies-state')
    const script = (_options: GenerateOptions, index: number, ctx: Context) => {
      if (index === 0) return toolCallChunks('call-restart-admit', 'dependencies_admit', '{}')
      if (index === 1) {
        ctx.agents.get(scheduleRoot)?.cancel({ kind: 'user' }, { keepInbox: false })
        return textChunks('Stopping.')
      }
      return textChunks('No work resumed.')
    }
    const setup = async (dependenciesEvents: boolean) => {
      const fakeSchedule = new FakeSchedule()
      const host = await mountHost(shared, ctxRef, script as LifecycleScript, fakeSchedule)
      const { ctx } = host
      ;(ctx.provide as unknown as (name: string, value: unknown) => unknown)('sessionQuery', {
        observeSession: async (id: SessionId) => ({
          events: persistedSessions.get(id)?.snapshotEvents() ?? [],
          [Symbol.dispose]: () => undefined,
        }),
      })
      ;(ctx.provide as unknown as (name: string, value: unknown) => unknown)(
        'workspaceRegistry',
        registryOf([{ id: 'ws-a', title: 'Repo A', path: workspace }]),
      )
      const scope = ctx as unknown as Record<string, unknown>
      const wrap = (target: Record<string, unknown>): Record<string, unknown> => ({
        get: (name: string) => (target.get as (key: string) => unknown)(name),
        on: (event: string, listener: (...args: unknown[]) => unknown) => {
          const on = target.on as
            | ((name: string, fn: (...args: unknown[]) => unknown) => (() => void) | undefined)
            | undefined
          if (dependenciesEvents === false && event === 'session/event') return () => undefined
          return on?.(event, listener)
        },
        effect: (callback: () => unknown) =>
          (target.effect as (fn: () => unknown) => unknown)(callback),
        inject: (names: readonly string[], callback: (inner: Record<string, unknown>) => void) =>
          (
            target.inject as (
              list: readonly string[],
              fn: (s: Record<string, unknown>) => void,
            ) => unknown
          )(names, (inner) => callback(wrap(inner))),
        setInterval: (callback: () => void, delay: number) =>
          (target.setInterval as (fn: () => void, ms: number) => unknown)(callback, delay),
        ...(target.fiber === undefined ? {} : { fiber: target.fiber }),
        ...(target.logger === undefined ? {} : { logger: target.logger }),
      })
      const options = {
        stateDir,
        now: () => Date.parse('2026-12-28T09:05:00.000Z'),
        timeZone: 'UTC',
        git: fakeGit({
          [workspace]: { git: true, remote: 'https://github.com/Org/RepoA.git' },
        }),
        log: () => undefined,
        reconcileIntervalMs: 0,
      }
      applyDependencies(
        wrap(scope) as never,
        { remoteAgentsStateDir: join(workspace, 'remote-agents') },
        options as never,
      )
      await waitFor(() => fakeSchedule.tasks.length === 1)
      return {
        ctx,
        fakeSchedule,
        task: fakeSchedule.tasks[0] as NonNullable<FakeSchedule['tasks'][number]>,
      }
    }
    const first = await setup(false)
    const root = await addRoot(first.ctx, workspace, scheduleRoot)
    const anchor = '2026-12-28T09:00:00.000Z'
    first.fakeSchedule.deliver(first.task.id, {
      scheduledAt: anchor,
      targetSessionId: scheduleRoot,
      messageId: 'msg-restart-stop',
    })
    root.followup(scheduleMessage(first.task.id, anchor, first.task.prompt))
    await waitFor(() => (shared.counts.get(scheduleRoot) ?? 0) >= 2)
    await root.whenIdle().catch(() => undefined)
    expect(Object.values(readJournal(stateDir).occurrences)[0]?.state).toBe('started')
    const sessions = first.ctx.sessions as unknown as {
      flush(session: Agent['session']): Promise<boolean>
    }
    await sessions.flush(root.session).catch(() => false)
    await disposeContext(first.ctx)

    const second = await setup(true)
    await waitFor(() => Object.values(readJournal(stateDir).occurrences)[0]?.state === 'unknown')
    const resumed = await second.ctx.agents.resume({
      resumeSessionId: scheduleRoot,
      agentOptions: { provider: 'scripted', model: 'test' },
    })
    const restored = resumed.agent
    await new Promise((resolve) => setTimeout(resolve, 100))
    const stoppedGoal = snapshotGoal(second.ctx.goals.get(restored))
    expect(stoppedGoal).toMatchObject({ phase: 'active', activation: 'disarmed' })
    expect(shared.counts.get(scheduleRoot)).toBe(2)
    const nextOccurrence = '2026-12-28T10:00:00.000Z'
    second.fakeSchedule.deliver(second.task.id, {
      scheduledAt: nextOccurrence,
      targetSessionId: scheduleRoot,
      messageId: 'msg-restart-stop-2',
    })
    restored.followup(scheduleMessage(second.task.id, nextOccurrence, second.task.prompt))
    await waitFor(() => (shared.counts.get(scheduleRoot) ?? 0) >= 3)
    await restored.whenIdle().catch(() => undefined)
    expect(snapshotGoal(second.ctx.goals.get(restored))).toEqual(stoppedGoal)
  }, 30_000)

  it('replays persisted finish evidence after a crash before result delivery and completes the standard round', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'dsh-goal-loop-dependencies-replay-'))
    tempDirs.push(workspace)
    const scheduleRoot = 'root-dependencies-replay' as SessionId
    const shared: SharedState = {
      generation: 0,
      counts: new Map(),
      requests: [],
      validatorCalls: [],
    }
    const ctxRef = { ctx: undefined as unknown as Context }
    const stateDir = join(workspace, 'dependencies-state')
    const script = (_options: GenerateOptions, index: number, ctx: Context) => {
      if (index === 0) return toolCallChunks('call-replay-admit', 'dependencies_admit', '{}')
      if (index === 1) return textChunks('Work remains.')
      if (index === 2)
        return toolCallChunks(
          'call-replay-finish',
          'dependencies_finish',
          JSON.stringify({ outcome: 'failed', summary: 'recorded before crash' }),
        )
      if (index === 3)
        return toolCallChunks(
          'call-replay-finish-again',
          'dependencies_finish',
          JSON.stringify({ outcome: 'completed', summary: 'replay should not overwrite' }),
        )
      if (index === 4) {
        const goal = ctx.goals.get(ctx.agents.get(scheduleRoot) as Agent)
        if (goal === undefined) throw new Error('replay goal missing')
        return toolCallChunks(
          'call-replay-complete',
          'update_goal',
          JSON.stringify({ goal_id: goal.id, revision: goal.revision, action: 'complete' }),
        )
      }
      if (index === 5) return textChunks('Goal completed.')
      throw new Error(`unexpected replay request ${String(index)}`)
    }
    const setup = async () => {
      const fakeSchedule = new FakeSchedule()
      const host = await mountHost(shared, ctxRef, script as LifecycleScript, fakeSchedule)
      const { ctx } = host
      const options = {
        stateDir,
        now: () => Date.parse('2026-12-28T09:05:00.000Z'),
        timeZone: 'UTC',
        git: fakeGit({
          [workspace]: { git: true, remote: 'https://github.com/Org/RepoA.git' },
        }),
        log: () => undefined,
        reconcileIntervalMs: 0,
      }
      ;(ctx.provide as unknown as (name: string, value: unknown) => unknown)(
        'workspaceRegistry',
        registryOf([{ id: 'ws-a', title: 'Repo A', path: workspace }]),
      )
      applyDependencies(
        ctx as never,
        { remoteAgentsStateDir: join(workspace, 'remote-agents') },
        options as never,
      )
      await waitFor(() => fakeSchedule.tasks.length === 1)
      const task = fakeSchedule.tasks[0]
      if (task === undefined) throw new Error('replay task missing')
      return { ctx, fakeSchedule, task }
    }
    const first = await setup()
    let crashArmed = true
    first.ctx.on('tools/post-execute', async (exec, _result, next) => {
      if (exec.name === 'dependencies_finish' && crashArmed) {
        crashArmed = false
        first.ctx.agents
          .get(scheduleRoot)
          ?.cancel({ kind: 'hook', reason: 'result delivery crash' }, { keepInbox: false })
        return {
          kind: 'block',
          feedback: [{ type: 'text', text: 'result delivery crashed' }],
        }
      }
      return next()
    })
    const root = await addRoot(first.ctx, workspace, scheduleRoot)
    const anchor = '2026-12-28T09:00:00.000Z'
    first.fakeSchedule.deliver(first.task.id, {
      scheduledAt: anchor,
      targetSessionId: scheduleRoot,
      messageId: 'msg-dependencies-replay',
    })
    root.followup(scheduleMessage(first.task.id, anchor, first.task.prompt))
    await waitFor(() => {
      const occurrence = Object.values(readJournal(stateDir).occurrences)[0]
      return occurrence?.state === 'failed'
    })
    await root.whenIdle().catch(() => undefined)
    const crashOccurrence = Object.values(readJournal(stateDir).occurrences)[0]
    expect(crashOccurrence).toMatchObject({ state: 'failed', summary: 'recorded before crash' })
    const firstSessions = first.ctx.sessions as unknown as {
      flush(session: Agent['session']): Promise<boolean>
    }
    await firstSessions.flush(root.session).catch(() => false)
    await disposeContext(first.ctx)

    const second = await setup()
    const resumed = await second.ctx.agents.resume({
      resumeSessionId: scheduleRoot,
      agentOptions: { provider: 'scripted', model: 'test' },
    })
    const restored = resumed.agent
    await waitFor(() => second.ctx.goals.get(restored)?.phase === 'complete', 15_000)
    await restored.whenIdle().catch(() => undefined)
    const occurrence = Object.values(readJournal(stateDir).occurrences)[0]
    expect(occurrence).toMatchObject({ state: 'failed', summary: 'recorded before crash' })
    const results = toolResults(restored)
    const replay = results.find((result) => result.callId === 'call-replay-finish-again')
    expect(replay?.isError).toBe(false)
    expect(JSON.parse(replay?.text ?? '{}')).toMatchObject({
      recorded: false,
      reason: 'already-finished',
      occurrenceKey: occurrence?.occurrenceKey,
      outcome: 'failed',
      summary: 'recorded before crash',
    })
    expect(results.find((result) => result.callId === 'call-replay-complete')).toMatchObject({
      name: 'update_goal',
      isError: false,
    })
  }, 30_000)

  it('recovers a restarted Dependencies occurrence after technical pause or retryable block', async () => {
    for (const mode of ['technical-pause', 'retryable-block'] as const) {
      const workspace = mkdtempSync(join(tmpdir(), `dsh-goal-loop-dependencies-${mode}-`))
      tempDirs.push(workspace)
      const scheduleRoot = `root-dependencies-${mode}` as SessionId
      const shared: SharedState = {
        generation: 0,
        counts: new Map(),
        requests: [],
        validatorCalls: [],
      }
      const ctxRef = { ctx: undefined as unknown as Context }
      const stateDir = join(workspace, 'dependencies-state')
      const script = (_options: GenerateOptions, index: number, ctx: Context) => {
        if (index === 0) return toolCallChunks(`call-${mode}-admit`, 'dependencies_admit', '{}')
        if (index === 1) {
          if (mode === 'retryable-block') {
            const agent = ctx.agents.get(scheduleRoot)
            const goal = agent === undefined ? undefined : ctx.goals.get(agent)
            if (agent !== undefined && goal !== undefined && goal.phase === 'active') {
              ctx.goals.block(
                agent,
                { id: goal.id, revision: goal.revision },
                { code: 'prompt-rejected', message: 'retry the goal round' },
              )
            }
          }
          return textChunks('Work remains.')
        }
        if (mode === 'technical-pause' && index === 2) {
          ctx.agents
            .get(scheduleRoot)
            ?.cancel({ kind: 'hook', reason: 'technical reset' }, { keepInbox: false })
          return textChunks('Interrupted.')
        }
        const finishIndex = mode === 'technical-pause' ? 3 : 2
        if (index === finishIndex)
          return toolCallChunks(
            `call-${mode}-finish`,
            'dependencies_finish',
            JSON.stringify({ outcome: 'completed', summary: 'recovered after restart' }),
          )
        if (index === finishIndex + 1) {
          const goal = ctx.goals.get(ctx.agents.get(scheduleRoot) as Agent)
          if (goal === undefined) throw new Error(`${mode} goal missing`)
          return toolCallChunks(
            `call-${mode}-complete`,
            'update_goal',
            JSON.stringify({ goal_id: goal.id, revision: goal.revision, action: 'complete' }),
          )
        }
        if (index === finishIndex + 2) return textChunks('Goal completed.')
        throw new Error(`unexpected ${mode} request ${String(index)}`)
      }
      const setup = async () => {
        const fakeSchedule = new FakeSchedule()
        const host = await mountHost(shared, ctxRef, script as LifecycleScript, fakeSchedule)
        const { ctx } = host
        ;(ctx.provide as unknown as (name: string, value: unknown) => unknown)('sessionQuery', {
          observeSession: async (id: SessionId) => ({
            events: persistedSessions.get(id)?.snapshotEvents() ?? [],
            [Symbol.dispose]: () => undefined,
          }),
        })
        const options = {
          stateDir,
          now: () => Date.parse('2026-12-28T09:05:00.000Z'),
          timeZone: 'UTC',
          git: fakeGit({
            [workspace]: { git: true, remote: 'https://github.com/Org/RepoA.git' },
          }),
          log: () => undefined,
          reconcileIntervalMs: 0,
        }
        ;(ctx.provide as unknown as (name: string, value: unknown) => unknown)(
          'workspaceRegistry',
          registryOf([{ id: 'ws-a', title: 'Repo A', path: workspace }]),
        )
        applyDependencies(
          ctx as never,
          { remoteAgentsStateDir: join(workspace, 'remote-agents') },
          options as never,
        )
        await waitFor(() => fakeSchedule.tasks.length === 1)
        const task = fakeSchedule.tasks[0]
        if (task === undefined) throw new Error('task missing')
        return { ctx, fakeSchedule, task }
      }
      const first = await setup()
      const root = await addRoot(first.ctx, workspace, scheduleRoot)
      const anchor = '2026-12-28T09:00:00.000Z'
      first.fakeSchedule.deliver(first.task.id, {
        scheduledAt: anchor,
        targetSessionId: scheduleRoot,
        messageId: `msg-${mode}`,
      })
      root.followup(scheduleMessage(first.task.id, anchor, first.task.prompt))
      if (mode === 'technical-pause') {
        await waitFor(() => (shared.counts.get(scheduleRoot) ?? 0) >= 3)
        await new Promise((resolve) => setTimeout(resolve, 30))
      } else {
        await waitFor(() => {
          const goal = first.ctx.goals.get(root)
          return goal?.phase === 'blocked' && goal.blockedReason?.code === 'prompt-rejected'
        })
      }
      const sessions = first.ctx.sessions as unknown as {
        flush(session: Agent['session']): Promise<boolean>
      }
      await sessions.flush(root.session).catch(() => false)
      await disposeContext(first.ctx)

      const second = await setup()
      const resumed = await second.ctx.agents.resume({
        resumeSessionId: scheduleRoot,
        agentOptions: { provider: 'scripted', model: 'test' },
      })
      const restored = resumed.agent
      await waitFor(() => second.ctx.goals.get(restored)?.phase === 'complete', 15_000)
      await restored.whenIdle().catch(() => undefined)
      expect(Object.values(readJournal(stateDir).occurrences)[0]).toMatchObject({
        state: 'completed',
        summary: 'recovered after restart',
      })
      const admitCalls = restored.session
        .snapshotEvents()
        .filter(
          (event) =>
            event.type === 'tool/call' &&
            (event.data as { name?: string }).name === 'dependencies_admit',
        )
      expect(admitCalls).toHaveLength(1)
    }
  }, 40_000)
})
