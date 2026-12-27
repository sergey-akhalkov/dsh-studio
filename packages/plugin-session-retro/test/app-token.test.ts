import { generateKeyPairSync } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  appInstallationToken,
  appJwt,
  appSettingsOf,
  installationTokenEnv,
  privateKeyOf,
  type SecretRecord,
} from '../src/host/app-token.ts'

/**
 * The automatic retrospective must write as the GitHub App, not the owner. The
 * plugin reads the app identity from the machine-local session-retro config, mints
 * one installation token per call, and refuses the publication with one remedy
 * when any part is missing or the request is refused.
 */

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const PRIVATE_PEM = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
const APP_TOKEN = 'ghs_retro_app'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  vi.unstubAllGlobals()
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop()
    if (cleanup !== undefined) await cleanup()
  }
})

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'session-retro-app-token-'))
  cleanups.push(async () => {
    await rm(root, { recursive: true, force: true })
  })
  return root
}

async function writeConfig(root: string, app: Record<string, unknown>): Promise<void> {
  const file = join(root, '.dsh', 'session-retro', 'config.json')
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, JSON.stringify({ app }), 'utf8')
}

function secrets(record?: SecretRecord): {
  readRecord(key: string): Promise<SecretRecord | undefined>
  reads: string[]
} {
  const reads: string[] = []
  return {
    reads,
    readRecord(key: string) {
      reads.push(key)
      return Promise.resolve(record)
    },
  }
}

const GRANT: SecretRecord = { kind: 'grant', payload: { privateKey: PRIVATE_PEM } }

function tokenResponse(status = 201, token: unknown = APP_TOKEN) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(typeof token === 'string' ? { token } : {}),
  }
}

describe('session-retro app installation token', () => {
  it('reads the app identity from the session-retro config and names the default secret', async () => {
    const root = await tempRoot()
    await writeConfig(root, { appId: 12345, installationId: '67890' })
    expect(appSettingsOf(root)).toEqual({
      appId: '12345',
      installationId: '67890',
      privateKeySecret: 'dsh-studio-session-retro/github-app',
    })
  })

  it('refuses when the config or the app identity is missing', async () => {
    const root = await tempRoot()
    expect(() => appSettingsOf(root)).toThrow(
      /GitHub App is not configured.*\.dsh[\\/]session-retro[\\/]config\.json/u,
    )
    await writeConfig(root, { appId: '12345' })
    expect(() => appSettingsOf(root)).toThrow(/GitHub App is not configured/u)
  })

  it('mints one installation token from the app JWT and the profile secret', async () => {
    const root = await tempRoot()
    await writeConfig(root, { appId: '12345', installationId: '67890' })
    const fetched = vi.fn(() => Promise.resolve(tokenResponse()))
    vi.stubGlobal('fetch', fetched)
    const reader = secrets(GRANT)
    const token = await appInstallationToken(root, reader, Date.parse('2026-12-08T12:00:00.000Z'))
    expect(token).toBe(APP_TOKEN)
    expect(reader.reads).toEqual(['dsh-studio-session-retro/github-app'])
    expect(fetched).toHaveBeenCalledTimes(1)
    const [url, init] = fetched.mock.calls[0] as unknown as [
      string,
      { headers: Record<string, string> },
    ]
    expect(url).toBe('https://api.github.com/app/installations/67890/access_tokens')
    expect(init.headers.authorization).toMatch(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/u)
    expect(init.headers.authorization).not.toContain(APP_TOKEN)
  })

  it('refuses with one remedy when the secret is missing, unreadable, or the request is refused', async () => {
    const root = await tempRoot()
    await writeConfig(root, { appId: '12345', installationId: '67890' })
    await expect(appInstallationToken(root, secrets(undefined))).rejects.toThrow(
      /private key secret "dsh-studio-session-retro\/github-app" is missing/u,
    )
    await expect(
      appInstallationToken(root, secrets({ kind: 'api-key', key: 'not a key' })),
    ).rejects.toThrow(/does not carry a GitHub App private key/u)
    await expect(appInstallationToken(root, undefined)).rejects.toThrow(
      /profile credentials service is unavailable/u,
    )
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(tokenResponse(404))) as never)
    await expect(appInstallationToken(root, secrets(GRANT))).rejects.toThrow(
      /installation token was refused \(HTTP 404\)/u,
    )
  })

  it('passes the token to gh through both environment variables and no other identity', () => {
    const env = installationTokenEnv('ghs_retro_app', { PATH: 'x' })
    expect(env).toMatchObject({ PATH: 'x', GH_TOKEN: APP_TOKEN, GITHUB_TOKEN: APP_TOKEN })
  })

  it('builds a short-lived RS256 app JWT', () => {
    const now = Date.parse('2026-12-08T12:00:00.000Z')
    const [header, payload] = appJwt('12345', PRIVATE_PEM, now).split('.')
    expect(JSON.parse(Buffer.from(header ?? '', 'base64url').toString())).toEqual({
      alg: 'RS256',
      typ: 'JWT',
    })
    const claims = JSON.parse(Buffer.from(payload ?? '', 'base64url').toString()) as {
      iss: string
      iat: number
      exp: number
    }
    expect(claims.iss).toBe('12345')
    expect(claims.exp - claims.iat).toBe(600)
  })

  it('extracts the key from both supported credential record shapes', () => {
    expect(privateKeyOf(GRANT, 'k')).toBe(PRIVATE_PEM)
    expect(privateKeyOf({ kind: 'api-key', key: PRIVATE_PEM }, 'k')).toBe(PRIVATE_PEM)
  })
})
