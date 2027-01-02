/**
 * Remote-agents Host entry.
 *
 * The bundle row ships disabled. Once enabled, `apply` starts the cluster
 * service (enabled/unconfigured until local setup enables the cluster, or
 * configured when saved setup exists), wires the shared lead/board authority
 * and worker supervisor, and registers the model-facing orchestration tools
 * with the Host tool registry. Owner-device proof verification is served by the
 * plugin's fixed localhost WebAuthn owner page and its deterministic verifier.
 */
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import {
  InteractionAuthority,
  NodeAdapter,
  type NodeAdapterOptions,
  NodeEventQueue,
} from '@dsh-studio/mesh-core'
import { registerRemoteAgentsRoutes } from './api.js'
import { installAutomationPlacement, type PlacementHost } from './automation-placement.js'
import { LOCAL_OWNER_UI } from './cluster.js'
import { installCodexEffortPolicy } from './codex-effort.js'
import { GitWorkspaceCheckout } from './git-workspace.js'
import { OwnerApprovalBroker } from './owner-approval-broker.js'
import { OwnerVerificationService } from './owner-verification.js'
import { createDshSecretStore, type DshCredentialsServiceLike } from './plugin-secrets.js'
import type { RemoteReadModelOptions } from './read-model.js'
import type { RootSessionAuthorityPort, RootSessionHostPort } from './root-session-transport.js'
import {
  createRemoteAgentsHost,
  type RemoteAgentsWorkerFactoryContext,
  type ResolvedRemoteAgentsHostConfig,
  resolveRemoteAgentsConfig,
} from './runtime.js'
import { createLeadSessionHost, type LeadSessionHostSurfaces } from './session-host.js'
import type { RemoteAgentToolRegistry } from './tools.js'
import { WorkerSupervisor } from './worker.js'

export const name = '@dsh-studio/plugin-remote-agents'

export const inject: readonly string[] = []

interface HostLogger {
  info?(message: string): void
  warn?(message: string): void
}

/** Narrow Cordis Host surface used here without importing DSH internals. */
interface HostContextLike {
  get(name: string): unknown
  inject?(names: readonly string[], callback: (owner: HostContextLike) => void): unknown
  effect?(callback: () => () => void, label?: string): unknown
  on?(event: string, listener: (...args: never[]) => unknown): (() => boolean) | undefined
  provide?(name: string, value: unknown): unknown
  logger?(name?: string): HostLogger
}

const WORKER_QUEUE_OPTIONS = {
  maxEntries: 1024,
  maxBytes: 4 * 1024 * 1024,
  reserveBytesPerEvent: 8192,
} as const

function usageNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

/** Real DSH session usage meter: sums recorded assistant usage into budget units. */
export function createSessionUsageCostMeter(
  services: Pick<NodeAdapterOptions, 'sessions' | 'sessionQuery'>,
  costPerToken = 1,
): (info: {
  readonly taskId: string
  readonly attemptId: string
  readonly sessionId: string
}) => Promise<number> {
  return async (info) => {
    let events: readonly { readonly type?: unknown; readonly data?: unknown }[] = []
    const live = services.sessions?.get(info.sessionId)
    if (live !== undefined) {
      events = live.snapshotEvents()
    } else if (services.sessionQuery !== undefined) {
      try {
        events = (await services.sessionQuery.readSession(info.sessionId)).events
      } catch {
        events = []
      }
    }
    let tokens = 0
    for (const event of events) {
      if (event.type !== 'assistant/message') continue
      if (typeof event.data !== 'object' || event.data === null) continue
      const data = event.data as { readonly usage?: unknown }
      if (typeof data.usage !== 'object' || data.usage === null) continue
      const usage = data.usage as Record<string, unknown>
      const recorded = usageNumber(usage.totalTokens)
      const sum =
        recorded > 0
          ? recorded
          : usageNumber(usage.inputTokens) +
            usageNumber(usage.outputTokens) +
            usageNumber(usage.cacheReadTokens) +
            usageNumber(usage.cacheWriteTokens)
      tokens += sum
    }
    return tokens * costPerToken
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

type HostServices = Pick<
  NodeAdapterOptions,
  'controller' | 'sessions' | 'sessionTitle' | 'sessionQuery' | 'workspaceRegistry' | 'agentPresets'
> & {
  readonly sessionProjections?: RemoteReadModelOptions['sessionProjections']
  readonly llm?: RemoteReadModelOptions['llm']
  readonly sessionCommands?: RemoteReadModelOptions['sessionCommands']
  readonly fileUploads?: RemoteReadModelOptions['fileUploads']
}

/**
 * Resolve DSH services on access: plugin apply can run before these services
 * become active, while workers and reads happen after the cluster starts.
 */
function workerServices(ctx: HostContextLike): HostServices {
  return {
    get controller() {
      return ctx.get('sessionController') as NodeAdapterOptions['controller']
    },
    get sessions() {
      return ctx.get('sessions') as NodeAdapterOptions['sessions']
    },
    get sessionTitle() {
      return ctx.get('sessionTitle') as NodeAdapterOptions['sessionTitle']
    },
    get sessionQuery() {
      return ctx.get('sessionQuery') as NodeAdapterOptions['sessionQuery']
    },
    get workspaceRegistry() {
      return ctx.get('workspaceRegistry') as NodeAdapterOptions['workspaceRegistry']
    },
    get sessionProjections() {
      return ctx.get('sessionProjections') as RemoteReadModelOptions['sessionProjections']
    },
    get agentPresets() {
      return ctx.get('agentPresets') as NodeAdapterOptions['agentPresets']
    },
    get llm() {
      return ctx.get('llm') as RemoteReadModelOptions['llm']
    },
    get sessionCommands() {
      return ctx.get('commands') as RemoteReadModelOptions['sessionCommands']
    },
    get fileUploads() {
      return ctx.get('fileUploads') as RemoteReadModelOptions['fileUploads']
    },
  }
}

function makeWorkerFactory(
  config: ResolvedRemoteAgentsHostConfig,
  ownerVerification: OwnerVerificationService,
  services: HostServices,
): (context: RemoteAgentsWorkerFactoryContext) => WorkerSupervisor | undefined {
  return (context) => {
    const workerDir = join(context.stateDir, 'worker', context.nodeId)
    const allowedWorkspaceRoots =
      config.allowedWorkspaceRoots.length > 0
        ? [...config.allowedWorkspaceRoots]
        : config.workspaces.map((workspace) => workspace.path)
    const workspaces = config.workspaces.map((workspace) => ({
      id: workspace.id,
      title: workspace.title ?? workspace.id,
      path: workspace.path,
    }))
    const adapter = new NodeAdapter({
      nodeId: context.nodeId,
      label: config.label ?? context.nodeId,
      statePath: join(workerDir, 'adapter.json'),
      ...(services.controller === undefined ? {} : { controller: services.controller }),
      ...(services.sessions === undefined ? {} : { sessions: services.sessions }),
      ...(services.sessionTitle === undefined ? {} : { sessionTitle: services.sessionTitle }),
      ...(services.sessionQuery === undefined ? {} : { sessionQuery: services.sessionQuery }),
      ...(services.workspaceRegistry === undefined
        ? {}
        : { workspaceRegistry: services.workspaceRegistry }),
      ...(services.agentPresets === undefined ? {} : { agentPresets: services.agentPresets }),
      workspaces,
      allowedWorkspaceRoots,
      capacity: {
        maxConcurrentRuns: config.maxConcurrentRuns,
        ...(config.resourceSlots === undefined ? {} : { resourceSlots: config.resourceSlots }),
      },
    })
    const events = new NodeEventQueue({
      statePath: join(workerDir, 'events.json'),
      ...WORKER_QUEUE_OPTIONS,
    })
    const interactions = new InteractionAuthority({
      nodeId: context.nodeId,
      statePath: join(workerDir, 'interactions.json'),
      ownerConfig: {
        clusterId: context.clusterId,
        rpId: config.rpId,
        origin: config.origin,
      },
      ownerVerifier: ownerVerification,
    })
    const costMeter =
      services.sessions === undefined && services.sessionQuery === undefined
        ? undefined
        : createSessionUsageCostMeter(
            {
              ...(services.sessions === undefined ? {} : { sessions: services.sessions }),
              ...(services.sessionQuery === undefined
                ? {}
                : { sessionQuery: services.sessionQuery }),
            },
            config.costPerToken,
          )
    return new WorkerSupervisor({
      nodeId: context.nodeId,
      statePath: join(workerDir, 'supervisor.json'),
      adapter,
      events,
      interactions,
      workspaceGit: new GitWorkspaceCheckout(),
      ownerTrustProvider: context.ownerTrustProvider,
      budgetSweepIntervalMs: config.budgetSweepIntervalMs,
      ...(costMeter === undefined ? {} : { costMeter }),
      workspaces,
      allowedWorkspaceRoots,
      ...(config.resourceSlots === undefined ? {} : { resourceSlots: config.resourceSlots }),
      maxConcurrentRuns: config.maxConcurrentRuns,
      defaultTimeBudgetMs: config.defaultTimeBudgetMs,
      defaultCostBudget: config.defaultCostBudget,
      ...(config.maxTimeBudgetMs === undefined ? {} : { maxTimeBudgetMs: config.maxTimeBudgetMs }),
      ...(config.maxCostBudget === undefined ? {} : { maxCostBudget: config.maxCostBudget }),
    })
  }
}

/** Wire one Harness Host: cluster, lead authority, worker supervisor and orchestration tools. */
export async function apply(rawCtx: Context, rawConfig?: unknown): Promise<void> {
  const ctx = rawCtx as unknown as HostContextLike
  const logger = ctx.logger?.('dsh-studio-remote-agents') ?? {}
  let config: ResolvedRemoteAgentsHostConfig
  try {
    config = resolveRemoteAgentsConfig(rawConfig)
  } catch (error) {
    logger.warn?.(`remote agents config is invalid: ${messageOf(error)}`)
    return
  }
  const ownerVerification = new OwnerVerificationService({
    origin: config.origin,
    rpId: config.rpId,
    hasOwnerUi: config.hasOwnerUi,
  })
  const sessionSurfaces: LeadSessionHostSurfaces = {
    get sessions() {
      return ctx.get('sessions') as LeadSessionHostSurfaces['sessions']
    },
    get controller() {
      return ctx.get('sessionController') as LeadSessionHostSurfaces['controller']
    },
    get sessionQuery() {
      return ctx.get('sessionQuery') as LeadSessionHostSurfaces['sessionQuery']
    },
  }
  const services = workerServices(ctx)
  const allowedWorkspaceRoots =
    config.allowedWorkspaceRoots.length > 0
      ? [...config.allowedWorkspaceRoots]
      : config.workspaces.map((workspace) => workspace.path)
  const disposeCodexEffort = installCodexEffortPolicy({
    workspaceRoots: allowedWorkspaceRoots,
    intervalMs: 1000,
    log: (message) => logger.warn?.(message),
  })
  ctx.effect?.(() => disposeCodexEffort, 'remote agents Codex effort policy')
  const workerFactory = makeWorkerFactory(config, ownerVerification, services)
  const runtime = createRemoteAgentsHost({
    stateDir: config.stateDir,
    rpId: config.rpId,
    origin: config.origin,
    profileId: config.profileId,
    instanceId: config.instanceId,
    readModelAccess: {
      allowedWorkspaceRoots,
      allowedWorkspaceIds: config.workspaces.map((workspace) => workspace.id),
    },
    secretStore: createDshSecretStore(
      () => ctx.get('credentials') as DshCredentialsServiceLike | undefined,
    ),
    verifier: ownerVerification,
    registrationVerifier: {
      verify: (registration, config) => ownerVerification.verifyRegistration(registration, config),
    },
    hasOwnerUi: config.hasOwnerUi,
    role: config.role,
    ...(config.nodeId === undefined ? {} : { nodeId: config.nodeId }),
    ...(config.label === undefined ? {} : { label: config.label }),
    ...(config.clusterId === undefined ? {} : { clusterId: config.clusterId }),
    ...(config.invitationTtlMs === undefined ? {} : { invitationTtlMs: config.invitationTtlMs }),
    ...(config.network === undefined ? {} : { network: config.network }),
    ...(config.discovery === undefined ? {} : { discovery: config.discovery }),
    ...(config.voters === undefined ? {} : { voters: config.voters }),
    ...(config.workers === undefined ? {} : { initialWorkers: config.workers }),
    ownerTrustStalenessMs: config.ownerTrustStalenessMs,
    peerCheckIntervalMs: config.peerCheckIntervalMs,
    leadSessionHost: createLeadSessionHost(sessionSurfaces),
    readModelServices: services,
    sessionUiServices: {
      get sessions() {
        return ctx.get('sessions') as { get(sessionId: string): unknown } | undefined
      },
      get agents() {
        return ctx.get('agents') as
          | { get(sessionId: string): { readonly session?: unknown } | undefined }
          | undefined
      },
      get sessionController() {
        return ctx.get('sessionController') as
          | { resolveAgent?(sessionId: string): Promise<unknown> }
          | undefined
      },
      get forgePanel() {
        return ctx.get('forgePanel') as
          | {
              follow?(session: unknown, signal: AbortSignal): AsyncIterable<unknown>
              revisit?(session: unknown, signal?: AbortSignal): Promise<unknown>
            }
          | undefined
      },
      get worktreeUi() {
        return ctx.get('worktreeUi') as
          | {
              follow?(session: unknown, signal: AbortSignal): AsyncIterable<unknown>
              revisit?(session: unknown, signal?: AbortSignal): Promise<unknown>
            }
          | undefined
      },
    },
    workerFactory,
    rootSessionServices: {
      get sessionToolsHost() {
        return ctx.get('sessionToolsHost') as RootSessionHostPort | undefined
      },
      get sessionSpawnAuthority() {
        return ctx.get('sessionSpawnAuthority') as RootSessionAuthorityPort | undefined
      },
    },
    localWorkerInfo: {
      os: process.platform,
      labels: [...config.labels],
      workspaces: config.workspaces.map((workspace) => workspace.id),
      ...(config.resourceSlots === undefined
        ? {}
        : {
            resources: config.resourceSlots.map((resource) => ({
              id: resource.id,
              ...(resource.capacity === undefined ? {} : { capacity: resource.capacity }),
              ...(resource.available === undefined ? {} : { available: resource.available }),
              ...(resource.labels === undefined ? {} : { labels: [...resource.labels] }),
            })),
          }),
    },
    logger: {
      warn: (message) => logger.warn?.(message),
    },
  })
  if (config.hasOwnerUi) {
    const ownerStatus = await ownerVerification.start()
    if (ownerStatus.state === 'unavailable') {
      logger.warn?.(
        `remote agents owner verification is unavailable: ${
          ownerStatus.error?.message ?? 'owner page could not start'
        }`,
      )
    }
  }
  try {
    await runtime.start()
  } catch (error) {
    logger.warn?.(`remote agents failed to start: ${messageOf(error)}`)
    await ownerVerification.stop().catch(() => undefined)
    return
  }
  const ownerApprovals = new OwnerApprovalBroker({
    verification: ownerVerification,
    owners: () => {
      const status = runtime.cluster.adminStatus(LOCAL_OWNER_UI)
      return {
        ...(status.clusterId === undefined ? {} : { clusterId: status.clusterId }),
        owners: status.owners,
      }
    },
    statePath: join(config.stateDir, 'owner-approvals.json'),
  })
  runtime.plugins.setOwnerProofRevocationChecker((proofId) =>
    ownerApprovals.isProofRevoked(proofId),
  )
  runtime.plugins.setSettingsProofLifecycle({
    begin: (proof) => ownerApprovals.beginSettingsProof(proof),
    finish: (proof, committed) => ownerApprovals.finishSettingsProof(proof, committed),
  })
  ctx.provide?.('remoteAgentsCluster' as never, runtime.plugins as never)
  if (runtime.secrets !== undefined) {
    ctx.provide?.('remoteAgentsSecrets' as never, runtime.secrets as never)
  }
  ctx.provide?.('remoteAgentsOwnerApprovals' as never, ownerApprovals as never)
  try {
    installAutomationPlacement(ctx as unknown as PlacementHost, {
      stateDir: config.stateDir,
      isActiveLeader: () => runtime.leaseStatus().active === true,
      getLeadershipSnapshot: () => runtime.leadershipSnapshot(),
      warn: (message) => logger.warn?.(message),
    })
  } catch (error) {
    logger.warn?.(`automation placement is unavailable: ${messageOf(error)}`)
  }
  ctx.provide?.('remoteRootSessionTransport', runtime.remoteRootSessionTransport)
  const offApproval =
    typeof ctx.on === 'function'
      ? ctx.on('approval/request', ((event: unknown, next: () => Promise<unknown>) =>
          runtime.interactions.handleApproval(
            event as Parameters<typeof runtime.interactions.handleApproval>[0],
            next as Parameters<typeof runtime.interactions.handleApproval>[1],
          )) as (...args: never[]) => unknown)
      : undefined
  const offQuestions =
    typeof ctx.on === 'function'
      ? ctx.on('user-questions/request', ((event: unknown, next: () => Promise<unknown>) =>
          runtime.interactions.handleQuestion(
            event as Parameters<typeof runtime.interactions.handleQuestion>[0],
            next as Parameters<typeof runtime.interactions.handleQuestion>[1],
          )) as (...args: never[]) => unknown)
      : undefined
  ctx.effect?.(
    () => () => {
      offApproval?.()
      offQuestions?.()
      void runtime.stop().catch((error: unknown) => {
        logger.warn?.(`remote agents failed to stop: ${messageOf(error)}`)
      })
      void ownerVerification.stop().catch((error: unknown) => {
        logger.warn?.(`remote agents owner verification failed to stop: ${messageOf(error)}`)
      })
    },
    'remote agents lifecycle',
  )
  const registerToolsOn = (owner: HostContextLike): void => {
    const tools = owner.get('tools') as RemoteAgentToolRegistry | undefined
    if (tools === undefined || typeof tools.register !== 'function') return
    owner.effect?.(() => runtime.registerTools(tools), 'remote agents orchestration tools')
  }
  if (typeof ctx.inject === 'function') ctx.inject(['tools'], registerToolsOn)
  else registerToolsOn(ctx)
  registerRemoteAgentsRoutes(ctx, runtime, ownerVerification)
}
