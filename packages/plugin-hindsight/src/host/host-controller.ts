/** Host composition: effective config, managed runtime, gateway, workflow and routes. */
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import {
  type ActivationResult,
  createHttpHindsightWebhookApi,
  HindsightActivationService,
  OperationHistoryStore,
} from './activation.js'
import { HostHindsightActivationRuntime } from './activation-runtime.js'
import { runHindsightBackupCycle } from './backup-cycle.js'
import { type BootstrapResult, HindsightBootstrapService } from './bootstrap.js'
import {
  createDshSecretValueReader,
  type HindsightClusterServicePort,
  HindsightClusterSettings,
  type HindsightSecretProvisionerPort,
  type HindsightWebhookReference,
} from './cluster-settings.js'
import {
  createDshHindsightCredentialStore,
  createDshWebhookRecordStore,
  type DshHindsightCredentialsLike,
} from './credentials.js'
import { HindsightDiagnostics } from './diagnostics.js'
import { effectiveConfigPath, writeEffectiveHindsightConfig } from './effective-config.js'
import { FollowerMirror, GenerationPublisher } from './export-generations.js'
import { gitOutput } from './export-git.js'
import {
  createLoopbackForwarder,
  type GatewayHttpRequest,
  type GatewayHttpResponse,
  type GatewayOwnership,
  type GatewayRpcResult,
  LoopbackMemoryGateway,
  MemoryGateway,
  registerGatewayRpcHandler,
} from './gateway.js'
import { RuntimeManager } from './runtime-manager.js'
import {
  type HindsightHostContextLike,
  registerHindsightSettingsRoutes,
} from './settings-routes.js'
import {
  type HindsightClusterSettingsPort,
  HindsightSettingsStore,
  type HindsightSettingsV1,
} from './settings-schema.js'
import {
  type HindsightAuthority,
  type HindsightOwnerApprovalPort,
  type HindsightRecoveryResult,
  HindsightSettingsWorkflow,
  type HindsightStatusSource,
  type HindsightStatusSourceSnapshot,
} from './settings-workflow.js'
import { HindsightSupervisor, type HindsightSupervisorStatus } from './supervisor.js'
import { WebhookDeliverySidecar } from './webhook-delivery-sidecar.js'

export interface HindsightHostConfig {
  /** Machine-local plugin data root; never replicated. */
  readonly dataDir?: string
  readonly gatewayPort?: number
  readonly hindsightPort?: number
  /** Background runtime staging/startup; tests may disable it. */
  readonly autoStartRuntime?: boolean
  readonly runtimeVersion?: string
  readonly processCommand?: string
  readonly processArgs?: readonly string[]
  /** Optional override used by tests or advanced setups. */
  readonly backupIntervalMs?: number
}

interface ClusterServiceLike extends HindsightClusterServicePort {
  status(): {
    readonly configured?: boolean
    readonly nodeId?: string | null
    readonly clusterId?: string | null
    readonly leaderId?: string | null
    readonly activeLeader?: boolean
    readonly term?: number
    readonly role?: string | null
    readonly owners?: Readonly<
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
  currentWriter?(capability?: string): string | null
  callCurrentWriter?<T>(
    capability: string,
    method: string,
    params: unknown,
    options?: { readonly timeoutMs?: number },
  ): Promise<T>
  registerPeerRpc?(
    method: string,
    handler: (params: unknown, from: string) => unknown | Promise<unknown>,
  ): () => void
}

interface SecretsServiceLike extends HindsightSecretProvisionerPort {}

type OwnerApprovalsLike = HindsightOwnerApprovalPort

const GATEWAY_RPC_METHOD = 'plugin.hindsight.gateway'
const MEMORY_CAPABILITY = 'memory-writer'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function defaultDataRoot(): string {
  const home =
    process.env.DSH_HOME ?? join(process.env.USERPROFILE ?? process.env.HOME ?? '.', '.dsh')
  return join(home, 'hindsight')
}

/**
 * Owns one Host-side Hindsight composition. Kept separate from the static
 * module entry so the official plugin can be dynamically imported only after
 * the effective loopback-gateway config is generated.
 */
export class HindsightHostController {
  private readonly ctx: HindsightHostContextLike & {
    get(name: string): unknown
    effect?(callback: () => () => void, label?: string): unknown
  }
  private readonly config: HindsightHostConfig
  readonly dataRoot: string
  readonly gatewayPort: number
  readonly hindsightPort: number
  private readonly credentialsService: () => DshHindsightCredentialsLike | undefined
  private readonly sidecar: WebhookDeliverySidecar
  private readonly credentialStore = createDshHindsightCredentialStore(
    () => this.ctx.get('credentials') as DshHindsightCredentialsLike | undefined,
  )
  private readonly historyStore: OperationHistoryStore
  private readonly runtimeRoot: string
  private gateway: LoopbackMemoryGateway | undefined
  private gatewayCore: MemoryGateway | undefined
  private gatewayUrlValue = ''
  private effectiveConfigPathValue = ''
  private workflowValue: HindsightSettingsWorkflow | undefined
  private supervisor: HindsightSupervisor | undefined
  private runtimeReady = false
  private repositoryReady = false
  private activationResult: ActivationResult | undefined
  private activationAdapter: HostHindsightActivationRuntime | undefined
  private runtimeManager: RuntimeManager | undefined
  private backupTimer: ReturnType<typeof setInterval> | undefined
  private disposers: Array<() => void> = []
  private readonly diagnostics = new HindsightDiagnostics()
  private readonly log: (line: string) => void

  constructor(
    ctx: HindsightHostContextLike & {
      get(name: string): unknown
      effect?(callback: () => () => void, label?: string): unknown
    },
    config: HindsightHostConfig = {},
  ) {
    this.ctx = ctx
    this.config = config
    this.dataRoot = resolve(
      config.dataDir ?? process.env.HINDSIGHT_PLUGIN_ROOT ?? defaultDataRoot(),
    )
    this.gatewayPort = config.gatewayPort ?? 43_110
    this.hindsightPort = config.hindsightPort ?? 43_111
    this.runtimeRoot = join(this.dataRoot, 'runtime')
    this.credentialsService = () =>
      this.ctx.get('credentials') as DshHindsightCredentialsLike | undefined
    this.sidecar = new WebhookDeliverySidecar(createDshWebhookRecordStore(this.credentialsService))
    this.historyStore = new OperationHistoryStore(join(this.dataRoot, 'state'))
    this.log = (line) => {
      const logger = this.ctx as unknown as { logger?: { warn?: (line: string) => void } }
      logger.logger?.warn?.(line)
    }
  }

  get gatewayUrl(): string {
    return this.gatewayUrlValue
  }

  get effectiveConfigPath(): string {
    return this.effectiveConfigPathValue
  }

  get workflow(): HindsightSettingsWorkflow {
    if (this.workflowValue === undefined)
      throw new Error('Hindsight Host controller is not prepared')
    return this.workflowValue
  }

  private clusterService(): ClusterServiceLike | undefined {
    return this.ctx.get('remoteAgentsCluster') as ClusterServiceLike | undefined
  }

  private clusterConfigured(): boolean {
    try {
      return this.clusterService()?.status().configured === true
    } catch {
      return false
    }
  }

  private localNodeId(): string {
    const cluster = this.clusterService()
    try {
      return cluster?.status().nodeId ?? 'local'
    } catch {
      return 'local'
    }
  }

  private clusterId(): string {
    const cluster = this.clusterService()
    try {
      return cluster?.status().clusterId ?? 'standalone'
    } catch {
      return 'standalone'
    }
  }

  private async ensureRuntimeDirectory(): Promise<string> {
    let manager = this.runtimeManager
    if (manager === undefined) {
      manager = new RuntimeManager({ rootDir: this.runtimeRoot })
      this.runtimeManager = manager
    }
    let current = manager.currentGeneration()
    if (current === null) {
      const staged = await manager.stageCandidate()
      current = staged.id
    }
    return join(this.runtimeRoot, 'runtimes', current)
  }

  private gatewayOwnership(): GatewayOwnership | null {
    if (!this.clusterConfigured()) {
      return this.runtimeReady
        ? { writerNodeId: this.localNodeId(), generation: 1, localIsWriter: true }
        : null
    }
    const cluster = this.clusterService()
    if (cluster === undefined) return null
    try {
      const status = cluster.status()
      const owner = status.owners?.[MEMORY_CAPABILITY]
      if (owner?.ownerNodeId != null) {
        return {
          writerNodeId: owner.ownerNodeId,
          generation: owner.generation,
          localIsWriter: owner.ownerNodeId === status.nodeId,
        }
      }
      if (status.leaderId != null) {
        return {
          writerNodeId: status.leaderId,
          generation: status.term ?? 0,
          localIsWriter: status.leaderId === status.nodeId,
        }
      }
    } catch {
      // Ownership lookup errors are treated as no current owner.
    }
    return null
  }

  private gatewayCallbacks() {
    return {
      resolveOwnership: () => this.gatewayOwnership(),
      forwardLocal: createLoopbackForwarder(`http://127.0.0.1:${this.hindsightPort}`),
      callCurrentWriter: async (
        writerNodeId: string,
        generation: number,
        request: GatewayHttpRequest,
      ): Promise<GatewayHttpResponse> => {
        const cluster = this.clusterService()
        if (cluster?.callCurrentWriter === undefined) {
          throw new Error('cluster writer RPC is unavailable')
        }
        const result = await cluster.callCurrentWriter<GatewayRpcResult>(
          MEMORY_CAPABILITY,
          GATEWAY_RPC_METHOD,
          { writerNodeId, generation, request },
        )
        if (!isRecord(result) || typeof result.status !== 'number') {
          throw new Error('memory writer returned an invalid response')
        }
        return result
      },
      verifyPeer: () => undefined,
    }
  }

  private clusterDeps(settings: HindsightSettingsV1):
    | {
        mirror: FollowerMirror
        publisher: GenerationPublisher
        webhookApi: ReturnType<typeof createHttpHindsightWebhookApi>
      }
    | undefined {
    if (settings.remote.url === null || settings.remote.branch === null) return undefined
    const remote = settings.remote.url
    const branch = settings.remote.branch
    const mirror = new FollowerMirror({
      repoDir: join(this.dataRoot, 'mirror.git'),
      remote,
      branch,
    })
    const publisher = new GenerationPublisher({
      repoDir: join(this.dataRoot, 'writer.git'),
      stateDir: join(this.dataRoot, 'state'),
      remote,
      branch,
      readSentinels: async () => (await this.sidecar.readPayload()).redactionRegistry,
    })
    const webhookApi = createHttpHindsightWebhookApi(`http://127.0.0.1:${this.hindsightPort}`)
    return { mirror, publisher, webhookApi }
  }

  private async statusSnapshot(): Promise<HindsightStatusSourceSnapshot> {
    if (!this.clusterConfigured()) {
      if (this.supervisor === undefined) {
        return {
          state: 'unavailable',
          ready: false,
          health: 'unavailable',
          stateReason: 'Hindsight runtime is not running.',
        }
      }
      const status: HindsightSupervisorStatus = this.supervisor.status()
      const ready = status.state === 'ready' && this.runtimeReady
      return {
        state: ready ? 'standalone' : status.state === 'starting' ? 'loading' : 'unavailable',
        ready,
        health:
          status.state === 'ready'
            ? 'healthy'
            : status.state === 'problem'
              ? 'problem'
              : 'unavailable',
        ...(status.version === undefined
          ? {}
          : { runtimeVersion: status.version, apiVersion: status.version }),
        ...(status.reason === undefined ? {} : { stateReason: status.reason }),
        writer: { nodeId: this.localNodeId(), generation: 1, ownershipMode: 'normal' },
        unpushedCount: 0,
      }
    }
    const activation = this.activationResult
    if (activation === undefined) {
      return {
        state: 'loading',
        ready: false,
        health: 'starting',
        stateReason: 'Cluster memory activation has not completed.',
      }
    }
    if (activation.status !== 'ready') {
      const state =
        activation.code === 'snapshot-missing'
          ? 'first-run'
          : activation.code === 'required-unmet'
            ? 'unavailable'
            : 'restore-blocked'
      return {
        state,
        ready: false,
        health: 'unavailable',
        stateReason: activation.reason,
        ...(this.localNodeId() === ''
          ? {}
          : { writer: { nodeId: this.localNodeId(), generation: 1, ownershipMode: 'normal' } }),
      }
    }
    const manifest = activation.manifest
    const settingsStore = this.workflowSettingsStore
    const pending = this.clusterDeps(settingsStore?.get().settings ?? ({} as HindsightSettingsV1))
    const queued =
      pending === undefined ? 0 : (await pending.publisher.listPendingGenerations()).length
    return {
      state: 'ready',
      ready: true,
      health: 'healthy',
      ...(this.activationAdapter?.version === undefined
        ? {}
        : {
            runtimeVersion: this.activationAdapter.version,
            apiVersion: this.activationAdapter.version,
          }),
      writer: { nodeId: this.localNodeId(), generation: 1, ownershipMode: 'normal' },
      ...(manifest === undefined
        ? {}
        : {
            lastCompleteRemoteGeneration: {
              ...(manifest.snapshot.generationId === undefined
                ? {}
                : { generationId: manifest.snapshot.generationId }),
              completedAt: manifest.snapshot.createdAt,
            },
          }),
      ...(this.activationResult === undefined
        ? {}
        : {
            webhooks: {
              total: activation.webhooks.length,
              ready: activation.webhooks.filter(
                (entry) => entry.status === 'attached' || entry.status === 'updated',
              ).length,
              disabled: activation.webhooks.filter(
                (entry) =>
                  entry.status === 'missing-reference' ||
                  entry.status === 'mismatched-reference' ||
                  entry.status === 'failed',
              ).length,
              missingReferences: activation.webhooks
                .filter((entry) => entry.status === 'missing-reference')
                .map((entry) => entry.deliveryRef),
              mismatchedReferences: activation.webhooks
                .filter((entry) => entry.status === 'mismatched-reference')
                .map((entry) => entry.deliveryRef),
              reattached: activation.webhooks
                .filter((entry) => entry.status === 'attached' || entry.status === 'updated')
                .map((entry) => entry.deliveryRef),
              redactedCount: 0,
            },
          }),
      unpushedCount: queued,
      ...(queued > 0 ? { queuedGenerationIds: [] } : {}),
    }
  }

  private workflowSettingsStore: HindsightSettingsStore | undefined

  private statusSource(): HindsightStatusSource {
    return {
      status: () => this.statusSnapshot(),
      verifyRepository: async (input) => {
        try {
          mkdirSync(join(this.dataRoot, 'state'), { recursive: true })
          const result = await gitOutput(['ls-remote', '--heads', input.url, input.branch], {
            cwd: join(this.dataRoot, 'state'),
            timeoutMs: 10_000,
            allowFailure: true,
          })
          return result.code === 0
            ? { ok: true }
            : {
                ok: false,
                reason: 'Repository is not reachable yet. Check remote access and try again.',
              }
        } catch {
          return { ok: false, reason: 'Repository verification failed.' }
        }
      },
      backupLocal: async (): Promise<HindsightRecoveryResult> => {
        return await this.runBackup()
      },
      checkRemote: async (): Promise<HindsightRecoveryResult> => {
        if (!this.clusterConfigured()) return { ok: true }
        const settings = this.workflowSettingsStore?.get().settings
        if (settings === undefined) return { ok: false, message: 'Settings are unavailable.' }
        const deps = this.clusterDeps(settings)
        if (deps === undefined) return { ok: false, message: 'No backup remote is configured.' }
        try {
          await deps.mirror.sync()
          const pending = await deps.publisher.retryPending()
          const deferred = pending.find((entry) => entry.status === 'deferred')
          return deferred === undefined
            ? { ok: true }
            : { ok: false, message: deferred.reason ?? 'Remote is still unavailable.' }
        } catch {
          return { ok: false, message: 'Memory remote is still unavailable.' }
        }
      },
      retryRestore: async (): Promise<HindsightRecoveryResult> => {
        if (!this.clusterConfigured()) return { ok: true }
        const result = await this.activateClusterIfPossible(true)
        return result.status === 'ready'
          ? { ok: true }
          : { ok: false, message: result.reason ?? 'Restore is still blocked.' }
      },
    }
  }

  private async runBackup(): Promise<HindsightRecoveryResult> {
    if (!this.clusterConfigured())
      return { ok: false, message: 'Standalone memory has no backup remote.' }
    const settings = this.workflowSettingsStore?.get().settings
    if (settings === undefined) return { ok: false, message: 'Settings are unavailable.' }
    const deps = this.clusterDeps(settings)
    if (deps === undefined) return { ok: false, message: 'No backup remote is configured.' }
    if (!this.runtimeReady) return { ok: false, message: 'Memory is not available.' }
    const result = await runHindsightBackupCycle({
      apiUrl: `http://127.0.0.1:${this.hindsightPort}`,
      clusterId: this.clusterId(),
      writerNodeId: this.localNodeId(),
      writerGeneration: 1,
      sidecar: this.sidecar,
      publisher: deps.publisher,
      historyStore: this.historyStore,
      clockStatePath: join(this.dataRoot, 'state', 'backup-clock.json'),
      log: this.log,
    })
    if (result.status === 'deferred') {
      this.diagnostics.update({
        writer: { nodeId: this.localNodeId(), generation: 1, ownershipMode: 'normal' },
        health: 'unavailable',
        unpushed: { count: Math.max(1, result.banks) },
        remoteOutage: { since: Date.now() },
        escalationThresholdMs: settings.outage.escalationThresholdMs,
        now: Date.now(),
      })
      return { ok: true, queued: true, remoteDurable: false }
    }
    if (result.status === 'failed') {
      return { ok: false, message: 'Local backup failed.' }
    }
    return { ok: true, remoteDurable: true }
  }

  private ownershipCheck(): void {
    if (!this.clusterConfigured()) return
    const cluster = this.clusterService()
    const status = cluster?.status()
    const local = status?.nodeId
    const owner =
      cluster?.currentWriter?.(MEMORY_CAPABILITY) ??
      status?.owners?.[MEMORY_CAPABILITY]?.ownerNodeId ??
      status?.leaderId
    if (local == null || owner !== local) {
      throw new Error('this node is not the active memory writer')
    }
  }

  private async initializeCluster(
    settings: HindsightSettingsV1,
    expectedRevision: number,
    proof: unknown,
  ): Promise<BootstrapResult> {
    void expectedRevision
    void proof
    if (!this.clusterConfigured()) {
      return {
        status: 'blocked',
        code: 'bootstrap-forbidden',
        reason: 'Cluster memory is not configured.',
        created: false,
        restored: false,
      }
    }
    const deps = this.clusterDeps(settings)
    if (deps === undefined) {
      return {
        status: 'blocked',
        code: 'remote-unavailable',
        reason: 'No backup remote is configured.',
        created: false,
        restored: false,
      }
    }
    const runtimeDirectory = await this.ensureRuntimeDirectory()
    this.activationAdapter = new HostHindsightActivationRuntime({
      rootDir: this.dataRoot,
      stateDir: join(this.dataRoot, 'state'),
      port: this.hindsightPort,
      runtimeDirectory,
      ...(this.config.processCommand === undefined
        ? {}
        : { processCommand: this.config.processCommand }),
      ...(this.config.processArgs === undefined ? {} : { processArgs: this.config.processArgs }),
    })
    const bootstrap = new HindsightBootstrapService({
      clusterId: this.clusterId(),
      nodeId: this.localNodeId(),
      writerGeneration: 1,
      stateDir: join(this.dataRoot, 'state'),
      mirror: deps.mirror,
      runtime: this.activationAdapter,
      sidecar: this.sidecar,
      publisher: deps.publisher,
      webhookApi: deps.webhookApi,
      ownership: () => this.ownershipCheck(),
      authorized: () => true,
      trigger: 'owner-explicit',
      historyStore: this.historyStore,
      requiredReadiness: async () => {
        const llm = await this.credentialStore.status('llm')
        const git = await this.credentialStore.status('git')
        return {
          llm: llm.configured,
          git: git.configured,
          repository: true,
          runtime: true,
        }
      },
      log: this.log,
    })
    const result = await bootstrap.bootstrap()
    if (result.activation !== undefined) {
      this.activationResult = result.activation
      this.runtimeReady = result.status === 'ready'
      this.repositoryReady = result.status === 'ready'
    }
    return result
  }

  private async activateClusterIfPossible(force = false): Promise<ActivationResult> {
    const settings = this.workflowSettingsStore?.get().settings
    if (settings === undefined || !this.clusterConfigured()) {
      return {
        status: 'blocked',
        code: 'snapshot-missing',
        reason: 'Cluster memory is not initialized.',
        quarantinedLocalGenerations: [],
        historyEntries: 0,
        webhooks: [],
      }
    }
    const deps = this.clusterDeps(settings)
    if (deps === undefined) {
      return {
        status: 'blocked',
        code: 'snapshot-missing',
        reason:
          'No published memory generation exists; explicit owner-authorized initialization is required.',
        quarantinedLocalGenerations: [],
        historyEntries: 0,
        webhooks: [],
      }
    }
    try {
      this.ownershipCheck()
    } catch {
      return {
        status: 'blocked',
        code: 'ownership-lost',
        reason: 'this node is not the active memory writer',
        quarantinedLocalGenerations: [],
        historyEntries: 0,
        webhooks: [],
      }
    }
    if (!force && this.activationResult?.status === 'ready') return this.activationResult
    const runtimeDirectory = await this.ensureRuntimeDirectory()
    this.activationAdapter = new HostHindsightActivationRuntime({
      rootDir: this.dataRoot,
      stateDir: join(this.dataRoot, 'state'),
      port: this.hindsightPort,
      runtimeDirectory,
      ...(this.config.processCommand === undefined
        ? {}
        : { processCommand: this.config.processCommand }),
      ...(this.config.processArgs === undefined ? {} : { processArgs: this.config.processArgs }),
    })
    const service = new HindsightActivationService({
      clusterId: this.clusterId(),
      nodeId: this.localNodeId(),
      writerGeneration: 1,
      stateDir: join(this.dataRoot, 'state'),
      mirror: deps.mirror,
      runtime: this.activationAdapter,
      sidecar: this.sidecar,
      publisher: deps.publisher,
      webhookApi: deps.webhookApi,
      ownership: () => this.ownershipCheck(),
      requiredReadiness: async () => {
        const llm = await this.credentialStore.status('llm')
        const git = await this.credentialStore.status('git')
        return {
          llm: llm.configured,
          git: git.configured,
          repository: true,
          runtime: true,
        }
      },
      historyStore: this.historyStore,
      log: this.log,
    })
    const result = await service.activate()
    this.activationResult = result
    this.runtimeReady = result.status === 'ready'
    this.repositoryReady = result.status === 'ready'
    return result
  }

  private startBackupTimer(settings: HindsightSettingsV1): void {
    if (this.backupTimer !== undefined) {
      clearInterval(this.backupTimer)
      this.backupTimer = undefined
    }
    if (!this.clusterConfigured()) return
    const intervalMs = this.config.backupIntervalMs ?? settings.backup.scheduleMinutes * 60_000
    if (intervalMs <= 0) return
    this.backupTimer = setInterval(() => {
      void this.runBackup()
    }, intervalMs)
    this.backupTimer.unref?.()
  }

  /** Start the gateway, write effective config, and create workflow/routes. */
  async prepare(): Promise<{ gatewayUrl: string; effectiveConfigPath: string }> {
    mkdirSync(join(this.dataRoot, 'state'), { recursive: true })
    const callbacks = this.gatewayCallbacks()
    this.gateway = new LoopbackMemoryGateway({ port: this.gatewayPort, ...callbacks })
    this.gatewayCore = new MemoryGateway(callbacks)
    try {
      this.gatewayUrlValue = await this.gateway.start()
    } catch (error) {
      this.gatewayUrlValue = `http://127.0.0.1:${this.gatewayPort}`
      this.log(
        `hindsight gateway could not bind loopback port ${this.gatewayPort}: ${error instanceof Error ? error.message : 'bind error'}`,
      )
    }
    this.effectiveConfigPathValue = effectiveConfigPath(this.dataRoot)
    writeEffectiveHindsightConfig({
      gatewayUrl: this.gatewayUrlValue,
      outputPath: this.effectiveConfigPathValue,
    })

    const cluster = this.clusterService()
    const clusterConfigured = this.clusterConfigured()
    const settingsStore = new HindsightSettingsStore({
      statePath: join(this.dataRoot, 'settings.json'),
      ...(clusterConfigured && cluster !== undefined
        ? {
            cluster: cluster as unknown as HindsightClusterSettingsPort,
            ownerCheck: (input) => input.proof !== undefined && input.proof !== null,
          }
        : {}),
    })
    this.workflowSettingsStore = settingsStore
    const secrets = this.ctx.get('remoteAgentsSecrets') as SecretsServiceLike | undefined
    const clusterSettings =
      clusterConfigured && cluster !== undefined && secrets !== undefined
        ? new HindsightClusterSettings({
            cluster: cluster as unknown as HindsightClusterServicePort,
            secrets,
            secretValues: createDshSecretValueReader(() => this.ctx.get('credentials') as never),
            runtimeReady: () => this.runtimeReady,
            repositoryReady: async () => ({ ok: this.repositoryReady }),
          })
        : undefined
    const ownerApprovals = this.ctx.get('remoteAgentsOwnerApprovals') as
      | OwnerApprovalsLike
      | undefined
    const authority: HindsightAuthority = {
      standalone: !clusterConfigured,
      isOwner: () => {
        if (!clusterConfigured) return true
        try {
          return cluster?.status().role !== 'worker'
        } catch {
          return false
        }
      },
    }
    const workflow = new HindsightSettingsWorkflow({
      authority,
      targetNodeId: this.localNodeId(),
      clusterId: this.clusterId(),
      settingsStore,
      ...(clusterSettings === undefined ? {} : { clusterSettings }),
      credentials: this.credentialStore,
      ...(ownerApprovals === undefined ? {} : { ownerApprovals }),
      statusSource: this.statusSource(),
      ...(clusterConfigured
        ? {
            initializeMemory: async (input) =>
              await this.initializeCluster(input.settings, input.expectedRevision, input.proof),
            webhookRefs: async (): Promise<readonly HindsightWebhookReference[]> => [],
          }
        : {}),
      log: this.log,
    })
    this.workflowValue = workflow
    registerHindsightSettingsRoutes(this.ctx, workflow, { log: this.log })

    if (
      clusterConfigured &&
      cluster?.registerPeerRpc !== undefined &&
      this.gatewayCore !== undefined
    ) {
      const core = this.gatewayCore
      this.disposers.push(
        cluster.registerPeerRpc(GATEWAY_RPC_METHOD, registerGatewayRpcHandler(core)),
      )
    }

    if (this.config.autoStartRuntime !== false) {
      if (!clusterConfigured) {
        void this.startStandaloneRuntime()
      } else {
        const settings = settingsStore.get()
        if (settings.initialized) {
          this.startBackupTimer(settings.settings)
          void this.activateClusterIfPossible().catch((error) => {
            this.log(
              `hindsight cluster activation failed: ${error instanceof Error ? error.message : 'unknown error'}`,
            )
          })
        }
      }
    }
    return {
      gatewayUrl: this.gatewayUrlValue,
      effectiveConfigPath: this.effectiveConfigPathValue,
    }
  }

  private async startStandaloneRuntime(): Promise<void> {
    try {
      const runtimeDirectory = await this.ensureRuntimeDirectory()
      this.supervisor = new HindsightSupervisor({
        rootDir: this.dataRoot,
        mode: 'standalone',
        port: this.hindsightPort,
        runtimeDirectory,
        healthIntervalMs: 30_000,
        ...(this.config.processCommand === undefined
          ? {}
          : { processCommand: this.config.processCommand }),
        ...(this.config.processArgs === undefined ? {} : { processArgs: this.config.processArgs }),
      })
      const status = await this.supervisor.start()
      this.runtimeReady = status.state === 'ready'
      if (!this.runtimeReady) {
        this.log(`hindsight standalone start is ${status.state}: ${status.reason ?? 'not ready'}`)
      }
    } catch (error) {
      this.runtimeReady = false
      this.log(
        `hindsight standalone runtime could not start: ${error instanceof Error ? error.message : 'unknown error'}`,
      )
    }
  }

  /** Stop owned timers, processes, gateway and RPC registration; data is preserved. */
  async dispose(): Promise<void> {
    if (this.backupTimer !== undefined) {
      clearInterval(this.backupTimer)
      this.backupTimer = undefined
    }
    for (const dispose of this.disposers.splice(0)) {
      try {
        dispose()
      } catch {
        // Disposal is best effort.
      }
    }
    await this.supervisor?.stop()
    this.supervisor = undefined
    await this.activationAdapter?.close()
    this.activationAdapter = undefined
    await this.gateway?.stop()
    this.gateway = undefined
    this.runtimeReady = false
  }
}

export function newController(
  ctx: HindsightHostContextLike,
  config: HindsightHostConfig = {},
): HindsightHostController {
  return new HindsightHostController(
    ctx as HindsightHostContextLike & { get(name: string): unknown },
    config,
  )
}
