/** Real candidate cluster node (Remote Agents runtime + Hindsight Host controller) for acceptance. */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { credentialServiceFor, DshCredentialFileStore } from './hindsight-acceptance-credentials.ts'

export interface AcceptanceOwnerRegistration {
  readonly credentialId: string
  readonly publicKey: string
  readonly rpId: string
  readonly origin: string
  readonly userVerified: boolean
  readonly label?: string
}

export interface AcceptanceOwnerVerification {
  verify(
    proof: unknown,
    message: string,
    device: Record<string, unknown>,
    config: { readonly clusterId: string; readonly rpId: string; readonly origin: string },
  ): boolean
  verifyRegistration?(
    registration: AcceptanceOwnerRegistration,
    config: { readonly clusterId: string; readonly rpId: string; readonly origin: string },
  ): boolean
}

export interface AcceptanceNodeOptions {
  readonly repoRoot: string
  readonly nodeId: string
  readonly clusterId: string
  readonly voters: readonly string[]
  readonly network: {
    readonly listenHost: string
    readonly listenPort: number
    readonly pskKeyBase64: string
    readonly peers: readonly {
      readonly id: string
      readonly host: string
      readonly port: number
    }[]
    readonly requestTimeoutMs?: number
  }
  readonly stateDir: string
  readonly dataDir: string
  readonly gatewayPort: number
  readonly hindsightPort: number
  readonly rpId: string
  readonly origin: string
  readonly ownerBootstrap?: AcceptanceOwnerRegistration
  readonly hasOwnerUi: boolean
  readonly ownerBroker: boolean
  readonly verification: AcceptanceOwnerVerification
  readonly credentialFile: string
  readonly absenceTimeoutMs?: number
  readonly raft?: {
    readonly heartbeatIntervalMs?: number
    readonly electionTimeoutMs?: number
    readonly leaseDurationMs?: number
    readonly handoffDelayMs?: number
    readonly rpcTimeoutMs?: number
  }
  readonly probe: {
    readonly bankId: string
    readonly query: string
    readonly expectedText: string
  }
  readonly autoStartRuntime?: boolean
  readonly log?: (line: string) => void
}

export interface AcceptanceNodeStatus {
  readonly nodeId: string
  readonly cluster: {
    readonly configured: boolean
    readonly running: boolean
    readonly nodeId: string | null
    readonly clusterId: string | null
    readonly fingerprint: string | null
    readonly role: string | null
    readonly activeRole: string | null
    readonly raftRole: string | null
    readonly voters: readonly string[]
    readonly workers: readonly string[]
    readonly leaderId: string | null
    readonly activeLeader: boolean
    readonly quorum: number
    readonly term: number
    readonly commitIndex: number
    readonly ownerConfigured: boolean
    readonly ownerRevision: number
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
    readonly currentWriter: string | null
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
    readonly settingsRevision: number
    readonly stateReason?: string
    readonly backupDelayed: boolean
    readonly mirrorCommit: string | null
    readonly mirrorInSync: boolean
    readonly lastCompleteRemoteGeneration?: {
      readonly commit?: string
      readonly generationId?: string
      readonly completedAt?: string | number
      readonly ageMs?: number
    }
    readonly requiredMissing: readonly string[]
    readonly credentials: {
      readonly llm: boolean
      readonly git: boolean
    }
  }
  readonly probe: {
    readonly localHindsightHealthy: boolean
    readonly localRecallMatched: boolean
    readonly gatewayHealthy: boolean
  }
  readonly observedAt: string
}

export interface AcceptanceNodeHandle {
  readonly nodeId: string
  readonly runtime: AcceptanceRuntimeLike
  readonly controller: AcceptanceHindsightControllerLike
  readonly ownerApprovals: AcceptanceOwnerApprovalBrokerLike | undefined
  readonly credentialStore: DshCredentialFileStore
  status(): Promise<AcceptanceNodeStatus>
  stop(): Promise<void>
}

export interface AcceptanceOwnerApprovalBrokerLike {
  beginApproval(input: unknown): {
    readonly requestId: string
    readonly url: string
    readonly expiresAt: number
    readonly label: string
    readonly action: string
    readonly targetNode: string
  }
  getApproval(requestId: string): {
    readonly state: string
    readonly requestId: string
    readonly expiresAt: number
    readonly error?: { readonly code?: string; readonly message?: string }
  }
  cancelApproval(requestId: string): unknown
  browserUnavailable(requestId: string, message?: string): unknown
  authorize<T>(
    requestId: string,
    expectedInput: unknown,
    operation: (proof: unknown) => T | Promise<T>,
  ): Promise<T>
}

export interface AcceptanceRuntimeLike {
  start(): Promise<unknown>
  readonly plugins: {
    status(): {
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
      readonly currentWriter?: string | null
    }
    currentWriter(capability?: string): string | null
    stopLiveCapabilityFailover(): void
    startLiveCapabilityFailover(options?: {
      readonly intervalMs?: number
      readonly timeoutMs?: number
    }): void
  }
  readonly cluster: {
    readonly status: () => {
      readonly configured: boolean
      readonly running: boolean
      readonly nodeId?: string
      readonly clusterId?: string
      readonly fingerprint?: string
      readonly role?: string
      readonly activeRole?: string
      readonly raftRole?: string
      readonly voters?: readonly string[]
      readonly workers?: readonly string[]
      readonly leaderId?: string | null
      readonly activeLeader?: boolean
      readonly quorum?: number
      readonly term?: number
      readonly commitIndex?: number
      readonly ownerConfigured?: boolean
      readonly ownerRevision?: number
    }
    readonly adminStatus: (caller: unknown) => {
      readonly clusterId?: string
      readonly owners: readonly Record<string, unknown>[]
    }
    readonly configureCluster: (caller: unknown, input: Record<string, unknown>) => Promise<unknown>
  }
  stop(): Promise<void>
}

export interface AcceptanceHindsightControllerLike {
  readonly workflow: {
    getStatus(): Promise<Record<string, unknown>>
  }
  prepare(): Promise<unknown>
  dispose(): Promise<void> | void
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

async function httpJson(
  url: string,
  init: RequestInit,
  timeoutMs = 4000,
): Promise<{ ok: boolean; status: number; body: Record<string, unknown> }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(url, { ...init, signal: controller.signal })
    let body: Record<string, unknown> = {}
    try {
      body = record(await response.json())
    } catch {
      body = {}
    }
    return { ok: response.ok, status: response.status, body }
  } catch {
    return { ok: false, status: 0, body: {} }
  } finally {
    clearTimeout(timer)
  }
}

async function probeLocalRuntime(port: number): Promise<{ healthy: boolean }> {
  const version = await httpJson(`http://127.0.0.1:${String(port)}/version`, { method: 'GET' })
  if (!version.ok) return { healthy: false }
  const health = await httpJson(`http://127.0.0.1:${String(port)}/health`, { method: 'GET' })
  if (!health.ok) return { healthy: false }
  const status = typeof health.body.status === 'string' ? health.body.status : ''
  return { healthy: status === '' || status === 'ok' || status === 'healthy' }
}

async function probeRecall(
  port: number,
  probe: AcceptanceNodeOptions['probe'],
): Promise<{ matched: boolean }> {
  const result = await httpJson(
    `http://127.0.0.1:${String(port)}/v1/default/banks/${encodeURIComponent(probe.bankId)}/memories/recall`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ query: probe.query }),
    },
    15_000,
  )
  if (!result.ok) return { matched: false }
  const results = Array.isArray(result.body.results) ? result.body.results : []
  return {
    matched: results.some((entry) => {
      const text = record(entry).text
      return typeof text === 'string' && text.includes(probe.expectedText)
    }),
  }
}

export async function startAcceptanceNode(
  options: AcceptanceNodeOptions,
): Promise<AcceptanceNodeHandle> {
  mkdirSync(options.stateDir, { recursive: true })
  mkdirSync(join(options.stateDir, 'cluster'), { recursive: true })
  mkdirSync(options.dataDir, { recursive: true })
  const pskPath = join(options.stateDir, 'network-psk.key')
  writeFileSync(pskPath, Buffer.from(options.network.pskKeyBase64, 'base64'), { mode: 0o600 })

  const runtimeModule = (await import(
    pathToFileURL(join(options.repoRoot, 'packages', 'plugin-remote-agents', 'lib', 'runtime.js'))
      .href
  )) as {
    createRemoteAgentsHost: (config: Record<string, unknown>) => AcceptanceRuntimeLike
  }
  const clusterModule = (await import(
    pathToFileURL(join(options.repoRoot, 'packages', 'plugin-remote-agents', 'lib', 'cluster.js'))
      .href
  )) as { LOCAL_OWNER_UI: unknown }
  const secretsModule = (await import(
    pathToFileURL(
      join(options.repoRoot, 'packages', 'plugin-remote-agents', 'lib', 'plugin-secrets.js'),
    ).href
  )) as { createDshSecretStore: (credentials: () => unknown) => unknown }
  const hindsightModule = (await import(
    pathToFileURL(join(options.repoRoot, 'packages', 'plugin-hindsight', 'lib', 'index.js')).href
  )) as {
    HindsightHostController: new (
      ctx: Record<string, unknown>,
      config: Record<string, unknown>,
    ) => AcceptanceHindsightControllerLike
  }

  const credentialStore = new DshCredentialFileStore(options.credentialFile)
  const credentials = credentialServiceFor(credentialStore)
  const runtime = runtimeModule.createRemoteAgentsHost({
    stateDir: join(options.stateDir, 'cluster'),
    rpId: options.rpId,
    origin: options.origin,
    verifier: options.verification,
    ...(options.verification.verifyRegistration === undefined
      ? {}
      : {
          registrationVerifier: {
            verify: (registration: AcceptanceOwnerRegistration, config: unknown) =>
              options.verification.verifyRegistration?.(registration, config as never) === true,
          },
        }),
    secretStore: secretsModule.createDshSecretStore(() => credentials),
    hasOwnerUi: options.hasOwnerUi,
    role: 'voter',
    nodeId: options.nodeId,
    clusterId: options.clusterId,
    voters: [...options.voters],
    initialWorkers: [],
    network: {
      host: options.network.listenHost,
      port: options.network.listenPort,
      psk: { keyPath: pskPath },
      peers: [...options.network.peers],
      requestTimeoutMs: options.network.requestTimeoutMs ?? 5000,
    },
    raft: {
      heartbeatIntervalMs: 100,
      electionTimeoutMs: 400,
      leaseDurationMs: 300,
      handoffDelayMs: 0,
      rpcTimeoutMs: 1500,
      ...(options.raft ?? {}),
    },
  })
  let ownerApprovals: AcceptanceOwnerApprovalBrokerLike | undefined
  let controller: AcceptanceHindsightControllerLike | undefined
  try {
    await runtime.start()
    runtime.plugins.stopLiveCapabilityFailover()
    runtime.plugins.startLiveCapabilityFailover({
      intervalMs: 250,
      timeoutMs: options.absenceTimeoutMs ?? 45_000,
    })
    if (!runtime.cluster.status().configured) {
      await runtime.cluster.configureCluster(
        clusterModule.LOCAL_OWNER_UI,
        options.ownerBootstrap === undefined
          ? {}
          : {
              bootstrapOwner: {
                registration: options.ownerBootstrap,
                localConfirmation: true,
              },
            },
      )
    }
    if (options.ownerBroker) {
      const brokerModule = (await import(
        pathToFileURL(
          join(
            options.repoRoot,
            'packages',
            'plugin-remote-agents',
            'lib',
            'owner-approval-broker.js',
          ),
        ).href
      )) as {
        OwnerApprovalBroker: new (
          config: Record<string, unknown>,
        ) => AcceptanceOwnerApprovalBrokerLike
      }
      ownerApprovals = new brokerModule.OwnerApprovalBroker({
        verification: options.verification,
        owners: () => {
          const status = runtime.cluster.adminStatus(clusterModule.LOCAL_OWNER_UI)
          return {
            ...(status.clusterId === undefined ? {} : { clusterId: status.clusterId }),
            owners: status.owners,
          }
        },
        statePath: join(options.stateDir, 'owner-approvals.json'),
      })
    }
    const controllerContext: Record<string, unknown> = {
      get: (name: string): unknown => {
        if (name === 'remoteAgentsCluster') return runtime.plugins
        if (name === 'remoteAgentsSecrets') return record(runtime).secrets
        if (name === 'remoteAgentsOwnerApprovals') return ownerApprovals
        if (name === 'credentials') return credentials
        return undefined
      },
      logger: { warn: options.log ?? (() => undefined) },
    }
    controller = new hindsightModule.HindsightHostController(controllerContext, {
      dataDir: options.dataDir,
      gatewayPort: options.gatewayPort,
      hindsightPort: options.hindsightPort,
      autoStartRuntime: options.autoStartRuntime ?? true,
    })
    await controller.prepare()
  } catch (error) {
    if (controller !== undefined) {
      try {
        await controller.dispose()
      } catch {
        // Best-effort cleanup of a partially prepared node.
      }
    }
    await runtime.stop().catch(() => undefined)
    throw error
  }
  const activeController = controller

  const status = async (): Promise<AcceptanceNodeStatus> => {
    const clusterStatus = runtime.cluster.status()
    const pluginStatus = runtime.plugins.status()
    const owners = record(pluginStatus.owners)
    const memoryOwner = record(owners['memory-writer']).ownerNodeId
    const currentWriter =
      typeof pluginStatus.currentWriter === 'string'
        ? pluginStatus.currentWriter
        : runtime.plugins.currentWriter('memory-writer')
    const localOwner =
      (typeof memoryOwner === 'string' ? memoryOwner : currentWriter) === options.nodeId
    const local = await probeLocalRuntime(options.hindsightPort)
    const recall =
      local.healthy && localOwner
        ? await probeRecall(options.gatewayPort, options.probe)
        : { matched: false }
    const hindsightStatus = await activeController.workflow.getStatus()
    const gateway = await httpJson(`http://127.0.0.1:${String(options.gatewayPort)}/health`, {
      method: 'GET',
    })
    const writer = record(hindsightStatus.writer)
    const mirror = record(hindsightStatus.mirror)
    const lastGeneration = record(hindsightStatus.lastCompleteRemoteGeneration)
    const credentialsStatus = record(hindsightStatus.credentials)
    return {
      nodeId: options.nodeId,
      cluster: {
        configured: clusterStatus.configured === true,
        running: clusterStatus.running === true,
        nodeId: clusterStatus.nodeId ?? null,
        clusterId: clusterStatus.clusterId ?? null,
        fingerprint: clusterStatus.fingerprint ?? null,
        role: clusterStatus.role ?? null,
        activeRole: clusterStatus.activeRole ?? null,
        raftRole: clusterStatus.raftRole ?? null,
        voters: Array.isArray(clusterStatus.voters) ? [...clusterStatus.voters] : [],
        workers: Array.isArray(clusterStatus.workers) ? [...clusterStatus.workers] : [],
        leaderId: clusterStatus.leaderId ?? null,
        activeLeader: clusterStatus.activeLeader === true,
        quorum: clusterStatus.quorum ?? 0,
        term: clusterStatus.term ?? 0,
        commitIndex: clusterStatus.commitIndex ?? 0,
        ownerConfigured: clusterStatus.ownerConfigured === true,
        ownerRevision: clusterStatus.ownerRevision ?? 0,
        owners: pluginStatus.owners ?? {},
        currentWriter,
      },
      hindsight: {
        state: typeof hindsightStatus.state === 'string' ? hindsightStatus.state : 'unknown',
        ready: hindsightStatus.ready === true,
        health: typeof hindsightStatus.health === 'string' ? hindsightStatus.health : 'unknown',
        policy: typeof hindsightStatus.policy === 'string' ? hindsightStatus.policy : 'unknown',
        ...(typeof writer.nodeId === 'string' && typeof writer.generation === 'number'
          ? {
              writer: {
                nodeId: writer.nodeId,
                generation: writer.generation,
                ownershipMode:
                  typeof writer.ownershipMode === 'string' ? writer.ownershipMode : 'unknown',
              },
            }
          : {}),
        settingsInitialized: hindsightStatus.settingsInitialized === true,
        settingsRevision:
          typeof hindsightStatus.settingsRevision === 'number'
            ? hindsightStatus.settingsRevision
            : 0,
        ...(typeof hindsightStatus.stateReason === 'string'
          ? { stateReason: hindsightStatus.stateReason }
          : {}),
        backupDelayed: hindsightStatus.backupDelayed === true,
        mirrorCommit: typeof mirror.commit === 'string' ? mirror.commit : null,
        mirrorInSync: mirror.inSync === true,
        ...(typeof lastGeneration.commit === 'string'
          ? {
              lastCompleteRemoteGeneration: {
                commit: lastGeneration.commit,
                ...(typeof lastGeneration.generationId === 'string'
                  ? { generationId: lastGeneration.generationId }
                  : {}),
                ...(typeof lastGeneration.completedAt === 'string' ||
                typeof lastGeneration.completedAt === 'number'
                  ? { completedAt: lastGeneration.completedAt }
                  : {}),
                ...(typeof lastGeneration.ageMs === 'number'
                  ? { ageMs: lastGeneration.ageMs }
                  : {}),
              },
            }
          : {}),
        requiredMissing: Array.isArray(hindsightStatus.requiredMissing)
          ? hindsightStatus.requiredMissing.filter(
              (item): item is string => typeof item === 'string',
            )
          : [],
        credentials: {
          llm: record(credentialsStatus.llm).configured === true,
          git: record(credentialsStatus.git).configured === true,
        },
      },
      probe: {
        localHindsightHealthy: local.healthy,
        localRecallMatched: recall.matched,
        gatewayHealthy: gateway.ok,
      },
      observedAt: new Date().toISOString(),
    }
  }

  return {
    nodeId: options.nodeId,
    runtime,
    controller: activeController,
    ownerApprovals,
    credentialStore,
    status,
    stop: async () => {
      try {
        await activeController.dispose()
      } finally {
        await runtime.stop()
      }
    },
  }
}
