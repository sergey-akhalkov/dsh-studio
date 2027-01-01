import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as OpenspecIssuesPlugin from '../../lib/index.js'
import { StateStore, type WorkItemRecord } from '../../lib/store.js'

const contexts: Context[] = []

afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose().catch(() => undefined)
})

async function flush(): Promise<void> {
  for (let index = 0; index < 12; index += 1) await Promise.resolve()
}

function tempRoot(): string {
  return mkdtempSync(join(tmpdir(), 'openspec-plugin-'))
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

function bindingConfig(): Record<string, unknown> {
  return {
    id: 'main',
    provider: 'github',
    server: 'github.test',
    scope: 'owner/repo',
    nodeId: 'local',
    workspaceId: 'ws-1',
    targetBranch: 'main',
    agentPreset: 'openspec-issues',
    credentialRef: 'bot',
    maintainers: ['owner'],
  }
}

function seedItem(root: string): void {
  const store = new StateStore(join(root, 'state.json'))
  const item: WorkItemRecord = {
    workItemId: 'work-1',
    bindingId: 'main',
    issueNumber: 1,
    issueUrl: 'https://tracker.test/1',
    sessionId: 'session-1',
    sessionConfirmed: true,
    workspaceId: 'ws-1',
    agentPreset: 'openspec-issues',
    phase: 'explore',
    state: 'working',
    generation: 1,
    planIteration: 0,
    processedRevisions: {},
    consumedAnswers: [],
    prs: [],
    outbox: [],
    job: {
      id: 'job-1',
      requestId: 'req-1',
      generation: 1,
      phase: 'explore',
      promptDigest: 'digest',
      state: 'queued',
      createdAt: '2027-01-01T00:00:00.000Z',
    },
  }
  store.update((draft) => {
    draft.items['main:1'] = item
  })
}

describe('openspec issues Host plugin lifecycle', () => {
  it('stays inert without a valid enabled binding and schedules no timer', async () => {
    vi.useFakeTimers()
    const ctx = new Context()
    contexts.push(ctx)
    const tools = new Map<string, unknown>()
    const commands = new Map<string, unknown>()
    ctx.provide('tools', {
      register(definition: { readonly name: string }) {
        tools.set(definition.name, definition)
        return () => tools.delete(definition.name)
      },
    })
    ctx.provide('commands', {
      register(command: { readonly name: string }) {
        commands.set(command.name, command)
        return () => commands.delete(command.name)
      },
    })
    await ctx.plugin(OpenspecIssuesPlugin, { stateDir: tempRoot(), bindings: [] })
    await flush()
    expect(ctx.get('openspecIssues')).toBeUndefined()
    expect(tools.size).toBe(0)
    expect(commands.size).toBe(0)
    expect(vi.getTimerCount()).toBe(0)

    await ctx.plugin(OpenspecIssuesPlugin, {
      stateDir: tempRoot(),
      bindings: [{ ...bindingConfig(), scope: '' }],
    })
    await flush()
    expect(ctx.get('openspecIssues')).toBeUndefined()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('defers service registrations, publishes read-only status and makes late work inert on dispose', async () => {
    vi.useFakeTimers()
    const root = tempRoot()
    seedItem(root)
    const ctx = new Context()
    contexts.push(ctx)
    const reads: string[] = []
    ctx.provide('credentials', {
      readRecord: async () => ({ kind: 'api-key', key: 'test-token' }),
    })
    ctx.provide('workspaceRegistry', {
      list: () => [{ id: 'ws-1' }],
    })
    ctx.provide('sessionController', {
      create: async (request: { readonly sessionId: string }) => ({
        sessionId: request.sessionId,
      }),
      prompt: async () => ({ accepted: true }),
      events: async () => [],
    })
    ctx.provide('sessionQuery', {
      readSession: async (sessionId: string) => {
        reads.push(sessionId)
        return { events: [] }
      },
    })
    const tools = new Map<string, Record<string, unknown>>()
    const commands = new Map<string, Record<string, unknown>>()
    const toolService = {
      register(definition: { readonly name: string }) {
        tools.set(definition.name, definition as unknown as Record<string, unknown>)
        return () => tools.delete(definition.name)
      },
    }
    const commandService = {
      register(command: { readonly name: string }) {
        commands.set(command.name, command as unknown as Record<string, unknown>)
        return () => commands.delete(command.name)
      },
    }
    const fetchSpy = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url === 'https://api.github.com/user') return jsonResponse({ login: 'bot' })
      if (url.includes('/repos/owner/repo/issues')) return jsonResponse([])
      throw new Error(`unexpected provider call: ${url}`)
    })
    vi.stubGlobal('fetch', fetchSpy)
    const config = {
      stateDir: root,
      remoteAgentsStateDir: join(root, 'remote-agents'),
      bindings: [{ ...bindingConfig(), server: 'github.com' }],
    }
    const fiber = await ctx.plugin(OpenspecIssuesPlugin, config)
    await flush()
    const service = ctx.get('openspecIssues') as Record<string, unknown>
    expect(Object.keys(service)).toEqual(['status'])
    expect(service).not.toHaveProperty('retry')
    expect(service).not.toHaveProperty('rebind')
    expect(service).not.toHaveProperty('reconcile')
    const status = (service.status as () => Record<string, unknown>)()
    expect(status).toMatchObject({ counts: { running: 1 } })
    expect(vi.getTimerCount()).toBeGreaterThanOrEqual(1)
    expect(tools.size).toBe(0)
    expect(commands.size).toBe(0)

    ctx.provide('tools', toolService)
    await flush()
    ctx.provide('commands', commandService)
    await flush()
    expect([...tools.keys()]).toEqual(['openspec_issues_publish'])
    expect([...commands.keys()]).toEqual(['openspec-issues'])
    const tool = tools.get('openspec_issues_publish') as {
      readonly parameters: { readonly required: string[] }
      execute(args: unknown, exec: { agent?: { id?: string } }): Promise<unknown>
    }
    expect(tool.parameters.required).toEqual(['op', 'jobId'])
    const command = commands.get('openspec-issues') as {
      handler(invocation: { rawInput?: string }): Promise<{ text: string }>
    }
    const statusText = await command.handler({ rawInput: 'status' })
    expect(statusText.text).toContain('"counts"')

    ;(ctx as unknown as { emit: (...args: unknown[]) => void }).emit(
      'session/event',
      { id: 'session-1' },
      { type: 'agent/status' },
    )
    await flush()
    expect(reads).toEqual(['session-1'])

    await fiber.dispose()
    await flush()
    expect(tools.size).toBe(0)
    expect(commands.size).toBe(0)
    expect(ctx.get('openspecIssues')).toBeUndefined()
    expect(vi.getTimerCount()).toBe(0)
    const callsAfterDispose = fetchSpy.mock.calls.length
    ;(ctx as unknown as { emit: (...args: unknown[]) => void }).emit(
      'session/event',
      { id: 'session-1' },
      { type: 'agent/status' },
    )
    await flush()
    expect(reads).toEqual(['session-1'])
    await expect(
      tool.execute(
        { op: 'summary', body: 'Late write', jobId: 'job-1' },
        { agent: { id: 'session-1' } },
      ),
    ).rejects.toThrow()
    expect(fetchSpy.mock.calls.length).toBe(callsAfterDispose)

    const reloaded = await ctx.plugin(OpenspecIssuesPlugin, config)
    await flush()
    expect(ctx.get('openspecIssues')).toBeDefined()
    expect(tools.size).toBe(1)
    expect(commands.size).toBe(1)
    expect(vi.getTimerCount()).toBeGreaterThanOrEqual(1)
    await reloaded.dispose()
    await flush()
    expect(tools.size).toBe(0)
    expect(commands.size).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })
})
