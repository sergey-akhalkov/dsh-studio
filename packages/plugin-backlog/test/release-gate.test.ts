import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { CommandResult, CommandRunner } from '../src/host/command.ts'
import { commandInvocation } from '../src/host/command.ts'
import { parseBacklogConfig } from '../src/host/config.ts'
import { prepareRelease, RELEASE_GATE_STEPS, runReleaseGate } from '../src/host/release-gate.ts'
import { readReleaseState } from '../src/host/release-state.ts'
import { acquireCheckoutLock, releaseCheckoutLock } from '../src/host/state.ts'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop()
    if (cleanup !== undefined) await cleanup()
  }
})

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'backlog-release-gate-'))
  cleanups.push(async () => {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  })
  return root
}

function ok(stdout = ''): CommandResult {
  return { exitCode: 0, stdout, stderr: '' }
}

function failed(stderr = 'failed'): CommandResult {
  return { exitCode: 1, stdout: '', stderr }
}

interface Call {
  readonly command: string
  readonly args: readonly string[]
  readonly cwd?: string
}

class Stub implements CommandRunner {
  readonly calls: Call[] = []
  constructor(
    private readonly handle: (
      command: string,
      args: readonly string[],
      index: number,
    ) => CommandResult,
  ) {}
  run(
    command: string,
    args: readonly string[],
    options?: { readonly cwd?: string },
  ): Promise<CommandResult> {
    const index = this.calls.length
    this.calls.push({
      command,
      args: [...args],
      ...(options?.cwd === undefined ? {} : { cwd: options.cwd }),
    })
    return Promise.resolve(this.handle(command, args, index))
  }
}

function gateRunner(options: { readonly failAt?: number; readonly closeout?: string } = {}): Stub {
  let step = -1
  return new Stub((_command, args) => {
    if (args.join(' ').includes('issues:close')) {
      step += 1
      if (options.failAt === step) return failed('closeout failed')
      return ok(options.closeout ?? '[{"issue":7},{"issue":8}]')
    }
    step += 1
    if (options.failAt === step) return failed(`step ${String(step)} failed`)
    return ok()
  })
}

function enabledConfig(root: string) {
  return parseBacklogConfig(JSON.stringify({ jobs: [{ id: 'release', enabled: true }] }), root)
}

describe('complete local release gate', () => {
  it('runs the exact gate sequence through pnpm in the prepared checkout', async () => {
    expect(RELEASE_GATE_STEPS).toEqual([
      'pnpm build',
      'pnpm validate',
      'pnpm reviews:check --all',
      'pnpm validate:composition',
      'pnpm validate:installer',
      'pnpm dogfood',
      'pnpm gen:check',
      'pnpm issues:close',
    ])
    const runner = gateRunner({ closeout: '[{"issue":8},{"issue":7}]' })
    const result = await runReleaseGate({
      root: '/automation',
      runner,
      expectedIssues: [7, 8],
    })
    expect(result.ok).toBe(true)
    expect(result.stages).toHaveLength(8)
    expect(result.stages.map((stage) => stage.name)).toEqual([...RELEASE_GATE_STEPS])
    expect(result.closeout).toEqual({ ok: true, issues: [7, 8] })
    expect(runner.calls).toHaveLength(8)
    expect(runner.calls.every((call) => call.cwd === '/automation')).toBe(true)
    const first = commandInvocation('pnpm', ['run', 'build'])
    expect(runner.calls[0]?.command).toBe(first.command)
    expect(runner.calls[0]?.args).toEqual(first.args)
  })

  it('stops at each failed stage without running later gates', async () => {
    for (let failAt = 0; failAt < RELEASE_GATE_STEPS.length; failAt += 1) {
      const runner = gateRunner({ failAt })
      const result = await runReleaseGate({
        root: '/automation',
        runner,
        expectedIssues: [7],
      })
      expect(result.ok).toBe(false)
      expect(result.failedStage).toBe(RELEASE_GATE_STEPS[failAt])
      expect(result.stages).toHaveLength(failAt + 1)
      expect(result.stages[failAt]?.ok).toBe(false)
      expect(result.stages.at(-1)?.ok).toBe(false)
      expect(runner.calls).toHaveLength(failAt + 1)
      expect(result.reason).toContain(`exit code 1`)
    }
  })

  it('rejects a closeout preview that differs from the canonical plan or is malformed', async () => {
    const mismatch = await runReleaseGate({
      root: '/automation',
      runner: gateRunner({ closeout: '[{"issue":7}]' }),
      expectedIssues: [7, 8],
    })
    expect(mismatch.ok).toBe(false)
    expect(mismatch.failedStage).toBe('closeout')
    expect(mismatch.closeout).toMatchObject({ ok: false, issues: [7] })
    expect(mismatch.reason).toContain('[7, 8]')
    const bad = await runReleaseGate({
      root: '/automation',
      runner: gateRunner({ closeout: 'not json' }),
      expectedIssues: [7],
    })
    expect(bad.ok).toBe(false)
    expect(bad.failedStage).toBe('closeout')
    expect(bad.reason).toContain('unreadable JSON')
  })

  it('runs the closeout dry run against the planned release baseline tag', async () => {
    const runner = gateRunner({ closeout: '[{"issue":7}]' })
    const result = await runReleaseGate({
      root: '/automation',
      runner,
      expectedIssues: [7],
      baselineTag: 'v6.1.0',
    })
    expect(result.ok).toBe(true)
    const last = runner.calls.at(-1)
    expect(last?.args).toEqual(
      commandInvocation('pnpm', ['run', 'issues:close', '--', '--json', '--from', 'v6.1.0']).args,
    )
  })
})

describe('isolated release preparation preflight', () => {
  it('refuses preparation when the release job is disabled before any checkout work', async () => {
    const root = await tempRoot()
    const git = new Stub(() => ok())
    const result = await prepareRelease({
      root,
      git,
      runner: new Stub(() => ok()),
      config: parseBacklogConfig(undefined, root),
      reviews: { live: () => Promise.resolve([]) },
      runId: 'run-1',
    })
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('release job is disabled')
    expect(git.calls).toEqual([])
  })

  it('defers without touching the checkout when the checkout lock is held elsewhere', async () => {
    const root = await tempRoot()
    const lockGit = new Stub((_command, args) => (args[0] === 'rev-parse' ? ok('main\n') : ok()))
    const held = await acquireCheckoutLock({
      root,
      job: 'implementation',
      runId: 'other-run',
      git: lockGit,
      ttlMs: 60_000,
      waitMs: 0,
      now: () => Date.now(),
    })
    expect(held.acquired).toBe(true)
    if (!held.acquired) return
    const git = new Stub(() => ok())
    const result = await prepareRelease({
      root,
      git,
      runner: new Stub(() => ok()),
      config: enabledConfig(root),
      reviews: { live: () => Promise.resolve([]) },
      runId: 'release-run',
      lockWaitMs: 0,
    })
    expect(result.ok).toBe(false)
    expect(result.deferred).toBe(true)
    expect(result.reason).toContain('lock is busy')
    expect(git.calls).toEqual([])
    await releaseCheckoutLock(root, 'other-run', 'implementation', held.lock.attempt)
  })

  it('defers when a live review would be interrupted before any build', async () => {
    const root = await tempRoot()
    const git = new Stub((_command, args) =>
      args[0] === 'rev-parse' && args[1] === '--abbrev-ref' ? ok('main\n') : ok(),
    )
    const result = await prepareRelease({
      root,
      git,
      runner: new Stub(() => ok()),
      config: enabledConfig(root),
      reviews: { live: () => Promise.resolve([{ runId: 'review-1' }]) },
      runId: 'release-run',
      lockWaitMs: 0,
    })
    expect(result.ok).toBe(false)
    expect(result.deferred).toBe(true)
    expect(result.reason).toContain('live review')
    expect(git.calls.some((call) => call.args[0] === 'status')).toBe(false)
    expect(git.calls.some((call) => call.args[0] === 'switch')).toBe(false)
  })

  it('refuses an unavailable review service with the remedy before any write', async () => {
    const root = await tempRoot()
    const git = new Stub((_command, args) =>
      args[0] === 'rev-parse' && args[1] === '--abbrev-ref' ? ok('main\n') : ok(),
    )
    const result = await prepareRelease({
      root,
      git,
      runner: new Stub(() => ok()),
      config: enabledConfig(root),
      reviews: undefined,
      runId: 'release-run',
      lockWaitMs: 0,
    })
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('dsh-studio-workflows')
    expect(git.calls.some((call) => call.args[0] === 'status')).toBe(false)
  })

  it('refuses a dirty checkout and a foreign review state without preparing the tree', async () => {
    const root = await tempRoot()
    const git = new Stub((_command, args) => {
      if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') return ok('main\n')
      if (args[0] === 'status') return ok(' M scripts/release-window.ts\n')
      return ok()
    })
    const runner = new Stub(() => ok())
    const result = await prepareRelease({
      root,
      git,
      runner,
      config: enabledConfig(root),
      reviews: { live: () => Promise.resolve([]) },
      runId: 'release-run',
      lockWaitMs: 0,
    })
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('clean checkout')
    expect(git.calls.some((call) => call.args[0] === 'switch')).toBe(false)
    expect(runner.calls).toEqual([])
  })

  it('rejects proposed notes that drift from the planned evidence before any preparation', async () => {
    const root = await tempRoot()
    const head = 'a1'.repeat(20)
    const base = 'b0'.repeat(20)
    const git = new Stub((command, args) => {
      if (command === process.execPath) {
        return ok(JSON.stringify({ from: 'v1.2.3', to: head, changes: [], issues: [] }))
      }
      if (command === 'gh') {
        if (args[0] === 'release') {
          return ok(
            JSON.stringify([
              {
                tagName: 'v1.2.3',
                isDraft: false,
                isPrerelease: false,
                publishedAt: '2026-01-01T00:00:00Z',
              },
            ]),
          )
        }
        if (args[0] === 'pr') return ok('[]')
        if (args[0] === 'issue') return ok('[]')
        return ok()
      }
      if (command !== 'git') return ok()
      if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') return ok('main\n')
      if (args[0] === 'fetch') return ok()
      if (args[0] === 'rev-parse' && args[1] === 'origin/main') return ok(`${head}\n`)
      if (args[0] === 'rev-parse' && (args[1] ?? '').startsWith('refs/tags/'))
        return ok(`${base}\n`)
      if (args[0] === 'merge-base') return ok()
      if (args[0] === 'show') {
        const spec = args[1] ?? ''
        const path = spec.slice(spec.indexOf(':') + 1)
        if (path === 'package.json' || path === 'packages/setup/package.json') {
          return ok(JSON.stringify({ version: '1.2.3' }))
        }
        return failed('missing')
      }
      if (args[0] === 'log') return ok('')
      if (args[0] === 'diff') return ok('')
      if (args[0] === 'status') return ok('')
      if (args[0] === 'ls-tree') return ok('')
      if (args[0] === 'tag') return ok('v1.2.3\n')
      return ok()
    })
    const runner = new Stub((command) => {
      if (command === process.execPath) {
        return ok(JSON.stringify({ from: 'v1.2.3', to: head, changes: [], issues: [] }))
      }
      return failed('the gate must not run')
    })
    const result = await prepareRelease({
      root,
      git,
      gh: git,
      runner,
      token: 'token',
      config: enabledConfig(root),
      reviews: { live: () => Promise.resolve([]) },
      repository: 'owner/repo',
      runId: 'release-run',
      notes: '# dsh-studio 1.2.4\n\nMissing links.\n',
      lockWaitMs: 0,
    })
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('proposed release notes are invalid')
    expect(runner.calls.filter((call) => call.command !== process.execPath)).toEqual([])
    expect(git.calls.some((call) => call.args[0] === 'switch' || call.args[0] === 'commit')).toBe(
      false,
    )
    expect(await readReleaseState(root)).toBeUndefined()
  })
})
