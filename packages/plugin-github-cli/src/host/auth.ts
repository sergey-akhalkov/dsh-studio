import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import type {
  AuthAccount,
  AuthProjection,
  AuthVerification,
  CredentialSource,
  ExecutableInfo,
  GhRunOutput,
} from './types.js'

export type GhAuthRunner = (
  exec: ToolExecution,
  executable: ExecutableInfo,
  args: string[],
  options: { timeoutMs: number; maxOutputBytes: number },
) => Promise<GhRunOutput>

interface RawAccount {
  host?: unknown
  login?: unknown
  active?: unknown
  state?: unknown
  tokenSource?: unknown
}

const AUTH_TIMEOUT_MS = 60_000
const AUTH_OUTPUT_BYTES = 64 * 1024

function credentialSource(value: unknown): CredentialSource {
  if (typeof value !== 'string') return 'other'
  const source = value.toLowerCase()
  if (source.includes('hosts.yml') || source.includes('hosts.yaml')) return 'plaintext'
  if (source.includes('keyring') || source.includes('secure')) return 'keyring'
  if (source.includes('file') || source.includes('plain') || source.includes('insecure'))
    return 'plaintext'
  if (source.includes('env') || source.includes('gh_token') || source.includes('github_token'))
    return 'environment'
  return 'other'
}

function accountVerification(value: unknown): AuthVerification {
  if (value === 'success') return 'valid'
  if (value === 'timeout') return 'network-error'
  if (value === 'error' || value === 'refresh_expired') return 'invalid'
  return 'unknown'
}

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

function parseAccounts(stdout: string): AuthAccount[] | undefined {
  let document: unknown
  try {
    document = JSON.parse(stdout)
  } catch {
    return undefined
  }
  if (typeof document !== 'object' || document === null) return undefined
  const hosts = (document as { hosts?: unknown }).hosts
  if (typeof hosts !== 'object' || hosts === null || Array.isArray(hosts)) return undefined
  const accounts: AuthAccount[] = []
  for (const [rawHost, entries] of Object.entries(hosts as Record<string, unknown>)) {
    if (!Array.isArray(entries)) continue
    const hostName = safeText(rawHost, 253)
    if (hostName === undefined || !/^[A-Za-z0-9.-]+(?::[0-9]{1,5})?$/u.test(hostName)) continue
    for (const entry of entries) {
      if (typeof entry !== 'object' || entry === null) continue
      const raw = entry as RawAccount
      const login = safeText(raw.login, 100)
      const host = safeText(raw.host, 253) ?? hostName
      if (login === undefined) continue
      const verification = accountVerification(raw.state)
      accounts.push({
        host,
        login,
        active: raw.active === true,
        valid: verification === 'valid',
        verification,
        credentialSource: credentialSource(raw.tokenSource),
      })
    }
  }
  return accounts
}

function projection(host: string, accounts: AuthAccount[]): AuthProjection {
  const forHost = accounts.filter((account) => account.host === host)
  const plaintextFallback = accounts.some((account) => account.credentialSource === 'plaintext')
  const activeAccount = forHost.find((account) => account.active)
  const primary = activeAccount ?? forHost[0]
  const plaintextMessage = plaintextFallback
    ? 'GitHub CLI reports plaintext credential fallback; secure storage is recommended.'
    : undefined
  if (primary === undefined) {
    return {
      host,
      state: 'unauthenticated',
      accounts,
      plaintextFallback,
      message: `No authenticated GitHub CLI account is configured for ${host}.`,
    }
  }
  if (primary.verification === 'valid') {
    return {
      host,
      state: 'authenticated',
      accounts,
      ...(activeAccount === undefined ? {} : { activeAccount: activeAccount.login }),
      plaintextFallback,
      ...(plaintextMessage === undefined ? {} : { message: plaintextMessage }),
    }
  }
  if (primary.verification === 'invalid') {
    return {
      host,
      state: 'invalid',
      accounts,
      plaintextFallback,
      message: `GitHub CLI reported an authentication problem for ${host}.`,
    }
  }
  if (primary.verification === 'network-error') {
    return {
      host,
      state: 'network-error',
      accounts,
      plaintextFallback,
      message: `GitHub CLI could not verify authentication for ${host}; the network check did not complete.`,
    }
  }
  return {
    host,
    state: 'unknown',
    accounts,
    plaintextFallback,
    message: `GitHub CLI could not determine authentication state for ${host}.`,
  }
}

function classifyFailure(stderr: string, timedOut: boolean): AuthProjection['state'] {
  if (timedOut) return 'network-error'
  if (
    /(?:error connecting|check your internet|dial tcp|i\/o timeout|connection (?:refused|reset)|no such host|network is unreachable|proxyconnect|tls:|certificate|etimedout|econn(?:refused|reset|aborted))/iu.test(
      stderr,
    )
  )
    return 'network-error'
  if (/not logged into|not logged in|no accounts|authenticate first/iu.test(stderr))
    return 'unauthenticated'
  if (
    /invalid|expired|bad credentials|authentication failed|requires authentication|\bhttp 401\b|\b401\b/iu.test(
      stderr,
    )
  )
    return 'invalid'
  return 'unknown'
}

function failureProjection(host: string, state: AuthProjection['state']): AuthProjection {
  const message =
    state === 'network-error'
      ? `GitHub CLI could not reach ${host}; authentication state is unknown.`
      : state === 'unauthenticated'
        ? `No authenticated GitHub CLI account is configured for ${host}.`
        : state === 'invalid'
          ? `GitHub CLI reported an authentication problem for ${host}.`
          : `GitHub CLI could not determine authentication state for ${host}.`
  return { host, state, accounts: [], plaintextFallback: false, message }
}

function abortError(): Error {
  const error = new Error('GitHub CLI authentication check cancelled')
  error.name = 'AbortError'
  return error
}

/**
 * Fixed read-only authentication diagnostics. Only allowlisted fields cross
 * into the projection; raw gh output and credential values never do.
 */
export class GhAuthService {
  readonly #run: GhAuthRunner
  readonly #noRefresh = new Map<string, boolean>()

  constructor(run: GhAuthRunner) {
    this.#run = run
  }

  async check(
    exec: ToolExecution,
    executable: ExecutableInfo,
    hostname: string,
  ): Promise<AuthProjection> {
    const key = `${executable.path}\0${executable.version}`
    const supportsNoRefresh = this.#noRefresh.get(key)
    const baseArgs = ['auth', 'status', '--json', 'hosts']
    let result = await this.#run(
      exec,
      executable,
      supportsNoRefresh === false ? baseArgs : [...baseArgs, '--no-refresh'],
      { timeoutMs: AUTH_TIMEOUT_MS, maxOutputBytes: AUTH_OUTPUT_BYTES },
    )
    if (
      supportsNoRefresh === undefined &&
      result.exitCode !== 0 &&
      /unknown flag:?\s+--no-refresh/iu.test(result.stderr)
    ) {
      this.#noRefresh.set(key, false)
      result = await this.#run(exec, executable, baseArgs, {
        timeoutMs: AUTH_TIMEOUT_MS,
        maxOutputBytes: AUTH_OUTPUT_BYTES,
      })
    } else if (
      supportsNoRefresh === undefined &&
      (result.exitCode === 0 || !/unknown flag/iu.test(result.stderr))
    ) {
      this.#noRefresh.set(key, true)
    }
    if (result.cancelled) throw abortError()
    if (result.exitCode === 0) {
      const accounts = parseAccounts(result.stdout)
      if (accounts !== undefined) return projection(hostname, accounts)
      if (result.timedOut) return failureProjection(hostname, 'network-error')
      if (result.stderr.trim() !== '')
        return failureProjection(hostname, classifyFailure(result.stderr, false))
      return failureProjection(hostname, 'unknown')
    }
    const accounts = parseAccounts(result.stdout)
    if (accounts !== undefined) return projection(hostname, accounts)
    return failureProjection(hostname, classifyFailure(result.stderr, result.timedOut))
  }
}
