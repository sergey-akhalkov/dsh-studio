/**
 * Telegram mesh plugin entry: inert without a token, owner id, and group id;
 * otherwise it starts the automatic or static LAN mesh runtime.
 */

import { homedir, hostname } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { resolveConfig, type Config as TelegramConfig, unwrapConfig } from './config.js'
import { createTelegramFileTool, type ToolRegistryLike } from './file-share-tool.js'
import { registerTelegramPromptGuidance } from './guidance.js'
import {
  type AutoClusterState,
  autoClusterStatePath,
  defaultNodeId,
  deriveMeshPsk,
  readPersistedClusterConfig,
} from './mesh/auto-cluster.js'
import {
  AUTO_DEFAULT_PORTS,
  AutoJoinAgent,
  type AutoMeshDeps,
  AutoMeshMember,
  tryLoadAutoClusterState,
} from './mesh/auto-runtime.js'
import { MeshRuntime, type MeshRuntimeOptions } from './mesh/runtime.js'
import { loadMeshTls, resolveMeshConfig } from './mesh/settings.js'
import type {
  ApprovalOutcomeLike,
  ApprovalRequestLike,
  AskUserQuestionAnswerLike,
  AskUserQuestionRequestLike,
  BridgeLogger,
  FileUploadsLike,
  SessionControllerLike,
  SessionEventLike,
  SessionLike,
  SessionQueryLike,
  SessionsLike,
  SessionTitleLike,
  SpeechToTextLike,
  WorkspaceRegistryLike,
} from './surfaces.js'
import { errorMessageOf } from './surfaces.js'

/** Cordis plugin name, equal to the package name. */
export const name = '@dsh-studio/plugin-telegram'

/** Host services the mesh composes on. */
export const inject = [
  'sessions',
  'sessionController',
  'sessionTitle',
  'workspaceRegistry',
  'sessionQuery',
]

/** Register one Host event without importing the DSH event catalogs into this package. */
function listen<A extends unknown[], R>(
  ctx: Context,
  name: string,
  listener: (...args: A) => R,
  options?: { readonly prepend?: boolean },
): void {
  const host = ctx as unknown as {
    on(name: string, listener: (...args: A) => R, options?: { readonly prepend?: boolean }): unknown
  }
  host.on(name, listener, options)
}

/** Wire one mesh runtime into its Host context: artifact guidance and session listeners. */
export function wireMeshRuntimeContext(
  ctx: Context,
  setRuntime: (runtime: MeshRuntime | undefined) => void,
  runtime: MeshRuntime,
): void {
  setRuntime(runtime)
  const wirePromptGuidance = (owner: Context): void => registerTelegramPromptGuidance(owner)
  if (typeof ctx.inject === 'function') ctx.inject(['systemPrompt'], wirePromptGuidance)
  else wirePromptGuidance(ctx)
  const connector = runtime.connector
  listen(ctx, 'session/event', (session: SessionLike, event: SessionEventLike) =>
    connector.observeEvent(session, event),
  )
  listen(ctx, 'session/created', (session: SessionLike) => connector.sessionStarted(session))
  listen(ctx, 'workspace/session-archived', ({ sessionId }: { sessionId: string }) =>
    connector.sessionArchived(sessionId),
  )
  listen(
    ctx,
    'user-questions/request',
    (request: AskUserQuestionRequestLike, next: () => Promise<AskUserQuestionAnswerLike>) =>
      connector.onQuestion(request, next),
    { prepend: true },
  )
  listen(
    ctx,
    'approval/request',
    (request: ApprovalRequestLike, next: () => Promise<ApprovalOutcomeLike>) =>
      connector.onApproval(request, next),
    { prepend: true },
  )
}

/** Wire the bridge into one Harness host. */
export { Config } from './config.js'

function applyRuntime(ctx: Context, config: TelegramConfig): void {
  const logger = ctx.logger('dsh-studio-telegram')
  const explicitMesh = config.mesh !== undefined
  const normalizedConfig =
    config.instanceId === undefined ? { ...config, instanceId: defaultNodeId() } : config
  const resolved = resolveConfig(normalizedConfig)
  if (
    config.enabled === false ||
    (resolved.kind === 'inert' && resolved.reason === 'disabled by configuration')
  ) {
    logger.info('telegram bridge is inert: disabled by configuration')
    return
  }
  const sessions = ctx.get('sessions') as SessionsLike | undefined
  const controller = ctx.get('sessionController') as SessionControllerLike | undefined
  const sessionTitle = ctx.get('sessionTitle') as SessionTitleLike | undefined
  const workspaceRegistry = ctx.get('workspaceRegistry') as WorkspaceRegistryLike | undefined
  const sessionQuery = ctx.get('sessionQuery') as SessionQueryLike | undefined
  if (sessions === undefined || controller === undefined || sessionTitle === undefined) {
    logger.warn('telegram bridge: required Host services are unavailable; the bridge is inert')
    return
  }
  const mediaServices = () => ({
    fileUploads: ctx.get('fileUploads') as FileUploadsLike | undefined,
    speechToText: ctx.get('speechToText') as SpeechToTextLike | undefined,
  })
  const dshHome = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  const meshDeps: AutoMeshDeps = {
    controller,
    sessions,
    sessionTitle,
    sessionQuery: sessionQuery as MeshRuntimeOptions['sessionQuery'],
    workspaceRegistry: workspaceRegistry as MeshRuntimeOptions['workspaceRegistry'],
    agentPresets: ctx.get('agentPresets') as MeshRuntimeOptions['agentPresets'],
    services: mediaServices,
    logger: logger as BridgeLogger,
  }
  let activeRuntime: MeshRuntime | undefined
  const registerTool = (owner: Context): void => {
    const tools = owner.get('tools') as ToolRegistryLike | undefined
    if (tools === undefined || typeof tools.register !== 'function') return
    const tool = createTelegramFileTool(() => activeRuntime)
    owner.effect(() => {
      const dispose = tools.register(tool)
      return () => {
        if (typeof dispose === 'function') dispose()
      }
    }, 'telegram file-share tool')
  }
  if (typeof ctx.inject === 'function') ctx.inject(['tools'], registerTool)
  else registerTool(ctx)
  const wireMeshRuntime = (runtime: MeshRuntime): void => {
    wireMeshRuntimeContext(
      ctx,
      (value) => {
        activeRuntime = value
      },
      runtime,
    )
  }
  if (explicitMesh) {
    if (resolved.kind === 'inert') {
      logger.info(`telegram bridge is inert: ${resolved.reason}`)
      return
    }
    const resolvedConfig = resolved.config
    const meshConfig = resolveMeshConfig(config.mesh, resolvedConfig.instanceId)
    if (meshConfig.kind === 'invalid') {
      logger.warn(`telegram mesh is inert: ${meshConfig.reason}`)
      return
    }
    let tls: ReturnType<typeof loadMeshTls>
    try {
      tls = loadMeshTls(meshConfig.config)
    } catch (error) {
      logger.warn(`telegram mesh is inert: cannot read TLS files (${errorMessageOf(error)})`)
      return
    }
    const stateDir = meshConfig.config.stateDir ?? join(dshHome, 'telegram-mesh')
    const agentPresets = ctx.get('agentPresets') as MeshRuntimeOptions['agentPresets']
    const runtime = new MeshRuntime({
      nodeId: resolvedConfig.instanceId,
      label: meshConfig.config.label ?? resolvedConfig.instanceId,
      ownerId: resolvedConfig.ownerId,
      chatId: resolvedConfig.chatId,
      token: resolvedConfig.token,
      mesh: meshConfig.config,
      stateDir,
      tls,
      controller,
      sessions,
      sessionTitle,
      sessionQuery: sessionQuery as MeshRuntimeOptions['sessionQuery'],
      workspaceRegistry: workspaceRegistry as MeshRuntimeOptions['workspaceRegistry'],
      agentPresets,
      services: mediaServices,
      pollTimeoutSec: resolvedConfig.pollTimeoutSec,
      questionTtlMs: resolvedConfig.questionTtlMs,
      approvalWaitMs: resolvedConfig.approvalWaitMs,
      failoverTimeoutMs: meshConfig.config.failoverTimeoutMs ?? resolvedConfig.failoverTimeoutMs,
      logger: logger as BridgeLogger,
    })
    wireMeshRuntime(runtime)
    ctx.effect(() => {
      void runtime.start().catch((error: unknown) => {
        logger.warn(`telegram mesh failed to start: ${errorMessageOf(error)}`)
      })
      return () => {
        void runtime.stop().catch((error: unknown) => {
          logger.warn(`telegram mesh failed to stop cleanly: ${errorMessageOf(error)}`)
        })
      }
    }, 'telegram mesh lifecycle')
    return
  }
  // Automatic mesh: a configured profile node is a member; an enabled but
  // unconfigured node joins after the owner selects it in Telegram.
  const stateDir = join(dshHome, 'telegram-mesh')
  const statePath = autoClusterStatePath(dshHome)
  const meshPort = envPort('DSH_TELEGRAM_MESH_PORT', AUTO_DEFAULT_PORTS.mesh)
  const discoveryPort = envPort('DSH_TELEGRAM_MESH_DISCOVERY_PORT', AUTO_DEFAULT_PORTS.discovery)
  let joinedMember: AutoMeshMember | undefined
  ctx.effect(() => {
    return () => {
      void joinedMember?.stop()
    }
  }, 'telegram auto mesh joined lifecycle')
  const startMember = (
    nodeId: string,
    label: string,
    credentials: {
      readonly token: string
      readonly ownerId: number
      readonly chatId: number
      readonly meshPort: number
      readonly failoverTimeoutMs?: number
      readonly seed?: AutoClusterState['seed']
    },
  ): AutoMeshMember => {
    const member = new AutoMeshMember({
      nodeId,
      label,
      token: credentials.token,
      ownerId: credentials.ownerId,
      chatId: credentials.chatId,
      meshPort: credentials.meshPort,
      discoveryPort,
      psk: deriveMeshPsk(credentials.token),
      stateDir,
      persistedConfig: readPersistedClusterConfig(stateDir, nodeId),
      ...(credentials.seed === undefined ? {} : { seed: credentials.seed }),
      ...(credentials.failoverTimeoutMs === undefined
        ? {}
        : { timing: { failoverTimeoutMs: credentials.failoverTimeoutMs } }),
      deps: meshDeps,
    })
    wireMeshRuntime(member.runtime)
    return member
  }
  if (resolved.kind === 'active') {
    const resolvedConfig = resolved.config
    const label = hostname() || resolvedConfig.instanceId
    const member = startMember(resolvedConfig.instanceId, label, {
      token: resolvedConfig.token,
      ownerId: resolvedConfig.ownerId,
      chatId: resolvedConfig.chatId,
      meshPort,
      failoverTimeoutMs: resolvedConfig.failoverTimeoutMs,
    })
    ctx.effect(() => {
      void member.start().catch((error: unknown) => {
        logger.warn(`telegram mesh failed to start: ${errorMessageOf(error)}`)
      })
      return () => {
        void member.stop().catch((error: unknown) => {
          logger.warn(`telegram mesh failed to stop cleanly: ${errorMessageOf(error)}`)
        })
      }
    }, 'telegram auto mesh lifecycle')
    return
  }
  const autoState = tryLoadAutoClusterState(statePath, logger as BridgeLogger)
  if (autoState !== null) {
    const member = startMember(autoState.nodeId, autoState.label, {
      token: autoState.token,
      ownerId: autoState.ownerId,
      chatId: autoState.chatId,
      meshPort: autoState.meshPort,
      seed: autoState.seed,
    })
    joinedMember = member
    ctx.effect(() => {
      void member.start().catch((error: unknown) => {
        logger.warn(`telegram mesh failed to start: ${errorMessageOf(error)}`)
      })
      return () => {
        void member.stop().catch((error: unknown) => {
          logger.warn(`telegram mesh failed to stop cleanly: ${errorMessageOf(error)}`)
        })
      }
    }, 'telegram auto mesh enrolled lifecycle')
    return
  }
  const nodeId = defaultNodeId()
  const label = hostname() || nodeId
  const joinAgent = new AutoJoinAgent({
    nodeId,
    label,
    statePath,
    meshPort,
    discoveryPort,
    joinPort: envPort('DSH_TELEGRAM_MESH_JOIN_PORT', AUTO_DEFAULT_PORTS.join),
    onEnroll: async (state) => {
      const member = startMember(state.nodeId, state.label, {
        token: state.token,
        ownerId: state.ownerId,
        chatId: state.chatId,
        meshPort: state.meshPort,
        seed: state.seed,
      })
      joinedMember = member
      await member.start()
    },
    logger: logger as BridgeLogger,
  })
  ctx.effect(() => {
    void joinAgent.start().catch((error: unknown) => {
      logger.warn(`telegram mesh join agent failed to start: ${errorMessageOf(error)}`)
    })
    return () => {
      void joinAgent.stop().catch((error: unknown) => {
        logger.warn(`telegram mesh join agent failed to stop cleanly: ${errorMessageOf(error)}`)
      })
    }
  }, 'telegram auto mesh join lifecycle')
  return
}

interface LoaderEvents {
  on(name: 'loader/volatile-update', listener: () => void): () => void
}

/** Keep the schema-owning fiber active while the runtime follows saved settings. */
export function apply(ctx: Context, rawConfig: TelegramConfig = {}): void {
  const logger = ctx.logger('dsh-studio-telegram')
  const runtime = ctx.plugin(
    {
      name: 'telegram-runtime',
      apply: (child: Context, config: TelegramConfig) => applyRuntime(child, config),
    },
    unwrapConfig(rawConfig),
  )
  let updates = Promise.resolve()
  const report = (message: string, error: unknown): void => {
    logger.warn(`${message}: ${errorMessageOf(error)}`)
  }
  void Promise.resolve(runtime).catch((error: unknown) => {
    report('telegram runtime failed to start', error)
  })
  ;(ctx as unknown as LoaderEvents).on('loader/volatile-update', () => {
    updates = updates
      .then(async () => {
        await runtime
        await runtime.update(unwrapConfig(rawConfig))
      })
      .catch((error: unknown) => {
        report('telegram runtime failed to apply settings', error)
      })
  })
}

function envPort(name: string, fallback: number): number {
  const raw = process.env[name]
  if (raw === undefined || raw.trim() === '') return fallback
  const value = Number(raw)
  return Number.isSafeInteger(value) && value >= 1 && value <= 65535 ? value : fallback
}
