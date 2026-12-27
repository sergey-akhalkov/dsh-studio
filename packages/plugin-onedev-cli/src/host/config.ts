import { TodError } from './types.js'

export const DEFAULT_REFRESH_HOURS = 6
export const DEFAULT_TIMEOUT_MS = 120_000
export const MAX_TIMEOUT_MS = 900_000
export const DEFAULT_MAX_OUTPUT_BYTES = 32_768
export const HARD_CAPTURE_BYTES = 262_144

export type WritePolicy = 'allow' | 'ask' | 'deny'
export type PathMode = 'process' | 'none'

export interface TodPluginConfig {
  autoInstall?: boolean
  autoUpdate?: boolean
  refreshHours?: number
  executable?: string
  cacheDir?: string
  pathMode?: PathMode
  writePolicy?: WritePolicy
  timeoutMs?: number
  maxOutputBytes?: number
}

export interface ResolvedTodConfig {
  autoInstall: boolean
  autoUpdate: boolean
  refreshHours: number
  executable?: string
  cacheDir?: string
  pathMode: PathMode
  writePolicy: WritePolicy
  timeoutMs: number
  maxOutputBytes: number
}

const KNOWN_CONFIG_KEYS = new Set([
  'autoInstall',
  'autoUpdate',
  'refreshHours',
  'executable',
  'cacheDir',
  'pathMode',
  'writePolicy',
  'timeoutMs',
  'maxOutputBytes',
])

function invalid(message: string): never {
  throw new TodError(`invalid onedev-cli config: ${message}`, 'TOD_INVALID_CONFIG')
}

function optionalBoolean(value: unknown, name: string, fallback: boolean): boolean {
  if (value === undefined) return fallback
  if (typeof value !== 'boolean') invalid(`${name} must be a boolean`)
  return value
}

function optionalString(value: unknown, name: string): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.trim() === '')
    invalid(`${name} must be a non-empty string`)
  return value
}

function boundedInteger(value: unknown, name: string, fallback: number, maximum: number): number {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0 || value > maximum)
    invalid(`${name} must be a positive integer no greater than ${maximum}`)
  return value
}

/** Validate the row configuration and fill the documented defaults. */
export function resolveTodConfig(input: unknown = {}): ResolvedTodConfig {
  if (typeof input !== 'object' || input === null || Array.isArray(input))
    invalid('configuration must be an object')
  const raw = input as Record<string, unknown>
  for (const key of Object.keys(raw))
    if (!KNOWN_CONFIG_KEYS.has(key)) invalid(`unknown option "${key}"`)
  const refreshHours = raw.refreshHours === undefined ? DEFAULT_REFRESH_HOURS : raw.refreshHours
  if (typeof refreshHours !== 'number' || !Number.isFinite(refreshHours) || refreshHours <= 0)
    invalid('refreshHours must be a positive finite number')
  const pathMode = raw.pathMode ?? 'process'
  if (pathMode !== 'process' && pathMode !== 'none') invalid('pathMode must be "process" or "none"')
  const writePolicy = raw.writePolicy ?? 'allow'
  if (writePolicy !== 'allow' && writePolicy !== 'ask' && writePolicy !== 'deny')
    invalid('writePolicy must be "allow", "ask", or "deny"')
  const executable = optionalString(raw.executable, 'executable')
  const cacheDir = optionalString(raw.cacheDir, 'cacheDir')
  return {
    autoInstall: optionalBoolean(raw.autoInstall, 'autoInstall', true),
    autoUpdate: optionalBoolean(raw.autoUpdate, 'autoUpdate', true),
    refreshHours,
    ...(executable === undefined ? {} : { executable }),
    ...(cacheDir === undefined ? {} : { cacheDir }),
    pathMode,
    writePolicy,
    timeoutMs: boundedInteger(raw.timeoutMs, 'timeoutMs', DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS),
    maxOutputBytes: boundedInteger(
      raw.maxOutputBytes,
      'maxOutputBytes',
      DEFAULT_MAX_OUTPUT_BYTES,
      HARD_CAPTURE_BYTES,
    ),
  }
}
