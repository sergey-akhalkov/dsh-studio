import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { type AutomationPolicyRuntime, installAutomationPolicy } from './automation-policy.js'
import { SessionSpawnAuthority } from './grant-authority.js'
import {
  type ConnectionLike,
  registerOwnerAccessRoutes,
} from './owner-access.js'
import { OwnerConsentService, type UserQuestionsLike } from './owner-consent.js'
import {
  registerRootSessionTools,
  type SessionControllerLike,
  type SessionQueryLike,
  type SessionsLike,
  SessionToolsHost,
  type WorkspaceRegistryLike,
} from './session-tools.js'
import type { RemoteRootSessionTransport } from './types.js'

export const name = '@dsh-studio/plugin-session-tools'

export const inject: readonly string[] = []

interface HostLogger {
  info?(message: string): void
  warn?(message: string): void
}

interface HostContextLike {
  get(name: string): unknown
  inject?(names: readonly string[], callback: (owner: HostContextLike) => void): unknown
  effect?(callback: () => () => void, label?: string): unknown
  provide?(name: string, value: unknown): unknown
  logger?(name?: string): HostLogger
}

export interface SessionToolsPluginConfig {
  readonly stateDir?: string
  readonly receiptTimeoutMs?: number
  readonly profileId?: string
  readonly instanceId?: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

function resolveConfig(raw: unknown): SessionToolsPluginConfig {
  if (!isRecord(raw)) return {}
  return {
    ...(nonEmptyString(raw.stateDir) ? { stateDir: raw.stateDir.trim() } : {}),
    ...(typeof raw.receiptTimeoutMs === 'number' &&
    Number.isSafeInteger(raw.receiptTimeoutMs) &&
    raw.receiptTimeoutMs > 0
      ? { receiptTimeoutMs: raw.receiptTimeoutMs }
      : {}),
    ...(nonEmptyString(raw.profileId) ? { profileId: raw.profileId.trim() } : {}),
    ...(nonEmptyString(raw.instanceId) ? { instanceId: raw.instanceId.trim() } : {}),
  }
}

function defaultStateDir(): string {
  const home = process.env.DSH_HOME?.trim()
  return join(home === undefined || home === '' ? join(homedir(), '.dsh') : home, 'session-tools')
}

/** Wire the Host authority, local session tools, and owner-approved Schedule policy binding. */
export function apply(rawCtx: Context, rawConfig?: unknown): void {
  const ctx = rawCtx as unknown as HostContextLike
  const config = resolveConfig(rawConfig)
  const logger = ctx.logger?.('dsh-studio-session-tools') ?? {}
  const stateDir = resolve(config.stateDir ?? defaultStateDir())
  const profileId =
    config.profileId ??
    (nonEmptyString(process.env.DSH_PROFILE) ? process.env.DSH_PROFILE.trim() : 'default')
  const instanceId =
    config.instanceId ??
    (nonEmptyString(process.env.DSH_INSTANCE_ID) ? process.env.DSH_INSTANCE_ID.trim() : 'default')
  const authority = new SessionSpawnAuthority({
    statePath: join(stateDir, 'policies.json'),
    managedChildrenPath: join(stateDir, 'managed-children.json'),
    profileId,
    instanceId,
  })
  const host = new SessionToolsHost({
    authority,
    controller: () => ctx.get('sessionController') as SessionControllerLike | undefined,
    workspaceRegistry: () => ctx.get('workspaceRegistry') as WorkspaceRegistryLike | undefined,
    sessions: () => ctx.get('sessions') as SessionsLike | undefined,
    sessionQuery: () => ctx.get('sessionQuery') as SessionQueryLike | undefined,
    remoteTransport: () =>
      ctx.get('remoteRootSessionTransport') as RemoteRootSessionTransport | undefined,
  })
  const ownerConsent = new OwnerConsentService({
    authority,
    host,
    userQuestions: () => ctx.get('userQuestions') as UserQuestionsLike | undefined,
  })
  ctx.provide?.('sessionSpawnAuthority', authority)
  ctx.provide?.('sessionToolsHost', host)
  let automation: AutomationPolicyRuntime | undefined
  let disposed = false

  const setupAutomation = (owner: HostContextLike): void => {
    if (disposed || automation !== undefined) return
    automation = installAutomationPolicy(owner as never, {
      authority,
      host,
      getSchedule: () => owner.get('schedule') as never,
      ...(config.receiptTimeoutMs === undefined
        ? {}
        : { receiptTimeoutMs: config.receiptTimeoutMs }),
      warn: (message) => logger.warn?.(message),
    })
    owner.effect?.(
      () => () => {
        automation?.dispose()
        automation = undefined
      },
      'session tools automation policy',
    )
  }
  if (typeof ctx.inject === 'function') ctx.inject(['schedule'], setupAutomation)
  else setupAutomation(ctx)

  const registerTools = (owner: HostContextLike): void => {
    const tools = owner.get('tools') as
      | {
          register(definition: unknown): unknown
        }
      | undefined
    if (tools === undefined || typeof tools.register !== 'function') return
    owner.effect?.(
      () => registerRootSessionTools(tools as never, host, { ownerConsent }),
      'root session tools',
    )
  }
  if (typeof ctx.inject === 'function') ctx.inject(['tools'], registerTools)
  else registerTools(ctx)

  const setupOwnerAccessRoutes = (owner: HostContextLike): void => {
    if (disposed) return
    const connection = owner.get('connection') as ConnectionLike | undefined
    if (connection?.fetch === undefined || typeof connection.fetch.register !== 'function') return
    owner.effect?.(
      () => registerOwnerAccessRoutes(connection, ownerConsent),
      'session tools owner access routes',
    )
  }
  if (typeof ctx.inject === 'function') ctx.inject(['connection'], setupOwnerAccessRoutes)
  else setupOwnerAccessRoutes(ctx)

  ctx.effect?.(
    () => () => {
      disposed = true
      automation?.dispose()
      automation = undefined
      ownerConsent.dispose()
      authority.dispose()
    },
    'session tools lifecycle',
  )
}
