import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { CommandRunner } from '../src/host/command.ts'
import { parseBacklogConfig } from '../src/host/config.ts'
import type { GithubApi } from '../src/host/github.ts'
import { buildMonitorTool } from '../src/host/monitor.ts'
import {
  RELEASE_PENDING_THRESHOLD_MS,
  releaseMonitorDecision,
} from '../src/host/release-monitor.ts'
import {
  initialReleaseState,
  type ReleaseState,
  readReleaseState,
  updateReleaseState,
} from '../src/host/release-state.ts'
import { writeIdentity } from '../src/host/state.ts'

const NOW = Date.parse('2026-12-14T12:00:00.000Z')
const HEAD = 'a1'.repeat(20)
const COMMIT = 'b2'.repeat(20)
const TREE = 'c3'.repeat(20)
const BASE = 'd4'.repeat(20)
const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop()
    if (cleanup !== undefined) await cleanup()
  }
})

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'backlog-release-monitor-'))
  cleanups.push(async () => {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  })
  return root
}

function stateFixture(overrides: Partial<ReleaseState> = {}): ReleaseState {
  return {
    ...initialReleaseState({
      repository: 'owner/repo',
      occurrence: '2026-12-14',
      runId: 'run-1',
      baseline: { tag: 'v1.2.3', commit: BASE, version: '1.2.3' },
      head: HEAD,
      version: '1.2.4',
      expectedIssues: [7],
      phase: 'ci_pending',
      now: NOW,
    }),
    preparedCommit: COMMIT,
    preparedTree: TREE,
    ...overrides,
  }
}

describe('release monitor decision', () => {
  it('escalates explicit failures and blocked or incompatible decisions', () => {
    expect(
      releaseMonitorDecision(stateFixture({ phase: 'failed', lastErrorStage: 'ci' }), NOW),
    ).toMatchObject({
      decision: 'escalate',
    })
    const blocked = releaseMonitorDecision(
      stateFixture({ phase: 'blocked', lastError: 'a removed requirement' }),
      NOW,
    )
    expect(blocked.decision).toBe('escalate')
    expect(blocked.reason).toContain('blocked')
  })

  it('escalates at exactly two hours pending and observes a transient in-progress release', () => {
    const pending = stateFixture({
      phase: 'ci_pending',
      timestamps: {
        createdAt: new Date(NOW - RELEASE_PENDING_THRESHOLD_MS).toISOString(),
        updatedAt: new Date(NOW - RELEASE_PENDING_THRESHOLD_MS).toISOString(),
        phaseChangedAt: new Date(NOW - RELEASE_PENDING_THRESHOLD_MS).toISOString(),
      },
    })
    expect(releaseMonitorDecision(pending, NOW).decision).toBe('escalate')
    const transient = stateFixture({
      phase: 'ci_pending',
      timestamps: {
        createdAt: new Date(NOW - RELEASE_PENDING_THRESHOLD_MS + 1).toISOString(),
        updatedAt: new Date(NOW - RELEASE_PENDING_THRESHOLD_MS + 1).toISOString(),
        phaseChangedAt: new Date(NOW - RELEASE_PENDING_THRESHOLD_MS + 1).toISOString(),
      },
    })
    expect(releaseMonitorDecision(transient, NOW).decision).toBe('observe')
    for (const phase of ['prepared', 'push_pending', 'published', 'closing_issues'] as const) {
      const old = stateFixture({
        phase,
        timestamps: {
          createdAt: new Date(NOW - RELEASE_PENDING_THRESHOLD_MS - 1).toISOString(),
          updatedAt: new Date(NOW - RELEASE_PENDING_THRESHOLD_MS - 1).toISOString(),
          phaseChangedAt: new Date(NOW - RELEASE_PENDING_THRESHOLD_MS - 1).toISOString(),
        },
      })
      expect(releaseMonitorDecision(old, NOW).decision).toBe('escalate')
    }
  })

  it('anchors the two-hour threshold at the publication attempt start across phase changes', () => {
    const oldAttempt = new Date(NOW - RELEASE_PENDING_THRESHOLD_MS).toISOString()
    const laterPhase = new Date(NOW - 60_000).toISOString()
    const transitioned = stateFixture({
      phase: 'ci_pending',
      timestamps: {
        createdAt: oldAttempt,
        updatedAt: laterPhase,
        phaseChangedAt: laterPhase,
        pushedAt: oldAttempt,
      },
    })
    expect(releaseMonitorDecision(transitioned, NOW).decision).toBe('escalate')
    const recentAttempt = stateFixture({
      phase: 'closing_issues',
      timestamps: {
        createdAt: oldAttempt,
        updatedAt: laterPhase,
        phaseChangedAt: oldAttempt,
        pushedAt: new Date(NOW - 60_000).toISOString(),
      },
    })
    expect(releaseMonitorDecision(recentAttempt, NOW).decision).toBe('observe')
  })

  it('creates no incident for completed, no_changes, or deferred outcomes', () => {
    for (const phase of ['completed', 'no_changes', 'deferred'] as const) {
      expect(releaseMonitorDecision(stateFixture({ phase }), NOW).decision).toBe('none')
    }
  })
})

describe('monitor release observation', () => {
  it('reports an unfinished release read-only in scan without building, pushing, or writing', async () => {
    const root = await tempRoot()
    await writeIdentity(root, {
      appLogin: 'app[bot]',
      ownerLogin: 'owner',
      monitorLogin: 'app[bot]',
    })
    await updateReleaseState(root, () => stateFixture({ phase: 'ci_pending' }))
    const calls: Array<{ readonly command: string; readonly args: readonly string[] }> = []
    const stub: CommandRunner = {
      run(command, args) {
        calls.push({ command, args: [...args] })
        if (command === 'git') {
          if (args[0] === 'fetch') return Promise.resolve({ exitCode: 0, stdout: '', stderr: '' })
          if (args[0] === 'rev-parse' && args[1] === 'origin/main') {
            return Promise.resolve({ exitCode: 0, stdout: `${COMMIT}\n`, stderr: '' })
          }
          if (args[0] === 'rev-parse' && args[1] === '--verify') {
            return Promise.resolve({ exitCode: 1, stdout: '', stderr: '' })
          }
          return Promise.resolve({ exitCode: 0, stdout: '', stderr: '' })
        }
        if (command === 'gh') {
          if (args[0] === 'api' && (args.at(-1) ?? '').includes('/statuses?')) {
            return Promise.resolve({ exitCode: 0, stdout: '[]', stderr: '' })
          }
          if (args[0] === 'pr' && args[1] === 'list') {
            return Promise.resolve({ exitCode: 0, stdout: '[]', stderr: '' })
          }
          if (args[0] === 'release' && args[1] === 'view') {
            return Promise.resolve({ exitCode: 1, stdout: '', stderr: 'not found' })
          }
          if (args[0] === 'run' && args[1] === 'list') {
            return Promise.resolve({
              exitCode: 0,
              stdout: JSON.stringify([
                {
                  databaseId: 5,
                  status: 'completed',
                  conclusion: 'success',
                  url: 'https://github.com/owner/repo/actions/runs/5',
                  name: 'release',
                  headSha: COMMIT,
                  displayTitle: 'release',
                  event: 'push',
                },
              ]),
              stderr: '',
            })
          }
          if (args[0] === 'run' && args[1] === 'view') {
            return Promise.resolve({
              exitCode: 0,
              stdout: JSON.stringify({
                jobs: [{ name: 'close-issues', status: 'completed', conclusion: 'success' }],
              }),
              stderr: '',
            })
          }
          return Promise.resolve({ exitCode: 0, stdout: '[]', stderr: '' })
        }
        return Promise.resolve({ exitCode: 0, stdout: '', stderr: '' })
      },
    }
    const api: GithubApi = {
      request: <T>() => Promise.resolve({ status: 200, data: [] as unknown as T }),
    }
    const config = {
      ...parseBacklogConfig(undefined, root),
      repository: 'owner/repo',
    }
    const tool = buildMonitorTool({
      resolveRoot: () => root,
      gh: stub,
      git: stub,
      token: () => Promise.resolve('app-token'),
      api,
      receipts: () => undefined,
      reviews: () => undefined,
      readConfig: () => config,
      now: () => NOW,
    })
    const result = (await tool.execute({ action: 'scan' }, {} as never)) as {
      releases: Array<Record<string, unknown>>
      decisions: unknown[]
    }
    expect(result.decisions).toEqual([])
    expect(result.releases).toHaveLength(1)
    expect(result.releases[0]).toMatchObject({
      phase: 'ci_pending',
      decision: 'observe',
      observation: { found: true, phase: 'ci_pending', recoveryStage: 'publish' },
    })
    expect(calls.some((call) => call.command === 'git' && call.args[0] === 'push')).toBe(false)
    expect(
      calls.some(
        (call) =>
          call.command === 'gh' &&
          call.args[0] === 'issue' &&
          ['create', 'edit', 'comment', 'close'].includes(call.args[1] ?? ''),
      ),
    ).toBe(false)
    expect(calls.some((call) => call.command === 'pnpm')).toBe(false)
  })

  it('keeps a completed release completed when scan observes a reopened issue', async () => {
    const root = await tempRoot()
    await writeIdentity(root, {
      appLogin: 'app[bot]',
      ownerLogin: 'owner',
      monitorLogin: 'app[bot]',
    })
    await updateReleaseState(root, () =>
      stateFixture({
        phase: 'completed',
        timestamps: {
          createdAt: new Date(NOW - 3600_000).toISOString(),
          updatedAt: new Date(NOW - 3600_000).toISOString(),
          phaseChangedAt: new Date(NOW - 3600_000).toISOString(),
          pushedAt: new Date(NOW - 3600_000).toISOString(),
        },
      }),
    )
    const stub: CommandRunner = {
      run(command, args) {
        if (command === 'git') {
          if (args[0] === 'fetch') return Promise.resolve({ exitCode: 0, stdout: '', stderr: '' })
          if (args[0] === 'rev-parse' && args[1] === 'origin/main') {
            return Promise.resolve({ exitCode: 0, stdout: `${COMMIT}\n`, stderr: '' })
          }
          if (args[0] === 'rev-parse' && args[1] === '--verify') {
            return Promise.resolve({ exitCode: 0, stdout: `${COMMIT}\n`, stderr: '' })
          }
          return Promise.resolve({ exitCode: 0, stdout: '', stderr: '' })
        }
        if (command === 'gh') {
          if (args[0] === 'api' && (args.at(-1) ?? '').includes('/statuses?')) {
            return Promise.resolve({ exitCode: 0, stdout: '[]', stderr: '' })
          }
          if (args[0] === 'pr' && args[1] === 'list') {
            return Promise.resolve({ exitCode: 0, stdout: '[]', stderr: '' })
          }
          if (args[0] === 'release' && args[1] === 'view') {
            return Promise.resolve({
              exitCode: 0,
              stdout: JSON.stringify({
                tagName: 'v1.2.4',
                url: 'https://example.test/release',
                isDraft: false,
              }),
              stderr: '',
            })
          }
          if (args[0] === 'issue' && args[1] === 'view') {
            return Promise.resolve({
              exitCode: 0,
              stdout: JSON.stringify({ number: 7, state: 'OPEN', labels: [] }),
              stderr: '',
            })
          }
          if (args[0] === 'run' && args[1] === 'list') {
            return Promise.resolve({
              exitCode: 0,
              stdout: JSON.stringify([
                {
                  databaseId: 5,
                  status: 'completed',
                  conclusion: 'success',
                  url: 'https://github.com/owner/repo/actions/runs/5',
                  name: 'release',
                  headSha: COMMIT,
                  displayTitle: 'release',
                  event: 'push',
                },
              ]),
              stderr: '',
            })
          }
          if (args[0] === 'run' && args[1] === 'view') {
            return Promise.resolve({
              exitCode: 0,
              stdout: JSON.stringify({
                jobs: [{ name: 'close-issues', status: 'completed', conclusion: 'success' }],
              }),
              stderr: '',
            })
          }
          return Promise.resolve({ exitCode: 0, stdout: '[]', stderr: '' })
        }
        return Promise.resolve({ exitCode: 0, stdout: '', stderr: '' })
      },
    }
    const api: GithubApi = {
      request: <T>() => Promise.resolve({ status: 200, data: [] as unknown as T }),
    }
    const config = { ...parseBacklogConfig(undefined, root), repository: 'owner/repo' }
    const tool = buildMonitorTool({
      resolveRoot: () => root,
      gh: stub,
      git: stub,
      token: () => Promise.resolve('app-token'),
      api,
      receipts: () => undefined,
      reviews: () => undefined,
      readConfig: () => config,
      now: () => NOW,
    })
    const result = (await tool.execute({ action: 'scan' }, {} as never)) as {
      releases: Array<Record<string, unknown>>
    }
    expect(result.releases[0]).toMatchObject({ phase: 'completed', decision: 'none' })
    expect(await readReleaseState(root)).toMatchObject({ phase: 'completed' })
  })

  it('persists a reconstructed completed release during scan when local state is missing', async () => {
    const root = await tempRoot()
    await writeIdentity(root, {
      appLogin: 'app[bot]',
      ownerLogin: 'owner',
      monitorLogin: 'app[bot]',
    })
    const proposal = 'openspec/changes/archive/2026-11-24-alpha/proposal.md'
    const message = `release: 1.2.4\n\nBacklog-Release: 1.2.4\nRelease-Base: v1.2.3\nRelease-Head: ${HEAD}\nBacklog-Occurrence: 2026-12-14\n`
    const stub: CommandRunner = {
      run(command, args) {
        if (command === 'git') {
          if (args[0] === 'fetch') return Promise.resolve({ exitCode: 0, stdout: '', stderr: '' })
          if (args[0] === 'rev-parse' && args[1] === 'origin/main') {
            return Promise.resolve({ exitCode: 0, stdout: `${COMMIT}\n`, stderr: '' })
          }
          if (args[0] === 'rev-parse' && args[1] === '--verify') {
            const ref = args.find((entry) => entry.startsWith('refs/tags/')) ?? ''
            return Promise.resolve({
              exitCode: 0,
              stdout: `${ref.startsWith('refs/tags/v1.2.3') ? BASE : COMMIT}\n`,
              stderr: '',
            })
          }
          if (args[0] === 'rev-parse' && args[1] === `${COMMIT}^{tree}`) {
            return Promise.resolve({ exitCode: 0, stdout: `${TREE}\n`, stderr: '' })
          }
          if (args[0] === 'rev-list' && args[1] === '--parents') {
            return Promise.resolve({ exitCode: 0, stdout: `${COMMIT} ${HEAD}\n`, stderr: '' })
          }
          if (args[0] === 'log') {
            if (args.includes('--diff-filter=A')) {
              return Promise.resolve({ exitCode: 0, stdout: `${proposal}\n`, stderr: '' })
            }
            if (args.some((arg) => arg.startsWith('--grep='))) {
              return Promise.resolve({
                exitCode: 0,
                stdout: `${COMMIT}\u001f${message}\u001e\n`,
                stderr: '',
              })
            }
            return Promise.resolve({ exitCode: 0, stdout: '', stderr: '' })
          }
          if (args[0] === 'show') {
            const spec = args[1] ?? ''
            if (spec === `${COMMIT}:package.json`) {
              return Promise.resolve({
                exitCode: 0,
                stdout: JSON.stringify({ version: '1.2.4' }),
                stderr: '',
              })
            }
            if (spec === `${HEAD}:${proposal}` || spec === `${COMMIT}:${proposal}`) {
              return Promise.resolve({
                exitCode: 0,
                stdout: '# Proposal\n\nFixes #7\n',
                stderr: '',
              })
            }
            return Promise.resolve({ exitCode: 1, stdout: '', stderr: 'missing' })
          }
          if (args[0] === 'merge-base') {
            return Promise.resolve({ exitCode: 0, stdout: '', stderr: '' })
          }
          return Promise.resolve({ exitCode: 0, stdout: '', stderr: '' })
        }
        if (command === 'gh') {
          if (args[0] === 'api' && (args.at(-1) ?? '').includes('/statuses?')) {
            return Promise.resolve({ exitCode: 0, stdout: '[]', stderr: '' })
          }
          if (args[0] === 'pr' && args[1] === 'list') {
            return Promise.resolve({ exitCode: 0, stdout: '[]', stderr: '' })
          }
          if (args[0] === 'release' && args[1] === 'view') {
            return Promise.resolve({
              exitCode: 0,
              stdout: JSON.stringify({
                tagName: 'v1.2.4',
                url: 'https://example.test/release',
                isDraft: false,
              }),
              stderr: '',
            })
          }
          if (args[0] === 'issue' && args[1] === 'view') {
            return Promise.resolve({
              exitCode: 0,
              stdout: JSON.stringify({ number: 7, state: 'CLOSED', labels: [] }),
              stderr: '',
            })
          }
          if (args[0] === 'issue' && args[1] === 'list') {
            return Promise.resolve({ exitCode: 0, stdout: '[]', stderr: '' })
          }
          if (args[0] === 'run' && args[1] === 'list') {
            return Promise.resolve({
              exitCode: 0,
              stdout: JSON.stringify([
                {
                  databaseId: 5,
                  status: 'completed',
                  conclusion: 'success',
                  url: 'https://github.com/owner/repo/actions/runs/5',
                  name: 'release',
                  headSha: COMMIT,
                  displayTitle: 'release',
                  event: 'push',
                },
              ]),
              stderr: '',
            })
          }
          if (args[0] === 'run' && args[1] === 'view') {
            return Promise.resolve({
              exitCode: 0,
              stdout: JSON.stringify({
                jobs: [{ name: 'close-issues', status: 'completed', conclusion: 'success' }],
              }),
              stderr: '',
            })
          }
          return Promise.resolve({ exitCode: 0, stdout: '[]', stderr: '' })
        }
        return Promise.resolve({ exitCode: 0, stdout: '', stderr: '' })
      },
    }
    const api: GithubApi = {
      request: <T>() => Promise.resolve({ status: 200, data: [] as unknown as T }),
    }
    const config = { ...parseBacklogConfig(undefined, root), repository: 'owner/repo' }
    const tool = buildMonitorTool({
      resolveRoot: () => root,
      gh: stub,
      git: stub,
      token: () => Promise.resolve('app-token'),
      api,
      receipts: () => undefined,
      reviews: () => undefined,
      readConfig: () => config,
      now: () => NOW,
    })
    const result = (await tool.execute({ action: 'scan' }, {} as never)) as {
      releases: Array<Record<string, unknown>>
    }
    expect(result.releases[0]).toMatchObject({ phase: 'completed', decision: 'none' })
    expect(await readReleaseState(root)).toMatchObject({
      phase: 'completed',
      preparedCommit: COMMIT,
      expectedIssues: [7],
    })
  })
})
