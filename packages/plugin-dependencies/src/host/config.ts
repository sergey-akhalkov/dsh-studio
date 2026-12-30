import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import z from '@deepseek-ai/schemastery'

/** Supported maintenance frequencies; every choice runs Monday 09:00 local PC time. */
export type Frequency = 'weekly' | 'biweekly' | 'monthly'

export const FREQUENCIES: readonly Frequency[] = ['weekly', 'biweekly', 'monthly']
export const DEFAULT_FREQUENCY: Frequency = 'weekly'

/** Row configuration accepted by the Dependencies plugin. */
export interface Config {
  /** Maintenance frequency; defaults to weekly. */
  frequency?: Frequency
  /** Explicit selected repository ids; omitted means every local Git repository. */
  repositories?: string[]
  /** Removal id of a removed cluster setup the owner confirmed for standalone mode. */
  standaloneConfirmedFor?: string
  /** Optional absolute override of the Remote agents state directory. */
  remoteAgentsStateDir?: string
}

export interface ResolvedConfig {
  readonly frequency: Frequency
  readonly repositories?: readonly string[]
  readonly standaloneConfirmedFor?: string
  readonly remoteAgentsStateDir: string
  readonly remoteAgentsStateDirExplicit: boolean
  readonly dshHome: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Read a live volatile field reference or a plain value. */
export function readVolatileField<T>(value: unknown): T | undefined {
  if (
    typeof value === 'object' &&
    value !== null &&
    'get' in value &&
    typeof (value as { get?: unknown }).get === 'function'
  ) {
    return (value as { get(): T | undefined }).get()
  }
  return value as T | undefined
}

/** Unwrap the live references produced for volatile schema fields. */
export function unwrapVolatile(value: unknown): unknown {
  const unwrapped = readVolatileField<unknown>(value)
  if (!isRecord(unwrapped)) return unwrapped
  const result: Record<string, unknown> = {}
  for (const [key, field] of Object.entries(unwrapped)) {
    result[key] = readVolatileField(field)
  }
  return result
}

/**
 * Resolve and validate row configuration with explicit defaults. Machine-local
 * paths come from config or environment, never from tracked defaults.
 */
export function resolveConfig(
  rawInput: unknown = {},
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): ResolvedConfig {
  const raw = unwrapVolatile(rawInput ?? {})
  if (!isRecord(raw)) throw new Error('dependencies: config must be an object')

  let frequency: Frequency = DEFAULT_FREQUENCY
  if (raw.frequency !== undefined) {
    if (
      typeof raw.frequency !== 'string' ||
      !(FREQUENCIES as readonly string[]).includes(raw.frequency)
    ) {
      throw new Error('dependencies: "frequency" must be weekly, biweekly, or monthly')
    }
    frequency = raw.frequency as Frequency
  }

  let repositories: string[] | undefined
  if (raw.repositories !== undefined) {
    if (!Array.isArray(raw.repositories)) {
      throw new Error('dependencies: "repositories" must be an array of repository ids')
    }
    const seen = new Set<string>()
    repositories = []
    for (const item of raw.repositories) {
      if (typeof item !== 'string' || item.trim() === '') {
        throw new Error('dependencies: "repositories" must be an array of repository ids')
      }
      const id = item.trim()
      if (seen.has(id)) continue
      seen.add(id)
      repositories.push(id)
    }
  }

  let standaloneConfirmedFor: string | undefined
  if (raw.standaloneConfirmedFor !== undefined && raw.standaloneConfirmedFor !== null) {
    if (typeof raw.standaloneConfirmedFor !== 'string') {
      throw new Error('dependencies: "standaloneConfirmedFor" must be a string')
    }
    const trimmed = raw.standaloneConfirmedFor.trim()
    if (trimmed !== '') standaloneConfirmedFor = trimmed
  }

  const dshHome = resolve(env.DSH_HOME?.trim() || join(home, '.dsh'))
  let remoteAgentsStateDir: string
  let remoteAgentsStateDirExplicit = false
  if (raw.remoteAgentsStateDir === undefined || raw.remoteAgentsStateDir === null) {
    remoteAgentsStateDir = resolve(join(dshHome, 'remote-agents'))
  } else {
    if (typeof raw.remoteAgentsStateDir !== 'string' || raw.remoteAgentsStateDir.trim() === '') {
      throw new Error('dependencies: "remoteAgentsStateDir" must be an absolute path')
    }
    const trimmed = raw.remoteAgentsStateDir.trim()
    if (!isAbsolute(trimmed)) {
      throw new Error('dependencies: "remoteAgentsStateDir" must be an absolute path')
    }
    remoteAgentsStateDir = resolve(trimmed)
    remoteAgentsStateDirExplicit = true
  }

  return {
    frequency,
    ...(repositories === undefined ? {} : { repositories }),
    ...(standaloneConfirmedFor === undefined ? {} : { standaloneConfirmedFor }),
    remoteAgentsStateDir,
    remoteAgentsStateDirExplicit,
    dshHome,
  }
}

const configSchema: ReturnType<typeof z.object> = z.object({
  frequency: z
    .union([z.const('weekly'), z.const('biweekly'), z.const('monthly')])
    .default(DEFAULT_FREQUENCY)
    .volatile()
    .description(
      'Maintenance frequency: weekly (default), biweekly, or monthly; every run is Monday 09:00 local PC time',
    ),
  repositories: z
    .array(z.string())
    .default(undefined as unknown as string[])
    .volatile()
    .description('Selected logical repository ids; absent means every local Git repository'),
  standaloneConfirmedFor: z
    .string()
    .volatile()
    .description('Removal id of a removed cluster setup explicitly confirmed for standalone mode'),
  remoteAgentsStateDir: z
    .string()
    .volatile()
    .description(
      'Optional absolute Remote agents state directory override when no active placement service is available',
    ),
})

/** Cordis schema hook consumed by the Plugins page configuration form. */
export const Config: ReturnType<typeof z.object> = configSchema
