import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { CommandResult, CommandRunner } from '../src/host/command.ts'
import { parseBacklogConfig } from '../src/host/config.ts'
import { releaseMonitorDecision } from '../src/host/release-monitor.ts'
import { publishPreparedRelease as publishPreparedReleaseWithDeps } from '../src/host/release-publish.ts'
import {
  initialReleaseState,
  readReleaseState,
  releaseReportFile,
  releaseStateFile,
  updateReleaseState,
} from '../src/host/release-state.ts'
import { readCheckoutLock, releaseCheckoutLock, writeTaskBinding } from '../src/host/state.ts'

const NOW = Date.parse('2026-12-14T06:15:00.000Z')
const HEAD = 'a1'.repeat(20)
const COMMIT = 'b2'.repeat(20)
const TREE = 'c3'.repeat(20)
const OTHER = 'd4'.repeat(20)
const BASE = 'e5'.repeat(20)
const URL = 'https://github.com/owner/repo.git'
const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop()
    if (cleanup !== undefined) await cleanup()
  }
})

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'backlog-release-publish-'))
  cleanups.push(async () => {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  })
  await writeTaskBinding(root, {
    checkout: root,
    jobs: { release: 'task-1', 'extra-release': 'task-2' },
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
  readonly args: readonly string[]
  readonly env?: NodeJS.ProcessEnv
}

function configAt(root: string, enabled: boolean) {
  return parseBacklogConfig(
    enabled ? JSON.stringify({ jobs: [{ id: 'release', enabled: true }] }) : undefined,
    root,
  )
}

function releasePairConfig(root: string, disabled?: 'release' | 'extra-release') {
  return parseBacklogConfig(
    JSON.stringify({
      jobs: [
        { id: 'release', enabled: disabled !== 'release' },
        {
          id: 'extra-release',
          kind: 'release',
          skill: 'backlog-release',
          enabled: disabled !== 'extra-release',
          rrule: 'DTSTART:20260101T061500Z\nRRULE:FREQ=DAILY',
        },
      ],
    }),
    root,
  )
}

async function preparedRoot(root: string): Promise<void> {
  await updateReleaseState(root, () =>
    initialReleaseState({
      repository: 'owner/repo',
      occurrence: '2026-12-14',
      runId: 'run-1',
      baseline: { tag: 'v1.2.3', commit: BASE, version: '1.2.3' },
      head: HEAD,
      version: '1.2.4',
      expectedIssues: [7],
      phase: 'prepared',
      now: NOW,
    }),
  )
  await updateReleaseState(root, (current) =>
    current === undefined
      ? undefined
      : {
          ...current,
          preparedCommit: COMMIT,
          preparedTree: TREE,
          timestamps: { ...current.timestamps, preparedAt: new Date(NOW).toISOString() },
        },
  )
}

interface Scenario {
  readonly tree?: string
  readonly head?: string
  readonly tag?: string
  readonly url?: string
  readonly push?: CommandResult
  readonly remoteAfterPush?: string
  readonly lsRemoteFailAfterPush?: boolean
  readonly remoteFail?: boolean
  readonly ancestorResult?: CommandResult
  readonly fetchFail?: boolean
}

function gitStub(input: Scenario = {}) {
  let remote = input.head ?? HEAD
  const calls: Call[] = []
  let pushed = false
  const git: CommandRunner = {
    run(_command, args, options) {
      calls.push({ args: [...args], ...(options?.env === undefined ? {} : { env: options.env }) })
      if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref')
        return Promise.resolve(ok('HEAD\n'))
      if (args[0] === 'rev-parse' && args[1] === '--verify' && args[2]?.startsWith(COMMIT)) {
        return Promise.resolve(ok(`${COMMIT}\n`))
      }
      if (args[0] === 'rev-list' && args[1] === '--parents') {
        return Promise.resolve(ok(`${COMMIT} ${HEAD}\n`))
      }
      if (args[0] === 'rev-parse' && args[1] === `${COMMIT}^{tree}`) {
        return Promise.resolve(ok(`${input.tree ?? TREE}\n`))
      }
      if (args[0] === 'remote' && args[1] === 'get-url')
        return Promise.resolve(ok(`${input.url ?? URL}\n`))
      if (args[0] === 'ls-remote') {
        const ref = args[2] ?? ''
        if (input.remoteFail === true) return Promise.resolve(failed('network down'))
        if (pushed && input.lsRemoteFailAfterPush === true) {
          return Promise.resolve(failed('network down'))
        }
        if (ref === 'refs/heads/main') {
          return Promise.resolve(remote === '' ? ok('') : ok(`${remote}\t${ref}\n`))
        }
        if (ref === 'refs/tags/v1.2.4') {
          return Promise.resolve(input.tag === undefined ? ok('') : ok(`${input.tag}\t${ref}\n`))
        }
        return Promise.resolve(ok(''))
      }
      if (args[0] === '-c' && args[2] === 'push') {
        pushed = true
        if (input.push?.exitCode === 0) {
          remote = input.remoteAfterPush ?? COMMIT
        } else if (input.remoteAfterPush !== undefined) {
          remote = input.remoteAfterPush
        }
        return Promise.resolve(input.push ?? ok())
      }
      if (args[0] === 'merge-base') {
        if (input.ancestorResult !== undefined) return Promise.resolve(input.ancestorResult)
        const result = remote === COMMIT ? 0 : 1
        return Promise.resolve({ exitCode: result, stdout: '', stderr: '' })
      }
      if (args[0] === 'fetch') {
        return Promise.resolve(input.fetchFail === true ? failed('fetch failed') : ok())
      }
      return Promise.resolve(ok())
    },
  }
  return { git, calls }
}

function pushCalls(calls: readonly Call[]): readonly Call[] {
  return calls.filter((call) => call.args[0] === '-c' && call.args[2] === 'push')
}

function missingReleaseGh(): CommandRunner {
  return {
    run(_command, args) {
      const endpoint = args.at(-1) ?? ''
      if (args[0] === 'api' && endpoint.includes('/releases')) {
        return Promise.resolve(
          ok(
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
          ),
        )
      }
      if (args[0] === 'api' && endpoint.includes('/pulls?')) {
        return Promise.resolve(ok(JSON.stringify([[]])))
      }
      return Promise.resolve(failed(`unexpected gh ${args.join(' ')}`))
    },
  }
}

function publishPreparedRelease(
  input: Omit<Parameters<typeof publishPreparedReleaseWithDeps>[0], 'jobId'> & {
    readonly jobId?: string
  },
): ReturnType<typeof publishPreparedReleaseWithDeps> {
  return publishPreparedReleaseWithDeps({ gh: missingReleaseGh(), jobId: 'release', ...input })
}

describe('guarded release publication', () => {
  it('pushes only the validated commit to refs/heads/main through the app environment', async () => {
    const root = await tempRoot()
    await preparedRoot(root)
    const { git, calls } = gitStub({ push: ok() })
    const result = await publishPreparedRelease({
      root,
      git,
      token: 'app-token',
      config: configAt(root, true),
      runId: 'run-1',
      now: NOW,
    })
    expect(result).toMatchObject({ ok: true, accepted: true, phase: 'ci_pending', commit: COMMIT })
    const pushes = pushCalls(calls)
    expect(pushes).toHaveLength(1)
    const push = pushes[0]
    expect(push?.args).toEqual([
      '-c',
      'push.followTags=false',
      'push',
      `--force-with-lease=refs/heads/main:${HEAD}`,
      URL,
      `${COMMIT}:refs/heads/main`,
    ])
    expect(push?.args).not.toContain('--force')
    expect(push?.args.join(' ')).not.toContain('+')
    expect(push?.args.join(' ')).not.toContain('--tags')
    expect(push?.args.join(' ')).not.toContain('app-token')
    expect(push?.env?.GIT_CONFIG_COUNT).toBe('1')
    expect(push?.env?.GIT_CONFIG_VALUE_0).toContain('AUTHORIZATION: basic ')
    expect(push?.env?.GIT_CONFIG_VALUE_0).not.toContain('app-token')
    const state = await readReleaseState(root)
    expect(state?.phase).toBe('ci_pending')
    expect(await readCheckoutLock(root)).toBeUndefined()
  })

  it('refuses when the release job is disabled on entry without any command', async () => {
    const root = await tempRoot()
    await preparedRoot(root)
    const { git, calls } = gitStub()
    const result = await publishPreparedRelease({
      root,
      git,
      token: 'app-token',
      config: configAt(root, false),
      runId: 'run-1',
      now: NOW,
    })
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('disabled')
    expect(calls).toEqual([])
    expect((await readReleaseState(root))?.phase).toBe('prepared')
  })

  it('refuses a changed prepared tree or commit before pushing', async () => {
    const root = await tempRoot()
    await preparedRoot(root)
    const changedTree = gitStub({ tree: OTHER })
    const treeResult = await publishPreparedRelease({
      root,
      git: changedTree.git,
      token: 'app-token',
      config: configAt(root, true),
      runId: 'run-1',
      now: NOW,
    })
    expect(treeResult.ok).toBe(false)
    expect(treeResult.reason).toContain('validated tree')
    expect(pushCalls(changedTree.calls)).toEqual([])
  })

  it('refuses publication when the checkout lock is lost before push', async () => {
    const root = await tempRoot()
    await preparedRoot(root)
    const { git, calls: gitCalls } = gitStub()
    let released = false
    const lockAware: CommandRunner = {
      async run(command, args, options) {
        if (
          !released &&
          command === 'git' &&
          args[0] === 'ls-remote' &&
          args[2] === 'refs/heads/main'
        ) {
          const held = await readCheckoutLock(root)
          if (held !== undefined) {
            await releaseCheckoutLock(root, held.runId, held.job, held.attempt)
            released = true
          }
        }
        return git.run(command, args, options)
      },
    }
    const result = await publishPreparedRelease({
      root,
      git: lockAware,
      token: 'app-token',
      config: configAt(root, true),
      runId: 'run-1',
      now: NOW,
    })
    expect(released).toBe(true)
    expect(result.ok).toBe(false)
    expect(result.reason).toMatch(/checkout lock/u)
    expect(pushCalls(gitCalls)).toEqual([])
  })

  it('refuses when remote main advanced past the planned head and requires a new plan', async () => {
    const root = await tempRoot()
    await preparedRoot(root)
    const { git, calls } = gitStub({ head: OTHER })
    const result = await publishPreparedRelease({
      root,
      git,
      token: 'app-token',
      config: configAt(root, true),
      runId: 'run-1',
      now: NOW,
    })
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('a new plan is required')
    expect(pushCalls(calls)).toEqual([])
    const state = await readReleaseState(root)
    expect(state?.phase).toBe('failed')
    expect(state?.lastErrorStage).toBe('preflight')
  })

  it('refuses when the expected release tag already exists', async () => {
    const root = await tempRoot()
    await preparedRoot(root)
    const { git, calls } = gitStub({ tag: COMMIT })
    const result = await publishPreparedRelease({
      root,
      git,
      token: 'app-token',
      config: configAt(root, true),
      runId: 'run-1',
      now: NOW,
    })
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('already exists')
    expect(pushCalls(calls)).toEqual([])
  })

  it('rechecks the enabled flag immediately before push and reverts pending intent', async () => {
    const root = await tempRoot()
    await preparedRoot(root)
    let calls = 0
    const readConfig = () => {
      calls += 1
      return configAt(root, calls < 4)
    }
    const { git, calls: gitCalls } = gitStub()
    const result = await publishPreparedRelease({
      root,
      git,
      token: 'app-token',
      readConfig,
      runId: 'run-1',
      now: NOW,
    })
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('disabled immediately before push')
    expect(pushCalls(gitCalls)).toEqual([])
    expect((await readReleaseState(root))?.phase).toBe('prepared')
  })

  it('rechecks the authorized caller task when another release task stays enabled', async () => {
    for (const caller of ['release', 'extra-release'] as const) {
      const root = await tempRoot()
      await preparedRoot(root)
      const both = releasePairConfig(root)
      const callerDisabled = releasePairConfig(root, caller)
      let reads = 0
      const readConfig = () => {
        reads += 1
        return reads < 4 ? both : callerDisabled
      }
      const { git, calls } = gitStub({ push: ok() })
      const result = await publishPreparedRelease({
        root,
        git,
        token: 'app-token',
        readConfig,
        jobId: caller,
        runId: 'run-1',
        now: NOW,
      })
      expect(result.ok).toBe(false)
      expect(result.reason).toContain('disabled immediately before push')
      expect(pushCalls(calls)).toEqual([])
      expect((await readReleaseState(root))?.phase).toBe('prepared')
    }
    const root = await tempRoot()
    await preparedRoot(root)
    const both = releasePairConfig(root)
    const otherDisabled = releasePairConfig(root, 'extra-release')
    let reads = 0
    const readConfig = () => {
      reads += 1
      return reads < 4 ? both : otherDisabled
    }
    const { git, calls } = gitStub({ push: ok() })
    const result = await publishPreparedRelease({
      root,
      git,
      token: 'app-token',
      readConfig,
      runId: 'run-1',
      now: NOW,
    })
    expect(result).toMatchObject({ ok: true, accepted: true, phase: 'ci_pending' })
    expect(pushCalls(calls)).toHaveLength(1)
  })

  it('keeps push_pending and refuses a blind retry after a lost response, then reconciles acceptance', async () => {
    const root = await tempRoot()
    await preparedRoot(root)
    const lost = gitStub({
      push: { exitCode: 1, stdout: '', stderr: 'network reset', timedOut: true },
      remoteAfterPush: COMMIT,
    })
    const retried = await publishPreparedRelease({
      root,
      git: lost.git,
      token: 'app-token',
      config: configAt(root, true),
      runId: 'run-1',
      now: NOW,
    })
    expect(retried).toMatchObject({ ok: true, accepted: true, phase: 'ci_pending' })
    expect(pushCalls(lost.calls)).toHaveLength(1)
    await preparedRoot(root)
    const undecided = gitStub({
      push: { exitCode: 1, stdout: '', stderr: 'network reset', timedOut: true },
      remoteAfterPush: HEAD,
      lsRemoteFailAfterPush: true,
    })
    const pending = await publishPreparedRelease({
      root,
      git: undecided.git,
      token: 'app-token',
      config: configAt(root, true),
      runId: 'run-1',
      now: NOW,
    })
    expect(pending).toMatchObject({ ok: false, pending: true, phase: 'push_pending' })
    expect((await readReleaseState(root))?.phase).toBe('push_pending')
    expect(pushCalls(undecided.calls)).toHaveLength(1)
  })

  it('rejects a concurrent push that advanced remote main during negotiation', async () => {
    const root = await tempRoot()
    await preparedRoot(root)
    const { git, calls } = gitStub({
      push: { exitCode: 1, stdout: '', stderr: 'non-fast-forward' },
      remoteAfterPush: OTHER,
    })
    const result = await publishPreparedRelease({
      root,
      git,
      token: 'app-token',
      config: configAt(root, true),
      runId: 'run-1',
      now: NOW,
    })
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('remote main advanced')
    expect(pushCalls(calls)).toHaveLength(1)
    expect((await readReleaseState(root))?.phase).toBe('failed')
  })

  it('recovers an accepted commit after a lost response without a second push', async () => {
    const root = await tempRoot()
    await preparedRoot(root)
    await updateReleaseState(root, (current) =>
      current === undefined ? undefined : { ...current, phase: 'push_pending' },
    )
    const { git, calls } = gitStub({ head: COMMIT })
    const result = await publishPreparedRelease({
      root,
      git,
      token: 'app-token',
      config: configAt(root, true),
      runId: 'run-1',
      now: NOW,
    })
    expect(result).toMatchObject({ ok: true, accepted: true, phase: 'ci_pending', commit: COMMIT })
    expect(pushCalls(calls)).toEqual([])
    expect((await readReleaseState(root))?.phase).toBe('ci_pending')
  })

  it('refuses a push destination that differs from the prepared release repository', async () => {
    const root = await tempRoot()
    await preparedRoot(root)
    const { git, calls } = gitStub({ url: 'https://github.com/owner/other-repo.git' })
    const result = await publishPreparedRelease({
      root,
      git,
      token: 'app-token',
      config: configAt(root, true),
      runId: 'run-1',
      now: NOW,
    })
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('does not match the prepared release repository')
    expect(pushCalls(calls)).toEqual([])
  })

  it('blocks an existing GitHub Release and an uncertain Release lookup before push', async () => {
    for (const response of [
      ok(
        JSON.stringify([
          [
            {
              tag_name: 'v1.2.4',
              draft: false,
              prerelease: false,
              published_at: '2026-12-13T00:00:00Z',
            },
          ],
        ]),
      ),
      failed('HTTP 503 service unavailable'),
    ]) {
      const root = await tempRoot()
      await preparedRoot(root)
      const { git, calls } = gitStub({ push: ok() })
      const result = await publishPreparedRelease({
        root,
        git,
        gh: { run: () => Promise.resolve(response) },
        token: 'app-token',
        config: configAt(root, true),
        runId: 'run-1',
        now: NOW,
      })
      expect(result.ok).toBe(false)
      expect(pushCalls(calls)).toEqual([])
    }
  })

  it('publishes when another version is released and the complete target Release list confirms absence', async () => {
    const root = await tempRoot()
    await preparedRoot(root)
    const { git, calls } = gitStub({ push: ok() })
    const ghCalls: string[][] = []
    const gh: CommandRunner = {
      run(_command, args) {
        ghCalls.push([...args])
        const endpoint = args.at(-1) ?? ''
        if (args[0] === 'api' && endpoint.includes('/releases')) {
          return Promise.resolve(
            ok(
              JSON.stringify([
                [
                  {
                    tag_name: 'v1.2.3',
                    draft: false,
                    prerelease: false,
                    published_at: '2026-12-01T00:00:00Z',
                  },
                  {
                    tag_name: 'v1.3.0',
                    draft: true,
                    prerelease: false,
                    published_at: '2026-12-13T00:00:00Z',
                  },
                ],
              ]),
            ),
          )
        }
        if (args[0] === 'api' && endpoint.includes('/pulls?')) {
          return Promise.resolve(ok(JSON.stringify([[]])))
        }
        return Promise.resolve(failed(`unexpected gh ${args.join(' ')}`))
      },
    }
    const result = await publishPreparedRelease({
      root,
      git,
      gh,
      token: 'app-token',
      config: configAt(root, true),
      runId: 'run-1',
      now: NOW,
    })
    expect(result).toMatchObject({ ok: true, accepted: true, phase: 'ci_pending', commit: COMMIT })
    expect(ghCalls).toEqual([
      ['api', '--paginate', '--slurp', 'repos/owner/repo/releases?per_page=100'],
      ['api', '--paginate', '--slurp', 'repos/{owner}/{repo}/pulls?state=open&per_page=100'],
    ])
    expect(pushCalls(calls)).toHaveLength(1)
  })

  it('defers publication without pushing when a competing release pull request is open', async () => {
    const root = await tempRoot()
    await preparedRoot(root)
    const { git, calls } = gitStub({ push: ok() })
    const ghCalls: Array<{
      readonly args: readonly string[]
      readonly cwd?: string
      readonly env?: NodeJS.ProcessEnv
    }> = []
    const gh: CommandRunner = {
      run(_command, args, options) {
        ghCalls.push({
          args: [...args],
          ...(options?.cwd === undefined ? {} : { cwd: options.cwd }),
          ...(options?.env === undefined ? {} : { env: options.env }),
        })
        const endpoint = args.at(-1) ?? ''
        if (args[0] === 'api' && endpoint.includes('/releases')) {
          return Promise.resolve(
            ok(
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
            ),
          )
        }
        if (args[0] === 'api' && endpoint.includes('/pulls?')) {
          return Promise.resolve(
            ok(
              JSON.stringify([
                [
                  {
                    number: 51,
                    title: 'implementation',
                    head: { ref: 'automation/impl/other' },
                    base: { ref: 'main' },
                  },
                  {
                    number: 52,
                    title: 'release 1.2.4',
                    head: { ref: 'automation/release/1.2.4' },
                    base: { ref: 'main' },
                  },
                ],
              ]),
            ),
          )
        }
        return Promise.resolve(failed(`unexpected gh ${args.join(' ')}`))
      },
    }
    const result = await publishPreparedRelease({
      root,
      git,
      gh,
      token: 'app-token',
      config: configAt(root, true),
      runId: 'run-1',
      now: NOW,
    })
    expect(result).toMatchObject({ ok: false, deferred: true, phase: 'prepared', commit: COMMIT })
    expect(result.reason).toContain('#52')
    expect(result.reason).toContain('defers publication')
    expect(pushCalls(calls)).toEqual([])
    const state = await readReleaseState(root)
    expect(state?.phase).toBe('prepared')
    expect(state?.timestamps.pushedAt).toBeUndefined()
    expect(await readCheckoutLock(root)).toBeUndefined()
    const pullsCall = ghCalls.find((call) => (call.args.at(-1) ?? '').includes('/pulls?'))
    expect(pullsCall?.args).toEqual([
      'api',
      '--paginate',
      '--slurp',
      'repos/{owner}/{repo}/pulls?state=open&per_page=100',
    ])
    expect(pullsCall?.cwd).toBe(root)
    expect(pullsCall?.env?.GH_TOKEN).toBe('app-token')
    expect(pullsCall?.env?.GITHUB_TOKEN).toBe('app-token')
  })

  it('defers a push_pending retry when a competing release pull request is open', async () => {
    const root = await tempRoot()
    await preparedRoot(root)
    await updateReleaseState(root, (current) =>
      current === undefined ? undefined : { ...current, phase: 'push_pending' },
    )
    const { git, calls } = gitStub({ push: ok() })
    const gh: CommandRunner = {
      run(_command, args) {
        const endpoint = args.at(-1) ?? ''
        if (args[0] === 'api' && endpoint.includes('/releases')) {
          return Promise.resolve(ok(JSON.stringify([[]])))
        }
        if (args[0] === 'api' && endpoint.includes('/pulls?')) {
          return Promise.resolve(
            ok(
              JSON.stringify([
                [
                  {
                    number: 52,
                    title: 'release 1.2.4',
                    head: { ref: 'automation/release/1.2.4' },
                    base: { ref: 'main' },
                  },
                ],
              ]),
            ),
          )
        }
        return Promise.resolve(failed(`unexpected gh ${args.join(' ')}`))
      },
    }
    const result = await publishPreparedRelease({
      root,
      git,
      gh,
      token: 'app-token',
      config: configAt(root, true),
      runId: 'run-1',
      now: NOW,
    })
    expect(result).toMatchObject({
      ok: false,
      deferred: true,
      phase: 'push_pending',
      commit: COMMIT,
    })
    expect(result.reason).toContain('#52')
    expect(pushCalls(calls)).toEqual([])
    expect((await readReleaseState(root))?.phase).toBe('push_pending')
  })

  it('fails closed without pushing when open release pull requests cannot be confirmed', async () => {
    const cases: readonly CommandResult[] = [
      failed('HTTP 503 service unavailable'),
      { exitCode: 1, stdout: '', stderr: 'host not found', timedOut: true },
      ok('not json'),
      ok(JSON.stringify({ message: 'unexpected object' })),
      ok(JSON.stringify([[{ number: 52 }]])),
    ]
    for (const response of cases) {
      const root = await tempRoot()
      await preparedRoot(root)
      const { git, calls } = gitStub({ push: ok() })
      const gh: CommandRunner = {
        run(_command, args) {
          const endpoint = args.at(-1) ?? ''
          if (args[0] === 'api' && endpoint.includes('/releases')) {
            return Promise.resolve(ok(JSON.stringify([[]])))
          }
          if (args[0] === 'api' && endpoint.includes('/pulls?')) {
            return Promise.resolve(response)
          }
          return Promise.resolve(failed(`unexpected gh ${args.join(' ')}`))
        },
      }
      const result = await publishPreparedRelease({
        root,
        git,
        gh,
        token: 'app-token',
        config: configAt(root, true),
        runId: 'run-1',
        now: NOW,
      })
      expect(result.ok).toBe(false)
      expect(result.deferred).toBeUndefined()
      expect(result.phase).toBe('prepared')
      expect(result.reason).toContain('open release pull requests could not be confirmed')
      expect(pushCalls(calls)).toEqual([])
      const state = await readReleaseState(root)
      expect(state?.phase).toBe('prepared')
      expect(state?.timestamps.pushedAt).toBeUndefined()
      expect(await readCheckoutLock(root)).toBeUndefined()
    }
  })

  it('blocks an existing draft of the target GitHub Release without pushing', async () => {
    const root = await tempRoot()
    await preparedRoot(root)
    const { git, calls } = gitStub({ push: ok() })
    const result = await publishPreparedRelease({
      root,
      git,
      gh: {
        run: () =>
          Promise.resolve(
            ok(
              JSON.stringify([
                [
                  {
                    tag_name: 'v1.2.3',
                    draft: false,
                    prerelease: false,
                    published_at: '2026-12-01T00:00:00Z',
                  },
                ],
                [
                  {
                    tag_name: 'v1.2.4',
                    draft: true,
                    prerelease: false,
                    published_at: null,
                  },
                ],
              ]),
            ),
          ),
      },
      token: 'app-token',
      config: configAt(root, true),
      runId: 'run-1',
      now: NOW,
    })
    expect(result).toMatchObject({ ok: false, phase: 'prepared' })
    expect(result.reason).toContain('draft')
    expect(pushCalls(calls)).toEqual([])
    const state = await readReleaseState(root)
    expect(state?.phase).toBe('prepared')
    expect(state?.timestamps.pushedAt).toBeUndefined()
  })

  it('never treats the ambiguous CLI "release not found" result as proof the target Release is absent', async () => {
    const root = await tempRoot()
    await preparedRoot(root)
    const { git, calls } = gitStub({ push: ok() })
    const ghCalls: string[][] = []
    const result = await publishPreparedRelease({
      root,
      git,
      gh: {
        run(_command, args) {
          ghCalls.push([...args])
          return Promise.resolve(failed('release not found'))
        },
      },
      token: 'app-token',
      config: configAt(root, true),
      runId: 'run-1',
      now: NOW,
    })
    expect(ghCalls).not.toContainEqual([
      'release',
      'view',
      'v1.2.4',
      '--json',
      'tagName,url,isDraft',
    ])
    expect(result).toMatchObject({ ok: false, phase: 'prepared' })
    expect(result.reason).toContain('could not be ruled out')
    expect(pushCalls(calls)).toEqual([])
    const state = await readReleaseState(root)
    expect(state?.phase).toBe('prepared')
    expect(state?.timestamps.pushedAt).toBeUndefined()
  })

  it('blocks uncertain, timed-out, ambiguous, and malformed Release responses without pushing', async () => {
    const cases: ReadonlyArray<{ readonly label: string; readonly response: CommandResult }> = [
      {
        label: 'repository access error',
        response: failed('HTTP 404: Not Found (https://api.github.com/repos/owner/repo)'),
      },
      {
        label: 'timeout',
        response: { exitCode: 1, stdout: '', stderr: 'host not found', timedOut: true },
      },
      {
        label: 'timeout with missing wording',
        response: { exitCode: 1, stdout: '', stderr: 'release not found', timedOut: true },
      },
      { label: 'DNS error', response: failed('host not found') },
      { label: 'ambiguous missing wording', response: failed('not found') },
      { label: 'ambiguous release-not-found wording', response: failed('release not found') },
      { label: 'service unavailable', response: failed('HTTP 503 service unavailable') },
      { label: 'unreadable success', response: ok('not json') },
      {
        label: 'non-list response',
        response: ok(JSON.stringify({ tag_name: 'v1.2.3', draft: false })),
      },
      {
        label: 'malformed release entry without a draft flag',
        response: ok(JSON.stringify([[{ tag_name: 'v1.2.4' }]])),
      },
      {
        label: 'empty paginated response with no pages',
        response: ok('[]'),
      },
      {
        label: 'release entry with an empty tag name',
        response: ok(
          JSON.stringify([[{ tag_name: '', draft: true, prerelease: false, published_at: null }]]),
        ),
      },
      {
        label: 'release page mixing array pages and a standalone object',
        response: ok(
          JSON.stringify([
            [
              {
                tag_name: 'v1.2.3',
                draft: false,
                prerelease: false,
                published_at: '2026-12-01T00:00:00Z',
              },
            ],
            { tag_name: 'v1.2.3', draft: false, prerelease: false, published_at: null },
          ]),
        ),
      },
      {
        label: 'non-array page among release pages',
        response: ok(JSON.stringify([[], null])),
      },
      {
        label: 'malformed release entry with a non-string tag name',
        response: ok(
          JSON.stringify([[{ tag_name: 42, draft: true, prerelease: false, published_at: null }]]),
        ),
      },
      {
        label: 'existing published target Release',
        response: ok(
          JSON.stringify([
            [
              {
                tag_name: 'v1.2.4',
                draft: false,
                prerelease: false,
                published_at: '2026-12-13T00:00:00Z',
              },
            ],
          ]),
        ),
      },
    ]
    for (const { label, response } of cases) {
      const root = await tempRoot()
      await preparedRoot(root)
      const { git, calls } = gitStub({ push: ok() })
      const result = await publishPreparedRelease({
        root,
        git,
        gh: { run: () => Promise.resolve(response) },
        token: 'app-token',
        config: configAt(root, true),
        runId: 'run-1',
        now: NOW,
      })
      expect(result.ok, label).toBe(false)
      expect(result.phase, label).toBe('prepared')
      expect(pushCalls(calls), label).toEqual([])
      const state = await readReleaseState(root)
      expect(state?.phase, label).toBe('prepared')
      expect(state?.timestamps.pushedAt, label).toBeUndefined()
      expect(await readCheckoutLock(root), label).toBeUndefined()
    }
  })

  it.each([
    ['trailing space', 'v1.2.4 '],
    ['leading space', ' v1.2.4'],
    ['control character', 'v1.2.4\u0000'],
    ['consecutive dots', 'v1.2.4..next'],
    ['dot-lock component', 'v1.2.4.lock'],
    ['trailing dot', 'v1.2.4.'],
    ['forbidden ref character', 'v1.2.4~1'],
    ['multiple slashes', 'v1.2.4//next'],
  ])(
    'blocks an invalid tag name in the Releases list (%s) without pushing',
    async (_label, tagName) => {
      const root = await tempRoot()
      await preparedRoot(root)
      const before = await readReleaseState(root)
      const { git, calls } = gitStub({ push: ok() })
      const releases = JSON.stringify([
        [
          {
            tag_name: 'v1.2.3',
            draft: false,
            prerelease: false,
            published_at: '2026-12-01T00:00:00Z',
          },
          {
            tag_name: tagName,
            draft: true,
            prerelease: false,
            published_at: null,
          },
        ],
      ])
      const result = await publishPreparedRelease({
        root,
        git,
        gh: {
          run: (_command, args) =>
            Promise.resolve(
              args.at(-1)?.includes('/pulls?') === true ? ok(JSON.stringify([[]])) : ok(releases),
            ),
        },
        token: 'app-token',
        config: configAt(root, true),
        runId: 'run-1',
        now: NOW,
      })
      expect(result).toMatchObject({ ok: false, phase: 'prepared' })
      expect(result.reason).toContain('could not be ruled out')
      expect(pushCalls(calls)).toEqual([])
      expect(await readReleaseState(root)).toEqual(before)
      expect(await readCheckoutLock(root)).toBeUndefined()
    },
  )

  it.each([
    ['unparseable', 'not-a-date'],
    ['empty', ''],
    ['impossible date', '2026-02-30T00:00:00Z'],
  ])(
    'blocks a Release list with an invalid published_at (%s) without pushing',
    async (_label, publishedAt) => {
      const root = await tempRoot()
      await preparedRoot(root)
      const before = await readReleaseState(root)
      const { git, calls } = gitStub({ push: ok() })
      const releases = JSON.stringify([
        [
          {
            tag_name: 'v1.2.3',
            draft: false,
            prerelease: false,
            published_at: publishedAt,
          },
        ],
      ])
      const result = await publishPreparedRelease({
        root,
        git,
        gh: {
          run: (_command, args) =>
            Promise.resolve(
              args.at(-1)?.includes('/pulls?') === true ? ok(JSON.stringify([[]])) : ok(releases),
            ),
        },
        token: 'app-token',
        config: configAt(root, true),
        runId: 'run-1',
        now: NOW,
      })
      expect(result).toMatchObject({ ok: false, phase: 'prepared' })
      expect(result.reason).toContain('could not be ruled out')
      expect(pushCalls(calls)).toEqual([])
      expect(await readReleaseState(root)).toEqual(before)
      expect(await readCheckoutLock(root)).toBeUndefined()
    },
  )

  it('fetches remote ancestry before confirming a push to a descendant commit', async () => {
    const root = await tempRoot()
    await preparedRoot(root)
    const descendant = 'f7'.repeat(20)
    const accepted = gitStub({
      remoteAfterPush: descendant,
      ancestorResult: { exitCode: 0, stdout: '', stderr: '' },
    })
    const result = await publishPreparedRelease({
      root,
      git: accepted.git,
      token: 'app-token',
      config: configAt(root, true),
      runId: 'run-1',
      now: NOW,
    })
    expect(result).toMatchObject({ ok: true, accepted: true, phase: 'ci_pending' })
    expect(accepted.calls.some((call) => call.args[0] === 'fetch')).toBe(true)
  })

  it('keeps push_pending when remote ancestry cannot be read and preserves concurrent monitor fields', async () => {
    const root = await tempRoot()
    await preparedRoot(root)
    const descendant = 'f8'.repeat(20)
    const ambiguous = gitStub({
      remoteAfterPush: descendant,
      ancestorResult: { exitCode: 128, stdout: '', stderr: 'bad object' },
    })
    const unresolved = await publishPreparedRelease({
      root,
      git: ambiguous.git,
      token: 'app-token',
      config: configAt(root, true),
      runId: 'run-1',
      now: NOW,
    })
    expect(unresolved).toMatchObject({ ok: false, pending: true, phase: 'push_pending' })
    expect((await readReleaseState(root))?.phase).toBe('push_pending')
    expect(ambiguous.calls.some((call) => call.args[0] === 'fetch')).toBe(true)

    const concurrentRoot = await tempRoot()
    await preparedRoot(concurrentRoot)
    const base = gitStub({ push: ok() })
    const concurrent: CommandRunner = {
      async run(command, args, options) {
        if (args[0] === '-c' && args[2] === 'push') {
          await updateReleaseState(concurrentRoot, (current) =>
            current === undefined
              ? undefined
              : {
                  ...current,
                  phase: 'failed',
                  workflowRun: { id: 42, status: 'completed', conclusion: 'failure' },
                  escalation: { marker: 'marker', issue: 99, pending: false },
                  lastErrorStage: 'ci',
                  lastError: 'workflow failed',
                },
          )
        }
        return base.git.run(command, args, options)
      },
    }
    const published = await publishPreparedRelease({
      root: concurrentRoot,
      git: concurrent,
      token: 'app-token',
      config: configAt(concurrentRoot, true),
      runId: 'run-1',
      now: NOW,
    })
    expect(published.ok).toBe(true)
    const state = await readReleaseState(concurrentRoot)
    expect(state).toMatchObject({
      phase: 'failed',
      workflowRun: { id: 42, conclusion: 'failure' },
      escalation: { marker: 'marker', issue: 99 },
      lastErrorStage: 'ci',
    })
  })

  it('redacts authorization values from push failures in state, report, and returned reason', async () => {
    const secret = 'synthetic-basic-secret'
    const structured = JSON.stringify({
      error: 'push refused',
      headers: { Authorization: ` Basic ${secret}` },
    })
    const arrayStructured = JSON.stringify({
      error: 'push refused',
      headers: { Authorization: [`Basic ${secret}`] },
    })
    for (const stderr of [
      structured,
      JSON.stringify({ stderr: structured }),
      arrayStructured,
      JSON.stringify({ stderr: arrayStructured }),
    ]) {
      const root = await tempRoot()
      await preparedRoot(root)
      const { git } = gitStub({ push: failed(stderr) })
      const result = await publishPreparedRelease({
        root,
        git,
        token: 'app-token',
        config: configAt(root, true),
        runId: 'run-1',
        now: NOW,
      })
      expect(result).toMatchObject({ ok: false, phase: 'failed' })
      expect(result.reason).not.toContain(secret)
      expect(result.reason).toContain('push refused')
      expect(result.reason).toContain('[REDACTED]')
      const state = await readFile(releaseStateFile(root), 'utf8')
      const report = await readFile(releaseReportFile(root, 'run-1-publish'), 'utf8')
      expect(state).not.toContain(secret)
      expect(report).not.toContain(secret)
      expect(state).toContain('push refused')
      expect(report).toContain('push refused')
      expect(state).toContain('[REDACTED]')
      expect(report).toContain('[REDACTED]')
    }
  })

  it('redacts structured headers with extra fields from push failure state and report', async () => {
    const secret = 'DUMMY_SENTINEL_123'
    const structured = JSON.stringify({
      error: 'push refused',
      headers: [{ name: 'Authorization', sensitive: true, value: ` Basic ${secret}` }],
    })
    const reescaped = JSON.stringify({ stderr: structured })
    for (const stderr of [structured, reescaped]) {
      const root = await tempRoot()
      await preparedRoot(root)
      const { git } = gitStub({ push: failed(stderr) })
      const result = await publishPreparedRelease({
        root,
        git,
        token: 'app-token',
        config: configAt(root, true),
        runId: 'run-1',
        now: NOW,
      })
      expect(result).toMatchObject({ ok: false, phase: 'failed' })
      expect(result.reason).not.toContain(secret)
      expect(result.reason).toContain('push refused')
      expect(result.reason).toContain('[REDACTED]')
      const state = await readFile(releaseStateFile(root), 'utf8')
      const report = await readFile(releaseReportFile(root, 'run-1-publish'), 'utf8')
      for (const document of [state, report]) {
        expect(document).not.toContain(secret)
        expect(document).toContain('push refused')
        expect(document).toContain('[REDACTED]')
        expect(document).toContain('Authorization')
        expect(document).toContain('sensitive')
      }
    }
  })

  it('redacts authorization values from remote check errors returned to the publisher', async () => {
    const secret = 'synthetic-basic-secret'
    const structured = JSON.stringify({
      error: 'remote unreachable',
      headers: { Authorization: ` Basic ${secret}` },
    })
    const root = await tempRoot()
    await preparedRoot(root)
    const base = gitStub()
    const remoteFails: CommandRunner = {
      async run(command, args, options) {
        if (args[0] === 'ls-remote') return failed(structured)
        return base.git.run(command, args, options)
      },
    }
    const result = await publishPreparedRelease({
      root,
      git: remoteFails,
      token: 'app-token',
      config: configAt(root, true),
      runId: 'run-1',
      now: NOW,
    })
    expect(result).toMatchObject({ ok: false, phase: 'prepared' })
    expect(result.reason).not.toContain(secret)
    expect(result.reason).toContain('remote main could not be read')
    expect(result.reason).toContain('remote unreachable')
    expect(result.reason).toContain('[REDACTED]')

    for (const mode of ['fetch', 'ancestor'] as const) {
      const reconcileRoot = await tempRoot()
      await preparedRoot(reconcileRoot)
      const descendant = 'f9'.repeat(20)
      const stub = gitStub({
        push: ok(),
        remoteAfterPush: descendant,
        ...(mode === 'fetch'
          ? {}
          : { ancestorResult: { exitCode: 128, stdout: '', stderr: structured } }),
      })
      const git: CommandRunner = {
        async run(command, args, options) {
          if (mode === 'fetch' && args[0] === 'fetch') return failed(structured)
          return stub.git.run(command, args, options)
        },
      }
      const unresolved = await publishPreparedRelease({
        root: reconcileRoot,
        git,
        token: 'app-token',
        config: configAt(reconcileRoot, true),
        runId: 'run-1',
        now: NOW,
      })
      expect(unresolved).toMatchObject({ ok: false, pending: true, phase: 'push_pending' })
      expect(unresolved.reason).not.toContain(secret)
      expect(unresolved.reason).toContain('could not be confirmed')
      expect(unresolved.reason).toContain('remote unreachable')
      expect(unresolved.reason).toContain('[REDACTED]')
    }
  })

  it('does not carry a cancelled pre-push timestamp into the next CI observation', async () => {
    const root = await tempRoot()
    await preparedRoot(root)
    const firstAt = Date.parse('2026-12-14T08:15:00.000Z')
    const secondAt = Date.parse('2026-12-14T11:15:00.000Z')
    let reads = 0
    const readConfig = () => {
      reads += 1
      return configAt(root, reads < 4)
    }
    const cancelled = gitStub()
    const refused = await publishPreparedRelease({
      root,
      git: cancelled.git,
      token: 'app-token',
      readConfig,
      runId: 'run-1',
      now: firstAt,
    })
    expect(refused).toMatchObject({ ok: false, phase: 'prepared' })
    expect(pushCalls(cancelled.calls)).toEqual([])
    expect((await readReleaseState(root))?.timestamps.pushedAt).toBeUndefined()
    const next = gitStub({ push: ok() })
    const published = await publishPreparedRelease({
      root,
      git: next.git,
      token: 'app-token',
      config: configAt(root, true),
      runId: 'run-1',
      now: secondAt,
    })
    expect(published).toMatchObject({ ok: true, accepted: true, phase: 'ci_pending' })
    const state = await readReleaseState(root)
    expect(state?.timestamps.pushedAt).toBe(new Date(secondAt).toISOString())
    const decision = state === undefined ? undefined : releaseMonitorDecision(state, secondAt + 1)
    expect(decision?.decision).toBe('observe')
  })

  it('restores a previous push attempt timestamp when publication is cancelled before push', async () => {
    const root = await tempRoot()
    await preparedRoot(root)
    const earlier = new Date(NOW - 60_000).toISOString()
    await updateReleaseState(root, (current) =>
      current === undefined
        ? undefined
        : { ...current, timestamps: { ...current.timestamps, pushedAt: earlier } },
    )
    let reads = 0
    const readConfig = () => {
      reads += 1
      return configAt(root, reads < 4)
    }
    const { git, calls } = gitStub()
    const result = await publishPreparedRelease({
      root,
      git,
      token: 'app-token',
      readConfig,
      runId: 'run-1',
      now: NOW,
    })
    expect(result).toMatchObject({ ok: false, phase: 'prepared' })
    expect(pushCalls(calls)).toEqual([])
    const state = await readReleaseState(root)
    expect(state?.phase).toBe('prepared')
    expect(state?.timestamps.pushedAt).toBe(earlier)
  })

  it('starts a fresh pending clock after a proven unaccepted push and a cancelled retry', async () => {
    const root = await tempRoot()
    await preparedRoot(root)
    const firstAt = NOW
    const retryAt = NOW + 2 * 60 * 60 * 1000
    const thirdAt = NOW + 3 * 60 * 60 * 1000
    const timedOut = gitStub({
      push: { exitCode: 1, stdout: '', stderr: 'timed out', timedOut: true },
    })
    const first = await publishPreparedRelease({
      root,
      git: timedOut.git,
      token: 'app-token',
      config: configAt(root, true),
      runId: 'run-1',
      now: firstAt,
    })
    expect(first).toMatchObject({ ok: false, pending: true, phase: 'push_pending' })
    expect((await readReleaseState(root))?.timestamps.pushedAt).toBe(
      new Date(firstAt).toISOString(),
    )
    expect(pushCalls(timedOut.calls)).toHaveLength(1)
    let reads = 0
    const readConfig = () => {
      reads += 1
      return configAt(root, reads < 4)
    }
    const cancelled = gitStub()
    const retry = await publishPreparedRelease({
      root,
      git: cancelled.git,
      token: 'app-token',
      readConfig,
      runId: 'run-1',
      now: retryAt,
    })
    expect(retry).toMatchObject({ ok: false, phase: 'prepared' })
    expect(pushCalls(cancelled.calls)).toEqual([])
    expect((await readReleaseState(root))?.timestamps.pushedAt).toBe(
      new Date(firstAt).toISOString(),
    )
    const third = await publishPreparedRelease({
      root,
      git: gitStub({ push: ok() }).git,
      token: 'app-token',
      config: configAt(root, true),
      runId: 'run-1',
      now: thirdAt,
    })
    expect(third).toMatchObject({ ok: true, accepted: true, phase: 'ci_pending' })
    const state = await readReleaseState(root)
    expect(state?.timestamps.pushedAt).toBe(new Date(thirdAt).toISOString())
    const decision = state === undefined ? undefined : releaseMonitorDecision(state, thirdAt + 1)
    expect(decision?.decision).toBe('observe')
  })

  it('rejects a run id over 128 characters before changing prepared state and accepts 128', async () => {
    const root = await tempRoot()
    await preparedRoot(root)
    const { git, calls } = gitStub()
    const rejected = await publishPreparedRelease({
      root,
      git,
      token: 'app-token',
      config: configAt(root, true),
      runId: 'a'.repeat(129),
      now: NOW,
    })
    expect(rejected).toMatchObject({ ok: false })
    expect(rejected.ok ? '' : rejected.reason).toMatch(/128/u)
    expect(pushCalls(calls)).toEqual([])
    expect(await readReleaseState(root)).toMatchObject({ phase: 'prepared' })

    const maxRoot = await tempRoot()
    await preparedRoot(maxRoot)
    const max = 'a'.repeat(128)
    const accepted = gitStub({ push: ok() })
    const published = await publishPreparedRelease({
      root: maxRoot,
      git: accepted.git,
      token: 'app-token',
      config: configAt(maxRoot, true),
      runId: max,
      now: NOW,
    })
    expect(published).toMatchObject({ ok: true, accepted: true, phase: 'ci_pending' })
    expect(pushCalls(accepted.calls)).toHaveLength(1)
    expect(await readReleaseState(maxRoot)).toMatchObject({ phase: 'ci_pending' })
    expect(await readFile(releaseReportFile(maxRoot, `${max}-publish`), 'utf8')).toContain(
      'ci_pending',
    )
  })
})
