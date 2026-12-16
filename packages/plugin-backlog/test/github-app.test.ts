import { createVerify, generateKeyPairSync } from 'node:crypto'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { isAppAuthored, ownerApprovalOf } from '../src/host/approval.ts'
import {
  appAccountOf,
  appJwt,
  appLoginOf,
  appTokenEnv,
  type CredentialRecord,
  fetchGithubApi,
  installationTokenProvider,
  isAppAccount,
  isAppLogin,
  mintInstallationToken,
  privateKeyOf,
  readPrivateKey,
} from '../src/host/github.ts'

const packageDir = fileURLToPath(new URL('..', import.meta.url))
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const PRIVATE_PEM = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
const SECRET_KEY = 'dsh-studio-backlog/github-app'

function fakeCredentials(record?: CredentialRecord) {
  const reads: string[] = []
  return {
    reads,
    readRecord(key: string): Promise<CredentialRecord | undefined> {
      reads.push(key)
      return Promise.resolve(record)
    },
  }
}

function fakeApi(responses: Array<{ status: number; data: unknown }>) {
  const requests: Array<{ method: string; path: string; token: string }> = []
  return {
    requests,
    request<T>(request: {
      readonly method: string
      readonly path: string
      readonly token: string
    }): Promise<{ status: number; data: T }> {
      requests.push({ method: request.method, path: request.path, token: request.token })
      const response = responses.shift() ?? { status: 500, data: {} }
      return Promise.resolve({ status: response.status, data: response.data as T })
    },
  }
}

function decodePart(part: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as Record<string, unknown>
}

/** Find one text file set under the production surface of the package. */
function productionFiles(directory: string): string[] {
  const found: string[] = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'lib' || entry.name === 'test') continue
    const path = join(directory, entry.name)
    if (entry.isDirectory()) found.push(...productionFiles(path))
    else if (entry.isFile() && /\.(?:ts|json|yml|md)$/u.test(entry.name)) found.push(path)
  }
  return found
}

describe('GitHub App identity', () => {
  it('signs a verifiable app JWT with the declared identity and lifetime', () => {
    const now = Date.parse('2026-12-12T12:00:00.000Z')
    const jwt = appJwt('12345', PRIVATE_PEM, now)
    const [header, payload, signature] = jwt.split('.')
    expect(decodePart(header as string)).toEqual({ alg: 'RS256', typ: 'JWT' })
    expect(decodePart(payload as string)).toMatchObject({
      iss: '12345',
      iat: now / 1000 - 60,
      exp: now / 1000 + 540,
    })
    const verifier = createVerify('RSA-SHA256')
    verifier.update(`${String(header)}.${String(payload)}`)
    verifier.end()
    expect(verifier.verify(publicKey, Buffer.from(String(signature), 'base64url'))).toBe(true)
  })

  it('reads the private key from the profile secret and never returns it onward', async () => {
    const credentials = fakeCredentials({
      kind: 'grant',
      payload: { privateKey: PRIVATE_PEM },
    })
    expect(await readPrivateKey(credentials, SECRET_KEY)).toBe(PRIVATE_PEM)
    expect(credentials.reads).toEqual([SECRET_KEY])
    expect(() => privateKeyOf(undefined, SECRET_KEY)).toThrow(
      new RegExp(`${SECRET_KEY}.*profile secret`, 'u'),
    )
    // The error never repeats the secret material.
    try {
      privateKeyOf({ kind: 'grant', payload: 'not-a-key' }, SECRET_KEY)
    } catch (error) {
      expect(String(error)).not.toContain('PRIVATE KEY')
    }
  })

  it('mints one installation token per call and never passes a token as an argument', async () => {
    const api = fakeApi([
      { status: 201, data: { token: 'ghs_first', expires_at: '2026-12-12T13:00:00Z' } },
      { status: 201, data: { token: 'ghs_second', expires_at: '2026-12-12T14:00:00Z' } },
    ])
    const first = await mintInstallationToken({
      appId: '12345',
      installationId: '67890',
      privateKey: PRIVATE_PEM,
      api,
    })
    const second = await mintInstallationToken({
      appId: '12345',
      installationId: '67890',
      privateKey: PRIVATE_PEM,
      api,
    })
    expect(first.token).toBe('ghs_first')
    expect(second.token).toBe('ghs_second')
    expect(api.requests.map((request) => request.path)).toEqual([
      '/app/installations/67890/access_tokens',
      '/app/installations/67890/access_tokens',
    ])
    for (const request of api.requests) {
      expect(request.method).toBe('POST')
      expect(request.token.startsWith('Bearer ')).toBe(false)
      expect(request.token.split('.')).toHaveLength(3)
    }
    expect(appTokenEnv(first.token, { PATH: 'x' })).toMatchObject({
      PATH: 'x',
      GH_TOKEN: 'ghs_first',
      GITHUB_TOKEN: 'ghs_first',
    })
  })

  it('refuses a refused installation token with one remedy', async () => {
    const api = fakeApi([{ status: 404, data: { message: 'Not Found' } }])
    await expect(
      mintInstallationToken({
        appId: '12345',
        installationId: '67890',
        privateKey: PRIVATE_PEM,
        api,
      }),
    ).rejects.toThrow(
      /installation token was refused.*install the app.*app id and installation id/u,
    )
  })

  it('resolves the app bot login from the authenticated app record', async () => {
    const api = fakeApi([
      { status: 200, data: { slug: 'dsh-agent', id: 4242 } },
      { status: 200, data: { id: 777, login: 'dsh-agent[bot]', type: 'Bot' } },
    ])
    expect(await appLoginOf({ appId: '12345', privateKey: PRIVATE_PEM, api })).toBe(
      'dsh-agent[bot]',
    )
    expect(api.requests[0]).toMatchObject({ method: 'GET', path: '/app' })
    expect(api.requests[1]).toMatchObject({ method: 'GET', path: '/users/dsh-agent%5Bbot%5D' })
  })

  it('resolves the stable app account id with its bot login', async () => {
    const api = fakeApi([
      { status: 200, data: { slug: 'dsh-agent', id: 4242 } },
      { status: 200, data: { id: 777, login: 'dsh-agent[bot]', type: 'Bot' } },
    ])
    expect(await appAccountOf({ appId: '12345', privateKey: PRIVATE_PEM, api })).toEqual({
      login: 'dsh-agent[bot]',
      id: 777,
    })
  })

  it('renews installation tokens at operation boundaries without owner fallback', async () => {
    let now = Date.parse('2026-12-12T12:00:00.000Z')
    let mints = 0
    const provider = installationTokenProvider({
      now: () => now,
      mint: () => {
        mints += 1
        return Promise.resolve({
          token: `ghs_${String(mints)}`,
          expiresAt: new Date(now + 10 * 60 * 1000).toISOString(),
        })
      },
    })
    expect(await provider.token()).toBe('ghs_1')
    expect(await provider.token()).toBe('ghs_1')
    now += 5 * 60 * 1000 + 1
    expect(await provider.token()).toBe('ghs_2')
    expect(mints).toBe(2)
    const failing = installationTokenProvider({
      now: () => now,
      mint: () => Promise.reject(new Error('the private key secret is missing')),
    })
    await expect(failing.token()).rejects.toThrow(/private key secret is missing/u)
  })

  it('uses fetch without a shell and reports a structured status', async () => {
    const original = globalThis.fetch
    const calls: Array<{ url: string; init: RequestInit }> = []
    globalThis.fetch = ((url: string, init: RequestInit) => {
      calls.push({ url, init })
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true }), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        }),
      )
    }) as typeof fetch
    try {
      const api = fetchGithubApi('https://api.example.test')
      const response = await api.request({
        method: 'POST',
        path: '/repos/o/r/git/refs',
        token: 'app-token',
        body: { ref: 'refs/heads/automation/claim/x', sha: 'a'.repeat(40) },
      })
      expect(response).toEqual({ status: 201, data: { ok: true } })
      expect(calls[0]?.url).toBe('https://api.example.test/repos/o/r/git/refs')
      expect(calls[0]?.init.headers).toMatchObject({ authorization: 'Bearer app-token' })
      expect(String(calls[0]?.init.body)).toContain('refs/heads/automation/claim/x')
    } finally {
      globalThis.fetch = original
    }
  })

  it('keeps no private key or token in the tracked production surface', () => {
    const keyMarker = ['-----BEGIN ', '(?:RSA |EC |DSA |OPENSSH )', 'PRIVATE KEY-----'].join('')
    const tokenMarkers = [
      ['gh', '[pousr]_', '[A-Za-z0-9]{20,}'].join(''),
      ['github', '_pat_', '[A-Za-z0-9_]{20,}'].join(''),
      ['sk', '-', '[A-Za-z0-9]{20,}'].join(''),
    ]
    const patterns = [new RegExp(keyMarker), ...tokenMarkers.map((pattern) => new RegExp(pattern))]
    const files = productionFiles(packageDir)
    expect(files.length).toBeGreaterThan(0)
    for (const file of files) {
      if (!statSync(file).isFile()) continue
      const content = readFileSync(file, 'utf8')
      for (const pattern of patterns) {
        expect(pattern.test(content), `${file} carries secret material`).toBe(false)
      }
    }
  })
})

describe('owner approval review', () => {
  const presentation = { headSha: 'head-1', presentedAt: '2026-12-12T12:00:00Z' }
  const ownerLogin = 'owner'
  const appLogin = 'dsh-agent[bot]'
  const review = (overrides: Record<string, unknown> = {}) => ({
    id: 1,
    user: { login: ownerLogin },
    state: 'APPROVED',
    commit_id: 'head-1',
    submitted_at: '2026-12-12T12:05:00Z',
    ...overrides,
  })

  it('accepts the owner approval of the presented head after the presentation', () => {
    expect(
      ownerApprovalOf({
        reviews: [review()],
        ownerLogin,
        appLogin,
        presentation,
      })?.id,
    ).toBe(1)
  })

  it('never counts the app review or a foreign review as the owner approval', () => {
    expect(
      ownerApprovalOf({
        reviews: [review({ user: { login: appLogin }, id: 2 })],
        ownerLogin,
        appLogin,
        presentation,
      }),
    ).toBeUndefined()
    expect(
      ownerApprovalOf({
        reviews: [review({ user: { login: 'stranger' }, id: 3 })],
        ownerLogin,
        appLogin,
        presentation,
      }),
    ).toBeUndefined()
    expect(isAppAuthored({ user: { login: appLogin } }, appLogin)).toBe(true)
    expect(
      ownerApprovalOf({
        reviews: [review()],
        ownerLogin: appLogin,
        appLogin,
        presentation,
      }),
    ).toBeUndefined()
  })

  it('ignores an approval before the presentation, of another head, or a remark', () => {
    const common = { ownerLogin, appLogin, presentation }
    expect(
      ownerApprovalOf({
        ...common,
        reviews: [review({ submitted_at: '2026-12-12T11:59:00Z' })],
      }),
    ).toBeUndefined()
    expect(
      ownerApprovalOf({ ...common, reviews: [review({ commit_id: 'head-0' })] }),
    ).toBeUndefined()
    expect(
      ownerApprovalOf({ ...common, reviews: [review({ state: 'CHANGES_REQUESTED' })] }),
    ).toBeUndefined()
  })

  it('recognizes both bot login representations and rejects mismatched identifiers', () => {
    expect(isAppAccount({ login: 'dsh-agent[bot]' }, 'dsh-agent[bot]')).toBe(true)
    expect(isAppAccount({ login: 'app/dsh-agent' }, 'dsh-agent[bot]')).toBe(true)
    expect(isAppAccount({ login: 'dsh-agent' }, 'dsh-agent[bot]')).toBe(false)
    expect(isAppAccount({ login: 'dsh-agent', type: 'Bot' }, 'dsh-agent[bot]')).toBe(true)
    expect(
      isAppAccount({ login: 'dsh-agent[bot]', id: 999 }, { login: 'dsh-agent[bot]', id: 4242 }),
    ).toBe(false)
    expect(
      isAppAccount({ login: 'renamed-bot', id: 4242 }, { login: 'dsh-agent[bot]', id: 4242 }),
    ).toBe(true)
    expect(isAppAccount({ login: 'dsh-agent-human' }, 'dsh-agent[bot]')).toBe(false)
  })

  it('recognizes the app review in both representations in ownerApprovalOf', () => {
    const common = { ownerLogin, appLogin, presentation }
    for (const user of [{ login: 'dsh-agent[bot]' }, { login: 'app/dsh-agent' }]) {
      expect(ownerApprovalOf({ ...common, reviews: [review({ user })] })).toBeUndefined()
    }
    expect(isAppAuthored({ user: { login: 'app/dsh-agent' } }, 'dsh-agent[bot]')).toBe(true)
    expect(isAppAuthored({ user: { login: 'dsh-agent[bot]' } }, 'dsh-agent[bot]')).toBe(true)
    expect(isAppAuthored({ user: { login: 'dsh-agent' } }, 'dsh-agent[bot]')).toBe(false)
  })

  it('never processes the same review twice and takes the newest accepted one', () => {
    expect(
      ownerApprovalOf({
        reviews: [review()],
        ownerLogin,
        appLogin,
        presentation,
        processedReviewIds: new Set([1]),
      }),
    ).toBeUndefined()
    expect(
      ownerApprovalOf({
        reviews: [review(), review({ id: 9, submitted_at: '2026-12-12T12:10:00Z' })],
        ownerLogin,
        appLogin,
        presentation,
      })?.id,
    ).toBe(9)
  })
})

describe('app identity recognition', () => {
  const appLogin = 'dsh-agent[bot]'

  it('accepts the API bot login and the CLI app login', () => {
    expect(isAppLogin('dsh-agent[bot]', appLogin)).toBe(true)
    expect(isAppLogin('app/dsh-agent', appLogin)).toBe(true)
  })

  it('never accepts a human login that equals the app slug alone', () => {
    expect(isAppLogin('dsh-agent', appLogin)).toBe(false)
    expect(isAppLogin('dsh-agent', appLogin, false)).toBe(false)
  })

  it('accepts the bare slug only when the caller confirmed a bot', () => {
    expect(isAppLogin('dsh-agent', appLogin, true)).toBe(true)
  })

  it('rejects a login for an empty configured app', () => {
    expect(isAppLogin('app/dsh-agent', '')).toBe(false)
  })
})
