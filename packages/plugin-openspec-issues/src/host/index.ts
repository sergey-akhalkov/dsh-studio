import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { readClusterSetupStatus } from '@dsh-studio/mesh-core'
import {
  AdaptivePlacement,
  forwardPublish,
  type IssueClusterService,
  installClusterWorker,
  localWorkspaceCatalog,
  notifySessionPeers,
  RoutingSessionDriver,
} from './cluster.js'
import { COMMAND_DEFINITION_ID, COMMAND_USAGE, commandHandler } from './commands.js'
import {
  type BindingConfig,
  type BindingIdentity,
  type ResolvedConfig,
  resolveConfig,
  validateBindingChanges,
  validateBindingItems,
} from './config.js'
import { OpenspecIssuesEngine } from './engine.js'
import { HostSessionDriver } from './host-sessions.js'
import { acquireOwner, type OwnerLease } from './ownership.js'
import type { ProviderAdapter } from './provider-contract.js'
import { GitHubAdapter } from './provider-github.js'
import { fetchTransport } from './provider-http.js'
import { OneDevAdapter, OneDevHttpBackend } from './provider-onedev.js'
import { Reconciler } from './reconciler.js'
import { StateStore } from './store.js'

export { Config } from './config.js'

export const name = '@dsh-studio/plugin-openspec-issues'
export const inject = [] as const

interface CredentialsLike {
  readRecord(key: string): Promise<{ kind?: string; key?: string } | undefined>
}

interface ToolRegistryLike {
  register(tool: Record<string, unknown>): () => void
}

interface CommandsLike {
  register(command: Record<string, unknown>): () => void
}

interface HostContextLike {
  get(name: string): unknown
  inject?(names: readonly string[], callback: (owner: HostContextLike) => void): unknown
  effect?(callback: () => (() => void) | undefined, label?: string): unknown
  on?(event: string, listener: (...args: unknown[]) => void): () => void
  provide?(name: string, value: unknown): unknown
}

interface WorkspaceRegistryLike {
  list?(): readonly unknown[]
}

const OUTPUT = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args: unknown, value: unknown) => [
    { type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) },
  ],
}

function log(message: string): void {
  console.error(`[${name}] ${message}`)
}

function registeredWorkspaceIds(get: (service: string) => unknown): Set<string> | undefined {
  const registry = get('workspaceRegistry') as WorkspaceRegistryLike | undefined
  if (registry === undefined || typeof registry.list !== 'function') return undefined
  try {
    const listed = registry.list()
    if (!Array.isArray(listed)) return undefined
    const ids = new Set<string>()
    for (const entry of listed) {
      if (typeof entry !== 'object' || entry === null) continue
      const id = (entry as { id?: unknown }).id
      if (typeof id === 'string' && id.trim() !== '') ids.add(id)
    }
    return ids
  } catch {
    return undefined
  }
}

export async function apply(ctx: Context, rawConfig?: unknown): Promise<void> {
  if (rawConfig === undefined) return
  let config: ReturnType<typeof resolveConfig>
  try {
    config = resolveConfig(rawConfig)
  } catch (error) {
    log(error instanceof Error ? error.message : 'invalid configuration')
    return
  }
  const host = ctx as unknown as HostContextLike
  const get = (service: string): unknown => {
    try {
      return host.get?.(service)
    } catch {
      return undefined
    }
  }
  const dispose: Array<() => void> = []
  const logError = (message: string): void => log(message)
  const whenService = (service: string, setup: (owner: HostContextLike) => void): void => {
    if (typeof host.inject === 'function') {
      try {
        host.inject([service], setup)
      } catch (error) {
        logError(
          `failed to wait for ${service}: ${error instanceof Error ? error.message : 'error'}`,
        )
      }
      return
    }
    if (get(service) !== undefined) setup(host)
  }
  const useEffect = (owner: HostContextLike, run: () => () => void): void => {
    if (typeof owner.effect === 'function') owner.effect(run, 'openspec-issues registration')
    else {
      const release = run()
      dispose.push(release)
    }
  }
  let engineRef: OpenspecIssuesEngine | undefined
  let publishToolRegistered = false
  const clusterService = (): IssueClusterService | undefined =>
    get('remoteAgentsCluster') as IssueClusterService | undefined
  const clusterConfigured = (): boolean => {
    try {
      return clusterService()?.status().configured === true
    } catch {
      return false
    }
  }
  const currentLocalNodeId = (): string => {
    try {
      return clusterService()?.status().nodeId ?? 'local'
    } catch {
      return 'local'
    }
  }
  const registerPublishTool = (owner: HostContextLike): void => {
    if (publishToolRegistered) return
    const tools = owner.get('tools') as ToolRegistryLike | undefined
    if (tools === undefined || typeof tools.register !== 'function') return
    publishToolRegistered = true
    useEffect(owner, () =>
      tools.register({
        name: 'openspec_issues_publish',
        description:
          'Publish the current tracker work item result as summary, answer, question, pull request, phase-ready report, or parked attention. Tracker-visible writes only; never merges, releases or approves.',
        parameters: {
          type: 'object',
          properties: {
            op: {
              type: 'string',
              enum: ['summary', 'answer', 'ask', 'ensurePr', 'reportPublished', 'park', 'artifact'],
            },
            jobId: { type: 'string' },
            body: { type: 'string' },
            title: { type: 'string' },
            question: { type: 'string' },
            operationId: { type: 'string' },
            targetType: { type: 'string', enum: ['issue', 'pr'] },
            number: { type: 'number' },
            reason: { type: 'string' },
            name: { type: 'string' },
            mediaType: { type: 'string' },
            contentBase64: { type: 'string' },
          },
          required: ['op', 'jobId'],
          additionalProperties: false,
        },
        output: OUTPUT,
        execute: async (args: unknown, exec: { agent?: { id?: string } }) => {
          const sessionId = exec.agent?.id
          if (typeof sessionId !== 'string') throw new Error('active session is unavailable')
          if (engineRef !== undefined) return await engineRef.publish(sessionId, args)
          const cluster = clusterService()
          if (cluster === undefined) throw new Error('OpenSpec issues coordinator is unavailable')
          return await forwardPublish(cluster, sessionId, args)
        },
      }),
    )
  }

  let stopCoordinator: (() => void) | undefined
  let coordinatorStarting = false
  let pluginDisposed = false
  let statusProvided = false
  let clusterSetup: ReturnType<typeof readClusterSetupStatus>
  try {
    clusterSetup = readClusterSetupStatus(config.remoteAgentsStateDir)
  } catch (error) {
    log(`cluster setup status is unavailable: ${error instanceof Error ? error.message : 'error'}`)
    return
  }
  if (clusterSetup.status === 'unknown') {
    log(`cluster setup status is unknown: ${clusterSetup.reason}`)
    return
  }
  const clusterExpected = config.cluster || clusterSetup.status === 'configured'
  const clusterActiveLeader = (): boolean => {
    try {
      const status = clusterService()?.status()
      return status?.configured === true && status.activeLeader === true
    } catch {
      return false
    }
  }
  const provideStatus = (): void => {
    if (statusProvided) return
    statusProvided = true
    host.provide?.(
      'openspecIssues',
      Object.freeze({ status: () => engineRef?.status() ?? { active: false } }),
    )
  }
  const syncLeader = (): void => {
    if (!clusterExpected || pluginDisposed) return
    if (!clusterActiveLeader()) {
      const stop = stopCoordinator
      stopCoordinator = undefined
      stop?.()
      return
    }
    if (stopCoordinator !== undefined || coordinatorStarting || config.bindings.length === 0) return
    coordinatorStarting = true
    void startCoordinator()
      .then((stop) => {
        if (stop === undefined) return
        if (pluginDisposed || !clusterActiveLeader()) stop()
        else stopCoordinator = stop
      })
      .catch((error: unknown) => {
        log(`coordinator could not start: ${error instanceof Error ? error.message : 'error'}`)
      })
      .finally(() => {
        coordinatorStarting = false
      })
  }

  whenService('remoteAgentsCluster', (owner) => {
    const cluster = owner.get('remoteAgentsCluster') as IssueClusterService | undefined
    if (cluster === undefined || typeof cluster.registerPeerRpc !== 'function') return
    let enabled = clusterExpected
    try {
      enabled = enabled || cluster.status().configured === true
    } catch {
      enabled = clusterExpected
    }
    if (!enabled) return
    const managedSessions = new Set<string>()
    useEffect(owner, () =>
      installClusterWorker({
        cluster,
        get,
        maxTasksPerPc: config.maxActiveItems,
        getEngine: () => engineRef,
        onManagedSession: (sessionId) => {
          managedSessions.add(sessionId)
        },
      }),
    )
    whenService('tools', (toolsOwner) => registerPublishTool(toolsOwner))
    const notifications = new Map<string, ReturnType<typeof setTimeout>>()
    const offNotifications = host.on?.call(ctx, 'session/event', (session: unknown) => {
      const id = (session as { id?: unknown } | undefined)?.id
      if (typeof id !== 'string' || !managedSessions.has(id)) return
      const existing = notifications.get(id)
      if (existing !== undefined) clearTimeout(existing)
      const timer = setTimeout(() => {
        notifications.delete(id)
        void notifySessionPeers(cluster, id)
      }, 100)
      timer.unref?.()
      notifications.set(id, timer)
    })
    if (offNotifications !== undefined) {
      dispose.push(() => {
        offNotifications()
        for (const timer of notifications.values()) clearTimeout(timer)
        notifications.clear()
      })
    }
    if (clusterExpected) {
      const off =
        typeof cluster.subscribe === 'function' ? cluster.subscribe(() => syncLeader()) : undefined
      syncLeader()
      useEffect(owner, () => () => {
        off?.()
        const stop = stopCoordinator
        stopCoordinator = undefined
        stop?.()
      })
    }
  })

  async function startCoordinator(): Promise<(() => void) | undefined> {
    if (config.bindings.length === 0) return undefined
    const root =
      config.stateDir ??
      join(homedir(), '.dsh', 'openspec-issues', config.coordinatorId ?? 'default')
    let lease: OwnerLease
    try {
      lease = await acquireOwner(root, { ownerId: config.coordinatorId ?? 'openspec-issues' })
    } catch (error) {
      log(error instanceof Error ? error.message : 'ownership could not be acquired')
      return undefined
    }
    let started = false
    const localDispose: Array<() => void> = []
    let stopped = false
    try {
      const store = new StateStore(join(root, 'state.json'))
      const tokenFor = async (ref: string): Promise<string> => {
        const credentials = get('credentials') as CredentialsLike | undefined
        const record = await credentials?.readRecord(ref)
        if (record?.kind !== 'api-key' || typeof record.key !== 'string' || record.key === '') {
          throw new Error('bot credential is unavailable')
        }
        return record.key
      }
      const state = store.read()
      const ownedBindingIds = new Set(Object.values(state.items).map((item) => item.bindingId))
      const savedBindings: BindingIdentity[] = []
      const savedActors = new Map<string, string>()
      for (const [id, bindingState] of Object.entries(state.bindings)) {
        if (bindingState.identity !== undefined) savedBindings.push(bindingState.identity)
        if (bindingState.actor !== undefined) savedActors.set(id, bindingState.actor)
      }
      const immutableProblems = new Set([
        ...validateBindingChanges({ bindings: savedBindings }, config, ownedBindingIds),
        ...validateBindingItems(Object.values(state.items), config),
      ])
      if (immutableProblems.size > 0) {
        for (const problem of immutableProblems) log(problem)
        return
      }
      const clustered = config.cluster || clusterConfigured()
      const registered = registeredWorkspaceIds(get)
      if (!clustered && registered === undefined) {
        log('workspace registry is unavailable; no binding scans')
        return
      }
      const workspaceBindings: BindingConfig[] = []
      for (const binding of config.bindings) {
        if (clustered || registered?.has(binding.workspaceId) === true) {
          workspaceBindings.push(binding)
        } else {
          log(`binding "${binding.id}" names unregistered workspace "${binding.workspaceId}"`)
        }
      }
      if (workspaceBindings.length === 0) return

      const bindingAdapters = new Map<string, ProviderAdapter>()
      const rejectedBindings = new Set<string>()
      for (const binding of workspaceBindings) {
        try {
          bindingAdapters.set(
            binding.id,
            binding.provider === 'github'
              ? new GitHubAdapter({
                  transport: fetchTransport(),
                  getToken: () => tokenFor(binding.credentialRef),
                  server: binding.server,
                  assertOwnerCurrent: () => lease.assertCurrent(),
                })
              : new OneDevAdapter(
                  new OneDevHttpBackend({
                    transport: fetchTransport(),
                    getToken: () => tokenFor(binding.credentialRef),
                    server: binding.server,
                    assertOwnerCurrent: () => lease.assertCurrent(),
                  }),
                ),
          )
        } catch (error) {
          rejectedBindings.add(binding.id)
          log(
            `binding "${binding.id}" provider configuration is invalid: ${error instanceof Error ? error.message : 'error'}`,
          )
        }
      }
      for (const id of rejectedBindings) {
        if (ownedBindingIds.has(id)) {
          log(`binding "${id}" still owns work and its provider configuration is invalid`)
          return
        }
      }
      const configuredBindings = workspaceBindings.filter(
        (binding) => !rejectedBindings.has(binding.id),
      )
      if (configuredBindings.length === 0) return
      const verifiedActors = new Map<string, string>()
      const failedActors = new Set<string>()
      for (const binding of configuredBindings) {
        try {
          const actor = await bindingAdapters.get(binding.id)?.getActor()
          if (typeof actor !== 'string' || actor.trim() === '') throw new Error('actor is empty')
          verifiedActors.set(binding.id, actor)
        } catch (error) {
          failedActors.add(binding.id)
          log(
            `binding "${binding.id}" bot actor could not be verified: ${error instanceof Error ? error.message : 'error'}`,
          )
        }
      }
      for (const id of failedActors) {
        bindingAdapters.delete(id)
        if (ownedBindingIds.has(id)) {
          log(`binding "${id}" still owns work and its bot actor could not be verified`)
          return
        }
      }
      const activeBindings = configuredBindings.filter((binding) => !failedActors.has(binding.id))
      if (activeBindings.length === 0) return
      const activeConfig: ResolvedConfig = { ...config, bindings: activeBindings }
      const actorProblems = validateBindingChanges(
        { bindings: savedBindings },
        activeConfig,
        ownedBindingIds,
        { previous: savedActors, current: verifiedActors },
      )
      if (actorProblems.length > 0) {
        for (const problem of actorProblems) log(problem)
        return
      }
      store.update((draft) => {
        for (const binding of activeBindings) {
          const previous = draft.bindings[binding.id] ?? {}
          draft.bindings[binding.id] = {
            ...previous,
            identity: {
              id: binding.id,
              provider: binding.provider,
              server: binding.server,
              scope: binding.scope,
              nodeId: binding.nodeId,
              workspaceId: binding.workspaceId,
              targetBranch: binding.targetBranch,
              agentPreset: binding.agentPreset,
            },
            actor: verifiedActors.get(binding.id) as string,
          }
        }
      })
      const sessions = new RoutingSessionDriver({
        local: new HostSessionDriver(get, () => lease.assertCurrent()),
        getCluster: clusterService,
        localNodeId: currentLocalNodeId,
      })
      const placement = new AdaptivePlacement({
        getCluster: clusterService,
        localCatalog: (nodeId) => localWorkspaceCatalog(get, config.maxActiveItems, nodeId),
        requireCluster: config.cluster,
      })
      const engine = new OpenspecIssuesEngine({
        store,
        bindingAdapters,
        bindings: activeBindings,
        sessions,
        coordinatorId: config.coordinatorId ?? 'openspec-issues',
        maxActiveItems: config.maxActiveItems,
        placement,
        assertOwnerCurrent: () => lease.assertCurrent(),
      })
      engineRef = engine
      const reconciler = new Reconciler({
        config: activeConfig,
        bindingAdapters,
        engine,
        store,
        assertOwnerCurrent: () => lease.assertCurrent(),
      })
      whenService('tools', (owner) => registerPublishTool(owner))

      whenService('commands', (owner) => {
        if (stopped) return
        const commands = owner.get('commands') as CommandsLike | undefined
        if (commands === undefined || typeof commands.register !== 'function') return
        const handler = commandHandler({ engine, reconciler })
        localDispose.push(
          commands.register({
            definitionId: COMMAND_DEFINITION_ID,
            name: 'openspec-issues',
            description: 'Inspect or operate issue-driven OpenSpec orchestration',
            input: { hint: COMMAND_USAGE.replace('usage: /openspec-issues ', '') },
            handler,
          }),
        )
      })

      const on = host.on
      const off = on?.call(ctx, 'session/event', (session: unknown) => {
        const id = (session as { id?: unknown } | undefined)?.id
        if (typeof id === 'string') void engine.syncSession(id)
      })
      if (off !== undefined) localDispose.push(off)

      provideStatus()

      reconciler.start()
      started = true
      return () => {
        stopped = true
        reconciler.stop()
        for (const disposer of localDispose.splice(0)) disposer()
        engineRef = undefined
        lease.release()
      }
    } finally {
      if (!started) lease.release()
    }
  }

  const effect = ctx.effect
  if (effect !== undefined) {
    effect(() => () => {
      pluginDisposed = true
      const stop = stopCoordinator
      stopCoordinator = undefined
      stop?.()
      for (const disposer of dispose.splice(0)) disposer()
    })
  }
  if (!clusterExpected) {
    if (config.bindings.length === 0) return
    const stop = await startCoordinator()
    if (stop === undefined) return
    if (pluginDisposed) {
      stop()
      return
    }
    stopCoordinator = stop
  }
}
