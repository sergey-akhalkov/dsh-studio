import {
  CapabilityFailoverController,
  DEFAULT_CAPABILITY_DEFINITIONS,
  MEMORY_WRITER_CAPABILITY,
  TELEGRAM_HUB_CAPABILITY,
} from '@dsh-studio/mesh-core'
import { describe, expect, it } from 'vitest'
import {
  ClusterPluginService,
  type ClusterPluginServiceHost,
  type ClusterPluginStatus,
} from '../src/host/plugin-service.js'

const TIMEOUT = 1000

function makeController(input: {
  node?: string
  voters: readonly string[]
  role?: 'voter' | 'worker' | 'both'
  lastSeenWall?: number
  startupWall?: number
}) {
  let mono = 0
  let wall = input.startupWall ?? 10000
  const controller = new CapabilityFailoverController({
    localNodeId: input.node ?? 'n1',
    voters: input.voters,
    ...(input.role === undefined ? {} : { role: input.role }),
    timeoutMs: TIMEOUT,
    startupMono: 0,
    startupWall: wall,
    ...(input.lastSeenWall === undefined ? {} : { lastSeenWall: input.lastSeenWall }),
    nowMono: () => mono,
    nowWall: () => wall,
  })
  return {
    controller,
    advance(ms: number) {
      mono += ms
      wall += ms
    },
    now: () => ({ mono, wall }),
    ready(...capabilities: string[]) {
      for (const capability of capabilities) controller.setDurableReady(capability, true)
    },
  }
}

describe('capability failover policy', () => {
  it('wires a policy snapshot into the published capability owner', () => {
    const status: ClusterPluginStatus = {
      configured: true,
      running: true,
      nodeId: 'n1',
      clusterId: 'home',
      role: 'voter',
      leaderId: null,
      activeLeader: false,
      term: 1,
      commitIndex: 1,
      quorum: 2,
      voters: ['n1', 'n2'],
      workers: [],
      lease: null,
      owners: {},
    }
    const host: ClusterPluginServiceHost = {
      status: () => status,
      authorizePeer: () => undefined,
      requestPeer: async () => {
        throw new Error('unexpected peer call')
      },
      registerInbound: () => () => undefined,
      now: () => 5000,
    }
    const service = new ClusterPluginService({ host, pollIntervalMs: 0 })
    const controller = service.createCapabilityFailover({
      timeoutMs: 1000,
      startupMono: 0,
      nowMono: () => 1000,
    })
    controller.setDurableReady(MEMORY_WRITER_CAPABILITY, true)
    service.applyCapabilityFailover(controller.evaluate())
    expect(service.currentWriter(MEMORY_WRITER_CAPABILITY)).toBe('n1')
    expect(service.status().owners[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      capability: MEMORY_WRITER_CAPABILITY,
      ownerNodeId: 'n1',
      mode: 'emergency',
      generation: expect.any(Number),
    })
  })

  it('tracks live Raft leader observations, joint membership and timeout through refresh without manual ownership updates', async () => {
    let status: ClusterPluginStatus = {
      configured: true,
      running: true,
      nodeId: 'n1',
      clusterId: 'home',
      role: 'voter',
      leaderId: null,
      activeLeader: false,
      term: 1,
      commitIndex: 1,
      quorum: 2,
      voters: ['n1', 'n2'],
      workers: [],
      jointWith: ['n3'],
      lease: null,
      owners: {},
    }
    let leader: { nodeId: string; term: number; epoch: number } | null = null
    const host: ClusterPluginServiceHost = {
      status: () => status,
      authorizePeer: () => undefined,
      requestPeer: async () => {
        throw new Error('peer offline')
      },
      registerInbound: () => () => undefined,
      activeLeaderObservation: () => leader,
      now: () => Date.now(),
    }
    const service = new ClusterPluginService({ host, pollIntervalMs: 0 })
    try {
      service.startLiveCapabilityFailover({ intervalMs: 0, timeoutMs: 20 })
      service.setCapabilityDurableReady(MEMORY_WRITER_CAPABILITY, true)
      let snapshot = await service.refreshCapabilityFailover()
      expect(snapshot?.voterCount).toBe(3)
      expect(snapshot?.capabilities[MEMORY_WRITER_CAPABILITY]).toMatchObject({
        mode: 'none',
        reason: 'quorum-absent',
      })
      expect(service.currentWriter(MEMORY_WRITER_CAPABILITY)).toBeNull()

      leader = { nodeId: 'n2', term: 3, epoch: 2 }
      snapshot = await service.refreshCapabilityFailover()
      expect(snapshot?.capabilities[MEMORY_WRITER_CAPABILITY]).toMatchObject({
        mode: 'raft-leader',
        ownerNodeId: 'n2',
      })
      expect(service.currentWriter(MEMORY_WRITER_CAPABILITY)).toBe('n2')
      expect(service.status().owners[MEMORY_WRITER_CAPABILITY]).toMatchObject({
        ownerNodeId: 'n2',
        mode: 'normal',
        term: 3,
        epoch: 2,
      })

      status = { ...status, jointWith: undefined, voters: ['n1', 'n2'] }
      leader = null
      await service.refreshCapabilityFailover()
      await new Promise((resolve) => setTimeout(resolve, 35))
      snapshot = await service.refreshCapabilityFailover()
      expect(snapshot?.capabilities[MEMORY_WRITER_CAPABILITY]).toMatchObject({
        mode: 'emergency',
        ownerNodeId: 'n1',
        localIsOwner: true,
        servingAllowed: true,
      })
      expect(service.currentWriter(MEMORY_WRITER_CAPABILITY)).toBe('n1')
      expect(service.status().owners[MEMORY_WRITER_CAPABILITY]).toMatchObject({
        ownerNodeId: 'n1',
        mode: 'emergency',
      })
    } finally {
      service.stopLiveCapabilityFailover()
    }
  })

  it('does not deadlock in mutual yield when a higher-priority voter returns without quorum', async () => {
    const voters = ['n1', 'n2', 'n3', 'n4', 'n5']
    const nodes = new Map<
      string,
      {
        status: ClusterPluginStatus
        handlers: Map<string, (params: unknown, from: string) => unknown | Promise<unknown>>
      }
    >()
    for (const nodeId of voters) {
      nodes.set(nodeId, {
        status: {
          configured: true,
          running: true,
          nodeId,
          clusterId: 'home',
          role: 'voter',
          leaderId: null,
          activeLeader: false,
          term: 1,
          commitIndex: 1,
          quorum: 3,
          voters,
          workers: [],
          lease: null,
          owners: {},
        },
        handlers: new Map(),
      })
    }
    const makeHost = (nodeId: string, lastSeen: number | undefined): ClusterPluginServiceHost => {
      const node = nodes.get(nodeId)!
      return {
        status: () => node.status,
        authorizePeer: () => undefined,
        requestPeer: async <T>(target: string, method: string, params: unknown): Promise<T> => {
          const peer = nodes.get(target)
          const handler = peer?.handlers.get(method)
          if (handler === undefined) throw new Error('peer method unavailable')
          return (await handler(params, nodeId)) as T
        },
        registerInbound: (method, handler) => {
          node.handlers.set(method, handler)
          return () => {
            if (node.handlers.get(method) === handler) node.handlers.delete(method)
          }
        },
        activeLeaderObservation: () => null,
        capabilityLastSeen: () => lastSeen,
        saveCapabilityLastSeen: () => undefined,
        now: () => 100_000,
      }
    }
    const n1 = new ClusterPluginService({ host: makeHost('n1', 0), pollIntervalMs: 0 })
    const n2 = new ClusterPluginService({ host: makeHost('n2', undefined), pollIntervalMs: 0 })
    try {
      n2.startLiveCapabilityFailover({ intervalMs: 0, timeoutMs: 20 })
      n2.setCapabilityDurableReady(TELEGRAM_HUB_CAPABILITY, true)
      await n2.refreshCapabilityFailover()
      await new Promise((resolve) => setTimeout(resolve, 35))
      let snapshot = await n2.refreshCapabilityFailover()
      expect(snapshot?.capabilities[TELEGRAM_HUB_CAPABILITY]).toMatchObject({
        mode: 'emergency',
        ownerNodeId: 'n2',
        localIsOwner: true,
        servingAllowed: true,
      })

      n1.startLiveCapabilityFailover({ intervalMs: 0, timeoutMs: 20 })
      n1.setCapabilityDurableReady(TELEGRAM_HUB_CAPABILITY, true)
      snapshot = await n1.refreshCapabilityFailover()
      expect(snapshot?.capabilities[TELEGRAM_HUB_CAPABILITY]).toMatchObject({
        mode: 'none',
        ownerNodeId: 'n2',
        servingAllowed: false,
        reason: 'yielded-to-current-owner',
        emergencyEligible: false,
      })

      snapshot = await n2.refreshCapabilityFailover()
      expect(snapshot?.capabilities[TELEGRAM_HUB_CAPABILITY]).toMatchObject({
        mode: 'emergency',
        ownerNodeId: 'n2',
        localIsOwner: true,
        servingAllowed: true,
      })

      await new Promise((resolve) => setTimeout(resolve, 25))
      snapshot = await n1.completeCapabilityReconciliation(TELEGRAM_HUB_CAPABILITY)
      expect(snapshot?.capabilities[TELEGRAM_HUB_CAPABILITY]).toMatchObject({
        mode: 'emergency',
        ownerNodeId: 'n1',
        localIsOwner: true,
        servingAllowed: true,
        emergencyEligible: true,
      })
      snapshot = await n2.refreshCapabilityFailover()
      expect(snapshot?.capabilities[TELEGRAM_HUB_CAPABILITY]).toMatchObject({
        mode: 'emergency',
        ownerNodeId: 'n1',
        localIsOwner: false,
        servingAllowed: false,
      })
    } finally {
      n1.stopLiveCapabilityFailover()
      n2.stopLiveCapabilityFailover()
    }
  })

  it('operates directly on a single voter and follows an active quorum leader', () => {
    const single = makeController({ voters: ['n1'] })
    const direct = single.controller.evaluate()
    expect(direct.capabilities[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      mode: 'direct',
      ownerNodeId: 'n1',
      localIsOwner: true,
      servingAllowed: true,
    })
    expect(direct.capabilities[TELEGRAM_HUB_CAPABILITY]).toMatchObject({
      mode: 'direct',
      ownerNodeId: 'n1',
    })

    const follower = makeController({ voters: ['n1', 'n2', 'n3'] })
    follower.controller.observeActiveLeader({ nodeId: 'n2', term: 4, epoch: 2 })
    const followed = follower.controller.evaluate()
    expect(followed.capabilities[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      mode: 'raft-leader',
      ownerNodeId: 'n2',
      localIsOwner: false,
      servingAllowed: false,
      term: 4,
      epoch: 2,
    })

    const leader = makeController({ node: 'n2', voters: ['n1', 'n2', 'n3'] })
    leader.controller.observeActiveLeader({ nodeId: 'n2', term: 4, epoch: 2 })
    expect(leader.controller.evaluate().capabilities[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      mode: 'raft-leader',
      ownerNodeId: 'n2',
      localIsOwner: true,
      servingAllowed: true,
    })
  })

  it('waits for the full timeout on cold start and short outages keep normal leadership', () => {
    const c = makeController({ voters: ['n1', 'n2'] })
    c.advance(TIMEOUT - 1)
    expect(c.controller.evaluate().capabilities[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      mode: 'none',
      reason: 'quorum-absent',
      servingAllowed: false,
    })
    c.advance(2)
    expect(c.controller.evaluate()).toMatchObject({
      absence: { expired: true },
    })

    const short = makeController({ voters: ['n1', 'n2'] })
    short.controller.observeActiveLeader({ nodeId: 'n2', term: 1, epoch: 1 })
    short.advance(300)
    short.controller.observeActiveLeader(null)
    short.advance(TIMEOUT - 1)
    expect(short.controller.evaluate().capabilities[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      mode: 'none',
      reason: 'quorum-absent',
    })
    short.controller.observeActiveLeader({ nodeId: 'n2', term: 2, epoch: 1 })
    expect(short.controller.evaluate().capabilities[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      mode: 'raft-leader',
      ownerNodeId: 'n2',
    })
  })

  it('an owner losing quorum stops control authority immediately and waits the timeout', () => {
    const c = makeController({ voters: ['n1', 'n2'] })
    c.ready(MEMORY_WRITER_CAPABILITY)
    c.controller.observeActiveLeader({ nodeId: 'n1', term: 1, epoch: 1 })
    c.advance(400)
    c.controller.observeActiveLeader(null)
    expect(c.controller.evaluate().capabilities[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      mode: 'none',
      servingAllowed: false,
      reason: 'quorum-absent',
    })
    c.advance(TIMEOUT - 1)
    expect(c.controller.evaluate().capabilities[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      mode: 'none',
      reason: 'quorum-absent',
    })
    c.advance(1)
    expect(c.controller.evaluate().capabilities[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      mode: 'emergency',
      ownerNodeId: 'n1',
      localIsOwner: true,
      servingAllowed: true,
      emergency: true,
    })
  })

  it('requires durable state before emergency activation and revokes it when no longer ready', () => {
    const c = makeController({ voters: ['n1', 'n2'] })
    c.advance(TIMEOUT)
    expect(c.controller.evaluate().capabilities[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      mode: 'none',
      servingAllowed: false,
      reason: 'durable-state-required',
    })
    c.ready(MEMORY_WRITER_CAPABILITY)
    expect(c.controller.evaluate().capabilities[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      mode: 'emergency',
      servingAllowed: true,
    })
    expect(c.controller.evaluate().capabilities[TELEGRAM_HUB_CAPABILITY]).toMatchObject({
      mode: 'none',
      reason: 'durable-state-required',
    })
  })

  it('keeps the timer running through connected-minority peer contact and selects one priority voter', () => {
    const voters = ['n1', 'n2', 'n3', 'n4', 'n5']
    const first = makeController({ node: 'n1', voters })
    const second = makeController({ node: 'n2', voters })
    first.ready(MEMORY_WRITER_CAPABILITY, TELEGRAM_HUB_CAPABILITY)
    second.ready(MEMORY_WRITER_CAPABILITY, TELEGRAM_HUB_CAPABILITY)
    first.controller.observeReachableVoters(['n1', 'n2'])
    second.controller.observeReachableVoters(['n1', 'n2'])
    first.advance(TIMEOUT / 2)
    second.advance(TIMEOUT / 2)
    // Peer traffic is continuous but cannot postpone expiry.
    first.controller.observeReachableVoters(['n1', 'n2'])
    second.controller.observeReachableVoters(['n1', 'n2'])
    first.advance(TIMEOUT / 2)
    second.advance(TIMEOUT / 2)

    const firstSnapshot = first.controller.evaluate()
    const secondSnapshot = second.controller.evaluate()
    expect(firstSnapshot.absence.expired).toBe(true)
    expect(firstSnapshot.capabilities[TELEGRAM_HUB_CAPABILITY]).toMatchObject({
      mode: 'emergency',
      ownerNodeId: 'n1',
      localIsOwner: true,
      servingAllowed: true,
      candidates: ['n1', 'n2'],
    })
    expect(secondSnapshot.capabilities[TELEGRAM_HUB_CAPABILITY]).toMatchObject({
      mode: 'emergency',
      ownerNodeId: 'n1',
      localIsOwner: false,
      servingAllowed: false,
      candidates: ['n1', 'n2'],
    })
    expect(firstSnapshot.partition).toMatchObject({
      partitioned: true,
      possibleConcurrentOwners: true,
    })
    expect(firstSnapshot.partition.unreachableVoters).toEqual(['n3', 'n4', 'n5'])
  })

  it('enables Telegram emergency at every count but keeps Hindsight strict majority for three or more', () => {
    const voters = ['n1', 'n2', 'n3']
    const c = makeController({ voters })
    c.ready(MEMORY_WRITER_CAPABILITY, TELEGRAM_HUB_CAPABILITY)
    c.advance(TIMEOUT)
    const snapshot = c.controller.evaluate()
    expect(snapshot.capabilities[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      mode: 'none',
      reason: 'emergency-disabled',
      servingAllowed: false,
    })
    expect(snapshot.capabilities[TELEGRAM_HUB_CAPABILITY]).toMatchObject({
      mode: 'emergency',
      ownerNodeId: 'n1',
      servingAllowed: true,
    })
    expect(
      DEFAULT_CAPABILITY_DEFINITIONS.find(
        (d) => d.capability === MEMORY_WRITER_CAPABILITY,
      )?.allowsEmergency(3),
    ).toBe(false)
    expect(
      DEFAULT_CAPABILITY_DEFINITIONS.find(
        (d) => d.capability === TELEGRAM_HUB_CAPABILITY,
      )?.allowsEmergency(5),
    ).toBe(true)
  })

  it('lets a single available voter select itself and discloses symmetric partition owners', () => {
    const voters = ['n1', 'n2']
    const left = makeController({ node: 'n1', voters })
    const right = makeController({ node: 'n2', voters })
    left.ready(MEMORY_WRITER_CAPABILITY, TELEGRAM_HUB_CAPABILITY)
    right.ready(MEMORY_WRITER_CAPABILITY, TELEGRAM_HUB_CAPABILITY)
    left.advance(TIMEOUT)
    right.advance(TIMEOUT)
    const leftSnapshot = left.controller.evaluate()
    const rightSnapshot = right.controller.evaluate()
    expect(leftSnapshot.capabilities[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      mode: 'emergency',
      ownerNodeId: 'n1',
      localIsOwner: true,
    })
    expect(rightSnapshot.capabilities[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      mode: 'emergency',
      ownerNodeId: 'n2',
      localIsOwner: true,
    })
    expect(leftSnapshot.partition).toMatchObject({
      partitioned: true,
      possibleConcurrentOwners: true,
    })
    expect(rightSnapshot.partition).toMatchObject({
      partitioned: true,
      possibleConcurrentOwners: true,
    })
  })

  it('never gives a worker-only node voter-authority capabilities', () => {
    const worker = makeController({ node: 'n1', voters: ['n1', 'n2'], role: 'worker' })
    worker.ready(MEMORY_WRITER_CAPABILITY, TELEGRAM_HUB_CAPABILITY)
    worker.advance(TIMEOUT)
    const snapshot = worker.controller.evaluate()
    expect(snapshot.capabilities[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      mode: 'none',
      reason: 'worker-only',
      localIsOwner: false,
      servingAllowed: false,
    })
    expect(snapshot.capabilities[TELEGRAM_HUB_CAPABILITY]).toMatchObject({
      mode: 'none',
      servingAllowed: false,
    })
  })

  it('blocks a returning node until it checks peers, then yields to a newer owner', () => {
    const returning = makeController({
      voters: ['n1', 'n2'],
      startupWall: 5000,
      lastSeenWall: 0,
    })
    returning.ready(MEMORY_WRITER_CAPABILITY)
    returning.advance(TIMEOUT)
    const blocked = returning.controller.evaluate()
    expect(blocked.returning).toMatchObject({ required: true, checked: false, absentMs: 6000 })
    expect(blocked.capabilities[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      mode: 'none',
      servingAllowed: false,
      reason: 'returning-check-required',
    })
    expect(blocked.capabilities[TELEGRAM_HUB_CAPABILITY]).toMatchObject({
      servingAllowed: false,
      reason: 'returning-check-required',
    })

    returning.controller.completeReturnCheck({
      owners: {
        [MEMORY_WRITER_CAPABILITY]: { ownerNodeId: 'n2', generation: 7 },
        [TELEGRAM_HUB_CAPABILITY]: { ownerNodeId: 'n2', generation: 3 },
      },
    })
    const yielded = returning.controller.evaluate()
    expect(yielded.capabilities[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      mode: 'none',
      ownerNodeId: 'n2',
      localIsOwner: false,
      servingAllowed: false,
      reason: 'yielded-to-current-owner',
    })
    expect(yielded.capabilities[TELEGRAM_HUB_CAPABILITY]).toMatchObject({
      servingAllowed: false,
      reason: 'yielded-to-current-owner',
    })

    returning.controller.observeActiveLeader({ nodeId: 'n1', term: 3, epoch: 1 })
    const resumed = returning.controller.evaluate()
    expect(resumed.capabilities[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      mode: 'raft-leader',
      ownerNodeId: 'n1',
      localIsOwner: true,
      servingAllowed: true,
    })
    expect(resumed.capabilities[TELEGRAM_HUB_CAPABILITY]).toMatchObject({
      mode: 'raft-leader',
      ownerNodeId: 'n1',
      localIsOwner: true,
    })

    const removedOwner = makeController({
      voters: ['n1', 'n2'],
      startupWall: 5000,
      lastSeenWall: 0,
    })
    removedOwner.ready(MEMORY_WRITER_CAPABILITY)
    removedOwner.controller.completeReturnCheck({
      owners: { [MEMORY_WRITER_CAPABILITY]: { ownerNodeId: 'n2', generation: 2 } },
    })
    removedOwner.controller.updateMembership({ voters: ['n1'] })
    expect(removedOwner.controller.evaluate().capabilities[MEMORY_WRITER_CAPABILITY]).toMatchObject(
      {
        mode: 'direct',
        ownerNodeId: 'n1',
        servingAllowed: true,
      },
    )
  })

  it('does not force a returning check after a short absence', () => {
    const short = makeController({ voters: ['n1', 'n2'], startupWall: 500, lastSeenWall: 0 })
    short.controller.observeActiveLeader({ nodeId: 'n2', term: 2, epoch: 1 })
    const snapshot = short.controller.evaluate()
    expect(snapshot.returning).toMatchObject({ required: false, absentMs: 500 })
    expect(snapshot.capabilities[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      mode: 'raft-leader',
      ownerNodeId: 'n2',
    })
  })

  it('reapplies declared policies after membership changes without weakening Raft', () => {
    const c = makeController({ voters: ['n1'] })
    c.ready(MEMORY_WRITER_CAPABILITY, TELEGRAM_HUB_CAPABILITY)
    expect(c.controller.evaluate().capabilities[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      mode: 'direct',
      ownerNodeId: 'n1',
    })

    c.controller.updateMembership({ voters: ['n1', 'n2'] })
    expect(c.controller.evaluate().capabilities[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      mode: 'none',
      reason: 'quorum-absent',
    })
    c.advance(TIMEOUT)
    expect(c.controller.evaluate().capabilities[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      mode: 'emergency',
      ownerNodeId: 'n1',
    })

    c.controller.updateMembership({ voters: ['n1', 'n2', 'n3'] })
    const three = c.controller.evaluate()
    expect(three.capabilities[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      mode: 'none',
      reason: 'emergency-disabled',
    })
    expect(three.capabilities[TELEGRAM_HUB_CAPABILITY]).toMatchObject({
      mode: 'emergency',
      ownerNodeId: 'n1',
    })

    c.controller.observeActiveLeader({ nodeId: 'n2', term: 3, epoch: 1 })
    expect(c.controller.evaluate().capabilities[MEMORY_WRITER_CAPABILITY]).toMatchObject({
      mode: 'raft-leader',
      ownerNodeId: 'n2',
    })
  })

  it('derives the same normal ownership generation on every voter from leader term and epoch', () => {
    const first = makeController({ node: 'n1', voters: ['n1', 'n2'] })
    const second = makeController({ node: 'n2', voters: ['n1', 'n2'] })
    second.controller.observeActiveLeader(null)
    second.controller.evaluate()
    second.controller.observeActiveLeader({ nodeId: 'n1', term: 1, epoch: 1 })
    second.controller.evaluate()
    second.controller.observeActiveLeader(null)
    second.controller.evaluate()
    first.controller.observeActiveLeader({ nodeId: 'n1', term: 2, epoch: 3 })
    second.controller.observeActiveLeader({ nodeId: 'n1', term: 2, epoch: 3 })
    const firstOwnership = first.controller.evaluate().capabilities[MEMORY_WRITER_CAPABILITY]
    const secondOwnership = second.controller.evaluate().capabilities[MEMORY_WRITER_CAPABILITY]
    expect(firstOwnership).toMatchObject({ mode: 'raft-leader', ownerNodeId: 'n1' })
    expect(secondOwnership?.generation).toBe(firstOwnership?.generation)

    first.controller.observeActiveLeader({ nodeId: 'n1', term: 2, epoch: 4 })
    second.controller.observeActiveLeader({ nodeId: 'n1', term: 2, epoch: 4 })
    const nextFirst = first.controller.evaluate().capabilities[MEMORY_WRITER_CAPABILITY]
    const nextSecond = second.controller.evaluate().capabilities[MEMORY_WRITER_CAPABILITY]
    expect(nextFirst?.generation).toBeGreaterThan(firstOwnership?.generation ?? 0)
    expect(nextSecond?.generation).toBe(nextFirst?.generation)
  })
})
