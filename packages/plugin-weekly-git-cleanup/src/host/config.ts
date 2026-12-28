import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import z from '@deepseek-ai/schemastery'

/** Row configuration accepted by the weekly cleanup plugin. */
export interface Config {
  /** ISO weekday 1-7 of the weekly rule; defaults to Monday. */
  weekday?: number
  /** Local wall-clock time (`HH:MM` or `HH:MM:SS`); defaults to `04:00:00`. */
  time?: string
  /** IANA time zone of the weekly rule; defaults to `Europe/Moscow`. */
  timeZone?: string
  /** Directory of the first created Session; omission uses the Host project directory. */
  cwd?: string
  /** Agent preset of the first created Session; omission uses the Host default preset. */
  agentPreset?: string
  /** Absolute path of the effective DSH JSON Workspace registry. */
  workspaceRegistryFile?: string
  /** Force-remove linked worktrees idle for at least this many days; defaults to 28 (4 weeks). */
  forceWorktreeDays?: number
}

/** Resolved configuration used to create the task and render its prompt. */
export interface Options {
  readonly weekday: number
  readonly time: string
  readonly timeZone: string
  readonly cwd?: string
  readonly agentPreset?: string
  readonly workspaceRegistryFile: string
  readonly forceWorktreeDays: number
}

export const DEFAULT_WEEKDAY = 1
export const DEFAULT_TIME = '04:00:00'
export const DEFAULT_TIME_ZONE = 'Europe/Moscow'
export const DEFAULT_FORCE_WORKTREE_DAYS = 28
export const MIN_FORCE_WORKTREE_DAYS = 1
export const MAX_FORCE_WORKTREE_DAYS = 365

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function optionalNonEmpty(value: unknown, key: string): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`weekly-git-cleanup: "${key}" must be a non-empty string when present`)
  }
  return value.trim()
}

function unwrapVolatile(value: unknown): unknown {
  if (
    typeof value === 'object' &&
    value !== null &&
    'get' in value &&
    typeof (value as { get?: unknown }).get === 'function'
  ) {
    return (value as { get(): unknown }).get()
  }
  return value
}

function normalizeForceWorktreeDays(value: unknown): number {
  if (value === undefined) return DEFAULT_FORCE_WORKTREE_DAYS
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < MIN_FORCE_WORKTREE_DAYS ||
    value > MAX_FORCE_WORKTREE_DAYS
  ) {
    throw new Error(
      `weekly-git-cleanup: "forceWorktreeDays" must be an integer ${MIN_FORCE_WORKTREE_DAYS}-${MAX_FORCE_WORKTREE_DAYS}`,
    )
  }
  return value
}

function normalizeTime(value: unknown): string {
  if (value === undefined) return DEFAULT_TIME
  if (typeof value !== 'string') {
    throw new Error('weekly-git-cleanup: "time" must be HH:MM or HH:MM:SS')
  }
  const match = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/u.exec(value.trim())
  if (match === null) {
    throw new Error('weekly-git-cleanup: "time" must be HH:MM or HH:MM:SS')
  }
  return `${match[1]}:${match[2]}:${match[3] ?? '00'}`
}

function normalizeTimeZone(value: unknown): string {
  if (value === undefined) return DEFAULT_TIME_ZONE
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error('weekly-git-cleanup: "timeZone" must be an IANA time zone')
  }
  const zone = value.trim()
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone }).format(0)
  } catch {
    throw new Error(`weekly-git-cleanup: unknown time zone "${zone}"`)
  }
  return zone
}

/**
 * Resolve config with explicit defaults and reject malformed values before
 * any task is created. Machine-local paths come from the config or environment,
 * never from tracked defaults.
 */
export function resolveConfig(
  raw: unknown = {},
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): Options {
  if (raw === undefined) raw = {}
  if (!isRecord(raw)) throw new Error('weekly-git-cleanup: config must be an object')
  const weekday = raw.weekday ?? DEFAULT_WEEKDAY
  if (typeof weekday !== 'number' || !Number.isInteger(weekday) || weekday < 1 || weekday > 7) {
    throw new Error('weekly-git-cleanup: "weekday" must be an ISO weekday 1-7')
  }
  const cwd = optionalNonEmpty(raw.cwd, 'cwd')
  const agentPreset = optionalNonEmpty(raw.agentPreset, 'agentPreset')
  const configuredRegistry = optionalNonEmpty(raw.workspaceRegistryFile, 'workspaceRegistryFile')
  const forceWorktreeDays = normalizeForceWorktreeDays(unwrapVolatile(raw.forceWorktreeDays))
  if (configuredRegistry !== undefined && !isAbsolute(configuredRegistry)) {
    throw new Error('weekly-git-cleanup: "workspaceRegistryFile" must be an absolute path')
  }
  const dshHome = env.DSH_HOME?.trim() || join(home, '.dsh')
  return {
    weekday,
    time: normalizeTime(raw.time),
    timeZone: normalizeTimeZone(raw.timeZone),
    ...(cwd === undefined ? {} : { cwd }),
    ...(agentPreset === undefined ? {} : { agentPreset }),
    workspaceRegistryFile: configuredRegistry ?? join(dshHome, 'storages', 'workspace.json'),
    forceWorktreeDays,
  }
}

/** Cordis schema hook consumed by the Plugins page configuration form. */
const configSchema: ReturnType<typeof z.object> = z.object({
  weekday: z
    .number()
    .step(1)
    .min(1)
    .max(7)
    .default(DEFAULT_WEEKDAY)
    .description('ISO weekday 1-7 of the weekly cleanup task'),
  time: z.string().default(DEFAULT_TIME).description('Local wall-clock time HH:MM or HH:MM:SS'),
  timeZone: z
    .string()
    .default(DEFAULT_TIME_ZONE)
    .description('IANA time zone of the weekly cleanup task'),
  cwd: z.string().description('Directory of the first created Session'),
  agentPreset: z.string().description('Agent preset of the first created Session'),
  workspaceRegistryFile: z
    .string()
    .description('Absolute path of the effective DSH JSON Workspace registry'),
  forceWorktreeDays: z
    .number()
    .step(1)
    .min(MIN_FORCE_WORKTREE_DAYS)
    .max(MAX_FORCE_WORKTREE_DAYS)
    .default(DEFAULT_FORCE_WORKTREE_DAYS)
    .volatile()
    .description(
      'Force-remove linked worktrees with no confirmed activity for at least this many days (default 28 = 4 weeks)',
    ),
})

export const Config: ReturnType<typeof z.object> = configSchema
