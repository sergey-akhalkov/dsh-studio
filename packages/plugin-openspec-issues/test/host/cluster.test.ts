import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import {
  AdaptivePlacement,
  type ClusterNodeCatalog,
  type IssueClusterService,
  installClusterWorker,
  parseRepoRemote,
  RoutingSessionDriver,
  remoteMatchesBinding,
} from '../../lib/cluster.js'
import * as OpenspecIssuesPlugin from '../../lib/index.js'
import { type SessionDriver, SessionHistoryUnavailableError } from '../../lib/sessions.js'
import type { WorkItemRecord } from '../../lib/store.js'
import { FakeSessions } from '../support/fake.js'
import { makeBinding, observe, onlyItem, setupLane } from './helpers.js'

function catalog(
  nodeId: string,
  maxTasksPerPc: number,
  workspaces: ClusterNodeCatalog['workspaces'],
): ClusterNodeCatalog {
  return { nodeId, maxTasksPerPc, workspaces }
}

function item(overrides: Partial<WorkItemRecord> = {}): WorkItemRecord {
  return {
    workItemId: 'work-1',
    bindingId: 'main',
    issueNumber: 1,
    issueUrl: 'https://github.com/acme/repo/issues/1',
    sessionId: 'session-1',
    workspaceId: 'ws-a',
    agentPreset: 'openspec-issues',
    phase: 'explore',
    state: 'working',
    generation: 1,
    planIteration: 0,
    processedRevisions: {},
    consumedAnswers: [],
    prs: [],
    outbox: [],
    ...overrides,
  }
}

function activeOn(nodeId: string, id = nodeId): WorkItemRecord {
  return item({
    workItemId: id,
    assignedNodeId: nodeId,
    assignedWorkspaceId: `${nodeId}-ws`,
    job: {
      id: `job:${id}`,
      requestId: `req:${id}`,
      generation: 1,
      phase: 'explore',
      promptDigest: 'digest',
      state: 'queued',
      createdAt: '2027-01-01T00:00:00.000Z',
    },
  })
}

class FakeCluster implements IssueClusterService {
  readonly handlers = new Map<string, (params: unknown, from: string) => unknown>()
  readonly calls: Array<{ nodeId: string; method: string; params: unknown }> = []
  catalogs: Record<string, ClusterNodeCatalog | Error>
  statusValue: {
    configured: boolean
    nodeId?: string
    voters?: string[]
    workers?: string[]
  }

  constructor(catalogs: Record<string, ClusterNodeCatalog | Error>) {
    this.catalogs = catalogs
    this.statusValue = {
      configured: true,
      nodeId: 'pc-a',
      voters: ['pc-a', 'pc-b', 'pc-c'],
      workers: ['pc-a', 'pc-b', 'pc-c'],
    }
  }

  status() {
    return this.statusValue
  }

  registerPeerRpc(method: string, handler: (params: unknown, from: string) => unknown): () => void {
    this.handlers.set(method, handler)
    return () => this.handlers.delete(method)
  }

  async callPeer<T>(nodeId: string, method: string, params: unknown): Promise<T> {
    this.calls.push({ nodeId, method, params })
    if (method === 'plugin.openspec-issues.catalog') {
      const result = this.catalogs[nodeId]
      if (result === undefined || result instanceof Error) throw result ?? new Error('missing node')
      return result as T
    }
    const handler = this.handlers.get(method)
    if (handler === undefined) throw new Error(`no handler for ${method}`)
    return (await handler(params, nodeId)) as T
  }
}

describe('cluster repository placement', () => {
  const binding = makeBinding('github', {
    server: 'github.com',
    scope: 'acme/repo',
    workspaceId: 'ws-a',
  })

  it('parses common https, ssh and scp remotes and matches the issue repository', () => {
    expect(parseRepoRemote('https://github.com/Acme/Repo.git')).toEqual({
      host: 'github.com',
      path: 'acme/repo',
    })
    expect(parseRepoRemote('git@github.com:acme/repo.git')).toEqual({
      host: 'github.com',
      path: 'acme/repo',
    })
    expect(parseRepoRemote('ssh://git@github.com/acme/repo')).toEqual({
      host: 'github.com',
      path: 'acme/repo',
    })
    expect(remoteMatchesBinding('git@github.com:acme/repo.git', binding)).toBe(true)
    expect(remoteMatchesBinding('https://github.com/acme/other.git', binding)).toBe(false)
    expect(remoteMatchesBinding('https://gitlab.example.test/acme/repo.git', binding)).toBe(false)
    expect(
      remoteMatchesBinding(
        'https://onedev.example.test/PROJ/repo.git',
        makeBinding('onedev', {
          server: 'https://onedev.example.test',
          scope: 'PROJ/repo',
        }),
      ),
    ).toBe(true)
  })

  it('balances new items over eligible PCs and enforces each PC capacity', async () => {
    const catalogs: Record<string, ClusterNodeCatalog | Error> = {
      'pc-a': catalog('pc-a', 1, [{ id: 'ws-a', remotes: ['https://github.com/acme/repo.git'] }]),
      'pc-b': catalog('pc-b', 1, [{ id: 'ws-b', remotes: ['https://github.com/acme/other.git'] }]),
      'pc-c': catalog('pc-c', 2, [{ id: 'ws-c', remotes: ['git@github.com:acme/repo.git'] }]),
    }
    const cluster = new FakeCluster(catalogs)
    const placement = new AdaptivePlacement({
      getCluster: () => cluster,
      localCatalog: (nodeId) => catalogs[nodeId] as ClusterNodeCatalog,
    })
    const choose = (
      overrides: {
        items?: WorkItemRecord[]
        reservations?: ReadonlyMap<string, number>
        item?: Partial<WorkItemRecord>
      } = {},
    ) =>
      placement.choose({
        binding,
        item: item(overrides.item),
        items: overrides.items ?? [],
        reservations: overrides.reservations ?? new Map(),
        maxLocal: 1,
      })
    expect(await choose()).toEqual({ nodeId: 'pc-a', workspaceId: 'ws-a' })
    expect(await choose({ items: [activeOn('pc-a')] })).toEqual({
      nodeId: 'pc-c',
      workspaceId: 'ws-c',
    })
    expect(
      await choose({
        items: [activeOn('pc-a'), activeOn('pc-c')],
        reservations: new Map([['pc-c', 1]]),
      }),
    ).toBeUndefined()
    expect(await choose({ item: { assignedNodeId: 'pc-c', assignedWorkspaceId: 'ws-c' } })).toEqual(
      {
        nodeId: 'pc-c',
        workspaceId: 'ws-c',
      },
    )
    catalogs['pc-c'] = new Error('offline')
    expect(
      await choose({ item: { assignedNodeId: 'pc-c', assignedWorkspaceId: 'ws-c' } }),
    ).toBeUndefined()
    expect(
      await new AdaptivePlacement({
        getCluster: () => cluster,
        localCatalog: (nodeId) => catalogs[nodeId] as ClusterNodeCatalog,
      }).choose({
        binding: makeBinding('github', { server: 'github.com', scope: 'acme/other' }),
        item: item(),
        items: [],
        reservations: new Map(),
        maxLocal: 1,
      }),
    ).toEqual({ nodeId: 'pc-b', workspaceId: 'ws-b' })
  })

  it('never assigns to a PC without a workspace for the issue repository', async () => {
    const catalogs: Record<string, ClusterNodeCatalog | Error> = {
      'pc-a': catalog('pc-a', 1, [{ id: 'ws-a', remotes: ['https://github.com/acme/other.git'] }]),
      'pc-b': catalog('pc-b', 1, [{ id: 'ws-b', remotes: [] }]),
      'pc-c': catalog('pc-c', 1, []),
    }
    const cluster = new FakeCluster(catalogs)
    const placement = new AdaptivePlacement({
      getCluster: () => cluster,
      localCatalog: (nodeId) => catalogs[nodeId] as ClusterNodeCatalog,
    })
    expect(
      await placement.choose({
        binding,
        item: item(),
        items: [],
        reservations: new Map(),
        maxLocal: 1,
      }),
    ).toBeUndefined()
  })
})

describe('cluster issue worker RPC', () => {
  it('routes session operations to the assigned remote PC', async () => {
    const local = new FakeSessions()
    const calls: Array<{ nodeId: string; params: Record<string, unknown> }> = []
    const cluster = {
      status: () => ({ configured: true, nodeId: 'pc-a' }),
      registerPeerRpc: () => () => {},
      callPeer: async (nodeId: string, _method: string, params: unknown) => {
        const record = params as Record<string, unknown>
        calls.push({ nodeId, params: record })
        if (record.op === 'ensure') return { ok: true, result: { sessionId: record.sessionId } }
        if (record.op === 'exists') return { ok: true, result: { exists: true } }
        if (record.op === 'prompt') return { ok: true, result: { outcome: 'accepted', cursor: 4 } }
        if (record.op === 'events')
          return { ok: false, code: 'session-history-unavailable', message: 'missing' }
        throw new Error('unexpected operation')
      },
    } as unknown as IssueClusterService
    const driver: SessionDriver = new RoutingSessionDriver({
      local,
      getCluster: () => cluster,
      localNodeId: () => 'pc-a',
    })
    await driver.ensure({
      workspaceId: 'ws-a',
      sessionId: 'local-session',
      agentPreset: 'openspec-issues',
      nodeId: 'pc-a',
    })
    expect(local.ensureInputs).toHaveLength(1)
    expect(calls).toHaveLength(0)
    await driver.ensure({
      workspaceId: 'ws-b',
      sessionId: 'remote-session',
      agentPreset: 'openspec-issues',
      nodeId: 'pc-b',
    })
    expect(await driver.exists('remote-session', 'pc-b')).toBe(true)
    expect(await driver.prompt('remote-session', 'req', 'text', 'pc-b')).toEqual({
      outcome: 'accepted',
      cursor: 4,
    })
    expect(calls.map((entry) => entry.params.op)).toEqual(['ensure', 'exists', 'prompt'])
    expect(calls.every((entry) => entry.nodeId === 'pc-b')).toBe(true)
    await expect(driver.events('remote-session', 0, 'pc-b')).rejects.toBeInstanceOf(
      SessionHistoryUnavailableError,
    )
  })

  it('advertises local workspaces and repository remotes to the coordinator', async () => {
    const cluster = {
      status: () => ({ configured: true, nodeId: 'pc-b' }),
      registerPeerRpc: (method: string, handler: (params: unknown, from: string) => unknown) => {
        handlers.set(method, handler)
        return () => handlers.delete(method)
      },
    } as unknown as IssueClusterService
    const handlers = new Map<string, (params: unknown, from: string) => unknown>()
    const services: Record<string, unknown> = {
      workspaceRegistry: {
        list: () => [{ id: 'ws-b', title: 'Repo', path: '/repo' }],
      },
      sessions: {
        get: (sessionId: string) =>
          sessionId === 'known' ? { snapshotEvents: () => [] } : undefined,
      },
    }
    const dispose = installClusterWorker({
      cluster,
      get: (name) => services[name],
      maxTasksPerPc: 2,
      getEngine: () => undefined,
      readRemotes: () => ['git@github.com:acme/repo.git'],
    })
    const catalogResult = (await handlers.get('plugin.openspec-issues.catalog')?.({}, 'pc-a')) as
      | ClusterNodeCatalog
      | undefined
    expect(catalogResult).toEqual({
      nodeId: 'pc-b',
      maxTasksPerPc: 2,
      workspaces: [
        {
          id: 'ws-b',
          title: 'Repo',
          path: '/repo',
          remotes: ['git@github.com:acme/repo.git'],
        },
      ],
    })
    expect(
      await handlers.get('plugin.openspec-issues.session')?.(
        { op: 'exists', sessionId: 'known' },
        'pc-a',
      ),
    ).toEqual({ ok: true, result: { exists: true } })
    expect(
      await handlers.get('plugin.openspec-issues.session')?.(
        { op: 'ensure', sessionId: 's', workspaceId: 'missing', agentPreset: 'p' },
        'pc-a',
      ),
    ).toEqual({
      ok: false,
      code: 'workspace-not-found',
      message: 'workspace is not registered on this PC',
    })
    expect(
      await handlers.get('plugin.openspec-issues.publish')?.(
        { sessionId: 'known', args: { op: 'summary' } },
        'pc-a',
      ),
    ).toMatchObject({ ok: false, code: 'not-coordinator' })
    dispose()
    expect(handlers.size).toBe(0)
  })
})

describe('issue engine cluster assignment', () => {
  it('persists the selected PC and workspace and dispatches there', async () => {
    const choices: Array<{ nodeId: string; workspaceId: string } | undefined> = [
      { nodeId: 'pc-b', workspaceId: 'ws-remote' },
    ]
    const lane = setupLane({
      maxActiveItems: 1,
      placement: {
        choose: async () => {
          return choices.shift()
        },
      },
    })
    lane.tracker.addIssue(1, ['openspec-explore'])
    await observe(lane.engine, lane.tracker, lane.binding)
    const work = onlyItem(lane.store)
    expect(work.assignedNodeId).toBe('pc-b')
    expect(work.assignedWorkspaceId).toBe('ws-remote')
    expect(work.sessionConfirmed).toBe(true)
    expect(lane.sessions.ensureInputs[0]).toMatchObject({
      nodeId: 'pc-b',
      workspaceId: 'ws-remote',
    })
    expect(lane.sessions.prompts[0]?.nodeId).toBe('pc-b')
    expect(lane.sessions.prompts[0]?.text).toContain('workspace ws-remote')
  })
})

describe('cluster worker host activation', () => {
  it('registers RPCs and the publish tool without tracker bindings', async () => {
    const ctx = new Context()
    const handlers = new Map<string, (params: unknown, from: string) => unknown>()
    const tools = new Map<string, unknown>()
    ctx.provide('remoteAgentsCluster', {
      status: () => ({ configured: true, nodeId: 'pc-b', voters: ['pc-a', 'pc-b'] }),
      registerPeerRpc: (method: string, handler: (params: unknown, from: string) => unknown) => {
        handlers.set(method, handler)
        return () => handlers.delete(method)
      },
      callPeer: async () => {
        throw new Error('not used')
      },
    })
    ctx.provide('workspaceRegistry', { list: () => [] })
    ctx.provide('tools', {
      register: (definition: { name: string }) => {
        tools.set(definition.name, definition)
        return () => tools.delete(definition.name)
      },
    })
    const fiber = await ctx.plugin(OpenspecIssuesPlugin, { bindings: [] })
    for (let index = 0; index < 20; index += 1) await Promise.resolve()
    expect([...handlers.keys()].sort()).toEqual([
      'plugin.openspec-issues.catalog',
      'plugin.openspec-issues.publish',
      'plugin.openspec-issues.session',
      'plugin.openspec-issues.sync',
    ])
    expect([...tools.keys()]).toEqual(['openspec_issues_publish'])
    await fiber.dispose()
    for (let index = 0; index < 20; index += 1) await Promise.resolve()
    expect(handlers.size).toBe(0)
    expect(tools.size).toBe(0)
  })

  it('runs issue coordination only while this PC is the cluster leader', async () => {
    const root = mkdtempSync(join(tmpdir(), 'openspec-cluster-leader-'))
    const ctx = new Context()
    const handlers = new Map<string, (params: unknown, from: string) => unknown>()
    let listener: (() => void) | undefined
    const status = {
      configured: true,
      nodeId: 'pc-b',
      activeLeader: false,
      voters: ['pc-a', 'pc-b'],
    }
    ctx.provide('remoteAgentsCluster', {
      status: () => status,
      subscribe: (next: () => void) => {
        listener = next
        return () => {
          listener = undefined
        }
      },
      registerPeerRpc: (method: string, handler: (params: unknown, from: string) => unknown) => {
        handlers.set(method, handler)
        return () => handlers.delete(method)
      },
      callPeer: async () => {
        throw new Error('not used')
      },
    })
    ctx.provide('workspaceRegistry', { list: () => [{ id: 'ws-1', path: join(root, 'repo') }] })
    ctx.provide('credentials', {
      readRecord: async () => ({ kind: 'api-key', key: 'token' }),
    })
    const requests: string[] = []
    const fetchStub = async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      requests.push(url)
      if (url.endsWith('/user')) {
        return new Response(JSON.stringify({ login: 'bot' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      if (url.includes('/repos/owner/repo/issues')) {
        return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } })
      }
      throw new Error(`unexpected provider call: ${url}`)
    }
    const originalFetch = globalThis.fetch
    globalThis.fetch = fetchStub as typeof fetch
    const fiber = await ctx.plugin(OpenspecIssuesPlugin, {
      stateDir: root,
      remoteAgentsStateDir: join(root, 'remote-agents'),
      cluster: true,
      bindings: [makeBinding('github', { server: 'github.com' })],
    })
    for (let index = 0; index < 30; index += 1) await Promise.resolve()
    expect(requests).toEqual([])
    expect(ctx.get('openspecIssues')).toBeUndefined()
    expect(handlers.has('plugin.openspec-issues.catalog')).toBe(true)
    status.activeLeader = true
    listener?.()
    for (let index = 0; index < 100 && requests.length < 2; index += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    expect(requests).toContain('https://api.github.com/user')
    expect(requests.some((url) => url.includes('/repos/owner/repo/issues'))).toBe(true)
    expect(ctx.get('openspecIssues')).toBeDefined()
    const callsBeforeDemotion = requests.length
    status.activeLeader = false
    listener?.()
    for (let index = 0; index < 30; index += 1) await Promise.resolve()
    expect((ctx.get('openspecIssues') as { status(): { active?: boolean } }).status().active).toBe(
      false,
    )
    expect(requests.length).toBe(callsBeforeDemotion)
    await fiber.dispose()
    globalThis.fetch = originalFetch
  })
})
