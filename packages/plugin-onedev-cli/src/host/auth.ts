import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import {
  normalizeServerOrigin,
  sameCredentialSettings,
  type TodCredentialSettings,
  type TodCredentialsProvider,
} from './config.js'
import type { AuthenticationState, AuthProjection, ExecutableInfo, TodRunOutput } from './types.js'

export type TodAuthRunner = (
  exec: ToolExecution,
  executable: ExecutableInfo,
  args: string[],
  options: { timeoutMs: number; maxOutputBytes: number },
) => Promise<TodRunOutput>

export interface TodAuthServiceOptions {
  /** Read the current owner-saved connection settings. */
  settings?: TodCredentialsProvider
}

interface RawConfig {
  serverUrl?: string
  accessToken?: string
  trustCertsFile?: string
  configPath?: string
  recognized: boolean
}

const AUTH_TIMEOUT_MS = 60_000
const AUTH_OUTPUT_BYTES = 64 * 1024
const CONFIG_KEYS = new Set(['server-url', 'access-token', 'trust-certs-file'])

function safeText(value: unknown, maximum: number): string | undefined {
  if (typeof value !== 'string') return undefined
  let cleaned = ''
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0
    if (code >= 0x20 && code !== 0x7f) cleaned += character
  }
  cleaned = cleaned.trim()
  return cleaned.length === 0 ? undefined : cleaned.slice(0, maximum)
}

function parseConfig(stdout: string, stderr: string): RawConfig {
  const raw: RawConfig = { recognized: false }
  for (const line of stdout.split(/\r?\n/u)) {
    const equals = line.indexOf('=')
    if (equals <= 0) continue
    const key = line.slice(0, equals).trim()
    if (!CONFIG_KEYS.has(key)) continue
    raw.recognized = true
    const value = line.slice(equals + 1)
    if (key === 'server-url') raw.serverUrl = value
    else if (key === 'access-token') raw.accessToken = value
    else raw.trustCertsFile = value
  }
  const pathMatch = /^# config file: (.+)$/mu.exec(stderr)
  if (pathMatch?.[1] !== undefined) raw.configPath = safeText(pathMatch[1], 4096)
  return raw
}

function classifyFailure(stderr: string, timedOut: boolean): AuthenticationState {
  if (timedOut) return 'network-error'
  if (
    /\b(?:401|403)\b|unauthorized|invalid account or incorrect credentials|bad credentials|forbidden/iu.test(
      stderr,
    )
  )
    return 'invalid'
  if (/missing setting '(?:server-url|access-token)'/iu.test(stderr)) return 'unauthenticated'
  if (
    /(?:dial tcp|no such host|connection (?:refused|reset)|connectex|econn(?:refused|reset|aborted)|etimedout|enotfound|i\/o timeout|timeout|network is unreachable|proxyconnect|tls:|certificate|x509|context deadline exceeded|failed to check version: get)/iu.test(
      stderr,
    )
  )
    return 'network-error'
  if (/invalid server url|invalid trust-certs-file/iu.test(stderr)) return 'invalid'
  return 'unknown'
}

function missingMessage(hasServer: boolean, hasToken: boolean): string {
  if (!hasServer && !hasToken)
    return 'OneDev server URL and access token are not configured. Open Settings → Plugins → OneDev CLI, or run tod config set in your terminal.'
  if (!hasServer)
    return 'OneDev server URL is not configured. Open Settings → Plugins → OneDev CLI, or run tod config set in your terminal.'
  return 'OneDev access token is not configured. Open Settings → Plugins → OneDev CLI, or set it in the tod config file.'
}

function failureMessage(state: AuthenticationState, saved: TodCredentialSettings): string {
  if (state === 'network-error')
    return 'tod could not reach the configured OneDev server; authentication state is unknown.'
  if (state === 'unauthenticated')
    return 'OneDev access token is not configured. Open Settings → Plugins → OneDev CLI, or set it in the tod config file.'
  if (state === 'invalid') {
    if (saved.accessToken !== undefined)
      return 'tod reported an authentication problem. The saved plugin token must be replaced in Settings → Plugins → OneDev CLI; terminal configuration cannot override it.'
    return 'tod reported an authentication or configuration problem for the configured OneDev server.'
  }
  return 'tod could not determine authentication state for the configured OneDev server.'
}

function abortError(): Error {
  const error = new Error('OneDev CLI authentication check cancelled')
  error.name = 'AbortError'
  return error
}

function effectiveProjection(
  raw: RawConfig,
  saved: TodCredentialSettings,
): {
  projection: Omit<AuthProjection, 'state' | 'message'>
  hasServer: boolean
  hasToken: boolean
  serverInvalid: boolean
} {
  const tokenFromSettings = saved.accessToken !== undefined
  const tokenFromFile = raw.recognized && (raw.accessToken ?? '') !== ''
  const trustFromFile = raw.recognized && (raw.trustCertsFile ?? '') !== ''
  const serverSource = saved.serverUrl ?? (raw.recognized ? raw.serverUrl : undefined)
  const hasServer = serverSource !== undefined && serverSource.trim() !== ''
  const serverUrl = hasServer ? normalizeServerOrigin(serverSource) : undefined
  const hasToken = tokenFromSettings || tokenFromFile
  const credentialStorage = tokenFromSettings
    ? (saved.accessTokenSource ?? 'plugin-settings')
    : tokenFromFile
      ? 'tod-config'
      : 'none'
  return {
    projection: {
      ...(serverUrl === undefined ? {} : { serverUrl }),
      ...(raw.configPath === undefined ? {} : { configPath: raw.configPath }),
      tokenConfigured: hasToken,
      trustCertsConfigured: saved.trustCertsFile !== undefined || trustFromFile,
      credentialStorage,
    },
    hasServer,
    hasToken,
    serverInvalid: hasServer && serverUrl === undefined,
  }
}

function authenticatedMessage(storage: AuthProjection['credentialStorage']): string {
  if (storage === 'dsh-credentials')
    return 'The OneDev access token is stored in the DSH credentials store; the plugin never returns it.'
  if (storage === 'plugin-settings')
    return 'The OneDev access token is stored in legacy machine-local profile settings; the plugin never returns it.'
  return 'tod stores the access token in its config file (mode 0600); the plugin never copies it.'
}

/**
 * Fixed read-only configuration diagnostics. Only allowlisted fields cross
 * into the projection; raw tod output, the access token, and its masked form
 * never do. Saved plugin settings are combined with fallback config diagnostics
 * without assuming the installed CLI reports environment overrides.
 */
export class TodAuthService {
  readonly #run: TodAuthRunner
  readonly #settings: TodCredentialsProvider | undefined

  constructor(run: TodAuthRunner, options: TodAuthServiceOptions = {}) {
    this.#run = run
    this.#settings = options.settings
  }

  async #snapshot(): Promise<TodCredentialSettings> {
    return (await this.#settings?.()) ?? {}
  }

  async check(exec: ToolExecution, executable: ExecutableInfo): Promise<AuthProjection> {
    const saved = await this.#snapshot()
    const configResult = await this.#run(exec, executable, ['config', 'get'], {
      timeoutMs: AUTH_TIMEOUT_MS,
      maxOutputBytes: AUTH_OUTPUT_BYTES,
    })
    if (configResult.cancelled) throw abortError()
    const parsed = parseConfig(configResult.stdout, configResult.stderr)
    const readCompleted = configResult.exitCode === 0 && !configResult.timedOut
    const raw: RawConfig = readCompleted
      ? parsed
      : {
          recognized: false,
          ...(parsed.configPath === undefined ? {} : { configPath: parsed.configPath }),
        }
    const effective = effectiveProjection(raw, saved)

    const changed = (): AuthProjection => ({
      ...effective.projection,
      state: 'unknown',
      message: 'OneDev settings changed during the authentication check; run tod_status again.',
    })
    if (!sameCredentialSettings(saved, await this.#snapshot())) return changed()

    if (!effective.hasServer || !effective.hasToken) {
      if (!raw.recognized) {
        const message = readCompleted
          ? 'tod config get returned no recognized configuration fields.'
          : 'tod config get did not complete; configuration state is unknown.'
        return {
          ...effective.projection,
          state: 'unknown',
          message,
        }
      }
      return {
        ...effective.projection,
        state: 'unauthenticated',
        message: missingMessage(effective.hasServer, effective.hasToken),
      }
    }
    if (effective.serverInvalid) {
      return {
        ...effective.projection,
        state: 'invalid',
        message:
          'The configured OneDev server URL is not a valid http(s) origin without credentials or a path.',
      }
    }

    const verification = await this.#run(exec, executable, ['get-login-name'], {
      timeoutMs: AUTH_TIMEOUT_MS,
      maxOutputBytes: AUTH_OUTPUT_BYTES,
    })
    if (verification.cancelled) throw abortError()
    if (!sameCredentialSettings(saved, await this.#snapshot())) return changed()
    if (verification.exitCode === 0 && !verification.timedOut) {
      const login = safeText(verification.stdout.split(/\r?\n/u)[0] ?? '', 100)
      return {
        ...effective.projection,
        state: 'authenticated',
        ...(login === undefined ? {} : { login }),
        message: authenticatedMessage(effective.projection.credentialStorage),
      }
    }
    const state = classifyFailure(
      `${verification.stderr}\n${verification.stdout}`,
      verification.timedOut,
    )
    return {
      ...effective.projection,
      state,
      message: failureMessage(state, saved),
    }
  }
}
