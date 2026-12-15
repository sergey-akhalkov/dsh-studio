import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { CommandResult, CommandRunner } from '../src/host/command.ts'
import { parseBacklogConfig } from '../src/host/config.ts'
import {
  initialReleaseState,
  readReleaseState,
  updateReleaseState,
} from '../src/host/release-state.ts'
import { buildReleaseTool } from '../src/host/release-tool.ts'
import { writeTaskBinding } from '../src/host/state.ts'

const NOW = Date.parse('2026-12-14T06:15:00.000Z')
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

async function tempRoot(bound = true): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'backlog-release-tool-'))
  cleanups.push(async () => {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  })
  if (bound) await writeTaskBinding(root, { checkout: root, jobs: { release: 'task-1' } })
  return root
}

function ok(stdout = ''): CommandResult {
  return { exitCode: 0, stdout, stderr: '' }
}

function failed(stderr = 'missing'): CommandResult {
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

function planStub(extra?: {
  readonly releaseView?: () => CommandResult
  readonly runList?: () => CommandResult
  readonly issueView?: (issue: number) => CommandResult
}): Stub {
  return new Stub((command, args) => {
    if (command === process.execPath) {
      return ok(JSON.stringify({ from: 'v1.2.3', to: HEAD, changes: [], issues: [] }))
    }
    if (command === 'gh') {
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
      if (args[0] === 'release' && args[1] === 'view') {
        return extra?.releaseView?.() ?? failed('not found')
      }
      if (args[0] === 'pr' && args[1] === 'list') return ok('[]')
      if (args[0] === 'issue' && args[1] === 'list') return ok('[]')
      if (args[0] === 'issue' && args[1] === 'view') {
        return extra?.issueView?.(Number(args[2])) ?? failed('missing')
      }
      if (args[0] === 'run' && args[1] === 'list') {
        return extra?.runList?.() ?? ok('[]')
      }
      if (args[0] === 'repo' && args[1] === 'view') {
        return ok(JSON.stringify({ nameWithOwner: 'owner/repo' }))
      }
      return failed(`unexpected gh ${args.join(' ')}`)
    }
    if (command !== 'git') return failed(`unexpected ${command}`)
    if (args[0] === 'fetch') return ok()
    if (args[0] === 'rev-parse' && args[1] === 'origin/main') return ok(`${HEAD}\n`)
    if (args[0] === 'rev-parse' && args[1] === '--verify') {
      const ref = args.find((entry) => entry.startsWith('refs/tags/')) ?? ''
      if (ref.startsWith('refs/tags/v1.2.3')) return ok(`${BASE}\n`)
      return failed('missing')
    }
    if (args[0] === 'rev-parse' && (args[1] ?? '').startsWith('refs/tags/')) {
      return ok(`${BASE}\n`)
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
    if (args[0] === 'log') return ok('')
    if (args[0] === 'diff') return ok('docs/releasing.md\n')
    if (args[0] === 'ls-tree') return ok('')
    if (args[0] === 'tag') return ok('v1.2.3\n')
    return failed(`unexpected git ${args.join(' ')}`)
  })
}

function toolFor(
  root: string,
  stub: Stub,
  config: ReturnType<typeof parseBacklogConfig>,
  tokenCalls = { count: 0 },
) {
  return buildReleaseTool({
    resolveRoot: () => root,
    gh: stub,
    git: stub,
    runner: stub,
    token: () => {
      tokenCalls.count += 1
      return Promise.resolve('app-token')
    },
    readConfig: () => config,
    reviews: () => ({ live: () => Promise.resolve([]) }),
    now: () => NOW,
  })
}

const EXEC = { signal: undefined } as never

describe('backlog_release Host tool', () => {
  it('registers exactly plan, prepare, publish, and status and rejects unknown actions', async () => {
    const root = await tempRoot()
    const stub = planStub()
    const tool = toolFor(root, stub, parseBacklogConfig(undefined, root))
    expect(tool.name).toBe('backlog_release')
    const parameters = tool.parameters as { action: { enum: string[] } }
    expect(parameters.action.enum).toEqual(['plan', 'prepare', 'publish', 'status'])
    await expect(tool.execute({ action: 'release' }, EXEC)).rejects.toThrow(
      /action must be plan, prepare, publish, or status/u,
    )
  })

  it('keeps read-only planning available while the release job is disabled and writes nothing', async () => {
    const root = await tempRoot()
    const stub = planStub()
    const config = parseBacklogConfig(undefined, root)
    expect(config.jobs.find((job) => job.kind === 'release')?.enabled).toBe(false)
    const tool = toolFor(root, stub, config)
    const result = (await tool.execute({ action: 'plan' }, EXEC)) as {
      enabled: boolean
      plan: {
        decision: string
        bump?: string
        version?: string
        issues: number[]
        blockers: string[]
      }
    }
    expect(result.enabled).toBe(false)
    expect(result.plan).toMatchObject({
      decision: 'planned',
      bump: 'patch',
      version: '1.2.4',
      issues: [],
      blockers: [],
    })
    expect(await readReleaseState(root)).toBeUndefined()
    expect(stub.calls.some((call) => call.command === process.execPath)).toBe(true)
    expect(
      stub.calls.some(
        (call) =>
          (call.command === 'git' &&
            ['add', 'commit', 'push', 'switch', 'checkout'].includes(call.args[0] ?? '')) ||
          (call.command === 'gh' && call.args[0] === 'issue' && call.args[1] !== 'list') ||
          (call.args[0] === 'release' && call.args[1] !== 'list' && call.args[1] !== 'view') ||
          (call.args[0] === 'pr' && call.args[1] !== 'list'),
      ),
    ).toBe(false)
  })

  it('refuses prepare and publish while disabled before any writes or token mint', async () => {
    const root = await tempRoot()
    const stub = planStub()
    const config = parseBacklogConfig(undefined, root)
    const tokenCalls = { count: 0 }
    const tool = toolFor(root, stub, config, tokenCalls)
    const prepared = (await tool.execute({ action: 'prepare', runId: 'run-1' }, EXEC)) as {
      ok: boolean
      reason: string
    }
    expect(prepared.ok).toBe(false)
    expect(prepared.reason).toContain('disabled')
    const published = (await tool.execute({ action: 'publish', runId: 'run-1' }, EXEC)) as {
      ok: boolean
      reason: string
    }
    expect(published.ok).toBe(false)
    expect(published.reason).toContain('disabled')
    expect(tokenCalls.count).toBe(0)
    expect(stub.calls).toEqual([])
    expect(await readReleaseState(root)).toBeUndefined()
  })

  it('refuses prepare and publish from a checkout bootstrap did not bind', async () => {
    const root = await tempRoot(false)
    const stub = planStub()
    const config = parseBacklogConfig(
      JSON.stringify({ jobs: [{ id: 'release', enabled: true }] }),
      root,
    )
    const tokenCalls = { count: 0 }
    const tool = toolFor(root, stub, config, tokenCalls)
    await expect(tool.execute({ action: 'prepare', runId: 'run-1' }, EXEC)).rejects.toThrow(
      /automation checkout recorded/u,
    )
    await expect(tool.execute({ action: 'publish', runId: 'run-1' }, EXEC)).rejects.toThrow(
      /automation checkout recorded/u,
    )
    expect(tokenCalls.count).toBe(0)
    expect(stub.calls).toEqual([])
  })

  it('keeps status available while disabled to reconcile an accepted release', async () => {
    const root = await tempRoot()
    await updateReleaseState(root, () => ({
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
    }))
    // The observed remote main is the accepted release commit.
    const withHead = new Stub((command, args) => {
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === 'origin/main') {
        return ok(`${COMMIT}\n`)
      }
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--verify') {
        const ref = args.find((entry) => entry.startsWith('refs/tags/')) ?? ''
        return ref.startsWith('refs/tags/v1.2.3') ? ok(`${BASE}\n`) : ok(`${COMMIT}\n`)
      }
      if (command === 'git' && args[0] === 'show') {
        return ok(JSON.stringify({ version: '1.2.4' }))
      }
      if (command === 'git') return ok()
      if (command === 'gh' && args[0] === 'repo') {
        return ok(JSON.stringify({ nameWithOwner: 'owner/repo' }))
      }
      if (command === 'gh' && args[0] === 'release') return failed('not found')
      if (command === 'gh' && args[0] === 'run') return ok('[]')
      if (command === 'gh' && args[0] === 'issue')
        return ok(JSON.stringify({ number: 7, state: 'CLOSED', labels: [] }))
      return failed(`unexpected ${command}`)
    })
    const config = parseBacklogConfig(undefined, root)
    expect(config.jobs.find((job) => job.kind === 'release')?.enabled).toBe(false)
    const tokenCalls = { count: 0 }
    const tool = toolFor(root, withHead, config, tokenCalls)
    const result = (await tool.execute({ action: 'status' }, EXEC)) as {
      ok: boolean
      found: boolean
      phase: string
      decision?: { decision: string }
    }
    expect(tokenCalls.count).toBeGreaterThan(0)
    expect(result).toMatchObject({ ok: true, found: true })
    expect(['ci_pending', 'closing_issues', 'completed']).toContain(result.phase)
    expect((await readReleaseState(root))?.phase).toBe(result.phase)
    expect(
      withHead.calls.some(
        (call) =>
          (call.command === 'git' && call.args[0] === 'push') ||
          (call.command === 'gh' &&
            call.args[0] === 'issue' &&
            call.args[1] !== 'view' &&
            call.args[1] !== 'list') ||
          (call.command === 'gh' &&
            call.args[0] === 'release' &&
            call.args[1] !== 'view' &&
            call.args[1] !== 'list'),
      ),
    ).toBe(false)
  })
})
