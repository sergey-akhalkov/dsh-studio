/** Two-voter Hindsight failover orchestration over real node controls (or fake controls in tests). */

export interface FailoverNodeSnapshot {
  readonly nodeId: string
  readonly running: boolean
  readonly cluster: {
    readonly configured: boolean
    readonly nodeId: string | null
    readonly clusterId: string | null
    readonly fingerprint: string | null
    readonly voters: readonly string[]
    readonly leaderId: string | null
    readonly activeLeader: boolean
    readonly quorum: number
    readonly raftRole: string | null
    readonly currentWriter: string | null
    readonly ownerConfigured: boolean
    readonly owners: Readonly<
      Record<
        string,
        {
          readonly ownerNodeId: string | null
          readonly generation: number
          readonly mode?: string
        }
      >
    >
  }
  readonly hindsight: {
    readonly state: string
    readonly ready: boolean
    readonly health: string
    readonly policy: string
    readonly writer?: {
      readonly nodeId: string
      readonly generation: number
      readonly ownershipMode: string
    }
    readonly settingsInitialized: boolean
    readonly mirrorCommit: string | null
    readonly mirrorInSync: boolean
    readonly lastCompleteRemoteGeneration?: {
      readonly commit?: string
      readonly generationId?: string
    }
  }
  readonly localServing: {
    readonly healthy: boolean
    readonly recallMatched: boolean
  }
}

export interface FailoverNodeControl {
  readonly nodeId: string
  /** Prepare the cluster node for the first time and return its observing snapshot. */
  prepare(): Promise<FailoverNodeSnapshot>
  /** Remove the running runtime/controller while keeping durable node state. */
  stop(): Promise<void>
  /** Recreate/start the node from durable state and return its snapshot. */
  start(): Promise<FailoverNodeSnapshot>
  /** Observe without mutating the node. */
  snapshot(): Promise<FailoverNodeSnapshot>
}

export interface FailoverEvent {
  readonly phase: 'initial' | 'removed' | 'takeover' | 'returned' | 'final'
  readonly event: string
  readonly status: 'info' | 'passed' | 'failed'
  readonly detail?: string
}

export interface TwoVoterFailoverOptions {
  /** The initial Hindsight memory writer (PC-1). */
  readonly writer: FailoverNodeControl
  /** The second voter and peer operator-controlled PC (PC-2). */
  readonly peer: FailoverNodeControl
  /** Configured quorum-absence timeout used by both nodes. */
  readonly absenceTimeoutMs: number
  readonly takeoverTimeoutMs: number
  readonly returnTimeoutMs: number
  readonly pollIntervalMs?: number
  /** Number of authenticated operator RPCs actually exercised against the remote peer. */
  readonly remoteRequests: () => number
  readonly now?: () => number
  readonly sleep?: (ms: number) => Promise<void>
  readonly record?: (event: FailoverEvent) => void
}

export interface TwoVoterFailoverEvidence {
  readonly peerTransport: {
    readonly kind: 'authenticated-peer-rpc'
    readonly exercised: true
    readonly pcCount: 2
    readonly remoteRequests: number
  }
  readonly crossPcRemovalAutomated: true
  readonly restoreBeforeServingVerified: true
  readonly yieldingVerified: true
  readonly initialWriterNodeId: string
  readonly finalWriterNodeId: string
  readonly generationCommit: string
  readonly takeoverMs: number
  readonly absenceTimeoutMs: number
  readonly returnedNodeYielded: true
  readonly singleWriterAfterReturn: true
  readonly nodes: readonly {
    readonly nodeId: string
    readonly fingerprint: string | null
  }[]
  readonly timeline: readonly {
    readonly at: string
    readonly phase: string
    readonly event: string
    readonly status: string
    readonly detail?: string
  }[]
}

function memoryOwner(snapshot: FailoverNodeSnapshot): string | null {
  return (
    snapshot.cluster.owners['memory-writer']?.ownerNodeId ??
    snapshot.hindsight.writer?.nodeId ??
    null
  )
}

function memoryMode(snapshot: FailoverNodeSnapshot): string | undefined {
  return snapshot.cluster.owners['memory-writer']?.mode ?? snapshot.hindsight.writer?.ownershipMode
}

function isServingLocally(snapshot: FailoverNodeSnapshot): boolean {
  return snapshot.localServing.recallMatched === true
}

function isHealthyWriter(snapshot: FailoverNodeSnapshot, nodeId: string): boolean {
  return (
    snapshot.running &&
    snapshot.cluster.configured &&
    snapshot.hindsight.policy === 'cluster' &&
    snapshot.hindsight.ready &&
    snapshot.hindsight.health === 'healthy' &&
    snapshot.hindsight.settingsInitialized &&
    snapshot.hindsight.writer?.nodeId === nodeId &&
    memoryOwner(snapshot) === nodeId &&
    snapshot.localServing.healthy &&
    snapshot.localServing.recallMatched
  )
}

function commitOf(snapshot: FailoverNodeSnapshot): string | null {
  return (
    snapshot.hindsight.lastCompleteRemoteGeneration?.commit ??
    snapshot.hindsight.mirrorCommit ??
    null
  )
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms))
}

export async function runTwoVoterFailover(
  options: TwoVoterFailoverOptions,
): Promise<TwoVoterFailoverEvidence> {
  const { writer, peer } = options
  if (writer.nodeId === peer.nodeId) {
    throw new Error('two-voter failover requires two distinct node ids')
  }
  if (
    options.absenceTimeoutMs < 1 ||
    options.takeoverTimeoutMs < 1 ||
    options.returnTimeoutMs < 1
  ) {
    throw new Error('two-voter failover timeouts must be positive')
  }
  const now = options.now ?? Date.now
  const sleep = options.sleep ?? defaultSleep
  const pollIntervalMs = options.pollIntervalMs ?? 250
  const events: FailoverEvent[] = []
  const record = (event: FailoverEvent): void => {
    events.push(event)
    options.record?.(event)
  }
  const fail = (phase: FailoverEvent['phase'], message: string): never => {
    record({ phase, event: message, status: 'failed' })
    throw new Error(`two-voter failover failed at ${phase}: ${message}`)
  }
  const deadline = (start: number, timeoutMs: number): number => start + timeoutMs

  const writerId = writer.nodeId
  const peerId = peer.nodeId
  const initialStart = now()
  let initialWriter: FailoverNodeSnapshot | undefined
  let initialPeer: FailoverNodeSnapshot | undefined
  for (;;) {
    const [a, b] = await Promise.all([writer.snapshot(), peer.snapshot()])
    if (
      isHealthyWriter(a, writerId) &&
      a.cluster.activeLeader &&
      a.cluster.leaderId === writerId &&
      a.cluster.quorum >= 2 &&
      a.cluster.voters.includes(writerId) &&
      a.cluster.voters.includes(peerId) &&
      a.hindsight.writer?.ownershipMode === 'normal'
    ) {
      if (
        b.running &&
        b.cluster.configured &&
        b.cluster.clusterId === a.cluster.clusterId &&
        b.cluster.leaderId === writerId &&
        b.cluster.currentWriter === writerId &&
        b.hindsight.writer?.nodeId === writerId &&
        isServingLocally(b) === false
      ) {
        initialWriter = a
        initialPeer = b
        break
      }
    }
    if (now() >= deadline(initialStart, options.takeoverTimeoutMs)) {
      fail(
        'initial',
        `two-voter cluster did not reach the initial single-writer state (last writer=${JSON.stringify(a.hindsight)}, peer=${JSON.stringify(b.hindsight)})`,
      )
    }
    await sleep(pollIntervalMs)
  }
  const initialCommit = commitOf(initialWriter)
  const generationCommit =
    initialCommit === null
      ? fail('initial', 'the initial writer has no complete remote generation')
      : initialCommit
  if (
    initialPeer.cluster.fingerprint === null ||
    initialWriter.cluster.fingerprint === null ||
    initialPeer.cluster.fingerprint === initialWriter.cluster.fingerprint
  ) {
    fail('initial', 'the two nodes do not expose distinct real mesh identities')
  }
  record({
    phase: 'initial',
    event: 'single memory writer active and second voter follows',
    status: 'passed',
    detail: `writer=${writerId} generation=${generationCommit}`,
  })

  const removedAt = now()
  await writer.stop()
  record({
    phase: 'removed',
    event: 'initial writer runtime removed while durable state was kept',
    status: 'passed',
  })

  let takeover: FailoverNodeSnapshot | undefined
  let preReadyObservations = 0
  for (;;) {
    const b = await peer.snapshot()
    const capabilityOwner = memoryOwner(b) === peerId
    if (isServingLocally(b) && !capabilityOwner) {
      fail('takeover', 'surviving voter served local memory without capability ownership')
    }
    if (capabilityOwner && isServingLocally(b)) {
      if (b.hindsight.ready === false) {
        fail('takeover', 'surviving voter served memory before reporting readiness')
      }
      if (memoryMode(b) !== 'emergency') {
        fail('takeover', 'surviving voter took ownership without emergency capability mode')
      }
      if (
        b.hindsight.writer?.nodeId !== peerId ||
        b.hindsight.writer?.ownershipMode !== 'emergency' ||
        b.hindsight.health !== 'healthy'
      ) {
        fail('takeover', 'surviving voter is not the healthy emergency writer')
      }
      if (
        commitOf(b) === null ||
        (b.hindsight.mirrorCommit !== generationCommit &&
          b.hindsight.lastCompleteRemoteGeneration?.commit !== generationCommit)
      ) {
        fail(
          'takeover',
          'surviving voter became ready without restoring the published generation commit',
        )
      }
      takeover = b
      break
    }
    if (!isServingLocally(b)) preReadyObservations += 1
    if (now() >= deadline(removedAt, options.absenceTimeoutMs + options.takeoverTimeoutMs)) {
      fail(
        'takeover',
        `surviving voter did not become the emergency writer after the absence timeout (last=${JSON.stringify(b.hindsight)})`,
      )
    }
    await sleep(pollIntervalMs)
  }
  const takeoverMs = now() - removedAt
  if (preReadyObservations === 0) {
    fail('takeover', 'no pre-readiness observation proved restore-before-serving order')
  }
  if (takeoverMs + pollIntervalMs < options.absenceTimeoutMs) {
    fail('takeover', 'emergency ownership started before the configured quorum-absence timeout')
  }
  record({
    phase: 'takeover',
    event: 'surviving voter restored the generation before serving in emergency mode',
    status: 'passed',
    detail: `takeoverMs=${String(takeoverMs)} absenceTimeoutMs=${String(options.absenceTimeoutMs)}`,
  })

  const returnedAt = now()
  await writer.start()
  let finalPeer: FailoverNodeSnapshot | undefined
  for (;;) {
    const [a, b] = await Promise.all([writer.snapshot(), peer.snapshot()])
    if (isServingLocally(a) && isServingLocally(b)) {
      fail('returned', 'both voters served local memory at the same time after return')
    }
    if (
      a.running &&
      a.cluster.configured &&
      a.cluster.quorum >= 2 &&
      a.cluster.leaderId === peerId &&
      a.cluster.currentWriter === peerId &&
      a.hindsight.writer?.nodeId === peerId &&
      isServingLocally(a) === false &&
      b.running &&
      b.cluster.configured &&
      b.cluster.leaderId === peerId &&
      b.cluster.activeLeader &&
      b.cluster.quorum >= 2 &&
      b.cluster.currentWriter === peerId &&
      isHealthyWriter(b, peerId) &&
      b.hindsight.writer?.ownershipMode === 'normal' &&
      memoryMode(b) === 'normal'
    ) {
      finalPeer = b
      break
    }
    if (now() >= deadline(returnedAt, options.returnTimeoutMs)) {
      fail(
        'returned',
        `returning voter did not yield to the current owner after quorum returned (returning=${JSON.stringify(a.hindsight)}, owner=${JSON.stringify(b.hindsight)})`,
      )
    }
    await sleep(pollIntervalMs)
  }
  const returnMs = now() - returnedAt
  record({
    phase: 'returned',
    event: 'returned voter yielded to the current owner and did not serve memory',
    status: 'passed',
    detail: `returnMs=${String(returnMs)}`,
  })
  if (isServingLocally(takeover) && isServingLocally(finalPeer)) {
    record({
      phase: 'returned',
      event: 'second voter kept serving while the returned voter yielded',
      status: 'passed',
    })
  }
  const remoteRequests = options.remoteRequests()
  if (remoteRequests <= 0) {
    fail('final', 'no authenticated remote peer transport request was exercised')
  }
  record({
    phase: 'final',
    event: 'two-voter removal and return completed with one healthy writer',
    status: 'passed',
    detail: `writer=${peerId} remoteRequests=${String(remoteRequests)}`,
  })
  return {
    peerTransport: {
      kind: 'authenticated-peer-rpc',
      exercised: true,
      pcCount: 2,
      remoteRequests,
    },
    crossPcRemovalAutomated: true,
    restoreBeforeServingVerified: true,
    yieldingVerified: true,
    initialWriterNodeId: writerId,
    finalWriterNodeId: peerId,
    generationCommit,
    takeoverMs,
    absenceTimeoutMs: options.absenceTimeoutMs,
    returnedNodeYielded: true,
    singleWriterAfterReturn: true,
    nodes: [
      { nodeId: writerId, fingerprint: initialWriter.cluster.fingerprint },
      { nodeId: peerId, fingerprint: initialPeer.cluster.fingerprint },
    ],
    timeline: events.map((event) => ({
      at: new Date(now()).toISOString(),
      phase: event.phase,
      event: event.event,
      status: event.status,
      ...(event.detail === undefined ? {} : { detail: event.detail }),
    })),
  }
}
