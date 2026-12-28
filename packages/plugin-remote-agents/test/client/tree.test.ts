import { describe, expect, it } from 'vitest'
import {
  isLocalRowSelected,
  isRemoteRowSelected,
  resultMatchesTarget,
  targetFromSession,
} from '../../src/client/selection.js'
import { sameRemoteTarget } from '../../src/client/state.js'
import { buildCatalogTree } from '../../src/client/tree.js'
import type { CatalogSession, RemoteCatalog } from '../../src/client/types.js'

function session(
  nodeId: string,
  sessionId: string,
  workspaceId: string,
  extra: Partial<CatalogSession> = {},
): CatalogSession {
  return {
    nodeId,
    sessionId,
    title: sessionId,
    workspaceId,
    running: false,
    archived: false,
    status: 'completed',
    attention: false,
    attentionCount: 0,
    ...extra,
  }
}

function catalog(nodeId: string, profileId: string): RemoteCatalog {
  return {
    nodeId,
    clusterId: 'cluster-1',
    profileId,
    instanceId: 'default',
    workspaces: [
      { id: 'ws-1', title: 'project', path: '/work/project', sessionIds: ['s-1', 's-2'] },
      { id: 'ws-empty', title: 'empty', path: '/work/empty', sessionIds: [] },
    ],
    sessions: [
      session(nodeId, 's-1', 'ws-1', { title: 'Completed work', updatedAt: 10 }),
      session(nodeId, 's-2', 'ws-1', { title: 'Active work', running: true, updatedAt: 20 }),
      session(nodeId, 's-3', 'ws-1', {
        title: 'Needs owner',
        attention: true,
        attentionCount: 1,
        updatedAt: 5,
      }),
    ],
    subagents: [],
    generatedAt: 1,
  }
}

describe('remote PC workspace tree model', () => {
  it('shows real workspace contents and sorts attention, running, then completed sessions', () => {
    const tree = buildCatalogTree(catalog('pc-a', 'default'), '', 'pc-a')
    expect(tree.map((row) => row.workspace.title)).toEqual(['project', 'empty'])
    expect(tree[0]?.key).toBe('pc-a:ws-1')
    expect(tree[0]?.sessions.map((row) => row.sessionId)).toEqual(['s-3', 's-2', 's-1'])
    expect(tree[1]?.sessions).toEqual([])
  })

  it('filters by workspace or session title and keeps explicit empty rows for matching workspaces', () => {
    const tree = buildCatalogTree(catalog('pc-a', 'default'), 'active', 'pc-a')
    expect(tree.map((row) => row.key)).toEqual(['pc-a:ws-1'])
    expect(tree[0]?.sessions.map((row) => row.sessionId)).toEqual(['s-2'])
    expect(buildCatalogTree(catalog('pc-a', 'default'), 'empty', 'pc-a')).toMatchObject([
      { key: 'pc-a:ws-empty', sessions: [] },
    ])
  })

  it('keeps same-named workspaces on different PCs distinct and retains offline catalog rows', () => {
    const first = buildCatalogTree(catalog('pc-a', 'default'), '', 'pc-a')
    const second = buildCatalogTree(
      { ...catalog('pc-b', 'default'), stale: true } as RemoteCatalog,
      '',
      'pc-b',
    )
    expect(first[0]?.key).not.toBe(second[0]?.key)
    expect(second[0]?.workspace.title).toBe(first[0]?.workspace.title)
    expect(second[0]?.sessions[0]?.nodeId).toBe('pc-b')
  })
})

describe('remote selection identity', () => {
  it('builds and compares composite cluster/node/profile/instance/session targets', () => {
    const row = session('pc-a', 's-1', 'ws-1', { profileId: 'desktop' })
    const target = targetFromSession(row, catalog('pc-a', 'default'))
    expect(target).toMatchObject({
      clusterId: 'cluster-1',
      nodeId: 'pc-a',
      profileId: 'desktop',
      instanceId: 'default',
      workspaceId: 'ws-1',
      sessionId: 's-1',
    })
    expect(sameRemoteTarget(target, { ...target })).toBe(true)
    expect(sameRemoteTarget(target, { ...target, profileId: 'other' })).toBe(false)
    expect(sameRemoteTarget(target, { ...target, profileId: undefined })).toBe(false)
    expect(sameRemoteTarget(target, { ...target, sessionId: 's-2' })).toBe(false)
    expect(sameRemoteTarget(null, target)).toBe(false)
  })

  it('highlights remote rows only on the remote panel and local rows only on native conversation', () => {
    const c = catalog('pc-a', 'default')
    const row = c.sessions[0]
    if (row === undefined) throw new Error('missing test session')
    const target = targetFromSession(row, c)
    expect(isRemoteRowSelected('remote-agents-session', target, row, c)).toBe(true)
    expect(isRemoteRowSelected('other-panel', target, row, c)).toBe(false)
    expect(
      isRemoteRowSelected('remote-agents-session', { ...target, profileId: 'other' }, row, c),
    ).toBe(false)
    expect(isLocalRowSelected(null, 's-1', 's-1')).toBe(true)
    expect(isLocalRowSelected('remote-agents-session', 's-1', 's-1')).toBe(false)
    expect(isLocalRowSelected(null, 's-1', 's-2')).toBe(false)
  })

  it('rejects a session read whose returned profile or instance no longer matches the open target', () => {
    const target = {
      clusterId: 'cluster-1',
      nodeId: 'pc-a',
      profileId: 'desktop',
      instanceId: 'instance-a',
      sessionId: 's-1',
    }
    const result = {
      clusterId: 'cluster-1',
      nodeId: 'pc-a',
      profileId: 'desktop',
      instanceId: 'instance-a',
    }
    expect(resultMatchesTarget(target, result)).toBe(true)
    expect(resultMatchesTarget(target, { ...result, profileId: 'other' })).toBe(false)
    expect(resultMatchesTarget(target, { ...result, instanceId: 'instance-b' })).toBe(false)
    expect(resultMatchesTarget(target, { ...result, nodeId: 'pc-b' })).toBe(false)
  })
})
