import { describe, expect, it, vi } from 'vitest'
import { ClusterError } from '../src/host/cluster.js'
import {
  type ClusterCapabilityOwnership,
  type ClusterPeerRpcHandler,
  type ClusterPluginHostStatus,
  ClusterPluginService,
  type ClusterPluginServiceHost,
  type ClusterPluginStatus,
} from '../src/host/plugin-service.js'

const BASE_STATUS: ClusterPluginHostStatus = {
  configured: true,
  running: true,
  nodeId: 'pc-1',
  clusterId: 'home',
  role: 'voter',
  leaderId: 'pc-2',
  activeLeader: false,
  term: 4,
  commitIndex: 12,
  quorum: 2,
  voters: ['pc-1', 'pc-2'],
  workers: [],
  lease: null,
}

function ownership(
  overrides: Partial<ClusterCapabilityOwnership> = {},
): ClusterCapabilityOwnership {
  return {
    capability: 'memory-writer',
    ownerNodeId: 'pc-3',
    generation: 2,
    mode: 'emergency',
    term: 4,
    epoch: 1,
    updatedAt: 1000,
    ...overrides,
  }
}

function harness(initial: Partial<ClusterPluginHostStatus> = {}) {
  let status: ClusterPluginHostStatus = { ...BASE_STATUS, ...initial }
  const registered = new Map<string, (params: unknown, from: string) => Promise<unknown>>()
  const inboundDisposers: Array<() => void> = []
  const authorized = new Set<string>(['pc-2', 'pc-3', 'pc-1'])
  const revoked = new Set<string>()
  const requestPeer = vi.fn(
    async <T>(_nodeId: string, _method: string, _params: unknown, _timeoutMs?: number) =>
      ({ from: 'peer' }) as T,
  )
  const host: ClusterPluginServiceHost = {
    status: () => ({ ...status, voters: [...status.voters], workers: [...status.workers] }),
    authorizePeer: (nodeId) => {
      if (revoked.has(nodeId)) throw new ClusterError('node-revoked', `node ${nodeId} is revoked`)
      if (!authorized.has(nodeId))
        throw new ClusterError('unknown-node', `node ${nodeId} is untrusted`)
      if (nodeId.includes(':')) {
        throw new ClusterError('forbidden', `node ${nodeId} identity mismatch`)
      }
    },
    requestPeer: requestPeer as unknown as ClusterPluginServiceHost['requestPeer'],
    registerInbound: (method, handler) => {
      registered.set(method, handler)
      const dispose = () => registered.delete(method)
      inboundDisposers.push(dispose)
      return dispose
    },
  }
  const service = new ClusterPluginService({ host, pollIntervalMs: 0 })
  return {
    service,
    host,
    registered,
    requestPeer,
    setStatus(next: Partial<ClusterPluginHostStatus>) {
      status = { ...status, ...next }
    },
    revoke(nodeId: string) {
      revoked.add(nodeId)
    },
    quarantine(nodeId: string) {
      authorized.delete(nodeId)
    },
  }
}

describe('ClusterPluginService', () => {
  it('publishes leadership snapshots and notifies subscribers only on changes', () => {
    const h = harness()
    const snapshots: ClusterPluginStatus[] = []
    const listener = vi.fn((status: ClusterPluginStatus) => snapshots.push(status))
    const dispose = h.service.subscribe(listener)

    expect(listener).toHaveBeenCalledTimes(1)
    expect(snapshots[0]).toMatchObject({
      configured: true,
      nodeId: 'pc-1',
      leaderId: 'pc-2',
      activeLeader: false,
      term: 4,
      owners: {},
    })

    h.service.refresh()
    expect(listener).toHaveBeenCalledTimes(1)

    h.setStatus({ leaderId: 'pc-3', term: 5, activeLeader: true })
    h.service.refresh()
    expect(listener).toHaveBeenCalledTimes(2)
    expect(snapshots[1]).toMatchObject({ leaderId: 'pc-3', term: 5, activeLeader: true })

    h.service.updateCapabilityOwnership(ownership())
    expect(listener).toHaveBeenCalledTimes(3)
    expect(snapshots[2]!.owners['memory-writer']).toEqual(ownership())

    dispose()
    h.setStatus({ leaderId: 'pc-1' })
    h.service.refresh()
    expect(listener).toHaveBeenCalledTimes(3)
  })

  it('resolves the current writer and calls it locally or over the mesh', async () => {
    const h = harness()
    const handler = vi.fn<ClusterPeerRpcHandler>(async (params) => ({
      accepted: true,
      params,
    }))
    h.service.registerPeerRpc('plugin.hindsight.memory', handler)

    expect(h.service.currentWriter('memory-writer')).toBe('pc-2')
    await expect(
      h.service.callCurrentWriter(
        'memory-writer',
        'plugin.hindsight.memory',
        { op: 'recall' },
        { timeoutMs: 500 },
      ),
    ).resolves.toEqual({ from: 'peer' })
    expect(h.requestPeer).toHaveBeenCalledWith(
      'pc-2',
      'plugin.hindsight.memory',
      { op: 'recall' },
      500,
    )
    expect(handler).not.toHaveBeenCalled()

    h.setStatus({ leaderId: 'pc-1', activeLeader: true })
    await expect(
      h.service.callCurrentWriter('memory-writer', 'plugin.hindsight.memory', { op: 'retain' }),
    ).resolves.toEqual({ accepted: true, params: { op: 'retain' } })
    expect(handler).toHaveBeenCalledWith({ op: 'retain' }, 'pc-1')
    expect(h.requestPeer).toHaveBeenCalledTimes(1)
  })

  it('uses explicit capability ownership and never falls back when ownership is cleared', async () => {
    const h = harness()
    h.service.registerPeerRpc('plugin.hindsight.memory', async () => 'ok')

    h.service.updateCapabilityOwnership(ownership({ ownerNodeId: 'pc-3' }))
    expect(h.service.currentWriter('memory-writer')).toBe('pc-3')
    await h.service.callCurrentWriter('memory-writer', 'plugin.hindsight.memory', {})
    expect(h.requestPeer).toHaveBeenLastCalledWith('pc-3', 'plugin.hindsight.memory', {}, undefined)

    h.service.updateCapabilityOwnership(ownership({ ownerNodeId: null, mode: 'none' }))
    expect(h.service.currentWriter('memory-writer')).toBeNull()
    await expect(
      h.service.callCurrentWriter('memory-writer', 'plugin.hindsight.memory', {}),
    ).rejects.toMatchObject({ code: 'leader-unavailable' })
  })

  it('refuses a writer call when no writer or no allowlisted local RPC exists', async () => {
    const h = harness({ leaderId: null, activeLeader: false })
    expect(h.service.currentWriter('memory-writer')).toBeNull()
    await expect(
      h.service.callCurrentWriter('memory-writer', 'plugin.hindsight.memory', {}),
    ).rejects.toMatchObject({ code: 'leader-unavailable' })

    h.setStatus({ leaderId: 'pc-2', activeLeader: false })
    await expect(
      h.service.callCurrentWriter('memory-writer', 'plugin.hindsight.memory', {}),
    ).rejects.toMatchObject({ code: 'invalid-request' })
    expect(h.requestPeer).not.toHaveBeenCalled()
  })

  it('registers only namespaced plugin RPCs and rejects duplicates and malformed handlers', async () => {
    const h = harness()
    const handler = async () => 'ok'

    for (const method of [
      '',
      'recall',
      'raft.requestVote',
      'remote-agents.lead.open',
      'plugin.',
      'plugin.only',
    ]) {
      expect(() => h.service.registerPeerRpc(method, handler)).toThrow(ClusterError)
    }
    expect(() => h.service.registerPeerRpc('plugin.hindsight.memory', null as never)).toThrow(
      ClusterError,
    )

    const dispose = h.service.registerPeerRpc('plugin.hindsight.memory', handler)
    expect(() => h.service.registerPeerRpc('plugin.hindsight.memory', handler)).toThrow(
      ClusterError,
    )
    dispose()
    const again = h.service.registerPeerRpc('plugin.hindsight.memory', handler)
    again()
    expect(h.registered.size).toBe(0)
  })

  it('authorizes a paired peer before invoking its RPC handler', async () => {
    const h = harness()
    const handler = vi.fn(async () => ({ entries: [] }))
    h.service.registerPeerRpc('plugin.hindsight.memory', handler)
    const inbound = h.registered.get('plugin.hindsight.memory')
    expect(inbound).toBeTypeOf('function')

    await expect(inbound!({ op: 'recall' }, 'pc-2')).resolves.toEqual({ entries: [] })
    expect(handler).toHaveBeenCalledWith({ op: 'recall' }, 'pc-2')

    handler.mockClear()
    for (const [peer, setup] of [
      ['intruder', () => {}],
      ['pc-9', () => h.revoke('pc-9')],
      ['pc-2:spoofed', () => {}],
    ] as const) {
      setup()
      await expect(inbound!({ op: 'retain' }, peer)).rejects.toBeInstanceOf(ClusterError)
    }
    expect(handler).not.toHaveBeenCalled()
  })

  it('stops dispatching disposed RPCs and isolates a failing subscriber', async () => {
    const h = harness()
    const handler = vi.fn(async () => 'ok')
    const dispose = h.service.registerPeerRpc('plugin.hindsight.memory', handler)
    const inbound = h.registered.get('plugin.hindsight.memory')!
    dispose()
    await expect(inbound({}, 'pc-2')).rejects.toMatchObject({ code: 'invalid-request' })
    expect(handler).not.toHaveBeenCalled()

    const good = vi.fn()
    h.service.subscribe(() => {
      throw new Error('subscriber broke')
    })
    h.service.subscribe(good)
    h.setStatus({ term: 6 })
    expect(() => h.service.refresh()).not.toThrow()
    expect(good).toHaveBeenCalled()
  })
})
