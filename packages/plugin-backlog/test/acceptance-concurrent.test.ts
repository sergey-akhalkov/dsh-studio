import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { CommandResult, CommandRunner } from '../src/host/command.ts'
import { parseBacklogConfig } from '../src/host/config.ts'
import type { GithubApi } from '../src/host/github.ts'
import {
  type AutomationReceiptApi,
  buildImplementationTool,
  type ReviewStatusApi,
} from '../src/host/implementation.ts'
import { buildMonitorTool } from '../src/host/monitor.ts'
import {
  acquireCheckoutLock,
  readJournal,
  readPresentation,
  writeIdentity,
  writeIssueBinding,
  writeTaskBinding,
} from '../src/host/state.ts'

const NOW = Date.parse('2026-12-16T03:00:00.000Z')
const SHA = 'a'.repeat(40)
const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop()
    if (cleanup !== undefined) await cleanup()
  }
})

function ok(stdout = ''): CommandResult {
  return { exitCode: 0, stdout, stderr: '' }
}

function failed(stderr = 'stub failure'): CommandResult {
  return { exitCode: 1, stdout: '', stderr }
}

class Stub implements CommandRunner {
  readonly calls: Array<{ readonly command: string; readonly args: readonly string[] }> = []

  constructor(
    private readonly handle: (command: string, args: readonly string[]) => CommandResult,
  ) {}

  run(command: string, args: readonly string[]): Promise<CommandResult> {
    this.calls.push({ command, args: [...args] })
    return Promise.resolve(this.handle(command, args))
  }
}

class Api implements GithubApi {
  readonly writes: Array<{ readonly method: string; readonly path: string }> = []

  request<T>(request: { readonly method: string; readonly path: string }): Promise<{
    readonly status: number
    readonly data: T
  }> {
    if (request.method !== 'GET') this.writes.push(request)
    if (request.method === 'GET' && request.path.includes('/reviews')) {
      return Promise.resolve({ status: 200, data: [] as T })
    }
    if (request.method === 'GET' && request.path.includes('/comments')) {
      return Promise.resolve({ status: 200, data: [] as T })
    }
    if (request.method === 'GET' && request.path.includes('/check-runs')) {
      return Promise.resolve({ status: 200, data: { check_runs: [] } as T })
    }
    if (request.method === 'POST' && request.path.includes('/comments')) {
      return Promise.resolve({ status: 201, data: { id: 71 } as T })
    }
    return Promise.resolve({ status: 200, data: [] as T })
  }
}

async function tempRoot(prefix: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), prefix))
  cleanups.push(async () => {
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  })
  return directory
}

async function hashTree(root: string): Promise<string> {
  const hash = createHash('sha256')
  const walk = async (directory: string): Promise<void> => {
    for (const name of (await readdir(directory)).sort()) {
      const path = join(directory, name)
      const info = await stat(path)
      hash.update(relative(root, path).replaceAll('\\', '/'))
      if (info.isDirectory()) await walk(path)
      else hash.update(await readFile(path))
    }
  }
  await walk(root)
  return hash.digest('hex')
}

function receiptApi(): AutomationReceiptApi {
  return {
    verify: () => Promise.resolve({ ok: true, digest: 'a'.repeat(64), kind: 'adoption' }),
    planDigest: () => Promise.resolve('a'.repeat(64)),
    issue: () => Promise.resolve({ ok: false, reason: 'not used' }),
  }
}

const EXEC = { agent: { session: { header: { cwd: '' } } } } as unknown as Parameters<
  ReturnType<typeof buildImplementationTool>['execute']
>[1]

describe('isolated combined monitor and nightly acceptance fixture', () => {
  it('runs concurrent monitor and nightly ticks on one fixture without touching main', async () => {
    const fixture = await tempRoot('backlog-combined-')
    const main = join(fixture, 'main')
    const root = join(fixture, 'automation')
    await mkdir(join(main, '.dsh'), { recursive: true })
    await writeFile(join(main, '.dsh', 'backlog.json'), '{}\n', 'utf8')
    const mainBefore = await hashTree(main)
    await mkdir(join(root, '.dsh'), { recursive: true })
    await writeFile(join(root, '.dsh', 'backlog.json'), '{}\n', 'utf8')
    const config = parseBacklogConfig(undefined, root)
    await writeIdentity(root, {
      appLogin: 'dsh-agent[bot]',
      ownerLogin: 'owner',
      monitorLogin: 'dsh-agent[bot]',
    })
    await writeTaskBinding(root, {
      checkout: root,
      mainRoot: main,
      jobs: {},
    })
    await writeIssueBinding(root, {
      version: 1,
      repository: 'owner/repo',
      issue: 9,
      checkout: root,
      taskId: 'task-9',
      sessionId: 'session-9',
      status: 'active',
      participation: 'label-driven',
      stage: 'propose',
      stageHistory: [
        {
          stage: 'propose',
          event: 'event-9',
          status: 'completed',
          at: '2026-12-15T00:00:00.000Z',
        },
      ],
      deliveries: [],
      pendingWrites: [],
      replies: [],
      createdAt: '2026-12-15T00:00:00.000Z',
      updatedAt: '2026-12-15T00:00:00.000Z',
    })
    await writeFile(
      join(root, '.dsh', 'backlog.json'),
      `${JSON.stringify({ repository: 'owner/repo', jobs: [{ id: 'implementation', enabled: true }] })}\n`,
      'utf8',
    )
    expect(config.jobs.some((job) => job.kind === 'monitor')).toBe(true)
    const lockGit = new Stub((command, args) =>
      command === 'git' && args[0] === 'rev-parse' ? ok('main\n') : ok(),
    )
    expect(
      (
        await acquireCheckoutLock({
          root,
          job: 'implementation',
          runId: 'run-1',
          git: lockGit,
          ttlMs: 600_000,
          waitMs: 0,
          now: () => NOW,
        })
      ).acquired,
    ).toBe(true)

    // One fixture target tree with grouped issues and more eligible changes
    // than the legacy cap, plus one deferred issue and an open PR.
    const names = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta']
    const files: Record<string, Record<string, string>> = {
      deferred: plan('Fixes #9\n', '# Design\n', '- [ ] 1.1 Task\n', '2025-11-01'),
    }
    names.forEach((name, index) => {
      const proposal =
        name === 'gamma' ? 'Fixes #12\nFixes #13\n' : `Fixes #${String(10 + index)}\n`
      files[name] = plan(
        proposal,
        '# Design\n',
        name === 'alpha'
          ? '## 1. One\n- [ ] 1.1 A\n## 2. Two\n- [ ] 2.1 B\n## 3. Three\n- [ ] 3.1 C\n## 4. Four\n- [ ] 4.1 D\n## 5. Five\n- [ ] 5.1 E\n'
          : '- [ ] 1.1 Task\n',
        `2025-11-${String(10 + index).padStart(2, '0')}`,
        `specs/${name}/spec.md`,
      )
    })
    const paths = Object.entries(files).flatMap(([change, entries]) =>
      Object.keys(entries).map((name) =>
        name.startsWith('specs/')
          ? `openspec/changes/${change}/${name}`
          : `openspec/changes/${change}/${name}`,
      ),
    )
    const openPullRequests: unknown[] = [
      {
        number: 5,
        headRefName: 'automation/impl/alpha',
        headRefOid: SHA,
        baseRefName: 'main',
        author: { login: 'app/dsh-agent' },
        headRepositoryOwner: { login: 'owner' },
        mergeable: 'MERGEABLE',
        body: 'Refs #10\n',
      },
      {
        number: 6,
        headRefName: 'automation/change/gamma',
        headRefOid: SHA,
        baseRefName: 'main',
        author: { login: 'app/dsh-agent' },
        headRepositoryOwner: { login: 'owner' },
        mergeable: 'MERGEABLE',
        body: 'Refs #12\nRefs #13\n',
      },
    ]
    let checkoutBranch = 'main'
    const alphaWorktree = join(fixture, 'worktree-alpha')
    const git = new Stub((command, args) => {
      if (command === 'git' && args[0] === 'fetch') return ok()
      if (command === 'git' && args[0] === 'worktree' && args[1] === 'list') {
        return ok(
          `worktree ${root}\nbranch refs/heads/main\n\nworktree ${alphaWorktree}\nbranch refs/heads/automation/impl/alpha\n\n`,
        )
      }
      if (command === 'git' && args[0] === 'worktree' && args[1] === 'add') {
        if (args[2] === '-b') checkoutBranch = args[3] ?? checkoutBranch
        return ok()
      }
      if (command === 'git' && args[0] === 'switch') {
        if (args[1] === '-c') checkoutBranch = args[2] ?? checkoutBranch
        return ok()
      }
      if (command === 'git' && args[0] === 'rev-parse') {
        if (args[1] === '--abbrev-ref') return ok(`${checkoutBranch}\n`)
        if (args[1] === '--verify') return failed()
        return ok(`${SHA}\n`)
      }
      if (command === 'git' && args[0] === 'ls-tree') return ok(paths.join('\0'))
      if (command === 'git' && args[0] === 'show') {
        const match = /^openspec\/changes\/([^/]+)\/(.+)$/u.exec(args[1]?.split(':')[1] ?? '')
        return ok(match?.[1] === undefined ? '' : (files[match[1]]?.[match[2] ?? ''] ?? ''))
      }
      if (command === 'git' && args[0] === 'remote' && args[1] === 'get-url') {
        return ok('https://github.com/owner/repo.git\n')
      }
      if (command === 'git' && args[0] === 'rev-list') return ok(`${SHA} ${SHA}\n`)
      return ok()
    })
    const gh = new Stub((command, args) => {
      if (command === 'gh' && args[0] === 'api' && args.join(' ').includes('/timeline')) {
        return ok(
          JSON.stringify([
            [
              {
                id: 501,
                event: 'labeled',
                label: { name: 'openspec-apply' },
                actor: { login: 'owner' },
                created_at: '2026-12-12T00:00:00Z',
              },
            ],
          ]),
        )
      }
      if (command === 'gh' && args[0] === 'api') return ok('[]')
      if (command === 'gh' && args[0] === 'pr' && args[1] === 'list') {
        return ok(JSON.stringify(openPullRequests))
      }
      if (command === 'gh' && args[0] === 'pr' && args[1] === 'view') {
        return ok(
          JSON.stringify({
            number: 5,
            headRefName: 'automation/impl/alpha',
            headRefOid: SHA,
            baseRefName: 'main',
            baseRefOid: SHA,
            state: 'OPEN',
            author: { login: 'app/dsh-agent' },
            body: 'Refs #10\n',
          }),
        )
      }
      return ok('[]')
    })
    const openspec = new Stub(() => ok())
    const reviews: ReviewStatusApi = {
      summaries: () => Promise.resolve({}),
      integrationPass: () => Promise.resolve(true),
      integrationStatus: () =>
        Promise.resolve({
          readiness: { ready: true, state: 'ready', detail: '', remedy: '' },
          state: 'ready' as const,
        }),
    }
    const implementation = buildImplementationTool({
      resolveRoot: () => root,
      gh,
      git,
      openspec,
      token: () => Promise.resolve('token'),
      reviews: () => reviews,
      receipts: () => receiptApi(),
      readConfig: () => parseBacklogConfig(undefined, root),
      now: () => NOW,
    })
    const monitor = buildMonitorTool({
      resolveRoot: () => root,
      gh,
      git,
      token: () => Promise.resolve('token'),
      api: new Api(),
      receipts: () => receiptApi(),
      reviews: () => reviews,
      mergeGate: () => ({
        authorize: () => Promise.resolve({ ok: true as const }),
        baseUpdate: () => Promise.resolve({ ok: true as const, head: SHA, transition: 'no-op' }),
      }),
      readConfig: () => ({ ...parseBacklogConfig(undefined, root), repository: 'owner/repo' }),
      now: () => NOW,
    })

    // Direct apply opens no preliminary proposal pull request.
    const direct = (await implementation.execute(
      { action: 'direct-apply', change: 'direct-one', issues: [21], runId: 'run-1' },
      EXEC,
    )) as { ok: boolean }
    expect(direct.ok).toBe(true)
    expect(gh.calls.some((call) => call.args[0] === 'pr' && call.args[1] === 'create')).toBe(false)
    const gitCallsAfterDirect = git.calls.length

    // Concurrent monitor scan and nightly plan on the same fixture.
    const [scan, planned] = await Promise.all([
      monitor.execute({ action: 'scan' }, EXEC),
      implementation.execute({ action: 'plan', runId: 'run-1' }, EXEC),
    ])
    const decisions = (scan as { decisions: Array<{ number: number; action: string }> }).decisions
    expect(decisions.map((entry) => entry.number).sort((a, b) => a - b)).toEqual([5, 6])
    expect(decisions.every((entry) => entry.action === 'present')).toBe(true)
    const planResult = planned as {
      selection: {
        candidates: Array<{ change: string; lanes: string[] }>
        skipped: Array<{ change: string; reason: string }>
      }
      batch: Array<{ change: string }>
      waiting: Array<{ change: string }>
    }
    expect(planResult.selection.candidates.length).toBe(7)
    expect(planResult.selection.candidates.map((entry) => entry.change)).not.toContain('deferred')
    expect(planResult.selection.skipped).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ change: 'alpha', reason: 'open implementation pull request' }),
        expect.objectContaining({ change: 'deferred', reason: 'label-driven wait' }),
      ]),
    )
    const grouped = planResult.selection.candidates.find((entry) => entry.change === 'gamma')
    expect(grouped).toBeDefined()
    expect(
      [...planResult.batch, ...planResult.waiting].map((entry) => entry.change).sort(),
    ).toEqual(['beta', 'delta', 'epsilon', 'eta', 'gamma', 'theta', 'zeta'])
    expect(planResult.waiting.length).toBeGreaterThan(0)

    // Concurrent monitor presentation write and second nightly selection.
    const [presented, second] = await Promise.all([
      monitor.execute({ action: 'present', pullRequest: 5 }, EXEC),
      implementation.execute({ action: 'select', runId: 'run-1' }, EXEC),
    ])
    expect(presented).toMatchObject({ presented: { headSha: SHA, commentId: 71 } })
    expect(await readPresentation(root, 5)).toMatchObject({ headSha: SHA, commentId: 71 })
    const secondSelection = second as {
      candidates: Array<{ change: string }>
      skipped: Array<{ change: string; reason: string }>
    }
    expect(secondSelection.candidates.map((entry) => entry.change)).not.toContain('alpha')
    expect(secondSelection.skipped).toContainEqual(
      expect.objectContaining({ change: 'alpha', reason: 'open implementation pull request' }),
    )
    // No worker branch or worktree was started by either nightly tick.
    expect(
      git.calls
        .slice(gitCallsAfterDirect)
        .some(
          (call) =>
            call.args[0] === 'branch' || (call.args[0] === 'worktree' && call.args[1] === 'add'),
        ),
    ).toBe(false)
    const journal = await readJournal(root)
    expect(
      journal?.entries.some(
        (entry) => entry.kind === 'reservation' && entry.key.startsWith('direct/direct-one/'),
      ),
    ).toBe(true)
    expect(await hashTree(main)).toBe(mainBefore)
  })
})

function plan(
  proposal: string,
  design: string,
  tasks: string,
  created: string,
  specPath = 'specs/core/spec.md',
): Record<string, string> {
  return {
    'proposal.md': proposal,
    'design.md': design,
    'tasks.md': tasks,
    '.openspec.yaml': `schema: spec-driven\ncreated: ${created}\n`,
    [specPath]: '# Spec\n',
  }
}
