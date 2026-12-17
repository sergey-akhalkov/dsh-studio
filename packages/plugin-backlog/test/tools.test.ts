import { generateKeyPairSync } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { afterEach, describe, expect, it } from 'vitest'
import type { CommandResult, CommandRunner } from '../src/host/command.ts'
import { parseBacklogConfig, readBacklogConfig } from '../src/host/config.ts'
import type { CredentialReader, GithubApi } from '../src/host/github.ts'
import { buildPublishTool, type PublishInput } from '../src/host/publisher.ts'
import type { ScheduleApi } from '../src/host/schedule.ts'
import { backlogTaskMarker, registryIdOf } from '../src/host/schedule.ts'
import {
  acquireLease,
  journalFile,
  leaseFile,
  readClaimRecord,
  readJournal,
  readLease,
  readTaskBinding,
  writeClaimRecord,
  writeIdentity,
  writeTaskBinding,
} from '../src/host/state.ts'
import {
  tokenomicsOperationGuard,
  tokenomicsPublishGuard,
} from '../src/host/tokenomics-publication.ts'
import {
  executeTokenomicsWindow,
  readTokenomicsWindowRecords,
  recordTokenomicsRejection,
  type TokenomicsWindowContext,
} from '../src/host/tokenomics-window.ts'
import { buildAdminTool, buildClaimTool, buildLockTool, type HostSeams } from '../src/host/tools.ts'
import {
  BOUND_ROOT,
  frozenTokenomicsIntent,
  T,
  TOKENOMICS_CONFIG,
} from './fixtures/tokenomics/index.ts'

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

  it('releases a cancelled acquisition and lets the next job recover the lock', async () => {
    const root = await tempRoot()
    const branch = 'automation/change/A'
    const controller = new AbortController()
    const tool = buildLockTool({
      ...seams(root, branch),
      git: {
        run: () => {
          // The signal is cancelled after the lock was written and before the
          // tool returns its acquire result.
          controller.abort()
          return Promise.resolve({ exitCode: 0, stdout: `${branch}\n`, stderr: '' })
        },
      },
    })
    await expect(
      tool.execute(
        {
          action: 'acquire',
          job: 'proposal',
          runId: 'run-cancelled',
          ttlSeconds: 1,
          waitSeconds: 0,
        },
        { signal: controller.signal } as unknown as ToolRunContext,
      ),
    ).rejects.toThrow()
    // No heartbeat renews the abandoned lock: the next job recovers it.
    await new Promise((resolve) => setTimeout(resolve, 1_150))
    const monitor = (await tool.execute(
      { action: 'acquire', job: 'monitor', runId: 'run-monitor', ttlSeconds: 1, waitSeconds: 0 },
      exec,
    )) as Record<string, unknown>
    expect(monitor).toMatchObject({ acquired: true, branch })
    await tool.execute({ action: 'release', job: 'monitor', runId: 'run-monitor' }, exec)
  })

  it('refuses a checkout at another revision and releases the lock', async () => {
    const root = await tempRoot()
    const calls: string[][] = []
    const git: CommandRunner = {
      run(command, args) {
        calls.push([command, ...args])
        const revision = args[0] === 'rev-parse' && args[1] === 'HEAD'
        return Promise.resolve({
          exitCode: 0,
          stdout: `${revision ? 'revision-2' : 'automation/change/A'}\n`,
          stderr: '',
        })
      },
    }
    const tool = buildLockTool({ ...seams(root, 'automation/change/A'), git })
    const refused = (await tool.execute(
      {
        action: 'acquire',
        job: 'proposal',
        runId: 'run-1',
        expectedBranch: 'automation/change/A',
        expectedRevision: 'revision-1',
        waitSeconds: 0,
      },
      exec,
    )) as Record<string, unknown>
    expect(refused).toMatchObject({
      acquired: false,
      reason: 'revision',
      expected: 'revision-1',
      revision: 'revision-2',
    })
    // The mismatch released the lock instead of protecting a moved checkout.
    expect(existsSync(join(root, '.dsh', 'backlog', 'checkout.lock'))).toBe(false)
    const accepted = (await tool.execute(
      {
        action: 'acquire',
        job: 'monitor',
        runId: 'run-2',
        expectedRevision: 'revision-2',
        waitSeconds: 0,
      },
      exec,
    )) as Record<string, unknown>
    expect(accepted).toMatchObject({
      acquired: true,
      branch: 'automation/change/A',
      revision: 'revision-2',
    })
    expect(calls.map((call) => call.join(' '))).toContain('git rev-parse HEAD')
    await tool.execute({ action: 'release', job: 'monitor', runId: 'run-2' }, exec)
  })

  it('releases the checkout lock while the owner waits, so another run proceeds', async () => {
    const root = await tempRoot()
    const tool = buildLockTool(seams(root, 'automation/change/A'))
    await tool.execute(
      { action: 'acquire', job: 'monitor', runId: 'run-1', ttlSeconds: 1, waitSeconds: 0 },
      exec,
    )
    // The owner response is awaited without the checkout lock.
    expect(
      (await tool.execute({ action: 'release', job: 'monitor', runId: 'run-1' }, exec)) as Record<
        string,
        unknown
      >,
    ).toMatchObject({ released: true })
    // The stopped heartbeat never resurrects the lock for the waiting run.
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(existsSync(join(root, '.dsh', 'backlog', 'checkout.lock'))).toBe(false)
    const contender = (await tool.execute(
      { action: 'acquire', job: 'implementation', runId: 'run-2', ttlSeconds: 1, waitSeconds: 0 },
      exec,
    )) as Record<string, unknown>
    expect(contender).toMatchObject({ acquired: true })
    await tool.execute({ action: 'release', job: 'implementation', runId: 'run-2' }, exec)
  })

  it('re-acquires this run after a Host restart and keeps other runs out', async () => {
    const root = await tempRoot()
    const first = buildLockTool(seams(root, 'automation/change/A'))
    await first.execute(
      { action: 'acquire', job: 'proposal', runId: 'run-1', ttlSeconds: 60, waitSeconds: 0 },
      exec,
    )
    // A restarted Host has no heartbeat map; the resumed session re-acquires.
    const second = buildLockTool(seams(root, 'automation/change/A'))
    const resumed = (await second.execute(
      { action: 'acquire', job: 'proposal', runId: 'run-1', ttlSeconds: 60, waitSeconds: 0 },
      exec,
    )) as Record<string, unknown>
    expect(resumed).toMatchObject({ acquired: true })
    const other = (await first.execute(
      { action: 'acquire', job: 'proposal', runId: 'run-2', ttlSeconds: 60, waitSeconds: 0 },
      exec,
    )) as Record<string, unknown>
    expect(other).toMatchObject({ acquired: false, reason: 'busy', holder: { runId: 'run-1' } })
    expect(
      (await second.execute(
        { action: 'release', job: 'proposal', runId: 'run-1' },
        exec,
      )) as Record<string, unknown>,
    ).toMatchObject({ released: true })
  })

  it('keeps one job’s lock when the same run id asks as another job', async () => {
    const root = await tempRoot()
    const tool = buildLockTool(seams(root, 'automation/change/A'))
    const acquired = (await tool.execute(
      { action: 'acquire', job: 'proposal', runId: 'run-1', ttlSeconds: 60, waitSeconds: 0 },
      exec,
    )) as Record<string, unknown>
    expect(acquired).toMatchObject({ acquired: true })
    // The pair is the owner: the same run id under another job neither releases
    // the lock nor takes the checkout.
    expect(
      (await tool.execute(
        { action: 'release', job: 'implementation', runId: 'run-1' },
        exec,
      )) as Record<string, unknown>,
    ).toMatchObject({ released: false })
    const foreign = (await tool.execute(
      { action: 'acquire', job: 'implementation', runId: 'run-1', waitSeconds: 0 },
      exec,
    )) as Record<string, unknown>
    expect(foreign).toMatchObject({
      acquired: false,
      reason: 'busy',
      holder: { job: 'proposal', runId: 'run-1' },
    })
    expect(
      (await tool.execute({ action: 'release', job: 'proposal', runId: 'run-1' }, exec)) as Record<
        string,
        unknown
      >,
    ).toMatchObject({ released: true })
  })
})

describe('registered backlog_publish tokenomics frozen window gate', () => {
  interface FakeIssue {
    number: number
    title: string
    body: string
    state: string
    labels: string[]
    author: { login: string; is_bot: boolean }
    comments: Array<{ author: { login: string; is_bot: boolean }; body: string }>
  }
  function publishingRig(_root: string) {
    const calls: string[][] = []
    const issues: FakeIssue[] = []
    let failCreateResponse = false
    let failView = false
    const runner: CommandRunner = {
      run: (_command, args) => {
        calls.push([...args])
        if (args[0] === 'issue' && args[1] === 'list') {
          const labelIndex = args.indexOf('--label')
          const label = labelIndex === -1 ? undefined : args[labelIndex + 1]
          return Promise.resolve({
            exitCode: 0,
            stdout: JSON.stringify(
              issues
                .filter((issue) => label === undefined || issue.labels.includes(label ?? ''))
                .map((issue) => ({
                  number: issue.number,
                  title: issue.title,
                  body: issue.body,
                  state: issue.state,
                  labels: issue.labels.map((name) => ({ name })),
                  author: issue.author,
                })),
            ),
            stderr: '',
          })
        }
        if (args[0] === 'issue' && args[1] === 'create') {
          const title = args[args.indexOf('--title') + 1] ?? ''
          const body = args[args.indexOf('--body') + 1] ?? ''
          const labels: string[] = []
          for (let index = 0; index < args.length; index += 1) {
            if (args[index] === '--label') labels.push(args[index + 1] ?? '')
          }
          const number = issues.length + 1
          issues.push({
            number,
            title,
            body,
            state: 'OPEN',
            labels,
            author: { login: 'synthetic-app[bot]', is_bot: true },
            comments: [],
          })
          if (failCreateResponse)
            return Promise.resolve({ exitCode: 1, stdout: '', stderr: 'lost response' })
          return Promise.resolve({
            exitCode: 0,
            stdout: `https://github.com/o/r/issues/${String(number)}`,
            stderr: '',
          })
        }
        if (args[0] === 'issue' && args[1] === 'view') {
          if (failView)
            return Promise.resolve({ exitCode: 1, stdout: '', stderr: 'transient read failure' })
          const number = Number(args[2])
          const issue = issues.find((entry) => entry.number === number)
          if (issue === undefined)
            return Promise.resolve({ exitCode: 1, stdout: '', stderr: 'missing' })
          return Promise.resolve({
            exitCode: 0,
            stdout: JSON.stringify({
              number: issue.number,
              title: issue.title,
              body: issue.body,
              state: issue.state,
              labels: issue.labels.map((name) => ({ name })),
              author: issue.author,
              comments: issue.comments,
            }),
            stderr: '',
          })
        }
        if (args[0] === 'issue' && args[1] === 'comment') {
          const issue = issues.find((entry) => entry.number === Number(args[2]))
          if (issue === undefined)
            return Promise.resolve({ exitCode: 1, stdout: '', stderr: 'missing' })
          issue.comments.push({
            author: { login: 'synthetic-app[bot]', is_bot: true },
            body: args[args.indexOf('--body') + 1] ?? '',
          })
          return Promise.resolve({ exitCode: 0, stdout: 'ok', stderr: '' })
        }
        return Promise.resolve({ exitCode: 1, stdout: '', stderr: 'unsupported' })
      },
    }
    return {
      runner,
      calls,
      issues,
      failNextCreateResponse: () => {
        failCreateResponse = true
      },
      failNextView: () => {
        failView = true
      },
    }
  }
  function contextFor(root: string): TokenomicsWindowContext {
    return {
      checkoutPath: root,
      config: TOKENOMICS_CONFIG,
      callerPrompt: `Task ${backlogTaskMarker('tokenomics', root, registryIdOf(BOUND_ROOT))}`,
      boundRoot: BOUND_ROOT,
      now: T + 60_000,
      runStart: T + 60_000,
      callerSessionId: 'run-1',
    }
  }
  async function prepare(root: string, body = frozenTokenomicsIntent().body) {
    await writeIdentity(root, {
      appLogin: 'synthetic-app[bot]',
      ownerLogin: 'owner',
      monitorLogin: 'synthetic-app[bot]',
    })
    const intent = frozenTokenomicsIntent({ runId: 'run-1', body })
    await executeTokenomicsWindow(
      { action: 'claim', runId: 'run-1', attempt: 'attempt-1', leaseTtlMs: 60 * 60_000 },
      contextFor(root),
    )
    await executeTokenomicsWindow(
      { action: 'freeze', runId: 'run-1', attempt: 'attempt-1', intent },
      contextFor(root),
    )
    return intent
  }
  function toolFor(root: string, rig: ReturnType<typeof publishingRig>, tokens: string[]) {
    return buildPublishTool({
      resolveRoot: () => root,
      gh: rig.runner,
      token: async () => {
        tokens.push('minted')
        return 'ghs_app'
      },
      readConfig: () => TOKENOMICS_CONFIG as PublishInput['config'],
      now: () => T + 60_000,
      guard: (input) => tokenomicsPublishGuard(input),
      authorizeOperation: (input) => tokenomicsOperationGuard(input),
      onRejected: async (rejected) => {
        const recorded = await recordTokenomicsRejection({
          checkoutPath: rejected.root,
          ...(rejected.occurrence === undefined ? {} : { occurrence: rejected.occurrence }),
          ...((rejected.logicalRunId ?? rejected.runId) === undefined
            ? {}
            : { runId: rejected.logicalRunId ?? rejected.runId }),
          reason: `sanitizer rejected the frozen draft: ${rejected.rule}`,
          diagnostics: [`rule ${rejected.rule}`],
        })
        if (!recorded.ok) throw new Error(recorded.remedy)
      },
    })
  }
  const execFor = (runId: string) =>
    ({ signal: new AbortController().signal, agent: { id: runId } }) as unknown as ToolRunContext

  it('refuses unsolicited findings, wrong occurrence, label, title, body, and run identity before any token or gh call', async () => {
    const root = await tempRoot()
    const intent = await prepare(root)
    const rig = publishingRig(root)
    const tokens: string[] = []
    const tool = toolFor(root, rig, tokens)
    const base = {
      job: 'tokenomics',
      title: intent.title,
      body: intent.body,
      labels: ['tokenomics'],
      occurrence: intent.occurrence,
    }
    const attempts: Array<[Record<string, unknown>, string]> = [
      [
        {
          ...base,
          title: '[Tokenomics][Optimize] Workflows - substitute finding',
          body: 'Substitute body.',
        },
        'run-1',
      ],
      [{ ...base, occurrence: '20261213T040000Z' }, 'run-1'],
      [{ ...base, labels: ['performance-optimization'] }, 'run-1'],
      [{ ...base, title: '[Tokenomics][Optimize] Workflows - changed title' }, 'run-1'],
      [{ ...base, body: `${intent.body} changed` }, 'run-1'],
      [{ ...base }, 'run-2'],
    ]
    for (const [args, runId] of attempts) {
      await expect(tool.execute(args, execFor(runId))).rejects.toThrow(/backlog publish:/u)
    }
    expect(tokens).toEqual([])
    expect(rig.calls).toEqual([])
    expect((await readTokenomicsWindowRecords(root))[0]?.state).toBe('pending')
  })

  it('confirms a frozen create through the registered tool and completes pending to published only after read-back', async () => {
    const root = await tempRoot()
    const intent = await prepare(root)
    const rig = publishingRig(root)
    const tokens: string[] = []
    const tool = toolFor(root, rig, tokens)
    const result = await tool.execute(
      {
        job: 'tokenomics',
        title: intent.title,
        body: intent.body,
        labels: ['tokenomics'],
        occurrence: intent.occurrence,
      },
      execFor('run-1'),
    )
    expect(result).toMatchObject({ action: 'created', issue: 1 })
    expect(tokens).toHaveLength(1)
    expect(rig.issues).toHaveLength(1)
    const confirmed = await executeTokenomicsWindow(
      {
        action: 'complete',
        runId: 'run-1',
        attempt: 'attempt-1',
        outcome: 'published',
        report: 'private-report',
      },
      contextFor(root),
    )
    expect(confirmed.ok).toBe(true)
    if (!confirmed.ok) return
    expect(confirmed.record).toMatchObject({
      state: 'published',
      outcome: 'published',
      report: 'private-report',
    })
    // Replaying or submitting a second finding after published stays refused.
    await expect(
      tool.execute(
        {
          job: 'tokenomics',
          title: intent.title,
          body: intent.body,
          labels: ['tokenomics'],
          occurrence: intent.occurrence,
        },
        execFor('run-1'),
      ),
    ).rejects.toThrow(/no frozen tokenomics publication intent/u)
    expect(tokens).toHaveLength(1)
  })

  it('withholds a definitive commercial refusal and leaves an uncertain create pending', async () => {
    const rejectedRoot = await tempRoot()
    const rejectedIntent = await prepare(rejectedRoot, 'inputPerMillion: 2')
    const rejectedRig = publishingRig(rejectedRoot)
    const rejectedTokens: string[] = []
    const rejectedTool = toolFor(rejectedRoot, rejectedRig, rejectedTokens)
    await expect(
      rejectedTool.execute(
        {
          job: 'tokenomics',
          title: rejectedIntent.title,
          body: rejectedIntent.body,
          labels: ['tokenomics'],
          occurrence: rejectedIntent.occurrence,
        },
        execFor('run-1'),
      ),
    ).rejects.toThrow(/disclosure check rejected/u)
    expect(rejectedTokens).toEqual([])
    expect(rejectedRig.calls).toEqual([])
    expect((await readTokenomicsWindowRecords(rejectedRoot))[0]).toMatchObject({
      state: 'withheld',
      selection: rejectedIntent,
    })
    // An uncertain create response remains pending and never records confirmed publication.
    const uncertainRoot = await tempRoot()
    const uncertainIntent = await prepare(uncertainRoot)
    const uncertainRig = publishingRig(uncertainRoot)
    const uncertainTokens: string[] = []
    const uncertainTool = toolFor(uncertainRoot, uncertainRig, uncertainTokens)
    uncertainRig.failNextCreateResponse()
    await expect(
      uncertainTool.execute(
        {
          job: 'tokenomics',
          title: uncertainIntent.title,
          body: uncertainIntent.body,
          labels: ['tokenomics'],
          occurrence: uncertainIntent.occurrence,
        },
        execFor('run-1'),
      ),
    ).rejects.toThrow(/creating the issue failed/u)
    expect(uncertainTokens).toHaveLength(1)
    expect((await readTokenomicsWindowRecords(uncertainRoot))[0]?.state).toBe('pending')
    // A failed comment read-back also leaves the window pending.
    const readbackRoot = await tempRoot()
    const readbackIntent = await prepare(readbackRoot)
    const readbackRig = publishingRig(readbackRoot)
    const readbackTool = toolFor(readbackRoot, readbackRig, [])
    readbackRig.failNextView()
    await expect(
      readbackTool.execute(
        {
          job: 'tokenomics',
          title: readbackIntent.title,
          body: readbackIntent.body,
          labels: ['tokenomics'],
          occurrence: readbackIntent.occurrence,
        },
        execFor('run-1'),
      ),
    ).rejects.toThrow(/read back|failed/u)
    expect((await readTokenomicsWindowRecords(readbackRoot))[0]?.state).toBe('pending')
  })
})

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const ADMIN_PRIVATE_PEM = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
const ADMIN_LABELS = JSON.stringify([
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
      if (request.path.startsWith('/users/')) {
        return Promise.resolve({
          status: 200,
          data: { id: 777, login: 'dsh-agent[bot]', type: 'Bot' } as T,
        })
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
  readonly schedule: {
    creates: number
    edits: number
    tasks: Array<{ id: string; title: string; prompt?: string; rrule?: string }>
    targets: Map<string, string>
  }
  readonly apiRequests: RecordedRequest[]
  readonly credentialReads: string[]
}

function statefulSchedule(): AdminHarness['schedule'] & { api: ScheduleApi } {
  const state = {
    creates: 0,
    edits: 0,
    tasks: [] as Array<{ id: string; title: string; prompt?: string; rrule?: string }>,
    targets: new Map<string, string>(),
    next: 1,
  }
  const api: ScheduleApi = {
    create: (request) => {
      state.creates += 1
      const task = {
        id: `task-${String(state.next)}`,
        title: request.title,
        prompt: request.prompt,
        rrule: request.timing.rrule,
      }
      state.next += 1
      state.tasks.push(task)
      state.targets.set(task.id, request.target.create.cwd)
      return Promise.resolve(task)
    },
    list: (request) => {
      const offset = request.offset ?? 0
      const limit = request.limit ?? 100
      return Promise.resolve({
        items: state.tasks.slice(offset, offset + limit),
        total: state.tasks.length,
      })
    },
    edit: (request) => {
      state.edits += 1
      if (request.action === 'delete') {
        const index = state.tasks.findIndex((task) => task.id === request.id)
        if (index >= 0) state.tasks.splice(index, 1)
        state.targets.delete(request.id)
        return Promise.resolve(undefined)
      }
      const task = state.tasks.find((entry) => entry.id === request.id)
      if (task !== undefined) {
        if (request.patch.title !== undefined) task.title = request.patch.title
        if (request.patch.prompt !== undefined) task.prompt = request.patch.prompt
        if (request.patch.timing !== undefined) task.rrule = request.patch.timing.rrule
        if (request.patch.target !== undefined) {
          state.targets.set(task.id, request.patch.target.create.cwd)
        }
      }
      return Promise.resolve(task)
    },
  }
  return { ...state, api }
}

function adminHarness(
  root: string,
  checkout: string,
  options: { gh?: CommandRunner; git?: CommandRunner } = {},
): AdminHarness {
  const apiRequests: RecordedRequest[] = []
  const credentialReads: string[] = []
  const schedule = statefulSchedule()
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
      schedule: () => schedule.api,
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

  it('moves the tasks without losing the monitor and never writes the main checkout', async () => {
    const root = await tempRoot()
    const checkoutA = `${root}-first`
    const checkoutB = `${root}-second`
    for (const path of [checkoutA, checkoutB]) {
      cleanups.push(async () => {
        await rm(path, { recursive: true, force: true })
      })
    }
    await mkdir(join(root, '.dsh'), { recursive: true })
    await mkdir(join(checkoutA, '.git'), { recursive: true })
    const registry = (checkout: string, jobs?: unknown[]) =>
      JSON.stringify({
        checkout,
        app: { appId: '12345', installationId: '67890' },
        ...(jobs === undefined ? {} : { jobs }),
      })
    await writeFile(join(root, '.dsh', 'backlog.json'), registry(checkoutA), 'utf8')
    const git: CommandRunner = {
      run(_command, args, options) {
        const key = args.join(' ')
        if (key === 'remote get-url origin') {
          return Promise.resolve({
            exitCode: 0,
            stdout: 'https://github.com/owner/name.git\n',
            stderr: '',
          })
        }
        if (key === 'rev-parse --git-dir') {
          return Promise.resolve({ exitCode: 0, stdout: '.git\n', stderr: '' })
        }
        if (key === 'rev-parse --show-toplevel') {
          return Promise.resolve({
            exitCode: 0,
            stdout: `${options?.cwd ?? ''}\n`,
            stderr: '',
          })
        }
        return Promise.resolve({ exitCode: 1, stdout: '', stderr: `unexpected git ${key}` })
      },
    }
    const harness = adminHarness(root, checkoutA, { git })
    const tool = buildAdminTool(harness.seams)
    const first = (await tool.execute({ action: 'bootstrap' }, exec)) as Record<string, unknown>
    expect(first).toMatchObject({ ok: true, checkout: checkoutA })
    expect(harness.schedule.tasks).toHaveLength(5)
    expect(harness.schedule.tasks.filter((task) => task.title === 'Backlog: monitor')).toHaveLength(
      1,
    )
    for (const task of harness.schedule.tasks) {
      expect(harness.schedule.targets.get(task.id)).toBe(checkoutA)
    }
    // The main checkout gained no file: the binding belongs to the checkout.
    expect((await readdir(join(root, '.dsh'))).sort()).toEqual(['backlog.json'])
    expect(existsSync(join(root, '.dsh', 'backlog'))).toBe(false)

    // The registry moves to a missing checkout and disables the monitor.
    await writeFile(
      join(root, '.dsh', 'backlog.json'),
      registry(checkoutB, [{ id: 'monitor', enabled: false }]),
      'utf8',
    )
    const missing = (await tool.execute({ action: 'sync' }, exec)) as Record<string, unknown>
    expect(missing.ok).toBe(false)
    expect(String(missing.remedy)).toMatch(/bootstrap/u)

    await mkdir(join(checkoutB, '.git'), { recursive: true })
    const moved = (await tool.execute({ action: 'bootstrap' }, exec)) as Record<string, unknown>
    expect(moved).toMatchObject({ ok: true, checkout: checkoutB })
    expect(moved.created).toEqual([])
    expect(moved.updated).toEqual(['proposal', 'exploratory', 'refactoring', 'implementation'])
    expect(moved.removed).toEqual(['monitor'])
    expect(harness.schedule.tasks).toHaveLength(4)
    expect(harness.schedule.tasks.some((task) => task.title === 'Backlog: monitor')).toBe(false)
    for (const task of harness.schedule.tasks) {
      expect(harness.schedule.targets.get(task.id)).toBe(checkoutB)
    }
    const sync = (await tool.execute({ action: 'sync' }, exec)) as Record<string, unknown>
    expect(sync.removed).toEqual([])

    // Re-enabling the monitor creates exactly one task in the new checkout.
    await writeFile(join(root, '.dsh', 'backlog.json'), registry(checkoutB), 'utf8')
    const enabled = (await tool.execute({ action: 'sync' }, exec)) as Record<string, unknown>
    expect(enabled.created).toEqual(['monitor'])
    const monitors = harness.schedule.tasks.filter((task) => task.title === 'Backlog: monitor')
    expect(monitors).toHaveLength(1)
    expect(harness.schedule.targets.get(monitors[0]?.id ?? '')).toBe(checkoutB)
    expect((await readTaskBinding(checkoutB))?.jobs.monitor).toBe(monitors[0]?.id)
    expect((await readdir(join(root, '.dsh'))).sort()).toEqual(['backlog.json'])
  })
})

describe('backlog claim tool', () => {
  interface ClaimCall {
    method: string
    path: string
    body?: unknown
  }

  interface ClaimWriterOptions {
    /** Force a Create Reference status, or a lost response that throws. */
    readonly createFailure?: (ref: string) => number | 'throw' | undefined
    /** Force a Delete Reference status; a failing one leaves the ref in place. */
    readonly deleteFailure?: (ref: string) => number | undefined
    /** The automation checkout the task binding records; null leaves it absent. */
    readonly binding?: string | null
    /** Whether the live implementation pull request handoff is present; default true. */
    readonly handoff?: boolean
  }

  /** A claim-capable harness: a mintable token, a fake ref store, and a clock. */
  async function claimWriter(
    root: string,
    options: ClaimWriterOptions = {},
  ): Promise<{
    seams: HostSeams
    calls: ClaimCall[]
    clock: { now: number }
    refs: Map<string, string>
  }> {
    if (options.binding !== null) {
      await writeTaskBinding(root, { checkout: options.binding ?? root, jobs: {} })
    }
    await writeIdentity(root, {
      appLogin: 'dsh-agent[bot]',
      ownerLogin: 'owner',
      monitorLogin: 'dsh-agent[bot]',
    })
    const calls: ClaimCall[] = []
    const clock = { now: 1_000 }
    const refs = new Map<string, string>()
    const api: GithubApi = {
      request<T>(request: {
        readonly method: 'GET' | 'POST' | 'PATCH' | 'DELETE'
        readonly path: string
        readonly token: string
        readonly body?: unknown
      }): Promise<{ readonly status: number; readonly data: T }> {
        calls.push({
          method: request.method,
          path: request.path,
          ...(request.body === undefined ? {} : { body: request.body }),
        })
        if (request.path.endsWith('/access_tokens')) {
          return Promise.resolve({
            status: 201,
            data: { token: 'ghs_app', expires_at: '2026-12-13T00:00:00Z' } as T,
          })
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
          return Promise.resolve({
            status: 200,
            data: { repositories: [{ full_name: 'owner/name' }] } as T,
          })
        }
        if (request.method === 'POST' && request.path === '/repos/owner/name/git/refs') {
          const body = request.body as { ref?: unknown; sha?: unknown } | undefined
          const ref = typeof body?.ref === 'string' ? body.ref : ''
          const sha = typeof body?.sha === 'string' ? body.sha : ''
          if (ref === '' || sha === '') {
            return Promise.resolve({ status: 422, data: {} as T })
          }
          const failure = options.createFailure?.(ref)
          if (failure === 'throw') return Promise.reject(new Error('connection reset by peer'))
          if (failure !== undefined) return Promise.resolve({ status: failure, data: {} as T })
          if (refs.has(ref)) return Promise.resolve({ status: 422, data: {} as T })
          refs.set(ref, sha)
          return Promise.resolve({ status: 201, data: { ref, object: { sha } } as T })
        }
        if (request.method === 'GET' && request.path.startsWith('/repos/owner/name/git/ref/')) {
          const ref = request.path.replace('/repos/owner/name/git/ref/', 'refs/')
          const sha = refs.get(ref)
          return Promise.resolve(
            sha === undefined
              ? { status: 404, data: {} as T }
              : { status: 200, data: { ref, object: { sha } } as T },
          )
        }
        if (request.method === 'DELETE') {
          const ref = request.path.replace('/repos/owner/name/git/', '')
          const failure = options.deleteFailure?.(ref)
          if (failure !== undefined) return Promise.resolve({ status: failure, data: {} as T })
          const existed = refs.delete(ref)
          return Promise.resolve({ status: existed ? 204 : 404, data: {} as T })
        }
        return Promise.resolve({ status: 500, data: {} as T })
      },
    }
    const unused: CommandRunner = {
      run: () => Promise.resolve({ exitCode: 1, stdout: '', stderr: 'unused' }),
    }
    const gh: CommandRunner = {
      run: (command, args) => {
        if (command === 'gh' && args[0] === 'pr' && args[1] === 'list') {
          if (options.handoff === false) {
            return Promise.resolve({ exitCode: 0, stdout: '[]', stderr: '' })
          }
          const branch = args[args.indexOf('--head') + 1] ?? ''
          const change = branch.replace(/^automation\/impl\//u, '')
          const sha = refs.get(`refs/heads/automation/claim/${change}`) ?? ''
          return Promise.resolve({
            exitCode: 0,
            stdout: JSON.stringify([
              {
                number: 77,
                state: 'OPEN',
                headRefName: branch,
                headRefOid: sha,
                author: { login: 'dsh-agent[bot]' },
              },
            ]),
            stderr: '',
          })
        }
        return Promise.resolve({ exitCode: 1, stdout: '', stderr: 'unused' })
      },
    }
    return {
      calls,
      clock,
      refs,
      seams: {
        resolveRoot: () => root,
        gh,
        openspec: unused,
        git: unused,
        api,
        credentials: {
          readRecord: () =>
            Promise.resolve({ kind: 'grant', payload: { privateKey: ADMIN_PRIVATE_PEM } }),
        },
        schedule: () => undefined,
        tools: undefined,
        readConfig: readBacklogConfig,
        now: () => clock.now,
      },
    }
  }

  async function claimHarness(
    root: string,
    options: { readonly binding?: string | null } = {},
  ): Promise<{
    seams: HostSeams
    requests: RecordedRequest[]
    credentialReads: string[]
  }> {
    if (options.binding !== null) {
      await writeTaskBinding(root, { checkout: options.binding ?? root, jobs: {} })
    }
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
    const harness = await claimHarness(root)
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
    await config(root, {
      repository: 'owner/name',
      app: { appId: '12345', installationId: '67890' },
    })
    await acquireLease({
      root,
      job: 'implementation',
      runId: 'run-b',
      ttlMs: 60_000,
      now: () => 1_000,
    })
    const harness = await claimHarness(root)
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

  it('acquires the lease on create and refuses a second run its own claim', async () => {
    const root = await tempRoot()
    await config(root, {
      repository: 'owner/name',
      app: { appId: '12345', installationId: '67890' },
    })
    const harness = await claimWriter(root)
    const tool = buildClaimTool(harness.seams)
    const first = (await tool.execute(
      { action: 'create', change: 'one', sha: 'a'.repeat(40), runId: 'run-b' },
      exec,
    )) as Record<string, unknown>
    expect(first).toMatchObject({ action: 'create', created: true })
    // The run owns the implementation lease for the rest of the run.
    expect(await readLease(root, 'implementation', () => harness.clock.now)).toMatchObject({
      active: true,
      lease: { runId: 'run-b' },
    })
    const second = (await tool.execute(
      { action: 'create', change: 'two', sha: 'b'.repeat(40), runId: 'run-c' },
      exec,
    )) as Record<string, unknown>
    expect(second).toMatchObject({ ok: false, reason: 'lease' })
    expect(String(second.remedy)).toMatch(/run "run-b"/u)
    const posts = harness.calls.filter(
      (call) => call.method === 'POST' && call.path === '/repos/owner/name/git/refs',
    )
    expect(posts).toHaveLength(1)
    expect(await readClaimRecord(root, 'two')).toBeUndefined()
  })

  it('records the lease and claim facts of a real claim write in the journal', async () => {
    const root = await tempRoot()
    await config(root, {
      repository: 'owner/name',
      app: { appId: '12345', installationId: '67890' },
    })
    const harness = await claimWriter(root)
    const tool = buildClaimTool(harness.seams)
    const created = (await tool.execute(
      { action: 'create', change: 'one', sha: 'a'.repeat(40), runId: 'run-b' },
      exec,
    )) as Record<string, unknown>
    expect(created).toMatchObject({ created: true })
    const record = await readClaimRecord(root, 'one')
    // The real Host write is journaled, not only the tests' direct appends.
    const journal = await readJournal(root)
    expect(
      journal?.entries.map((entry) => [entry.kind, entry.key, entry.phase, entry.runId]),
    ).toEqual([
      ['lease', 'implementation/run-b', 'confirmed', 'run-b'],
      ['claim', 'one/run-b', 'confirmed', 'run-b'],
    ])
    expect(journal?.entries[1]).toMatchObject({
      change: 'one',
      owner: { job: 'implementation', runId: 'run-b' },
      attempt: record?.attempt,
      data: { ref: 'refs/heads/automation/claim/one', sha: 'a'.repeat(40) },
    })
    // The acquisition attempt is journaled as its own field, never folded into
    // the stable key.
    expect(journal?.entries[0]).toMatchObject({
      owner: { job: 'implementation', runId: 'run-b' },
    })
    expect(journal?.entries[0]?.attempt).toMatch(/^[0-9a-f-]{36}$/u)
    expect(journal?.entries[0]?.attempt).not.toBe(record?.attempt)
  })

  it('requires a run id for release and cleans up an expired claim after the lease', async () => {
    const root = await tempRoot()
    await config(root, {
      repository: 'owner/name',
      app: { appId: '12345', installationId: '67890' },
    })
    const harness = await claimWriter(root)
    const tool = buildClaimTool(harness.seams)
    await expect(tool.execute({ action: 'release', change: 'one' }, exec)).rejects.toThrow(
      /need a runId/u,
    )
    const created = (await tool.execute(
      { action: 'create', change: 'one', sha: 'a'.repeat(40), runId: 'run-b', ttlMinutes: 1 },
      exec,
    )) as Record<string, unknown>
    expect(created).toMatchObject({ created: true })
    const r1 = await readClaimRecord(root, 'one')
    // A live lease still owns the change, so another run deletes nothing.
    const refused = (await tool.execute(
      { action: 'release', change: 'one', runId: 'run-c' },
      exec,
    )) as Record<string, unknown>
    expect(refused).toMatchObject({ ok: false, reason: 'lease' })
    expect(harness.calls.filter((call) => call.method === 'DELETE')).toHaveLength(0)
    // After the lease and the claim expire, a later run may run the cleanup.
    harness.clock.now += 61_000
    const cleaned = (await tool.execute(
      { action: 'release', change: 'one', runId: 'run-c' },
      exec,
    )) as Record<string, unknown>
    expect(cleaned).toMatchObject({ action: 'release', released: true })
    expect(harness.calls.filter((call) => call.method === 'DELETE')).toHaveLength(1)
    expect(await readClaimRecord(root, 'one')).toBeUndefined()
    // The released fact keeps the expired owner's identity and recorded commit.
    expect(
      (await readJournal(root))?.entries.find(
        (entry) => entry.kind === 'claim' && entry.phase === 'released',
      ),
    ).toMatchObject({
      runId: 'run-b',
      attempt: r1?.attempt,
      data: { sha: 'a'.repeat(40), expiresAt: 61_000 },
    })
    // The cleanup run released its own lease with the claim.
    expect(await readLease(root, 'implementation', () => harness.clock.now)).toBeUndefined()
  })

  it('never releases a live claim record that another run owns', async () => {
    const root = await tempRoot()
    await config(root, {
      repository: 'owner/name',
      app: { appId: '12345', installationId: '67890' },
    })
    await writeClaimRecord(root, {
      change: 'one',
      ref: 'refs/heads/automation/claim/one',
      sha: 'a'.repeat(40),
      runId: 'run-b',
      attempt: 'attempt-b',
      acquiredAt: 1_000,
      expiresAt: 9_000,
      refSha: 'a'.repeat(40),
    })
    const harness = await claimWriter(root)
    const tool = buildClaimTool(harness.seams)
    const result = (await tool.execute(
      { action: 'release', change: 'one', runId: 'run-c' },
      exec,
    )) as Record<string, unknown>
    expect(result).toMatchObject({ action: 'release', released: false, reason: 'not-owner' })
    expect(harness.calls.filter((call) => call.method === 'DELETE')).toHaveLength(0)
    expect(await readClaimRecord(root, 'one')).toMatchObject({ runId: 'run-b' })
  })

  it('keeps the run lease until its last claim is released', async () => {
    const root = await tempRoot()
    await config(root, {
      repository: 'owner/name',
      app: { appId: '12345', installationId: '67890' },
    })
    const harness = await claimWriter(root)
    const tool = buildClaimTool(harness.seams)
    const create = (change: string, sha: string) =>
      tool.execute({ action: 'create', change, sha, runId: 'run-a' }, exec)
    expect(await create('alpha', 'a'.repeat(40))).toMatchObject({ created: true })
    expect(await create('gamma', 'c'.repeat(40))).toMatchObject({ created: true })
    expect(
      (await tool.execute({ action: 'release', change: 'alpha', runId: 'run-a' }, exec)) as Record<
        string,
        unknown
      >,
    ).toMatchObject({ released: true })
    // Gamma is still active for run-a, so its lease must survive the release.
    expect(await readLease(root, 'implementation', () => harness.clock.now)).toMatchObject({
      active: true,
      lease: { runId: 'run-a' },
    })
    const beta = (await tool.execute(
      { action: 'create', change: 'beta', sha: 'b'.repeat(40), runId: 'run-b' },
      exec,
    )) as Record<string, unknown>
    expect(beta).toMatchObject({ ok: false, reason: 'lease' })
    expect(String(beta.remedy)).toMatch(/run "run-a"/u)
    expect(
      (await tool.execute({ action: 'release', change: 'gamma', runId: 'run-a' }, exec)) as Record<
        string,
        unknown
      >,
    ).toMatchObject({ released: true })
    expect(await readLease(root, 'implementation', () => harness.clock.now)).toBeUndefined()
  })

  it('keeps the lease when the release DELETE fails and the claim stays active', async () => {
    const root = await tempRoot()
    await config(root, {
      repository: 'owner/name',
      app: { appId: '12345', installationId: '67890' },
    })
    const failure: { delete?: number } = { delete: 503 }
    const harness = await claimWriter(root, { deleteFailure: () => failure.delete })
    const tool = buildClaimTool(harness.seams)
    expect(
      await tool.execute(
        { action: 'create', change: 'alpha', sha: 'a'.repeat(40), runId: 'run-a' },
        exec,
      ),
    ).toMatchObject({ created: true })
    await expect(
      tool.execute({ action: 'release', change: 'alpha', runId: 'run-a' }, exec),
    ).rejects.toThrow(/could not be deleted \(HTTP 503\)/u)
    expect(await readLease(root, 'implementation', () => harness.clock.now)).toMatchObject({
      active: true,
      lease: { runId: 'run-a' },
    })
    expect(await readClaimRecord(root, 'alpha')).toMatchObject({ runId: 'run-a' })
    // The retry can still release the claim and ends the lease with it.
    failure.delete = undefined
    expect(
      (await tool.execute({ action: 'release', change: 'alpha', runId: 'run-a' }, exec)) as Record<
        string,
        unknown
      >,
    ).toMatchObject({ released: true })
    expect(await readClaimRecord(root, 'alpha')).toBeUndefined()
    expect(await readLease(root, 'implementation', () => harness.clock.now)).toBeUndefined()
  })

  it('releases the lease when the first create is refused and leaves no claim', async () => {
    const root = await tempRoot()
    await config(root, {
      repository: 'owner/name',
      app: { appId: '12345', installationId: '67890' },
    })
    const failure: { create?: number } = { create: 422 }
    const harness = await claimWriter(root, { createFailure: () => failure.create })
    const tool = buildClaimTool(harness.seams)
    const refused = (await tool.execute(
      { action: 'create', change: 'alpha', sha: 'a'.repeat(40), runId: 'run-a' },
      exec,
    )) as Record<string, unknown>
    expect(refused).toMatchObject({ created: false, reason: 'ref-exists', status: 422 })
    expect(await readClaimRecord(root, 'alpha')).toBeUndefined()
    expect(await readLease(root, 'implementation', () => harness.clock.now)).toBeUndefined()
    // The next run is not refused for another change by a phantom lease.
    failure.create = undefined
    expect(
      await tool.execute(
        { action: 'create', change: 'beta', sha: 'b'.repeat(40), runId: 'run-b' },
        exec,
      ),
    ).toMatchObject({ created: true })
  })

  it('releases the lease when the app secret is missing before the create', async () => {
    const root = await tempRoot()
    await config(root, {
      repository: 'owner/name',
      app: { appId: '12345', installationId: '67890' },
    })
    const harness = await claimHarness(root)
    const tool = buildClaimTool(harness.seams)
    await expect(
      tool.execute(
        { action: 'create', change: 'alpha', sha: 'a'.repeat(40), runId: 'run-a' },
        exec,
      ),
    ).rejects.toThrow(/private key secret "dsh-studio-backlog\/github-app" is missing/u)
    expect(await readClaimRecord(root, 'alpha')).toBeUndefined()
    expect(await readLease(root, 'implementation', () => 1_000)).toBeUndefined()
  })

  it('keeps the lease when a create response is lost and its record stays unresolved', async () => {
    const root = await tempRoot()
    await config(root, {
      repository: 'owner/name',
      app: { appId: '12345', installationId: '67890' },
    })
    const failure: { create?: 'throw' } = { create: 'throw' }
    const harness = await claimWriter(root, {
      createFailure: () => (failure.create === undefined ? undefined : 'throw'),
    })
    const tool = buildClaimTool(harness.seams)
    await expect(
      tool.execute(
        { action: 'create', change: 'gamma', sha: 'c'.repeat(40), runId: 'run-a' },
        exec,
      ),
    ).rejects.toThrow(/connection reset/u)
    expect(await readClaimRecord(root, 'gamma')).toMatchObject({ runId: 'run-a' })
    expect((await readClaimRecord(root, 'gamma'))?.refSha).toBeUndefined()
    expect(await readLease(root, 'implementation', () => harness.clock.now)).toMatchObject({
      active: true,
      lease: { runId: 'run-a' },
    })
    // The retried create resolves the same ref and keeps the record and lease.
    failure.create = undefined
    expect(
      await tool.execute(
        { action: 'create', change: 'gamma', sha: 'c'.repeat(40), runId: 'run-a' },
        exec,
      ),
    ).toMatchObject({ created: true, claim: { runId: 'run-a' } })
    expect(
      (await tool.execute({ action: 'release', change: 'gamma', runId: 'run-a' }, exec)) as Record<
        string,
        unknown
      >,
    ).toMatchObject({ released: true })
    expect(await readLease(root, 'implementation', () => harness.clock.now)).toBeUndefined()
  })

  it.each([
    ['no task binding', null],
    ['a task binding for another checkout', '../owner-checkout'],
  ])('refuses a claim write with %s before any state write or token', async (_label, binding) => {
    const root = await tempRoot()
    await config(root, {
      repository: 'owner/name',
      app: { appId: '12345', installationId: '67890' },
    })
    const harness = await claimHarness(root, { binding })
    const tool = buildClaimTool(harness.seams)
    const result = (await tool.execute(
      { action: 'create', change: 'one', sha: 'a'.repeat(40), runId: 'run-c' },
      exec,
    )) as Record<string, unknown>
    expect(result).toMatchObject({ ok: false, reason: 'binding' })
    expect(String(result.remedy)).toMatch(
      /automation checkout recorded by "backlog_admin" with action "bootstrap"/u,
    )
    // No state was written and no token or tracker call was made.
    expect(existsSync(leaseFile(root, 'implementation'))).toBe(false)
    expect(existsSync(journalFile(root))).toBe(false)
    expect(harness.requests).toHaveLength(0)
    expect(harness.credentialReads).toHaveLength(0)
  })

  it('reads an expired owner’s claim ref before taking over its change', async () => {
    const root = await tempRoot()
    await config(root, {
      repository: 'owner/name',
      app: { appId: '12345', installationId: '67890' },
    })
    const failure: { create?: 'throw' } = { create: 'throw' }
    const harness = await claimWriter(root, {
      createFailure: () => failure.create,
    })
    const tool = buildClaimTool(harness.seams)
    // r1's Create Reference answer is lost: the record stays without refSha but
    // with the commit it recorded.
    await expect(
      tool.execute(
        { action: 'create', change: 'one', sha: 'a'.repeat(40), runId: 'run-1', ttlMinutes: 1 },
        exec,
      ),
    ).rejects.toThrow(/connection reset/u)
    const r1 = await readClaimRecord(root, 'one')
    expect(r1).toMatchObject({ runId: 'run-1' })
    expect(r1?.refSha).toBeUndefined()
    // The lease and the claim expire; the next run takes the change over.
    harness.clock.now += 61_000
    failure.create = undefined
    const checkpoint = harness.calls.length
    const created = (await tool.execute(
      { action: 'create', change: 'one', sha: 'a'.repeat(40), runId: 'run-2', ttlMinutes: 60 },
      exec,
    )) as Record<string, unknown>
    expect(created).toMatchObject({ created: true, claim: { runId: 'run-2' } })
    // The takeover reads the ref before it deletes or creates one.
    expect(
      harness.calls
        .slice(checkpoint)
        .filter((call) => call.path.startsWith('/repos/owner/name/git/'))
        .map((call) => `${call.method} ${call.path}`),
    ).toEqual([
      'GET /repos/owner/name/git/ref/heads/automation/claim/one',
      'GET /repos/owner/name/git/ref/heads/automation/claim/one',
      'POST /repos/owner/name/git/refs',
    ])
    // r1's recorded SHA survives in the journal before any record is replaced.
    const journal = (await readJournal(root))?.entries ?? []
    const observation = journal.find((entry) => entry.kind === 'claim' && entry.phase === 'expired')
    expect(observation).toMatchObject({
      key: 'one/run-1',
      attempt: r1?.attempt,
      owner: { job: 'implementation', runId: 'run-1' },
      data: { sha: 'a'.repeat(40), observed: 'absent' },
    })
    // The expired lease is consumed only after that check.
    const consumed = journal.find((entry) => entry.kind === 'lease' && entry.phase === 'consumed')
    expect(consumed).toBeDefined()
    expect(observation?.seq).toBeLessThan(consumed?.seq ?? 0)
    expect(await readClaimRecord(root, 'one')).toMatchObject({ runId: 'run-2' })
  })

  it('refuses to release a live claim without a confirmed pull request handoff', async () => {
    const root = await tempRoot()
    await config(root, {
      repository: 'owner/name',
      app: { appId: '12345', installationId: '67890' },
    })
    const harness = await claimWriter(root, { handoff: false })
    const tool = buildClaimTool(harness.seams)
    expect(
      await tool.execute(
        { action: 'create', change: 'one', sha: 'a'.repeat(40), runId: 'run-a' },
        exec,
      ),
    ).toMatchObject({ created: true })
    const result = (await tool.execute(
      { action: 'release', change: 'one', runId: 'run-a' },
      exec,
    )) as Record<string, unknown>
    expect(result).toMatchObject({ action: 'release', released: false, reason: 'unconfirmed' })
    expect(harness.calls.filter((call) => call.method === 'DELETE')).toHaveLength(0)
    expect(await readClaimRecord(root, 'one')).toMatchObject({ runId: 'run-a' })
  })

  it('renews a live claim through the tool and keeps it active past its original lease', async () => {
    const root = await tempRoot()
    await config(root, {
      repository: 'owner/name',
      app: { appId: '12345', installationId: '67890' },
    })
    const harness = await claimWriter(root)
    const tool = buildClaimTool(harness.seams)
    expect(
      await tool.execute(
        { action: 'create', change: 'one', sha: 'a'.repeat(40), runId: 'run-a', ttlMinutes: 1 },
        exec,
      ),
    ).toMatchObject({ created: true })
    harness.clock.now += 40_000
    const renewed = (await tool.execute(
      { action: 'renew', change: 'one', runId: 'run-a', ttlMinutes: 1 },
      exec,
    )) as Record<string, unknown>
    expect(renewed).toMatchObject({ action: 'renew', renewed: true })
    harness.clock.now += 40_000
    expect((await readClaimRecord(root, 'one'))?.expiresAt ?? 0).toBeGreaterThan(
      harness.clock.now,
    )
  })

  it('blocks an expired claim takeover when the remote ref moved to another commit', async () => {
    const root = await tempRoot()
    await config(root, {
      repository: 'owner/name',
      app: { appId: '12345', installationId: '67890' },
    })
    const harness = await claimWriter(root)
    const tool = buildClaimTool(harness.seams)
    expect(
      await tool.execute(
        { action: 'create', change: 'one', sha: 'a'.repeat(40), runId: 'run-a', ttlMinutes: 1 },
        exec,
      ),
    ).toMatchObject({ created: true })
    expect(
      await tool.execute(
        { action: 'create', change: 'two', sha: 'c'.repeat(40), runId: 'run-a', ttlMinutes: 10 },
        exec,
      ),
    ).toMatchObject({ created: true })
    const original = await readClaimRecord(root, 'one')
    harness.clock.now += 61_000
    // Another owner moved the remote ref of one while the run's shared lease is still live.
    harness.refs.set('refs/heads/automation/claim/one', 'b'.repeat(40))
    const before = harness.calls.length
    await expect(
      tool.execute(
        { action: 'create', change: 'one', sha: 'a'.repeat(40), runId: 'run-a', ttlMinutes: 1 },
        exec,
      ),
    ).rejects.toThrow(/not the recorded commit/u)
    expect(
      harness.calls.slice(before).filter((call) => call.method === 'DELETE'),
    ).toHaveLength(0)
    expect(harness.refs.get('refs/heads/automation/claim/one')).toBe('b'.repeat(40))
    expect(await readClaimRecord(root, 'one')).toMatchObject({
      runId: 'run-a',
      attempt: original?.attempt,
      sha: 'a'.repeat(40),
    })
  })
})
