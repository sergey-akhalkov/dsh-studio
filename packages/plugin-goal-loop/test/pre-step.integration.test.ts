import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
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
import * as GoalLoop from '../src/host/index.js'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    schedule: { kind: 'schedule' }
  }
}

const tempDirs: string[] = []
const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) {
    await ctx.fiber.dispose().catch(() => undefined)
  }
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

class ScriptedAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []
  onRequest?: (options: GenerateOptions) => void
  response?: (options: GenerateOptions, index: number) => readonly StreamChunk[]
  gate?: Promise<void>

  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    this.onRequest?.(options)
    if (this.gate !== undefined) await this.gate
    const chunks = this.response?.(options, this.requests.length - 1)
    if (chunks !== undefined) {
      for (const chunk of chunks) yield chunk
      return
    }
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: 'Done.' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Done.' } }
    yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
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
      return new ArraySessionData(log, this)
    })
  }

  open(_id: SessionId, _options: SessionDataWriteOptions | SessionDataReadOptions): Promise<never> {
    return Promise.reject(new Error('in-memory test store cannot open persisted data'))
  }
}

async function mountHost(
  options: {
    driver?: boolean
    commands?: boolean
    toolGoal?: boolean
    scheduleKind?: string
    scheduleView?: (request: { readonly id: string }) => Promise<unknown>
  } = {},
): Promise<{
  ctx: Context
  adapter: ScriptedAdapter
  dir: string
}> {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-goal-loop-pre-step-'))
  tempDirs.push(dir)
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, {})
  const adapter = new ScriptedAdapter()
  ctx.llm.registerAdapter(['scripted'], adapter)
  await ctx.plugin(GoalService, { defaultMaxGoalRounds: 1 })
  if (options.toolGoal === true) await ctx.plugin(ToolGoal, { blockedAfterConsecutiveRounds: 1 })
  if (options.commands === true) {
    await ctx.plugin(CommandRuntime)
    await ctx.plugin(CommandGoal)
  }
  if (options.scheduleKind !== undefined || options.scheduleView !== undefined) {
    ;(ctx.provide as unknown as (name: string, value: unknown) => unknown)('schedule', {
      view:
        options.scheduleView ??
        (async ({ id }: { readonly id: string }) => ({
          id,
          target: { kind: options.scheduleKind },
        })),
    })
  }
  if (options.driver !== false) await ctx.plugin(GoalRoundDriver)
  await ctx.plugin(GoalLoop)
  return { ctx, adapter, dir }
}

async function until(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 1_000
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for state')
    await new Promise((resolve) => setTimeout(resolve, 1))
  }
}

function installCapturingValidator(
  ctx: Context,
  decide: (prompt: string) => 'allow' | 'deny',
): string[] {
  const prompts: string[] = []
  ;(ctx.provide as unknown as (name: string, value: unknown) => unknown)('subagents', {
    getProvider: () => ({
      name: 'spawn',
      capabilities: { agentPreset: true, agentOptions: true },
      inheritsParentContext: false,
    }),
    startActivation: async (spec: { prompt?: readonly { type?: string; text?: string }[] }) => {
      const prompt = (spec.prompt ?? []).map((block) => block.text ?? '').join('\n')
      prompts.push(prompt)
      const verdict = decide(prompt)
      const reason = verdict === 'allow' ? 'user confirmed' : 'dependency not confirmed'
      return {
        result: Promise.resolve({
          stopReason: 'completed',
          output: [{ type: 'text', text: JSON.stringify({ verdict, reason }) }],
        }),
        dispose: async () => undefined,
      }
    },
  })
  return prompts
}

async function addRoot(ctx: Context, dir: string, id = 'root-1') {
  const sessionId = id as SessionId
  await ctx.agents.create({
    sessionId,
    meta: { cwd: dir },
    agentOptions: { provider: 'scripted', model: 'test' },
  })
  const agent = ctx.agents.get(sessionId)
  if (agent === undefined) throw new Error('root agent was not created')
  return agent
}

type RootAgent = ReturnType<typeof addRoot> extends Promise<infer A> ? A : never

function enqueueDirect(agent: RootAgent, text: string): void {
  agent.followup(
    createUserMessage({
      content: [{ type: 'text', text }],
      source: { kind: 'user' },
    }),
  )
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

async function sendDirect(agent: RootAgent, text: string) {
  enqueueDirect(agent, text)
  await agent.whenIdle().catch(() => undefined)
}

describe('published-message goal hook', () => {
  it('creates an armed goal before the adapter request for an accepted direct message', async () => {
    const { ctx, adapter, dir } = await mountHost()
    const agent = await addRoot(ctx, dir)
    const atRequest: Array<{ phase: string | undefined; activation: string | undefined }> = []
    adapter.onRequest = (options) => {
      const target = options.sessionId === undefined ? undefined : ctx.agents.get(options.sessionId)
      const goal = target === undefined ? undefined : ctx.goals.get(target)
      atRequest.push({ phase: goal?.phase, activation: goal?.activation })
    }

    await sendDirect(agent, 'Do the work')

    expect(adapter.requests).toHaveLength(2)
    expect(atRequest[0]).toEqual({ phase: 'active', activation: 'armed' })
    expect(ctx.goals.get(agent)?.phase).toBe('blocked')
    expect(ctx.goals.get(agent)?.blockedReason?.code).toBe('round-limit')
  })

  it('creates no goal when a downstream pre-step listener rejects the step', async () => {
    const { ctx, adapter, dir } = await mountHost()
    ctx.on('agent/pre-step', async () => ({ kind: 'reject' }), { prepend: true })
    const agent = await addRoot(ctx, dir)

    await sendDirect(agent, 'Do not start')

    expect(adapter.requests).toEqual([])
    expect(ctx.goals.get(agent)).toBeUndefined()
  })

  it('creates no goal when a downstream listener removes the direct message', async () => {
    const { ctx, adapter, dir } = await mountHost()
    ctx.on('agent/pre-step', async () => ({ kind: 'enter', messages: [] }), { prepend: true })
    const agent = await addRoot(ctx, dir)

    await sendDirect(agent, 'Do not start')

    expect(adapter.requests).toEqual([])
    expect(ctx.goals.get(agent)).toBeUndefined()
  })

  it('creates no goal when a pre-step listener throws', async () => {
    const { ctx, adapter, dir } = await mountHost()
    ctx.on(
      'agent/pre-step',
      async () => {
        throw new Error('pre-step failed')
      },
      { prepend: true },
    )
    const agent = await addRoot(ctx, dir)

    await sendDirect(agent, 'Do not start')

    expect(adapter.requests).toEqual([])
    expect(ctx.goals.get(agent)).toBeUndefined()
  })

  it('creates no goal when the turn aborts during user/message publication', async () => {
    const { ctx, adapter, dir } = await mountHost()
    let cancelled = false
    ctx.on('session/event', (session, event) => {
      if (cancelled || event.type !== 'user/message') return
      if ((event.data.source as { kind?: string } | undefined)?.kind !== 'user') return
      cancelled = true
      ctx.agents.get(session.id)?.cancel({ kind: 'user' }, { keepInbox: false })
    })
    const agent = await addRoot(ctx, dir)

    await sendDirect(agent, 'Do not start')

    expect(cancelled).toBe(true)
    expect(adapter.requests).toEqual([])
    expect(ctx.goals.get(agent)).toBeUndefined()
  })

  it('keeps two root sessions isolated', async () => {
    const { ctx, adapter, dir } = await mountHost()
    const first = await addRoot(ctx, dir, 'root-1')
    const second = await addRoot(ctx, dir, 'root-2')
    let release!: () => void
    adapter.gate = new Promise<void>((resolve) => {
      release = resolve
    })

    enqueueDirect(first, 'First session work')
    enqueueDirect(second, 'Second session work')
    await until(() => adapter.requests.length === 2)

    const firstInFlight = ctx.goals.get(first)
    const secondInFlight = ctx.goals.get(second)
    expect(firstInFlight).toMatchObject({
      objective: 'First session work',
      phase: 'active',
      activation: 'armed',
    })
    expect(secondInFlight).toMatchObject({
      objective: 'Second session work',
      phase: 'active',
      activation: 'armed',
    })
    expect(firstInFlight?.id).not.toBe(secondInFlight?.id)
    release()
    await Promise.all([first.whenIdle(), second.whenIdle()]).catch(() => undefined)

    expect(ctx.goals.get(first)).toMatchObject({
      objective: 'First session work',
      phase: 'blocked',
      roundsStarted: 1,
    })
    expect(ctx.goals.get(second)).toMatchObject({
      objective: 'Second session work',
      phase: 'blocked',
      roundsStarted: 1,
    })
    expect(ctx.goals.get(first)?.blockedReason?.code).toBe('round-limit')
    expect(ctx.goals.get(second)?.blockedReason?.code).toBe('round-limit')
    expect(adapter.requests.filter((request) => request.sessionId === 'root-1')).toHaveLength(2)
    expect(adapter.requests.filter((request) => request.sessionId === 'root-2')).toHaveLength(2)
    const userTexts = (agent: RootAgent): string[] =>
      agent.session
        .snapshotEvents()
        .filter((event) => event.type === 'user/message')
        .flatMap((event) =>
          Array.isArray(event.data.content)
            ? event.data.content
                .filter(
                  (block): block is { type: 'text'; text: string } =>
                    typeof block === 'object' &&
                    block !== null &&
                    (block as { type?: unknown }).type === 'text',
                )
                .map((block) => block.text)
            : [],
        )
    expect(userTexts(first).join('\n')).toContain('First session work')
    expect(userTexts(first).join('\n')).not.toContain('Second session work')
    expect(userTexts(second).join('\n')).toContain('Second session work')
    expect(userTexts(second).join('\n')).not.toContain('First session work')
  })

  it('lets the explicit /goal resume command bypass the agent resume gate', async () => {
    const { ctx, dir } = await mountHost({ driver: false, commands: true })
    const agent = await addRoot(ctx, dir)
    const created = ctx.goals.create(agent, { objective: 'Owner login task' })
    ctx.goals.block(
      agent,
      { id: created.id, revision: created.revision },
      {
        code: 'validated-stop',
        message: 'Waiting for you: enter MFA',
      },
    )
    const execution = await (
      ctx as unknown as {
        commands: {
          execute(
            target: unknown,
            line: string,
            attachments: readonly unknown[],
            signal: AbortSignal,
          ): Promise<{ result: { kind: string } } | undefined>
        }
      }
    ).commands.execute(agent, '/goal resume', [], new AbortController().signal)
    expect(execution?.result.kind).toBe('success')
    expect(ctx.goals.get(agent)?.phase).toBe('active')
    expect(ctx.goals.get(agent)?.activation).toBe('armed')
  })

  it('keeps turn evidence through get_goal and a real update_goal resume', async () => {
    const { ctx, adapter, dir } = await mountHost({ driver: false, toolGoal: true })
    const validatorPrompts = installCapturingValidator(ctx, (prompt) =>
      prompt.includes('I logged in; continue') ? 'allow' : 'deny',
    )
    const agent = await addRoot(ctx, dir)
    const created = ctx.goals.create(agent, { objective: 'Owner login task' })
    ctx.goals.block(
      agent,
      { id: created.id, revision: created.revision },
      { code: 'validated-stop', message: 'Waiting for you: enter MFA' },
    )
    adapter.response = (_options, index) => {
      if (index === 0) return toolCallChunks('call-get', 'get_goal', '{}')
      if (index === 1) {
        const current = ctx.goals.get(agent)
        if (current === undefined) return textChunks('No goal')
        return toolCallChunks(
          'call-resume',
          'update_goal',
          JSON.stringify({
            goal_id: current.id,
            revision: current.revision,
            action: 'resume',
          }),
        )
      }
      if (index === 3) {
        const current = ctx.goals.get(agent)
        if (current === undefined) return textChunks('No goal')
        return toolCallChunks(
          'call-resume-2',
          'update_goal',
          JSON.stringify({
            goal_id: current.id,
            revision: current.revision,
            action: 'resume',
          }),
        )
      }
      return textChunks('Resumed.')
    }

    await sendDirect(agent, 'I logged in; continue')

    expect(adapter.requests).toHaveLength(3)
    expect(ctx.goals.get(agent)?.phase).toBe('active')
    expect(ctx.goals.get(agent)?.activation).toBe('armed')
    expect(validatorPrompts).toHaveLength(1)
    expect(validatorPrompts[0]).toContain(
      'Recorded user-only dependency: Waiting for you: enter MFA',
    )
    expect(validatorPrompts[0]).toContain('I logged in; continue')
    const toolNames = agent.session
      .snapshotEvents()
      .filter((event) => event.type === 'tool/call')
      .map((event) => (event.data as { name?: string }).name)
    expect(toolNames).toEqual(expect.arrayContaining(['get_goal', 'update_goal']))

    const resumed = ctx.goals.get(agent)
    if (resumed === undefined) throw new Error('goal disappeared')
    ctx.goals.block(
      agent,
      { id: resumed.id, revision: resumed.revision },
      { code: 'validated-stop', message: 'Waiting for you: enter MFA' },
    )
    await sendDirect(agent, 'Check status')

    expect(adapter.requests).toHaveLength(5)
    expect(validatorPrompts).toHaveLength(2)
    expect(validatorPrompts[1]).toContain('Check status')
    expect(validatorPrompts[1]).not.toContain('I logged in; continue')
    expect(validatorPrompts[1]).toContain(
      'Recorded user-only dependency: Waiting for you: enter MFA',
    )
    expect(ctx.goals.get(agent)?.phase).toBe('blocked')
    expect(ctx.goals.get(agent)?.blockedReason?.code).toBe('validated-stop')
  })
})

describe('scheduled-message goal hook integration', () => {
  it('creates a goal before the adapter request for a target-new schedule delivery', async () => {
    const { ctx, adapter, dir } = await mountHost({ scheduleKind: 'new' })
    const agent = await addRoot(ctx, dir)
    const atRequest: Array<{ phase: string | undefined; activation: string | undefined }> = []
    adapter.onRequest = (options) => {
      const target = options.sessionId === undefined ? undefined : ctx.agents.get(options.sessionId)
      const goal = target === undefined ? undefined : ctx.goals.get(target)
      atRequest.push({ phase: goal?.phase, activation: goal?.activation })
    }
    agent.followup(scheduleMessage('task-1', '2026-12-30T13:14:57.106Z', 'Run the full task'))
    await agent.whenIdle().catch(() => undefined)
    expect(adapter.requests.length).toBeGreaterThanOrEqual(1)
    expect(atRequest[0]).toEqual({ phase: 'active', activation: 'armed' })
    expect(ctx.goals.get(agent)?.objective).toContain('Run the full task')
  })

  it('creates no goal for a schedule target other than new or a rejected step', async () => {
    const existing = await mountHost({ scheduleKind: 'session', driver: false })
    const existingAgent = await addRoot(existing.ctx, existing.dir)
    existingAgent.followup(scheduleMessage('task-1', '2026-12-30T13:14:57.106Z', 'Send a reminder'))
    await existingAgent.whenIdle().catch(() => undefined)
    expect(existing.adapter.requests).toHaveLength(1)
    expect(existing.ctx.goals.get(existingAgent)).toBeUndefined()

    const rejected = await mountHost({ scheduleKind: 'new', driver: false })
    rejected.ctx.on('agent/pre-step', async () => ({ kind: 'reject' }), { prepend: true })
    const rejectedAgent = await addRoot(rejected.ctx, rejected.dir)
    rejectedAgent.followup(scheduleMessage('task-1', '2026-12-30T13:14:57.106Z', 'Do not start'))
    await rejectedAgent.whenIdle().catch(() => undefined)
    expect(rejected.adapter.requests).toEqual([])
    expect(rejected.ctx.goals.get(rejectedAgent)).toBeUndefined()
  })

  it('rejects duplicate target-new delivery before the adapter request', async () => {
    const { ctx, adapter, dir } = await mountHost({ scheduleKind: 'new', driver: false })
    const agent = await addRoot(ctx, dir)
    agent.followup(scheduleMessage('task-1', '2026-12-30T13:14:57.106Z', 'Run once'))
    await agent.whenIdle().catch(() => undefined)
    expect(adapter.requests).toHaveLength(1)
    const goalId = ctx.goals.get(agent)?.id
    agent.followup(scheduleMessage('task-1', '2026-12-30T13:14:57.106Z', 'Run once'))
    await agent.whenIdle().catch(() => undefined)
    expect(adapter.requests).toHaveLength(1)
    expect(ctx.goals.get(agent)?.id).toBe(goalId)
  })

  it('keeps schedule traffic out of direct-human evidence', async () => {
    const { ctx, dir } = await mountHost({ scheduleKind: 'new', driver: false })
    const agent = await addRoot(ctx, dir)
    agent.followup(scheduleMessage('task-1', '2026-12-30T13:14:57.106Z', 'Run the task'))
    await agent.whenIdle().catch(() => undefined)
    const goal = ctx.goals.get(agent)
    if (goal === undefined) throw new Error('scheduled goal missing')
    ctx.goals.block(
      agent,
      { id: goal.id, revision: goal.revision },
      { code: 'validated-stop', message: 'Waiting for you: login' },
    )
    const prompts = installCapturingValidator(ctx, () => 'deny')
    agent.followup(scheduleMessage('task-1', '2026-12-30T13:15:57.106Z', 'Run another task'))
    await agent.whenIdle().catch(() => undefined)
    expect(prompts).toHaveLength(0)
  })

  it('creates no goal when a downstream listener removes or throws on a schedule step', async () => {
    const removed = await mountHost({ scheduleKind: 'new', driver: false })
    removed.ctx.on('agent/pre-step', async () => ({ kind: 'enter', messages: [] }), {
      prepend: true,
    })
    const removedAgent = await addRoot(removed.ctx, removed.dir)
    removedAgent.followup(scheduleMessage('task-1', '2026-12-30T13:14:57.106Z', 'Do not start'))
    await removedAgent.whenIdle().catch(() => undefined)
    expect(removed.adapter.requests).toEqual([])
    expect(removed.ctx.goals.get(removedAgent)).toBeUndefined()

    const failed = await mountHost({ scheduleKind: 'new', driver: false })
    failed.ctx.on(
      'agent/pre-step',
      async () => {
        throw new Error('pre-step failed')
      },
      { prepend: true },
    )
    const failedAgent = await addRoot(failed.ctx, failed.dir)
    failedAgent.followup(scheduleMessage('task-1', '2026-12-30T13:14:57.106Z', 'Do not start'))
    await failedAgent.whenIdle().catch(() => undefined)
    expect(failed.adapter.requests).toEqual([])
    expect(failed.ctx.goals.get(failedAgent)).toBeUndefined()
  })

  it('does not mutate a goal when the turn aborts during the async Schedule lookup', async () => {
    let releaseView!: () => void
    let markViewStarted!: () => void
    const viewStarted = new Promise<void>((resolve) => {
      markViewStarted = resolve
    })
    const viewGate = new Promise<void>((resolve) => {
      releaseView = resolve
    })
    const { ctx, adapter, dir } = await mountHost({
      driver: false,
      scheduleView: async ({ id }) => {
        markViewStarted()
        await viewGate
        return { id, target: { kind: 'new' } }
      },
    })
    const agent = await addRoot(ctx, dir)
    agent.followup(scheduleMessage('task-1', '2026-12-30T13:14:57.106Z', 'Do not create'))
    await viewStarted
    agent.cancel({ kind: 'user' }, { keepInbox: false })
    releaseView()
    await agent.whenIdle().catch(() => undefined)
    expect(adapter.requests).toEqual([])
    expect(ctx.goals.get(agent)).toBeUndefined()
  })

  it('keeps stock completion authority on the first schedule turn and completes in the goal round', async () => {
    const { ctx, adapter, dir } = await mountHost({
      scheduleKind: 'new',
      toolGoal: true,
    })
    const agent = await addRoot(ctx, dir)
    let requestIndex = 0
    adapter.response = () => {
      const goal = ctx.goals.get(agent)
      requestIndex += 1
      if (goal !== undefined && (requestIndex === 1 || requestIndex === 3)) {
        return toolCallChunks(
          `call-${String(requestIndex)}`,
          'update_goal',
          JSON.stringify({ goal_id: goal.id, revision: goal.revision, action: 'complete' }),
        )
      }
      return textChunks('Done.')
    }
    agent.followup(scheduleMessage('task-1', '2026-12-30T13:14:57.106Z', 'Run the task'))
    await agent.whenIdle().catch(() => undefined)
    expect(adapter.requests.length).toBeGreaterThanOrEqual(4)
    const toolResults = agent.session
      .snapshotEvents()
      .filter((event) => event.type === 'tool/result')
      .map((event) => event.data.message as { isError?: boolean; content?: unknown })
    expect(toolResults[0]?.isError).toBe(true)
    expect(JSON.stringify(toolResults[0]?.content)).toContain(
      'direct human turn or the current goal round',
    )
    expect(toolResults.some((result) => result.isError !== true)).toBe(true)
    expect(ctx.goals.get(agent)?.phase).toBe('complete')
  })
})
