import { afterEach, describe, expect, it, vi } from 'vitest'
import { createActivityDefinitions } from '../../src/client/activities.js'
import { encodeRemoteSessionId } from '../../src/client/remote-session-bridge.js'
import { type HostRuntime, remoteAddressKey, remoteSelection } from '../../src/client/state.js'

function host(localNodeId: string): HostRuntime {
  const snapshot = {
    loaded: true,
    configured: true,
    localNodeId,
    cluster: { nodeId: localNodeId, leaderId: localNodeId },
  }
  return {
    state: {
      getSnapshot: () => snapshot,
      subscribe: () => () => undefined,
      set: () => undefined,
    },
    catalog: {
      getSnapshot: () => ({ loaded: true, peers: [] }),
      subscribe: () => () => undefined,
      set: () => undefined,
    },
    refresh: async () => undefined,
    start: () => undefined,
    stop: () => undefined,
  } as unknown as HostRuntime
}

function relationsResponse(kind: 'lead' | 'helper' | 'none', rows: readonly unknown[]): Response {
  return new Response(JSON.stringify({ ok: true, kind, rows }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
  remoteSelection.set(null)
})

describe('remote-agents Session panel activities', () => {
  it('registers lead and helper sections after Subagents at orders 210 and 211', () => {
    const definitions = createActivityDefinitions({}, host('pc-a'))
    expect(
      definitions.map((definition) => [definition.id, definition.order, definition.title()]),
    ).toEqual([
      ['remote-agents', 210, 'Remote subordinary agents'],
      ['remote-agents-lead', 211, 'Lead agent'],
    ])
  })

  it('lists remote helpers for a lead and opens the remote session view on click', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        relationsResponse('lead', [
          {
            nodeId: 'pc-b',
            sessionId: 'helper-1',
            title: 'Run full suite',
            role: 'helper',
            leadSessionId: 'lead-1',
            taskId: 'task-1',
            status: 'active',
            running: false,
            attention: true,
            attentionCount: 1,
            updatedAt: 100,
          },
        ]),
      ),
    )
    const selectPanel = vi.fn()
    const openSession = vi.fn()
    const definitions = createActivityDefinitions(
      { layout: { selectPanel }, uiWorkspace: { openSession } },
      host('pc-a'),
    )
    const source = definitions[0].observe('lead-1')
    const listener = vi.fn()
    const dispose = source.subscribe(listener)
    await vi.waitFor(() => expect(source.getSnapshot()).toHaveLength(1))
    const item = source.getSnapshot()[0]
    expect(item).toMatchObject({
      id: remoteAddressKey({ nodeId: 'pc-b', sessionId: 'helper-1' }),
      status: 'attention',
      text: 'Run full suite · pc-b',
    })
    expect(item?.details.description).toContain('PC: pc-b')
    expect(item?.details.description).toContain('Task: task-1')
    expect(listener).toHaveBeenCalled()
    item?.action.onClick()
    expect(openSession).toHaveBeenCalledWith(
      encodeRemoteSessionId({ nodeId: 'pc-b', sessionId: 'helper-1' }),
    )
    expect(remoteSelection.getSnapshot()).toMatchObject({
      nodeId: 'pc-b',
      sessionId: 'helper-1',
      role: 'helper',
      leadSessionId: 'lead-1',
    })
    expect(selectPanel).not.toHaveBeenCalled()
    dispose()
  })

  it('lists the local lead for a helper and opens the native Conversation locally', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        relationsResponse('helper', [
          {
            nodeId: 'pc-a',
            sessionId: 'lead-1',
            title: 'Fix auth tests',
            role: 'lead',
            status: 'active',
            running: true,
            attention: false,
            attentionCount: 0,
          },
        ]),
      ),
    )
    const selectPanel = vi.fn()
    const openSession = vi.fn()
    const definitions = createActivityDefinitions(
      { layout: { selectPanel }, uiWorkspace: { openSession } },
      host('pc-a'),
    )
    const source = definitions[1].observe('helper-1')
    const dispose = source.subscribe(() => undefined)
    await vi.waitFor(() => expect(source.getSnapshot()).toHaveLength(1))
    const item = source.getSnapshot()[0]
    expect(item).toMatchObject({
      id: remoteAddressKey({ nodeId: 'pc-a', sessionId: 'lead-1' }),
      status: 'running',
    })
    item?.action.onClick()
    expect(selectPanel).toHaveBeenCalledWith(null)
    expect(openSession).toHaveBeenCalledWith('lead-1')
    expect(remoteSelection.getSnapshot()).toBeNull()
    dispose()
  })

  it('hides both sections for ordinary sessions and keeps the last rows offline', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('node offline')
      }),
    )
    const definitions = createActivityDefinitions({}, host('pc-a'))
    const source = definitions[0].observe('ordinary')
    const dispose = source.subscribe(() => undefined)
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(source.getSnapshot()).toEqual([])
    dispose()
  })

  it('hides an empty lead section even when the session is the bound lead', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => relationsResponse('lead', [])),
    )
    const definitions = createActivityDefinitions({}, host('pc-a'))
    const source = definitions[0].observe('lead-without-helpers')
    const dispose = source.subscribe(() => undefined)
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(source.getSnapshot()).toEqual([])
    dispose()
  })

  it('clears previously loaded relation rows when a later Host read fails', async () => {
    vi.useFakeTimers()
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        relationsResponse('lead', [
          {
            nodeId: 'pc-b',
            sessionId: 'helper-1',
            title: 'Run full suite',
            status: 'active',
            running: true,
            attention: false,
            attentionCount: 0,
          },
        ]),
      )
      .mockRejectedValueOnce(new Error('host offline'))
    vi.stubGlobal('fetch', fetchMock)
    const definitions = createActivityDefinitions({}, host('pc-a'))
    const source = definitions[0].observe('lead-1')
    const dispose = source.subscribe(() => undefined)
    await vi.advanceTimersByTimeAsync(0)
    expect(source.getSnapshot()).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(5000)
    expect(source.getSnapshot()).toEqual([])
    dispose()
    vi.useRealTimers()
  })

  it('refreshes the row navigation target when the source instance changes', async () => {
    vi.useFakeTimers()
    const relations = (instanceId: string) =>
      relationsResponse('lead', [
        {
          nodeId: 'pc-b',
          clusterId: 'cluster-1',
          profileId: 'default',
          instanceId,
          sessionId: 'helper-1',
          title: 'Run full suite',
          role: 'helper',
          status: 'active',
          running: false,
          attention: false,
          attentionCount: 0,
        },
      ])
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(relations('instance-old'))
      .mockResolvedValueOnce(relations('instance-new'))
    vi.stubGlobal('fetch', fetchMock)
    const selectPanel = vi.fn()
    const definitions = createActivityDefinitions({ layout: { selectPanel } }, host('pc-a'))
    const source = definitions[0].observe('lead-1')
    const dispose = source.subscribe(() => undefined)
    await vi.advanceTimersByTimeAsync(0)
    expect(source.getSnapshot()).toHaveLength(1)
    source.getSnapshot()[0]?.action.onClick()
    expect(remoteSelection.getSnapshot()).toMatchObject({ instanceId: 'instance-old' })
    await vi.advanceTimersByTimeAsync(5000)
    expect(source.getSnapshot()).toHaveLength(1)
    source.getSnapshot()[0]?.action.onClick()
    expect(remoteSelection.getSnapshot()).toMatchObject({
      instanceId: 'instance-new',
      sessionId: 'helper-1',
    })
    dispose()
    vi.useRealTimers()
  })
})
