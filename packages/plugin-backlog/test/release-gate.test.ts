import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CommandResult, CommandRunner } from '../src/host/command.ts'
import { commandInvocation, defaultCommandRunner, RELEASE_TIMEOUT_MS } from '../src/host/command.ts'
import { parseBacklogConfig } from '../src/host/config.ts'
import { planReleaseWindow } from '../src/host/release.ts'
import { prepareRelease, RELEASE_GATE_STEPS, runReleaseGate } from '../src/host/release-gate.ts'
import { releaseEvidence, renderReleaseNotes } from '../src/host/release-notes.ts'
import { publishPreparedRelease } from '../src/host/release-publish.ts'
import {
  initialReleaseState,
  readReleaseState,
  updateReleaseState,
} from '../src/host/release-state.ts'
import { statusRelease } from '../src/host/release-status.ts'
import {
  acquireCheckoutLock,
  readCheckoutLock,
  releaseCheckoutLock,
  writeIdentity,
  writeTaskBinding,
} from '../src/host/state.ts'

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
  await writeIdentity(root, {
    appLogin: 'dsh-agent[bot]',
    appAccountId: 4242,
    ownerLogin: 'owner',
    monitorLogin: 'dsh-agent[bot]',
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
  readonly timeoutMs?: number
  readonly signal?: AbortSignal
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
    options?: {
      readonly cwd?: string
      readonly timeoutMs?: number
      readonly signal?: AbortSignal
    },
  ): Promise<CommandResult> {
    const index = this.calls.length
    this.calls.push({
      command,
      args: [...args],
      ...(options?.cwd === undefined ? {} : { cwd: options.cwd }),
      ...(options?.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
      ...(options?.signal === undefined ? {} : { signal: options.signal }),
    })
    return Promise.resolve(this.handle(command, args, index))
  }
}

function isValidateStep(args: readonly string[]): boolean {
  return /(?:^|[\s"])validate(?:[\s"]|$)/u.test(args.join(' '))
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

function gitOutput(cwd: string, args: readonly string[]): string {
  const result = spawnSync('git', [...args], { cwd, encoding: 'utf8' })
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${String(result.stderr)}`)
  }
  return result.stdout.trim()
}

const FIXTURE_LOCKFILE =
  "lockfileVersion: '9.0'\n\nimporters:\n\n  .:\n    dependencies:\n      '@dsh-studio/plugin-x':\n        specifier: 1.2.3\n        version: link:packages/plugin-x\n"

async function isolatedAutomationRepo(): Promise<{ root: string; head: string }> {
  const base = await mkdtemp(join(tmpdir(), 'backlog-release-cleanup-'))
  cleanups.push(async () => {
    await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  })
  const remote = join(base, 'remote.git')
  const seed = join(base, 'seed')
  const root = join(base, 'automation')
  await mkdir(remote, { recursive: true })
  await mkdir(seed, { recursive: true })
  gitOutput(remote, ['init', '--bare', '-q'])
  gitOutput(seed, ['init', '-q', '-b', 'main'])
  gitOutput(seed, ['config', 'user.email', 'fixture@example.com'])
  gitOutput(seed, ['config', 'user.name', 'fixture'])
  const manifest = (version: string, description?: string, name = 'fixture'): string =>
    `${JSON.stringify({ name, version, ...(description === undefined ? {} : { description }) }, null, 2)}\n`
  await writeFile(
    join(seed, '.gitignore'),
    'node_modules/\n!packages/setup/node_modules/\n!packages/setup/node_modules/**\n.dsh/\n',
    'utf8',
  )
  await writeFile(join(seed, '.gitattributes'), '* text=auto eol=lf\n', 'utf8')
  await writeFile(join(seed, 'package.json'), manifest('1.2.3', 'original description'), 'utf8')
  await mkdir(join(seed, 'packages', 'setup'), { recursive: true })
  await writeFile(join(seed, 'packages', 'setup', 'package.json'), manifest('1.2.3'), 'utf8')
  await writeFile(
    join(seed, 'packages', 'setup', 'cordis.patch.yml'),
    '# generated setup patch\n',
    'utf8',
  )
  await mkdir(join(seed, 'packages', 'plugin-x'), { recursive: true })
  await writeFile(
    join(seed, 'packages', 'plugin-x', 'package.json'),
    manifest('1.2.3', undefined, '@dsh-studio/plugin-x'),
    'utf8',
  )
  await mkdir(join(seed, 'packages', 'setup', 'node_modules', '@dsh-studio', 'plugin-x'), {
    recursive: true,
  })
  await writeFile(
    join(seed, 'packages', 'setup', 'node_modules', '@dsh-studio', 'plugin-x', 'package.json'),
    manifest('1.2.3', undefined, '@dsh-studio/plugin-x'),
    'utf8',
  )
  await writeFile(join(seed, 'pnpm-lock.yaml'), FIXTURE_LOCKFILE, 'utf8')
  await mkdir(join(seed, 'docs', 'release-notes'), { recursive: true })
  await writeFile(join(seed, 'docs', 'release-notes', 'README.md'), '# Notes\n', 'utf8')
  await writeFile(join(seed, 'README.md'), '# Fixture\n', 'utf8')
  gitOutput(seed, ['add', '-A'])
  gitOutput(seed, ['commit', '-q', '-m', 'chore: seed release baseline'])
  gitOutput(seed, ['tag', 'v1.2.3'])
  await writeFile(join(seed, 'docs.md'), 'Window change.\n', 'utf8')
  gitOutput(seed, ['add', '-A'])
  gitOutput(seed, ['commit', '-q', '-m', 'docs: describe the release'])
  gitOutput(seed, ['remote', 'add', 'origin', remote])
  gitOutput(seed, ['push', '-q', 'origin', 'main', '--tags'])
  gitOutput(base, ['clone', '-q', '-b', 'main', remote, root])
  gitOutput(root, ['config', 'user.email', 'fixture@example.com'])
  gitOutput(root, ['config', 'user.name', 'fixture'])
  await mkdir(join(root, 'node_modules'), { recursive: true })
  const head = gitOutput(root, ['rev-parse', 'HEAD'])
  return { root, head }
}

function isolatedRunner(
  onPrepare: (root: string, version: string) => Promise<CommandResult | undefined>,
): CommandRunner {
  return {
    async run(command, args, options): Promise<CommandResult> {
      if (command === process.execPath) {
        const script = args[0] ?? ''
        if (script.endsWith('release-window.ts')) {
          const root = options?.cwd ?? process.cwd()
          const head = gitOutput(root, ['rev-parse', 'origin/main'])
          return ok(JSON.stringify({ from: 'v1.2.3', to: head, changes: [], issues: [] }))
        }
        if (script.endsWith('release-prepare.ts')) {
          const version = args[args.indexOf('--version') + 1] ?? ''
          return (await onPrepare(options?.cwd ?? '', version)) ?? ok()
        }
      }
      if (args.join(' ').includes('issues:close')) return ok('[]')
      return ok()
    },
  }
}

async function writeFixtureVersion(cwd: string, version: string): Promise<void> {
  for (const file of [
    join(cwd, 'package.json'),
    join(cwd, 'packages', 'plugin-x', 'package.json'),
    join(cwd, 'packages', 'setup', 'package.json'),
  ]) {
    const manifest = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
    await writeFile(file, `${JSON.stringify({ ...manifest, version }, null, 2)}\n`, 'utf8')
  }
  const lockfile = await readFile(join(cwd, 'pnpm-lock.yaml'), 'utf8')
  await writeFile(
    join(cwd, 'pnpm-lock.yaml'),
    lockfile.replace('specifier: 1.2.3', `specifier: ${version}`),
    'utf8',
  )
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

  it('passes the long release bound to each launched gate process and lets a full validation finish', async () => {
    vi.useFakeTimers()
    try {
      const controller = new AbortController()
      const observed: Array<{ text: string; timeoutMs?: number; signal?: AbortSignal }> = []
      const runner: CommandRunner = {
        run(_command, args, options) {
          observed.push({
            text: args.join(' '),
            ...(options?.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
            ...(options?.signal === undefined ? {} : { signal: options.signal }),
          })
          return new Promise((resolve) => {
            const finish = setTimeout(
              () =>
                resolve({
                  exitCode: 0,
                  stdout: args.join(' ').includes('issues:close') ? '[]' : '',
                  stderr: '',
                }),
              isValidateStep(args) ? 794_050 : 10,
            )
            if (options?.timeoutMs !== undefined) {
              setTimeout(() => {
                clearTimeout(finish)
                resolve({ exitCode: 1, stdout: '', stderr: '', timedOut: true })
              }, options.timeoutMs)
            }
          })
        },
      }
      const pending = runReleaseGate({
        root: '/automation',
        runner,
        expectedIssues: [],
        signal: controller.signal,
      })
      await vi.advanceTimersByTimeAsync(795_000)
      const result = await pending
      expect(result.ok).toBe(true)
      expect(observed).toHaveLength(RELEASE_GATE_STEPS.length)
      const validate = observed.find((call) => isValidateStep([call.text]))
      expect(validate?.timeoutMs).toBe(RELEASE_TIMEOUT_MS)
      expect(RELEASE_TIMEOUT_MS).toBeGreaterThanOrEqual(800_000)
      expect(observed.every((call) => call.timeoutMs === RELEASE_TIMEOUT_MS)).toBe(true)
      expect(observed.every((call) => call.signal === controller.signal)).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('fails the gate when a launched process is killed at its time bound', async () => {
    const base = gateRunner({ closeout: '[{"issue":7}]' })
    const runner: CommandRunner = {
      run(command, args, options) {
        if (isValidateStep(args)) {
          return Promise.resolve({ exitCode: 1, stdout: '', stderr: '', timedOut: true })
        }
        return base.run(command, args, options)
      },
    }
    const result = await runReleaseGate({ root: '/automation', runner, expectedIssues: [7] })
    expect(result.ok).toBe(false)
    expect(result.failedStage).toBe('pnpm validate')
    expect(result.stages.at(-1)).toMatchObject({
      name: 'pnpm validate',
      ok: false,
      exitCode: 1,
      detail: 'timed out at the command time bound',
    })
    expect(result.reason).toContain('timed out')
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
      commandInvocation('pnpm', ['--silent', 'run', 'issues:close', '--json', '--from', 'v6.1.0'])
        .args,
    )
  })

  it('accepts the preview issue set that also contains excluded decision issues', async () => {
    const result = await runReleaseGate({
      root: '/automation',
      runner: gateRunner({ closeout: '[{"issue":7},{"issue":8}]' }),
      expectedIssues: [7],
      excludedIssues: [8],
    })
    expect(result.ok).toBe(true)
    expect(result.closeout).toEqual({ ok: true, issues: [7, 8] })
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

  it('stops before switching the checkout when the release lock is lost during planning', async () => {
    const root = await tempRoot()
    const head = 'a1'.repeat(20)
    const base = 'b0'.repeat(20)
    const direct = 'c1'.repeat(20)
    const calls: Call[] = []
    const baseGit = new Stub((command, args) => {
      if (command !== 'git') return failed(`unexpected ${command}`)
      if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') return ok('main\n')
      if (args[0] === 'status') return ok('')
      if (args[0] === 'fetch') return ok()
      if (args[0] === 'rev-parse' && args[1] === 'origin/main') return ok(`${head}\n`)
      if (args[0] === 'tag') return ok('v1.2.3\n')
      if (args[0] === 'rev-parse' && (args[1] ?? '').startsWith('refs/tags/')) {
        return ok(`${base}\n`)
      }
      if (args[0] === 'merge-base') return ok()
      if (args[0] === 'show') {
        const spec = args[1] ?? ''
        const path = spec.slice(spec.indexOf(':') + 1)
        if (path === 'package.json' || path === 'packages/setup/package.json') {
          return ok(JSON.stringify({ version: '1.2.3' }))
        }
        return failed('missing')
      }
      if (args[0] === 'log') {
        if (args.includes('--diff-filter=A')) return ok('')
        if ((args[1] ?? '').includes('%b')) return ok(`${direct}\x1f\x1e\n`)
        return ok(`${direct}\x1fdocs: describe the release\x1e\n`)
      }
      if (args[0] === 'diff') return ok('docs/releasing.md\n')
      if (args[0] === 'ls-tree') return ok('')
      return ok()
    })
    const git: CommandRunner = {
      async run(command, args, options) {
        if (command === 'git') calls.push({ command, args: [...args] })
        if (command === 'git' && args[0] === 'fetch') {
          const held = await readCheckoutLock(root)
          if (held !== undefined) {
            await releaseCheckoutLock(root, held.runId, held.job, held.attempt)
          }
        }
        return baseGit.run(command, args, options)
      },
    }
    const runner = new Stub((command, args) => {
      if (command === process.execPath && (args[0] ?? '').endsWith('release-window.ts')) {
        return ok(JSON.stringify({ from: 'v1.2.3', to: head, changes: [], issues: [] }))
      }
      return failed('later steps must not run')
    })
    const result = await prepareRelease({
      root,
      git,
      runner,
      token: 'token',
      config: enabledConfig(root),
      reviews: { live: () => Promise.resolve([]) },
      repository: 'owner/repo',
      runId: 'release-run',
      summary: 'Documents the release flow.',
      lockWaitMs: 0,
    })
    expect(result.ok).toBe(false)
    expect(result.reason).toMatch(/checkout lock/u)
    expect(calls.some((call) => call.args[0] === 'switch')).toBe(false)
    expect(calls.some((call) => call.args[0] === 'commit')).toBe(false)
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

  it('rejects ready notes with raw HTML, duplicate sections, or foreign links and accepts canonical notes', async () => {
    const root = await tempRoot()
    const head = 'a1'.repeat(20)
    const base = 'b0'.repeat(20)
    const direct = 'c1'.repeat(20)
    const merge = 'e2'.repeat(20)
    const emphasized = 'f3'.repeat(20)
    const invisible = 'a4'.repeat(20)
    const entityTitle = 'd5'.repeat(20)
    const entityUrl = 'e6'.repeat(20)
    const entityTab = 'f7'.repeat(20)
    const entityDirect = 'a7'.repeat(20)
    const refTitle = 'b8'.repeat(20)
    const refDirect = 'c9'.repeat(20)
    const git = new Stub((command, args) => {
      if (command === process.execPath) {
        return ok(JSON.stringify({ from: 'v1.2.3', to: head, changes: [], issues: [] }))
      }
      if (command === 'gh') {
        if (args[0] === 'api') {
          const endpoint = args.at(-1) ?? ''
          if (endpoint.includes('/actions/workflows/release.yml/runs?')) {
            return ok(JSON.stringify({ total_count: 0, workflow_runs: [] }))
          }
          if (endpoint.includes('/releases')) {
            return ok(
              JSON.stringify([
                [
                  {
                    tag_name: 'v1.2.3',
                    draft: false,
                    prerelease: false,
                    published_at: '2026-01-01T00:00:00Z',
                  },
                ],
              ]),
            )
          }
          if (endpoint.includes('/pulls?')) {
            return ok(
              endpoint.includes('state=closed')
                ? JSON.stringify([
                    [
                      {
                        number: 42,
                        title: '_https://example.com_',
                        body: '',
                        merged_at: '2026-01-02T00:00:00Z',
                        merge_commit_sha: merge,
                        head: { ref: 'feature', repo: { owner: { login: 'owner' } } },
                        base: { ref: 'main' },
                        user: { login: 'owner', id: 1 },
                      },
                      {
                        number: 43,
                        title: 'Fix &amp;nbsp; decoding',
                        body: '',
                        merged_at: '2026-01-02T00:00:00Z',
                        merge_commit_sha: entityTitle,
                        head: { ref: 'feature', repo: { owner: { login: 'owner' } } },
                        base: { ref: 'main' },
                        user: { login: 'owner', id: 1 },
                      },
                      {
                        number: 44,
                        title: 'https&amp;colon;//example.com',
                        body: '',
                        merged_at: '2026-01-02T00:00:00Z',
                        merge_commit_sha: entityUrl,
                        head: { ref: 'feature', repo: { owner: { login: 'owner' } } },
                        base: { ref: 'main' },
                        user: { login: 'owner', id: 1 },
                      },
                      {
                        number: 45,
                        title: 'Fixed&#9;CSV export.',
                        body: '',
                        merged_at: '2026-01-02T00:00:00Z',
                        merge_commit_sha: entityTab,
                        head: { ref: 'feature', repo: { owner: { login: 'owner' } } },
                        base: { ref: 'main' },
                        user: { login: 'owner', id: 1 },
                      },
                      {
                        number: 46,
                        title: 'Fix export for other/project#99',
                        body: '',
                        merged_at: '2026-01-02T00:00:00Z',
                        merge_commit_sha: refTitle,
                        head: { ref: 'feature', repo: { owner: { login: 'owner' } } },
                        base: { ref: 'main' },
                        user: { login: 'owner', id: 1 },
                      },
                    ],
                  ])
                : '[[]]',
            )
          }
          if (/\/issues\/\d+$/u.test(endpoint)) {
            const number = Number(endpoint.split('/').pop())
            return ok(
              JSON.stringify({
                number,
                labels: number === 8 ? [{ name: 'wontfix' }] : [],
              }),
            )
          }
          return ok('[]')
        }
        if (args[0] === 'repo' && args[1] === 'view') {
          return ok(JSON.stringify({ nameWithOwner: 'owner/repo' }))
        }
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
      if (args[0] === 'log') {
        if (args.includes('--diff-filter=A')) return ok('')
        if ((args[1] ?? '').includes('%b')) return ok('')
        return ok(
          `${direct}\u001f fix: read fixtures/issues/123.json\u001e\n` +
            `${merge}\u001f Merge pull request #42 from owner/feature\u001e\n` +
            `${emphasized}\u001f __www.example.com__\u001e\n` +
            `${invisible}\u001f https:&#8203;//example.com\u001e\n` +
            `${entityTitle}\u001f Merge pull request #43 from owner/feature\u001e\n` +
            `${entityUrl}\u001f Merge pull request #44 from owner/feature\u001e\n` +
            `${entityTab}\u001f Merge pull request #45 from owner/feature\u001e\n` +
            `${entityDirect}\u001f Fix &amp;lt;tag&amp;gt; encoding\u001e\n` +
            `${refTitle}\u001f Merge pull request #46 from owner/feature\u001e\n` +
            `${refDirect}\u001f docs: refs #91\u001e\n`,
        )
      }
      if (args[0] === 'diff') return ok('')
      if (args[0] === 'status') return ok('')
      if (args[0] === 'ls-tree') return ok('')
      if (args[0] === 'tag') return ok('v1.2.3\n')
      return ok()
    })
    const runner = new Stub((command) => {
      if (command === process.execPath) {
        return ok(
          JSON.stringify({
            from: 'v1.2.3',
            to: head,
            changes: [],
            issues: [{ issue: 7 }, { issue: 8 }],
          }),
        )
      }
      return failed('the gate must not run')
    })
    const attempt = (notes: string) =>
      prepareRelease({
        root,
        git,
        gh: git,
        runner,
        token: 'token',
        config: enabledConfig(root),
        reviews: { live: () => Promise.resolve([]) },
        repository: 'owner/repo',
        runId: 'release-run',
        notes,
        lockWaitMs: 0,
      })
    const invalid = await attempt('# dsh-studio 1.2.4\n\nMissing links.\n')
    expect(invalid.ok).toBe(false)
    expect(invalid.reason).toContain('proposed release notes are invalid')
    if (invalid.plan === undefined) throw new Error('expected a release plan')
    const evidence = releaseEvidence(invalid.plan, 'owner/repo')
    expect(evidence.issues).toEqual([7])
    const canonical = renderReleaseNotes(evidence, 'A patch release.')
    expect(canonical).toContain(
      '## Completed issues\n\n- [#7](https://github.com/owner/repo/issues/7)\n\n## Changes\n\n- #42\n- #43 Fix decoding\n- #44\n- #45 Fixed CSV export.\n- #46 Fix export for\n\n## Direct commits',
    )
    expect(canonical).toContain(`- \`${refDirect.slice(0, 12)}\` docs: refs\n`)
    expect(canonical).not.toContain('/issues/8')
    expect(canonical).not.toContain('other/project')
    expect(canonical).not.toContain('#99')
    expect(canonical).not.toContain('#91')
    expect(canonical).not.toMatch(/&(?:amp|nbsp|colon|lt);/u)
    expect(canonical).toContain(`- \`${emphasized.slice(0, 12)}\`\n`)
    expect(canonical).toContain(`- \`${invisible.slice(0, 12)}\`\n`)
    expect(canonical).toContain(`- \`${entityDirect.slice(0, 12)}\` Fix encoding\n`)
    expect(canonical).not.toContain('https://example.com')
    for (const notes of [
      `<pre>\n${canonical}`,
      `${canonical}\n## Changes\n\n- [#8](/owner/repo/issues/8)\n`,
      canonical.replace('## Direct commits', '## Completed issues\n\n## Direct commits'),
      canonical.replace('\n\n## Comparison', '\n## Comparison'),
      canonical.replace('A patch release.', '&constructor;'),
      canonical.replace('A patch release.', 'Fixed export.\n&constructor;'),
      canonical.replace('A patch release.', 'Fixed export. See www&period;example.com'),
      canonical.replace(
        'A patch release.',
        'Fixed export. See https&colon;//github.com/owner/project/issues&sol;999.',
      ),
      canonical.replace(
        'A patch release.',
        'Fixed export. See https://github.com/other/repo/issues/9.',
      ),
      canonical.replace('A patch release.', '<!--\nFixed export.\n-->'),
      canonical.replace('A patch release.', '~~~text release notes\n~~~'),
      canonical.replace('A patch release.', 'Fixed export. <!-- done -->'),
      canonical.replace(
        `- \`${direct.slice(0, 12)}\` fix: read fixtures/issues/123.json`,
        `- \`${direct.slice(0, 12)}\` **Fix export**`,
      ),
      canonical.replace('- #42', '- #42 Fix export for other/project#99'),
      canonical.replace(
        `- \`${direct.slice(0, 12)}\` fix: read fixtures/issues/123.json`,
        `- \`${direct.slice(0, 12)}\` docs: refs #91`,
      ),
      ...[
        'Fixed export.\n---',
        'Fixed export.\n===',
        'Fixed export at www.example.com today.',
        'Windows Server and Microsoft Excel.',
        'Windows Server. Windows Server.',
        'The GitHub App works.',
        '**Fixed export** with _Excel_.',
        '+\nFixed CSV export.',
        '1.\nFixed CSV export.',
        'Fixed CSV export.\r## Unexpected',
        ' \tFixed CSV export.',
      ].map((summary) => canonical.replace('A patch release.', summary)),
    ]) {
      const result = await attempt(notes)
      expect(result.ok).toBe(false)
      expect(result.reason).toContain('proposed release notes are invalid')
    }
    expect(runner.calls.filter((call) => call.command !== process.execPath)).toEqual([])
    expect(git.calls.some((call) => call.args[0] === 'switch' || call.args[0] === 'commit')).toBe(
      false,
    )
    expect(await readReleaseState(root)).toBeUndefined()
    for (const summary of [
      '&nbsp; &nbsp;',
      '&and; &or;',
      '&constructor;',
      '&toString;',
      'Windows Server',
      'Windows Server and Microsoft Excel.',
      'Windows Server. Windows Server.',
      'Process Explorer update.',
      'Open WebUI support.',
      'Updates Publisher support.',
      'Updating Windows Server works.',
      'Updating Microsoft Excel works.',
      'Added Windows Server support.',
      'Installing Windows Defender works.',
      'Installing Microsoft Excel failed.',
      'The GitHub App works.',
      'Our Windows Server works.',
      'Restore Windows Server support.',
      'Enable Windows Server support.',
      'Fix Microsoft Excel export.',
      'Windows. Word. pnpm.',
      'Исправлен экспорт CSV в Microsoft Excel Online.',
      '<!--\nFixed export.\n-->',
      '~~~text release notes\n~~~',
    ]) {
      const rejected = await prepareRelease({
        root,
        git,
        gh: git,
        runner,
        token: 'token',
        config: enabledConfig(root),
        reviews: { live: () => Promise.resolve([]) },
        repository: 'owner/repo',
        runId: 'release-run',
        summary,
        lockWaitMs: 0,
      })
      expect(rejected.ok).toBe(false)
      expect(rejected.reason).toContain('rendered release notes are invalid')
      expect(rejected.reason).toContain('meaningful English summary')
      expect(await readReleaseState(root)).toBeUndefined()
    }
    const accepted = await attempt(canonical)
    expect(accepted.reason ?? '').not.toContain('proposed release notes are invalid')
    const productAccepted = await attempt(
      canonical.replace('A patch release.', 'Windows Server update fixes export.'),
    )
    expect(productAccepted.reason ?? '').not.toContain('proposed release notes are invalid')
    for (const summary of [
      'CSV Export works.',
      'Fixed export for «КонсультантПлюс».',
      'Windows (CSV export).',
      'CSV export (Windows).',
    ]) {
      const summaryAccepted = await attempt(canonical.replace('A patch release.', summary))
      expect(summaryAccepted.reason ?? '').not.toContain('proposed release notes are invalid')
    }
    const pathAccepted = await attempt(
      canonical.replace('A patch release.', 'Fixed export. See fixtures/issues/123.json.'),
    )
    expect(pathAccepted.reason ?? '').not.toContain('proposed release notes are invalid')
    const inlineEntityAccepted = await attempt(
      canonical.replace('A patch release.', 'Fixed export. &constructor;'),
    )
    expect(inlineEntityAccepted.reason ?? '').not.toContain('proposed release notes are invalid')
    for (const [summary, cleaned] of [
      ['Fixed export. <!-- done -->', 'Fixed export.'],
      ['Fixed\tCSV export.', 'Fixed CSV export.'],
      ['Fixed&#9;CSV export.', 'Fixed CSV export.'],
      ['Fixed export.\thttps://example.com', 'Fixed export.'],
    ] as const) {
      const rendered = await prepareRelease({
        root,
        git,
        gh: git,
        runner,
        token: 'token',
        config: enabledConfig(root),
        reviews: { live: () => Promise.resolve([]) },
        repository: 'owner/repo',
        runId: 'release-run',
        summary,
        lockWaitMs: 0,
      })
      expect(rendered.reason ?? '').not.toContain('rendered release notes are invalid')
      const renderedNotes = renderReleaseNotes(evidence, summary)
      expect(renderedNotes).toContain(`\n\n${cleaned}\n\n`)
      expect(renderedNotes).toContain(
        '## Changes\n\n- #42\n- #43 Fix decoding\n- #44\n- #45 Fixed CSV export.\n- #46 Fix export for\n\n## Direct commits',
      )
    }
    expect(git.calls.some((call) => call.args[0] === 'rev-parse' && call.args[1] === 'HEAD')).toBe(
      true,
    )
  })

  it.each([
    {
      label: 'a completed same-day release',
      openIssue: false,
      phase: 'completed',
      reason: 'already concluded as completed',
    },
    {
      label: 'an unfinished release with an open issue',
      openIssue: true,
      phase: 'closing_issues',
      reason: 'is closing_issues',
    },
  ])('reconstructs missing state before prepare and blocks $label', async (scenario) => {
    const root = await tempRoot()
    const now = Date.parse('2026-12-14T06:15:00.000Z')
    const occurrence = '2026-12-14'
    const head = 'a1'.repeat(20)
    const releaseCommit = 'b2'.repeat(20)
    const releaseParent = 'c3'.repeat(20)
    const releaseTree = 'd4'.repeat(20)
    const baseline = 'e5'.repeat(20)
    const message = `release: 1.2.4\n\nBacklog-Release: 1.2.4\nRelease-Base: v1.2.3\nRelease-Head: ${releaseParent}\nBacklog-Occurrence: ${occurrence}\n`
    const proposal = 'openspec/changes/archive/2026-11-24-alpha/proposal.md'
    const git = new Stub((command, args) => {
      if (command !== 'git') return failed(`unexpected ${command}`)
      if (args[0] === 'fetch') return ok()
      if (args[0] === 'rev-parse' && args[1] === 'origin/main') return ok(`${head}\n`)
      if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') return ok('main\n')
      if (args[0] === 'merge-base') return ok()
      if (args[0] === 'rev-parse' && args.includes('refs/tags/v1.2.3^{commit}')) {
        return ok(`${baseline}\n`)
      }
      if (args[0] === 'rev-parse' && args.includes('refs/tags/v1.2.4^{commit}')) {
        return ok(`${releaseCommit}\n`)
      }
      if (args[0] === 'rev-parse' && args[1] === `${releaseCommit}^{tree}`) {
        return ok(`${releaseTree}\n`)
      }
      if (args[0] === 'rev-list' && args[1] === '--parents') {
        return ok(`${releaseCommit} ${releaseParent}\n`)
      }
      if (args[0] === 'log') {
        if (args.includes('--diff-filter=A')) return ok(scenario.openIssue ? `${proposal}\n` : '')
        if (args.includes('origin/main')) return ok(`${releaseCommit}\u001f${message}\u001e\n`)
        return ok('')
      }
      if (args[0] === 'show') {
        const spec = args[1] ?? ''
        if (spec === `${releaseCommit}:package.json`) {
          return ok(JSON.stringify({ version: '1.2.4' }))
        }
        if (spec === `${releaseParent}:${proposal}` || spec === `${releaseCommit}:${proposal}`) {
          return ok('# Proposal\n\nFixes #7\n')
        }
        return failed(`unexpected show ${spec}`)
      }
      if (args[0] === 'status') return ok('')
      return failed(`unexpected git ${args.join(' ')}`)
    })
    const gh = new Stub((command, args) => {
      if (command !== 'gh') return failed(`unexpected ${command}`)
      if (args[0] === 'api' && (args.at(-1) ?? '').includes('/statuses?')) return ok('[]')
      if (args[0] === 'release' && args[1] === 'view') {
        return ok(
          JSON.stringify({
            tagName: 'v1.2.4',
            isDraft: false,
            url: 'https://github.com/owner/repo/releases/tag/v1.2.4',
          }),
        )
      }
      if (
        args[0] === 'api' &&
        (args.at(-1) ?? '').includes('/actions/workflows/release.yml/runs?')
      ) {
        return ok(JSON.stringify({ total_count: 0, workflow_runs: [] }))
      }
      if (args[0] === 'run' && args[1] === 'list') {
        const event = args[args.indexOf('--event') + 1]
        return ok(
          JSON.stringify(
            !scenario.openIssue && event === 'push'
              ? [
                  {
                    databaseId: 5,
                    status: 'completed',
                    conclusion: 'success',
                    headSha: releaseCommit,
                    event: 'push',
                    displayTitle: 'release',
                    name: 'release',
                  },
                ]
              : [],
          ),
        )
      }
      if (args[0] === 'run' && args[1] === 'view') {
        return ok(
          JSON.stringify({
            jobs: [{ name: 'close-issues', status: 'completed', conclusion: 'success' }],
          }),
        )
      }
      if (args[0] === 'issue' && args[1] === 'view') {
        return ok(
          JSON.stringify({
            number: 7,
            state: scenario.openIssue ? 'OPEN' : 'CLOSED',
            labels: [],
          }),
        )
      }
      if (args[0] === 'issue' && args[1] === 'list') return ok('[]')
      return failed(`unexpected gh ${args.join(' ')}`)
    })
    const runner = new Stub(() => failed('the gate must not run'))
    const result = await prepareRelease({
      root,
      git,
      gh,
      runner,
      token: 'token',
      config: enabledConfig(root),
      reviews: { live: () => Promise.resolve([]) },
      repository: 'owner/repo',
      runId: 'new-run',
      occurrence,
      now,
      lockWaitMs: 0,
    })
    expect(result.ok).toBe(false)
    expect(result.phase).toBe(scenario.phase)
    expect(result.reason).toContain(scenario.reason)
    expect(await readReleaseState(root)).toMatchObject({
      occurrence,
      phase: scenario.phase,
      version: '1.2.4',
      preparedCommit: releaseCommit,
    })
    expect(runner.calls).toEqual([])
    expect(git.calls.some((call) => call.args[0] === 'switch' || call.args[0] === 'commit')).toBe(
      false,
    )
  })

  it('creates a clean state when a new attempt fails after a completed release with a reopened issue', async () => {
    const root = await tempRoot()
    const now = Date.parse('2026-12-14T06:15:00.000Z')
    const oldAt = '2026-12-13T06:15:00.000Z'
    const oldHead = 'a0'.repeat(20)
    const oldCommit = 'b0'.repeat(20)
    const oldTree = 'c0'.repeat(20)
    const oldBase = 'd0'.repeat(20)
    await updateReleaseState(root, () => ({
      ...initialReleaseState({
        repository: 'owner/repo',
        occurrence: '2026-12-13',
        runId: 'old-run',
        baseline: { tag: 'v1.2.2', commit: oldBase, version: '1.2.2' },
        head: oldHead,
        version: '1.2.3',
        expectedIssues: [3],
        phase: 'completed',
        now: Date.parse(oldAt),
      }),
      preparedCommit: oldCommit,
      preparedTree: oldTree,
      workflowRun: {
        id: 77,
        status: 'completed',
        conclusion: 'success',
        url: 'https://example.test/runs/77',
      },
      escalation: {
        marker: 'old-marker',
        issue: 42,
        url: 'https://example.test/issues/42',
        pending: false,
        lastSubstantive: 'old',
        updatedAt: oldAt,
      },
      timestamps: {
        createdAt: oldAt,
        updatedAt: oldAt,
        phaseChangedAt: oldAt,
        preparedAt: oldAt,
        pushedAt: oldAt,
      },
    }))
    const reopenGit = new Stub((command, args) => {
      if (command !== 'git') return failed(`unexpected ${command}`)
      if (args[0] === 'fetch') return ok()
      if (args[0] === 'rev-parse' && args[1] === 'origin/main') return ok(`${oldHead}\n`)
      if (args[0] === 'rev-parse' && args[1] === '--verify') return ok(`${oldCommit}\n`)
      if (args[0] === 'merge-base') return ok()
      return failed(`unexpected git ${args.join(' ')}`)
    })
    const reopenGh = new Stub((command, args) => {
      if (command !== 'gh') return failed(`unexpected ${command}`)
      if (args[0] === 'api' && (args.at(-1) ?? '').includes('/statuses?')) return ok('[]')
      if (args[0] === 'release' && args[1] === 'view') {
        return ok(
          JSON.stringify({
            tagName: 'v1.2.3',
            url: 'https://example.test/releases/v1.2.3',
            isDraft: false,
          }),
        )
      }
      if (args[0] === 'api' && (args.at(-1) ?? '').includes('/actions/workflows/release.yml/runs?'))
        return ok(JSON.stringify({ total_count: 0, workflow_runs: [] }))
      if (args[0] === 'run' && args[1] === 'list') return ok('[]')
      if (args[0] === 'issue' && args[1] === 'view') {
        return ok(JSON.stringify({ number: 3, state: 'OPEN', labels: [] }))
      }
      if (args[0] === 'issue' && args[1] === 'list') return ok('[]')
      return failed(`unexpected gh ${args.join(' ')}`)
    })
    const scanned = await statusRelease({
      root,
      git: reopenGit,
      gh: reopenGh,
      token: 'token',
      repository: 'owner/repo',
      now: Date.parse('2026-12-14T05:00:00.000Z'),
    })
    expect(scanned.phase).toBe('completed')
    expect((await readReleaseState(root))?.phase).toBe('completed')
    const head = 'a1'.repeat(20)
    const base = 'b0'.repeat(20)
    const direct = 'c1'.repeat(20)
    const git = new Stub((command, args) => {
      if (command !== 'git') return ok()
      if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') return ok('main\n')
      if (args[0] === 'rev-parse' && args[1] === 'HEAD') return ok(`${head}\n`)
      if (args[0] === 'rev-parse' && args[1] === 'origin/main') return ok(`${head}\n`)
      if (args[0] === 'rev-parse' && args.some((arg) => arg.startsWith('refs/tags/')))
        return ok(`${base}\n`)
      if (args[0] === 'fetch') return ok()
      if (args[0] === 'merge-base') return ok()
      if (args[0] === 'show') {
        const spec = args[1] ?? ''
        const path = spec.slice(spec.indexOf(':') + 1)
        if (path === 'package.json' || path === 'packages/setup/package.json') {
          return ok(JSON.stringify({ version: '1.2.3' }))
        }
        return failed('missing')
      }
      if (args[0] === 'log') {
        if (args.includes('--diff-filter=A')) return ok('')
        if ((args[1] ?? '').includes('%b')) return ok(`${direct}\u001f\u001e\n`)
        return ok(`${direct}\u001f docs: prepare the next release\u001e\n`)
      }
      if (args[0] === 'diff' || args[0] === 'ls-tree' || args[0] === 'status') return ok('')
      if (args[0] === 'tag') return ok('v1.2.3\n')
      if (args[0] === 'reset' || args[0] === 'switch') return ok()
      return ok()
    })
    const gh = new Stub((command, args) => {
      if (command !== 'gh') return failed(`unexpected ${command}`)
      if (args[0] === 'api') {
        const endpoint = args.at(-1) ?? ''
        if (endpoint.includes('/actions/workflows/release.yml/runs?')) {
          return ok(JSON.stringify({ total_count: 0, workflow_runs: [] }))
        }
        if (endpoint.includes('/releases')) {
          return ok(
            JSON.stringify([
              [
                {
                  tag_name: 'v1.2.3',
                  draft: false,
                  prerelease: false,
                  published_at: '2026-12-01T00:00:00Z',
                },
              ],
            ]),
          )
        }
        if (endpoint.includes('/pulls?')) return ok('[[]]')
        if (/\/issues\/\d+$/u.test(endpoint)) {
          return ok(JSON.stringify({ number: Number(endpoint.split('/').pop()), labels: [] }))
        }
        return ok('[]')
      }
      if (args[0] === 'repo' && args[1] === 'view') {
        return ok(JSON.stringify({ nameWithOwner: 'owner/repo' }))
      }
      if (args[0] === 'release' && args[1] === 'list') {
        return ok(
          JSON.stringify([
            {
              tagName: 'v1.2.3',
              isDraft: false,
              isPrerelease: false,
              publishedAt: '2026-12-01T00:00:00Z',
            },
          ]),
        )
      }
      if (args[0] === 'pr' || args[0] === 'issue') return ok('[]')
      return failed(`unexpected gh ${args.join(' ')}`)
    })
    const runner = new Stub((command, args) => {
      if (command === process.execPath) {
        if ((args[0] ?? '').endsWith('release-window.ts')) {
          return ok(JSON.stringify({ from: 'v1.2.3', to: head, changes: [], issues: [] }))
        }
        if ((args[0] ?? '').endsWith('release-prepare.ts')) return ok()
      }
      return failed('later gate steps must not run')
    })
    const result = await prepareRelease({
      root,
      git,
      gh,
      runner,
      token: 'token',
      config: enabledConfig(root),
      reviews: { live: () => Promise.resolve([]) },
      repository: 'owner/repo',
      runId: 'new-run',
      now,
      summary: 'Prepare the next release.',
      lockWaitMs: 0,
    })
    expect(result.ok).toBe(false)
    expect(result.phase).toBe('failed')
    const state = await readReleaseState(root)
    expect(state).toMatchObject({
      occurrence: '2026-12-14',
      version: '1.2.4',
      phase: 'failed',
      lastErrorStage: 'prepare',
      baseline: { tag: 'v1.2.3', version: '1.2.3' },
    })
    expect(state?.preparedCommit).toBeUndefined()
    expect(state?.preparedTree).toBeUndefined()
    expect(state?.workflowRun).toBeUndefined()
    expect(state?.escalation).toBeUndefined()
    expect(state?.timestamps.pushedAt).toBeUndefined()
    expect(state?.timestamps.createdAt).not.toBe(oldAt)
  })

  it('rejects a run id over 128 characters before any checkout or state write', async () => {
    const root = await tempRoot()
    const git = new Stub(() => ok())
    const runner = new Stub(() => ok())
    const result = await prepareRelease({
      root,
      git,
      runner,
      config: enabledConfig(root),
      reviews: { live: () => Promise.resolve([]) },
      runId: 'a'.repeat(129),
      lockWaitMs: 0,
    })
    expect(result).toMatchObject({ ok: false })
    expect(result.reason).toMatch(/128/u)
    expect(git.calls).toEqual([])
    expect(runner.calls).toEqual([])
    expect(await readReleaseState(root)).toBeUndefined()
  })

  it('preserves a foreign manifest edit when preparation refuses its own failed tree', async () => {
    const { root } = await isolatedAutomationRepo()
    const runner = isolatedRunner(async (cwd, version) => {
      const rootFile = join(cwd, 'package.json')
      const rootManifest = JSON.parse(await readFile(rootFile, 'utf8')) as Record<string, unknown>
      await writeFile(
        rootFile,
        `${JSON.stringify({ ...rootManifest, version, description: 'foreign edit retained' }, null, 2)}\n`,
        'utf8',
      )
      for (const file of [
        join(cwd, 'packages', 'plugin-x', 'package.json'),
        join(cwd, 'packages', 'setup', 'package.json'),
      ]) {
        const manifest = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
        await writeFile(file, `${JSON.stringify({ ...manifest, version }, null, 2)}\n`, 'utf8')
      }
      return undefined
    })
    const result = await prepareRelease({
      root,
      git: defaultCommandRunner,
      runner,
      config: enabledConfig(root),
      reviews: { live: () => Promise.resolve([]) },
      repository: 'owner/repo',
      runId: 'foreign-edit',
      summary: 'A compatible patch release.',
      now: Date.parse('2026-12-14T06:15:00.000Z'),
      lockWaitMs: 0,
    })
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('beyond its version and workspace dependency references')
    const rootManifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as Record<
      string,
      unknown
    >
    expect(rootManifest).toMatchObject({ version: '1.2.4', description: 'foreign edit retained' })
    const setupManifest = JSON.parse(
      await readFile(join(root, 'packages', 'setup', 'package.json'), 'utf8'),
    ) as Record<string, unknown>
    expect(setupManifest.version).toBe('1.2.3')
    expect(existsSync(join(root, 'docs', 'release-notes', 'v1.2.4.md'))).toBe(false)
    expect(await readReleaseState(root)).toMatchObject({
      phase: 'failed',
      lastErrorStage: 'prepare',
    })
  })

  it('preserves foreign lockfile and generated setup patch edits when release preparation fails', async () => {
    const { root } = await isolatedAutomationRepo()
    const foreignLockfile = `${FIXTURE_LOCKFILE}# foreign lockfile edit\n`
    const foreignPatch = '# generated setup patch\n# foreign edit\n'
    const runner = isolatedRunner(async (cwd, version) => {
      for (const file of [
        join(cwd, 'package.json'),
        join(cwd, 'packages', 'setup', 'package.json'),
      ]) {
        const record = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
        await writeFile(file, `${JSON.stringify({ ...record, version }, null, 2)}\n`, 'utf8')
      }
      await writeFile(join(cwd, 'pnpm-lock.yaml'), foreignLockfile, 'utf8')
      await writeFile(join(cwd, 'packages', 'setup', 'cordis.patch.yml'), foreignPatch, 'utf8')
      return failed('prepare failed after foreign edits')
    })
    const result = await prepareRelease({
      root,
      git: defaultCommandRunner,
      runner,
      config: enabledConfig(root),
      reviews: { live: () => Promise.resolve([]) },
      repository: 'owner/repo',
      runId: 'foreign-generated-edit',
      summary: 'A compatible patch release.',
      now: Date.parse('2026-12-14T06:15:00.000Z'),
      lockWaitMs: 0,
    })
    expect(result.ok).toBe(false)
    expect(result.phase).toBe('failed')
    expect(result.reason).toContain('release:prepare failed: prepare failed after foreign edits')
    expect(await readFile(join(root, 'pnpm-lock.yaml'), 'utf8')).toBe(foreignLockfile)
    expect(await readFile(join(root, 'packages', 'setup', 'cordis.patch.yml'), 'utf8')).toBe(
      foreignPatch,
    )
    expect(
      JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as Record<string, unknown>,
    ).toMatchObject({ version: '1.2.3' })
    expect(
      JSON.parse(await readFile(join(root, 'packages', 'setup', 'package.json'), 'utf8')) as Record<
        string,
        unknown
      >,
    ).toMatchObject({ version: '1.2.3' })
  })

  it('cleans confirmed own generated outputs and preserves a foreign generated patch edit', async () => {
    const { root, head } = await isolatedAutomationRepo()
    const foreignPatch = '# generated setup patch\n# foreign edit retained\n'
    const manifestPaths = [
      ['package.json'],
      ['packages', 'plugin-x', 'package.json'],
      ['packages', 'setup', 'package.json'],
      ['packages', 'setup', 'node_modules', '@dsh-studio', 'plugin-x', 'package.json'],
    ] as const
    const runner = isolatedRunner(async (cwd, version) => {
      for (const path of manifestPaths) {
        const file = join(cwd, ...path)
        const record = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
        await writeFile(file, `${JSON.stringify({ ...record, version }, null, 2)}\n`, 'utf8')
      }
      const lockfile = await readFile(join(cwd, 'pnpm-lock.yaml'), 'utf8')
      await writeFile(
        join(cwd, 'pnpm-lock.yaml'),
        lockfile.replace('specifier: 1.2.3', `specifier: ${version}`),
        'utf8',
      )
      await writeFile(join(cwd, 'packages', 'setup', 'cordis.patch.yml'), foreignPatch, 'utf8')
      return ok()
    })
    const result = await prepareRelease({
      root,
      git: defaultCommandRunner,
      runner,
      config: enabledConfig(root),
      reviews: { live: () => Promise.resolve([]) },
      repository: 'owner/repo',
      runId: 'own-generated-outputs',
      summary: 'A compatible patch release.',
      now: Date.parse('2026-12-14T06:15:00.000Z'),
      lockWaitMs: 0,
    })
    expect(result.ok).toBe(false)
    expect(result.phase).toBe('failed')
    expect(result.reason).toContain("not confirmed as this preparation's own")
    expect(result.reason).toContain('packages/setup/cordis.patch.yml')
    expect(await readFile(join(root, 'packages', 'setup', 'cordis.patch.yml'), 'utf8')).toBe(
      foreignPatch,
    )
    expect(await readFile(join(root, 'pnpm-lock.yaml'), 'utf8')).toBe(FIXTURE_LOCKFILE)
    for (const path of manifestPaths) {
      const record = JSON.parse(await readFile(join(root, ...path), 'utf8')) as Record<
        string,
        unknown
      >
      expect(record.version).toBe('1.2.3')
    }
    expect(existsSync(join(root, 'docs', 'release-notes', 'v1.2.4.md'))).toBe(false)
    expect(gitOutput(root, ['status', '--porcelain'])).toBe('M packages/setup/cordis.patch.yml')
    expect(gitOutput(root, ['rev-parse', 'HEAD'])).toBe(head)
    expect(await readReleaseState(root)).toMatchObject({
      phase: 'failed',
      lastErrorStage: 'prepare',
    })
  })

  it('preserves a foreign staged setup dependency copy when preparation refuses it', async () => {
    const { root } = await isolatedAutomationRepo()
    const semverManifest = `${JSON.stringify({ name: 'semver', version: '7.6.0' }, null, 2)}\n`
    const sourceDir = join(root, 'node_modules', 'semver')
    await mkdir(sourceDir, { recursive: true })
    await writeFile(join(sourceDir, 'package.json'), semverManifest, 'utf8')
    const foreignPath = 'packages/setup/node_modules/semver/package.json'
    const runner = isolatedRunner(async (cwd, version) => {
      const setupFile = join(cwd, 'packages', 'setup', 'package.json')
      const setup = JSON.parse(await readFile(setupFile, 'utf8')) as Record<string, unknown>
      const dependencies = {
        semver: '7.6.0',
      }
      await writeFile(
        setupFile,
        `${JSON.stringify({ ...setup, version, dependencies }, null, 2)}\n`,
        'utf8',
      )
      const foreignFile = join(cwd, ...foreignPath.split('/'))
      await mkdir(dirname(foreignFile), { recursive: true })
      await writeFile(foreignFile, semverManifest, 'utf8')
      gitOutput(cwd, ['add', foreignPath])
      return undefined
    })
    const result = await prepareRelease({
      root,
      git: defaultCommandRunner,
      runner,
      config: enabledConfig(root),
      reviews: { live: () => Promise.resolve([]) },
      repository: 'owner/repo',
      runId: 'foreign-setup-dependency',
      summary: 'A compatible patch release.',
      now: Date.parse('2026-12-14T06:15:00.000Z'),
      lockWaitMs: 0,
    })
    expect(result.ok).toBe(false)
    expect(result.phase).toBe('failed')
    expect(await readFile(join(root, ...foreignPath.split('/')), 'utf8')).toBe(semverManifest)
    expect(gitOutput(root, ['status', '--porcelain'])).toContain(`A  ${foreignPath}`)
  })

  it('restores confirmed indexed notes and leaves a clean checkout when the commit is refused', async () => {
    const { root, head } = await isolatedAutomationRepo()
    await writeIdentity(root, {
      appLogin: 'dsh-agent[bot]',
      appAccountId: 4242,
      ownerLogin: 'owner',
      monitorLogin: 'dsh-agent[bot]',
    })
    const runner = isolatedRunner(async (cwd, version) => {
      for (const file of [
        join(cwd, 'package.json'),
        join(cwd, 'packages', 'plugin-x', 'package.json'),
        join(cwd, 'packages', 'setup', 'package.json'),
      ]) {
        const manifest = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
        await writeFile(file, `${JSON.stringify({ ...manifest, version }, null, 2)}\n`, 'utf8')
      }
      return undefined
    })
    const git: CommandRunner = {
      run(command, args, options) {
        if (command === 'git' && args[0] === 'commit')
          return Promise.resolve(failed('commit refused'))
        return defaultCommandRunner.run(command, args, options)
      },
    }
    const result = await prepareRelease({
      root,
      git,
      runner,
      config: enabledConfig(root),
      reviews: { live: () => Promise.resolve([]) },
      repository: 'owner/repo',
      runId: 'commit-refusal',
      summary: 'A compatible patch release.',
      now: Date.parse('2026-12-14T06:15:00.000Z'),
      lockWaitMs: 0,
    })
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('commit refused')
    expect(await readReleaseState(root)).toMatchObject({
      phase: 'failed',
      lastErrorStage: 'commit',
    })
    expect(gitOutput(root, ['status', '--porcelain'])).toBe('')
    expect(gitOutput(root, ['diff', '--cached', '--name-only'])).toBe('')
    expect(gitOutput(root, ['rev-parse', 'HEAD'])).toBe(head)
    expect(existsSync(join(root, 'docs', 'release-notes', 'v1.2.4.md'))).toBe(false)
    expect(
      JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as Record<string, unknown>,
    ).toMatchObject({ version: '1.2.3' })
  })

  it('refuses notes replaced during tree formation and preserves the foreign text', async () => {
    const { root, head } = await isolatedAutomationRepo()
    const runner = isolatedRunner(async (cwd, version) => {
      for (const file of [
        join(cwd, 'package.json'),
        join(cwd, 'packages', 'plugin-x', 'package.json'),
        join(cwd, 'packages', 'setup', 'package.json'),
      ]) {
        const manifest = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
        await writeFile(file, `${JSON.stringify({ ...manifest, version }, null, 2)}\n`, 'utf8')
      }
      return undefined
    })
    const notesFile = join(root, 'docs', 'release-notes', 'v1.2.4.md')
    const foreign = '# Foreign notes replacement\n\nKeep these bytes.\n'
    const git: CommandRunner = {
      async run(command, args, options) {
        const result = await defaultCommandRunner.run(command, args, options)
        if (result.exitCode === 0 && command === 'git' && args[0] === 'read-tree') {
          await writeFile(notesFile, foreign, 'utf8')
        }
        return result
      },
    }
    const result = await prepareRelease({
      root,
      git,
      runner,
      config: enabledConfig(root),
      reviews: { live: () => Promise.resolve([]) },
      repository: 'owner/repo',
      runId: 'notes-tree-race',
      summary: 'A compatible patch release.',
      now: Date.parse('2026-12-14T06:15:00.000Z'),
      lockWaitMs: 0,
    })
    expect(result.ok).toBe(false)
    expect(result.phase).toBe('failed')
    expect(result.reason).toContain('differs from the confirmed release content')
    expect(await readFile(notesFile, 'utf8')).toBe(foreign)
    expect(gitOutput(root, ['rev-parse', 'HEAD'])).toBe(head)
    expect(gitOutput(root, ['status', '--porcelain'])).toBe('?? docs/release-notes/v1.2.4.md')
  })

  it('preserves a foreign staged lockfile when commit staging refuses an MM state', async () => {
    const { root, head } = await isolatedAutomationRepo()
    await writeIdentity(root, {
      appLogin: 'dsh-agent[bot]',
      appAccountId: 4242,
      ownerLogin: 'owner',
      monitorLogin: 'dsh-agent[bot]',
    })
    const ownLockfile = FIXTURE_LOCKFILE.replace('specifier: 1.2.3', 'specifier: 1.2.4')
    const foreignLockfile = `${FIXTURE_LOCKFILE}# foreign staged lockfile\n`
    const prepare = isolatedRunner(async (cwd, version) => {
      for (const file of [
        join(cwd, 'package.json'),
        join(cwd, 'packages', 'plugin-x', 'package.json'),
        join(cwd, 'packages', 'setup', 'package.json'),
      ]) {
        const manifest = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
        await writeFile(file, `${JSON.stringify({ ...manifest, version }, null, 2)}\n`, 'utf8')
      }
      await writeFile(join(cwd, 'pnpm-lock.yaml'), ownLockfile, 'utf8')
      return undefined
    })
    let stagedForeign = false
    const runner: CommandRunner = {
      async run(command, args, options) {
        if (!stagedForeign && args.join(' ').includes('build')) {
          stagedForeign = true
          const lockfilePath = join(root, 'pnpm-lock.yaml')
          await writeFile(lockfilePath, foreignLockfile, 'utf8')
          gitOutput(root, ['add', 'pnpm-lock.yaml'])
          await writeFile(lockfilePath, ownLockfile, 'utf8')
        }
        return prepare.run(command, args, options)
      },
    }
    const result = await prepareRelease({
      root,
      git: defaultCommandRunner,
      runner,
      config: enabledConfig(root),
      reviews: { live: () => Promise.resolve([]) },
      repository: 'owner/repo',
      runId: 'foreign-staged-lockfile',
      summary: 'A compatible patch release.',
      now: Date.parse('2026-12-14T06:15:00.000Z'),
      lockWaitMs: 0,
    })
    expect(stagedForeign).toBe(true)
    expect(result.ok).toBe(false)
    expect(result.phase).toBe('failed')
    expect(result.reason).toContain('already carries staged changes')
    expect(await readReleaseState(root)).toMatchObject({
      phase: 'failed',
      lastErrorStage: 'commit',
    })
    expect(gitOutput(root, ['rev-parse', 'HEAD'])).toBe(head)
    expect(gitOutput(root, ['show', ':pnpm-lock.yaml'])).toBe(foreignLockfile.trim())
    expect(await readFile(join(root, 'pnpm-lock.yaml'), 'utf8')).toBe(FIXTURE_LOCKFILE)
    expect(gitOutput(root, ['status', '--porcelain'])).toBe('MM pnpm-lock.yaml')
  })

  it('cleans its prepared tree and creates no commit when full validation times out', async () => {
    const { root, head } = await isolatedAutomationRepo()
    await writeIdentity(root, {
      appLogin: 'dsh-agent[bot]',
      appAccountId: 4242,
      ownerLogin: 'owner',
      monitorLogin: 'dsh-agent[bot]',
    })
    const prepare = isolatedRunner(async (cwd, version) => {
      for (const file of [
        join(cwd, 'package.json'),
        join(cwd, 'packages', 'plugin-x', 'package.json'),
        join(cwd, 'packages', 'setup', 'package.json'),
      ]) {
        const manifest = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
        await writeFile(file, `${JSON.stringify({ ...manifest, version }, null, 2)}\n`, 'utf8')
      }
      return undefined
    })
    const calls: Array<{ readonly args: readonly string[]; readonly timeoutMs?: number }> = []
    const runner: CommandRunner = {
      run(command, args, options) {
        calls.push({
          args: [...args],
          ...(options?.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
        })
        if (isValidateStep(args)) {
          return Promise.resolve({ exitCode: 1, stdout: '', stderr: '', timedOut: true })
        }
        return prepare.run(command, args, options)
      },
    }
    const result = await prepareRelease({
      root,
      git: defaultCommandRunner,
      runner,
      config: enabledConfig(root),
      reviews: { live: () => Promise.resolve([]) },
      repository: 'owner/repo',
      runId: 'timeout-run',
      summary: 'A compatible patch release.',
      now: Date.parse('2026-12-14T06:15:00.000Z'),
      lockWaitMs: 0,
    })
    expect(result.ok).toBe(false)
    expect(result.phase).toBe('failed')
    expect(result.gate?.failedStage).toBe('pnpm validate')
    expect(result.reason).toContain('timed out')
    expect(await readReleaseState(root)).toMatchObject({
      phase: 'failed',
      lastErrorStage: 'pnpm validate',
    })
    const prepareCall = calls.find((call) =>
      call.args.some((arg) => arg.endsWith('release-prepare.ts')),
    )
    expect(prepareCall?.timeoutMs).toBe(RELEASE_TIMEOUT_MS)
    expect(prepareCall?.args).toEqual(
      expect.arrayContaining(['--version', '1.2.4', '--from', 'v1.2.3']),
    )
    const validateCall = calls.find((call) => isValidateStep(call.args))
    expect(validateCall?.timeoutMs).toBe(RELEASE_TIMEOUT_MS)
    expect(gitOutput(root, ['status', '--porcelain'])).toBe('')
    expect(gitOutput(root, ['rev-parse', 'HEAD'])).toBe(head)
    expect(existsSync(join(root, 'docs', 'release-notes', 'v1.2.4.md'))).toBe(false)
    expect(await readCheckoutLock(root)).toBeUndefined()
  })

  it('restores its own preparation changes when preparation is cancelled', async () => {
    const { root, head } = await isolatedAutomationRepo()
    await writeIdentity(root, {
      appLogin: 'dsh-agent[bot]',
      appAccountId: 4242,
      ownerLogin: 'owner',
      monitorLogin: 'dsh-agent[bot]',
    })
    const controller = new AbortController()
    const runner = isolatedRunner(async (cwd, version) => {
      await writeFixtureVersion(cwd, version)
      controller.abort()
      return failed('preparation cancelled')
    })
    const callsAfterAbort: Array<{
      readonly args: readonly string[]
      readonly signalAborted: boolean
      readonly timeoutMs: number | undefined
    }> = []
    const git: CommandRunner = {
      run(command, args, options) {
        if (controller.signal.aborted) {
          callsAfterAbort.push({
            args: [...args],
            signalAborted: options?.signal?.aborted === true,
            timeoutMs: options?.timeoutMs,
          })
        }
        if (options?.signal?.aborted === true) return Promise.resolve(failed('git aborted'))
        return defaultCommandRunner.run(command, args, options)
      },
    }
    const result = await prepareRelease({
      root,
      git,
      runner,
      config: enabledConfig(root),
      reviews: { live: () => Promise.resolve([]) },
      repository: 'owner/repo',
      runId: 'cancel-prepare',
      summary: 'A compatible patch release.',
      now: Date.parse('2026-12-14T06:15:00.000Z'),
      lockWaitMs: 0,
      signal: controller.signal,
    })
    expect(result.ok).toBe(false)
    expect(result.phase).toBe('failed')
    expect(result.reason).toContain('preparation cancelled')
    expect(await readReleaseState(root)).toMatchObject({
      phase: 'failed',
      lastErrorStage: 'prepare',
    })
    expect(gitOutput(root, ['status', '--porcelain'])).toBe('')
    expect(gitOutput(root, ['rev-parse', 'HEAD'])).toBe(head)
    expect(
      JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as Record<string, unknown>,
    ).toMatchObject({ version: '1.2.3' })
    expect(await readFile(join(root, 'pnpm-lock.yaml'), 'utf8')).toBe(FIXTURE_LOCKFILE)
    expect(existsSync(join(root, 'docs', 'release-notes', 'v1.2.4.md'))).toBe(false)
    expect(await readCheckoutLock(root)).toBeUndefined()
    expect(
      callsAfterAbort.some((call) => call.args[0] === 'status' && call.args.includes('-z')),
    ).toBe(true)
    expect(callsAfterAbort.every((call) => !call.signalAborted)).toBe(true)
    expect(callsAfterAbort.every((call) => typeof call.timeoutMs === 'number')).toBe(true)
  })

  it('restores its own preparation changes when validation is cancelled', async () => {
    const { root, head } = await isolatedAutomationRepo()
    await writeIdentity(root, {
      appLogin: 'dsh-agent[bot]',
      appAccountId: 4242,
      ownerLogin: 'owner',
      monitorLogin: 'dsh-agent[bot]',
    })
    const controller = new AbortController()
    const prepare = isolatedRunner(async (cwd, version) => {
      await writeFixtureVersion(cwd, version)
      return undefined
    })
    const runner: CommandRunner = {
      run(command, args, options) {
        if (isValidateStep(args)) {
          controller.abort()
          return Promise.resolve(failed('validation cancelled'))
        }
        return prepare.run(command, args, options)
      },
    }
    const callsAfterAbort: Array<{
      readonly args: readonly string[]
      readonly signalAborted: boolean
      readonly timeoutMs: number | undefined
    }> = []
    const git: CommandRunner = {
      run(command, args, options) {
        if (controller.signal.aborted) {
          callsAfterAbort.push({
            args: [...args],
            signalAborted: options?.signal?.aborted === true,
            timeoutMs: options?.timeoutMs,
          })
        }
        if (options?.signal?.aborted === true) return Promise.resolve(failed('git aborted'))
        return defaultCommandRunner.run(command, args, options)
      },
    }
    const result = await prepareRelease({
      root,
      git,
      runner,
      config: enabledConfig(root),
      reviews: { live: () => Promise.resolve([]) },
      repository: 'owner/repo',
      runId: 'cancel-validate',
      summary: 'A compatible patch release.',
      now: Date.parse('2026-12-14T06:15:00.000Z'),
      lockWaitMs: 0,
      signal: controller.signal,
    })
    expect(result.ok).toBe(false)
    expect(result.phase).toBe('failed')
    expect(result.gate?.failedStage).toBe('pnpm validate')
    expect(result.reason).toContain('validation cancelled')
    expect(await readReleaseState(root)).toMatchObject({
      phase: 'failed',
      lastErrorStage: 'pnpm validate',
    })
    expect(gitOutput(root, ['status', '--porcelain'])).toBe('')
    expect(gitOutput(root, ['rev-parse', 'HEAD'])).toBe(head)
    expect(
      JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as Record<string, unknown>,
    ).toMatchObject({ version: '1.2.3' })
    expect(await readFile(join(root, 'pnpm-lock.yaml'), 'utf8')).toBe(FIXTURE_LOCKFILE)
    expect(existsSync(join(root, 'docs', 'release-notes', 'v1.2.4.md'))).toBe(false)
    expect(await readCheckoutLock(root)).toBeUndefined()
    expect(
      callsAfterAbort.some((call) => call.args[0] === 'status' && call.args.includes('-z')),
    ).toBe(true)
    expect(callsAfterAbort.every((call) => !call.signalAborted)).toBe(true)
    expect(callsAfterAbort.every((call) => typeof call.timeoutMs === 'number')).toBe(true)
  })

  it.each(['head', 'parent', 'tree'] as const)(
    'rolls back a created release commit when its %s read-back fails',
    async (failedRead) => {
      const { root, head } = await isolatedAutomationRepo()
      await writeIdentity(root, {
        appLogin: 'dsh-agent[bot]',
        appAccountId: 4242,
        ownerLogin: 'owner',
        monitorLogin: 'dsh-agent[bot]',
      })
      const runner = isolatedRunner(async (cwd, version) => {
        await writeFixtureVersion(cwd, version)
        return undefined
      })
      let committed = false
      const git: CommandRunner = {
        async run(command, args, options) {
          if (command === 'git' && committed) {
            if (failedRead === 'parent' && args[0] === 'rev-list') {
              return failed('parent read failed')
            }
            if (
              failedRead === 'tree' &&
              args[0] === 'rev-parse' &&
              (args[1] ?? '').endsWith('^{tree}')
            ) {
              return failed('tree read failed')
            }
            if (failedRead === 'head' && args[0] === 'rev-parse' && args[1] === 'HEAD') {
              return failed('head read failed')
            }
          }
          const result = await defaultCommandRunner.run(command, args, options)
          if (command === 'git' && args[0] === 'commit' && result.exitCode === 0) {
            committed = true
          }
          return result
        },
      }
      const result = await prepareRelease({
        root,
        git,
        runner,
        config: enabledConfig(root),
        reviews: { live: () => Promise.resolve([]) },
        repository: 'owner/repo',
        runId: `commit-${failedRead}-read`,
        summary: 'A compatible patch release.',
        now: Date.parse('2026-12-14T06:15:00.000Z'),
        lockWaitMs: 0,
      })
      expect(result.ok).toBe(false)
      expect(result.phase).toBe('failed')
      expect(result.reason).toMatch(/release commit/u)
      expect(await readReleaseState(root)).toMatchObject({
        phase: 'failed',
        lastErrorStage: 'commit',
      })
      expect(gitOutput(root, ['status', '--porcelain'])).toBe('')
      expect(gitOutput(root, ['diff', '--cached', '--name-only'])).toBe('')
      expect(gitOutput(root, ['rev-parse', 'HEAD'])).toBe(head)
      expect(
        JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as Record<string, unknown>,
      ).toMatchObject({ version: '1.2.3' })
      expect(await readFile(join(root, 'pnpm-lock.yaml'), 'utf8')).toBe(FIXTURE_LOCKFILE)
      expect(existsSync(join(root, 'docs', 'release-notes', 'v1.2.4.md'))).toBe(false)
      expect(await readCheckoutLock(root)).toBeUndefined()
    },
  )

  it('records reconciliation when the checkout lock is lost after a post-commit verification failure', async () => {
    const { root, head } = await isolatedAutomationRepo()
    await writeIdentity(root, {
      appLogin: 'dsh-agent[bot]',
      appAccountId: 4242,
      ownerLogin: 'owner',
      monitorLogin: 'dsh-agent[bot]',
    })
    const runner = isolatedRunner(async (cwd, version) => {
      await writeFixtureVersion(cwd, version)
      return undefined
    })
    let committed = false
    let createdCommit = ''
    const git: CommandRunner = {
      async run(command, args, options) {
        if (command === 'git' && committed && args[0] === 'rev-list') {
          return failed('parent read failed')
        }
        const result = await defaultCommandRunner.run(command, args, options)
        if (command === 'git' && args[0] === 'commit' && result.exitCode === 0) {
          committed = true
          createdCommit = gitOutput(root, ['rev-parse', 'HEAD'])
          const held = await readCheckoutLock(root)
          if (held !== undefined) {
            await releaseCheckoutLock(root, held.runId, held.job, held.attempt)
          }
        }
        return result
      },
    }
    const result = await prepareRelease({
      root,
      git,
      runner,
      config: enabledConfig(root),
      reviews: { live: () => Promise.resolve([]) },
      repository: 'owner/repo',
      runId: 'commit-lock-lost',
      summary: 'A compatible patch release.',
      now: Date.parse('2026-12-14T06:15:00.000Z'),
      lockWaitMs: 0,
    })
    expect(result.ok).toBe(false)
    expect(result.phase).toBe('failed')
    expect(result.reason).toContain('checkout requires reconciliation')
    expect(result.reason).toContain('checkout lock')
    const state = await readReleaseState(root)
    expect(state).toMatchObject({ phase: 'failed', lastErrorStage: 'commit' })
    expect(state?.lastError).toContain('checkout requires reconciliation')
    expect(createdCommit).not.toBe(head)
    expect(gitOutput(root, ['rev-parse', 'HEAD'])).toBe(createdCommit)
    expect(gitOutput(root, ['status', '--porcelain'])).toBe('')
    expect(await readCheckoutLock(root)).toBeUndefined()
  })

  it('fails closed when archived proposal history times out while reconstructing a release', async () => {
    const root = await tempRoot()
    const now = Date.parse('2026-12-14T06:15:00.000Z')
    const occurrence = '2026-12-14'
    const head = 'a1'.repeat(20)
    const releaseCommit = 'b2'.repeat(20)
    const releaseParent = 'c3'.repeat(20)
    const releaseTree = 'd4'.repeat(20)
    const baseline = 'e5'.repeat(20)
    const message = `release: 1.2.4\n\nBacklog-Release: 1.2.4\nRelease-Base: v1.2.3\nRelease-Head: ${releaseParent}\nBacklog-Occurrence: ${occurrence}\n`
    const git = new Stub((command, args) => {
      if (command !== 'git') return failed(`unexpected ${command}`)
      if (args[0] === 'fetch') return ok()
      if (args[0] === 'rev-parse' && args[1] === 'origin/main') return ok(`${head}\n`)
      if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') return ok('main\n')
      if (args[0] === 'merge-base') return ok()
      if (args[0] === 'rev-parse' && args.includes('refs/tags/v1.2.3^{commit}')) {
        return ok(`${baseline}\n`)
      }
      if (args[0] === 'rev-parse' && args[1] === `${releaseCommit}^{tree}`) {
        return ok(`${releaseTree}\n`)
      }
      if (args[0] === 'rev-list' && args[1] === '--parents') {
        return ok(`${releaseCommit} ${releaseParent}\n`)
      }
      if (args[0] === 'log') {
        if (args.includes('--diff-filter=A')) {
          return { exitCode: 1, stdout: '', stderr: 'timed out', timedOut: true }
        }
        if (args.includes('--grep=^release: ')) {
          return ok(`${releaseCommit}\u001f${message}\u001e\n`)
        }
        return ok('')
      }
      if (args[0] === 'show' && args[1] === `${releaseCommit}:package.json`) {
        return ok(JSON.stringify({ version: '1.2.4' }))
      }
      if (args[0] === 'show') return failed('missing')
      if (args[0] === 'status') return ok('')
      return failed(`unexpected git ${args.join(' ')}`)
    })
    const gh = new Stub((command, args) => failed(`unexpected ${command} ${args.join(' ')}`))
    const runner = new Stub(() => failed('the gate must not run'))
    const result = await prepareRelease({
      root,
      git,
      gh,
      runner,
      token: 'token',
      config: enabledConfig(root),
      reviews: { live: () => Promise.resolve([]) },
      repository: 'owner/repo',
      runId: 'next-run',
      summary: 'A compatible patch release.',
      now,
      lockWaitMs: 0,
    })
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('timed out')
    expect(await readReleaseState(root)).toBeUndefined()
    expect(runner.calls).toEqual([])
    expect(git.calls.some((call) => call.args[0] === 'switch' || call.args[0] === 'commit')).toBe(
      false,
    )
  })

  it('keeps a prepared release publishable when writing its prepare report fails', async () => {
    const { root } = await isolatedAutomationRepo()
    await writeIdentity(root, {
      appLogin: 'dsh-agent[bot]',
      appAccountId: 4242,
      ownerLogin: 'owner',
      monitorLogin: 'dsh-agent[bot]',
    })
    const runId = 'report-failure'
    await mkdir(join(root, '.dsh', 'backlog', 'release', 'reports', `${runId}.json`), {
      recursive: true,
    })
    const runner = isolatedRunner(async (cwd, version) => {
      for (const file of [
        join(cwd, 'package.json'),
        join(cwd, 'packages', 'plugin-x', 'package.json'),
        join(cwd, 'packages', 'setup', 'package.json'),
      ]) {
        const manifest = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
        await writeFile(file, `${JSON.stringify({ ...manifest, version }, null, 2)}\n`, 'utf8')
      }
      return undefined
    })
    const now = Date.parse('2026-12-14T06:15:00.000Z')
    const prepared = await prepareRelease({
      root,
      git: defaultCommandRunner,
      runner,
      config: enabledConfig(root),
      reviews: { live: () => Promise.resolve([]) },
      repository: 'owner/repo',
      runId,
      summary: 'A compatible patch release.',
      now,
      lockWaitMs: 0,
    })
    expect(prepared.ok).toBe(true)
    expect(prepared.phase).toBe('prepared')
    expect(prepared.commit).toMatch(/^[0-9a-f]{40}$/u)
    expect(prepared.tree).toMatch(/^[0-9a-f]{40}$/u)
    const state = await readReleaseState(root)
    expect(state).toMatchObject({
      phase: 'prepared',
      preparedCommit: prepared.commit,
      preparedTree: prepared.tree,
    })
    await writeTaskBinding(root, { checkout: root, jobs: { release: 'task-1' } })
    let remote = state?.head ?? ''
    const gh = new Stub((command, args) => {
      if (command === 'gh' && args[0] === 'api' && (args.at(-1) ?? '').includes('/statuses?')) {
        return ok('[]')
      }
      if (command === 'gh' && args[0] === 'api' && (args.at(-1) ?? '').includes('/releases')) {
        return ok('[[]]')
      }
      if (command === 'gh' && args[0] === 'api' && (args.at(-1) ?? '').includes('/pulls?')) {
        return ok('[[]]')
      }
      if (command === 'gh' && args[0] === 'release' && args[1] === 'view') {
        return failed('release not found')
      }
      return failed(`unexpected ${command} ${args.join(' ')}`)
    })
    const publishingGit: CommandRunner = {
      async run(command, args, options) {
        if (command === 'git' && args[0] === 'remote' && args[1] === 'get-url') {
          return ok('https://github.com/owner/repo.git\n')
        }
        if (command === 'git' && args[0] === 'ls-remote') {
          const ref = args[2] ?? ''
          if (ref === 'refs/heads/main') return ok(remote === '' ? '' : `${remote}\t${ref}\n`)
          return ok('')
        }
        if (command === 'git' && args[0] === '-c' && args[2] === 'push') {
          remote = prepared.commit ?? ''
          return ok()
        }
        return defaultCommandRunner.run(command, args, options)
      },
    }
    const published = await publishPreparedRelease({
      root,
      git: publishingGit,
      gh,
      token: 'app-token',
      config: enabledConfig(root),
      jobId: 'release',
      runId,
      now: now + 1000,
    })
    expect(published).toMatchObject({ ok: true, accepted: true, phase: 'ci_pending' })
    expect((await readReleaseState(root))?.phase).toBe('ci_pending')
  })

  it('retires a stale push attempt before planning the next day release without publishing', async () => {
    const { root, head } = await isolatedAutomationRepo()
    await writeIdentity(root, {
      appLogin: 'dsh-agent[bot]',
      appAccountId: 4242,
      ownerLogin: 'owner',
      monitorLogin: 'dsh-agent[bot]',
    })
    const baseline = gitOutput(root, ['rev-parse', 'v1.2.3^{commit}'])
    gitOutput(root, ['switch', '-c', 'stale-release'])
    await writeFile(join(root, 'stale.txt'), 'stale\n', 'utf8')
    gitOutput(root, ['add', 'stale.txt'])
    gitOutput(root, ['commit', '-q', '-m', 'chore: stale prepared release'])
    const staleCommit = gitOutput(root, ['rev-parse', 'HEAD'])
    const staleTree = gitOutput(root, ['rev-parse', 'HEAD^{tree}'])
    gitOutput(root, ['switch', 'main'])
    gitOutput(root, ['branch', '-D', 'stale-release'])
    await writeFile(join(root, 'later.md'), 'later change\n', 'utf8')
    gitOutput(root, ['add', 'later.md'])
    gitOutput(root, ['commit', '-q', '-m', 'docs: advance main after timed out push'])
    gitOutput(root, ['push', '-q', 'origin', 'main'])
    gitOutput(root, ['fetch', 'origin'])
    const oldNow = Date.parse('2026-12-14T06:15:00.000Z')
    const nextNow = Date.parse('2026-12-15T06:15:00.000Z')
    await updateReleaseState(root, () => ({
      ...initialReleaseState({
        repository: 'owner/repo',
        occurrence: '2026-12-14',
        runId: 'old-run',
        baseline: { tag: 'v1.2.3', commit: baseline, version: '1.2.3' },
        head,
        version: '1.2.4',
        expectedIssues: [],
        phase: 'push_pending',
        now: oldNow,
      }),
      preparedCommit: staleCommit,
      preparedTree: staleTree,
      timestamps: {
        createdAt: new Date(oldNow).toISOString(),
        updatedAt: new Date(oldNow).toISOString(),
        phaseChangedAt: new Date(oldNow).toISOString(),
        preparedAt: new Date(oldNow).toISOString(),
        pushedAt: new Date(oldNow).toISOString(),
      },
    }))
    let createdBody = ''
    const gh = new Stub((command, args) => {
      if (command !== 'gh') return failed(`unexpected ${command}`)
      if (args[0] === 'repo' && args[1] === 'view') {
        return ok(JSON.stringify({ nameWithOwner: 'owner/repo' }))
      }
      if (args[0] === 'release' && args[1] === 'view') return failed('release not found')
      if (args[0] === 'api' && (args.at(-1) ?? '').includes('/statuses?')) return ok('[]')
      if (args[0] === 'api' && (args.at(-1) ?? '').includes('/releases?')) {
        return ok(
          JSON.stringify([
            [
              {
                tag_name: 'v1.2.3',
                draft: false,
                prerelease: false,
                published_at: '2026-12-01T00:00:00Z',
              },
            ],
          ]),
        )
      }
      if (args[0] === 'api' && (args.at(-1) ?? '').includes('/pulls?')) return ok('[[]]')
      if (args[0] === 'api' && (args.at(-1) ?? '').includes('/actions/workflows/release.yml/runs?'))
        return ok(JSON.stringify({ total_count: 0, workflow_runs: [] }))
      if (args[0] === 'run' && args[1] === 'list') return ok('[]')
      if (args[0] === 'api') {
        return ok(
          JSON.stringify([
            createdBody === ''
              ? []
              : [{ number: 99, body: createdBody, url: 'https://github.com/owner/repo/issues/99' }],
          ]),
        )
      }
      if (args[0] === 'issue' && args[1] === 'list') {
        return ok(
          createdBody === ''
            ? '[]'
            : JSON.stringify([
                { number: 99, body: createdBody, url: 'https://github.com/owner/repo/issues/99' },
              ]),
        )
      }
      if (args[0] === 'issue' && args[1] === 'create') {
        createdBody = args[args.indexOf('--body') + 1] ?? ''
        return ok('https://github.com/owner/repo/issues/99\n')
      }
      if (args[0] === 'issue' && args[1] === 'view') {
        if (args[2] === '99' && createdBody !== '') {
          return ok(
            JSON.stringify({
              number: 99,
              body: createdBody,
              url: 'https://github.com/owner/repo/issues/99',
            }),
          )
        }
        return failed('issue not found')
      }
      if (args[0] === 'issue' && args[1] === 'edit') return ok()
      return failed(`unexpected gh ${args.join(' ')}`)
    })
    const observed = await statusRelease({
      root,
      git: defaultCommandRunner,
      gh,
      token: 'token',
      repository: 'owner/repo',
      now: oldNow + 60_000,
    })
    expect(observed.phase).toBe('failed')
    expect(await readReleaseState(root)).toMatchObject({
      phase: 'failed',
      lastErrorStage: 'push',
    })
    const repeated = await statusRelease({
      root,
      git: defaultCommandRunner,
      gh,
      token: 'token',
      repository: 'owner/repo',
      now: oldNow + 120_000,
    })
    expect(repeated.phase).toBe('failed')
    expect(repeated.reason).toBe(observed.reason)
    expect(repeated.observation.incident).toBeUndefined()
    const runner = isolatedRunner(async (cwd, version) => {
      for (const file of [
        join(cwd, 'package.json'),
        join(cwd, 'packages', 'plugin-x', 'package.json'),
        join(cwd, 'packages', 'setup', 'package.json'),
      ]) {
        const manifest = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
        await writeFile(file, `${JSON.stringify({ ...manifest, version }, null, 2)}\n`, 'utf8')
      }
      return undefined
    })
    const plan = await planReleaseWindow({
      root,
      git: defaultCommandRunner,
      gh,
      token: 'token',
      runner,
    })
    expect(plan.decision).toBe('planned')
    expect(plan.recovery).toBeUndefined()
    expect(plan.version).toBe('1.2.4')
    const prepared = await prepareRelease({
      root,
      git: defaultCommandRunner,
      runner,
      gh,
      token: 'token',
      config: enabledConfig(root),
      reviews: { live: () => Promise.resolve([]) },
      repository: 'owner/repo',
      runId: 'next-run',
      summary: 'A compatible patch release.',
      now: nextNow,
      lockWaitMs: 0,
    })
    expect(prepared.ok).toBe(true)
    expect(prepared.phase).toBe('prepared')
    expect(await readReleaseState(root)).toMatchObject({
      occurrence: '2026-12-15',
      phase: 'prepared',
    })
  })
})
