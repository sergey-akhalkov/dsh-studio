import { generateKeyPairSync } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { CommandResult, CommandRunner } from '../src/host/command.ts'
import { parseBacklogConfig } from '../src/host/config.ts'
import type { CredentialReader, GithubApi } from '../src/host/github.ts'
import { runPreflight } from '../src/host/preflight.ts'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop()
    if (cleanup !== undefined) await cleanup()
  }
})

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const PRIVATE_PEM = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
const SECRET_KEY = 'dsh-studio-backlog/github-app'
const APP_TOKEN = 'ghs_installation'

interface RecordedCommand {
  command: string
  args: readonly string[]
  env?: NodeJS.ProcessEnv
  cwd?: string
}

function fakeRunner(responses: Record<string, Partial<CommandResult>>): {
  runner: CommandRunner
  calls: RecordedCommand[]
} {
  const calls: RecordedCommand[] = []
  const runner: CommandRunner = {
    run(command, args, options) {
      calls.push({
        command,
        args,
        ...(options?.env === undefined ? {} : { env: options.env }),
        ...(options?.cwd === undefined ? {} : { cwd: options.cwd }),
      })
      const key = `${command} ${args.join(' ')}`
      const response = responses[key]
      if (response === undefined) {
        return Promise.resolve({ exitCode: 1, stdout: '', stderr: `unexpected ${key}` })
      }
      return Promise.resolve({
        exitCode: response.exitCode ?? 0,
        stdout: response.stdout ?? '',
        stderr: response.stderr ?? '',
      })
    },
  }
  return { runner, calls }
}

const GH_COMMANDS = {
  'gh auth status': { stdout: 'Logged in\n' },
  'gh api user --json login': { stdout: '{"login":"owner"}\n' },
  'gh repo view --json nameWithOwner': { stdout: '{"nameWithOwner":"owner/name"}\n' },
  'openspec list --json': { stdout: '{"root":{"path":"openspec"}}\n' },
  'gh label list --limit 100 --json name': {
    stdout: JSON.stringify([
      { name: 'approved for work' },
      { name: 'automation' },
      { name: 'exploratory testing' },
      { name: 'refactoring' },
    ]),
  },
}

function fakeApi(options: { repository?: string | null; refuseToken?: boolean } = {}) {
  const requests: Array<{ method: string; path: string; token: string }> = []
  const api: GithubApi = {
    request<T>(request: {
      readonly method: 'GET' | 'POST' | 'PATCH' | 'DELETE'
      readonly path: string
      readonly token: string
    }): Promise<{ readonly status: number; readonly data: T }> {
      requests.push({ method: request.method, path: request.path, token: request.token })
      if (request.path.endsWith('/access_tokens')) {
        return Promise.resolve(
          options.refuseToken === true
            ? { status: 404, data: {} as T }
            : {
                status: 201,
                data: { token: APP_TOKEN, expires_at: '2026-12-12T13:00:00Z' } as T,
              },
        )
      }
      if (request.path === '/app') {
        return Promise.resolve({ status: 200, data: { slug: 'dsh-agent' } as T })
      }
      if (request.path === '/installation/repositories') {
        const repository = options.repository === undefined ? 'owner/name' : options.repository
        return Promise.resolve({
          status: 200,
          data: {
            repositories: repository === null ? [] : [{ full_name: repository }],
          } as T,
        })
      }
      return Promise.resolve({ status: 404, data: {} as T })
    },
  }
  return { api, requests }
}

function credentials(record?: {
  kind: 'grant'
  payload: { privateKey: string }
}): CredentialReader {
  return { readRecord: () => Promise.resolve(record) }
}

function input(overrides: Record<string, unknown> = {}) {
  const { runner: gh, calls } = fakeRunner(GH_COMMANDS)
  const { runner: openspec } = fakeRunner({
    'openspec list --json': { stdout: '{"root":{"path":"openspec"}}\n' },
  })
  const { api } = fakeApi()
  return {
    value: {
      root: 'checkout',
      config: parseBacklogConfig(
        JSON.stringify({
          app: { appId: '12345', installationId: '67890' },
        }),
        'checkout',
      ),
      credentials: credentials({ kind: 'grant', payload: { privateKey: PRIVATE_PEM } }),
      api,
      gh,
      openspec,
      ...overrides,
    },
    calls,
  }
}

describe('backlog preflight', () => {
  it('accepts a complete installation and reports the identities', async () => {
    const { value, calls } = input()
    const { api, requests } = fakeApi()
    const result = await runPreflight({ ...value, api })
    expect(result).toEqual({
      ok: true,
      repository: 'owner/name',
      ownerLogin: 'owner',
      appLogin: 'dsh-agent[bot]',
    })
    const names = calls.map((call) => `${call.command} ${call.args.join(' ')}`)
    expect(names).toEqual([
      'gh auth status',
      'gh api user --json login',
      'gh repo view --json nameWithOwner',
      'gh label list --limit 100 --json name',
    ])
    expect(calls[2]?.env?.GH_TOKEN).toBe(APP_TOKEN)
    expect(calls[3]?.env?.GH_TOKEN).toBe(APP_TOKEN)
    expect(requests.map((request) => `${request.method} ${request.path}`)).toEqual([
      'POST /app/installations/67890/access_tokens',
      'GET /app',
      'GET /installation/repositories',
    ])
    expect(requests[0]?.token).not.toBe(APP_TOKEN)
    expect(requests[2]?.token).toBe(APP_TOKEN)
    expect(
      calls.every((call) => !/create|comment|edit|reopen|delete|push/u.test(call.args.join(' '))),
    ).toBe(true)
  })

  it('stops on a failed gh auth status with one remedy and no further command', async () => {
    const root = await mkdtemp(join(tmpdir(), 'backlog-preflight-'))
    cleanups.push(async () => {
      await rm(root, { recursive: true, force: true })
    })
    const { runner: gh, calls } = fakeRunner({
      'gh auth status': { exitCode: 1, stderr: 'not logged in' },
    })
    const { value } = input()
    const result = await runPreflight({ ...value, root, gh })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.remedy).toMatch(/gh auth login/u)
    expect(calls.map((call) => call.args.join(' '))).toEqual(['auth status'])
    expect(existsSync(join(root, '.dsh'))).toBe(false)
  })

  it('stops when the private-key profile secret is missing', async () => {
    const { value, calls } = input({ credentials: credentials(undefined) })
    const { api, requests } = fakeApi()
    const result = await runPreflight({ ...value, api })
    expect(result).toMatchObject({ ok: false })
    if (result.ok) return
    expect(result.remedy).toContain(SECRET_KEY)
    expect(result.remedy).toMatch(/profile secret/u)
    expect(requests).toHaveLength(0)
    expect(calls).toHaveLength(2)
  })

  it('stops when the app installation does not cover the repository', async () => {
    const { value, calls } = input()
    const { api } = fakeApi({ repository: null })
    const result = await runPreflight({ ...value, api })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.remedy).toMatch(/Install the GitHub App on owner\/name/u)
    expect(calls).toHaveLength(3)
  })

  it('stops on a missing label and names the label to create', async () => {
    const { value } = input()
    const { runner: gh, calls } = fakeRunner({
      ...GH_COMMANDS,
      'gh label list --limit 100 --json name': {
        stdout: JSON.stringify([{ name: 'approved for work' }, { name: 'automation' }]),
      },
    })
    const { api } = fakeApi()
    const result = await runPreflight({ ...value, gh, api })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.remedy).toContain('Create the missing label "exploratory testing"')
    expect(calls.map((call) => call.args.join(' '))).toContain('label list --limit 100 --json name')
  })

  it('stops on a missing OpenSpec root', async () => {
    const { value } = input()
    const { runner: gh } = fakeRunner(GH_COMMANDS)
    const { runner: openspec } = fakeRunner({
      'openspec list --json': { stdout: '{"root":null}\n' },
    })
    const { api } = fakeApi()
    const result = await runPreflight({ ...value, gh, api, openspec })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.remedy).toMatch(/openspec init/u)
  })

  it('stops when an enabled retro job lacks the session-retro row', async () => {
    const { value } = input()
    const config = parseBacklogConfig(
      JSON.stringify({
        app: { appId: '12345', installationId: '67890' },
        jobs: [{ id: 'retro', enabled: true }],
      }),
      'checkout',
    )
    const { runner: gh } = fakeRunner(GH_COMMANDS)
    const { api } = fakeApi()
    const result = await runPreflight({
      ...value,
      config,
      gh,
      api,
      tools: { get: () => undefined },
    })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.remedy).toContain('dsh-studio-session-retro')
  })

  it('stops with one remedy for a tracker without an adapter', async () => {
    const { value } = input()
    const config = parseBacklogConfig(JSON.stringify({ tracker: 'onedev' }), 'checkout')
    const result = await runPreflight({ ...value, config })
    expect(result).toMatchObject({ ok: false })
    if (result.ok) return
    expect(result.remedy).toMatch(/tracker "github".*onedev/u)
  })

  it('stops when the installation token is refused', async () => {
    const { value } = input()
    const { api } = fakeApi({ refuseToken: true })
    const result = await runPreflight({ ...value, api })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.remedy).toMatch(/installation token was refused/u)
  })
})
