import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import type { AuthenticationState, AuthProjection, ExecutableInfo, TodRunOutput } from './types.js'

export type TodAuthRunner = (
  exec: ToolExecution,
  executable: ExecutableInfo,
  args: string[],
  options: { timeoutMs: number; maxOutputBytes: number },
) => Promise<TodRunOutput>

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

/** Project only a normalized http(s) origin; userinfo, paths, and queries are rejected. */
function projectServerUrl(value: string): string | undefined {
  try {
    const url = new URL(value.trim())
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
    if (url.username !== '' || url.password !== '') return undefined
    if ((url.pathname !== '' && url.pathname !== '/') || url.search !== '' || url.hash !== '')
      return undefined
    return url.origin
  } catch {
    return undefined
  }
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

function failureMessage(state: AuthenticationState): string {
  if (state === 'network-error')
    return 'tod could not reach the configured OneDev server; authentication state is unknown.'
  if (state === 'unauthenticated')
    return 'No OneDev access token is configured for the tod executable.'
  if (state === 'invalid')
    return 'tod reported an authentication or configuration problem for the configured OneDev server.'
  return 'tod could not determine authentication state for the configured OneDev server.'
}

function abortError(): Error {
  const error = new Error('OneDev CLI authentication check cancelled')
  error.name = 'AbortError'
  return error
}

/**
 * Fixed read-only configuration diagnostics. Only allowlisted fields cross
 * into the projection; raw tod output, the access token, and its masked form
 * never do. The runner environment clears ONEDEV_* overrides, so only the tod
 * config file is observed.
 */
export class TodAuthService {
  readonly #run: TodAuthRunner

  constructor(run: TodAuthRunner) {
    this.#run = run
  }

  #base(raw: RawConfig): AuthProjection {
    const tokenConfigured = (raw.accessToken ?? '') !== ''
    const trustCertsConfigured = (raw.trustCertsFile ?? '') !== ''
    const serverUrl = raw.serverUrl === undefined ? undefined : projectServerUrl(raw.serverUrl)
    return {
      state: 'unknown',
      ...(serverUrl === undefined ? {} : { serverUrl }),
      ...(raw.configPath === undefined ? {} : { configPath: raw.configPath }),
      tokenConfigured,
      trustCertsConfigured,
      credentialStorage: tokenConfigured ? 'tod-config' : 'none',
    }
  }

  async check(exec: ToolExecution, executable: ExecutableInfo): Promise<AuthProjection> {
    const configResult = await this.#run(exec, executable, ['config', 'get'], {
      timeoutMs: AUTH_TIMEOUT_MS,
      maxOutputBytes: AUTH_OUTPUT_BYTES,
    })
    if (configResult.cancelled) throw abortError()
    if (configResult.timedOut || configResult.exitCode !== 0)
      return {
        state: 'unknown',
        tokenConfigured: false,
        trustCertsConfigured: false,
        credentialStorage: 'none',
        message: 'tod config get did not complete; configuration state is unknown.',
      }
    const raw = parseConfig(configResult.stdout, configResult.stderr)
    const base = this.#base(raw)
    if (!raw.recognized)
      return {
        state: 'unknown',
        tokenConfigured: false,
        trustCertsConfigured: false,
        credentialStorage: 'none',
        message: 'tod config get returned no recognized configuration fields.',
      }
    const hasServer = raw.serverUrl !== undefined && raw.serverUrl.trim() !== ''
    const hasToken = (raw.accessToken ?? '') !== ''
    if (!hasServer || !hasToken) {
      return {
        ...base,
        state: 'unauthenticated',
        message:
          !hasServer && !hasToken
            ? 'OneDev server URL and access token are not configured in the tod config file.'
            : !hasServer
              ? 'OneDev server URL is not configured in the tod config file.'
              : 'OneDev access token is not configured in the tod config file.',
      }
    }
    if (base.serverUrl === undefined) {
      return {
        ...base,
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
    if (verification.exitCode === 0 && !verification.timedOut) {
      const login = safeText(verification.stdout.split(/\r?\n/u)[0] ?? '', 100)
      return {
        ...base,
        state: 'authenticated',
        ...(login === undefined ? {} : { login }),
        message:
          'tod stores the access token in its config file (mode 0600); the plugin never copies it.',
      }
    }
    const state = classifyFailure(
      `${verification.stderr}\n${verification.stdout}`,
      verification.timedOut,
    )
    return {
      ...base,
      state,
      message: failureMessage(state),
    }
  }
}
