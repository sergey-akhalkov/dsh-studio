/** Host composition: effective config, managed runtime, gateway, workflow and routes. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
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
  HINDSIGHT_SECRET_IDS,
  type HindsightClusterServicePort,
  HindsightClusterSettings,
  type HindsightSecretProvisionerPort,
  type HindsightWebhookReference,
  type LocalGitAccess,
} from './cluster-settings.js'
import { createHttpDocumentMergeApi } from './conflict-merge.js'
import {
  createDshHindsightCredentialStore,
  createDshWebhookRecordStore,
  type DshHindsightCredentialsLike,
  HINDSIGHT_DEEPSEEK_CREDENTIAL_REF,
  HINDSIGHT_GIT_CREDENTIAL_RECORD,
  HINDSIGHT_LLM_CREDENTIAL_REF,
  isDeepSeekProvider,
  readDshCredentialReference,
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
import {
  findGhExecutable,
  ghCliTokenForHost,
  githubCliExecutableFromPatch,
  onedevCliTokenForRemote,
} from './git-auth-discovery.js'
import { createGitCredentialEnv } from './git-credentials.js'
import { RuntimeError, RuntimeManager } from './runtime-manager.js'
import {
  type HindsightHostContextLike,
  registerHindsightSettingsRoutesWhenAvailable,
} from './settings-routes.js'
import { DEFAULT_HINDSIGHT_SETTINGS } from './settings-rules.js'
import {
  type HindsightClusterSettingsPort,
  HindsightSettingsStore,
  type HindsightSettingsV1,
} from './settings-schema.js'
import {
  type HindsightAuthority,
  type HindsightOwnerApprovalPort,
  type HindsightPageState,
  type HindsightRecoveryResult,
  HindsightSettingsWorkflow,
  type HindsightStatusSource,
  type HindsightStatusSourceSnapshot,
} from './settings-workflow.js'
import {
  detachStandaloneStore,
  HindsightSupervisor,
  type HindsightSupervisorStatus,
} from './supervisor.js'
import {
  deliverySensitiveValues,
  normalizeHttpConfig,
  type ProtectedWebhookDelivery,
  WebhookDeliverySidecar,
} from './webhook-delivery-sidecar.js'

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
  readonly maintenanceIntervalMs?: number
  readonly onDiagnosticEvent?: (event: import('./diagnostics.js').HindsightDiagnosticEvent) => void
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
  setCapabilityDurableReady?(capability: string, ready: boolean): void
}

interface SecretsServiceLike extends HindsightSecretProvisionerPort {}

type OwnerApprovalsLike = HindsightOwnerApprovalPort

const GATEWAY_RPC_METHOD = 'plugin.hindsight.gateway'
const READINESS_RPC_METHOD = 'plugin.hindsight.readiness'
const MEMORY_CAPABILITY = 'memory-writer'

interface WriterReadiness {
  readonly nodeId: string
  readonly generation: number
  readonly ready: boolean
  readonly health: string
  readonly state: HindsightPageState
  readonly stateReason?: string
  readonly runtimeVersion?: string
}

interface SettingsTransition {
  readonly changed: boolean
  readonly deferred: boolean
  readonly paused: boolean
  readonly token?: symbol
}

function isMutatingMemoryRequest(request: GatewayHttpRequest): boolean {
  const method = request.method.toUpperCase()
  if (method === 'GET' || method === 'HEAD') return false
  try {
    if (new URL(request.path, 'http://127.0.0.1').pathname.endsWith('/memories/recall')) {
      return false
    }
  } catch {
    // Unparseable paths are treated as mutations and fenced during transitions.
  }
  return true
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function defaultDataRoot(): string {
  const home =
    process.env.DSH_HOME ?? join(process.env.USERPROFILE ?? process.env.HOME ?? '.', '.dsh')
  return join(home, 'hindsight')
}

function runtimeSettingsKey(settings: HindsightSettingsV1): string {
  return JSON.stringify({
    remote: settings.remote,
    llm: settings.llm,
    enabled: settings.enabled,
  })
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
    { isDeepSeekProvider: () => isDeepSeekProvider(this.effectiveLlmProvider()) },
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
  private gatewayAdmitted = false
  private standaloneStarting = false
  private activationResult: ActivationResult | undefined
  private activationAdapter: HostHindsightActivationRuntime | undefined
  private activationServiceLast: HindsightActivationService | undefined
  private activating = false
  private lastActivatedOwnerKey: string | undefined
  private lastAppliedSettingsKey: string | undefined
  private activationSettings: HindsightSettingsV1 | undefined
  private activationSettingsKey: string | undefined
  private fallbackSettings: HindsightSettingsV1 | undefined
  private deferredSettingsKey: string | undefined
  private mutationsPaused = false
  private pendingMutations = 0
  private mutationDrainResolvers: Array<(drained: boolean) => void> = []
  private mutationGateOwner: symbol | undefined
  private transitionQueue: Promise<unknown> = Promise.resolve()
  private disposed = false
  private localGitAccessCache:
    | { readonly key: string; readonly checkedAt: number; readonly value: LocalGitAccess }
    | undefined
  private readonly gitCliTokenCache = new Map<
    string,
    { readonly expiresAt: number; readonly ghToken: string | undefined }
  >()
  private lastPublished:
    | {
        readonly commit?: string
        readonly generationId?: string
        readonly completedAt: string
      }
    | undefined
  private mirrorLastSyncedAt: number | undefined
  private outageSince: number | undefined
  private diagnosticsReport: import('./diagnostics.js').HindsightDiagnosticsReport | undefined
  private readonly webhookRefsValue: HindsightWebhookReference[] = []
  private clusterSettingsCoordinator: HindsightClusterSettings | undefined
  private readonly secretValueReader: ReturnType<typeof createDshSecretValueReader>
  private lifecycleTimer: ReturnType<typeof setInterval> | undefined
  private maintenanceTimer: ReturnType<typeof setInterval> | undefined
  private clusterMarker: { readonly clusterId?: string } | undefined
  private clusterWasObserved = false
  private runtimeManager: RuntimeManager | undefined
  private backupTimer: ReturnType<typeof setInterval> | undefined
  private backupTimerKey: string | undefined
  private durableReadyValue: boolean | undefined
  private disposers: Array<() => void> = []
  private readonly diagnostics: HindsightDiagnostics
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
    this.secretValueReader = createDshSecretValueReader(() => this.ctx.get('credentials') as never)
    const markerPath = join(this.dataRoot, 'cluster-configured.json')
    try {
      if (existsSync(markerPath)) {
        this.clusterMarker = JSON.parse(readFileSync(markerPath, 'utf8')) as {
          readonly clusterId?: string
        }
        this.clusterWasObserved = true
      }
    } catch {
      this.clusterMarker = { clusterId: 'cluster' }
      this.clusterWasObserved = true
    }
    this.diagnostics = new HindsightDiagnostics({
      emitEvent: (event) => {
        this.config.onDiagnosticEvent?.(event)
        this.log(`hindsight diagnostic event ${event.type}`)
      },
    })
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

  get diagnosticsStatus(): import('./diagnostics.js').HindsightDiagnosticsReport | undefined {
    return this.diagnosticsReport
  }

  private clusterService(): ClusterServiceLike | undefined {
    return this.ctx.get('remoteAgentsCluster') as ClusterServiceLike | undefined
  }

  private clusterConfigured(): boolean {
    try {
      const status = this.clusterService()?.status()
      if (status?.configured === true) {
        if (!this.clusterWasObserved || this.clusterMarker === undefined) {
          this.clusterWasObserved = true
          this.clusterMarker = {
            ...(status.clusterId == null ? {} : { clusterId: status.clusterId }),
          }
          try {
            mkdirSync(this.dataRoot, { recursive: true })
            writeFileSync(
              join(this.dataRoot, 'cluster-configured.json'),
              JSON.stringify({ schemaVersion: 1, ...this.clusterMarker }, null, 2),
              'utf8',
            )
          } catch {
            // A local marker write failure keeps the in-memory cluster policy until restart.
          }
        }
        return true
      }
    } catch {
      // Fall through to the persisted cluster observation.
    }
    return this.clusterWasObserved || this.clusterMarker !== undefined
  }

  private syncCapabilityDurableReady(ready: boolean): void {
    if (this.durableReadyValue === ready) return
    this.durableReadyValue = ready
    this.clusterService()?.setCapabilityDurableReady?.(MEMORY_CAPABILITY, ready)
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
      const status = cluster?.status()
      if (status?.configured === true && status.clusterId != null) return status.clusterId
    } catch {
      // Use the persisted cluster identity.
    }
    return this.clusterMarker?.clusterId ?? 'cluster'
  }

  private async ensureRuntimeDirectory(
    mode: 'standalone' | 'cluster',
    settingsOverride?: HindsightSettingsV1,
  ): Promise<string> {
    let manager = this.runtimeManager
    if (manager === undefined) {
      manager = new RuntimeManager({ rootDir: this.runtimeRoot })
      this.runtimeManager = manager
    }
    const verificationEnv = await this.runtimeEnvironment(settingsOverride)
    const current = manager.currentGeneration()
    const emergency =
      this.clusterService()?.status().owners?.[MEMORY_CAPABILITY]?.mode === 'emergency'
    let targetId: string
    if (emergency && current !== null) {
      await manager.verifyGeneration(current)
      targetId = current
    } else if (current === null) {
      targetId = (await manager.stageCandidate(undefined, { env: verificationEnv })).id
    } else {
      try {
        targetId = (await manager.stageCandidate(undefined, { env: verificationEnv })).id
      } catch (error) {
        if (
          error instanceof RuntimeError &&
          (error.code === 'catalog-unavailable' ||
            error.code === 'uv-unavailable' ||
            error.code === 'no-compatible-release')
        ) {
          await manager.verifyGeneration(current)
          targetId = current
        } else {
          throw error
        }
      }
    }
    const dataDir =
      mode === 'standalone'
        ? join(this.dataRoot, 'standalone', 'data')
        : join(this.dataRoot, 'state', 'cluster-runtime-data')
    mkdirSync(this.dataRoot, { recursive: true })
    const activation = await manager.activateGeneration(targetId, {
      dataDir,
      mayMigrateSchema: current !== null && current !== targetId,
    })
    this.lastRuntimeBackupId = activation.backup?.backupId
    return join(this.runtimeRoot, 'runtimes', targetId)
  }

  private lastRuntimeBackupId: string | undefined

  private gatewayOwnership(): GatewayOwnership | null {
    if (!this.clusterConfigured()) {
      return this.runtimeReady && this.gatewayAdmitted
        ? { writerNodeId: this.localNodeId(), generation: 1, localIsWriter: true }
        : null
    }
    const cluster = this.clusterService()
    if (cluster === undefined) return null
    try {
      const status = cluster.status()
      const owner = this.currentOwner()
      if (owner === null) return null
      const localIsWriter = owner.nodeId === status.nodeId
      if (
        localIsWriter &&
        (!this.gatewayAdmitted ||
          this.lastActivatedOwnerKey !== `${owner.nodeId}:${owner.generation}`)
      ) {
        return null
      }
      return {
        writerNodeId: owner.nodeId,
        generation: owner.generation,
        localIsWriter,
      }
    } catch {
      // Ownership lookup errors are treated as no current owner.
    }
    return null
  }

  private gatewayCallbacks() {
    return {
      resolveOwnership: () => this.gatewayOwnership(),
      forwardLocal: (request: GatewayHttpRequest) => this.forwardLocalRequest(request),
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

  private async forwardLocalRequest(request: GatewayHttpRequest): Promise<GatewayHttpResponse> {
    const mutating = isMutatingMemoryRequest(request)
    if (mutating && this.mutationsPaused) {
      return {
        status: 503,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
        },
        body: new TextEncoder().encode(
          JSON.stringify({
            ok: false,
            error: {
              code: 'memory-reconfiguring',
              message: 'memory is temporarily read-only while settings are applied',
            },
          }),
        ),
      }
    }
    if (mutating) this.pendingMutations += 1
    try {
      return await createLoopbackForwarder(`http://127.0.0.1:${this.hindsightPort}`)(request)
    } finally {
      if (mutating) {
        this.pendingMutations = Math.max(0, this.pendingMutations - 1)
        if (this.pendingMutations === 0) {
          for (const resolve of this.mutationDrainResolvers.splice(0)) resolve(true)
        }
      }
    }
  }

  private async pauseGatewayMutations(): Promise<{ token: symbol; drained: boolean }> {
    const token = Symbol('mutation-gate')
    this.mutationsPaused = true
    this.mutationGateOwner = token
    if (this.pendingMutations === 0) return { token, drained: true }
    const drained = await new Promise<boolean>((resolve) => {
      let settled = false
      const finish = (drained: boolean): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        const index = this.mutationDrainResolvers.indexOf(finish)
        if (index >= 0) this.mutationDrainResolvers.splice(index, 1)
        resolve(drained)
      }
      const timer = setTimeout(() => finish(false), 120_000)
      timer.unref?.()
      this.mutationDrainResolvers.push(finish)
    })
    return { token, drained }
  }

  private resumeGatewayMutations(token?: symbol): void {
    if (token !== undefined && this.mutationGateOwner !== token) return
    this.mutationsPaused = false
    this.mutationGateOwner = undefined
    for (const resolve of this.mutationDrainResolvers.splice(0)) resolve(true)
  }

  private async withTransition<T>(task: () => Promise<T>): Promise<T | undefined> {
    if (this.disposed) return undefined
    const run = this.transitionQueue.then(
      async () => {
        if (this.disposed) return undefined
        return await task()
      },
      async () => {
        if (this.disposed) return undefined
        return await task()
      },
    )
    this.transitionQueue = run.then(
      () => undefined,
      () => undefined,
    )
    return await run
  }

  private effectiveLlmProvider(): string {
    return (
      this.workflowSettingsStore?.get().settings.llm.provider ??
      this.activationSettings?.llm.provider ??
      DEFAULT_HINDSIGHT_SETTINGS.llm.provider
    )
  }

  private async readDeliveredLlmKey(): Promise<{
    readonly present: boolean
    readonly value?: string
  }> {
    try {
      const delivered = await this.secretValueReader.readSecret(HINDSIGHT_SECRET_IDS.llmApiKey)
      if (typeof delivered !== 'string') return { present: false }
      return delivered === '' ? { present: true } : { present: true, value: delivered }
    } catch {
      return { present: true }
    }
  }

  private async resolveLocalLlmCredential(
    settings?: HindsightSettingsV1,
  ): Promise<{ readonly value?: string; readonly source: 'local' | 'dsh-deepseek' }> {
    const credentials = this.credentialsService()
    const own = await readDshCredentialReference(credentials, HINDSIGHT_LLM_CREDENTIAL_REF)
    if (own.present) {
      return own.unreadable === true || own.value === undefined
        ? { source: 'local' }
        : { value: own.value, source: 'local' }
    }
    const provider = settings?.llm.provider ?? this.effectiveLlmProvider()
    if (!isDeepSeekProvider(provider)) return { source: 'local' }
    const shared = await readDshCredentialReference(credentials, HINDSIGHT_DEEPSEEK_CREDENTIAL_REF)
    return shared.value === undefined
      ? { source: 'dsh-deepseek' }
      : { value: shared.value, source: 'dsh-deepseek' }
  }

  /** Shared LLM precedence: delivered cluster secret, dedicated key, then eligible DSH DeepSeek key. */
  private async resolveLlmCredential(settings?: HindsightSettingsV1): Promise<string | undefined> {
    if (this.clusterConfigured()) {
      const delivered = await this.readDeliveredLlmKey()
      if (delivered.present) return delivered.value
    }
    return (await this.resolveLocalLlmCredential(settings)).value
  }

  private async resolveGitCredential(
    remoteUrl?: string,
  ): Promise<{ readonly value?: string; readonly unreadable?: boolean }> {
    try {
      const delivered = await this.secretValueReader.readSecret(HINDSIGHT_SECRET_IDS.gitAccessToken)
      if (typeof delivered === 'string') {
        return delivered === '' ? { unreadable: true } : { value: delivered }
      }
    } catch {
      return { unreadable: true }
    }
    try {
      const record = await this.credentialsService()?.readRecord?.(HINDSIGHT_GIT_CREDENTIAL_RECORD)
      if (record !== undefined) {
        if (record.kind !== 'api-key' || typeof record.key !== 'string' || record.key === '') {
          return { unreadable: true }
        }
        return { value: record.key }
      }
    } catch {
      return { unreadable: true }
    }
    const url =
      remoteUrl ??
      this.activationSettings?.remote.url ??
      this.workflowSettingsStore?.get().settings.remote.url
    if (url == null) return {}
    const discovered = await this.discoverGitCliToken(url)
    if (discovered.unreadable === true) return { unreadable: true }
    return discovered.token === undefined ? {} : { value: discovered.token }
  }

  private profileDirectory(): string | undefined {
    try {
      const profile = this.ctx.get('profileContext') as { readonly dir?: unknown } | undefined
      return typeof profile?.dir === 'string' && profile.dir !== '' ? profile.dir : undefined
    } catch {
      return undefined
    }
  }

  private async discoverGitCliToken(
    remoteUrl: string,
  ): Promise<{ readonly token?: string; readonly unreadable?: boolean }> {
    let remote: URL
    try {
      remote = new URL(remoteUrl)
    } catch {
      return {}
    }
    if (remote.protocol !== 'https:' && remote.protocol !== 'http:') return {}
    const key = remote.origin
    const now = Date.now()
    const cached = this.gitCliTokenCache.get(key)
    let ghToken = cached !== undefined && cached.expiresAt > now ? cached.ghToken : undefined
    if (cached === undefined || cached.expiresAt <= now) {
      const profileDir = this.profileDirectory()
      const configuredGh =
        profileDir === undefined ? undefined : githubCliExecutableFromPatch(profileDir)
      const executable = findGhExecutable(
        undefined,
        configuredGh === undefined ? {} : { executable: configuredGh },
      )
      ghToken =
        executable === undefined ? undefined : ghCliTokenForHost(remote.hostname, { executable })
      this.gitCliTokenCache.set(key, {
        expiresAt: now + (ghToken === undefined ? 15_000 : 60_000),
        ghToken,
      })
    }
    if (ghToken !== undefined) return { token: ghToken }
    // OneDev records can become unreadable between calls; re-read them instead of caching.
    return await onedevCliTokenForRemote(
      this.credentialsService(),
      remoteUrl,
      this.profileDirectory(),
    )
  }

  private async runtimeEnvironment(
    settingsOverride?: HindsightSettingsV1,
  ): Promise<NodeJS.ProcessEnv> {
    const settings =
      settingsOverride ?? this.activationSettings ?? this.workflowSettingsStore?.get().settings
    const env: NodeJS.ProcessEnv = {}
    if (settings !== undefined) {
      env.HINDSIGHT_API_LLM_PROVIDER = settings.llm.provider
      env.HINDSIGHT_API_LLM_MODEL = settings.llm.model
    }
    const llmKey = await this.resolveLlmCredential(settings)
    if (llmKey !== undefined) env.HINDSIGHT_API_LLM_API_KEY = llmKey
    return env
  }

  private async probeLocalGitAccess(
    settingsOverride?: HindsightSettingsV1,
    refresh = false,
    remoteOverride?: { readonly url: string; readonly branch: string },
  ): Promise<LocalGitAccess> {
    const settings =
      settingsOverride ?? this.activationSettings ?? this.workflowSettingsStore?.get().settings
    const url = remoteOverride?.url ?? settings?.remote.url
    const branch = remoteOverride?.branch ?? settings?.remote.branch
    if (url == null || branch == null) return { configured: false, source: 'none' }
    const git = await this.resolveGitCredential(url)
    if (git.unreadable === true) {
      this.localGitAccessCache = undefined
      return { configured: false, source: 'none' }
    }
    const key = `${url}\u0000${branch}`
    const now = Date.now()
    if (
      !refresh &&
      this.localGitAccessCache?.key === key &&
      now - this.localGitAccessCache.checkedAt < 15_000
    ) {
      return this.localGitAccessCache.value
    }
    let value: LocalGitAccess = { configured: false, source: 'none' }
    try {
      mkdirSync(join(this.dataRoot, 'state'), { recursive: true })
      const gitEnv =
        git.value === undefined
          ? {}
          : createGitCredentialEnv(join(this.dataRoot, 'state'), git.value)
      const result = await gitOutput(['ls-remote', '--heads', url, branch], {
        cwd: join(this.dataRoot, 'state'),
        timeoutMs: 10_000,
        allowFailure: true,
        env: gitEnv,
      })
      if (result.code === 0) {
        value = {
          configured: true,
          source: /^(?:ssh:\/\/|git@)/iu.test(url) ? 'ssh' : 'helper',
        }
      }
    } catch {
      value = { configured: false, source: 'none' }
    }
    this.localGitAccessCache = { key, checkedAt: now, value }
    return value
  }

  private async activationReadiness(settingsOverride?: HindsightSettingsV1): Promise<{
    readonly llm: boolean
    readonly git: boolean
    readonly repository: boolean
    readonly runtime: boolean
  }> {
    const settings =
      settingsOverride ?? this.activationSettings ?? this.workflowSettingsStore?.get().settings
    const [llm, git] = await Promise.all([
      this.resolveLlmCredential(settings),
      this.resolveGitCredential(),
    ])
    return {
      llm: llm !== undefined,
      git:
        git.unreadable !== true &&
        (git.value !== undefined ||
          (await this.probeLocalGitAccess(settingsOverride, true)).configured),
      repository: true,
      runtime: true,
    }
  }

  private async refreshDeliveredSidecars(): Promise<boolean> {
    if (!this.clusterConfigured()) return false
    const secrets = this.ctx.get('remoteAgentsSecrets') as SecretsServiceLike | undefined
    if (secrets !== undefined) {
      try {
        await secrets.syncSecrets()
      } catch {
        // Existing local secret records and sidecars remain usable when peers are offline.
      }
    }
    const descriptors = secrets?.listSecrets?.() ?? []
    let changed = false
    for (const descriptor of descriptors) {
      if (!descriptor.secretId.startsWith('hindsight-memory/webhook-')) continue
      const reference = descriptor.secretId.slice('hindsight-memory/webhook-'.length)
      let value: string | undefined
      try {
        value = await this.secretValueReader.readSecret(descriptor.secretId)
      } catch {
        value = undefined
      }
      if (value === undefined) continue
      let parsed: unknown
      try {
        parsed = JSON.parse(value) as unknown
      } catch {
        continue
      }
      if (
        !isRecord(parsed) ||
        parsed.version !== 1 ||
        parsed.deliveryRef !== reference ||
        typeof parsed.clusterId !== 'string' ||
        typeof parsed.bankId !== 'string' ||
        typeof parsed.webhookId !== 'string' ||
        typeof parsed.url !== 'string' ||
        (parsed.secret !== null && typeof parsed.secret !== 'string')
      ) {
        continue
      }
      let httpConfig: ReturnType<typeof normalizeHttpConfig>
      try {
        httpConfig = normalizeHttpConfig(parsed.httpConfig)
      } catch {
        continue
      }
      const entry: ProtectedWebhookDelivery = {
        deliveryRef: reference,
        clusterId: parsed.clusterId,
        bankId: parsed.bankId,
        webhookId: parsed.webhookId,
        url: parsed.url,
        secret: typeof parsed.secret === 'string' ? parsed.secret : null,
        httpConfig,
      }
      const current = await this.sidecar.readPayload()
      const existing = current.deliveries[reference]
      if (existing !== undefined && JSON.stringify(existing) === JSON.stringify(entry)) continue
      const values = deliverySensitiveValues(entry.url, entry.secret, httpConfig)
      await this.sidecar.update((payload) => ({
        version: 1,
        deliveries: { ...payload.deliveries, [reference]: entry },
        redactionRegistry: [...new Set([...payload.redactionRegistry, ...values])].sort(),
      }))
      changed = true
    }
    return changed
  }

  private async clusterDeps(
    settings: HindsightSettingsV1,
    expectedOwner?: { readonly nodeId: string; readonly generation: number },
  ): Promise<
    | {
        mirror: FollowerMirror
        publisher: GenerationPublisher
        webhookApi: ReturnType<typeof createHttpHindsightWebhookApi>
      }
    | undefined
  > {
    if (settings.remote.url === null || settings.remote.branch === null) return undefined
    const remote = settings.remote.url
    const branch = settings.remote.branch
    const git = await this.resolveGitCredential(remote)
    if (git.unreadable === true) return undefined
    const gitEnv = createGitCredentialEnv(join(this.dataRoot, 'state'), git.value)
    const mirror = new FollowerMirror({
      repoDir: join(this.dataRoot, 'mirror.git'),
      remote,
      branch,
      gitEnv,
    })
    const publisher = new GenerationPublisher({
      repoDir: join(this.dataRoot, 'writer.git'),
      stateDir: join(this.dataRoot, 'state'),
      remote,
      branch,
      readSentinels: async () => (await this.sidecar.readPayload()).redactionRegistry,
      assertWriter: () => this.ownershipCheck(expectedOwner),
      gitEnv,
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
      const ready = status.state === 'ready'
      if (ready !== this.runtimeReady || ready !== this.gatewayAdmitted) {
        this.runtimeReady = ready
        this.gatewayAdmitted = ready
      }
      return {
        state: ready
          ? 'standalone'
          : status.state === 'starting' || status.state === 'restarting'
            ? 'loading'
            : 'unavailable',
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
    const owner = this.currentOwner()
    const localWriter = owner !== null && owner.nodeId === this.localNodeId() && this.isOwnerNode()
    const ownerKey = owner === null ? undefined : `${owner.nodeId}:${owner.generation}`
    const settingsView = this.workflowSettingsStore?.get()
    const settings = this.activationSettings ?? settingsView?.settings
    const deps = settings === undefined ? undefined : await this.clusterDeps(settings)
    const pendingList = deps === undefined ? [] : await deps.publisher.listPendingGenerations()
    const queued = pendingList.length
    const ownerMode: 'normal' | 'emergency' =
      this.clusterService()?.status().owners?.[MEMORY_CAPABILITY]?.mode === 'emergency'
        ? 'emergency'
        : 'normal'
    const writer =
      owner === null
        ? undefined
        : { nodeId: owner.nodeId, generation: owner.generation, ownershipMode: ownerMode }
    const mirror = {
      ...(this.currentMirror?.commit === undefined || this.currentMirror?.commit === null
        ? { commit: null }
        : { commit: this.currentMirror.commit }),
      inSync: this.outageSince === undefined && this.mirrorLastSyncedAt !== undefined,
      ...(this.mirrorLastSyncedAt === undefined
        ? {}
        : { lastSyncedAt: new Date(this.mirrorLastSyncedAt).toISOString() }),
    }
    const lastGeneration =
      this.lastPublished ??
      (activation?.manifest === undefined
        ? undefined
        : {
            ...(activation.manifest.snapshot.generationId === undefined
              ? {}
              : { generationId: activation.manifest.snapshot.generationId }),
            completedAt: activation.manifest.snapshot.createdAt,
          })
    const lastComplete =
      lastGeneration === undefined
        ? undefined
        : {
            ...(lastGeneration.commit === undefined ? {} : { commit: lastGeneration.commit }),
            ...(lastGeneration.generationId === undefined
              ? {}
              : { generationId: lastGeneration.generationId }),
            completedAt: lastGeneration.completedAt,
            ageMs: Math.max(0, Date.now() - Date.parse(lastGeneration.completedAt)),
          }
    const supervisorStatus = localWriter
      ? this.activationAdapter?.supervisorInstance?.status()
      : undefined
    const health =
      supervisorStatus === undefined
        ? localWriter
          ? 'unavailable'
          : 'healthy'
        : supervisorStatus.state === 'ready'
          ? 'healthy'
          : supervisorStatus.state === 'problem'
            ? 'problem'
            : 'unavailable'
    if (this.clusterSettingsCoordinator !== undefined && owner !== null && settings !== undefined) {
      this.diagnosticsReport = this.diagnostics.update({
        writer: {
          nodeId: owner.nodeId,
          generation: owner.generation,
          ownershipMode: ownerMode,
        },
        health,
        ...(lastComplete === undefined ? {} : { lastCompleteRemoteGeneration: lastComplete }),
        mirror: {
          ...(mirror.commit === null ? {} : { commit: mirror.commit }),
          inSync: mirror.inSync,
          ...(mirror.lastSyncedAt === undefined ? {} : { lastSyncedAt: mirror.lastSyncedAt }),
        },
        unpushed: {
          count: queued,
          queuedGenerationIds: pendingList.map((entry) => entry.manifest.snapshot.generationId),
        },
        ...(this.outageSince === undefined ? {} : { remoteOutage: { since: this.outageSince } }),
        escalationThresholdMs: settings.outage.escalationThresholdMs,
        ...(this.activationResult?.mergeOutcomes?.length
          ? {
              mergeOutcome: {
                status: this.activationResult.mergeOutcomes[0]?.status ?? 'none',
                ...(this.activationResult.mergeOutcomes[0]?.error === undefined
                  ? {}
                  : { error: this.activationResult.mergeOutcomes[0].error }),
              },
            }
          : {}),
        now: Date.now(),
      })
    }
    if (this.outageSince !== undefined) {
      return {
        state: 'outage',
        ready: false,
        health: 'unavailable',
        stateReason: 'Backup delayed: the memory remote is unavailable.',
        ...(writer === undefined ? {} : { writer }),
        ...(lastComplete === undefined ? {} : { lastCompleteRemoteGeneration: lastComplete }),
        mirror,
        unpushedCount: queued,
        queuedGenerationIds: pendingList.map((entry) => entry.manifest.snapshot.generationId),
      }
    }
    if (activation === undefined) {
      if (!localWriter && owner !== null) {
        const readiness =
          settings?.enabled === false ? undefined : await this.refreshWriterReadiness(owner)
        if (readiness?.ready === true) {
          return {
            state: 'ready',
            ready: true,
            health:
              readiness.health === 'healthy' ||
              readiness.health === 'starting' ||
              readiness.health === 'problem' ||
              readiness.health === 'unavailable'
                ? readiness.health
                : 'unavailable',
            ...(readiness.runtimeVersion === undefined
              ? {}
              : { runtimeVersion: readiness.runtimeVersion, apiVersion: readiness.runtimeVersion }),
            ...(writer === undefined ? {} : { writer }),
            ...(lastComplete === undefined ? {} : { lastCompleteRemoteGeneration: lastComplete }),
            mirror,
            unpushedCount: queued,
            ...(queued > 0
              ? {
                  queuedGenerationIds: pendingList.map(
                    (entry) => entry.manifest.snapshot.generationId,
                  ),
                }
              : {}),
          }
        }
        if (readiness !== undefined) {
          const state: HindsightPageState =
            readiness.state === 'first-run'
              ? 'first-run'
              : readiness.state === 'restore-blocked'
                ? 'restore-blocked'
                : readiness.state === 'outage'
                  ? 'outage'
                  : readiness.state === 'loading'
                    ? 'loading'
                    : 'unavailable'
          return {
            state,
            ready: false,
            health:
              readiness.health === 'healthy' ||
              readiness.health === 'starting' ||
              readiness.health === 'problem' ||
              readiness.health === 'unavailable'
                ? readiness.health
                : 'unavailable',
            stateReason: readiness.stateReason ?? 'Remote memory writer is not ready.',
            ...(writer === undefined ? {} : { writer }),
            ...(lastComplete === undefined ? {} : { lastCompleteRemoteGeneration: lastComplete }),
            mirror,
            unpushedCount: queued,
          }
        }
        return {
          state: 'loading',
          ready: false,
          health: 'starting',
          stateReason:
            settings?.enabled === false
              ? 'Hindsight memory is disabled.'
              : 'Waiting for the active memory writer to confirm readiness.',
          ...(writer === undefined ? {} : { writer }),
        }
      }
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
        ...(writer === undefined ? {} : { writer }),
      }
    }
    if (
      localWriter &&
      (health !== 'healthy' || ownerKey === undefined || this.lastActivatedOwnerKey !== ownerKey)
    ) {
      return {
        state: 'unavailable',
        ready: false,
        health,
        stateReason: 'Local Hindsight health verification has not passed.',
        ...(writer === undefined ? {} : { writer }),
        ...(lastComplete === undefined ? {} : { lastCompleteRemoteGeneration: lastComplete }),
        mirror,
        unpushedCount: queued,
      }
    }
    return {
      state: 'ready',
      ready: true,
      health,
      ...(this.activationAdapter?.version === undefined
        ? {}
        : {
            runtimeVersion: this.activationAdapter.version,
            apiVersion: this.activationAdapter.version,
          }),
      ...(writer === undefined ? {} : { writer }),
      ...(lastComplete === undefined ? {} : { lastCompleteRemoteGeneration: lastComplete }),
      mirror,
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
      ...(queued > 0
        ? {
            queuedGenerationIds: pendingList.map((entry) => entry.manifest.snapshot.generationId),
          }
        : {}),
    }
  }

  private workflowSettingsStore: HindsightSettingsStore | undefined

  private statusSource(): HindsightStatusSource {
    return {
      status: () => this.statusSnapshot(),
      verifyRepository: async (input) => {
        try {
          mkdirSync(join(this.dataRoot, 'state'), { recursive: true })
          const git = await this.resolveGitCredential(input.url)
          if (git.unreadable === true) {
            return {
              ok: false,
              reason: 'The Git credential could not be read. Replace it in Settings and try again.',
            }
          }
          const gitEnv = createGitCredentialEnv(join(this.dataRoot, 'state'), git.value)
          const result = await gitOutput(['ls-remote', '--heads', input.url, input.branch], {
            cwd: join(this.dataRoot, 'state'),
            timeoutMs: 10_000,
            allowFailure: true,
            env: gitEnv,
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
        const result = await this.withTransition(async () => await this.runBackup())
        return result ?? { ok: false, message: 'Host is stopping.' }
      },
      checkRemote: async (): Promise<HindsightRecoveryResult> => {
        const result = await this.withTransition(async () => {
          if (!this.clusterConfigured()) return { ok: true }
          const settings = this.activationSettings ?? this.workflowSettingsStore?.get().settings
          if (settings === undefined) return { ok: false, message: 'Settings are unavailable.' }
          const owner = this.currentOwner()
          const expectedOwner =
            owner !== null && owner.nodeId === this.localNodeId() ? owner : undefined
          const deps = await this.clusterDeps(settings, expectedOwner)
          if (deps === undefined) return { ok: false, message: 'No backup remote is configured.' }
          try {
            const synced = await deps.mirror.sync()
            this.mirrorLastSyncedAt = Date.now()
            if (synced.manifest !== undefined) this.setWebhookRefs(synced.manifest)
            if (this.activationResult?.status !== 'ready') {
              const activated = await this.activateClusterIfPossible(true)
              if (activated.status !== 'ready') {
                return { ok: false, message: activated.reason ?? 'Restore is still blocked.' }
              }
            }
            const currentOwner = this.currentOwner()
            const localWriter =
              currentOwner !== null &&
              currentOwner.nodeId === this.localNodeId() &&
              this.isOwnerNode()
            let pending: Awaited<ReturnType<typeof deps.publisher.retryPending>> = []
            if (localWriter) {
              let readyOwner: { readonly nodeId: string; readonly generation: number }
              try {
                readyOwner = this.requireReadyWriter()
              } catch {
                return {
                  ok: false,
                  message: 'Memory writer activation is not ready for the current generation.',
                }
              }
              const publishDeps =
                expectedOwner !== undefined &&
                expectedOwner.nodeId === readyOwner.nodeId &&
                expectedOwner.generation === readyOwner.generation
                  ? deps
                  : await this.clusterDeps(settings, readyOwner)
              if (publishDeps === undefined) {
                return { ok: false, message: 'No backup remote is configured.' }
              }
              pending = await publishDeps.publisher.retryPending()
            }
            const deferred = pending.find((entry) => entry.status === 'deferred')
            if (deferred !== undefined) {
              return { ok: false, message: deferred.reason ?? 'Remote is still unavailable.' }
            }
            const published = pending.find((entry) => entry.status === 'published')
            if (published !== undefined) {
              this.outageSince = undefined
              this.lastPublished = {
                ...(published.commit === undefined ? {} : { commit: published.commit }),
                ...(published.generationId === undefined
                  ? {}
                  : { generationId: published.generationId }),
                completedAt: new Date().toISOString(),
              }
              await this.publishManifestWebhookSidecars(published.manifest)
            } else if (this.mirrorLastSyncedAt !== undefined) {
              this.outageSince = undefined
            }
            return { ok: true }
          } catch {
            return { ok: false, message: 'Memory remote is still unavailable.' }
          }
        })
        return result ?? { ok: false, message: 'Host is stopping.' }
      },
      retryRestore: async (): Promise<HindsightRecoveryResult> => {
        if (!this.clusterConfigured()) return { ok: true }
        const result = await this.withTransition(async () => this.activateClusterIfPossible(true))
        if (result === undefined) return { ok: false, message: 'Host is stopping.' }
        return result.status === 'ready'
          ? { ok: true }
          : { ok: false, message: result.reason ?? 'Restore is still blocked.' }
      },
    }
  }

  private async runBackup(
    settingsOverride?: HindsightSettingsV1,
  ): Promise<HindsightRecoveryResult> {
    if (this.disposed) return { ok: false, message: 'Host is stopping.' }
    if (!this.clusterConfigured())
      return { ok: false, message: 'Standalone memory has no backup remote.' }
    const settings =
      settingsOverride ?? this.activationSettings ?? this.workflowSettingsStore?.get().settings
    if (settings === undefined) return { ok: false, message: 'Settings are unavailable.' }
    if (!settings.enabled) return { ok: false, message: 'Hindsight memory is disabled.' }
    let expectedOwner: { readonly nodeId: string; readonly generation: number }
    try {
      expectedOwner = this.requireReadyWriter()
    } catch {
      return {
        ok: false,
        message: 'Memory ownership changed; publication was stopped.',
      }
    }
    const deps = await this.clusterDeps(settings, expectedOwner)
    if (deps === undefined) return { ok: false, message: 'No backup remote is configured.' }
    try {
      this.ownershipCheck(expectedOwner)
    } catch {
      return { ok: false, message: 'Memory ownership changed; publication was stopped.' }
    }
    this.currentMirror = deps.mirror
    const result = await runHindsightBackupCycle({
      apiUrl: `http://127.0.0.1:${this.hindsightPort}`,
      clusterId: this.clusterId(),
      writerNodeId: this.localNodeId(),
      writerGeneration: expectedOwner.generation,
      sidecar: this.sidecar,
      publisher: deps.publisher,
      historyStore: this.historyStore,
      clockStatePath: join(this.dataRoot, 'state', 'backup-clock.json'),
      log: this.log,
    })
    if (result.status === 'deferred') {
      this.outageSince ??= Date.now()
      this.diagnosticsReport = this.diagnostics.update({
        writer: {
          nodeId: expectedOwner.nodeId,
          generation: expectedOwner.generation,
          ownershipMode: 'normal',
        },
        health: 'unavailable',
        unpushed: { count: Math.max(1, result.banks) },
        remoteOutage: { since: this.outageSince },
        escalationThresholdMs: settings.outage.escalationThresholdMs,
        ...(this.lastPublished === undefined
          ? {}
          : { lastCompleteRemoteGeneration: this.lastPublished }),
        mirror: {
          inSync: false,
          ...(this.mirrorLastSyncedAt === undefined
            ? {}
            : { lastSyncedAt: this.mirrorLastSyncedAt }),
        },
        now: Date.now(),
      })
      return { ok: true, queued: true, remoteDurable: false }
    }
    if (result.status === 'failed') {
      return { ok: false, message: 'Local backup failed.' }
    }
    this.outageSince = undefined
    this.mirrorLastSyncedAt = Date.now()
    this.lastPublished = {
      ...(result.publish?.commit === undefined ? {} : { commit: result.publish.commit }),
      ...(result.manifest === undefined
        ? {}
        : { generationId: result.manifest.snapshot.generationId }),
      completedAt: new Date().toISOString(),
    }
    await this.publishManifestWebhookSidecars(result.manifest)
    this.diagnosticsReport = this.diagnostics.update({
      writer: {
        nodeId: expectedOwner.nodeId,
        generation: expectedOwner.generation,
        ownershipMode: 'normal',
      },
      health: 'healthy',
      unpushed: { count: 0 },
      ...(this.lastPublished === undefined
        ? {}
        : { lastCompleteRemoteGeneration: this.lastPublished }),
      mirror: { inSync: true, lastSyncedAt: this.mirrorLastSyncedAt },
      now: Date.now(),
    })
    return { ok: true, remoteDurable: true }
  }

  private currentMirror: FollowerMirror | undefined
  private confirmedWriterReadiness: WriterReadiness | undefined

  private currentOwner(): { readonly nodeId: string; readonly generation: number } | null {
    const cluster = this.clusterService()
    if (cluster === undefined) return null
    try {
      const status = cluster.status()
      if (status.owners !== undefined && Object.hasOwn(status.owners, MEMORY_CAPABILITY)) {
        const owner = status.owners[MEMORY_CAPABILITY]
        return owner?.ownerNodeId == null
          ? null
          : { nodeId: owner.ownerNodeId, generation: owner.generation }
      }
      if (cluster.currentWriter !== undefined) {
        const writer = cluster.currentWriter(MEMORY_CAPABILITY)
        return writer == null ? null : { nodeId: writer, generation: status.term ?? 0 }
      }
    } catch {
      return null
    }
    return null
  }

  private clusterMemoryServing(): boolean {
    const owner = this.currentOwner()
    if (owner === null) return false
    if (owner.nodeId === this.localNodeId() && this.isOwnerNode()) {
      return (
        this.runtimeReady &&
        this.gatewayAdmitted &&
        this.lastActivatedOwnerKey === `${owner.nodeId}:${owner.generation}`
      )
    }
    const settings = this.workflowSettingsStore?.get().settings
    const confirmed = this.confirmedWriterReadiness
    return (
      settings?.enabled !== false &&
      confirmed !== undefined &&
      confirmed.nodeId === owner.nodeId &&
      confirmed.generation === owner.generation &&
      confirmed.ready === true
    )
  }

  private requireReadyWriter(): {
    readonly nodeId: string
    readonly generation: number
  } {
    const owner = this.currentOwner()
    if (owner === null || owner.nodeId !== this.localNodeId() || !this.isOwnerNode()) {
      throw new Error('this node is not the active memory writer')
    }
    if (
      !this.runtimeReady ||
      !this.gatewayAdmitted ||
      this.activationResult?.status !== 'ready' ||
      this.lastActivatedOwnerKey !== `${owner.nodeId}:${owner.generation}`
    ) {
      throw new Error('the current writer generation is not activated and admitted')
    }
    return { nodeId: owner.nodeId, generation: owner.generation }
  }

  private writerReadinessResponse(params: unknown): WriterReadiness {
    const owner = this.currentOwner()
    const localNodeId = this.localNodeId()
    if (owner === null || owner.nodeId !== localNodeId || !this.isOwnerNode()) {
      throw Object.assign(new Error('this node is not the active memory writer'), {
        code: 'not-leader',
      })
    }
    if (
      isRecord(params) &&
      typeof params.generation === 'number' &&
      params.generation !== owner.generation
    ) {
      throw Object.assign(new Error('memory writer generation changed'), {
        code: 'ownership-changed',
      })
    }
    const ownerKey = `${owner.nodeId}:${owner.generation}`
    const supervisorStatus = this.activationAdapter?.supervisorInstance?.status()
    const health =
      supervisorStatus?.state === 'ready'
        ? 'healthy'
        : supervisorStatus?.state === 'problem'
          ? 'problem'
          : 'unavailable'
    const activation = this.activationResult
    const ready =
      activation?.status === 'ready' &&
      this.runtimeReady &&
      this.gatewayAdmitted &&
      this.lastActivatedOwnerKey === ownerKey &&
      health === 'healthy'
    const state: HindsightPageState = ready
      ? 'ready'
      : activation?.status === 'blocked'
        ? activation.code === 'snapshot-missing'
          ? 'first-run'
          : activation.code === 'required-unmet'
            ? 'unavailable'
            : 'restore-blocked'
        : activation?.status === 'ready'
          ? 'unavailable'
          : 'loading'
    return {
      nodeId: localNodeId,
      generation: owner.generation,
      ready,
      health: ready ? 'healthy' : health,
      state,
      ...(ready
        ? {}
        : {
            stateReason:
              activation?.reason ?? supervisorStatus?.reason ?? 'Memory writer is not ready.',
          }),
      ...(this.activationAdapter?.version === undefined
        ? {}
        : { runtimeVersion: this.activationAdapter.version }),
    }
  }

  private async refreshWriterReadiness(owner: {
    readonly nodeId: string
    readonly generation: number
  }): Promise<WriterReadiness | undefined> {
    const cluster = this.clusterService()
    if (cluster?.callCurrentWriter === undefined) {
      this.confirmedWriterReadiness = undefined
      return undefined
    }
    try {
      const response = await cluster.callCurrentWriter<unknown>(
        MEMORY_CAPABILITY,
        READINESS_RPC_METHOD,
        { generation: owner.generation },
        { timeoutMs: 2_000 },
      )
      if (
        !isRecord(response) ||
        response.nodeId !== owner.nodeId ||
        response.generation !== owner.generation ||
        typeof response.ready !== 'boolean' ||
        typeof response.health !== 'string' ||
        (response.state !== 'ready' &&
          response.state !== 'loading' &&
          response.state !== 'unavailable' &&
          response.state !== 'first-run' &&
          response.state !== 'outage' &&
          response.state !== 'restore-blocked' &&
          response.state !== 'standalone')
      ) {
        this.confirmedWriterReadiness = undefined
        return undefined
      }
      const readiness: WriterReadiness = {
        nodeId: owner.nodeId,
        generation: owner.generation,
        ready: response.ready === true,
        health: response.health,
        state: response.state,
        ...(typeof response.stateReason === 'string' ? { stateReason: response.stateReason } : {}),
        ...(typeof response.runtimeVersion === 'string'
          ? { runtimeVersion: response.runtimeVersion }
          : {}),
      }
      this.confirmedWriterReadiness = readiness
      return readiness
    } catch {
      this.confirmedWriterReadiness = undefined
      return undefined
    }
  }

  private async publishManifestWebhookSidecars(
    manifest: import('./export-generations.js').GenerationManifest | undefined,
  ): Promise<void> {
    if (manifest === undefined || this.clusterSettingsCoordinator === undefined) return
    const payload = await this.sidecar.readPayload()
    for (const bank of manifest.banks) {
      for (const webhook of bank.webhooks) {
        const entry = payload.deliveries[webhook.deliveryRef]
        if (entry !== undefined) {
          try {
            await this.clusterSettingsCoordinator.publishWebhookDelivery(entry)
          } catch (error) {
            this.log(
              `hindsight webhook sidecar publication failed: ${error instanceof Error ? error.message : 'secret channel unavailable'}`,
            )
          }
        }
      }
    }
    this.setWebhookRefs(manifest)
  }

  private setWebhookRefs(
    manifest: import('./export-generations.js').GenerationManifest | undefined,
  ): void {
    this.webhookRefsValue.length = 0
    if (manifest === undefined) return
    for (const bank of manifest.banks) {
      for (const webhook of bank.webhooks) {
        this.webhookRefsValue.push({
          clusterId: this.clusterId(),
          bankId: bank.bankId,
          webhookId: webhook.id,
          deliveryRef: webhook.deliveryRef,
        })
      }
    }
  }

  private ownershipCheck(expected?: {
    readonly nodeId: string
    readonly generation: number
  }): void {
    if (!this.clusterConfigured()) return
    const owner = this.currentOwner()
    if (owner === null || owner.nodeId !== this.localNodeId()) {
      throw new Error('this node is not the active memory writer')
    }
    if (
      expected !== undefined &&
      (expected.nodeId !== owner.nodeId || expected.generation !== owner.generation)
    ) {
      throw new Error('memory writer ownership generation changed')
    }
  }

  private async initializeCluster(
    settings: HindsightSettingsV1,
    expectedRevision: number,
    proof: unknown,
  ): Promise<BootstrapResult> {
    let result: BootstrapResult | undefined
    for (let attempt = 0; attempt < 3; attempt += 1) {
      result = await this.initializeClusterAttempt(settings, expectedRevision, proof)
      if (result.status === 'ready' || !this.sameWriterGenerationChanged(result)) return result
    }
    return (
      result ?? {
        status: 'blocked',
        code: 'runtime-unavailable',
        reason: 'Host is stopping.',
        created: false,
        restored: false,
      }
    )
  }

  private sameWriterGenerationChanged(result: BootstrapResult): boolean {
    if (result.status !== 'blocked') return false
    const owner = this.currentOwner()
    if (owner === null || owner.nodeId !== this.localNodeId() || !this.isOwnerNode()) return false
    return (
      result.code === 'ownership-lost' ||
      /ownership generation changed|writer generation changed/u.test(result.reason ?? '')
    )
  }

  private async initializeClusterAttempt(
    settings: HindsightSettingsV1,
    expectedRevision: number,
    proof: unknown,
  ): Promise<BootstrapResult> {
    void expectedRevision
    void proof
    if (this.disposed) {
      return {
        status: 'blocked',
        code: 'runtime-unavailable',
        reason: 'Host is stopping.',
        created: false,
        restored: false,
      }
    }
    if (!this.clusterConfigured()) {
      return {
        status: 'blocked',
        code: 'bootstrap-forbidden',
        reason: 'Cluster memory is not configured.',
        created: false,
        restored: false,
      }
    }
    const owner = this.currentOwner()
    if (owner === null || owner.nodeId !== this.localNodeId() || !this.isOwnerNode()) {
      return {
        status: 'blocked',
        code: 'ownership-lost',
        reason: 'this node is not the active memory writer',
        created: false,
        restored: false,
      }
    }
    const ownerKey = `${owner.nodeId}:${owner.generation}`
    const expectedOwner = { nodeId: owner.nodeId, generation: owner.generation }
    const deps = await this.clusterDeps(settings, expectedOwner)
    if (deps === undefined) {
      return {
        status: 'blocked',
        code: 'remote-unavailable',
        reason: 'No backup remote is configured.',
        created: false,
        restored: false,
      }
    }
    await this.refreshDeliveredSidecars()
    let runtimeDirectory: string
    try {
      runtimeDirectory = await this.ensureRuntimeDirectory('cluster', settings)
    } catch (error) {
      const reason = `Hindsight runtime activation failed: ${error instanceof Error ? error.message : 'unknown error'}`
      this.log(reason)
      return {
        status: 'blocked',
        code: 'runtime-unavailable',
        reason,
        created: false,
        restored: false,
      }
    }
    await this.activationAdapter?.close()
    this.activationServiceLast = undefined
    const runtimeEnv = await this.runtimeEnvironment(settings)
    this.activationAdapter = new HostHindsightActivationRuntime({
      rootDir: this.dataRoot,
      stateDir: join(this.dataRoot, 'state'),
      port: this.hindsightPort,
      runtimeDirectory,
      env: runtimeEnv,
      onGatewayOpened: () => {
        this.gatewayAdmitted = true
      },
      onGatewayClosed: () => {
        this.gatewayAdmitted = false
      },
      ...(this.config.processCommand === undefined
        ? {}
        : { processCommand: this.config.processCommand }),
      ...(this.config.processArgs === undefined ? {} : { processArgs: this.config.processArgs }),
    })
    const bootstrap = new HindsightBootstrapService({
      clusterId: this.clusterId(),
      nodeId: this.localNodeId(),
      writerGeneration: owner.generation,
      stateDir: join(this.dataRoot, 'state'),
      mirror: deps.mirror,
      runtime: this.activationAdapter,
      sidecar: this.sidecar,
      publisher: deps.publisher,
      webhookApi: deps.webhookApi,
      ownership: () => this.ownershipCheck(expectedOwner),
      authorized: () => true,
      trigger: 'owner-explicit',
      historyStore: this.historyStore,
      mergeApi: createHttpDocumentMergeApi(`http://127.0.0.1:${this.hindsightPort}`),
      resolveCommonAncestor: async (loser, winner) =>
        await this.resolveCommonAncestor(deps.mirror, loser, winner),
      requiredReadiness: async () => await this.activationReadiness(settings),
      log: this.log,
    })
    const result = await bootstrap.bootstrap()
    this.activationServiceLast = bootstrap.latestActivationService
    if (result.activation !== undefined) {
      this.activationResult = result.activation
      this.runtimeReady = result.status === 'ready'
      this.gatewayAdmitted = result.status === 'ready'
      if (result.status === 'ready') {
        this.lastActivatedOwnerKey = ownerKey
        this.activationSettings = settings
        this.activationSettingsKey = runtimeSettingsKey(settings)
        this.lastAppliedSettingsKey = runtimeSettingsKey(settings)
      }
      this.setWebhookRefs(result.activation.manifest)
      this.noteActivatedManifest(result.activation.manifest)
      this.startBackupTimer(settings)
    }
    return result
  }

  private async initializeMemoryLocked(
    settings: HindsightSettingsV1,
    expectedRevision: number,
    proof: unknown,
  ): Promise<BootstrapResult> {
    const result = await this.withTransition(async () =>
      this.initializeCluster(settings, expectedRevision, proof),
    )
    return (
      result ?? {
        status: 'blocked',
        code: 'runtime-unavailable',
        reason: 'Host is stopping.',
        created: false,
        restored: false,
      }
    )
  }

  private async activateClusterIfPossible(
    force = false,
    settingsOverride?: HindsightSettingsV1,
  ): Promise<ActivationResult> {
    if (this.disposed) {
      return {
        status: 'blocked',
        code: 'runtime-unavailable',
        reason: 'Host is stopping.',
        quarantinedLocalGenerations: [],
        historyEntries: 0,
        webhooks: [],
      }
    }
    const settings = settingsOverride ?? this.workflowSettingsStore?.get().settings
    if (settings === undefined || !this.clusterConfigured() || !settings.enabled) {
      return {
        status: 'blocked',
        code: 'snapshot-missing',
        reason: 'Cluster memory is not initialized.',
        quarantinedLocalGenerations: [],
        historyEntries: 0,
        webhooks: [],
      }
    }
    await this.refreshDeliveredSidecars()
    const owner = this.currentOwner()
    if (owner === null || owner.nodeId !== this.localNodeId() || !this.isOwnerNode()) {
      return {
        status: 'blocked',
        code: 'ownership-lost',
        reason: 'this node is not the active memory writer',
        quarantinedLocalGenerations: [],
        historyEntries: 0,
        webhooks: [],
      }
    }
    const ownerKey = `${owner.nodeId}:${owner.generation}`
    const expectedOwner = { nodeId: owner.nodeId, generation: owner.generation }
    const deps = await this.clusterDeps(settings, expectedOwner)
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
    const settingsKey = runtimeSettingsKey(settings)
    if (
      !force &&
      this.activationResult?.status === 'ready' &&
      this.lastActivatedOwnerKey === ownerKey &&
      this.activationSettingsKey === settingsKey
    ) {
      return this.activationResult
    }
    await this.activationAdapter?.close()
    this.activationAdapter = undefined
    this.activationServiceLast = undefined
    this.lastActivatedOwnerKey = undefined
    this.activationSettings = undefined
    this.activationSettingsKey = undefined
    this.gatewayAdmitted = false
    this.runtimeReady = false
    let runtimeDirectory: string
    try {
      runtimeDirectory = await this.ensureRuntimeDirectory('cluster', settings)
    } catch (error) {
      const reason = `Hindsight runtime activation failed: ${error instanceof Error ? error.message : 'unknown error'}`
      this.log(reason)
      const blocked: ActivationResult = {
        status: 'blocked',
        code: 'runtime-unavailable',
        reason,
        quarantinedLocalGenerations: [],
        historyEntries: 0,
        webhooks: [],
      }
      this.activationResult = blocked
      return blocked
    }
    const runtimeEnv = await this.runtimeEnvironment(settings)
    this.activationAdapter = new HostHindsightActivationRuntime({
      rootDir: this.dataRoot,
      stateDir: join(this.dataRoot, 'state'),
      port: this.hindsightPort,
      runtimeDirectory,
      env: runtimeEnv,
      onGatewayOpened: () => {
        this.gatewayAdmitted = true
      },
      onGatewayClosed: () => {
        this.gatewayAdmitted = false
      },
      ...(this.config.processCommand === undefined
        ? {}
        : { processCommand: this.config.processCommand }),
      ...(this.config.processArgs === undefined ? {} : { processArgs: this.config.processArgs }),
    })
    const service = new HindsightActivationService({
      clusterId: this.clusterId(),
      nodeId: this.localNodeId(),
      writerGeneration: owner.generation,
      stateDir: join(this.dataRoot, 'state'),
      mirror: deps.mirror,
      runtime: this.activationAdapter,
      sidecar: this.sidecar,
      publisher: deps.publisher,
      webhookApi: deps.webhookApi,
      ownership: () => this.ownershipCheck(expectedOwner),
      requiredReadiness: async () => await this.activationReadiness(settings),
      historyStore: this.historyStore,
      mergeApi: createHttpDocumentMergeApi(`http://127.0.0.1:${this.hindsightPort}`),
      resolveCommonAncestor: async (loser, winner) =>
        await this.resolveCommonAncestor(deps.mirror, loser, winner),
      log: this.log,
    })
    this.activationServiceLast = service
    const result = await service.activate()
    this.activationResult = result
    this.runtimeReady = result.status === 'ready'
    this.gatewayAdmitted = result.status === 'ready'
    if (result.status === 'ready') {
      this.lastActivatedOwnerKey = ownerKey
      this.activationSettings = settings
      this.activationSettingsKey = settingsKey
      if (settingsOverride === undefined) this.lastAppliedSettingsKey = settingsKey
      this.setWebhookRefs(result.manifest)
      this.noteActivatedManifest(result.manifest)
      this.startBackupTimer(settings)
    }
    return result
  }

  private async resolveCommonAncestor(
    mirror: FollowerMirror,
    loser: { readonly manifest: import('./export-generations.js').GenerationManifest },
    winner: { readonly manifest: import('./export-generations.js').GenerationManifest },
  ): Promise<
    | {
        readonly files: ReadonlyMap<string, Uint8Array>
        readonly manifest: import('./export-generations.js').GenerationManifest
      }
    | undefined
  > {
    const winnerAncestors = new Set(winner.manifest.snapshot.ancestorIds)
    const common = loser.manifest.snapshot.ancestorIds.filter((id) => winnerAncestors.has(id))
    if (loser.manifest.snapshot.ancestorIds.includes(winner.manifest.snapshot.generationId)) {
      common.unshift(winner.manifest.snapshot.generationId)
    }
    if (winner.manifest.snapshot.ancestorIds.includes(loser.manifest.snapshot.generationId)) {
      common.unshift(loser.manifest.snapshot.generationId)
    }
    return await mirror.readCommonAncestorGeneration(common)
  }

  private noteActivatedManifest(
    manifest: import('./export-generations.js').GenerationManifest | undefined,
  ): void {
    if (manifest === undefined) return
    this.lastPublished = {
      ...(manifest.snapshot.generationId === undefined
        ? {}
        : { generationId: manifest.snapshot.generationId }),
      completedAt: manifest.snapshot.createdAt,
    }
  }

  private stopBackupTimer(): void {
    if (this.backupTimer !== undefined) {
      clearInterval(this.backupTimer)
      this.backupTimer = undefined
    }
    this.backupTimerKey = undefined
  }

  private startBackupTimer(settings: HindsightSettingsV1): void {
    if (!this.clusterConfigured() || !settings.enabled) {
      this.stopBackupTimer()
      return
    }
    const intervalMs = this.config.backupIntervalMs ?? settings.backup.scheduleMinutes * 60_000
    if (intervalMs <= 0) {
      this.stopBackupTimer()
      return
    }
    const key = `${settings.remote.url ?? ''}|${settings.remote.branch ?? ''}|${intervalMs}`
    if (this.backupTimer !== undefined && this.backupTimerKey === key) return
    this.stopBackupTimer()
    this.backupTimer = setInterval(() => {
      void this.runScheduledBackup()
    }, intervalMs)
    this.backupTimer.unref?.()
    this.backupTimerKey = key
  }

  private async runScheduledBackup(): Promise<void> {
    await this.withTransition(async () => {
      await this.runBackup()
    })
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

    const controller = this
    const dynamicCluster: HindsightClusterSettingsPort = {
      status: () => {
        const configured = controller.clusterConfigured()
        return {
          configured,
          ...(configured ? { clusterId: controller.clusterId() } : {}),
          nodeId: controller.localNodeId(),
        }
      },
      getPluginSettings: (namespace) => controller.clusterService()?.getPluginSettings(namespace),
      setPluginSettings: async (input) => {
        const service = controller.clusterService()
        if (service?.setPluginSettings === undefined) {
          throw new Error('replicated settings API is unavailable')
        }
        return await service.setPluginSettings(input as never)
      },
    }
    const dynamicSecrets: HindsightSecretProvisionerPort = {
      publishSecret: async (input) => {
        const secrets = controller.ctx.get('remoteAgentsSecrets') as SecretsServiceLike | undefined
        if (secrets === undefined) throw new Error('secret channel is unavailable')
        return await secrets.publishSecret(input)
      },
      secretReadiness: async (requests) => {
        const secrets = controller.ctx.get('remoteAgentsSecrets') as SecretsServiceLike | undefined
        if (secrets === undefined) {
          return {
            requiredReady: false,
            coreReady: false,
            allReady: false,
            degraded: true,
            entries: requests.map((request) => ({
              secretId: request.secretId,
              required: request.required,
              state: 'missing' as const,
            })),
          }
        }
        return await secrets.secretReadiness(requests)
      },
      syncSecrets: async (peers) => {
        const secrets = controller.ctx.get('remoteAgentsSecrets') as SecretsServiceLike | undefined
        if (secrets !== undefined) await secrets.syncSecrets(peers)
      },
      listSecrets: () =>
        (
          controller.ctx.get('remoteAgentsSecrets') as SecretsServiceLike | undefined
        )?.listSecrets?.() ?? [],
      getSecretDescriptor: (secretId) =>
        (
          controller.ctx.get('remoteAgentsSecrets') as SecretsServiceLike | undefined
        )?.getSecretDescriptor?.(secretId),
    }
    const currentOwnerApprovals = (): OwnerApprovalsLike | undefined =>
      controller.ctx.get('remoteAgentsOwnerApprovals') as OwnerApprovalsLike | undefined
    const ownerApprovals: HindsightOwnerApprovalPort = {
      beginApproval: (input) => {
        const broker = currentOwnerApprovals()
        if (broker === undefined) {
          throw Object.assign(new Error('owner verification service is unavailable'), {
            code: 'owner-verification-unavailable',
          })
        }
        return broker.beginApproval(input)
      },
      getApproval: (requestId) => {
        const broker = currentOwnerApprovals()
        if (broker === undefined) {
          throw Object.assign(new Error('owner verification service is unavailable'), {
            code: 'owner-verification-unavailable',
          })
        }
        return broker.getApproval(requestId)
      },
      cancelApproval: (requestId) => {
        const broker = currentOwnerApprovals()
        if (broker === undefined) {
          throw Object.assign(new Error('owner verification service is unavailable'), {
            code: 'owner-verification-unavailable',
          })
        }
        return broker.cancelApproval(requestId)
      },
      browserUnavailable: (requestId, message) => {
        const broker = currentOwnerApprovals()
        if (broker?.browserUnavailable === undefined) {
          throw Object.assign(new Error('system browser is not available'), {
            code: 'missing-browser',
          })
        }
        return broker.browserUnavailable(requestId, message)
      },
      authorize: async (requestId, expectedInput, operation) => {
        const broker = currentOwnerApprovals()
        if (broker === undefined) {
          throw Object.assign(new Error('owner verification service is unavailable'), {
            code: 'owner-verification-unavailable',
          })
        }
        return await broker.authorize(requestId, expectedInput, operation)
      },
    }
    const settingsStore = new HindsightSettingsStore({
      statePath: join(this.dataRoot, 'settings.json'),
      cluster: dynamicCluster,
      ownerCheck: (input) => input.proof !== undefined && input.proof !== null,
    })
    this.workflowSettingsStore = settingsStore
    this.clusterSettingsCoordinator = new HindsightClusterSettings({
      cluster: dynamicCluster as unknown as HindsightClusterServicePort,
      secrets: dynamicSecrets,
      secretValues: this.secretValueReader,
      localGitAccess: async (remoteOverride) =>
        await this.probeLocalGitAccess(undefined, false, remoteOverride),
      localLlmAccess: async (settings) => {
        const local = await this.resolveLocalLlmCredential(settings)
        return {
          configured: local.value !== undefined,
          source: local.source,
        }
      },
      runtimeReady: () => this.clusterMemoryServing(),
      repositoryReady: async () => ({ ok: this.clusterMemoryServing() }),
    })
    const authority: HindsightAuthority = {
      get standalone() {
        return !controller.clusterConfigured()
      },
      isOwner: () => {
        if (!controller.clusterConfigured()) return true
        try {
          return controller.clusterService()?.status().role !== 'worker'
        } catch {
          return false
        }
      },
    }
    const credentialPort = {
      status: (kind: 'llm' | 'git') => this.credentialStore.status(kind),
      write: async (kind: 'llm' | 'git', value: string): Promise<void> => {
        await this.credentialStore.write(kind, value)
        if (this.clusterConfigured()) {
          await this.clusterSettingsCoordinator?.publishCredential(kind, value)
        }
      },
    }
    const workflow = new HindsightSettingsWorkflow({
      authority,
      get targetNodeId() {
        return controller.localNodeId()
      },
      get clusterId() {
        return controller.clusterId()
      },
      settingsStore,
      clusterSettings: this.clusterSettingsCoordinator,
      credentials: credentialPort,
      ownerApprovals,
      statusSource: this.statusSource(),
      initializeMemory: async (input) =>
        await this.initializeMemoryLocked(input.settings, input.expectedRevision, input.proof),
      webhookRefs: async (): Promise<readonly HindsightWebhookReference[]> => [
        ...this.webhookRefsValue,
      ],
      onSettingsChanged: async (view) => {
        await this.handleSettingsChanged(view.settings)
      },
      log: this.log,
    })
    this.workflowValue = workflow
    registerHindsightSettingsRoutesWhenAvailable(this.ctx, workflow, { log: this.log })

    const cluster = this.clusterService()
    if (cluster?.registerPeerRpc !== undefined && this.gatewayCore !== undefined) {
      const core = this.gatewayCore
      this.disposers.push(
        cluster.registerPeerRpc(GATEWAY_RPC_METHOD, registerGatewayRpcHandler(core)),
      )
    }
    if (cluster?.registerPeerRpc !== undefined) {
      this.disposers.push(
        cluster.registerPeerRpc(READINESS_RPC_METHOD, (params) =>
          this.writerReadinessResponse(params),
        ),
      )
    }
    const subscribable = this.clusterService() as
      | (ClusterServiceLike & { subscribe?(listener: () => void): () => void })
      | undefined
    if (subscribable?.subscribe !== undefined) {
      this.disposers.push(subscribable.subscribe(() => void this.syncLifecycle()))
    }
    if (this.config.autoStartRuntime !== false) {
      this.startLifecycleTimers()
      void this.syncLifecycle()
    }
    return {
      gatewayUrl: this.gatewayUrlValue,
      effectiveConfigPath: this.effectiveConfigPathValue,
    }
  }

  private async startStandaloneRuntime(): Promise<void> {
    if (
      this.disposed ||
      this.clusterConfigured() ||
      this.supervisor !== undefined ||
      this.standaloneStarting
    ) {
      return
    }
    this.standaloneStarting = true
    try {
      const settings = this.workflowSettingsStore?.get().settings
      const runtimeDirectory = await this.ensureRuntimeDirectory('standalone', settings)
      const runtimeEnv = await this.runtimeEnvironment(settings)
      this.supervisor = new HindsightSupervisor({
        rootDir: this.dataRoot,
        mode: 'standalone',
        port: this.hindsightPort,
        runtimeDirectory,
        healthIntervalMs: 30_000,
        env: { ...process.env, ...runtimeEnv },
        ...(this.config.processCommand === undefined
          ? {}
          : { processCommand: this.config.processCommand }),
        ...(this.config.processArgs === undefined ? {} : { processArgs: this.config.processArgs }),
      })
      const status = await this.supervisor.start()
      this.runtimeReady = status.state === 'ready'
      this.gatewayAdmitted = this.runtimeReady
      if (!this.runtimeReady) {
        this.log(`hindsight standalone start is ${status.state}: ${status.reason ?? 'not ready'}`)
        if (status.state === 'starting' || status.state === 'restarting') return
        await this.supervisor.stop()
        this.supervisor = undefined
        if (this.lastRuntimeBackupId !== undefined && this.runtimeManager !== undefined) {
          try {
            await this.runtimeManager.rollback(this.lastRuntimeBackupId)
            this.lastRuntimeBackupId = undefined
          } catch (error) {
            this.log(
              `hindsight runtime rollback failed: ${error instanceof Error ? error.message : 'rollback error'}`,
            )
          }
        }
        this.gatewayAdmitted = false
      }
    } catch (error) {
      this.runtimeReady = false
      this.gatewayAdmitted = false
      if (this.supervisor !== undefined) {
        await this.supervisor.stop()
        this.supervisor = undefined
      }
      this.log(
        `hindsight standalone runtime could not start: ${error instanceof Error ? error.message : 'unknown error'}`,
      )
    } finally {
      this.standaloneStarting = false
    }
  }

  private startLifecycleTimers(): void {
    if (this.lifecycleTimer === undefined) {
      this.lifecycleTimer = setInterval(() => void this.syncLifecycle(), 1000)
      this.lifecycleTimer.unref?.()
    }
    if (this.maintenanceTimer === undefined) {
      const interval = this.config.maintenanceIntervalMs ?? 60_000
      if (interval > 0) {
        this.maintenanceTimer = setInterval(() => void this.runMaintenance(), interval)
        this.maintenanceTimer.unref?.()
      }
    }
  }

  private async resetClusterRuntime(): Promise<void> {
    await this.activationAdapter?.close()
    this.activationAdapter = undefined
    this.activationServiceLast = undefined
    this.activationResult = undefined
    this.runtimeReady = false
    this.gatewayAdmitted = false
    this.lastActivatedOwnerKey = undefined
    this.activationSettings = undefined
    this.activationSettingsKey = undefined
    this.fallbackSettings = undefined
    this.currentMirror = undefined
    this.stopBackupTimer()
  }

  private isOwnerNode(): boolean {
    try {
      return this.clusterService()?.status().role !== 'worker'
    } catch {
      return false
    }
  }

  private deferSettingsTransition(
    key: string,
    previousRuntime: HindsightSettingsV1 | undefined,
    settings: HindsightSettingsV1,
  ): SettingsTransition {
    this.lastAppliedSettingsKey = key
    this.deferredSettingsKey = key
    if (previousRuntime !== undefined) this.fallbackSettings = previousRuntime
    this.startBackupTimer(previousRuntime ?? settings)
    return { changed: true, deferred: true, paused: false }
  }

  private async applyEffectiveSettings(settings: HindsightSettingsV1): Promise<SettingsTransition> {
    const key = runtimeSettingsKey(settings)
    const previous = this.lastAppliedSettingsKey
    const previousRuntime = this.activationSettings
    if (!this.clusterConfigured()) {
      this.lastAppliedSettingsKey = key
      this.deferredSettingsKey = undefined
      if (!settings.enabled && this.supervisor !== undefined) {
        await this.supervisor.stop()
        this.supervisor = undefined
        this.runtimeReady = false
        this.gatewayAdmitted = false
      }
      this.startBackupTimer(settings)
      return { changed: false, deferred: false, paused: false }
    }
    if (this.deferredSettingsKey === key) {
      this.startBackupTimer(this.activationSettings ?? settings)
      return { changed: false, deferred: true, paused: false }
    }
    const changed = previous !== undefined && previous !== key
    if (!changed) {
      this.deferredSettingsKey = undefined
      this.lastAppliedSettingsKey = key
      this.startBackupTimer(this.activationSettings ?? settings)
      return { changed: false, deferred: false, paused: false }
    }
    if (
      previousRuntime !== undefined &&
      previousRuntime.remote.url !== null &&
      previousRuntime.remote.branch !== null &&
      this.runtimeReady &&
      this.currentOwner()?.nodeId === this.localNodeId() &&
      this.isOwnerNode()
    ) {
      const gate = await this.pauseGatewayMutations()
      if (!gate.drained) {
        this.resumeGatewayMutations(gate.token)
        this.log('hindsight reconfiguration deferred; accepted writes did not drain')
        return this.deferSettingsTransition(key, previousRuntime, settings)
      }
      try {
        const backup = await this.runBackup(previousRuntime)
        if (!backup.ok) {
          this.resumeGatewayMutations(gate.token)
          this.log(
            `hindsight reconfiguration deferred; final backup failed: ${backup.message ?? 'unknown error'}`,
          )
          return this.deferSettingsTransition(key, previousRuntime, settings)
        }
        await this.resetClusterRuntime()
        if (previousRuntime !== undefined) this.fallbackSettings = previousRuntime
        this.deferredSettingsKey = undefined
        this.lastAppliedSettingsKey = key
        this.startBackupTimer(settings)
        return { changed: true, deferred: false, paused: true, token: gate.token }
      } catch (error) {
        this.resumeGatewayMutations(gate.token)
        this.log(
          `hindsight reconfiguration deferred; final backup failed: ${error instanceof Error ? error.message : 'unknown error'}`,
        )
        return this.deferSettingsTransition(key, previousRuntime, settings)
      }
    }
    await this.resetClusterRuntime()
    if (previousRuntime !== undefined) this.fallbackSettings = previousRuntime
    this.deferredSettingsKey = undefined
    this.lastAppliedSettingsKey = key
    this.startBackupTimer(settings)
    return { changed: true, deferred: false, paused: false }
  }

  private async handleSettingsChanged(settings: HindsightSettingsV1): Promise<void> {
    await this.withTransition(async () => {
      const transition = await this.applyEffectiveSettings(settings)
      try {
        if (this.config.autoStartRuntime !== false && transition.changed && !transition.deferred) {
          await this.syncLifecycleLocked()
        }
      } finally {
        if (transition.paused) this.resumeGatewayMutations(transition.token)
      }
    })
  }

  private async syncLifecycle(): Promise<void> {
    await this.withTransition(async () => {
      await this.syncLifecycleLocked()
    })
  }

  private async syncLifecycleLocked(): Promise<void> {
    let gateToken: symbol | undefined
    try {
      if (!this.clusterConfigured()) {
        this.syncCapabilityDurableReady(false)
        const standaloneView = this.workflowSettingsStore?.get()
        if (standaloneView !== undefined && !standaloneView.settings.enabled) {
          if (this.supervisor !== undefined) {
            await this.supervisor.stop()
            this.supervisor = undefined
          }
          this.runtimeReady = false
          this.gatewayAdmitted = false
          return
        }
        if (this.supervisor === undefined) {
          await this.startStandaloneRuntime()
        } else {
          const ready = this.supervisor.status().state === 'ready'
          this.runtimeReady = ready
          this.gatewayAdmitted = ready
        }
        return
      }
      // Configured cluster: detach/preserve standalone data and never reopen it.
      if (this.supervisor !== undefined) {
        await this.supervisor.stop()
        this.supervisor = undefined
        this.runtimeReady = false
        this.gatewayAdmitted = false
      }
      if (existsSync(join(this.dataRoot, 'standalone'))) {
        try {
          detachStandaloneStore(this.dataRoot)
        } catch {
          // Preserve the existing store even if the detach marker cannot be refreshed.
        }
      }
      const view = this.workflowSettingsStore?.get()
      if (view === undefined || !view.initialized) {
        this.syncCapabilityDurableReady(false)
        return
      }
      const settings = view.settings
      const transition = await this.applyEffectiveSettings(settings)
      if (transition.paused) gateToken = transition.token
      const owner = this.currentOwner()
      const localWriter =
        owner !== null && owner.nodeId === this.localNodeId() && this.isOwnerNode()
      const ownerKey = owner === null ? undefined : `${owner.nodeId}:${owner.generation}`
      if (transition.deferred) {
        const stillServingSameOwner =
          localWriter &&
          this.activationResult?.status === 'ready' &&
          ownerKey !== undefined &&
          this.lastActivatedOwnerKey === ownerKey
        if (stillServingSameOwner) {
          this.syncCapabilityDurableReady(true)
          return
        }
        if (this.activationAdapter !== undefined || this.activationResult !== undefined) {
          await this.resetClusterRuntime()
        }
        this.deferredSettingsKey = undefined
      }
      if (!settings.enabled) {
        this.syncCapabilityDurableReady(false)
        if (this.activationAdapter !== undefined || this.activationResult !== undefined) {
          await this.resetClusterRuntime()
        }
        return
      }
      if (settings.remote.url === null || settings.remote.branch === null) {
        this.syncCapabilityDurableReady(false)
        return
      }
      if (localWriter) {
        if (this.activating) return
        if (
          this.activationResult?.status === 'ready' &&
          ownerKey !== undefined &&
          this.lastActivatedOwnerKey === ownerKey &&
          this.activationSettingsKey !== undefined
        ) {
          const desiredKey = runtimeSettingsKey(settings)
          const usingFallback =
            this.fallbackSettings !== undefined &&
            this.activationSettingsKey === runtimeSettingsKey(this.fallbackSettings) &&
            desiredKey !== this.activationSettingsKey
          if (this.activationSettingsKey === desiredKey || usingFallback) {
            this.startBackupTimer(usingFallback ? (this.fallbackSettings ?? settings) : settings)
            return
          }
        }
        this.activating = true
        try {
          await this.refreshDeliveredSidecars()
          const result = await this.activateClusterIfPossible()
          if (result.status === 'ready') {
            this.fallbackSettings = undefined
          } else if (
            this.fallbackSettings !== undefined &&
            runtimeSettingsKey(this.fallbackSettings) !== runtimeSettingsKey(settings)
          ) {
            const restored = await this.activateClusterIfPossible(true, this.fallbackSettings)
            if (restored.status === 'ready') {
              this.log(
                'hindsight settings activation failed; the previous verified runtime remains active',
              )
            }
          }
        } catch (error) {
          this.log(
            `hindsight cluster activation failed: ${error instanceof Error ? error.message : 'unknown error'}`,
          )
        } finally {
          this.activating = false
        }
        this.syncCapabilityDurableReady(this.activationResult?.status === 'ready')
      } else {
        if (this.activationAdapter !== undefined || this.activationResult !== undefined) {
          await this.resetClusterRuntime()
        }
        this.lastActivatedOwnerKey = undefined
        const deps = await this.clusterDeps(settings)
        if (deps === undefined) {
          this.syncCapabilityDurableReady(false)
        } else {
          try {
            const synced = await deps.mirror.sync()
            this.mirrorLastSyncedAt = Date.now()
            this.currentMirror = deps.mirror
            if (synced.manifest !== undefined) this.setWebhookRefs(synced.manifest)
            await this.refreshDeliveredSidecars()
            this.syncCapabilityDurableReady(synced.manifest !== undefined)
          } catch {
            // Mirror catch-up retries on the next lifecycle/maintenance tick.
            this.syncCapabilityDurableReady(false)
          }
        }
      }
    } finally {
      if (gateToken !== undefined) this.resumeGatewayMutations(gateToken)
    }
  }

  private async runMaintenance(): Promise<void> {
    await this.withTransition(async () => {
      await this.runMaintenanceLocked()
    })
  }

  private async runMaintenanceLocked(): Promise<void> {
    try {
      await this.syncLifecycleLocked()
      if (!this.clusterConfigured()) return
      const view = this.workflowSettingsStore?.get()
      if (view === undefined || !view.initialized) return
      const settings = this.activationSettings ?? view.settings
      if (settings.remote.url === null || settings.remote.branch === null) return
      const changedSidecars = await this.refreshDeliveredSidecars()
      const owner = this.currentOwner()
      const localWriter =
        owner !== null && owner.nodeId === this.localNodeId() && this.isOwnerNode()
      const expectedOwner =
        owner !== null && owner.nodeId === this.localNodeId() ? owner : undefined
      const deps = await this.clusterDeps(settings, expectedOwner)
      if (deps === undefined) return
      if (localWriter) {
        let ready = true
        try {
          this.requireReadyWriter()
        } catch {
          ready = false
        }
        if (ready) {
          try {
            const retried = await deps.publisher.retryPending()
            const published = retried.find((entry) => entry.status === 'published')
            if (published !== undefined) {
              this.outageSince = undefined
              this.lastPublished = {
                ...(published.commit === undefined ? {} : { commit: published.commit }),
                ...(published.generationId === undefined
                  ? {}
                  : { generationId: published.generationId }),
                completedAt: new Date().toISOString(),
              }
            }
          } catch {
            // Queue and remote checks retry later.
          }
        }
      } else {
        try {
          const synced = await deps.mirror.sync()
          this.mirrorLastSyncedAt = Date.now()
          if (synced.manifest !== undefined) this.setWebhookRefs(synced.manifest)
        } catch {
          // Follower mirror catch-up retries on the next maintenance tick.
        }
      }
      if (
        changedSidecars &&
        this.activationServiceLast !== undefined &&
        this.activationResult?.status === 'ready'
      ) {
        try {
          const webhooks = await this.activationServiceLast.rehydrateWebhooks()
          this.activationResult = { ...this.activationResult, webhooks }
        } catch {
          // Webhook rehydration retries when the sidecar or runtime is available.
        }
      }
    } catch {
      // Maintenance failures never stop memory serving.
    }
  }

  /** Stop owned timers, processes, gateway and RPC registration; data is preserved. */
  async dispose(): Promise<void> {
    if (this.disposed) return
    this.syncCapabilityDurableReady(false)
    this.disposed = true
    if (this.lifecycleTimer !== undefined) {
      clearInterval(this.lifecycleTimer)
      this.lifecycleTimer = undefined
    }
    if (this.maintenanceTimer !== undefined) {
      clearInterval(this.maintenanceTimer)
      this.maintenanceTimer = undefined
    }
    this.stopBackupTimer()
    for (const dispose of this.disposers.splice(0)) {
      try {
        dispose()
      } catch {
        // Disposal is best effort.
      }
    }
    await this.transitionQueue.catch(() => undefined)
    this.stopBackupTimer()
    this.resumeGatewayMutations()
    await this.supervisor?.stop()
    this.supervisor = undefined
    await this.activationAdapter?.close()
    this.activationAdapter = undefined
    await this.gateway?.stop()
    this.gateway = undefined
    this.runtimeReady = false
    this.gatewayAdmitted = false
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
