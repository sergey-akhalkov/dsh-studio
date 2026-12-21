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
          if (args[0] === 'pr' && args[1] === 'list') {
            return Promise.resolve({ exitCode: 0, stdout: '[]', stderr: '' })
          }
          if (args[0] === 'release' && args[1] === 'view') {
            return Promise.resolve({ exitCode: 1, stdout: '', stderr: 'not found' })
          }
          if (args[0] === 'run' && args[1] === 'list') {
            return Promise.resolve({ exitCode: 0, stdout: '[]', stderr: '' })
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
})
