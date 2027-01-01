import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import z from '@deepseek-ai/schemastery'
export type ProviderKind = 'github' | 'onedev'
export interface BindingIdentity {
  readonly id: string
  readonly provider: ProviderKind
  readonly server: string
  readonly scope: string
  readonly nodeId: string
  readonly workspaceId: string
  readonly targetBranch: string
  readonly agentPreset: string
}
export interface BindingConfig extends BindingIdentity {
  readonly credentialRef: string
  readonly maintainers: readonly string[]
}
export interface Config {
  scanIntervalSeconds?: number
  fullSweepSeconds?: number
  maxActiveItems?: number
  cluster?: boolean
  remoteAgentsStateDir?: string
  coordinatorId?: string
  stateDir?: string
  bindings?: readonly BindingConfig[]
}
export interface ResolvedConfig {
  readonly scanIntervalSeconds: number
  readonly fullSweepSeconds: number
  readonly maxActiveItems: number
  readonly cluster: boolean
  readonly remoteAgentsStateDir: string
  readonly coordinatorId?: string
  readonly stateDir?: string
  readonly bindings: readonly BindingConfig[]
}
export const DEFAULT_SCAN_INTERVAL_SECONDS = 300
export const DEFAULT_FULL_SWEEP_SECONDS = 3600
export const DEFAULT_MAX_ACTIVE_ITEMS = 1
export const MIN_SCAN_INTERVAL_SECONDS = 60
export const MAX_SCAN_INTERVAL_SECONDS = 3600
function recordOf(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('openspec-issues: configuration must be an object')
  }
  return value as Record<string, unknown>
}
function text(value: unknown, key: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`openspec-issues: "${key}" must be a non-empty string`)
  }
  return value.trim()
}
function optionalText(value: unknown, key: string): string | undefined {
  if (value === undefined || value === null || value === '') return undefined
  return text(value, key)
}
function integer(value: unknown, key: string, fallback: number, min: number, max: number): number {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(
      `openspec-issues: "${key}" must be an integer from ${String(min)} to ${String(max)}`,
    )
  }
  return value
}
function parseBinding(value: unknown, index: number): BindingConfig {
  const raw = recordOf(value)
  const provider = text(raw.provider, `bindings[${String(index)}].provider`)
  if (provider !== 'github' && provider !== 'onedev') {
    throw new Error(
      `openspec-issues: "bindings[${String(index)}].provider" must be github or onedev`,
    )
  }
  const maintainers = raw.maintainers
  if (
    !Array.isArray(maintainers) ||
    maintainers.length === 0 ||
    maintainers.some((actor) => typeof actor !== 'string' || actor.trim() === '')
  ) {
    throw new Error(
      `openspec-issues: "bindings[${String(index)}].maintainers" must name at least one actor`,
    )
  }
  return {
    id: text(raw.id, `bindings[${String(index)}].id`),
    provider,
    server: text(raw.server, `bindings[${String(index)}].server`),
    scope: text(raw.scope, `bindings[${String(index)}].scope`),
    nodeId: optionalText(raw.nodeId, `bindings[${String(index)}].nodeId`) ?? 'local',
    workspaceId: text(raw.workspaceId, `bindings[${String(index)}].workspaceId`),
    targetBranch: text(raw.targetBranch, `bindings[${String(index)}].targetBranch`),
    agentPreset: text(raw.agentPreset, `bindings[${String(index)}].agentPreset`),
    credentialRef: text(raw.credentialRef, `bindings[${String(index)}].credentialRef`),
    maintainers: [...new Set(maintainers.map((actor) => (actor as string).trim()))],
  }
}
/** Validate and normalize owner input. No service, secret or provider is read here. */
export function resolveConfig(raw: unknown, previous?: ResolvedConfig): ResolvedConfig {
  const value = raw === undefined || raw === null ? {} : recordOf(raw)
  const scanIntervalSeconds = integer(
    value.scanIntervalSeconds,
    'scanIntervalSeconds',
    DEFAULT_SCAN_INTERVAL_SECONDS,
    MIN_SCAN_INTERVAL_SECONDS,
    MAX_SCAN_INTERVAL_SECONDS,
  )
  const fullSweepSeconds = integer(
    value.fullSweepSeconds,
    'fullSweepSeconds',
    DEFAULT_FULL_SWEEP_SECONDS,
    scanIntervalSeconds,
    86400,
  )
  const maxActiveItems = integer(
    value.maxActiveItems,
    'maxActiveItems',
    DEFAULT_MAX_ACTIVE_ITEMS,
    1,
    64,
  )
  if (value.cluster !== undefined && typeof value.cluster !== 'boolean') {
    throw new Error('openspec-issues: "cluster" must be a boolean')
  }
  const cluster = value.cluster === true
  let remoteAgentsStateDir: string
  if (value.remoteAgentsStateDir === undefined) {
    remoteAgentsStateDir = resolve(
      join(process.env.DSH_HOME?.trim() || join(homedir(), '.dsh'), 'remote-agents'),
    )
  } else {
    if (
      typeof value.remoteAgentsStateDir !== 'string' ||
      value.remoteAgentsStateDir.trim() === '' ||
      !isAbsolute(value.remoteAgentsStateDir.trim())
    ) {
      throw new Error('openspec-issues: "remoteAgentsStateDir" must be an absolute path')
    }
    remoteAgentsStateDir = resolve(value.remoteAgentsStateDir.trim())
  }
  const bindingsRaw = value.bindings ?? []
  if (!Array.isArray(bindingsRaw)) {
    throw new Error('openspec-issues: "bindings" must be an array')
  }
  const bindings = bindingsRaw.map(parseBinding)
  const ids = new Set<string>()
  const scopes = new Set<string>()
  for (const binding of bindings) {
    if (ids.has(binding.id)) {
      throw new Error(`openspec-issues: duplicate binding id "${binding.id}"`)
    }
    ids.add(binding.id)
    const scope = `${binding.provider}\0${binding.server.toLowerCase()}\0${binding.scope}`
    if (scopes.has(scope)) {
      throw new Error(
        `openspec-issues: duplicate tracker scope "${binding.provider}:${binding.server}/${binding.scope}"`,
      )
    }
    scopes.add(scope)
  }
  const resolved: ResolvedConfig = {
    scanIntervalSeconds,
    fullSweepSeconds,
    maxActiveItems,
    cluster,
    remoteAgentsStateDir,
    ...(optionalText(value.coordinatorId, 'coordinatorId') === undefined
      ? {}
      : { coordinatorId: optionalText(value.coordinatorId, 'coordinatorId') }),
    ...(optionalText(value.stateDir, 'stateDir') === undefined
      ? {}
      : { stateDir: optionalText(value.stateDir, 'stateDir') }),
    bindings,
  }
  if (previous !== undefined) {
    const immutable = validateBindingChanges(previous, resolved)
    if (immutable.length > 0) {
      throw new Error(`openspec-issues: ${immutable.join('; ')}`)
    }
  }
  return resolved
}
/**
 * Runtime tuning and credential rotation do not change work identity. With
 * persisted items, an owning binding cannot be removed or moved to another
 * scope, workspace, target or preset.
 */
export function validateBindingChanges(
  previous: { readonly bindings: readonly BindingIdentity[] },
  next: ResolvedConfig,
  ownedBindingIds: ReadonlySet<string> = new Set(),
  actors: {
    readonly previous?: ReadonlyMap<string, string>
    readonly current?: ReadonlyMap<string, string>
  } = {},
): string[] {
  const problems: string[] = []
  const nextById = new Map(next.bindings.map((binding) => [binding.id, binding]))
  const previousIds = new Set(previous.bindings.map((binding) => binding.id))
  for (const before of previous.bindings) {
    const after = nextById.get(before.id)
    if (after === undefined) {
      if (ownedBindingIds.has(before.id)) {
        problems.push(`binding "${before.id}" still owns work and cannot be removed`)
      }
      continue
    }
    if (!ownedBindingIds.has(before.id)) continue
    for (const key of [
      'provider',
      'server',
      'scope',
      'nodeId',
      'workspaceId',
      'targetBranch',
      'agentPreset',
    ] as const) {
      if (before[key] !== after[key]) {
        problems.push(`binding "${before.id}" ${key} is immutable while it owns work`)
      }
    }
  }
  for (const id of ownedBindingIds) {
    if (!nextById.has(id) && !previousIds.has(id)) {
      problems.push(`binding "${id}" still owns work and cannot be removed`)
    }
  }
  if (actors.previous !== undefined) {
    for (const [id, before] of actors.previous) {
      const after = actors.current?.get(id)
      if (nextById.has(id) && after !== undefined && after !== before) {
        problems.push(`binding "${id}" credential belongs to a different bot actor`)
      }
    }
  }
  return problems
}
/** Work items pin their owning binding's workspace and preset even before saved identities exist. */
export function validateBindingItems(
  items: Iterable<{
    readonly bindingId: string
    readonly workspaceId: string
    readonly agentPreset: string
  }>,
  next: ResolvedConfig,
): string[] {
  const byId = new Map(next.bindings.map((binding) => [binding.id, binding]))
  const problems = new Set<string>()
  for (const item of items) {
    const binding = byId.get(item.bindingId)
    if (binding === undefined) {
      problems.add(`binding "${item.bindingId}" still owns work and cannot be removed`)
      continue
    }
    if (item.workspaceId !== binding.workspaceId) {
      problems.add(`binding "${item.bindingId}" workspace is immutable while it owns work`)
    }
    if (item.agentPreset !== binding.agentPreset) {
      problems.add(`binding "${item.bindingId}" agentPreset is immutable while it owns work`)
    }
  }
  return [...problems]
}
const bindingSchema = z.object({
  id: z.string().required(),
  provider: z.string().required(),
  server: z.string().required(),
  scope: z.string().required(),
  nodeId: z.string().default('local'),
  workspaceId: z.string().required(),
  targetBranch: z.string().required(),
  agentPreset: z.string().required(),
  credentialRef: z.string().required(),
  maintainers: z.array(z.string()).required(),
})
export const Config: ReturnType<typeof z.object> = z.object({
  scanIntervalSeconds: z.number().default(DEFAULT_SCAN_INTERVAL_SECONDS),
  fullSweepSeconds: z.number().default(DEFAULT_FULL_SWEEP_SECONDS),
  maxActiveItems: z
    .number()
    .default(DEFAULT_MAX_ACTIVE_ITEMS)
    .description(
      'Maximum concurrent OpenSpec issue tasks on one PC, independent of other sessions',
    ),
  cluster: z
    .boolean()
    .default(false)
    .description('Allow cluster-only coordination without a local workspace'),
  remoteAgentsStateDir: z
    .string()
    .description('Remote Agents state directory used to detect cluster setup'),
  coordinatorId: z.string(),
  stateDir: z.string(),
  bindings: z.array(bindingSchema).default([]),
})
