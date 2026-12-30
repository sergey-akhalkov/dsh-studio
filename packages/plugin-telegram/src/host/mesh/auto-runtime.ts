/** Runtime wiring for zero-configuration Telegram mesh membership and enrollment. */
import type { BridgeLogger } from '../surfaces.js'
import {
  type AutoClusterState,
  clusterIdOf,
  DEFAULT_JOIN_PORT,
  DEFAULT_MESH_PORT,
  type DiscoveredCandidate,
  type DiscoveredMember,
  type EnrollmentPayload,
  type EnrollmentServer,
  loadAutoClusterState,
  MeshDiscovery,
  pickAdvertiseHost,
  saveAutoClusterState,
  sendEnrollment,
  startEnrollmentServer,
} from './auto-cluster.js'
import { emptyHubState } from './protocol.js'
import type { RaftClusterConfig, RaftError, RaftPeerEndpoint } from './raft.js'
import { MeshRuntime, type MeshRuntimeOptions } from './runtime.js'

export interface AutoMeshTiming {
  readonly heartbeatIntervalMs?: number
  readonly electionTimeoutMs?: number
  readonly leaseDurationMs?: number
  readonly handoffDelayMs?: number
  readonly rpcTimeoutMs?: number
  readonly pollTimeoutSec?: number
  readonly failoverTimeoutMs?: number
}

export interface AutoMeshDeps {
  readonly controller?: MeshRuntimeOptions['controller']
  readonly sessions?: MeshRuntimeOptions['sessions']
  readonly sessionTitle?: MeshRuntimeOptions['sessionTitle']
  readonly sessionQuery?: MeshRuntimeOptions['sessionQuery']
  readonly workspaceRegistry?: MeshRuntimeOptions['workspaceRegistry']
  readonly agentPresets?: MeshRuntimeOptions['agentPresets']
  readonly media?: MeshRuntimeOptions['media']
  readonly fileUploads?: MeshRuntimeOptions['fileUploads']
  readonly speechToText?: MeshRuntimeOptions['speechToText']
  readonly services?: MeshRuntimeOptions['services']
  readonly telegram?: MeshRuntimeOptions['telegram']
  readonly logger?: BridgeLogger
}

export interface AutoMeshMemberOptions {
  readonly nodeId: string
  readonly label: string
  readonly token: string
  readonly ownerId: number
  readonly chatId: number
  readonly meshPort: number
  readonly discoveryPort: number
  readonly psk: Buffer
  readonly stateDir: string
  /** Active configuration loaded from the durable Raft log, when present. */
  readonly persistedConfig?: RaftClusterConfig
  /** Seed configuration from an enrollment bundle, before the first Raft config entry. */
  readonly seed?: RaftClusterConfig
  readonly advertiseHost?: string
  readonly targets?: readonly string[]
  readonly targetPorts?: readonly number[]
  readonly timing?: AutoMeshTiming
  readonly discoveryIntervalMs?: number
  readonly offerIntervalMs?: number
  readonly candidateTimeoutMs?: number
  readonly deps?: AutoMeshDeps
}

interface CandidateState {
  readonly candidate: DiscoveredCandidate
  readonly receivedAt: number
  enrolled: boolean
}

interface InitialMembership {
  readonly voters: readonly string[]
  readonly endpoints: Readonly<Record<string, RaftPeerEndpoint>>
  readonly learner: boolean
}

function initialMembership(options: AutoMeshMemberOptions): InitialMembership {
  const persisted = options.persistedConfig
  if (persisted !== undefined && persisted.voters.includes(options.nodeId)) {
    return { voters: [...persisted.voters], endpoints: { ...persisted.endpoints }, learner: false }
  }
  if (persisted !== undefined) {
    return { voters: [options.nodeId], endpoints: { ...persisted.endpoints }, learner: true }
  }
  if (options.seed !== undefined) {
    return {
      voters: [options.nodeId],
      endpoints: { ...options.seed.endpoints },
      learner: true,
    }
  }
  return {
    voters: [options.nodeId],
    endpoints: {
      [options.nodeId]: {
        host: options.advertiseHost ?? pickAdvertiseHost(),
        port: options.meshPort,
      },
    },
    learner: false,
  }
}

/**
 * One automatic mesh member: Raft voter (or learner while joining), Connector and
 * standby Hub. While it is the active Hub it offers discovered joinable PCs and
 * enrolls the one selected by the owner.
 */
export class AutoMeshMember {
  readonly nodeId: string
  readonly discovery: MeshDiscovery
  private readonly options: AutoMeshMemberOptions
  private readonly candidates = new Map<string, CandidateState>()
  private runtimeValue: MeshRuntime
  private endpoints: Record<string, RaftPeerEndpoint>
  private advertiseHost: string
  private offerTimer: ReturnType<typeof setInterval> | undefined
  private healthTimer: ReturnType<typeof setInterval> | undefined
  private recovering = false
  private recoveryAttempts = 0
  private recoveryNotBefore = 0
  private healthySince = 0
  private quarantined = false
  private started = false
  private stopped = false

  constructor(options: AutoMeshMemberOptions) {
    this.options = options
    this.nodeId = options.nodeId
    this.advertiseHost = options.advertiseHost ?? pickAdvertiseHost()
    const initial = initialMembership(options)
    this.endpoints = { ...initial.endpoints }
    this.runtimeValue = this.buildRuntime(initial)
    this.discovery = new MeshDiscovery({
      role: 'member',
      nodeId: options.nodeId,
      label: options.label,
      port: options.meshPort,
      discoveryPort: options.discoveryPort,
      psk: options.psk,
      ...(options.targets === undefined ? {} : { targets: options.targets }),
      ...(options.targetPorts === undefined ? {} : { targetPorts: options.targetPorts }),
      ...(options.discoveryIntervalMs === undefined
        ? {}
        : { announceIntervalMs: options.discoveryIntervalMs }),
      onCandidate: (candidate) => this.onCandidate(candidate),
      onMember: (member) => this.onMember(member),
    })
  }

  private buildRuntime(initial: InitialMembership): MeshRuntime {
    const options = this.options
    const peers = Object.entries(initial.endpoints)
      .filter(([id]) => id !== options.nodeId)
      .map(([id, endpoint]) => ({ id, host: endpoint.host, port: endpoint.port }))
    const timing = options.timing ?? {}
    const deps = options.deps ?? {}
    return new MeshRuntime({
      nodeId: options.nodeId,
      label: options.label,
      ownerId: options.ownerId,
      chatId: options.chatId,
      token: options.token,
      mesh: {
        listenHost: '0.0.0.0',
        listenPort: options.meshPort,
        peers: [],
        ...timing,
      },
      stateDir: options.stateDir,
      psk: { key: options.psk, identity: options.nodeId },
      peers,
      voters: initial.voters,
      initialEndpoints: initial.endpoints,
      learner: initial.learner,
      onConfigChange: (config) => {
        this.endpoints = { ...config.endpoints }
      },
      initialHubState: {
        ...emptyHubState(),
        boundChatId: options.chatId,
        boundOwnerId: options.ownerId,
      },
      cluster: { add: (nodeId) => this.addCandidate(nodeId) },
      ...(timing.failoverTimeoutMs === undefined
        ? {}
        : { failoverTimeoutMs: timing.failoverTimeoutMs }),
      ...deps,
    })
  }

  get runtime(): MeshRuntime {
    return this.runtimeValue
  }

  get clusterId(): string {
    return clusterIdOf(this.options.psk)
  }

  get voters(): readonly string[] {
    return this.runtime.voters
  }

  async start(): Promise<void> {
    if (this.started) return
    if (this.stopped) throw new Error('auto mesh member is stopped')
    this.started = true
    try {
      await this.runtime.start()
      await this.discovery.start()
      this.offerTimer = setInterval(() => {
        void this.offer()
      }, this.options.offerIntervalMs ?? 2000)
      this.offerTimer.unref?.()
      this.healthTimer = setInterval(() => this.checkRuntimeHealth(), 1000)
      this.healthTimer.unref?.()
      void this.offer()
    } catch (error) {
      await this.stop()
      throw error
    }
  }

  async stop(): Promise<void> {
    if (this.stopped) return
    this.stopped = true
    if (this.offerTimer !== undefined) clearInterval(this.offerTimer)
    this.offerTimer = undefined
    if (this.healthTimer !== undefined) clearInterval(this.healthTimer)
    this.healthTimer = undefined
    await Promise.allSettled([this.discovery.stop(), this.runtimeValue.stop()])
  }

  private checkRuntimeHealth(): void {
    if (this.stopped || this.recovering) return
    const failure = this.runtimeValue.raft.failure
    if (failure === undefined) {
      if (this.healthySince !== 0 && Date.now() - this.healthySince >= 30_000) {
        this.recoveryAttempts = 0
        this.healthySince = 0
      }
      return
    }
    if (failure.code !== 'storage') {
      if (!this.quarantined) {
        this.quarantined = true
        this.options.deps?.logger?.warn(
          `telegram mesh: Raft stopped (${failure.code}); manual repair is required`,
        )
      }
      return
    }
    if (Date.now() < this.recoveryNotBefore) return
    void this.recoverRuntime(failure)
  }

  private async recoverRuntime(failure: RaftError): Promise<void> {
    this.recovering = true
    this.recoveryAttempts += 1
    this.healthySince = 0
    const previous = this.runtimeValue
    const membership: InitialMembership = {
      voters: [...previous.voters],
      endpoints: { ...this.endpoints },
      learner: previous.raft.isLearner,
    }
    this.options.deps?.logger?.warn(
      `telegram mesh: Raft stopped (${failure.code}); restarting the mesh runtime`,
    )
    try {
      await previous.stop()
      if (this.stopped) return
      this.endpoints = { ...membership.endpoints }
      const replacement = this.buildRuntime(membership)
      this.runtimeValue = replacement
      await replacement.start()
      this.healthySince = Date.now()
      this.options.deps?.logger?.warn('telegram mesh: mesh runtime restarted after a Raft failure')
    } catch (error) {
      this.options.deps?.logger?.warn(
        `telegram mesh: mesh runtime restart failed: ${error instanceof Error ? error.message : 'unknown error'}`,
      )
    } finally {
      this.recoveryNotBefore =
        Date.now() + Math.min(60_000, 1000 * 2 ** Math.min(this.recoveryAttempts - 1, 6))
      this.recovering = false
    }
  }

  /** Active-Hub hook: show joinable PCs to the owner in Telegram. */
  private async offer(): Promise<void> {
    if (this.stopped || !this.runtime.raft.isActiveLeader()) return
    const now = Date.now()
    const timeout = this.options.candidateTimeoutMs ?? 15_000
    for (const [nodeId, entry] of [...this.candidates]) {
      if (!entry.enrolled && now - entry.receivedAt > timeout) this.candidates.delete(nodeId)
      else if (this.runtime.voters.includes(nodeId)) this.candidates.delete(nodeId)
    }
    const voters = new Set(this.runtime.voters)
    const candidates = [...this.candidates.values()]
      .filter((entry) => !voters.has(entry.candidate.nodeId))
      .map((entry) => ({ nodeId: entry.candidate.nodeId, label: entry.candidate.label }))
    if (candidates.length === 0) return
    try {
      await this.runtime.hub.offerClusterCandidates(candidates)
    } catch (error) {
      this.options.deps?.logger?.warn(
        `telegram mesh: could not offer LAN PCs: ${error instanceof Error ? error.message : 'unknown error'}`,
      )
    }
  }

  private onCandidate(candidate: DiscoveredCandidate): void {
    if (candidate.nodeId === this.nodeId || this.runtime.voters.includes(candidate.nodeId)) return
    if (candidate.publicKey.length > 2048) return
    const existing = this.candidates.get(candidate.nodeId)
    this.candidates.set(candidate.nodeId, {
      candidate,
      receivedAt: Date.now(),
      enrolled: existing?.enrolled ?? false,
    })
    void this.offer()
  }

  private onMember(member: DiscoveredMember): void {
    if (member.nodeId === this.nodeId) return
    const known =
      this.runtime.voters.includes(member.nodeId) || this.endpoints[member.nodeId] !== undefined
    if (!known) {
      // An enrolled learner that missed its previous catch-up announces with the
      // cluster PSK but is absent from the voter set. Offer it to the owner again
      // without requiring a manual local reset on that PC.
      const existing = this.candidates.get(member.nodeId)
      if (existing === undefined) {
        this.candidates.set(member.nodeId, {
          candidate: {
            nodeId: member.nodeId,
            label: member.label,
            host: member.host,
            port: member.port,
            joinPort: 0,
            publicKey: '',
            seenAt: Date.now(),
          },
          receivedAt: Date.now(),
          enrolled: true,
        })
        void this.offer()
      }
      return
    }
    this.endpoints[member.nodeId] = { host: member.host, port: member.port }
    try {
      this.runtime.transport.upsertPeer({
        id: member.nodeId,
        host: member.host,
        port: member.port,
      })
    } catch {
      // A malformed or racing announcement must not break the Hub loop.
    }
  }

  /** Owner selected a discovered PC: enroll it, catch it up and add it as a voter. */
  async addCandidate(nodeId: string): Promise<string> {
    const entry = this.candidates.get(nodeId)
    this.runtime.raft.assertActiveLeader()
    if (this.runtime.voters.includes(nodeId)) {
      this.candidates.delete(nodeId)
      return `✅ ${entry?.candidate.label ?? nodeId} is already part of the cluster.`
    }
    if (entry === undefined) throw new Error('PC is no longer available on the LAN')
    const candidate = entry.candidate
    const endpoints: Record<string, RaftPeerEndpoint> = { ...this.endpoints }
    endpoints[this.nodeId] = endpoints[this.nodeId] ?? {
      host: this.advertiseHost,
      port: this.options.meshPort,
    }
    for (const voter of this.runtime.voters) {
      if (endpoints[voter] === undefined) {
        throw new Error(`cluster member ${voter} has no known address`)
      }
    }
    if (!entry.enrolled) {
      const payload: EnrollmentPayload = {
        schema: 1,
        token: this.options.token,
        ownerId: this.options.ownerId,
        chatId: this.options.chatId,
        nodeId: candidate.nodeId,
        label: candidate.label,
        meshPort: candidate.port,
        seed: { voters: [...this.runtime.voters], endpoints },
      }
      await sendEnrollment({
        host: candidate.host,
        joinPort: candidate.joinPort,
        candidatePublicKey: candidate.publicKey,
        payload,
        timeoutMs: 15_000,
      })
      entry.enrolled = true
    }
    this.runtime.transport.upsertPeer({
      id: candidate.nodeId,
      host: candidate.host,
      port: candidate.port,
    })
    this.endpoints[candidate.nodeId] = { host: candidate.host, port: candidate.port }
    await this.runtime.raft.addVoter(
      candidate.nodeId,
      { host: candidate.host, port: candidate.port },
      20_000,
    )
    this.candidates.delete(nodeId)
    return `✅ ${candidate.label} (${candidate.nodeId}) added to the cluster. Members: ${this.runtime.voters.join(', ')}`
  }
}

export interface AutoJoinAgentOptions {
  readonly nodeId: string
  readonly label: string
  readonly statePath: string
  readonly meshPort?: number
  readonly discoveryPort: number
  readonly joinPort: number
  readonly host?: string
  readonly targets?: readonly string[]
  readonly targetPorts?: readonly number[]
  readonly discoveryIntervalMs?: number
  /** Called after credentials are persisted; starts the joined member runtime. */
  readonly onEnroll: (state: AutoClusterState) => Promise<void> | void
  readonly logger?: BridgeLogger
}

/**
 * Joinable agent for an enabled plugin with no Telegram credentials. It only
 * advertises availability; credentials arrive encrypted after the owner selects
 * the PC in Telegram.
 */
export class AutoJoinAgent {
  private discovery: MeshDiscovery | undefined
  private server: EnrollmentServer | undefined
  private started = false
  private stopped = false
  private enrolled = false

  constructor(private readonly options: AutoJoinAgentOptions) {}

  async start(): Promise<void> {
    if (this.started) return
    if (this.stopped) throw new Error('auto join agent is stopped')
    this.started = true
    try {
      const server = await startEnrollmentServer({
        nodeId: this.options.nodeId,
        joinPort: this.options.joinPort,
        ...(this.options.host === undefined ? {} : { host: this.options.host }),
        label: this.options.label,
        onEnroll: async (payload) => {
          if (this.enrolled) throw new Error('this PC is already enrolled')
          this.enrolled = true
          const state: AutoClusterState = {
            schema: 1,
            nodeId: this.options.nodeId,
            label: this.options.label,
            token: payload.token,
            ownerId: payload.ownerId,
            chatId: payload.chatId,
            meshPort: payload.meshPort,
            seed: payload.seed,
          }
          saveAutoClusterState(this.options.statePath, state)
          await this.discovery?.stop()
          await this.options.onEnroll(state)
        },
      })
      this.server = server
      const discovery = new MeshDiscovery({
        role: 'available',
        nodeId: this.options.nodeId,
        label: this.options.label,
        port: this.options.meshPort ?? DEFAULT_MESH_PORT,
        discoveryPort: this.options.discoveryPort,
        joinPort: server.port,
        publicKey: server.publicKey,
        ...(this.options.targets === undefined ? {} : { targets: this.options.targets }),
        ...(this.options.targetPorts === undefined
          ? {}
          : { targetPorts: this.options.targetPorts }),
        ...(this.options.discoveryIntervalMs === undefined
          ? {}
          : { announceIntervalMs: this.options.discoveryIntervalMs }),
      })
      this.discovery = discovery
      await discovery.start()
    } catch (error) {
      await this.stop()
      throw error
    }
  }

  async stop(): Promise<void> {
    if (this.stopped) return
    this.stopped = true
    await Promise.allSettled([this.discovery?.stop(), this.server?.stop()])
  }
}

/** Load persisted enrollment state without crashing plugin startup on a damaged file. */
export function tryLoadAutoClusterState(
  path: string,
  logger?: BridgeLogger,
): AutoClusterState | null {
  try {
    return loadAutoClusterState(path)
  } catch (error) {
    logger?.warn(
      `telegram mesh: cannot read automatic enrollment state: ${error instanceof Error ? error.message : 'unknown error'}`,
    )
    return null
  }
}

export const AUTO_DEFAULT_PORTS = {
  mesh: DEFAULT_MESH_PORT,
  discovery: 43171,
  join: DEFAULT_JOIN_PORT,
} as const
