import { existsSync, mkdtempSync } from 'node:fs'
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

async function waitFor(check: () => boolean): Promise<void> {
  for (let index = 0; index < 100; index += 1) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error('condition was not reached')
}

function tempRoot(): string {
  return mkdtempSync(join(tmpdir(), 'openspec-host-'))
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

function bindingConfig(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'main',
    provider: 'github',
    server: 'github.com',
    scope: 'owner/repo',
    nodeId: 'local',
    workspaceId: 'ws-1',
    targetBranch: 'main',
    agentPreset: 'openspec-issues',
    credentialRef: 'bot',
    maintainers: ['owner'],
    ...overrides,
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

function hostContext(workspaces: readonly string[], credentialReads?: string[]): Context {
  const ctx = new Context()
  contexts.push(ctx)
  ctx.provide('credentials', {
    readRecord: async (ref: string) => {
      credentialReads?.push(ref)
      return { kind: 'api-key', key: `token-${ref}` }
    },
  })
  ctx.provide('workspaceRegistry', {
    list: () => workspaces.map((id) => ({ id })),
  })
  return ctx
}

describe('openspec issues Host binding activation', () => {
  it('persists binding identity and actor, rejects workspace changes and different-actor rotation, and allows same-actor rotation', async () => {
    vi.useFakeTimers()
    const root = tempRoot()
    seedItem(root)
    const ctx = hostContext(['ws-1', 'ws-2'])
    const requests: string[] = []
    let actor = 'bot'
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
        requests.push(url)
        if (url === 'https://api.github.com/user') return jsonResponse({ login: actor })
        if (url.includes('/repos/owner/repo/issues')) return jsonResponse([])
        throw new Error(`unexpected provider call: ${url}`)
      }),
    )
    const first = await ctx.plugin(OpenspecIssuesPlugin, {
      stateDir: root,
      remoteAgentsStateDir: join(root, 'remote-agents'),
      bindings: [bindingConfig()],
    })
    await flush()
    const store = new StateStore(join(root, 'state.json'))
    expect(store.read().bindings.main?.identity).toEqual({
      id: 'main',
      provider: 'github',
      server: 'github.com',
      scope: 'owner/repo',
      nodeId: 'local',
      workspaceId: 'ws-1',
      targetBranch: 'main',
      agentPreset: 'openspec-issues',
    })
    expect(store.read().bindings.main?.actor).toBe('bot')
    expect(ctx.get('openspecIssues')).toBeDefined()
    expect(requests).toEqual(['https://api.github.com/user'])
    await first.dispose()
    await flush()

    const beforeWorkspaceChange = requests.length
    const changed = await ctx.plugin(OpenspecIssuesPlugin, {
      stateDir: root,
      remoteAgentsStateDir: join(root, 'remote-agents'),
      bindings: [bindingConfig({ workspaceId: 'ws-2' })],
    })
    await flush()
    expect(requests.length).toBe(beforeWorkspaceChange)
    expect(ctx.get('openspecIssues')).toBeUndefined()
    expect(vi.getTimerCount()).toBe(0)
    expect(store.read().bindings.main?.identity?.workspaceId).toBe('ws-1')
    await changed.dispose()
    await flush()

    actor = 'other-bot'
    const beforeActorChange = requests.length
    const rotated = await ctx.plugin(OpenspecIssuesPlugin, {
      stateDir: root,
      remoteAgentsStateDir: join(root, 'remote-agents'),
      bindings: [bindingConfig({ credentialRef: 'rotated' })],
    })
    await flush()
    expect(requests.slice(beforeActorChange)).toEqual(['https://api.github.com/user'])
    expect(ctx.get('openspecIssues')).toBeUndefined()
    expect(vi.getTimerCount()).toBe(0)
    expect(store.read().bindings.main?.actor).toBe('bot')
    expect(store.read().items['main:1']?.workspaceId).toBe('ws-1')
    await rotated.dispose()
    await flush()

    actor = 'bot'
    const beforeSameActor = requests.length
    const accepted = await ctx.plugin(OpenspecIssuesPlugin, {
      stateDir: root,
      remoteAgentsStateDir: join(root, 'remote-agents'),
      bindings: [bindingConfig({ credentialRef: 'rotated' })],
    })
    await flush()
    expect(requests.slice(beforeSameActor)).toEqual(['https://api.github.com/user'])
    expect(ctx.get('openspecIssues')).toBeDefined()
    expect(store.read().bindings.main?.actor).toBe('bot')
    expect(store.read().items['main:1']?.workspaceId).toBe('ws-1')
    await accepted.dispose()
    await flush()
  })

  it('rejects an unregistered workspace binding without provider requests and keeps valid bindings active', async () => {
    vi.useFakeTimers()
    const root = tempRoot()
    const credentialReads: string[] = []
    const ctx = hostContext(['ws-1'], credentialReads)
    const requests: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
        requests.push(url)
        if (url === 'https://api.github.com/user') return jsonResponse({ login: 'bot' })
        if (url.includes('/repos/owner/repo/issues')) return jsonResponse([])
        throw new Error(`unexpected provider call: ${url}`)
      }),
    )
    const fiber = await ctx.plugin(OpenspecIssuesPlugin, {
      stateDir: root,
      remoteAgentsStateDir: join(root, 'remote-agents'),
      bindings: [
        bindingConfig({
          id: 'missing',
          scope: 'owner/other',
          workspaceId: 'ws-missing',
          credentialRef: 'missing',
        }),
        bindingConfig(),
      ],
    })
    await flush()
    expect(requests).toEqual(['https://api.github.com/user'])
    expect(credentialReads).toEqual(['bot'])
    const store = new StateStore(join(root, 'state.json'))
    expect(store.read().bindings.main?.actor).toBe('bot')
    expect(store.read().bindings.missing).toBeUndefined()
    expect(ctx.get('openspecIssues')).toBeDefined()
    await fiber.dispose()
    await flush()

    const inertRoot = tempRoot()
    const inert = hostContext(['ws-1'])
    const inactiveFetch = vi.fn(async () => {
      throw new Error('unexpected provider call')
    })
    vi.stubGlobal('fetch', inactiveFetch)
    const rejected = await inert.plugin(OpenspecIssuesPlugin, {
      stateDir: inertRoot,
      bindings: [bindingConfig({ workspaceId: 'ws-missing' })],
    })
    await flush()
    expect(inactiveFetch).not.toHaveBeenCalled()
    expect(inert.get('openspecIssues')).toBeUndefined()
    expect(vi.getTimerCount()).toBe(0)
    expect(existsSync(join(inertRoot, 'state.json'))).toBe(false)
    await rejected.dispose()
  })

  it('routes GitHub requests through the configured server API mapping and rejects unsupported servers before any request', async () => {
    const checkRouting = async (server: string, expectedOrigin: string): Promise<string[]> => {
      const root = tempRoot()
      const ctx = hostContext(['ws-1'])
      const requests: string[] = []
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL | Request) => {
          const url =
            typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
          requests.push(url)
          if (url.endsWith('/user')) return jsonResponse({ login: 'bot' })
          if (url.includes('/repos/owner/repo/issues')) return jsonResponse([])
          throw new Error(`unexpected provider call: ${url}`)
        }),
      )
      const fiber = await ctx.plugin(OpenspecIssuesPlugin, {
        stateDir: root,
        remoteAgentsStateDir: join(root, 'remote-agents'),
        bindings: [bindingConfig({ server })],
      })
      await waitFor(() => requests.some((url) => url.includes('/repos/owner/repo/issues')))
      const store = new StateStore(join(root, 'state.json'))
      await waitFor(() => {
        try {
          return store.read().bindings.main?.lastScanAt !== undefined
        } catch {
          return false
        }
      })
      expect(store.read().bindings.main?.identity).toMatchObject({
        provider: 'github',
        server,
        scope: 'owner/repo',
        workspaceId: 'ws-1',
      })
      expect(store.read().bindings.main?.actor).toBe('bot')
      expect(requests.length).toBeGreaterThanOrEqual(2)
      expect(requests.every((url) => url.startsWith(`${expectedOrigin}/`))).toBe(true)
      expect(requests).toContain(`${expectedOrigin}/user`)
      await fiber.dispose()
      await flush()
      return requests
    }

    const publicRequests = await checkRouting('github.com', 'https://api.github.com')
    expect(publicRequests.some((url) => url.startsWith('https://api.github.com/repos/'))).toBe(true)
    await checkRouting('ghe.example.test', 'https://ghe.example.test/api/v3')

    const root = tempRoot()
    const ctx = hostContext(['ws-1'])
    const unsupportedFetch = vi.fn(async () => {
      throw new Error('unexpected provider call')
    })
    vi.stubGlobal('fetch', unsupportedFetch)
    const rejected = await ctx.plugin(OpenspecIssuesPlugin, {
      stateDir: root,
      remoteAgentsStateDir: join(root, 'remote-agents'),
      bindings: [bindingConfig({ server: 'https://github.com/owner/repo' })],
    })
    await flush()
    expect(unsupportedFetch).not.toHaveBeenCalled()
    expect(ctx.get('openspecIssues')).toBeUndefined()
    await rejected.dispose()
  })
})
