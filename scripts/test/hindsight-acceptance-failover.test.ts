import { describe, expect, it } from 'vitest'
import {
  type FailoverNodeControl,
  type FailoverNodeSnapshot,
  runTwoVoterFailover,
} from '../lib/hindsight-acceptance-failover.ts'

const GENERATION = 'a'.repeat(40)

function snapshot(input: {
  readonly nodeId: string
  readonly running?: boolean
  readonly configured?: boolean
  readonly clusterId?: string
  readonly fingerprint?: string
  readonly voters?: readonly string[]
  readonly leaderId: string | null
  readonly activeLeader: boolean
  readonly quorum: number
  readonly raftRole?: string
  readonly currentWriter: string | null
  readonly writerNodeId: string | null
  readonly ownerMode?: string
  readonly writerMode?: string
  readonly ownerConfigured?: boolean
  readonly ready?: boolean
  readonly healthy?: boolean
  readonly settingsInitialized?: boolean
  readonly mirrorCommit?: string | null
  readonly lastCommit?: string
  readonly serving?: boolean
}): FailoverNodeSnapshot {
  const ready = input.ready === true
  const serving = input.serving === true
  const ownerMode = input.ownerMode ?? 'normal'
  const writerMode = input.writerMode ?? ownerMode
  return {
    nodeId: input.nodeId,
    running: input.running !== false,
    cluster: {
      configured: input.configured !== false,
      nodeId: input.nodeId,
      clusterId: input.clusterId ?? 'cluster-two-voter',
      fingerprint: input.fingerprint ?? `fp-${input.nodeId}`,
      voters: [...(input.voters ?? ['pc-a', 'pc-b'])],
      leaderId: input.leaderId,
      activeLeader: input.activeLeader,
      quorum: input.quorum,
      raftRole: input.raftRole ?? (input.activeLeader ? 'leader' : 'follower'),
      currentWriter: input.currentWriter,
      ownerConfigured: input.ownerConfigured !== false,
      owners:
        input.writerNodeId === null
          ? {}
          : {
              'memory-writer': {
                ownerNodeId: input.writerNodeId,
                generation: 1,
                mode: ownerMode,
              },
            },
    },
    hindsight: {
      state: ready ? 'ready' : 'loading',
      ready,
      health: input.healthy === true ? 'healthy' : 'starting',
      policy: 'cluster',
      ...(input.writerNodeId === null
        ? {}
        : {
            writer: {
              nodeId: input.writerNodeId,
              generation: 1,
              ownershipMode: writerMode,
            },
          }),
      settingsInitialized: input.settingsInitialized !== false,
      mirrorCommit: input.mirrorCommit ?? null,
      mirrorInSync: input.mirrorCommit !== null && input.mirrorCommit !== undefined,
      ...(input.lastCommit === undefined
        ? {}
        : {
            lastCompleteRemoteGeneration: {
              commit: input.lastCommit,
              generationId: 'generation-1',
            },
          }),
    },
    localServing: {
      healthy: serving,
      recallMatched: serving,
    },
  }
}

function stopped(nodeId: string): FailoverNodeSnapshot {
  return snapshot({
    nodeId,
    running: false,
    leaderId: null,
    activeLeader: false,
    quorum: 0,
    currentWriter: null,
    writerNodeId: null,
    ready: false,
    serving: false,
  })
}

class FakeNode implements FailoverNodeControl {
  value: FailoverNodeSnapshot
  onStop: (() => void) | undefined
  onStart: (() => void) | undefined

  constructor(
    readonly nodeId: string,
    initial: FailoverNodeSnapshot,
  ) {
    this.value = initial
  }

  async prepare(): Promise<FailoverNodeSnapshot> {
    return this.value
  }

  async stop(): Promise<void> {
    this.value = stopped(this.nodeId)
    this.onStop?.()
  }

  async start(): Promise<FailoverNodeSnapshot> {
    this.onStart?.()
    return this.value
  }

  async snapshot(): Promise<FailoverNodeSnapshot> {
    return this.value
  }
}

function initialSnapshots(): { a: FailoverNodeSnapshot; b: FailoverNodeSnapshot } {
  return {
    a: snapshot({
      nodeId: 'pc-a',
      leaderId: 'pc-a',
      activeLeader: true,
      quorum: 2,
      currentWriter: 'pc-a',
      writerNodeId: 'pc-a',
      ready: true,
      healthy: true,
      mirrorCommit: GENERATION,
      lastCommit: GENERATION,
      serving: true,
    }),
    b: snapshot({
      nodeId: 'pc-b',
      leaderId: 'pc-a',
      activeLeader: false,
      quorum: 2,
      currentWriter: 'pc-a',
      writerNodeId: 'pc-a',
      ready: false,
      serving: false,
      mirrorCommit: GENERATION,
      lastCommit: GENERATION,
    }),
  }
}

function takeoverSnapshot(
  overrides: Partial<{ mirrorCommit: string | null; lastCommit?: string }> = {},
) {
  return snapshot({
    nodeId: 'pc-b',
    leaderId: null,
    activeLeader: false,
    quorum: 0,
    currentWriter: 'pc-b',
    writerNodeId: 'pc-b',
    ownerMode: 'emergency',
    writerMode: 'emergency',
    ready: true,
    healthy: true,
    serving: true,
    mirrorCommit: overrides.mirrorCommit === undefined ? GENERATION : overrides.mirrorCommit,
    ...(overrides.lastCommit === undefined ? {} : { lastCommit: overrides.lastCommit }),
  })
}

function finalSnapshots(): { a: FailoverNodeSnapshot; b: FailoverNodeSnapshot } {
  return {
    a: snapshot({
      nodeId: 'pc-a',
      leaderId: 'pc-b',
      activeLeader: false,
      quorum: 2,
      currentWriter: 'pc-b',
      writerNodeId: 'pc-b',
      ready: false,
      serving: false,
      mirrorCommit: GENERATION,
      lastCommit: GENERATION,
    }),
    b: snapshot({
      nodeId: 'pc-b',
      leaderId: 'pc-b',
      activeLeader: true,
      quorum: 2,
      currentWriter: 'pc-b',
      writerNodeId: 'pc-b',
      ready: true,
      healthy: true,
      serving: true,
      mirrorCommit: GENERATION,
      lastCommit: GENERATION,
    }),
  }
}

function successRig(options: {
  readonly remoteRequests?: number
  readonly takeover?: FailoverNodeSnapshot
  readonly final?: { a: FailoverNodeSnapshot; b: FailoverNodeSnapshot }
}) {
  const initial = initialSnapshots()
  const a = new FakeNode('pc-a', initial.a)
  const b = new FakeNode('pc-b', initial.b)
  const absenceTimeoutMs = 1000
  let clock = 1000
  let takeoverAt = Number.POSITIVE_INFINITY
  b.onStop = () => undefined
  a.onStop = () => {
    takeoverAt = clock + absenceTimeoutMs
  }
  a.onStart = () => {
    const final = options.final ?? finalSnapshots()
    a.value = final.a
    b.value = final.b
  }
  const advance = (ms: number): void => {
    clock += ms
    if (clock >= takeoverAt) {
      b.value = options.takeover ?? takeoverSnapshot()
      takeoverAt = Number.POSITIVE_INFINITY
    }
  }
  return {
    a,
    b,
    options: {
      writer: a,
      peer: b,
      absenceTimeoutMs,
      takeoverTimeoutMs: 2000,
      returnTimeoutMs: 2000,
      pollIntervalMs: 100,
      remoteRequests: () => options.remoteRequests ?? 9,
      now: () => clock,
      sleep: async (ms: number) => advance(ms),
    },
  }
}

describe('Hindsight two-voter failover orchestration', () => {
  it('requires removal, timeout-bounded emergency takeover and returning-node yield evidence', async () => {
    const rig = successRig({ remoteRequests: 9 })
    const evidence = await runTwoVoterFailover(rig.options)
    expect(evidence).toMatchObject({
      peerTransport: {
        kind: 'authenticated-peer-rpc',
        exercised: true,
        pcCount: 2,
        remoteRequests: 9,
      },
      crossPcRemovalAutomated: true,
      restoreBeforeServingVerified: true,
      yieldingVerified: true,
      initialWriterNodeId: 'pc-a',
      finalWriterNodeId: 'pc-b',
      generationCommit: GENERATION,
      absenceTimeoutMs: 1000,
      returnedNodeYielded: true,
      singleWriterAfterReturn: true,
    })
    expect(evidence.takeoverMs).toBeGreaterThanOrEqual(1000)
    expect(evidence.nodes).toEqual([
      { nodeId: 'pc-a', fingerprint: 'fp-pc-a' },
      { nodeId: 'pc-b', fingerprint: 'fp-pc-b' },
    ])
    expect(evidence.timeline.map((entry) => entry.phase)).toEqual([
      'initial',
      'removed',
      'takeover',
      'returned',
      'returned',
      'final',
    ])
  })

  it('fails when the surviving voter never takes over after removal', async () => {
    const rig = successRig({})
    rig.a.onStop = () => undefined
    await expect(
      runTwoVoterFailover({
        ...rig.options,
        absenceTimeoutMs: 100,
        takeoverTimeoutMs: 100,
        pollIntervalMs: 10,
      }),
    ).rejects.toThrow(/failed at takeover/)
  })

  it('fails when the surviving voter serves before restoring the published generation', async () => {
    const rig = successRig({ takeover: takeoverSnapshot({ mirrorCommit: null }) })
    await expect(runTwoVoterFailover(rig.options)).rejects.toThrow(
      /became ready without restoring the published generation commit/,
    )
  })

  it('fails when both voters serve memory after the removed writer returns', async () => {
    const final = finalSnapshots()
    const rig = successRig({
      final: {
        a: { ...final.a, localServing: { healthy: true, recallMatched: true } },
        b: final.b,
      },
    })
    await expect(runTwoVoterFailover(rig.options)).rejects.toThrow(
      /both voters served local memory at the same time/,
    )
  })

  it('fails when no authenticated remote peer request was actually exercised', async () => {
    const rig = successRig({ remoteRequests: 0 })
    await expect(runTwoVoterFailover(rig.options)).rejects.toThrow(
      /no authenticated remote peer transport request was exercised/,
    )
  })
})
