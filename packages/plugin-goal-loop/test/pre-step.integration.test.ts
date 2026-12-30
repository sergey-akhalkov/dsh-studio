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

  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    this.onRequest?.(options)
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
  options: { driver?: boolean; commands?: boolean; toolGoal?: boolean } = {},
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
  if (options.driver !== false) await ctx.plugin(GoalRoundDriver)
  await ctx.plugin(GoalLoop)
  return { ctx, adapter, dir }
}

function installAllowValidator(ctx: Context): void {
  ;(ctx.provide as unknown as (name: string, value: unknown) => unknown)('subagents', {
    getProvider: () => ({
      name: 'spawn',
      capabilities: { agentPreset: true, agentOptions: true },
      inheritsParentContext: false,
    }),
    startActivation: async () => ({
      result: Promise.resolve({
        stopReason: 'completed',
        output: [{ type: 'text', text: '{"verdict":"allow","reason":"user confirmed"}' }],
      }),
      dispose: async () => undefined,
    }),
  })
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

async function sendDirect(
  agent: ReturnType<typeof addRoot> extends Promise<infer A> ? A : never,
  text: string,
) {
  agent.followup(
    createUserMessage({
      content: [{ type: 'text', text }],
      source: { kind: 'user' },
    }),
  )
  await agent.whenIdle().catch(() => undefined)
}

describe('published-message goal hook', () => {
  it('creates an armed goal before the adapter request for an accepted direct message', async () => {
    const { ctx, adapter, dir } = await mountHost()
    const agent = await addRoot(ctx, dir)
    let phaseAtRequest: string | undefined
    adapter.onRequest = (options) => {
      const target = options.sessionId === undefined ? undefined : ctx.agents.get(options.sessionId)
      phaseAtRequest = target === undefined ? undefined : ctx.goals.get(target)?.phase
    }

    await sendDirect(agent, 'Do the work')

    expect(adapter.requests).toHaveLength(2)
    expect(phaseAtRequest).toBe('active')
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

    await sendDirect(first, 'First session work')

    expect(ctx.goals.get(first)?.phase).toBe('blocked')
    expect(ctx.goals.get(second)).toBeUndefined()
    expect(adapter.requests.every((request) => request.sessionId === 'root-1')).toBe(true)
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
    installAllowValidator(ctx)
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
      return textChunks('Resumed.')
    }

    await sendDirect(agent, 'I logged in; continue')

    expect(adapter.requests).toHaveLength(3)
    expect(ctx.goals.get(agent)?.phase).toBe('active')
    expect(ctx.goals.get(agent)?.activation).toBe('armed')
    const toolNames = agent.session
      .snapshotEvents()
      .filter((event) => event.type === 'tool/call')
      .map((event) => (event.data as { name?: string }).name)
    expect(toolNames).toEqual(expect.arrayContaining(['get_goal', 'update_goal']))
  })
})
