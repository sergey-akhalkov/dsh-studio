import { generateKeyPairSync } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  type CommandResult,
  type CommandRunner,
  commandInvocation,
  defaultCommandRunner,
} from '../src/host/command.ts'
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
  'gh api user': { stdout: '{"login":"owner","id":1,"type":"User"}\n' },
  'gh repo view --json nameWithOwner': { stdout: '{"nameWithOwner":"owner/name"}\n' },
  'openspec list --json': { stdout: '{"root":{"path":"openspec"}}\n' },
  'gh label list --limit 100 --json name': {
    stdout: JSON.stringify([
      { name: 'approved for work' },
      { name: 'automation' },
      { name: 'exploratory testing' },
      { name: 'refactoring' },
      { name: 'openspec-explore' },
      { name: 'openspec-explore-done' },
      { name: 'openspec-propose' },
      { name: 'openspec-propose-done' },
      { name: 'openspec-change-proposal' },
      { name: 'openspec-apply-ready' },
      { name: 'openspec-apply' },
      { name: 'openspec-change-applying' },
      { name: 'openspec-apply-done' },
    ]),
  },
}

const OPENSPEC_LABELS = [
  'openspec-explore',
  'openspec-explore-done',
  'openspec-propose',
  'openspec-propose-done',
  'openspec-change-proposal',
  'openspec-apply-ready',
  'openspec-apply',
  'openspec-change-applying',
  'openspec-apply-done',
].map((name) => ({ name }))

/** The preflight calls `openspec` through the platform invocation, not a raw name. */
function openspecKey(): string {
  const invocation = commandInvocation('openspec', ['list', '--json'])
  return `${invocation.command} ${invocation.args.join(' ')}`
}

function openspecRunner(stdout: string): { runner: CommandRunner; calls: RecordedCommand[] } {
  return fakeRunner({ [openspecKey()]: { stdout } })
}

function fakeApi(
  options: {
    repository?: string | null
    refuseToken?: boolean
    repositoryPage?: number
    throwInstallation?: boolean
  } = {},
) {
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
      if (request.path.startsWith('/users/')) {
        return Promise.resolve({
          status: 200,
          data: { id: 777, login: 'dsh-agent[bot]', type: 'Bot' } as T,
        })
      }
      if (request.path.startsWith('/installation/repositories')) {
        if (options.throwInstallation === true) {
          return Promise.reject(new TypeError('fetch failed'))
        }
        const page = Number(/(?:\?|&)page=(\d+)/u.exec(request.path)?.[1] ?? '1')
        const target = options.repositoryPage ?? 1
        if (page < target) {
          return Promise.resolve({
            status: 200,
            data: {
              repositories: Array.from({ length: 100 }, (_, index) => ({
                full_name: `other/repository-${String(index)}`,
              })),
            } as T,
          })
        }
        if (page > target) {
          return Promise.resolve({ status: 200, data: { repositories: [] } as T })
        }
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
  const { runner: openspec } = openspecRunner('{"root":{"path":"openspec"}}\n')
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
      appAccountId: 777,
    })
    const names = calls.map((call) => `${call.command} ${call.args.join(' ')}`)
    expect(names).toEqual([
      'gh auth status',
      'gh api user',
      'gh repo view --json nameWithOwner',
      'gh label list --limit 100 --json name',
    ])
    expect(calls[2]?.env?.GH_TOKEN).toBe(APP_TOKEN)
    expect(calls[3]?.env?.GH_TOKEN).toBe(APP_TOKEN)
    expect(requests.map((request) => `${request.method} ${request.path}`)).toEqual([
      'POST /app/installations/67890/access_tokens',
      'GET /app',
      'GET /users/dsh-agent%5Bbot%5D',
      'GET /installation/repositories?per_page=100&page=1',
    ])
    expect(requests[0]?.token).not.toBe(APP_TOKEN)
    expect(requests[1]?.token).toBe(requests[2]?.token)
    expect(requests[3]?.token).toBe(APP_TOKEN)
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

  it('requires every OpenSpec stage label with one remedy', async () => {
    const { value } = input()
    const { runner: gh } = fakeRunner({
      ...GH_COMMANDS,
      'gh label list --limit 100 --json name': {
        stdout: JSON.stringify([
          { name: 'approved for work' },
          { name: 'automation' },
          { name: 'exploratory testing' },
          { name: 'refactoring' },
          { name: 'openspec-explore' },
          { name: 'openspec-explore-done' },
          { name: 'openspec-propose' },
          { name: 'openspec-propose-done' },
          { name: 'openspec-change-proposal' },
          { name: 'openspec-apply-ready' },
          { name: 'openspec-change-applying' },
          { name: 'openspec-apply-done' },
        ]),
      },
    })
    const { api } = fakeApi()
    const result = await runPreflight({ ...value, gh, api })
    expect(result).toEqual({
      ok: false,
      remedy: 'Create the missing label "openspec-apply" with `gh label create "openspec-apply"`',
    })
  })

  it('stops an enabled dependency job on a missing label and writes nothing', async () => {
    const root = await mkdtemp(join(tmpdir(), 'backlog-preflight-'))
    cleanups.push(async () => {
      await rm(root, { recursive: true, force: true })
    })
    const { runner: gh } = fakeRunner(GH_COMMANDS)
    const config = parseBacklogConfig(
      JSON.stringify({
        app: { appId: '12345', installationId: '67890' },
        jobs: [{ id: 'dependency-update', enabled: true }],
      }),
      root,
    )
    const { api } = fakeApi()
    const result = await runPreflight({ ...input().value, root, config, gh, api })
    expect(result).toEqual({
      ok: false,
      remedy:
        'Create the missing label "dependencies-updates" with `gh label create "dependencies-updates"`',
    })
    expect(await readdir(root)).toEqual([])
  })

  it('stops an enabled dependency job when the checkout has no readable inventory', async () => {
    const root = await mkdtemp(join(tmpdir(), 'backlog-preflight-'))
    cleanups.push(async () => {
      await rm(root, { recursive: true, force: true })
    })
    const { runner: gh } = fakeRunner({
      ...GH_COMMANDS,
      'gh label list --limit 100 --json name': {
        stdout: JSON.stringify([
          { name: 'approved for work' },
          { name: 'automation' },
          { name: 'dependencies-updates' },
          { name: 'exploratory testing' },
          { name: 'refactoring' },
          ...OPENSPEC_LABELS,
          { name: 'openspec-explore' },
          { name: 'openspec-explore-done' },
          { name: 'openspec-propose' },
          { name: 'openspec-propose-done' },
          { name: 'openspec-change-proposal' },
          { name: 'openspec-apply-ready' },
          { name: 'openspec-apply' },
          { name: 'openspec-change-applying' },
          { name: 'openspec-apply-done' },
        ]),
      },
    })
    const config = parseBacklogConfig(
      JSON.stringify({
        app: { appId: '12345', installationId: '67890' },
        jobs: [{ id: 'dependency-update', enabled: true }],
      }),
      root,
    )
    const { api } = fakeApi()
    const result = await runPreflight({ ...input().value, root, config, gh, api })
    expect(result).toEqual({
      ok: false,
      remedy:
        'Restore packages/plugin-dependencies/dependencies.yml in the automation checkout; the dependency inventory could not be read',
    })
    expect(await readdir(root)).toEqual([])
  })

  it('accepts an enabled dependency job with its label and a readable inventory', async () => {
    const root = await mkdtemp(join(tmpdir(), 'backlog-preflight-'))
    cleanups.push(async () => {
      await rm(root, { recursive: true, force: true })
    })
    await mkdir(join(root, 'packages', 'plugin-dependencies'), { recursive: true })
    await writeFile(
      join(root, 'packages', 'plugin-dependencies', 'dependencies.yml'),
      'version: 1\nrows: []\n',
      'utf8',
    )
    const { runner: gh } = fakeRunner({
      ...GH_COMMANDS,
      'gh label list --limit 100 --json name': {
        stdout: JSON.stringify([
          { name: 'approved for work' },
          { name: 'automation' },
          { name: 'dependencies-updates' },
          { name: 'exploratory testing' },
          { name: 'refactoring' },
          ...OPENSPEC_LABELS,
        ]),
      },
    })
    const config = parseBacklogConfig(
      JSON.stringify({
        app: { appId: '12345', installationId: '67890' },
        jobs: [{ id: 'dependency-update', enabled: true }],
      }),
      root,
    )
    const { api } = fakeApi()
    const result = await runPreflight({ ...input().value, root, config, gh, api })
    expect(result).toMatchObject({ ok: true, repository: 'owner/name' })
  })

  it('accepts an enabled performance job with its label, tools, skills, and non-colliding approval label', async () => {
    const { value } = input()
    const config = parseBacklogConfig(
      JSON.stringify({
        app: { appId: '12345', installationId: '67890' },
        jobs: [{ id: 'performance-tuning', enabled: true }],
      }),
      'checkout',
    )
    const { runner: gh } = fakeRunner({
      ...GH_COMMANDS,
      'gh label list --limit 100 --json name': {
        stdout: JSON.stringify([
          { name: 'approved for work' },
          { name: 'automation' },
          { name: 'exploratory testing' },
          { name: 'refactoring' },
          { name: 'performance-optimization' },
          ...OPENSPEC_LABELS,
        ]),
      },
    })
    const { api } = fakeApi()
    const tools = new Set(['performance_evidence', 'performance_window', 'backlog_publish'])
    const result = await runPreflight({
      ...value,
      config,
      gh,
      api,
      tools: { get: (name) => (tools.has(name) ? {} : undefined) },
      skills: {
        list: () =>
          Promise.resolve([{ name: 'backlog-performance-tuning' }, { name: 'openspec-explore' }]),
      },
    })
    expect(result.ok).toBe(true)
  })

  it('stops an enabled performance job when the label, tools, or exploration skill is missing', async () => {
    const { value } = input()
    const config = parseBacklogConfig(
      JSON.stringify({
        app: { appId: '12345', installationId: '67890' },
        jobs: [{ id: 'performance-tuning', enabled: true }],
      }),
      'checkout',
    )
    const { api } = fakeApi()
    const missingLabel = await runPreflight({ ...value, config, api })
    expect(missingLabel.ok).toBe(false)
    if (!missingLabel.ok) {
      expect(missingLabel.remedy).toContain('performance-optimization')
    }
    const { runner: gh } = fakeRunner({
      ...GH_COMMANDS,
      'gh label list --limit 100 --json name': {
        stdout: JSON.stringify([
          { name: 'approved for work' },
          { name: 'automation' },
          { name: 'exploratory testing' },
          { name: 'refactoring' },
          { name: 'performance-optimization' },
          ...OPENSPEC_LABELS,
        ]),
      },
    })
    const missingTools = await runPreflight({
      ...value,
      config,
      gh,
      api,
      tools: { get: () => undefined },
      skills: {
        list: () =>
          Promise.resolve([{ name: 'backlog-performance-tuning' }, { name: 'openspec-explore' }]),
      },
    })
    expect(missingTools.ok).toBe(false)
    if (!missingTools.ok) {
      expect(missingTools.remedy).toContain('performance_evidence')
      expect(missingTools.remedy).toContain('performance_window')
      expect(missingTools.remedy).toContain('backlog_publish')
    }
    const missingSkill = await runPreflight({
      ...value,
      config,
      gh,
      api,
      tools: {
        get: (name) =>
          ['performance_evidence', 'performance_window', 'backlog_publish'].includes(name)
            ? {}
            : undefined,
      },
      skills: { list: () => Promise.resolve([{ name: 'backlog-performance-tuning' }]) },
    })
    expect(missingSkill.ok).toBe(false)
    if (!missingSkill.ok) expect(missingSkill.remedy).toContain('openspec-explore')
  })

  it('stops an enabled performance job when the approval label collides case-insensitively', async () => {
    const { value } = input()
    const config = parseBacklogConfig(
      JSON.stringify({
        app: { appId: '12345', installationId: '67890' },
        labels: { approval: 'Performance-Optimization' },
        jobs: [{ id: 'performance-tuning', enabled: true }],
      }),
      'checkout',
    )
    const { runner: gh } = fakeRunner({
      ...GH_COMMANDS,
      'gh label list --limit 100 --json name': {
        stdout: JSON.stringify([
          { name: 'Performance-Optimization' },
          { name: 'automation' },
          { name: 'exploratory testing' },
          { name: 'refactoring' },
          { name: 'performance-optimization' },
          ...OPENSPEC_LABELS,
        ]),
      },
    })
    const { api } = fakeApi()
    const result = await runPreflight({
      ...value,
      config,
      gh,
      api,
      tools: {
        get: (name) =>
          ['performance_evidence', 'performance_window', 'backlog_publish'].includes(name)
            ? {}
            : undefined,
      },
      skills: {
        list: () =>
          Promise.resolve([{ name: 'backlog-performance-tuning' }, { name: 'openspec-explore' }]),
      },
    })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.remedy).toContain('.dsh/backlog.json')
      expect(result.remedy).toContain('labels.approval')
      expect(result.remedy).toContain('performance-optimization')
    }
  })

  it('detects the approval-label collision before any gh call even with only a lowercase label', async () => {
    const { value } = input()
    const config = parseBacklogConfig(
      JSON.stringify({
        app: { appId: '12345', installationId: '67890' },
        labels: { approval: 'performance-optimization' },
        jobs: [{ id: 'performance-tuning', enabled: true }],
      }),
      'checkout',
    )
    const { runner: gh, calls } = fakeRunner({})
    const { api } = fakeApi()
    const result = await runPreflight({
      ...value,
      config,
      gh,
      api,
      tools: {
        get: (name) =>
          ['performance_evidence', 'performance_window', 'backlog_publish'].includes(name)
            ? {}
            : undefined,
      },
      skills: {
        list: () =>
          Promise.resolve([{ name: 'backlog-performance-tuning' }, { name: 'openspec-explore' }]),
      },
    })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.remedy).toContain('.dsh/backlog.json')
      expect(result.remedy).toContain('labels.approval')
      expect(result.remedy).not.toContain('Create the missing label')
    }
    expect(calls).toEqual([])
  })

  it('rejects conflicts with owner request labels and reports a case-variant required label as a rename', async () => {
    for (const key of ['explore', 'propose', 'apply'] as const) {
      const config = parseBacklogConfig(
        JSON.stringify({
          app: { appId: '12345', installationId: '67890' },
          labels: { [key]: 'Performance-Optimization' },
          jobs: [{ id: 'performance-tuning', enabled: true }],
        }),
        'checkout',
      )
      const { runner: gh, calls } = fakeRunner({})
      const result = await runPreflight({
        ...input().value,
        config,
        gh,
        api: fakeApi().api,
        tools: {
          get: (name) =>
            ['performance_evidence', 'performance_window', 'backlog_publish'].includes(name)
              ? {}
              : undefined,
        },
        skills: {
          list: () =>
            Promise.resolve([{ name: 'backlog-performance-tuning' }, { name: 'openspec-explore' }]),
        },
      })
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.remedy).toContain(`labels.${key}`)
      expect(calls).toEqual([])
    }
    const { value } = input()
    const config = parseBacklogConfig(
      JSON.stringify({
        app: { appId: '12345', installationId: '67890' },
        jobs: [{ id: 'performance-tuning', enabled: true }],
      }),
      value.root,
    )
    const { runner: gh } = fakeRunner({
      ...GH_COMMANDS,
      'gh label list --limit 100 --json name': {
        stdout: JSON.stringify([
          ...(JSON.parse(GH_COMMANDS['gh label list --limit 100 --json name'].stdout) as Array<{
            name: string
          }>),
          { name: 'Performance-Optimization' },
        ]),
      },
    })
    const result = await runPreflight({
      ...value,
      config,
      gh,
      api: fakeApi().api,
      tools: {
        get: (name) =>
          ['performance_evidence', 'performance_window', 'backlog_publish'].includes(name)
            ? {}
            : undefined,
      },
      skills: {
        list: () =>
          Promise.resolve([{ name: 'backlog-performance-tuning' }, { name: 'openspec-explore' }]),
      },
    })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.remedy).toContain('Rename')
      expect(result.remedy).toContain('lower-case')
    }
  })

  it('stops on a missing OpenSpec root', async () => {
    const { value } = input()
    const { runner: gh } = fakeRunner(GH_COMMANDS)
    const { runner: openspec } = openspecRunner('{"root":null}\n')
    const { api } = fakeApi()
    const result = await runPreflight({ ...value, gh, api, openspec })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.remedy).toMatch(/openspec init/u)
  })

  it('reads the login from the supported gh api user response', async () => {
    const { value, calls } = input()
    const { api } = fakeApi()
    const result = await runPreflight({ ...value, api })
    expect(result).toMatchObject({ ok: true, ownerLogin: 'owner' })
    const ownerCall = calls.find((call) => call.args[0] === 'api')
    expect(ownerCall?.args).toEqual(['api', 'user'])
    expect(ownerCall?.args).not.toContain('--json')
  })

  it('pages the installation list to find the repository', async () => {
    const { value } = input()
    const { api, requests } = fakeApi({ repositoryPage: 2 })
    const result = await runPreflight({ ...value, api })
    expect(result).toMatchObject({ ok: true, repository: 'owner/name' })
    expect(requests.map((request) => request.path)).toContain(
      '/installation/repositories?per_page=100&page=2',
    )
  })

  it('converts a rejected installation request into one remedy line', async () => {
    const { value } = input()
    const { api } = fakeApi({ throwInstallation: true })
    const result = await runPreflight({ ...value, api })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.remedy).toMatch(/Check the GitHub App installation on owner\/name/u)
    expect(result.remedy).toMatch(/fetch failed/u)
    expect(result.remedy.split('\n')).toHaveLength(1)
  })

  it('runs openspec through cmd.exe on Windows', () => {
    expect(commandInvocation('openspec', ['list', '--json'], 'win32', 'custom-cmd.exe')).toEqual({
      command: 'custom-cmd.exe',
      args: ['/d', '/s', '/c', 'openspec "list" "--json"'],
    })
    expect(commandInvocation('openspec', ['list', '--json'], 'linux')).toEqual({
      command: 'openspec',
      args: ['list', '--json'],
    })
  })

  it.skipIf(process.platform !== 'win32')(
    'passes the real command-line arguments to a Windows CLI shim',
    async () => {
      const root = await mkdtemp(join(tmpdir(), 'backlog-shim-'))
      cleanups.push(async () => {
        await rm(root, { recursive: true, force: true })
      })
      // The wrapper records the arguments it really received: a shim that saw
      // `"list"` with its quotes is exactly what `unknown command '"list"'` means.
      await writeFile(
        join(root, 'record.mjs'),
        "import { writeFileSync } from 'node:fs'\nwriteFileSync(process.env.PROBE_OUT ?? '', JSON.stringify(process.argv.slice(2)))\n",
        'utf8',
      )
      await writeFile(
        join(root, 'backlog-probe.cmd'),
        '@echo off\nnode "%~dp0record.mjs" %*\n',
        'utf8',
      )
      const out = join(root, 'args.json')
      const invocation = commandInvocation('backlog-probe', ['list', '--json'], 'win32')
      const result = await defaultCommandRunner.run(invocation.command, invocation.args, {
        cwd: root,
        env: { ...process.env, PATH: `${root};${process.env.PATH ?? ''}`, PROBE_OUT: out },
      })
      expect(result.exitCode, result.stderr).toBe(0)
      expect(JSON.parse(await readFile(out, 'utf8'))).toEqual(['list', '--json'])
    },
  )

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
      skills: { list: () => Promise.resolve([{ name: 'session-retro' }]) },
    })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.remedy).toContain('dsh-studio-session-retro')
  })

  it('stops when the enabled retro job holds only the evidence tool', async () => {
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
      tools: { get: (name) => (name === 'session_retro_evidence' ? {} : undefined) },
      skills: { list: () => Promise.resolve([{ name: 'session-retro' }]) },
    })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.remedy).toContain('session_retro_publish')
  })

  it('stops when the retro skill is missing from the Host registry', async () => {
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
      tools: { get: () => ({}) },
      skills: { list: () => Promise.resolve([{ name: 'other' }]) },
    })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.remedy).toContain('session-retro skill')
  })

  it('accepts an enabled retro job with both tools and the skill', async () => {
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
      tools: { get: () => ({}) },
      skills: { list: () => Promise.resolve([{ name: 'session-retro' }]) },
    })
    expect(result).toMatchObject({ ok: true, repository: 'owner/name' })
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

describe('tokenomics conditional preflight', () => {
  const tokens = new Set(['tokenomics_evidence', 'tokenomics_window', 'backlog_publish'])
  const skills = {
    list: () => Promise.resolve([{ name: 'backlog-tokenomics' }, { name: 'openspec-explore' }]),
  }
  const tools = { get: (name: string) => (tokens.has(name) ? {} : undefined) }
  function ghWithLabels(labels: readonly string[]): CommandRunner & { calls?: unknown } {
    const base = JSON.parse(GH_COMMANDS['gh label list --limit 100 --json name'].stdout) as Array<{
      name: string
    }>
    return fakeRunner({
      ...GH_COMMANDS,
      'gh label list --limit 100 --json name': {
        stdout: JSON.stringify([...base, ...labels.map((name) => ({ name }))]),
      },
    }).runner
  }

  it('accepts an enabled tokenomics job with exact label, skills, tools, and missing optional tariff configuration', async () => {
    const config = parseBacklogConfig(
      JSON.stringify({
        app: { appId: '12345', installationId: '67890' },
        jobs: [{ id: 'tokenomics', enabled: true }],
      }),
      'checkout',
    )
    const { runner: gh, calls } = fakeRunner({
      ...GH_COMMANDS,
      'gh label list --limit 100 --json name': {
        stdout: JSON.stringify([
          ...(JSON.parse(GH_COMMANDS['gh label list --limit 100 --json name'].stdout) as Array<{
            name: string
          }>),
          { name: 'tokenomics' },
        ]),
      },
    })
    const result = await runPreflight({
      ...input().value,
      config,
      gh,
      api: fakeApi().api,
      tools,
      skills,
    })
    expect(result.ok).toBe(true)
    expect(
      calls.some((call) => call.args.some((arg) => /label.*create|create.*label/u.test(arg))),
    ).toBe(false)
  })

  it('imposes no tokenomics prerequisites while the job is disabled and creates no label', async () => {
    const config = parseBacklogConfig(
      JSON.stringify({ app: { appId: '12345', installationId: '67890' } }),
      'checkout',
    )
    const { runner: gh, calls } = fakeRunner(GH_COMMANDS)
    const result = await runPreflight({
      ...input().value,
      config,
      gh,
      api: fakeApi().api,
      tools: { get: () => undefined },
      skills: { list: () => Promise.resolve([]) },
    })
    expect(result.ok).toBe(true)
    expect(calls.some((call) => call.args.includes('create'))).toBe(false)
  })

  it('stops an enabled tokenomics job on a missing or case-variant label without creating it and on a case-insensitive owner-label collision before gh calls', async () => {
    const enabled = parseBacklogConfig(
      JSON.stringify({
        app: { appId: '12345', installationId: '67890' },
        jobs: [{ id: 'tokenomics', enabled: true }],
      }),
      'checkout',
    )
    for (const [labels, expected] of [
      [[], 'Create the missing label'],
      [['Tokenomics'], 'Rename the label'],
    ] as const) {
      const { runner: gh, calls } = fakeRunner({
        ...GH_COMMANDS,
        'gh label list --limit 100 --json name': {
          stdout: JSON.stringify([
            ...(JSON.parse(GH_COMMANDS['gh label list --limit 100 --json name'].stdout) as Array<{
              name: string
            }>),
            ...labels.map((name) => ({ name })),
          ]),
        },
      })
      const result = await runPreflight({
        ...input().value,
        config: enabled,
        gh,
        api: fakeApi().api,
        tools,
        skills,
      })
      expect(result.ok).toBe(false)
      if (!result.ok) {
        expect(result.remedy).toContain(expected)
        expect(result.remedy).toContain('tokenomics')
      }
      expect(calls.some((call) => call.args.includes('create'))).toBe(false)
    }
    for (const key of ['approval', 'explore', 'propose', 'apply'] as const) {
      const colliding = parseBacklogConfig(
        JSON.stringify({
          app: { appId: '12345', installationId: '67890' },
          labels: { [key]: 'Tokenomics' },
          jobs: [{ id: 'tokenomics', enabled: true }],
        }),
        'checkout',
      )
      const { runner: gh, calls } = fakeRunner({})
      const result = await runPreflight({
        ...input().value,
        config: colliding,
        gh,
        api: fakeApi().api,
        tools,
        skills,
      })
      expect(result.ok).toBe(false)
      if (!result.ok) {
        expect(result.remedy).toContain('.dsh/backlog.json')
        expect(result.remedy).toContain(`labels.${key}`)
        expect(result.remedy).not.toContain('Create the missing label')
      }
      expect(calls).toEqual([])
    }
  })

  it('stops an enabled tokenomics job when its skill, exploration method, evidence tool, window tool, or publisher is missing', async () => {
    const config = parseBacklogConfig(
      JSON.stringify({
        app: { appId: '12345', installationId: '67890' },
        jobs: [{ id: 'tokenomics', enabled: true }],
      }),
      'checkout',
    )
    const gh = ghWithLabels(['tokenomics'])
    const missingTools = await runPreflight({
      ...input().value,
      config,
      gh,
      api: fakeApi().api,
      tools: { get: () => undefined },
      skills,
    })
    expect(missingTools.ok).toBe(false)
    if (!missingTools.ok) {
      expect(missingTools.remedy).toContain('tokenomics_evidence')
      expect(missingTools.remedy).toContain('tokenomics_window')
      expect(missingTools.remedy).toContain('backlog_publish')
    }
    const missingSkill = await runPreflight({
      ...input().value,
      config,
      gh,
      api: fakeApi().api,
      tools,
      skills: { list: () => Promise.resolve([{ name: 'backlog-tokenomics' }]) },
    })
    expect(missingSkill.ok).toBe(false)
    if (!missingSkill.ok) expect(missingSkill.remedy).toContain('openspec-explore')
    const missingExplore = await runPreflight({
      ...input().value,
      config,
      gh,
      api: fakeApi().api,
      tools,
      skills: { list: () => Promise.resolve([{ name: 'openspec-explore' }]) },
    })
    expect(missingExplore.ok).toBe(false)
    if (!missingExplore.ok) expect(missingExplore.remedy).toContain('backlog-tokenomics')
  })
})
