import { generateKeyPairSync } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { afterEach, describe, expect, it } from 'vitest'
import type { CommandResult, CommandRunner } from '../src/host/command.ts'
import { parseBacklogConfig, readBacklogConfig } from '../src/host/config.ts'
import type { CredentialReader, GithubApi } from '../src/host/github.ts'
import type { ScheduleApi } from '../src/host/schedule.ts'
import { acquireLease } from '../src/host/state.ts'
import { buildAdminTool, buildClaimTool, buildLockTool, type HostSeams } from '../src/host/tools.ts'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop()
    if (cleanup !== undefined) await cleanup()
  }
})

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'backlog-tools-'))
  cleanups.push(async () => {
    await rm(root, { recursive: true, force: true })
  })
  return root
}

function seams(root: string, branch: string, now = () => 1_000): HostSeams {
  const git: CommandRunner = {
    run: () => Promise.resolve({ exitCode: 0, stdout: `${branch}\n`, stderr: '' }),
  }
  const unused: CommandRunner = {
    run: () => Promise.resolve({ exitCode: 1, stdout: '', stderr: 'unused' }),
  }
  const api: GithubApi = {
    request<T>() {
      return Promise.resolve({ status: 500, data: {} as T })
    },
  }
  return {
    resolveRoot: () => root,
    gh: unused,
    openspec: unused,
    git,
    api,
    credentials: { readRecord: () => Promise.resolve(undefined) },
    schedule: () => undefined,
    tools: undefined,
    readConfig: (path) => parseBacklogConfig(undefined, path),
    now,
  }
}

const exec = { signal: new AbortController().signal } as unknown as ToolRunContext

describe('backlog lock tool', () => {
  it('serializes the proposal, implementation, and monitor over the checkout', async () => {
    const root = await tempRoot()
    let branch = 'automation/change/A'
    const tool = buildLockTool({
      ...seams(root, branch),
      git: {
        run: () => Promise.resolve({ exitCode: 0, stdout: `${branch}\n`, stderr: '' }),
      },
    })
    const proposal = (await tool.execute(
      {
        action: 'acquire',
        job: 'proposal',
        runId: 'run-proposal',
        expectedBranch: 'automation/change/A',
        ttlSeconds: 60,
        waitSeconds: 0,
      },
      exec,
    )) as Record<string, unknown>
    expect(proposal).toMatchObject({ acquired: true, branch: 'automation/change/A' })

    const implementation = (await tool.execute(
      { action: 'acquire', job: 'implementation', runId: 'run-impl', waitSeconds: 0 },
      exec,
    )) as Record<string, unknown>
    expect(implementation).toMatchObject({
      acquired: false,
      reason: 'busy',
      holder: { runId: 'run-proposal' },
    })

    const monitor = (await tool.execute(
      { action: 'acquire', job: 'monitor', runId: 'run-monitor', waitSeconds: 0 },
      exec,
    )) as Record<string, unknown>
    expect(monitor).toMatchObject({ acquired: false, reason: 'busy' })

    expect(
      (await tool.execute(
        { action: 'release', job: 'proposal', runId: 'run-proposal' },
        exec,
      )) as Record<string, unknown>,
    ).toMatchObject({ released: true })

    branch = 'automation/impl/B'
    const afterRelease = (await tool.execute(
      {
        action: 'acquire',
        job: 'implementation',
        runId: 'run-impl',
        expectedBranch: 'automation/impl/B',
        waitSeconds: 0,
      },
      exec,
    )) as Record<string, unknown>
    expect(afterRelease).toMatchObject({ acquired: true, branch: 'automation/impl/B' })
    expect(
      (await tool.execute(
        { action: 'release', job: 'implementation', runId: 'run-impl' },
        exec,
      )) as Record<string, unknown>,
    ).toMatchObject({ released: true })

    const monitorAgain = (await tool.execute(
      { action: 'acquire', job: 'monitor', runId: 'run-monitor', waitSeconds: 0 },
      exec,
    )) as Record<string, unknown>
    expect(monitorAgain).toMatchObject({ acquired: true, branch: 'automation/impl/B' })
  })

  it('refuses an unknown lock job and a missing run id', async () => {
    const root = await tempRoot()
    const tool = buildLockTool(seams(root, 'automation/change/A'))
    await expect(
      tool.execute({ action: 'acquire', job: 'release', runId: 'run-1' }, exec),
    ).rejects.toThrow(/job must be proposal, implementation, or monitor/u)
    await expect(tool.execute({ action: 'acquire', job: 'proposal' }, exec)).rejects.toThrow(
      /runId is required/u,
    )
  })

  it('keeps a lock acquired through the tool live past its ttl', async () => {
    const root = await tempRoot()
    const tool = buildLockTool({ ...seams(root, 'automation/change/A', () => Date.now()) })
    const acquired = (await tool.execute(
      { action: 'acquire', job: 'proposal', runId: 'run-1', ttlSeconds: 1, waitSeconds: 0 },
      exec,
    )) as Record<string, unknown>
    expect(acquired).toMatchObject({ acquired: true })
    await new Promise((resolve) => setTimeout(resolve, 1_150))
    // The protected operation outlives the ttl, so the Host heartbeat renews
    // the lock on the tool's own path instead of letting it expire.
    const contender = (await tool.execute(
      { action: 'acquire', job: 'implementation', runId: 'run-2', ttlSeconds: 1, waitSeconds: 0 },
      exec,
    )) as Record<string, unknown>
    expect(contender).toMatchObject({ acquired: false, reason: 'busy', holder: { runId: 'run-1' } })
    expect(
      (await tool.execute({ action: 'release', job: 'proposal', runId: 'run-1' }, exec)) as Record<
        string,
        unknown
      >,
    ).toMatchObject({ released: true })
    const after = (await tool.execute(
      { action: 'acquire', job: 'implementation', runId: 'run-2', ttlSeconds: 1, waitSeconds: 0 },
      exec,
    )) as Record<string, unknown>
    expect(after).toMatchObject({ acquired: true })
    await tool.execute({ action: 'release', job: 'implementation', runId: 'run-2' }, exec)
  })
})

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const ADMIN_PRIVATE_PEM = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
const ADMIN_LABELS = JSON.stringify([
  { name: 'approved for work' },
  { name: 'automation' },
  { name: 'exploratory testing' },
  { name: 'refactoring' },
])

interface RecordedRequest {
  method: string
  path: string
  token: string
}

function fakeCommands(responses: Record<string, Partial<CommandResult>>): CommandRunner & {
  calls: string[][]
} {
  const calls: string[][] = []
  return {
    calls,
    run(command, args) {
      calls.push([command, ...args])
      const key = `${command} ${args.join(' ')}`
      const response = responses[key]
      return Promise.resolve({
        exitCode: response === undefined ? 1 : (response.exitCode ?? 0),
        stdout: response?.stdout ?? '',
        stderr: response?.stderr ?? `unexpected ${key}`,
      })
    },
  }
}

function successfulGh(): CommandRunner {
  return fakeCommands({
    'gh auth status': { stdout: 'Logged in\n' },
    'gh api user': { stdout: '{"login":"owner"}' },
    'gh repo view --json nameWithOwner': { stdout: '{"nameWithOwner":"owner/name"}' },
    'gh label list --limit 100 --json name': { stdout: ADMIN_LABELS },
  })
}

function adminApi(requests: RecordedRequest[]): GithubApi {
  return {
    request<T>(request: {
      readonly method: 'GET' | 'POST' | 'PATCH' | 'DELETE'
      readonly path: string
      readonly token: string
    }): Promise<{ readonly status: number; readonly data: T }> {
      requests.push({ method: request.method, path: request.path, token: request.token })
      if (request.path.endsWith('/access_tokens')) {
        return Promise.resolve({
          status: 201,
          data: { token: 'ghs_app', expires_at: '2026-12-13T00:00:00Z' } as T,
        })
      }
      if (request.path === '/app') {
        return Promise.resolve({ status: 200, data: { slug: 'dsh-agent' } as T })
      }
      if (request.path.startsWith('/installation/repositories')) {
        return Promise.resolve({
          status: 200,
          data: { repositories: [{ full_name: 'owner/name' }] } as T,
        })
      }
      return Promise.resolve({ status: 404, data: {} as T })
    },
  }
}

interface AdminHarness {
  readonly seams: HostSeams
  readonly schedule: { creates: number; edits: number }
  readonly apiRequests: RecordedRequest[]
  readonly credentialReads: string[]
}

function adminHarness(
  root: string,
  checkout: string,
  options: { gh?: CommandRunner; git?: CommandRunner } = {},
): AdminHarness {
  const apiRequests: RecordedRequest[] = []
  const credentialReads: string[] = []
  const schedule = { creates: 0, edits: 0 }
  const scheduleApi: ScheduleApi = {
    create: () => {
      schedule.creates += 1
      return Promise.resolve({ id: `task-${String(schedule.creates)}`, title: 'task' })
    },
    list: () => Promise.resolve({ items: [] }),
    edit: () => {
      schedule.edits += 1
      return Promise.resolve(undefined)
    },
  }
  const credentials: CredentialReader = {
    readRecord(key: string) {
      credentialReads.push(key)
      return Promise.resolve({ kind: 'grant', payload: { privateKey: ADMIN_PRIVATE_PEM } })
    },
  }
  const git =
    options.git ??
    fakeCommands({
      'git remote get-url origin': { stdout: 'https://github.com/owner/name.git\n' },
      'git rev-parse --show-toplevel': { stdout: `${checkout}\n` },
    })
  return {
    apiRequests,
    credentialReads,
    schedule,
    seams: {
      resolveRoot: () => root,
      gh: options.gh ?? successfulGh(),
      openspec: {
        run: () =>
          Promise.resolve({ exitCode: 0, stdout: '{"root":{"path":"openspec"}}', stderr: '' }),
      },
      git,
      api: adminApi(apiRequests),
      credentials,
      schedule: () => scheduleApi,
      tools: undefined,
      readConfig: readBacklogConfig,
      now: () => 1_000,
    },
  }
}

async function storedCheckout(root: string): Promise<string> {
  const checkout = `${root}-automation`
  cleanups.push(async () => {
    await rm(checkout, { recursive: true, force: true })
  })
  await mkdir(join(checkout, '.dsh'), { recursive: true })
  return checkout
}

describe('backlog admin', () => {
  it('preflight leaves the stored registry and creates no task when gh fails', async () => {
    const root = await tempRoot()
    const checkout = await storedCheckout(root)
    const stored = JSON.stringify({ jobs: [{ id: 'monitor', enabled: false }] })
    await writeFile(join(checkout, '.dsh', 'backlog.json'), stored, 'utf8')
    const harness = adminHarness(root, checkout, {
      gh: fakeCommands({ 'gh auth status': { exitCode: 1, stderr: 'not logged in' } }),
    })
    const tool = buildAdminTool(harness.seams)
    const result = (await tool.execute({ action: 'preflight' }, exec)) as Record<string, unknown>
    expect(result.ok).toBe(false)
    expect(await readFile(join(checkout, '.dsh', 'backlog.json'), 'utf8')).toBe(stored)
    expect(existsSync(join(checkout, '.dsh', 'backlog', 'identity.json'))).toBe(false)
    expect(harness.schedule.creates).toBe(0)
    expect(harness.schedule.edits).toBe(0)
  })

  it('preflight writes no identity and schedules nothing with an existing copy', async () => {
    const root = await tempRoot()
    const checkout = await storedCheckout(root)
    await mkdir(join(root, '.dsh'), { recursive: true })
    await writeFile(
      join(root, '.dsh', 'backlog.json'),
      JSON.stringify({ app: { appId: '12345', installationId: '67890' } }),
      'utf8',
    )
    const stored = JSON.stringify({ jobs: [{ id: 'monitor', enabled: false }] })
    await writeFile(join(checkout, '.dsh', 'backlog.json'), stored, 'utf8')
    const harness = adminHarness(root, checkout)
    const tool = buildAdminTool(harness.seams)
    const result = (await tool.execute({ action: 'preflight' }, exec)) as Record<string, unknown>
    expect(result).toMatchObject({
      ok: true,
      action: 'preflight',
      repository: 'owner/name',
      ownerLogin: 'owner',
    })
    expect(await readFile(join(checkout, '.dsh', 'backlog.json'), 'utf8')).toBe(stored)
    expect(existsSync(join(checkout, '.dsh', 'backlog', 'identity.json'))).toBe(false)
    expect(harness.schedule.creates).toBe(0)
    expect(harness.schedule.edits).toBe(0)
  })

  it('bootstrap and sync refuse the main checkout before any write or schedule', async () => {
    const root = await tempRoot()
    await mkdir(join(root, '.dsh'), { recursive: true })
    await writeFile(
      join(root, '.dsh', 'backlog.json'),
      JSON.stringify({ checkout: root, app: { appId: '12345', installationId: '67890' } }),
      'utf8',
    )
    const harness = adminHarness(root, root)
    const tool = buildAdminTool(harness.seams)
    await expect(tool.execute({ action: 'bootstrap' }, exec)).rejects.toThrow(
      /separate directory from the main checkout/u,
    )
    await expect(tool.execute({ action: 'sync' }, exec)).rejects.toThrow(
      /separate directory from the main checkout/u,
    )
    expect(existsSync(join(root, '.dsh', 'backlog', 'identity.json'))).toBe(false)
    expect(harness.schedule.creates).toBe(0)
    expect(harness.schedule.edits).toBe(0)
    expect(harness.apiRequests).toHaveLength(0)
    expect(harness.credentialReads).toHaveLength(0)
  })

  it('bootstrap refuses a checkout inside the main checkout', async () => {
    const root = await tempRoot()
    await mkdir(join(root, '.dsh'), { recursive: true })
    await writeFile(
      join(root, '.dsh', 'backlog.json'),
      JSON.stringify({ checkout: join(root, 'nested') }),
      'utf8',
    )
    const harness = adminHarness(root, join(root, 'nested'))
    const tool = buildAdminTool(harness.seams)
    await expect(tool.execute({ action: 'bootstrap' }, exec)).rejects.toThrow(
      /must not be inside the main checkout/u,
    )
    expect(existsSync(join(root, 'nested', '.dsh', 'backlog', 'identity.json'))).toBe(false)
    expect(harness.schedule.creates).toBe(0)
  })

  it('bootstrap refuses a directory that is not its own clone root', async () => {
    const root = await tempRoot()
    const main = join(root, 'main')
    const checkout = join(root, 'automation')
    await mkdir(join(main, '.dsh'), { recursive: true })
    await mkdir(join(checkout, '.git'), { recursive: true })
    await writeFile(
      join(main, '.dsh', 'backlog.json'),
      JSON.stringify({ checkout, app: { appId: '12345', installationId: '67890' } }),
      'utf8',
    )
    const harness = adminHarness(main, checkout, {
      git: fakeCommands({
        'git remote get-url origin': { stdout: 'https://github.com/owner/name.git\n' },
        'git rev-parse --show-toplevel': { stdout: `${main}\n` },
      }),
    })
    const tool = buildAdminTool(harness.seams)
    await expect(tool.execute({ action: 'bootstrap' }, exec)).rejects.toThrow(
      /root of its own clone/u,
    )
    expect(existsSync(join(checkout, '.dsh', 'backlog', 'identity.json'))).toBe(false)
    expect(harness.schedule.creates).toBe(0)
  })
})

describe('backlog claim tool', () => {
  function claimHarness(root: string): {
    seams: HostSeams
    requests: RecordedRequest[]
    credentialReads: string[]
  } {
    const requests: RecordedRequest[] = []
    const credentialReads: string[] = []
    const unused: CommandRunner = {
      run: () => Promise.resolve({ exitCode: 1, stdout: '', stderr: 'unused' }),
    }
    return {
      requests,
      credentialReads,
      seams: {
        resolveRoot: () => root,
        gh: unused,
        openspec: unused,
        git: unused,
        api: adminApi(requests),
        credentials: {
          readRecord(key: string) {
            credentialReads.push(key)
            return Promise.resolve(undefined)
          },
        },
        schedule: () => undefined,
        tools: undefined,
        readConfig: readBacklogConfig,
        now: () => 1_000,
      },
    }
  }

  async function config(root: string, value: Record<string, unknown>): Promise<void> {
    await mkdir(join(root, '.dsh'), { recursive: true })
    await writeFile(join(root, '.dsh', 'backlog.json'), JSON.stringify(value), 'utf8')
  }

  it('refuses a claim write when the tracker has no adapter, before any token', async () => {
    const root = await tempRoot()
    await config(root, { tracker: 'onedev' })
    const harness = claimHarness(root)
    const tool = buildClaimTool(harness.seams)
    const result = (await tool.execute(
      { action: 'create', change: 'one', sha: 'a'.repeat(40), runId: 'run-c' },
      exec,
    )) as Record<string, unknown>
    expect(result).toMatchObject({ ok: false, reason: 'tracker' })
    expect(String(result.remedy)).toMatch(/tracker "github".*onedev/u)
    expect(harness.requests).toHaveLength(0)
    expect(harness.credentialReads).toHaveLength(0)
  })

  it('refuses a claim from a run that does not hold the implementation lease', async () => {
    const root = await tempRoot()
    await config(root, { repository: 'owner/name' })
    await acquireLease({ root, job: 'implementation', runId: 'run-b', ttlMs: 60_000, now: 1_000 })
    const harness = claimHarness(root)
    const tool = buildClaimTool(harness.seams)
    const result = (await tool.execute(
      { action: 'create', change: 'one', sha: 'a'.repeat(40), runId: 'run-c' },
      exec,
    )) as Record<string, unknown>
    expect(result).toMatchObject({ ok: false, reason: 'lease' })
    expect(String(result.remedy)).toMatch(/run "run-b"/u)
    expect(harness.requests).toHaveLength(0)
    expect(harness.credentialReads).toHaveLength(0)
  })
})
