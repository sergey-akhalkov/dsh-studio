/** Symmetric runtime: every node runs a Connector, a Raft voter and a hot-standby Hub. */
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type {
  BridgeLogger,
  SessionControllerLike,
  SessionsLike,
  SessionTitleLike,
} from '../surfaces.js'
import { TelegramClient } from '../telegram-client.js'
import { Connector } from './connector.js'
import type { HubRpc } from './connector-interactions.js'
import {
  Hub,
  type HubLeadership,
  type HubPeers,
  type HubProposer,
  type HubTelegram,
} from './hub.js'
import { applyHubCommand, HubStateMachine } from './model.js'
import { emptyHubState, type HubCommand, type HubState } from './protocol.js'
import {
  type LogEntry,
  type RaftClusterConfig,
  RaftNode,
  type RaftPeerEndpoint,
  type RaftPersistedState,
  type RaftStorage,
} from './raft.js'
import {
  createMeshRaftTransport,
  type MeshPeerEndpoint,
  type MeshPskConfig,
  MeshRpcError,
  type MeshTlsConfig,
  MeshTransport,
  registerRaftHandlers,
} from './raft-transport.js'
import { loadMeshTls, type MeshConfig, meshPeers, meshVoters } from './settings.js'

interface FileRaftStorageOptions {
  readonly path: string
}

const REPLACE_ATTEMPTS = 5

function isRetryableReplaceError(error: unknown): boolean {
  const code = (error as { readonly code?: unknown } | null)?.code
  return code === 'EPERM' || code === 'EBUSY' || code === 'EACCES'
}

/** Windows antivirus and readers can briefly lock the destination during replace. */
export async function replaceFileWithRetry(
  replace: (source: string, target: string) => Promise<void>,
  source: string,
  target: string,
): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await replace(source, target)
      return
    } catch (error) {
      if (attempt >= REPLACE_ATTEMPTS - 1 || !isRetryableReplaceError(error)) throw error
      await new Promise<void>((resolve) => setTimeout(resolve, 25 * 2 ** attempt))
    }
  }
}

/** Durable Raft term/vote/log file. Corrupt state fails closed; it is never silently reset. */
class FileRaftStorage implements RaftStorage {
  constructor(private readonly options: FileRaftStorageOptions) {}

  load(): RaftPersistedState | null {
    if (!existsSync(this.options.path)) return null
    const raw: unknown = JSON.parse(readFileSync(this.options.path, 'utf8'))
    return raw as RaftPersistedState
  }

  async save(state: RaftPersistedState): Promise<void> {
    mkdirSync(dirname(this.options.path), { recursive: true })
    const temp = `${this.options.path}.${process.pid}.tmp`
    await writeFile(temp, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
    await replaceFileWithRetry(rename, temp, this.options.path)
  }
}

/** Services and credentials supplied by the Host plugin entry. */
export interface MeshRuntimeOptions {
  readonly nodeId: string
  readonly label: string
  readonly ownerId: number
  readonly chatId: number
  readonly token?: string
  readonly mesh: Omit<MeshConfig, 'caFile' | 'certFile' | 'keyFile'> &
    Partial<Pick<MeshConfig, 'caFile' | 'certFile' | 'keyFile'>>
  readonly stateDir: string
  readonly tls?: MeshTlsConfig
  readonly psk?: MeshPskConfig
  readonly peers?: readonly MeshPeerEndpoint[]
  /** Initial voter set; defaults to the static mesh peers. */
  readonly voters?: readonly string[]
  readonly initialEndpoints?: Readonly<Record<string, RaftPeerEndpoint>>
  /** A fresh node waiting for the Hub to add it as a voter. */
  readonly learner?: boolean
  readonly onConfigChange?: (config: RaftClusterConfig) => void
  readonly cluster?: {
    add(nodeId: string): Promise<string>
  }
  /** Initial replicated Hub state; automatic mode pre-binds the configured owner and chat. */
  readonly initialHubState?: HubState
  readonly telegram?: HubTelegram
  readonly controller?: SessionControllerLike | undefined
  readonly sessions?: SessionsLike | undefined
  readonly sessionTitle?: SessionTitleLike | undefined
  readonly sessionQuery?: ConstructorParameters<typeof Connector>[0]['sessionQuery']
  readonly workspaceRegistry?: ConstructorParameters<typeof Connector>[0]['workspaceRegistry']
  readonly agentPresets?: ConstructorParameters<typeof Connector>[0]['agentPresets']
  readonly media?: ConstructorParameters<typeof Connector>[0]['media']
  readonly fileUploads?: ConstructorParameters<typeof Connector>[0]['fileUploads']
  readonly speechToText?: ConstructorParameters<typeof Connector>[0]['speechToText']
  readonly services?: ConstructorParameters<typeof Connector>[0]['services']
  readonly pollTimeoutSec?: number
  readonly questionTtlMs?: number
  readonly approvalWaitMs?: number
  readonly logger?: BridgeLogger
}

/** Owns transport, Raft, Connector and Hub for one process. */
export class MeshRuntime {
  readonly nodeId: string
  readonly connector: Connector
  readonly hub: Hub
  readonly raft: RaftNode<HubState>
  readonly transport: MeshTransport
  private readonly hubMachine: HubStateMachine
  private readonly stateDir: string
  private readonly onConfigChange: ((config: RaftClusterConfig) => void) | undefined
  private tickTimer: ReturnType<typeof setInterval> | undefined
  private started = false
  private stopped = false

  constructor(options: MeshRuntimeOptions) {
    this.nodeId = options.nodeId
    this.stateDir = options.stateDir
    this.onConfigChange = options.onConfigChange
    mkdirSync(this.stateDir, { recursive: true })
    const tls =
      options.tls ??
      (options.psk === undefined &&
      options.mesh.caFile !== undefined &&
      options.mesh.certFile !== undefined &&
      options.mesh.keyFile !== undefined
        ? loadMeshTls(options.mesh as MeshConfig)
        : undefined)
    this.transport = new MeshTransport({
      nodeId: options.nodeId,
      host: options.mesh.listenHost,
      port: options.mesh.listenPort,
      ...(tls === undefined ? {} : { tls }),
      ...(options.psk === undefined ? {} : { psk: options.psk }),
      peers: options.peers ?? meshPeers(options.mesh),
      requestTimeoutMs: Math.max(5000, options.mesh.rpcTimeoutMs ?? 15_000),
    })
    this.hubMachine = new HubStateMachine(options.initialHubState ?? emptyHubState())
    const voters = [...(options.voters ?? meshVoters(options.nodeId, options.mesh))]
    const pollTimeoutSec = Math.min(
      10,
      Math.max(1, options.pollTimeoutSec ?? options.mesh.pollTimeoutSec ?? 5),
    )
    const heartbeatIntervalMs = options.mesh.heartbeatIntervalMs ?? 250
    const leaseDurationMs = options.mesh.leaseDurationMs ?? 1500
    const rpcTimeoutMs = options.mesh.rpcTimeoutMs ?? 1500
    const electionTimeoutMs = Math.max(options.mesh.electionTimeoutMs ?? 2000, leaseDurationMs)
    const handoffDelayMs = Math.max(
      options.mesh.handoffDelayMs ?? 0,
      (pollTimeoutSec + 5) * 1000,
      leaseDurationMs + rpcTimeoutMs + 1000,
    )
    this.raft = new RaftNode<HubState>({
      id: options.nodeId,
      voters,
      ...(options.initialEndpoints === undefined
        ? {}
        : { initialEndpoints: options.initialEndpoints }),
      ...(options.learner === undefined ? {} : { learner: options.learner }),
      transport: createMeshRaftTransport(this.transport, {
        timeoutMs: rpcTimeoutMs,
      }),
      storage: new FileRaftStorage({ path: join(this.stateDir, `raft-${options.nodeId}.json`) }),
      initialState: () => options.initialHubState ?? emptyHubState(),
      onApply: (state, entry: LogEntry) => {
        if (entry.noop === true) return state
        const next = applyHubCommand(state, entry.command as HubCommand)
        this.hubMachine.reset(next)
        return next
      },
      heartbeatIntervalMs,
      electionTimeoutMs,
      leaseDurationMs,
      handoffDelayMs,
      rpcTimeoutMs,
      onError: (error) => options.logger?.warn(`telegram mesh Raft error: ${messageOf(error)}`),
      onConfigChange: (config) => this.applyClusterConfig(config),
    })
    const hubRpc: HubRpc = {
      call: <T>(
        method: string,
        params: unknown,
        options?: { readonly timeoutMs?: number; readonly signal?: AbortSignal },
      ): Promise<T> => this.callHub<T>(method, params, options),
    }
    this.connector = new Connector({
      nodeId: options.nodeId,
      label: options.label,
      statePath: join(this.stateDir, `connector-${options.nodeId}.json`),
      hub: hubRpc,
      controller: options.controller,
      sessions: options.sessions,
      sessionTitle: options.sessionTitle,
      sessionQuery: options.sessionQuery,
      workspaceRegistry: options.workspaceRegistry,
      agentPresets: options.agentPresets,
      ...(options.media === undefined
        ? options.token === undefined || options.token.trim() === ''
          ? {}
          : { media: new TelegramClient({ token: options.token }) }
        : { media: options.media }),
      ...(options.fileUploads === undefined ? {} : { fileUploads: options.fileUploads }),
      ...(options.speechToText === undefined ? {} : { speechToText: options.speechToText }),
      ...(options.services === undefined ? {} : { services: options.services }),
      ...(options.questionTtlMs === undefined ? {} : { questionTtlMs: options.questionTtlMs }),
      ...(options.approvalWaitMs === undefined ? {} : { approvalWaitMs: options.approvalWaitMs }),
      ...(options.logger === undefined ? {} : { logger: options.logger }),
    })
    const leadership: HubLeadership = {
      isActiveLeader: () => this.raft.isActiveLeader(),
      activeLease: () => {
        const lease = this.raft.activeLease()
        return lease === null ? undefined : { term: lease.term, epoch: lease.epoch }
      },
      term: () => this.raft.term,
    }
    const proposer: HubProposer = {
      propose: (command: HubCommand) => this.raft.propose(command),
    }
    const peers: HubPeers = {
      localNodeId: options.nodeId,
      nodeIds: () => [...this.raft.voters],
      call: <T>(
        nodeId: string,
        method: string,
        params: unknown,
        options?: { readonly timeoutMs?: number },
      ): Promise<T> => this.callConnector<T>(nodeId, method, params, options),
    }
    this.hub = new Hub({
      nodeId: options.nodeId,
      ownerId: options.ownerId,
      chatId: options.chatId,
      pollTimeoutSec,
      state: this.hubMachine,
      leadership,
      proposer,
      peers,
      telegram:
        options.telegram ??
        (() => {
          if (options.token === undefined || options.token.trim() === '') {
            throw new MeshRpcError(
              'invalid-config',
              'mesh mode requires the configured bot token on every candidate',
            )
          }
          return new TelegramClient({ token: options.token })
        })(),
      ...(options.logger === undefined ? {} : { logger: options.logger }),
      ...(options.cluster === undefined ? {} : { cluster: options.cluster }),
    })
    registerRaftHandlers(this.transport, this.raft)
    for (const method of [
      'connector.status',
      'connector.title',
      'connector.list',
      'connector.create',
      'connector.prompt',
      'connector.stop',
    ] as const) {
      this.transport.register(method, (params, from) =>
        this.handleConnectorRpc(from, method, params),
      )
    }
    for (const method of [
      'hub.events',
      'hub.fileShare',
      'hub.typing',
      'hub.interactionReport',
      'hub.interactionPoll',
      'hub.interactionClose',
      'hub.heartbeat',
    ] as const) {
      this.transport.register(method, (params, from) => this.hub.handleRpc(from, method, params))
    }
  }

  get voters(): readonly string[] {
    return this.raft.voters
  }

  private applyClusterConfig(config: RaftClusterConfig): void {
    for (const [id, endpoint] of Object.entries(config.endpoints)) {
      if (id === this.nodeId) continue
      this.transport.upsertPeer({ id, host: endpoint.host, port: endpoint.port })
    }
    const known = new Set<string>([
      ...config.voters,
      ...(config.jointWith ?? []),
      ...Object.keys(config.endpoints),
    ])
    for (const id of this.transport.peerIds()) {
      if (id !== this.nodeId && !known.has(id)) this.transport.removePeer(id)
    }
    this.onConfigChange?.(config)
  }

  private async handleConnectorRpc(
    from: string,
    method: string,
    params: unknown,
  ): Promise<unknown> {
    void from
    return await this.connector.handle(method, params)
  }

  private async callConnector<T>(
    nodeId: string,
    method: string,
    params: unknown,
    options?: { readonly timeoutMs?: number; readonly signal?: AbortSignal },
  ): Promise<T> {
    if (nodeId === this.nodeId)
      return (await raceAbort(
        this.handleConnectorRpc(this.nodeId, method, params),
        options?.signal,
      )) as T
    return await this.transport.request<T>(nodeId, method, params, options)
  }

  private async callHub<T>(
    method: string,
    params: unknown,
    options?: { readonly timeoutMs?: number; readonly signal?: AbortSignal },
  ): Promise<T> {
    const leader = this.raft.leaderId
    if (leader === null) throw new MeshRpcError('no-leader', 'no active Hub leader is known yet')
    if (leader === this.nodeId) {
      return (await raceAbort(
        this.hub.handleRpc(this.nodeId, method, params),
        options?.signal,
      )) as T
    }
    return await this.transport.request<T>(leader, method, params, options)
  }

  /** Start listening before Raft starts sending; begin connector ticks and the Hub loops. */
  async start(): Promise<void> {
    if (this.started) return
    this.started = true
    await this.transport.start()
    await this.raft.start()
    this.hub.start()
    this.tickTimer = setInterval(() => {
      void this.connector.tick()
    }, 250)
    this.tickTimer.unref?.()
    void this.connector.tick()
  }

  /** Stop all loops, fence Telegram, then close Raft and the TLS listener. */
  async stop(): Promise<void> {
    if (this.stopped) return
    this.stopped = true
    if (this.tickTimer !== undefined) clearInterval(this.tickTimer)
    this.hub.stop()
    this.connector.stop()
    await Promise.allSettled([this.raft.stop(), this.transport.stop()])
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error'
}

function raceAbort<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (signal === undefined) return promise
  if (signal.aborted) {
    promise.catch(() => undefined)
    return Promise.reject(new MeshRpcError('aborted', 'RPC was aborted'))
  }
  return new Promise<T>((resolve, reject) => {
    const finish = (settle: () => void): void => {
      signal.removeEventListener('abort', onAbort)
      settle()
    }
    const onAbort = (): void => {
      finish(() => reject(new MeshRpcError('aborted', 'RPC was aborted')))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => finish(() => resolve(value)),
      (error: unknown) => finish(() => reject(error)),
    )
  })
}
