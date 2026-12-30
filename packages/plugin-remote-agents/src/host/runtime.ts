/**
 * Remote-agents Host composition root.
 *
 * One `RemoteAgentsCluster` owns the single Raft node, whose extended reducer
 * carries both the cluster trust/membership slice and the orchestration board
 * and lead binding. The lead service, worker supervisor and model-facing
 * orchestration tools share that combined state and the resulting lease.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  type AdapterResourceSlot,
  type AppendEntriesRequest,
  type JoinerConfirmation,
  type JoinRequest,
  type MeshDiscovery,
  MeshRpcError,
  type MeshTransport,
  type NodeRole,
  type OwnerProofVerifier,
  type PairingInvitation,
  type PairingResult,
  RAFT_APPEND_ENTRIES_METHOD,
  RAFT_REQUEST_VOTE_METHOD,
  type RaftPeerEndpoint,
  type RequestVoteRequest,
  type TrustedNode,
  verifyOwnerProofAtIngress,
} from '@dsh-studio/mesh-core'
import type { PlacementLeadershipSnapshot } from './automation-placement.js'
import type { BoardCommand, BoardCommandResult, BoardState } from './board.js'
import {
  type AdminCaller,
  ClusterError,
  type ClusterLifecycleStatus,
  type ClusterRaftOptions,
  type ClusterRaftStateMachine,
  type ClusterRuntimeContext,
  type ClusterRuntimeFactory,
  type ClusterServiceHandle,
  LOCAL_OWNER_UI,
  type OwnerRegistrationVerifier,
  RemoteAgentsCluster,
} from './cluster.js'
import { BridgeError, PendingInteractionBridge } from './interaction-bridge.js'
import { RemoteJoinCoordinator } from './join.js'
import {
  applyLeadReplicatedCommand,
  initialLeadReplicatedState,
  type LeadRemoteSessionRelay,
  type LeadReplicatedState,
  type LeadReplicationHost,
  type LeadReplicationStatus,
  type LeadSessionHost,
  leadershipSnapshotFromReplication,
  RemoteAgentsLeadService,
  type RemoteLeadPromptResult,
  type RemoteLeadSessionView,
  type RemoteLeadStream,
} from './lead.js'
import {
  createDeferredMeshRaftTransport,
  createHostDiscovery,
  createHostJoinTargetDiscovery,
  createHostMeshTransport,
  createManagedMeshTransport,
  DEFAULT_JOIN_DISCOVERY_PORT,
  type HostNetworkConfig,
  type HostNetworkDiscoveryConfig,
  parseDiscovery,
  parseHostNetworkConfig,
  REMOTE_AGENTS_RPC_METHODS,
} from './network.js'
import { resolveOwnerOrigin } from './owner-verification.js'
import { ClusterSecretProvisioner, type PluginSecretStore } from './plugin-secrets.js'
import { type ClusterPluginHostStatus, ClusterPluginService } from './plugin-service.js'
import {
  assertHostAddress,
  ReadModelError,
  type RemoteReadModelOptions,
  type RemoteRelationLinks,
  RemoteSessionReadModel,
} from './read-model.js'
import { applyRemoteDecision, RemoteDecisionError } from './remote-decision.js'
import {
  type RemoteRootSessionTransportPort,
  type RootSessionServices,
  RootSessionTransport,
} from './root-session-transport.js'
import {
  type RemoteSessionUiKind,
  RemoteSessionUiReader,
  type RemoteSessionUiSnapshot,
  type SessionUiHostSurfaces,
} from './session-ui.js'
import {
  createOrchestrationTools,
  type LeadCaller,
  type LeaderLeaseStatus,
  type OrchestrationLeadService,
  type OrchestrationTools,
  type OrchestrationWorker,
  type OrchestrationWorkers,
  type RemoteAgentToolRegistry,
  type WorkerPlacementInfo,
} from './tools.js'
import type {
  WorkerCancelRequest,
  WorkerFollowUpRequest,
  WorkerOwnerTrustProvider,
  WorkerReconcileRequest,
  WorkerSupervisor,
  WorkerSupervisorStatus,
  WorkerTaskRequest,
} from './worker.js'

const DEFAULT_MAX_CONCURRENT_RUNS = 4
const DEFAULT_TIME_BUDGET_MS = 15 * 60_000
const DEFAULT_COST_BUDGET = 1_000_000
const ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/

export interface RemoteAgentsWorkspaceConfig {
  readonly id: string
  readonly title?: string
  readonly path: string
}

/** Owner-defaults and machine-local profile configuration for the Host half. */
export interface RemoteAgentsHostConfig {
  readonly stateDir?: string
  /** Stable profile-level WebAuthn relying-party ID; required to activate cluster services. */
  readonly rpId?: string
  /** Stable profile-level WebAuthn origin; required to activate cluster services. */
  readonly origin?: string
  readonly hasOwnerUi?: boolean
  readonly profileId?: string
  readonly instanceId?: string
  readonly role?: NodeRole
  readonly nodeId?: string
  readonly label?: string
  readonly clusterId?: string
  readonly invitationTtlMs?: number
  readonly allowedWorkspaceRoots?: readonly string[]
  readonly workspaces?: readonly RemoteAgentsWorkspaceConfig[]
  readonly maxConcurrentRuns?: number
  readonly defaultTimeBudgetMs?: number
  readonly defaultCostBudget?: number
  readonly maxTimeBudgetMs?: number
  readonly maxCostBudget?: number
  readonly resourceSlots?: readonly AdapterResourceSlot[]
  readonly labels?: readonly string[]
  /** Machine-local listener/discovery/peer configuration. Omitted uses a loopback-only listener. */
  readonly network?: HostNetworkConfig
  /** Optional LAN discovery override for the plugin-managed network/join flow. */
  readonly discovery?: HostNetworkDiscoveryConfig
  readonly voters?: readonly string[]
  readonly initialWorkers?: readonly string[]
  readonly ownerTrustStalenessMs?: number
  readonly budgetSweepIntervalMs?: number
  readonly costPerToken?: number
  readonly peerCheckIntervalMs?: number
}

export interface ResolvedRemoteAgentsHostConfig {
  readonly stateDir: string
  readonly rpId: string
  readonly origin: string
  readonly hasOwnerUi: boolean
  readonly profileId: string
  readonly instanceId: string
  readonly role: NodeRole
  readonly nodeId?: string
  readonly label?: string
  readonly clusterId?: string
  readonly invitationTtlMs?: number
  readonly allowedWorkspaceRoots: readonly string[]
  readonly workspaces: readonly RemoteAgentsWorkspaceConfig[]
  readonly maxConcurrentRuns: number
  readonly defaultTimeBudgetMs: number
  readonly defaultCostBudget: number
  readonly maxTimeBudgetMs?: number
  readonly maxCostBudget?: number
  readonly resourceSlots?: readonly AdapterResourceSlot[]
  readonly labels: readonly string[]
  readonly network?: HostNetworkConfig
  readonly discovery?: HostNetworkDiscoveryConfig
  readonly voters?: readonly string[]
  readonly workers?: readonly string[]
  readonly ownerTrustStalenessMs: number
  readonly budgetSweepIntervalMs: number
  readonly costPerToken: number
  readonly peerCheckIntervalMs: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function optionalString(value: unknown, key: string): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`remote-agents ${key} must be a non-empty string`)
  }
  return value
}

function optionalId(value: unknown, key: string): string | undefined {
  const result = optionalString(value, key)
  if (result !== undefined && !ID_PATTERN.test(result)) {
    throw new Error(`remote-agents ${key} is invalid`)
  }
  return result
}

function positiveNumber(value: unknown, key: string, fallback: number): number {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(`remote-agents ${key} must be a positive number`)
  }
  return value
}

function nonNegativeNumber(value: unknown, key: string, fallback: number): number {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(`remote-agents ${key} must be a non-negative number`)
  }
  return value
}

function booleanValue(value: unknown, key: string, fallback: boolean): boolean {
  if (value === undefined) return fallback
  if (typeof value !== 'boolean') {
    throw new Error(`remote-agents ${key} must be a boolean`)
  }
  return value
}

function stringArray(value: unknown, key: string): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || item === '')) {
    throw new Error(`remote-agents ${key} must be an array of non-empty strings`)
  }
  return [...value]
}

function parseWorkspaces(value: unknown): RemoteAgentsWorkspaceConfig[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new Error('remote-agents workspaces must be an array')
  return value.map((item, index) => {
    if (!isRecord(item)) throw new Error(`remote-agents workspaces[${index}] is invalid`)
    const id = optionalId(item.id, `workspaces[${index}].id`)
    const path = optionalString(item.path, `workspaces[${index}].path`)
    if (id === undefined || path === undefined) {
      throw new Error(`remote-agents workspaces[${index}] needs id and path`)
    }
    const title = optionalString(item.title, `workspaces[${index}].title`)
    return { id, path, ...(title === undefined ? {} : { title }) }
  })
}

function parseResourceSlots(value: unknown): AdapterResourceSlot[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) throw new Error('remote-agents resourceSlots must be an array')
  return value.map((item, index) => {
    if (!isRecord(item)) throw new Error(`remote-agents resourceSlots[${index}] is invalid`)
    const id = optionalId(item.id, `resourceSlots[${index}].id`)
    if (id === undefined) throw new Error(`remote-agents resourceSlots[${index}].id is required`)
    const capacity =
      item.capacity === undefined
        ? undefined
        : positiveNumber(item.capacity, `resourceSlots[${index}].capacity`, 1)
    const available =
      item.available === undefined
        ? undefined
        : nonNegativeNumber(item.available, `resourceSlots[${index}].available`, 0)
    const labels =
      item.labels === undefined
        ? undefined
        : stringArray(item.labels, `resourceSlots[${index}].labels`)
    return {
      id,
      ...(capacity === undefined ? {} : { capacity: Math.max(1, Math.floor(capacity)) }),
      ...(available === undefined ? {} : { available: Math.floor(available) }),
      ...(labels === undefined ? {} : { labels }),
    }
  })
}

/** Resolve the rendered Host row config, rejecting invalid values instead of falling back. */
export function resolveRemoteAgentsConfig(raw: unknown = {}): ResolvedRemoteAgentsHostConfig {
  if (raw === undefined) raw = {}
  if (!isRecord(raw)) throw new Error('the remote-agents config must be an object')
  const stateDir =
    optionalString(raw.stateDir, 'stateDir') ??
    join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'remote-agents')
  const role = raw.role ?? 'voter'
  if (role !== 'voter' && role !== 'worker' && role !== 'both') {
    throw new Error('remote-agents role must be voter, worker or both')
  }
  const rpId = optionalString(raw.rpId, 'rpId')
  const origin = optionalString(raw.origin, 'origin')
  const ownerOrigin = resolveOwnerOrigin(origin, rpId)
  const nodeId = optionalId(raw.nodeId, 'nodeId')
  const profileId =
    optionalString(raw.profileId, 'profileId') ?? process.env.DSH_PROFILE ?? 'default'
  const instanceId =
    optionalString(raw.instanceId, 'instanceId') ?? process.env.DSH_INSTANCE_ID ?? 'default'
  const label = optionalString(raw.label, 'label')
  const clusterId = optionalId(raw.clusterId, 'clusterId')
  const resourceSlots = parseResourceSlots(raw.resourceSlots)
  const network = parseHostNetworkConfig(raw.network)
  const discovery = parseDiscovery(raw.discovery)
  const voters = raw.voters === undefined ? undefined : stringArray(raw.voters, 'voters')
  const workers = raw.workers === undefined ? undefined : stringArray(raw.workers, 'workers')
  const maxTimeBudgetMs =
    raw.maxTimeBudgetMs === undefined
      ? undefined
      : positiveNumber(raw.maxTimeBudgetMs, 'maxTimeBudgetMs', 0)
  const maxCostBudget =
    raw.maxCostBudget === undefined
      ? undefined
      : positiveNumber(raw.maxCostBudget, 'maxCostBudget', 0)
  return {
    stateDir,
    rpId: ownerOrigin.rpId,
    origin: ownerOrigin.origin,
    hasOwnerUi: booleanValue(raw.hasOwnerUi, 'hasOwnerUi', true),
    profileId,
    instanceId,
    role,
    ...(nodeId === undefined ? {} : { nodeId }),
    ...(label === undefined ? {} : { label }),
    ...(clusterId === undefined ? {} : { clusterId }),
    ...(raw.invitationTtlMs === undefined
      ? {}
      : { invitationTtlMs: positiveNumber(raw.invitationTtlMs, 'invitationTtlMs', 0) }),
    allowedWorkspaceRoots: stringArray(raw.allowedWorkspaceRoots, 'allowedWorkspaceRoots'),
    workspaces: parseWorkspaces(raw.workspaces),
    maxConcurrentRuns: Math.floor(
      positiveNumber(raw.maxConcurrentRuns, 'maxConcurrentRuns', DEFAULT_MAX_CONCURRENT_RUNS),
    ),
    defaultTimeBudgetMs: positiveNumber(
      raw.defaultTimeBudgetMs,
      'defaultTimeBudgetMs',
      DEFAULT_TIME_BUDGET_MS,
    ),
    defaultCostBudget: positiveNumber(
      raw.defaultCostBudget,
      'defaultCostBudget',
      DEFAULT_COST_BUDGET,
    ),
    ...(maxTimeBudgetMs === undefined ? {} : { maxTimeBudgetMs }),
    ...(maxCostBudget === undefined ? {} : { maxCostBudget }),
    ...(resourceSlots === undefined ? {} : { resourceSlots }),
    labels: stringArray(raw.labels, 'labels'),
    ...(network === undefined ? {} : { network }),
    ...(discovery === undefined ? {} : { discovery }),
    ...(voters === undefined ? {} : { voters }),
    ...(workers === undefined ? {} : { workers }),
    ownerTrustStalenessMs: positiveNumber(
      raw.ownerTrustStalenessMs,
      'ownerTrustStalenessMs',
      30_000,
    ),
    budgetSweepIntervalMs: positiveNumber(
      raw.budgetSweepIntervalMs,
      'budgetSweepIntervalMs',
      1_000,
    ),
    costPerToken: nonNegativeNumber(raw.costPerToken, 'costPerToken', 1),
    peerCheckIntervalMs: positiveNumber(raw.peerCheckIntervalMs, 'peerCheckIntervalMs', 1_000),
  }
}

export interface RemoteAgentsWorkerFactoryContext {
  readonly nodeId: string
  readonly clusterId: string
  readonly stateDir: string
  readonly role: NodeRole
  readonly ownerTrustProvider: WorkerOwnerTrustProvider
}

export interface RemoteAgentsLocalWorkerInfo {
  readonly os?: string
  readonly labels?: readonly string[]
  readonly workspaces?: readonly string[]
  readonly presets?: readonly string[]
  readonly resources?: readonly {
    readonly id: string
    readonly capacity?: number
    readonly available?: number
    readonly labels?: readonly string[]
  }[]
}

export interface RemoteAgentsHostOptions {
  readonly stateDir: string
  readonly rpId: string
  readonly origin: string
  readonly verifier: OwnerProofVerifier
  readonly registrationVerifier?: OwnerRegistrationVerifier
  readonly hasOwnerUi: boolean
  readonly profileId?: string
  readonly instanceId?: string
  readonly role?: NodeRole
  readonly nodeId?: string
  readonly label?: string
  readonly clusterId?: string
  readonly now?: () => number
  readonly wallClock?: () => number
  readonly invitationTtlMs?: number
  readonly runtime?: ClusterRuntimeFactory
  readonly raft?: Omit<ClusterRaftOptions, 'stateMachine'>
  readonly network?: HostNetworkConfig
  readonly discovery?: HostNetworkDiscoveryConfig
  readonly voters?: readonly string[]
  readonly initialWorkers?: readonly string[]
  readonly ownerTrustStalenessMs?: number
  readonly peerCheckIntervalMs?: number
  readonly leadSessionHost?: LeadSessionHost
  /** Real DSH session/workspace services for the Host remote read model. */
  readonly readModelServices?: Pick<
    RemoteReadModelOptions,
    | 'controller'
    | 'sessions'
    | 'sessionTitle'
    | 'sessionQuery'
    | 'sessionProjections'
    | 'workspaceRegistry'
    | 'agentPresets'
    | 'llm'
    | 'sessionCommands'
    | 'fileUploads'
  >
  /** Lazy owning-Host Forge/worktree services used for remote Session panel status. */
  readonly sessionUiServices?: SessionUiHostSurfaces
  /** Workspace allowlist enforced by the remotely reachable read model. */
  readonly readModelAccess?: {
    readonly allowedWorkspaceRoots: readonly string[]
    readonly allowedWorkspaceIds: readonly string[]
  }
  /** Explicit worker directory, used by tests or a future cross-node transport. */
  readonly workers?: OrchestrationWorkers
  readonly workerFactory?: (
    context: RemoteAgentsWorkerFactoryContext,
  ) => WorkerSupervisor | undefined
  readonly localWorkerInfo?: RemoteAgentsLocalWorkerInfo
  readonly isTrustedNode?: (nodeId: string) => boolean
  readonly isRevokedNode?: (nodeId: string) => boolean
  readonly rootSessionServices?: RootSessionServices
  readonly logger?: { warn(message: string): void }
  readonly secretStore?: PluginSecretStore
}

function stoppedStatus(nodeId: string | undefined): LeadReplicationStatus {
  return {
    id: nodeId ?? 'unconfigured',
    role: 'follower',
    term: 0,
    leaderId: null,
    voters: [],
    workers: [],
    activeLeader: false,
    lease: null,
    stopped: true,
  }
}

function meshRpcFailure(error: unknown): MeshRpcError {
  if (error instanceof MeshRpcError) return error
  if (error instanceof ClusterError) return new MeshRpcError(error.code, error.message)
  if (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof (error as { code?: unknown }).code === 'string'
  ) {
    return new MeshRpcError(
      (error as { code: string }).code,
      error instanceof Error ? error.message : 'remote-agents RPC failed',
    )
  }
  return new MeshRpcError('internal', 'remote-agents RPC failed')
}

/**
 * One composed remote-agents Host runtime. Tests and the Cordis entry build the
 * same runtime; the Cordis entry supplies the profile/Session dependencies.
 */
export class RemoteAgentsHostRuntime implements OrchestrationLeadService {
  readonly cluster: RemoteAgentsCluster
  readonly onboarding: RemoteJoinCoordinator
  readonly workers: OrchestrationWorkers
  readonly interactions: PendingInteractionBridge
  readonly plugins: ClusterPluginService
  readonly secrets: ClusterSecretProvisioner | undefined
  private readonly sessionUi: RemoteSessionUiReader
  private readonly options: RemoteAgentsHostOptions
  private readonly managedNetworkEnabled: boolean
  private readonly replication: LeadReplicationHost
  private leadCached: RemoteAgentsLeadService | undefined
  private leadKey: string | undefined
  private workerSupervisor: WorkerSupervisor | undefined
  private workerKey: string | undefined
  private workerFailureKey: string | undefined
  private workerActive = false
  private mesh: MeshTransport | undefined
  private readonly pluginRpcInbound = new Map<
    string,
    (params: unknown, from: string) => Promise<unknown>
  >()
  private discovery: MeshDiscovery | undefined
  private trustTimer: ReturnType<typeof setInterval> | undefined
  private trustCheckInFlight = false
  private toolsRuntime: OrchestrationTools | undefined
  private toolsDisposer: (() => void) | undefined
  private readModelCached: RemoteSessionReadModel | undefined
  private readModelKey: string | undefined
  private readonly watchDisposers = new Map<string, () => void>()
  private readonly watchTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly rootSessionBridge: RootSessionTransport

  /** Actual loopback/LAN listener port while configured and running. */
  get networkPort(): number | undefined {
    const mesh = this.mesh
    return mesh?.isListening === true ? mesh.port : undefined
  }

  /** True while the configured UDP discovery socket is running. */
  get discoveryListening(): boolean {
    return this.discovery?.isListening === true
  }

  constructor(options: RemoteAgentsHostOptions) {
    this.options = options
    const managedNetworkEnabled = options.network === undefined
    this.managedNetworkEnabled = managedNetworkEnabled
    this.interactions = new PendingInteractionBridge(
      options.wallClock === undefined ? {} : { now: options.wallClock },
    )
    this.sessionUi = new RemoteSessionUiReader(options.sessionUiServices ?? {})
    const runtime = this
    const stateMachine: ClusterRaftStateMachine = {
      initialState: (clusterId) => initialLeadReplicatedState(clusterId),
      apply: (state, entry, config, verifier) =>
        applyLeadReplicatedCommand(state as LeadReplicatedState, entry, config, verifier),
    }
    const replication: LeadReplicationHost = {
      status: () => {
        const host = this.cluster.replicationHost
        if (host === undefined) return stoppedStatus(this.cluster.status().nodeId)
        const status = host.status()
        return {
          id: status.id,
          role: status.role,
          term: status.term,
          leaderId: status.leaderId,
          voters: [...status.voters],
          workers: [...status.workers],
          activeLeader: status.activeLeader,
          lease: status.lease,
          stopped: status.stopped,
        }
      },
      get state() {
        const host = runtime.cluster.replicationHost
        return host === undefined
          ? initialLeadReplicatedState(options.clusterId ?? 'unconfigured')
          : (host.state as LeadReplicatedState)
      },
      propose: (command) => {
        const host = this.cluster.replicationHost
        if (host === undefined) {
          return Promise.reject(
            new ClusterError('leader-unavailable', 'cluster service is not running'),
          )
        }
        return host.propose(command)
      },
      quorumConfirmedAt: (maxStalenessMs) => {
        const host = runtime.cluster.replicationHost
        return host === undefined ? null : host.quorumConfirmedAt(maxStalenessMs)
      },
    }
    this.replication = replication
    const networkEndpoints: Record<string, RaftPeerEndpoint> = {}
    if (options.network !== undefined) {
      for (const peer of options.network.peers ?? []) {
        networkEndpoints[peer.id] = { host: peer.host, port: peer.port }
      }
      if (options.nodeId !== undefined) {
        networkEndpoints[options.nodeId] = {
          host: options.network.host === '0.0.0.0' ? '127.0.0.1' : options.network.host,
          port: options.network.port,
        }
      }
    }
    const raftEndpoints =
      options.raft?.endpoints ??
      (Object.keys(networkEndpoints).length === 0 ? undefined : networkEndpoints)
    const discoveryConfig = options.discovery ?? options.network?.discovery
    const runtimeFactory: ClusterRuntimeFactory = options.runtime ?? {
      createListener: (context) => this.createNetworkListener(context),
      ...(!managedNetworkEnabled && discoveryConfig === undefined
        ? {}
        : { createDiscovery: (context) => this.createNetworkDiscovery(context) }),
    }
    const deferredTransport = createDeferredMeshRaftTransport(
      () => this.mesh,
      options.network?.requestTimeoutMs,
    )
    this.cluster = new RemoteAgentsCluster({
      stateDir: options.stateDir,
      verifier: options.verifier,
      ...(options.registrationVerifier === undefined
        ? {}
        : { registrationVerifier: options.registrationVerifier }),
      rpId: options.rpId,
      origin: options.origin,
      hasOwnerUi: options.hasOwnerUi,
      ...(options.role === undefined ? {} : { role: options.role }),
      ...(options.nodeId === undefined ? {} : { nodeId: options.nodeId }),
      ...(options.label === undefined ? {} : { label: options.label }),
      ...(options.clusterId === undefined ? {} : { clusterId: options.clusterId }),
      ...(options.now === undefined ? {} : { now: options.now }),
      ...(options.wallClock === undefined ? {} : { wallClock: options.wallClock }),
      ...(options.invitationTtlMs === undefined
        ? {}
        : { invitationTtlMs: options.invitationTtlMs }),
      runtime: runtimeFactory,
      managedNetwork: managedNetworkEnabled,
      managedDiscoveryPort: discoveryConfig?.port ?? DEFAULT_JOIN_DISCOVERY_PORT,
      raft: {
        ...(options.raft ?? {}),
        ...(options.voters === undefined ? {} : { voters: options.voters }),
        ...(options.initialWorkers === undefined ? {} : { workers: options.initialWorkers }),
        ...(raftEndpoints === undefined ? {} : { endpoints: raftEndpoints }),
        ...(options.raft?.transport === undefined ? { transport: deferredTransport } : {}),
        stateMachine,
      },
    })
    this.plugins = new ClusterPluginService({
      host: {
        status: () => this.pluginHostStatus(),
        authorizePeer: (nodeId) => this.cluster.assertPeerAuthorized(nodeId),
        requestPeer: (nodeId, method, params, timeoutMs) =>
          this.requestPeer(nodeId, method, params, timeoutMs),
        registerInbound: (method, handler) => this.registerPluginInbound(method, handler),
        pluginSettingsState: () =>
          (this.cluster.replicationHost?.state as LeadReplicatedState | undefined)?.pluginSettings,
        propose: (command) => {
          const host = this.cluster.replicationHost
          if (host === undefined) {
            return Promise.reject(
              new ClusterError('leader-unavailable', 'cluster service is not running'),
            )
          }
          return host.propose(command)
        },
        now: () => this.options.wallClock?.() ?? Date.now(),
        verifyOwnerProofIngress: async (proof, binding) => {
          const host = this.cluster.replicationHost
          if (host === undefined) {
            throw new ClusterError('not-configured', 'cluster service is not running')
          }
          try {
            await verifyOwnerProofAtIngress(
              proof,
              binding,
              host.state.ownerTrust,
              {
                clusterId: host.state.clusterId,
                rpId: this.options.rpId,
                origin: this.options.origin,
              },
              this.options.verifier,
              this.options.wallClock?.() ?? Date.now(),
            )
          } catch (error) {
            const code =
              typeof error === 'object' && error !== null && 'code' in error
                ? String((error as { code: unknown }).code)
                : 'invalid-proof'
            throw new ClusterError(
              code,
              error instanceof Error ? error.message : 'owner proof verification failed',
            )
          }
        },
        activeLeaderObservation: () => this.cluster.replicationHost?.leaderObservation?.() ?? null,
        capabilityLastSeen: () => this.readCapabilityLastSeen(),
        saveCapabilityLastSeen: (wallTime) => this.saveCapabilityLastSeen(wallTime),
      },
    })
    this.secrets =
      options.secretStore === undefined
        ? undefined
        : new ClusterSecretProvisioner({
            cluster: this.plugins,
            store: options.secretStore,
            statePath: join(options.stateDir, 'plugin-secrets.json'),
            now: options.wallClock ?? options.now ?? Date.now,
          })
    this.onboarding = new RemoteJoinCoordinator({
      cluster: this.cluster,
      stateDir: options.stateDir,
      ...(discoveryConfig === undefined ? {} : { discovery: discoveryConfig }),
      ...(options.now === undefined ? {} : { now: options.now }),
      ...(options.network?.requestTimeoutMs === undefined
        ? {}
        : { timeoutMs: options.network.requestTimeoutMs }),
      onAdmittedPeer: (peer) => {
        this.mesh?.upsertPeer({ id: peer.id, host: peer.host, port: peer.port })
      },
    })
    this.workers = options.workers ?? this.createWorkerDirectory()
    this.rootSessionBridge = new RootSessionTransport({
      status: () => this.cluster.status(),
      peerNodeIds: () => {
        const status = this.cluster.status()
        const ids = new Set<string>()
        for (const node of this.cluster.trustedNodes(LOCAL_OWNER_UI)) ids.add(node.nodeId)
        for (const id of status.voters) ids.add(id)
        for (const id of status.workers) ids.add(id)
        return [...ids]
      },
      isTrustedNode: (nodeId) =>
        options.isTrustedNode?.(nodeId) ?? this.cluster.isNodeTrusted(nodeId),
      isRevokedNode: (nodeId) =>
        options.isRevokedNode?.(nodeId) ?? this.cluster.isNodeRevoked(nodeId),
      assertPeerAuthorized: (nodeId) => {
        this.cluster.assertPeerAuthorized(nodeId)
      },
      requestPeer: (nodeId, method, params, timeoutMs, signal) =>
        this.requestPeer(nodeId, method, params, timeoutMs, signal),
      targetAddress: () => {
        const status = this.cluster.status()
        return {
          nodeId: status.nodeId ?? this.options.nodeId ?? '',
          clusterId: status.clusterId ?? this.options.clusterId ?? '',
          profileId: this.options.profileId ?? 'default',
          instanceId: this.options.instanceId ?? 'default',
        }
      },
      assertTargetAddress: (expected) => {
        assertHostAddress(this.readModel, expected)
      },
      host: () => options.rootSessionServices?.sessionToolsHost,
      authority: () => options.rootSessionServices?.sessionSpawnAuthority,
      allowedWorkspaceIds: () => options.readModelAccess?.allowedWorkspaceIds,
      allowedWorkspaceRoots: () => options.readModelAccess?.allowedWorkspaceRoots,
      ...(options.label === undefined ? {} : { label: () => options.label }),
      now: options.wallClock ?? Date.now,
      ownerTrustView: () => this.cluster.ownerTrustView(options.ownerTrustStalenessMs ?? 30_000),
      ownerConfig: () => {
        const status = this.cluster.status()
        return {
          clusterId: status.clusterId ?? options.clusterId ?? 'unconfigured',
          rpId: options.rpId,
          origin: options.origin,
        }
      },
      verifier: options.verifier,
      maxOwnerTrustStalenessMs: options.ownerTrustStalenessMs ?? 30_000,
      proofStatePath: join(options.stateDir, 'root-session-owner-proofs.json'),
    })
  }

  /** Optional authenticated transport consumed by plugin-session-tools for paired targets. */
  get remoteRootSessionTransport(): RemoteRootSessionTransportPort {
    return this.rootSessionBridge.transport
  }

  /** Apply one owner-signed grant or policy command on this owning Host. */
  async applyRootSessionOwnerCommand(command: unknown, proof: unknown): Promise<unknown> {
    return await this.rootSessionBridge.applyOwnerCommand(command, proof)
  }

  async start(): Promise<ClusterLifecycleStatus> {
    const status = await this.cluster.start()
    if (status.configured) {
      await this.onboarding.reconcileAdmissions().catch(() => undefined)
    }
    this.startTrustWatch()
    this.plugins.start()
    this.plugins.startLiveCapabilityFailover({ intervalMs: 1000 })
    this.secrets?.start()
    return status
  }

  async stop(): Promise<void> {
    this.saveCapabilityLastSeen(this.options.wallClock?.() ?? Date.now())
    this.plugins.stopLiveCapabilityFailover()
    this.secrets?.stop()
    this.plugins.stop()
    this.disposeTools()
    await this.onboarding.stopScan().catch(() => undefined)
    await this.onboarding.stopServer().catch(() => undefined)
    if (this.trustTimer !== undefined) {
      clearInterval(this.trustTimer)
      this.trustTimer = undefined
    }
    const worker = this.workerSupervisor
    this.workerSupervisor = undefined
    this.workerKey = undefined
    this.workerFailureKey = undefined
    if (worker !== undefined) {
      try {
        worker.stop()
      } catch {
        // Timer cleanup continues so the cluster still stops.
      }
    }
    this.workerActive = false
    this.sessionUi.dispose()
    await this.cluster.stop()
    this.mesh = undefined
    this.discovery = undefined
    this.leadCached = undefined
    this.leadKey = undefined
    this.readModelCached = undefined
    this.readModelKey = undefined
    for (const timer of this.watchTimers.values()) clearTimeout(timer)
    this.watchTimers.clear()
    for (const dispose of this.watchDisposers.values()) dispose()
    this.watchDisposers.clear()
    this.interactions.dispose()
  }

  /** Real-session read model for this configured Host. */
  get readModel(): RemoteSessionReadModel {
    const status = this.cluster.status()
    if (!status.configured || status.clusterId === undefined || status.nodeId === undefined) {
      this.readModelCached = undefined
      this.readModelKey = undefined
      throw new ClusterError('unconfigured', 'remote agents cluster is not configured')
    }
    const profileId = this.options.profileId ?? 'default'
    const instanceId = this.options.instanceId ?? 'default'
    const key = `${status.nodeId}\u0000${status.clusterId}\u0000${profileId}\u0000${instanceId}`
    if (this.readModelCached === undefined || this.readModelKey !== key) {
      const services = this.options.readModelServices
      // Keep one model per runtime so concurrent actions share the deduplication
      // map, while service getters still resolve DSH services activated later.
      this.readModelCached = new RemoteSessionReadModel({
        nodeId: status.nodeId,
        clusterId: status.clusterId,
        profileId,
        instanceId,
        ...(this.options.readModelAccess === undefined
          ? {}
          : {
              allowedWorkspaceRoots: this.options.readModelAccess.allowedWorkspaceRoots,
              allowedWorkspaceIds: this.options.readModelAccess.allowedWorkspaceIds,
            }),
        get controller() {
          return services?.controller
        },
        get sessions() {
          return services?.sessions
        },
        get sessionTitle() {
          return services?.sessionTitle
        },
        get sessionQuery() {
          return services?.sessionQuery
        },
        get sessionProjections() {
          return services?.sessionProjections
        },
        get workspaceRegistry() {
          return services?.workspaceRegistry
        },
        get agentPresets() {
          return services?.agentPresets
        },
        get llm() {
          return services?.llm
        },
        get sessionCommands() {
          return services?.sessionCommands
        },
        get fileUploads() {
          return services?.fileUploads
        },
        ...(this.options.stateDir === undefined
          ? {}
          : { statePath: join(this.options.stateDir, 'remote-session-actions.json') }),
        interactions: this.interactions,
        relations: () => this.relationLinks(),
        ...(this.options.wallClock === undefined ? {} : { now: this.options.wallClock }),
      })
      this.readModelKey = key
    }
    return this.readModelCached
  }

  /** Owning-Host Forge/worktree state for a bridged remote session. */
  readSessionUi(
    kind: RemoteSessionUiKind,
    sessionId: string,
    revisit = false,
  ): Promise<RemoteSessionUiSnapshot> {
    return revisit ? this.sessionUi.revisit(kind, sessionId) : this.sessionUi.read(kind, sessionId)
  }

  private relationLinks(): RemoteRelationLinks {
    const host = this.cluster.replicationHost
    const state = host?.state as LeadReplicatedState | undefined
    const binding = state?.board.leadBinding
    const status = this.cluster.status()
    const leadActive =
      binding !== undefined &&
      status.activeLeader &&
      status.term === binding.term &&
      status.leaderId === binding.nodeId
    const lead =
      binding === undefined
        ? undefined
        : {
            nodeId: binding.nodeId,
            sessionId: binding.sessionId,
            term: binding.term,
            epoch: binding.epoch,
            active: leadActive,
          }
    const helpers: {
      readonly sessionId: string
      readonly leadSessionId?: string
      readonly leadNodeId?: string
      readonly leadProfileId?: string
      readonly leadInstanceId?: string
      readonly taskId?: string
      readonly title?: string
      readonly status?: string
    }[] = []
    const worker = this.workerSupervisor
    if (worker !== undefined) {
      for (const link of worker.sessionLinks()) {
        const task = state?.board.tasks[link.taskId]
        helpers.push({
          sessionId: link.sessionId,
          ...(link.leadSessionId === undefined ? {} : { leadSessionId: link.leadSessionId }),
          leadNodeId: link.leadNodeId,
          ...(link.leadProfileId === undefined ? {} : { leadProfileId: link.leadProfileId }),
          ...(link.leadInstanceId === undefined ? {} : { leadInstanceId: link.leadInstanceId }),
          taskId: link.taskId,
          ...(task?.title === undefined ? {} : { title: task.title }),
          status: link.status,
        })
      }
    }
    return {
      ...(lead === undefined ? {} : { lead }),
      ...(helpers.length === 0 ? {} : { helpers }),
    }
  }

  /** Watch a remote session for this peer so its pending interactions are bridged. */
  async touchRemoteWatch(from: string, sessionId: string): Promise<void> {
    const key = `${from}\u0000${sessionId}`
    if (!this.watchDisposers.has(key)) {
      const dispose = await this.readModel.watch(sessionId)
      if (this.watchDisposers.has(key)) dispose()
      else this.watchDisposers.set(key, dispose)
    }
    const previous = this.watchTimers.get(key)
    if (previous !== undefined) clearTimeout(previous)
    const timer = setTimeout(() => {
      this.watchTimers.delete(key)
      const dispose = this.watchDisposers.get(key)
      this.watchDisposers.delete(key)
      dispose?.()
    }, 10 * 60_000)
    timer.unref?.()
    this.watchTimers.set(key, timer)
  }

  /** Send one authenticated request to a paired peer over the running mesh. */
  async requestPeer<T>(
    nodeId: string,
    method: string,
    params: unknown,
    timeoutMs = 3000,
    signal?: AbortSignal,
  ): Promise<T> {
    const status = this.cluster.status()
    if (
      !status.configured ||
      status.nodeId === undefined ||
      nodeId === status.nodeId ||
      !this.cluster.isNodeTrusted(nodeId) ||
      this.cluster.isNodeRevoked(nodeId)
    ) {
      throw new ClusterError('not-trusted', `node ${nodeId} is not an available paired PC`)
    }
    const mesh = this.mesh
    if (mesh === undefined || !mesh.isListening) {
      throw new ClusterError('node-offline', `node ${nodeId} is offline`)
    }
    try {
      return await mesh.request<T>(nodeId, method, params, {
        timeoutMs,
        ...(signal === undefined ? {} : { signal }),
      })
    } catch (error) {
      if (error instanceof MeshRpcError) {
        throw new ClusterError(error.code, error.message, { cause: error })
      }
      throw new ClusterError(
        'node-offline',
        error instanceof Error ? error.message : `node ${nodeId} is offline`,
        { cause: error },
      )
    }
  }

  /** Lead-session authority for the currently configured cluster; refuses while unconfigured. */
  get lead(): RemoteAgentsLeadService {
    const status = this.cluster.status()
    if (!status.configured || status.clusterId === undefined || status.nodeId === undefined) {
      this.leadCached = undefined
      this.leadKey = undefined
      throw new ClusterError('unconfigured', 'remote agents cluster is not configured')
    }
    const key = `${status.clusterId}\u0000${status.nodeId}`
    if (this.leadCached === undefined || this.leadKey !== key) {
      this.leadCached = new RemoteAgentsLeadService({
        replication: this.replication,
        nodeId: status.nodeId,
        clusterId: status.clusterId,
        rpId: this.options.rpId,
        origin: this.options.origin,
        hasOwnerUi: this.options.hasOwnerUi,
        verifier: this.options.verifier,
        ...(this.options.wallClock === undefined ? {} : { wallClock: this.options.wallClock }),
        ...(this.options.now === undefined ? {} : { now: this.options.now }),
        ...(this.options.leadSessionHost === undefined
          ? {}
          : { sessionHost: this.options.leadSessionHost }),
        isTrustedNode: (nodeId) =>
          this.options.isTrustedNode?.(nodeId) ?? this.cluster.isNodeTrusted(nodeId),
        isRevokedNode: (nodeId) =>
          this.options.isRevokedNode?.(nodeId) ?? this.cluster.isNodeRevoked(nodeId),
        remoteRelay: this.createLeadRelay(),
      })
      this.leadKey = key
    }
    return this.leadCached
  }

  leaseStatus(): LeaderLeaseStatus {
    return this.lead.leaseStatus()
  }

  leadershipSnapshot(): PlacementLeadershipSnapshot {
    const status = this.replication.status()
    return leadershipSnapshotFromReplication(status, status.id, this.replication)
  }

  resolveLeadCaller(input: { readonly sessionId: string; readonly nodeId?: string }): LeadCaller {
    return this.lead.resolveLeadCaller(input)
  }

  assertLeadAuthority(caller: LeadCaller): LeadCaller {
    return this.lead.assertLeadAuthority(caller)
  }

  boardState(): BoardState {
    return this.lead.boardState()
  }

  applyBoardCommand(caller: LeadCaller, command: BoardCommand): Promise<BoardCommandResult> {
    return this.lead.applyBoardCommand(caller, command)
  }

  /** Register the model-facing orchestration tools; repeated calls return the active disposer. */
  registerTools(registry: RemoteAgentToolRegistry): () => void {
    if (this.toolsDisposer !== undefined) return this.toolsDisposer
    const tools = createOrchestrationTools({
      lead: this,
      workers: this.workers,
      leadIdentity: {
        profileId: this.options.profileId ?? 'default',
        instanceId: this.options.instanceId ?? 'default',
      },
    })
    const dispose = tools.register(registry)
    let disposed = false
    const disposer = (): void => {
      if (disposed) return
      disposed = true
      dispose()
      if (this.toolsDisposer === disposer) this.toolsDisposer = undefined
      if (this.toolsRuntime === tools) this.toolsRuntime = undefined
    }
    this.toolsRuntime = tools
    this.toolsDisposer = disposer
    return disposer
  }

  private disposeTools(): void {
    const dispose = this.toolsDisposer
    this.toolsDisposer = undefined
    this.toolsRuntime = undefined
    if (dispose !== undefined) {
      try {
        dispose()
      } catch {
        // Tool teardown continues so the runtime still stops.
      }
    }
  }

  private ownerTrustProvider(): WorkerOwnerTrustProvider {
    const maxStalenessMs = this.options.ownerTrustStalenessMs ?? 30_000
    return () => {
      const view = this.cluster.ownerTrustView(maxStalenessMs)
      return { trustState: view.state, trustConfirmation: view.confirmation }
    }
  }

  private startTrustWatch(): void {
    if (this.trustTimer !== undefined) return
    const interval = this.options.peerCheckIntervalMs ?? 1_000
    this.trustTimer = setInterval(() => {
      if (this.trustCheckInFlight) return
      this.trustCheckInFlight = true
      void this.checkClusterTrust()
        .catch(() => undefined)
        .finally(() => {
          this.trustCheckInFlight = false
        })
    }, interval)
    this.trustTimer.unref?.()
  }

  private revokeLocalWorker(): void {
    const worker = this.workerSupervisor
    if (worker === undefined) return
    worker.revoke()
    worker.stop()
    worker.setOnline(false)
    this.workerActive = false
  }

  private async checkClusterTrust(): Promise<void> {
    const status = this.cluster.status()
    if (!status.configured || status.nodeId === undefined) return
    if (this.cluster.isNodeRevoked(status.nodeId)) {
      this.revokeLocalWorker()
      return
    }
    const leaderId = status.leaderId
    if (leaderId === null || leaderId === status.nodeId) return
    const mesh = this.mesh
    if (mesh === undefined || !mesh.isListening) return
    try {
      await mesh.request(
        leaderId,
        REMOTE_AGENTS_RPC_METHODS.clusterAuthorize,
        {},
        { timeoutMs: 1000 },
      )
    } catch (error) {
      if (error instanceof MeshRpcError && error.code === 'node-revoked') {
        this.revokeLocalWorker()
      }
    }
  }

  private pluginHostStatus(): ClusterPluginHostStatus {
    const status = this.cluster.status()
    const replication = this.cluster.replicationHost?.status()
    const lease = replication?.lease ?? null
    return {
      configured: status.configured,
      running: status.running,
      nodeId: status.nodeId ?? null,
      clusterId: status.clusterId ?? null,
      role: status.activeRole ?? status.role ?? null,
      leaderId: status.leaderId,
      activeLeader: status.activeLeader,
      term: status.term,
      commitIndex: status.commitIndex,
      quorum: status.quorum,
      voters: [...status.voters],
      workers: [...status.workers],
      ...(replication?.jointWith === undefined ? {} : { jointWith: [...replication.jointWith] }),
      lease:
        lease === null ? null : { term: lease.term, epoch: lease.epoch, leaderId: lease.leaderId },
    }
  }

  private readCapabilityLastSeen(): number | undefined {
    const file = join(this.options.stateDir, 'capability-state.json')
    if (!existsSync(file)) return undefined
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown
      if (
        typeof parsed === 'object' &&
        parsed !== null &&
        typeof (parsed as { lastSeenWall?: unknown }).lastSeenWall === 'number' &&
        Number.isFinite((parsed as { lastSeenWall: number }).lastSeenWall)
      ) {
        return (parsed as { lastSeenWall: number }).lastSeenWall
      }
    } catch {
      // A corrupt last-seen marker simply disables the returning-absence shortcut.
    }
    return undefined
  }

  private saveCapabilityLastSeen(wallTime: number): void {
    try {
      mkdirSync(this.options.stateDir, { recursive: true })
      const file = join(this.options.stateDir, 'capability-state.json')
      const temporary = `${file}.tmp`
      writeFileSync(temporary, JSON.stringify({ schema: 1, lastSeenWall: wallTime }), 'utf8')
      renameSync(temporary, file)
    } catch {
      // Persistence is best-effort; capability ownership still follows live Raft/mesh state.
    }
  }

  private registerPluginInbound(
    method: string,
    handler: (params: unknown, from: string) => Promise<unknown>,
  ): () => void {
    this.pluginRpcInbound.set(method, handler)
    const mesh = this.mesh
    if (mesh !== undefined) this.installPluginRpcHandler(mesh, method)
    return () => {
      if (this.pluginRpcInbound.get(method) === handler) this.pluginRpcInbound.delete(method)
    }
  }

  private installPluginRpcHandler(mesh: MeshTransport, method: string): void {
    mesh.register(method, async (params, from) => {
      const handler = this.pluginRpcInbound.get(method)
      if (handler === undefined) {
        throw new MeshRpcError('invalid-request', `plugin RPC ${method} is not registered`)
      }
      try {
        return await handler(params, from)
      } catch (error) {
        throw meshRpcFailure(error)
      }
    })
  }

  private createNetworkListener(context: ClusterRuntimeContext): ClusterServiceHandle {
    return {
      start: async () => {
        const view = this.managedNetworkEnabled ? this.cluster.managedNetworkView() : undefined
        const mesh =
          view === undefined
            ? createHostMeshTransport(this.options.network, context.nodeId)
            : createManagedMeshTransport(
                {
                  host: view.host,
                  port: view.port,
                  pskKey: view.pskKey,
                  peers: view.peers,
                  ...(this.options.network?.requestTimeoutMs === undefined
                    ? {}
                    : { requestTimeoutMs: this.options.network.requestTimeoutMs }),
                  ...(this.options.network?.maxBodyBytes === undefined
                    ? {}
                    : { maxBodyBytes: this.options.network.maxBodyBytes }),
                },
                context.nodeId,
              )
        this.mesh = mesh
        this.registerRpcHandlers(mesh)
        for (const method of this.pluginRpcInbound.keys()) {
          this.installPluginRpcHandler(mesh, method)
        }
        try {
          await mesh.start()
          if (this.managedNetworkEnabled) {
            await this.onboarding.startServer()
            this.cluster.updateManagedNetworkPorts(mesh.port, this.onboarding.serverPort() ?? 0)
          }
        } catch (error) {
          await this.onboarding.stopServer().catch(() => undefined)
          await mesh.stop().catch(() => undefined)
          this.mesh = undefined
          throw error
        }
      },
      stop: async () => {
        await this.onboarding.stopServer().catch(() => undefined)
        const mesh = this.mesh
        this.mesh = undefined
        if (mesh !== undefined) await mesh.stop()
      },
    }
  }

  private createNetworkDiscovery(context: ClusterRuntimeContext): ClusterServiceHandle {
    return {
      start: async () => {
        const mesh = this.mesh
        if (mesh === undefined) throw new Error('mesh listener is not started')
        let discovery: MeshDiscovery | undefined
        if (this.managedNetworkEnabled) {
          const view = this.cluster.managedNetworkView()
          if (view === undefined) return
          discovery = createHostJoinTargetDiscovery(
            this.options.discovery ?? { port: view.discoveryPort },
            {
              nodeId: context.nodeId,
              label: context.label,
              publicKey: context.publicKey,
              onCandidate: context.onCandidate,
            },
            mesh.port,
            view.joinPort,
          )
        } else {
          discovery = createHostDiscovery(this.options.network, context, mesh.port)
        }
        if (discovery === undefined) return
        this.discovery = discovery
        try {
          await discovery.start()
        } catch (error) {
          this.discovery = undefined
          throw error
        }
      },
      stop: async () => {
        const discovery = this.discovery
        this.discovery = undefined
        if (discovery !== undefined) await discovery.stop()
      },
    }
  }

  private localLeaderService(): RemoteAgentsLeadService {
    const status = this.replication.status()
    const nodeId = this.cluster.status().nodeId
    if (status.stopped) throw new ClusterError('leader-unavailable', 'leader is unavailable')
    if (
      !status.activeLeader ||
      status.lease === null ||
      nodeId === undefined ||
      status.lease.leaderId !== nodeId
    ) {
      throw new ClusterError('not-leader', 'this node is not the active leader')
    }
    return this.lead
  }

  private assertWorkerLeaderPeer(from: string): void {
    this.cluster.assertPeerAuthorized(from)
    const leaderId = this.cluster.status().leaderId
    if (leaderId === null) {
      throw new ClusterError('leader-unavailable', 'the cluster has no current leader')
    }
    if (leaderId !== from) {
      throw new ClusterError('not-leader', 'caller is not the current cluster leader')
    }
  }

  private requireLocalWorker(): WorkerSupervisor {
    const worker = this.ensureWorker()
    if (worker === undefined) {
      throw new ClusterError('worker-unavailable', 'no worker is active on this node')
    }
    return worker
  }

  private assertRequestLeader(
    params: unknown,
    from: string,
  ): Record<string, unknown> & { readonly leaderNodeId: string } {
    if (!isRecord(params) || params.leaderNodeId !== from) {
      throw new ClusterError('forbidden', 'request leader does not match the authenticated caller')
    }
    return params as Record<string, unknown> & { readonly leaderNodeId: string }
  }

  private registerRpcHandlers(mesh: MeshTransport): void {
    const guarded =
      (run: (params: unknown, from: string) => unknown | Promise<unknown>) =>
      async (params: unknown, from: string): Promise<unknown> => {
        try {
          return await run(params, from)
        } catch (error) {
          throw meshRpcFailure(error)
        }
      }
    mesh.register(
      RAFT_REQUEST_VOTE_METHOD,
      guarded((params, from) => {
        this.cluster.assertPeerAuthorized(from)
        if (
          from === this.cluster.status().nodeId ||
          !this.cluster.isClusterVoter(from) ||
          !isRecord(params) ||
          params.candidateId !== from
        ) {
          throw new ClusterError(
            'forbidden',
            'Raft vote candidate does not match the authenticated voter',
          )
        }
        return this.cluster.handleRequestVote(params as unknown as RequestVoteRequest)
      }),
    )
    mesh.register(
      RAFT_APPEND_ENTRIES_METHOD,
      guarded((params, from) => {
        this.cluster.assertPeerAuthorized(from)
        if (
          from === this.cluster.status().nodeId ||
          !this.cluster.isClusterVoter(from) ||
          !isRecord(params) ||
          params.leaderId !== from
        ) {
          throw new ClusterError('forbidden', 'Raft leader does not match the authenticated voter')
        }
        return this.cluster.handleAppendEntries(params as unknown as AppendEntriesRequest)
      }),
    )
    mesh.register(
      REMOTE_AGENTS_RPC_METHODS.leadOpen,
      guarded((_params, from) => {
        this.cluster.assertPeerAuthorized(from)
        return this.localLeaderService().open({ kind: 'owner-device', nodeId: from })
      }),
    )
    mesh.register(
      REMOTE_AGENTS_RPC_METHODS.leadStream,
      guarded((params, from) => {
        this.cluster.assertPeerAuthorized(from)
        const cursor = isRecord(params) ? params.cursor : undefined
        return this.localLeaderService().stream(
          { kind: 'owner-device', nodeId: from },
          typeof cursor === 'number' ? cursor : undefined,
        )
      }),
    )
    mesh.register(
      REMOTE_AGENTS_RPC_METHODS.leadPrompt,
      guarded((params, from) => {
        this.cluster.assertPeerAuthorized(from)
        if (!isRecord(params) || typeof params.text !== 'string') {
          throw new ClusterError('invalid-request', 'prompt text is required')
        }
        const requestId =
          typeof params.requestId === 'string' && params.requestId.trim() !== ''
            ? params.requestId
            : undefined
        return this.localLeaderService().prompt(
          { kind: 'owner-device', nodeId: from },
          params.text,
          requestId,
        )
      }),
    )
    mesh.register(
      REMOTE_AGENTS_RPC_METHODS.workerAdmit,
      guarded(async (params, from) => {
        this.assertWorkerLeaderPeer(from)
        this.assertRequestLeader(params, from)
        return await this.requireLocalWorker().admit(params as WorkerTaskRequest)
      }),
    )
    mesh.register(
      REMOTE_AGENTS_RPC_METHODS.workerFollowUp,
      guarded(async (params, from) => {
        this.assertWorkerLeaderPeer(from)
        this.assertRequestLeader(params, from)
        return await this.requireLocalWorker().followUp(params as WorkerFollowUpRequest)
      }),
    )
    mesh.register(
      REMOTE_AGENTS_RPC_METHODS.workerCancel,
      guarded(async (params, from) => {
        this.assertWorkerLeaderPeer(from)
        this.assertRequestLeader(params, from)
        return await this.requireLocalWorker().cancel(params as WorkerCancelRequest)
      }),
    )
    mesh.register(
      REMOTE_AGENTS_RPC_METHODS.workerReconcile,
      guarded(async (params, from) => {
        this.assertWorkerLeaderPeer(from)
        this.assertRequestLeader(params, from)
        return await this.requireLocalWorker().reconcile(params as WorkerReconcileRequest)
      }),
    )
    mesh.register(
      REMOTE_AGENTS_RPC_METHODS.workerPlacement,
      guarded((_params, from) => {
        this.cluster.assertPeerAuthorized(from)
        const worker = this.ensureWorker()
        return worker === undefined ? null : this.placementInfo(worker)
      }),
    )
    mesh.register(
      REMOTE_AGENTS_RPC_METHODS.workerStatus,
      guarded((_params, from) => {
        this.cluster.assertPeerAuthorized(from)
        return this.requireLocalWorker().status()
      }),
    )
    mesh.register(
      REMOTE_AGENTS_RPC_METHODS.workerPendingEvents,
      guarded((_params, from) => {
        this.assertWorkerLeaderPeer(from)
        return this.requireLocalWorker().pendingEvents()
      }),
    )
    mesh.register(
      REMOTE_AGENTS_RPC_METHODS.workerAcknowledgeEvent,
      guarded((params, from) => {
        this.assertWorkerLeaderPeer(from)
        if (!isRecord(params) || typeof params.eventId !== 'string') {
          throw new ClusterError('invalid-request', 'event id is required')
        }
        return this.requireLocalWorker().acknowledgeEvent(params.eventId)
      }),
    )
    mesh.register(
      REMOTE_AGENTS_RPC_METHODS.clusterAuthorize,
      guarded((_params, from) => {
        this.cluster.assertPeerAuthorized(from)
        return true
      }),
    )
    mesh.register(
      REMOTE_AGENTS_RPC_METHODS.pairingJoinRequest,
      guarded((params, from) => {
        if (
          !isRecord(params) ||
          typeof params.joinerNodeId !== 'string' ||
          params.joinerNodeId !== from
        ) {
          throw new ClusterError(
            'invalid-request',
            'join request does not match the authenticated peer',
          )
        }
        if (this.cluster.isNodeRevoked(from)) {
          throw new ClusterError('node-revoked', `node ${from} has been revoked`)
        }
        const pending = this.cluster.registerJoinRequest(params as unknown as JoinRequest)
        return {
          invitationId: pending.invitationId,
          joinerNodeId: pending.joinerNodeId,
        }
      }),
    )
    mesh.register(
      REMOTE_AGENTS_RPC_METHODS.pairingJoinConfirm,
      guarded((params, from) => {
        if (
          !isRecord(params) ||
          typeof params.joinerNodeId !== 'string' ||
          params.joinerNodeId !== from ||
          typeof params.invitationId !== 'string'
        ) {
          throw new ClusterError('invalid-request', 'pairing confirmation is invalid')
        }
        if (this.cluster.isNodeRevoked(from)) {
          throw new ClusterError('node-revoked', `node ${from} has been revoked`)
        }
        this.cluster.acceptJoinerConfirmation(
          params.invitationId,
          params as unknown as JoinerConfirmation,
        )
        this.cluster.completePairingInvitation(LOCAL_OWNER_UI, params.invitationId)
        return true
      }),
    )
    mesh.register(
      REMOTE_AGENTS_RPC_METHODS.pairingJoinComplete,
      guarded((params, from) => {
        if (!isRecord(params) || typeof params.invitationId !== 'string') {
          throw new ClusterError('invalid-request', 'pairing invitation id is required')
        }
        if (this.cluster.isNodeRevoked(from)) {
          throw new ClusterError('node-revoked', `node ${from} has been revoked`)
        }
        return this.cluster.completedPairingFor(params.invitationId, from)
      }),
    )
    mesh.register(
      REMOTE_AGENTS_RPC_METHODS.remoteCatalog,
      guarded((_params, from) => {
        this.cluster.assertPeerAuthorized(from)
        return this.readModel.catalog()
      }),
    )
    mesh.register(
      REMOTE_AGENTS_RPC_METHODS.remoteSessionOpen,
      guarded(async (params, from) => {
        this.cluster.assertPeerAuthorized(from)
        if (!isRecord(params) || typeof params.sessionId !== 'string') {
          throw new ClusterError('invalid-request', 'session id is required')
        }
        assertHostAddress(this.readModel, {
          ...(typeof params.nodeId === 'string' ? { nodeId: params.nodeId } : {}),
          ...(typeof params.clusterId === 'string' ? { clusterId: params.clusterId } : {}),
          ...(typeof params.profileId === 'string' ? { profileId: params.profileId } : {}),
          ...(typeof params.instanceId === 'string' ? { instanceId: params.instanceId } : {}),
        })
        await this.touchRemoteWatch(from, params.sessionId)
        return this.readModel.openSession(params.sessionId, {
          ...(typeof params.afterSeq === 'number' ? { afterSeq: params.afterSeq } : {}),
          ...(typeof params.beforeSeq === 'number' ? { beforeSeq: params.beforeSeq } : {}),
          ...(typeof params.limit === 'number' ? { limit: params.limit } : {}),
        })
      }),
    )
    mesh.register(
      REMOTE_AGENTS_RPC_METHODS.remoteSessionStream,
      guarded(async (params, from) => {
        this.cluster.assertPeerAuthorized(from)
        if (!isRecord(params) || typeof params.sessionId !== 'string') {
          throw new ClusterError('invalid-request', 'session id is required')
        }
        assertHostAddress(this.readModel, {
          ...(typeof params.nodeId === 'string' ? { nodeId: params.nodeId } : {}),
          ...(typeof params.clusterId === 'string' ? { clusterId: params.clusterId } : {}),
          ...(typeof params.profileId === 'string' ? { profileId: params.profileId } : {}),
          ...(typeof params.instanceId === 'string' ? { instanceId: params.instanceId } : {}),
        })
        await this.touchRemoteWatch(from, params.sessionId)
        return this.readModel.stream(
          params.sessionId,
          typeof params.cursor === 'number' ? params.cursor : undefined,
          {
            ...(typeof params.limit === 'number' ? { limit: params.limit } : {}),
            ...(typeof params.interactionCursor === 'number'
              ? { interactionCursor: params.interactionCursor }
              : {}),
            ...(typeof params.interactionIncarnation === 'string'
              ? { interactionIncarnation: params.interactionIncarnation }
              : {}),
          },
        )
      }),
    )
    mesh.register(
      REMOTE_AGENTS_RPC_METHODS.remotePrompt,
      guarded(async (params, from) => {
        this.cluster.assertPeerAuthorized(from)
        if (
          !isRecord(params) ||
          typeof params.sessionId !== 'string' ||
          typeof params.text !== 'string' ||
          typeof params.requestId !== 'string'
        ) {
          throw new ClusterError('invalid-request', 'session id, text and request id are required')
        }
        assertHostAddress(this.readModel, {
          ...(typeof params.nodeId === 'string' ? { nodeId: params.nodeId } : {}),
          ...(typeof params.clusterId === 'string' ? { clusterId: params.clusterId } : {}),
          ...(typeof params.profileId === 'string' ? { profileId: params.profileId } : {}),
          ...(typeof params.instanceId === 'string' ? { instanceId: params.instanceId } : {}),
        })
        await this.touchRemoteWatch(from, params.sessionId)
        return this.readModel.prompt(params.sessionId, params.text, params.requestId)
      }),
    )
    mesh.register(
      REMOTE_AGENTS_RPC_METHODS.remoteStop,
      guarded((params, from) => {
        this.cluster.assertPeerAuthorized(from)
        if (
          !isRecord(params) ||
          typeof params.sessionId !== 'string' ||
          typeof params.requestId !== 'string'
        ) {
          throw new ClusterError('invalid-request', 'session id and request id are required')
        }
        assertHostAddress(this.readModel, {
          ...(typeof params.nodeId === 'string' ? { nodeId: params.nodeId } : {}),
          ...(typeof params.clusterId === 'string' ? { clusterId: params.clusterId } : {}),
          ...(typeof params.profileId === 'string' ? { profileId: params.profileId } : {}),
          ...(typeof params.instanceId === 'string' ? { instanceId: params.instanceId } : {}),
        })
        return this.readModel.stop(params.sessionId, params.requestId)
      }),
    )
    mesh.register(
      REMOTE_AGENTS_RPC_METHODS.remoteDecision,
      guarded(async (params, from) => {
        this.cluster.assertPeerAuthorized(from)
        if (
          !isRecord(params) ||
          typeof params.interactionId !== 'string' ||
          params.value === undefined
        ) {
          throw new ClusterError(
            'invalid-request',
            'interaction id and decision value are required',
          )
        }
        const status = this.cluster.status()
        if (!status.configured || status.clusterId === undefined || status.nodeId === undefined) {
          throw new ClusterError('unconfigured', 'remote agents cluster is not configured')
        }
        try {
          const requestId =
            typeof params.requestId === 'string' && params.requestId !== ''
              ? params.requestId
              : undefined
          if (requestId === undefined || this.interactions.receipt(requestId) === undefined) {
            await this.readModel.assertRemoteDecisionAllowed(params.interactionId)
          }
          return await applyRemoteDecision(this.interactions, {
            interactionId: params.interactionId,
            value: params.value,
            proof: params.proof,
            ...(requestId === undefined ? {} : { requestId }),
            trust: this.cluster.ownerTrustView(this.options.ownerTrustStalenessMs ?? 30_000),
            config: {
              clusterId: status.clusterId,
              rpId: this.options.rpId,
              origin: this.options.origin,
            },
            verifier: this.options.verifier,
            nodeId: status.nodeId,
            now: (this.options.wallClock ?? Date.now)(),
            maxStalenessMs: this.options.ownerTrustStalenessMs ?? 30_000,
          })
        } catch (error) {
          if (error instanceof RemoteDecisionError) {
            throw new ClusterError(error.code, error.message)
          }
          if (error instanceof BridgeError) throw new ClusterError(error.code, error.message)
          throw error
        }
      }),
    )
    mesh.register(
      REMOTE_AGENTS_RPC_METHODS.remoteSessionUi,
      guarded(async (params, from) => {
        this.cluster.assertPeerAuthorized(from)
        if (
          !isRecord(params) ||
          typeof params.sessionId !== 'string' ||
          (params.kind !== 'forge' && params.kind !== 'worktree')
        ) {
          throw new ClusterError('invalid-request', 'session id and UI kind are required')
        }
        assertHostAddress(this.readModel, {
          ...(typeof params.nodeId === 'string' ? { nodeId: params.nodeId } : {}),
          ...(typeof params.clusterId === 'string' ? { clusterId: params.clusterId } : {}),
          ...(typeof params.profileId === 'string' ? { profileId: params.profileId } : {}),
          ...(typeof params.instanceId === 'string' ? { instanceId: params.instanceId } : {}),
        })
        await this.readModel.assertSessionAllowed(params.sessionId)
        return await this.readSessionUi(params.kind, params.sessionId, params.revisit === true)
      }),
    )
    mesh.register(
      REMOTE_AGENTS_RPC_METHODS.remoteSessionAction,
      guarded(async (params, from) => {
        this.cluster.assertPeerAuthorized(from)
        if (
          !isRecord(params) ||
          typeof params.action !== 'string' ||
          typeof params.requestId !== 'string'
        ) {
          throw new ClusterError('invalid-request', 'action and request id are required')
        }
        assertHostAddress(this.readModel, {
          ...(typeof params.nodeId === 'string' ? { nodeId: params.nodeId } : {}),
          ...(typeof params.clusterId === 'string' ? { clusterId: params.clusterId } : {}),
          ...(typeof params.profileId === 'string' ? { profileId: params.profileId } : {}),
          ...(typeof params.instanceId === 'string' ? { instanceId: params.instanceId } : {}),
        })
        if (params.action !== 'create' && typeof params.sessionId === 'string') {
          await this.touchRemoteWatch(from, params.sessionId)
        }
        try {
          return await this.readModel.action(params)
        } catch (error) {
          if (error instanceof ReadModelError) {
            throw new ClusterError(error.code, error.message)
          }
          throw error
        }
      }),
    )
    for (const [method, handler] of Object.entries(this.rootSessionBridge.rpcHandlers())) {
      mesh.register(method, guarded(handler))
    }
  }

  private createLeadRelay(): LeadRemoteSessionRelay {
    return {
      open: async () =>
        await this.requestLeader<RemoteLeadSessionView>(REMOTE_AGENTS_RPC_METHODS.leadOpen, {}),
      stream: async (cursor) =>
        await this.requestLeader<RemoteLeadStream>(
          REMOTE_AGENTS_RPC_METHODS.leadStream,
          cursor === undefined ? {} : { cursor },
        ),
      prompt: async (text, requestId) =>
        await this.requestLeader<RemoteLeadPromptResult>(REMOTE_AGENTS_RPC_METHODS.leadPrompt, {
          text,
          ...(requestId === undefined ? {} : { requestId }),
        }),
    }
  }

  private async requestLeader<T>(method: string, params: unknown): Promise<T> {
    const status = this.cluster.status()
    const leaderId = status.leaderId
    if (leaderId === null) {
      throw new ClusterError('not-leader', 'this node is not the active leader')
    }
    if (leaderId === status.nodeId) {
      throw new ClusterError('no-active-lease', 'leader lease is not active')
    }
    const mesh = this.mesh
    if (mesh === undefined || !mesh.isListening) {
      throw new ClusterError('leader-unavailable', 'the peer transport is not available')
    }
    try {
      return await mesh.request<T>(leaderId, method, params, {
        timeoutMs: this.options.network?.requestTimeoutMs ?? 5000,
      })
    } catch (error) {
      if (error instanceof MeshRpcError) {
        throw new ClusterError(error.code, error.message, { cause: error })
      }
      throw new ClusterError(
        'leader-unavailable',
        error instanceof Error ? error.message : 'leader request failed',
        { cause: error },
      )
    }
  }

  private async requestPairingPeer<T>(peerId: string, method: string, params: unknown): Promise<T> {
    const mesh = this.mesh
    if (mesh === undefined || !mesh.isListening) {
      throw new ClusterError('leader-unavailable', 'the peer transport is not available')
    }
    try {
      return await mesh.request<T>(peerId, method, params, {
        timeoutMs: this.options.network?.requestTimeoutMs ?? 5000,
      })
    } catch (error) {
      if (error instanceof MeshRpcError) {
        throw new ClusterError(error.code, error.message, { cause: error })
      }
      throw new ClusterError(
        'pairing-failed',
        error instanceof Error ? error.message : 'pairing request failed',
        { cause: error },
      )
    }
  }

  /** Start joining a trusted PC over the configured authenticated peer link. */
  async joinPairingInvitation(invitation: PairingInvitation, caller: AdminCaller): Promise<void> {
    const request =
      this.cluster.pendingJoinRequest(invitation.id) ?? this.cluster.beginJoin(caller, invitation)
    await this.requestPairingPeer(
      invitation.inviterNodeId,
      REMOTE_AGENTS_RPC_METHODS.pairingJoinRequest,
      request,
    )
  }

  /** Confirm the matching pairing code locally and deliver the signed confirmation to the inviter. */
  async confirmPairingJoin(
    invitationId: string,
    enteredCode: string,
    inviterNodeId: string,
    caller: AdminCaller,
  ): Promise<void> {
    const confirmation = this.cluster.confirmJoin(caller, invitationId, enteredCode)
    await this.requestPairingPeer(
      inviterNodeId,
      REMOTE_AGENTS_RPC_METHODS.pairingJoinConfirm,
      confirmation,
    )
  }

  /** Fetch the completed node credential from the inviter and adopt the pairing. */
  async finishPairingJoin(inviterNodeId: string, invitationId: string): Promise<TrustedNode> {
    const result = await this.requestPairingPeer<PairingResult>(
      inviterNodeId,
      REMOTE_AGENTS_RPC_METHODS.pairingJoinComplete,
      { invitationId },
    )
    return this.cluster.acceptPairingCompletion(invitationId, result.credential)
  }

  private async requestWorker<T>(
    nodeId: string,
    method: string,
    params: unknown,
    timeoutMs?: number,
  ): Promise<T> {
    const mesh = this.mesh
    if (mesh === undefined || !mesh.isListening) {
      throw new ClusterError('worker-unavailable', 'the peer transport is not available')
    }
    try {
      return await mesh.request<T>(nodeId, method, params, {
        timeoutMs: timeoutMs ?? this.options.network?.requestTimeoutMs ?? 10_000,
      })
    } catch (error) {
      if (error instanceof MeshRpcError) {
        throw new ClusterError(error.code, error.message, { cause: error })
      }
      throw new ClusterError(
        'worker-unavailable',
        error instanceof Error ? error.message : 'worker request failed',
        { cause: error },
      )
    }
  }

  private remoteWorkerProxy(nodeId: string): OrchestrationWorker {
    return {
      admit: (request) =>
        this.requestWorker(nodeId, REMOTE_AGENTS_RPC_METHODS.workerAdmit, request),
      followUp: (request) =>
        this.requestWorker(nodeId, REMOTE_AGENTS_RPC_METHODS.workerFollowUp, request),
      cancel: (request) =>
        this.requestWorker(nodeId, REMOTE_AGENTS_RPC_METHODS.workerCancel, request),
      reconcile: (request) =>
        this.requestWorker(nodeId, REMOTE_AGENTS_RPC_METHODS.workerReconcile, request),
      status: () =>
        this.requestWorker<WorkerSupervisorStatus>(
          nodeId,
          REMOTE_AGENTS_RPC_METHODS.workerStatus,
          {},
        ),
      pendingEvents: () =>
        this.requestWorker(nodeId, REMOTE_AGENTS_RPC_METHODS.workerPendingEvents, {}),
      acknowledgeEvent: (eventId) =>
        this.requestWorker(nodeId, REMOTE_AGENTS_RPC_METHODS.workerAcknowledgeEvent, { eventId }),
    }
  }

  private createWorkerDirectory(): OrchestrationWorkers {
    return {
      list: async () => {
        const infos: WorkerPlacementInfo[] = []
        const local = this.ensureWorker()
        if (local !== undefined) infos.push(this.placementInfo(local))
        const status = this.cluster.status()
        if (!status.configured || status.nodeId === undefined) return infos
        const self = status.nodeId
        const mesh = this.mesh
        const remoteIds = status.workers.filter(
          (id) => id !== self && this.cluster.isNodeTrusted(id) && !this.cluster.isNodeRevoked(id),
        )
        const remoteInfos = await Promise.all(
          remoteIds.map(async (id): Promise<WorkerPlacementInfo> => {
            if (mesh === undefined || !mesh.isListening) {
              return { nodeId: id, online: false, revoked: false }
            }
            try {
              const info = await this.requestWorker<WorkerPlacementInfo | null>(
                id,
                REMOTE_AGENTS_RPC_METHODS.workerPlacement,
                {},
                1500,
              )
              if (info === null || !isRecord(info) || info.nodeId !== id) {
                return { nodeId: id, online: false, revoked: false }
              }
              return info
            } catch {
              return { nodeId: id, online: false, revoked: false }
            }
          }),
        )
        infos.push(...remoteInfos)
        return infos
      },
      get: (nodeId) => {
        const local = this.ensureWorker()
        if (local !== undefined && local.nodeId === nodeId) return this.workerProxy(local)
        const status = this.cluster.status()
        if (
          !status.configured ||
          status.nodeId === undefined ||
          nodeId === status.nodeId ||
          !status.workers.includes(nodeId)
        ) {
          return undefined
        }
        if (this.mesh === undefined || !this.mesh.isListening) return undefined
        if (!this.cluster.isNodeTrusted(nodeId) || this.cluster.isNodeRevoked(nodeId)) {
          return undefined
        }
        return this.remoteWorkerProxy(nodeId)
      },
    }
  }

  private ensureWorker(): WorkerSupervisor | undefined {
    const status = this.cluster.status()
    if (!status.configured || status.clusterId === undefined || status.nodeId === undefined) {
      const existing = this.workerSupervisor
      if (existing !== undefined && this.workerActive) {
        existing.stop()
        existing.setOnline(false)
        this.workerActive = false
      }
      return undefined
    }
    const role = status.activeRole ?? status.role ?? this.options.role ?? 'voter'
    const wantsWorker = role === 'worker' || role === 'both'
    const revoked = this.cluster.isNodeRevoked(status.nodeId)
    const existing = this.workerSupervisor
    if (existing?.status().revoked === true) {
      existing.stop()
      if (this.workerActive || existing.status().online) existing.setOnline(false)
      this.workerActive = false
      return undefined
    }
    if (!wantsWorker || revoked) {
      if (existing !== undefined) {
        if (revoked) existing.revoke()
        if (this.workerActive) {
          existing.stop()
          existing.setOnline(false)
          this.workerActive = false
        } else if (revoked) {
          existing.stop()
        }
      }
      return undefined
    }
    const key = `${status.clusterId}\u0000${status.nodeId}`
    if (this.workerKey === key && this.workerSupervisor !== undefined) {
      if (!this.workerActive) {
        this.workerSupervisor.setOnline(true)
        this.workerSupervisor.start()
        this.workerActive = true
      }
      return this.workerSupervisor
    }
    if (this.workerFailureKey === key) return undefined
    const factory = this.options.workerFactory
    if (factory === undefined) return undefined
    try {
      if (this.workerSupervisor !== undefined) {
        this.workerSupervisor.stop()
        this.workerSupervisor = undefined
        this.workerActive = false
      }
      const worker = factory({
        nodeId: status.nodeId,
        clusterId: status.clusterId,
        stateDir: this.options.stateDir,
        role,
        ownerTrustProvider: this.ownerTrustProvider(),
      })
      if (worker === undefined) {
        this.workerFailureKey = key
        return undefined
      }
      if (worker.nodeId !== status.nodeId) {
        throw new Error('worker supervisor node id does not match the cluster identity')
      }
      worker.start()
      this.workerSupervisor = worker
      this.workerKey = key
      this.workerActive = true
      return worker
    } catch (error) {
      this.workerFailureKey = key
      this.options.logger?.warn(
        `remote-agents worker supervisor could not start: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
      return undefined
    }
  }

  private placementInfo(worker: WorkerSupervisor): WorkerPlacementInfo {
    const status = worker.status()
    const info = this.options.localWorkerInfo
    return {
      nodeId: worker.nodeId,
      online: status.online,
      revoked: status.revoked,
      ...(info?.os === undefined ? {} : { os: info.os }),
      ...(info?.labels === undefined ? {} : { labels: [...info.labels] }),
      ...(info?.workspaces === undefined ? {} : { workspaces: [...info.workspaces] }),
      ...(info?.presets === undefined ? {} : { presets: [...info.presets] }),
      ...(info?.resources === undefined
        ? {}
        : {
            resources: info.resources.map((resource) => ({
              id: resource.id,
              ...(resource.capacity === undefined ? {} : { capacity: resource.capacity }),
              ...(resource.available === undefined ? {} : { available: resource.available }),
              ...(resource.labels === undefined ? {} : { labels: [...resource.labels] }),
            })),
          }),
      maxConcurrentRuns: status.maxConcurrentRuns,
      activeRuns: status.activeRuns,
      availableRuns: status.availableRuns,
      saturated: status.saturated,
      queueBackpressured: status.queue.backpressured,
    }
  }

  private workerProxy(worker: WorkerSupervisor): OrchestrationWorker {
    return {
      admit: (request) => worker.admit(request),
      followUp: (request) => worker.followUp(request),
      cancel: (request) => worker.cancel(request),
      reconcile: (request) => worker.reconcile(request),
      status: () => worker.status(),
      pendingEvents: () => worker.pendingEvents(),
      acknowledgeEvent: (eventId) => worker.acknowledgeEvent(eventId),
    }
  }
}

/** Build the composed Host runtime. The caller owns `start()` and `stop()`. */
export function createRemoteAgentsHost(options: RemoteAgentsHostOptions): RemoteAgentsHostRuntime {
  return new RemoteAgentsHostRuntime(options)
}
