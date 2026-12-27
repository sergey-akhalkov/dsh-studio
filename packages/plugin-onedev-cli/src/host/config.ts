import z from '@deepseek-ai/schemastery'
import { isValidTodAccessToken } from './shared.js'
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
  /** Owner-saved OneDev server URL; volatile native setting. */
  serverUrl?: string
  /** Legacy owner-saved token; migrated to DSH credentials and hidden from the form. */
  accessToken?: string
  /** Optional trust-certs PEM file path; volatile native setting. */
  trustCertsFile?: string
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
  serverUrl?: string
  accessToken?: string
  trustCertsFile?: string
}

/** The live owner-saved OneDev connection overrides applied to tod children. */
export interface TodCredentialSettings {
  readonly serverUrl?: string
  readonly accessToken?: string
  /** Where the effective token came from; omitted sources read as legacy plugin settings. */
  readonly accessTokenSource?: 'dsh-credentials' | 'plugin-settings'
  readonly trustCertsFile?: string
}

/** Settings are read per child; legacy callers may return a direct object. */
export type TodCredentialsProvider = () => TodCredentialSettings | Promise<TodCredentialSettings>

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
  'serverUrl',
  'accessToken',
  'trustCertsFile',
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

function optionalAuthString(value: unknown, name: string): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string') invalid(`${name} must be a string`)
  return value
}

function boundedInteger(value: unknown, name: string, fallback: number, maximum: number): number {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0 || value > maximum)
    invalid(`${name} must be a positive integer no greater than ${maximum}`)
  return value
}

function trimmed(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  const next = value.trim()
  return next === '' ? undefined : next
}

/** Normalize an http(s) origin; userinfo, paths, queries, and fragments are rejected. */
export function normalizeServerOrigin(value: string): string | undefined {
  try {
    const url = new URL(value)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
    if (url.username !== '' || url.password !== '') return undefined
    if ((url.pathname !== '' && url.pathname !== '/') || url.search !== '' || url.hash !== '')
      return undefined
    return url.origin
  } catch {
    return undefined
  }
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

  const rawServerUrl = optionalAuthString(raw.serverUrl, 'serverUrl')
  const serverUrlInput = trimmed(rawServerUrl)
  const serverUrl = serverUrlInput === undefined ? undefined : normalizeServerOrigin(serverUrlInput)
  if (serverUrlInput !== undefined && serverUrl === undefined)
    invalid('serverUrl must be an http(s) origin without credentials, path, query, or fragment')
  const rawAccessToken = optionalAuthString(raw.accessToken, 'accessToken')
  const accessToken = rawAccessToken === '' ? undefined : rawAccessToken
  if (accessToken !== undefined && !isValidTodAccessToken(accessToken))
    invalid('accessToken must not contain whitespace or control characters')
  const rawTrustCertsFile = optionalAuthString(raw.trustCertsFile, 'trustCertsFile')
  const trustCertsFile = trimmed(rawTrustCertsFile)
  if (trustCertsFile !== undefined && /[\0\r\n]/u.test(trustCertsFile))
    invalid('trustCertsFile must not contain NUL or line breaks')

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
    ...(serverUrl === undefined ? {} : { serverUrl }),
    ...(accessToken === undefined ? {} : { accessToken }),
    ...(trustCertsFile === undefined ? {} : { trustCertsFile }),
  }
}

function readVolatileField<T>(value: unknown): T | undefined {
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

/**
 * Unwrap the live references produced for volatile schema fields. Plain values
 * used by tests and direct apply callers pass through unchanged.
 */
export function unwrapTodConfig(config: unknown = {}): TodPluginConfig {
  const raw = (typeof config === 'object' && config !== null ? config : {}) as Record<
    string,
    unknown
  >
  return {
    ...raw,
    serverUrl: readVolatileField<string>(raw.serverUrl),
    accessToken: readVolatileField<string>(raw.accessToken),
    trustCertsFile: readVolatileField<string>(raw.trustCertsFile),
  } as TodPluginConfig
}

/** Extract the currently saved nonblank connection overrides for child calls. */
export function credentialSettingsOf(config: Partial<TodPluginConfig>): TodCredentialSettings {
  const serverUrl = trimmed(typeof config.serverUrl === 'string' ? config.serverUrl : undefined)
  const accessToken =
    typeof config.accessToken === 'string' && config.accessToken !== ''
      ? config.accessToken
      : undefined
  const trustCertsFile = trimmed(
    typeof config.trustCertsFile === 'string' ? config.trustCertsFile : undefined,
  )
  return {
    ...(serverUrl === undefined ? {} : { serverUrl }),
    ...(accessToken === undefined
      ? {}
      : { accessToken, accessTokenSource: 'plugin-settings' as const }),
    ...(trustCertsFile === undefined ? {} : { trustCertsFile }),
  }
}

/** Compare two saved-credential snapshots without exposing their values. */
export function sameCredentialSettings(
  left: TodCredentialSettings,
  right: TodCredentialSettings,
): boolean {
  return (
    left.serverUrl === right.serverUrl &&
    left.accessToken === right.accessToken &&
    (left.accessTokenSource ?? 'plugin-settings') ===
      (right.accessTokenSource ?? 'plugin-settings') &&
    left.trustCertsFile === right.trustCertsFile
  )
}

/**
 * Cordis Config schema for the profile row. Only the volatile authentication
 * fields appear in the native Plugins settings form; existing runtime options
 * keep their ordinary configuration semantics.
 */
const configSchema: ReturnType<typeof z.object> = z.object({
  autoInstall: z
    .boolean()
    .default(true)
    .description('Acquire a managed tod runtime when none is usable'),
  autoUpdate: z.boolean().default(true).description('Refresh an existing managed tod runtime'),
  refreshHours: z
    .number()
    .default(DEFAULT_REFRESH_HOURS)
    .description('Successful-check interval in hours'),
  executable: z.string().description('Optional probed explicit tod executable override'),
  cacheDir: z.string().description('Optional machine-local runtime cache directory'),
  pathMode: z
    .union([z.const('process'), z.const('none')])
    .default('process')
    .description('Prepend the managed directory to later DSH children, or leave PATH unchanged'),
  writePolicy: z
    .union([z.const('allow'), z.const('ask'), z.const('deny')])
    .default('allow')
    .description('Policy for writes and unclassified tod operations'),
  timeoutMs: z
    .number()
    .min(1)
    .max(MAX_TIMEOUT_MS)
    .step(1)
    .default(DEFAULT_TIMEOUT_MS)
    .description('Default per-call timeout in milliseconds'),
  maxOutputBytes: z
    .number()
    .min(1)
    .max(HARD_CAPTURE_BYTES)
    .step(1)
    .default(DEFAULT_MAX_OUTPUT_BYTES)
    .description('Default combined returned output in bytes'),
  serverUrl: z
    .string()
    .pattern(/^\s*(?:https?:\/\/[^\s/@?#\\]+\/?)?\s*$/iu)
    .volatile()
    .description('OneDev server URL, an http(s) origin without a path or credentials'),
  accessToken: z
    .string()
    .pattern(/^[^\s\0]*$/u)
    .role('secret')
    .volatile()
    .hidden()
    .description(
      'Legacy OneDev token migrated to the DSH credentials store; replaced through Settings',
    ),
  trustCertsFile: z
    .string()
    .pattern(/^[^\0\r\n]*$/u)
    .volatile()
    .description('Optional PEM trust-certs file path for a private CA or self-signed server'),
})

/** Cordis schema hook consumed by the Plugins page configuration form. */
export const Config: ReturnType<typeof z.object> = configSchema
