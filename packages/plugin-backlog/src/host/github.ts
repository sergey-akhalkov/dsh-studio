import { createSign } from 'node:crypto'

/**
 * The GitHub App boundary. Every automation read and write goes through an
 * installation token minted for the current call; the private key is read from
 * a profile secret and never stored in the checkout or a run report.
 */

/** The subset of the REST API this plugin calls. */
export interface GithubApi {
  request<T = unknown>(request: {
    readonly method: 'GET' | 'POST' | 'PATCH' | 'DELETE'
    readonly path: string
    readonly token: string
    readonly body?: unknown
    readonly signal?: AbortSignal
  }): Promise<{ readonly status: number; readonly data: T }>
}

/** One durable credential record as far as the private-key read needs. */
export interface CredentialRecord {
  readonly kind: 'api-key' | 'grant'
  readonly key?: string
  readonly payload?: unknown
}

/** The credentials service seam; tests replace it with a record map. */
export interface CredentialReader {
  readRecord(key: string): Promise<CredentialRecord | undefined>
}

/** One installation token and its expiry; mint per operation, never persist. */
export interface InstallationToken {
  readonly token: string
  readonly expiresAt: string
}

/** The installed app's authenticated identity, including its stable account id when GitHub reports it. */
export interface AppAccount {
  readonly login: string
  readonly id?: number | string
}

/** One GitHub account reference as API or CLI responses carry it. */
export interface GithubAccount {
  readonly login?: unknown
  readonly id?: unknown
  readonly type?: unknown
  readonly is_bot?: unknown
}

const API_BASE = 'https://api.github.com'

function base64url(value: string | Buffer): string {
  return Buffer.from(value).toString('base64url')
}

/** The app JWT: ten minutes minus one minute of clock skew, RS256. */
export function appJwt(appId: string, privateKey: string, now: number = Date.now()): string {
  if (appId.trim() === '') throw new Error('backlog: the GitHub App id is not configured')
  const seconds = Math.floor(now / 1000)
  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
  const payload = base64url(JSON.stringify({ iat: seconds - 60, exp: seconds + 540, iss: appId }))
  const signer = createSign('RSA-SHA256')
  signer.update(`${header}.${payload}`)
  signer.end()
  return `${header}.${payload}.${base64url(signer.sign(privateKey))}`
}

/** The private key carried by a record: a grant payload or an api-key value. */
export function privateKeyOf(record: CredentialRecord | undefined, secretKey: string): string {
  if (record === undefined) {
    throw new Error(
      `backlog: the GitHub App private key secret "${secretKey}" is missing; store the app private key in that profile secret`,
    )
  }
  if (record.kind === 'grant') {
    const payload = record.payload
    if (
      typeof payload === 'object' &&
      payload !== null &&
      typeof (payload as { privateKey?: unknown }).privateKey === 'string' &&
      (payload as { privateKey: string }).privateKey.includes('PRIVATE KEY')
    ) {
      return (payload as { privateKey: string }).privateKey
    }
    throw new Error(
      `backlog: the profile secret "${secretKey}" must be a grant record with a "privateKey" PEM payload`,
    )
  }
  if (typeof record.key === 'string' && record.key.includes('PRIVATE KEY')) return record.key
  throw new Error(
    `backlog: the profile secret "${secretKey}" does not carry a GitHub App private key`,
  )
}

/** Read and validate the private key from the profile secret at call time. */
export async function readPrivateKey(
  credentials: CredentialReader,
  secretKey: string,
): Promise<string> {
  return privateKeyOf(await credentials.readRecord(secretKey), secretKey)
}

/** The HTTP API over `fetch`; a structured response is data, a network failure throws. */
export function fetchGithubApi(baseUrl: string = API_BASE): GithubApi {
  return {
    async request<T>(request: {
      readonly method: 'GET' | 'POST' | 'PATCH' | 'DELETE'
      readonly path: string
      readonly token: string
      readonly body?: unknown
      readonly signal?: AbortSignal
    }): Promise<{ readonly status: number; readonly data: T }> {
      const response = await fetch(`${baseUrl}${request.path}`, {
        method: request.method,
        headers: {
          accept: 'application/vnd.github+json',
          authorization: `Bearer ${request.token}`,
          'x-github-api-version': '2022-11-28',
          ...(request.body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
        ...(request.signal === undefined ? {} : { signal: request.signal }),
      })
      const text = await response.text()
      let data: unknown = {}
      if (text.trim() !== '') {
        try {
          data = JSON.parse(text)
        } catch {
          data = { message: text.slice(0, 500) }
        }
      }
      return { status: response.status, data: data as T }
    },
  }
}

/** Mint one installation token; the token is returned and never logged. */
export async function mintInstallationToken(input: {
  readonly appId: string
  readonly installationId: string
  readonly privateKey: string
  readonly api: GithubApi
  readonly now?: number
  readonly signal?: AbortSignal
}): Promise<InstallationToken> {
  if (input.installationId.trim() === '') {
    throw new Error('backlog: the GitHub App installation id is not configured')
  }
  const jwt = appJwt(input.appId, input.privateKey, input.now ?? Date.now())
  const response = await input.api.request<{
    token?: unknown
    expires_at?: unknown
  }>({
    method: 'POST',
    path: `/app/installations/${encodeURIComponent(input.installationId)}/access_tokens`,
    token: jwt,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  if (
    (response.status !== 201 && response.status !== 200) ||
    typeof response.data.token !== 'string'
  ) {
    throw new Error(
      `backlog: the GitHub App installation token was refused (HTTP ${String(response.status)}); install the app on the repository and check the app id and installation id`,
    )
  }
  return {
    token: response.data.token,
    expiresAt:
      typeof response.data.expires_at === 'string'
        ? response.data.expires_at
        : new Date().toISOString(),
  }
}

/** The app bot login (`<slug>[bot]`) from the authenticated app record. */
export async function appLoginOf(input: {
  readonly appId: string
  readonly privateKey: string
  readonly api: GithubApi
  readonly now?: number
  readonly signal?: AbortSignal
}): Promise<string> {
  return (await appAccountOf(input)).login
}

/**
 * Resolve the installed app bot's login and stable user account id. The app
 * record's id identifies the GitHub App, not its bot user; the actor that
 * authors REST/CLI records is `GET /users/<slug>[bot]`.
 */
export async function appAccountOf(input: {
  readonly appId: string
  readonly privateKey: string
  readonly api: GithubApi
  readonly now?: number
  readonly signal?: AbortSignal
}): Promise<AppAccount> {
  const jwt = appJwt(input.appId, input.privateKey, input.now ?? Date.now())
  const response = await input.api.request<{ slug?: unknown; id?: unknown }>({
    method: 'GET',
    path: '/app',
    token: jwt,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  if (response.status !== 200 || typeof response.data.slug !== 'string') {
    throw new Error(
      `backlog: the GitHub App identity was refused (HTTP ${String(response.status)}); check the app id and private key secret`,
    )
  }
  const slug = response.data.slug
  const login = `${slug}[bot]`
  const bot = await input.api.request<{ id?: unknown }>({
    method: 'GET',
    path: `/users/${encodeURIComponent(login)}`,
    token: jwt,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  if (bot.status !== 200) {
    throw new Error(
      `backlog: the GitHub App bot account "${login}" was refused (HTTP ${String(bot.status)}); the app identity could not be verified`,
    )
  }
  const id = bot.data.id
  const numericId =
    typeof id === 'number' || (typeof id === 'string' && id.trim() !== '') ? id : undefined
  if (numericId === undefined) {
    throw new Error(
      `backlog: the GitHub App bot account "${login}" reported no stable account id; the app identity could not be verified`,
    )
  }
  return {
    login,
    id: numericId,
  }
}

/**
 * Whether a GitHub-reported login is the configured app. The API identifies the
 * bot as `<slug>[bot]`, while the GitHub CLI serializes the same app as
 * `app/<slug>`. A bare `<slug>` is accepted only when the caller independently
 * knows the author is a bot: a human account can carry the same login, so the
 * name alone never proves that the app wrote it.
 */
export function isAppLogin(login: string, appLogin: string, isBot?: boolean): boolean {
  const app = appLogin.trim()
  if (app === '') return false
  const slug = app.endsWith('[bot]') ? app.slice(0, -5) : app
  if (login === app || login === `app/${slug}`) return true
  return isBot === true && (login === slug || login === `app/${slug}`)
}

/**
 * Whether a GitHub account is the configured app. A stable account id, when
 * both sides report one, decides first; otherwise the two supported bot login
 * forms are recognized and a bare slug needs independent bot evidence.
 */
export function isAppAccount(
  account: GithubAccount | undefined,
  app: string | AppAccount,
  evidence: { readonly isBot?: boolean } = {},
): boolean {
  if (account === undefined) return false
  const expectedLogin = typeof app === 'string' ? app : app.login
  const expectedId = typeof app === 'string' ? undefined : app.id
  if (
    account.id !== undefined &&
    account.id !== null &&
    expectedId !== undefined &&
    String(account.id) !== String(expectedId)
  ) {
    return false
  }
  if (typeof account.login !== 'string') return false
  const bot = evidence.isBot === true || account.is_bot === true || account.type === 'Bot'
  if (
    account.id !== undefined &&
    expectedId !== undefined &&
    String(account.id) === String(expectedId)
  ) {
    return true
  }
  return isAppLogin(account.login, expectedLogin, bot)
}

/**
 * Mint installation tokens lazily and renew them when the previous token is
 * expired or near expiry. There is no fallback identity: a failed mint throws.
 */
export function installationTokenProvider(input: {
  readonly mint: () => Promise<InstallationToken>
  readonly now?: () => number
  readonly renewBeforeMs?: number
}): { token(): Promise<string> } {
  const now = input.now ?? Date.now
  const margin = input.renewBeforeMs ?? 5 * 60 * 1000
  let current: { readonly value: string; readonly renewAt: number } | undefined
  return {
    async token(): Promise<string> {
      if (current !== undefined && now() < current.renewAt) return current.value
      const minted = await input.mint()
      const expires = Date.parse(minted.expiresAt)
      const renewAt = Number.isNaN(expires) ? now() : expires - margin
      current = { value: minted.token, renewAt }
      return minted.token
    },
  }
}

/**
 * `gh` environment for an app-authored write. Both token variables are set so
 * `gh` cannot fall back to the owner's stored login; the token is never passed
 * as an argument.
 */
export function appTokenEnv(
  token: string,
  base: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  return { ...base, GH_TOKEN: token, GITHUB_TOKEN: token }
}
