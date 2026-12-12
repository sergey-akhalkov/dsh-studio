import { createSign } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * The GitHub App installation token for the automatic retrospective. The app
 * authors every retro write; the owner's stored `gh` login is never used.
 *
 * The app id, installation id, and secret key come from the checkout's
 * machine-local `.dsh/backlog.json` (the same registry the backlog automation
 * reads), and the private key from the profile secret that registry names. A
 * short-lived installation token is minted per call and never stored. This
 * boundary is a deliberate copy of `packages/plugin-backlog/src/host/github.ts`:
 * the session-retro bundle ships alone and must not depend on a sibling plugin.
 */

/** The credential-record subset the private-key read needs. */
export interface SecretRecord {
  readonly kind: 'api-key' | 'grant'
  readonly key?: string
  readonly payload?: unknown
}

/** The profile credentials service seam; tests replace it. */
export interface SecretReader {
  readRecord(key: string): Promise<SecretRecord | undefined>
}

const API_BASE = 'https://api.github.com'
const REGISTRY = join('.dsh', 'backlog.json')
const DEFAULT_SECRET_KEY = 'dsh-studio-backlog/github-app'
const SECRET_KEY = /^[^/\s]+\/[^/\s]+$/u

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function idString(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value)
  if (typeof value === 'string' && value.trim() !== '') return value.trim()
  return undefined
}

interface AppSettings {
  readonly appId: string
  readonly installationId: string
  readonly privateKeySecret: string
}

const NOT_CONFIGURED = `the GitHub App is not configured: set app.appId and app.installationId in ${REGISTRY} and store the private key in the profile secret ${DEFAULT_SECRET_KEY}`

/** Read the app identity from the checkout's machine-local backlog registry. */
export function appSettingsOf(root: string): AppSettings {
  const file = join(root, REGISTRY)
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    throw new Error(NOT_CONFIGURED)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error(`the backlog registry ${file} is not valid JSON; fix it before the publication`)
  }
  if (!isRecord(parsed)) {
    throw new Error(`the backlog registry ${file} is malformed; fix it before the publication`)
  }
  const app = isRecord(parsed.app) ? parsed.app : {}
  const appId = idString(app.appId)
  const installationId = idString(app.installationId)
  if (appId === undefined || installationId === undefined) throw new Error(NOT_CONFIGURED)
  const secret = app.privateKeySecret
  const privateKeySecret =
    typeof secret === 'string' && SECRET_KEY.test(secret.trim())
      ? secret.trim()
      : DEFAULT_SECRET_KEY
  return { appId, installationId, privateKeySecret }
}

/** The private key carried by a credential record, as a PEM. */
export function privateKeyOf(record: SecretRecord | undefined, secretKey: string): string {
  if (record === undefined) {
    throw new Error(
      `the GitHub App private key secret "${secretKey}" is missing; store the app private key in that profile secret`,
    )
  }
  if (record.kind === 'grant') {
    const payload = record.payload
    if (
      isRecord(payload) &&
      typeof payload.privateKey === 'string' &&
      payload.privateKey.includes('PRIVATE KEY')
    ) {
      return payload.privateKey
    }
    throw new Error(
      `the profile secret "${secretKey}" must be a grant record with a "privateKey" PEM payload`,
    )
  }
  if (typeof record.key === 'string' && record.key.includes('PRIVATE KEY')) return record.key
  throw new Error(`the profile secret "${secretKey}" does not carry a GitHub App private key`)
}

function base64url(value: string | Buffer): string {
  return Buffer.from(value).toString('base64url')
}

/** The app JWT: ten minutes minus one minute of clock skew, RS256. */
export function appJwt(appId: string, privateKey: string, now: number = Date.now()): string {
  const seconds = Math.floor(now / 1000)
  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
  const payload = base64url(JSON.stringify({ iat: seconds - 60, exp: seconds + 540, iss: appId }))
  const signer = createSign('RSA-SHA256')
  signer.update(`${header}.${payload}`)
  signer.end()
  return `${header}.${payload}.${base64url(signer.sign(privateKey))}`
}

/** Mint one installation token; the token is returned and never logged. */
async function mintInstallationToken(
  appId: string,
  installationId: string,
  privateKey: string,
  now: number,
): Promise<string> {
  const response = await fetch(
    `${API_BASE}/app/installations/${encodeURIComponent(installationId)}/access_tokens`,
    {
      method: 'POST',
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${appJwt(appId, privateKey, now)}`,
        'x-github-api-version': '2022-11-28',
      },
    },
  )
  let data: unknown = {}
  try {
    data = await response.json()
  } catch {
    // A non-JSON response is a refusal, reported below.
  }
  if (!response.ok || !isRecord(data) || typeof data.token !== 'string') {
    throw new Error(
      `the GitHub App installation token was refused (HTTP ${String(response.status)}); install the app on the repository and check the app id and installation id`,
    )
  }
  return data.token
}

/**
 * Mint the installation token for one automatic retrospective call. Any missing
 * configuration, secret, credentials service, or refused request throws its one
 * remedy; the caller refuses the publication instead of falling back to the
 * owner's credentials.
 */
export async function appInstallationToken(
  root: string,
  secrets: SecretReader | undefined,
  now: number = Date.now(),
): Promise<string> {
  if (secrets === undefined) {
    throw new Error(
      'the profile credentials service is unavailable; start a fresh session with the dsh-studio-session-retro row enabled',
    )
  }
  const { appId, installationId, privateKeySecret } = appSettingsOf(root)
  const privateKey = privateKeyOf(await secrets.readRecord(privateKeySecret), privateKeySecret)
  return mintInstallationToken(appId, installationId, privateKey, now)
}

/** The `gh` child environment for an app-authored read or write. */
export function installationTokenEnv(
  token: string,
  base: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  return { ...base, GH_TOKEN: token, GITHUB_TOKEN: token }
}
