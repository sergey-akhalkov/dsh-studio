import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { CommandResult, CommandRunner } from '../src/host/command.ts'
import { parseBacklogConfig } from '../src/host/config.ts'
import type { GithubApi } from '../src/host/github.ts'
import type { AutomationReceiptApi, ReviewStatusApi } from '../src/host/implementation.ts'
import {
  acceptedMonitorApproval,
  buildMonitorTool,
  ignoredReviewLines,
  type MonitorEntry,
  monitorChecksGreen,
  planMonitor,
} from '../src/host/monitor.ts'
import {
  readApproval,
  readMonitorRecord,
  writeApproval,
  writeIdentity,
  writeMonitorRecord,
  writePresentation,
} from '../src/host/state.ts'

const NOW = Date.parse('2026-01-01T12:00:00.000Z')
const HEAD = 'a'.repeat(40)
const NEXT = 'b'.repeat(40)
const PRESENTED_AT = '2026-01-01T00:00:00.000Z'
const APPROVED_AT = '2026-01-01T01:00:00.000Z'
const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop()
    if (cleanup !== undefined) await cleanup()
  }
})

async function tempRoot(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'backlog-monitor-'))
  cleanups.push(async () => {
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  })
  return directory
}

function ok(stdout = ''): CommandResult {
  return { exitCode: 0, stdout, stderr: '' }
}

class Stub implements CommandRunner {
  readonly calls: Array<{ readonly args: readonly string[] }> = []

  constructor(
    private readonly handle: (command: string, args: readonly string[]) => CommandResult,
  ) {}

  run(command: string, args: readonly string[]): Promise<CommandResult> {
    this.calls.push({ args: [...args] })
    return Promise.resolve(this.handle(command, args))
  }
}

interface ApiCall {
  readonly method: string
  readonly path: string
  readonly body?: unknown
}

class Api implements GithubApi {
  readonly calls: ApiCall[] = []

  constructor(
    private readonly handle: (
      method: string,
      path: string,
      body?: unknown,
    ) => {
      readonly status: number
      readonly data: unknown
    },
  ) {}

  request<T>(request: {
    readonly method: string
    readonly path: string
    readonly body?: unknown
  }): Promise<{ readonly status: number; readonly data: T }> {
    this.calls.push({
      method: request.method,
      path: request.path,
      ...(request.body === undefined ? {} : { body: request.body }),
    })
    return Promise.resolve(
      this.handle(request.method, request.path, request.body) as {
        readonly status: number
        readonly data: T
      },
    )
  }
}

const IDENTITY = { appLogin: 'dsh-agent[bot]', ownerLogin: 'owner' }

function greenChecks() {
  return [{ name: 'ci', status: 'completed', conclusion: 'success' as const }]
}

function entry(overrides: Partial<MonitorEntry> = {}): MonitorEntry {
  return {
    pullRequest: {
      number: 5,
      headRefName: 'automation/change/auth',
      headRefOid: HEAD,
      baseRefName: 'main',
      mergeable: 'MERGEABLE',
    },
    reviews: [
      {
        id: 5,
        login: 'owner',
        state: 'APPROVED',
        commitId: HEAD,
        submittedAt: APPROVED_AT,
      },
    ],
    comments: [],
    checks: greenChecks(),
    presentation: { headSha: HEAD, presentedAt: PRESENTED_AT, commentId: 1 },
    receipt: 'match',
    integration: false,
    ...overrides,
  }
}

function plan(
  overrides: Partial<MonitorEntry> = {},
  extra: { readonly created?: number; readonly escalated?: boolean } = {},
) {
  return planMonitor({
    entries: [entry(overrides)],
    identity: IDENTITY,
    now: extra.created ?? NOW,
    escalationShown: extra.escalated === true ? new Set([5]) : undefined,
  })[0]
}

describe('monitor review filter', () => {
  it('accepts only the owner approval on the presented head after the presentation', () => {
    expect(
      acceptedMonitorApproval({
        reviews: entry().reviews,
        presentation: entry().presentation,
        ...IDENTITY,
      }),
    ).toMatchObject({ id: 5 })
    const lines = ignoredReviewLines({
      reviews: [
        {
          id: 1,
          login: 'dsh-agent[bot]',
          state: 'APPROVED',
          commitId: HEAD,
          submittedAt: APPROVED_AT,
        },
        { id: 2, login: 'stranger', state: 'APPROVED', commitId: HEAD, submittedAt: APPROVED_AT },
        {
          id: 3,
          login: 'owner',
          state: 'APPROVED',
          commitId: HEAD,
          submittedAt: '2025-12-31T23:59:00.000Z',
        },
        { id: 4, login: 'owner', state: 'APPROVED', commitId: NEXT, submittedAt: APPROVED_AT },
      ],
      presentation: entry().presentation,
      ...IDENTITY,
    })
    expect(lines.join('\n')).toContain("app's own")
    expect(lines.join('\n')).toContain('foreign account')
    expect(lines.join('\n')).toContain('before the presentation')
    expect(lines.join('\n')).toContain('another head')
    expect(
      acceptedMonitorApproval({
        reviews: [
          {
            id: 9,
            login: 'dsh-agent[bot]',
            state: 'APPROVED',
            commitId: HEAD,
            submittedAt: APPROVED_AT,
          },
        ],
        presentation: entry().presentation,
        ...IDENTITY,
      }),
    ).toBeUndefined()
  })

  it('treats a changes-requested review and an owner comment as a remark', () => {
    const remark = plan({
      reviews: [
        {
          id: 6,
          login: 'owner',
          state: 'CHANGES_REQUESTED',
          commitId: HEAD,
          submittedAt: '2026-01-01T02:00:00.000Z',
        },
      ],
    })
    expect(remark?.action).toBe('update')
    const comment = plan({
      comments: [
        { id: 7, login: 'owner', createdAt: '2026-01-01T02:00:00.000Z' },
        { id: 8, login: 'dsh-agent[bot]', createdAt: '2026-01-01T03:00:00.000Z' },
      ],
    })
    expect(comment?.action).toBe('update')
    expect(comment?.ignored).toEqual([])
  })

  it('ignores an approval before the presentation and a new head invalidates the old one', () => {
    const early = plan({
      reviews: [
        {
          id: 5,
          login: 'owner',
          state: 'APPROVED',
          commitId: HEAD,
          submittedAt: '2025-12-31T00:00:00.000Z',
        },
      ],
    })
    expect(early?.action).toBe('wait')
    const moved = plan({
      pullRequest: { ...entry().pullRequest, headRefOid: NEXT },
    })
    expect(moved?.action).toBe('present')
  })
})

describe('monitor decisions', () => {
  it('signs once, then merges a proposal only with the approved head and green checks', () => {
    expect(plan()?.action).toBe('approve')
    expect(
      plan({
        monitor: { processedReviews: [5] },
        approval: { reviewId: 5, commitSha: HEAD, approvedAt: APPROVED_AT },
      })?.action,
    ).toBe('merge')
    expect(
      plan({
        checks: [{ name: 'ci', status: 'completed', conclusion: 'failure' }],
        monitor: { processedReviews: [5] },
        approval: { reviewId: 5, commitSha: HEAD, approvedAt: APPROVED_AT },
      })?.action,
    ).toBe('wait')
  })

  it('never merges an unknown branch prefix', () => {
    const decision = plan({
      pullRequest: { ...entry().pullRequest, headRefName: 'feature/foreign' },
      monitor: { processedReviews: [5] },
      approval: { reviewId: 5, commitSha: HEAD, approvedAt: APPROVED_AT },
    })
    expect(decision?.kind).toBe('unknown')
    expect(decision?.action).toBe('ignore')
  })

  it('waits for the archive commit approval and the receipt before archiving', () => {
    const implementation = (overrides: Partial<MonitorEntry> = {}) =>
      plan({
        pullRequest: { ...entry().pullRequest, headRefName: 'automation/impl/auth' },
        monitor: { processedReviews: [5], failures: 0 },
        approval: { reviewId: 5, commitSha: HEAD, approvedAt: APPROVED_AT },
        integration: true,
        ...overrides,
      })
    expect(implementation()?.action).toBe('archive')
    expect(implementation({ integration: false })?.action).toBe('wait')
    expect(implementation({ receipt: 'mismatch' })?.action).toBe('wait')
    expect(implementation({ receipt: 'mismatch', monitor: undefined })?.action).toBe('approve')
    const awaitingH2 = plan({
      pullRequest: { ...entry().pullRequest, headRefName: 'automation/impl/auth' },
      monitor: {
        processedReviews: [5],
        archive: {
          change: 'auth',
          pullRequest: 5,
          h1: HEAD,
          h2: HEAD,
          archivedAt: new Date(NOW).toISOString(),
        },
      },
      approval: { reviewId: 5, commitSha: HEAD, approvedAt: APPROVED_AT },
    })
    expect(awaitingH2?.action).toBe('merge')
    const unapprovedH2 = plan({
      pullRequest: { ...entry().pullRequest, headRefName: 'automation/impl/auth' },
      reviews: [],
      monitor: {
        archive: {
          change: 'auth',
          pullRequest: 5,
          h1: HEAD,
          h2: HEAD,
          archivedAt: new Date(NOW).toISOString(),
        },
      },
    })
    expect(unapprovedH2?.action).toBe('wait')
  })

  it('unarchives a late remark and updates a conflicting branch', () => {
    const archive = {
      change: 'auth',
      pullRequest: 5,
      h1: HEAD,
      h2: HEAD,
      archivedAt: new Date(NOW).toISOString(),
    }
    const late = plan({
      pullRequest: { ...entry().pullRequest, headRefName: 'automation/impl/auth' },
      reviews: [
        {
          id: 9,
          login: 'owner',
          state: 'CHANGES_REQUESTED',
          commitId: HEAD,
          submittedAt: '2026-01-01T02:00:00.000Z',
        },
      ],
      monitor: { archive },
    })
    expect(late?.action).toBe('unarchive')
    expect(
      plan({ pullRequest: { ...entry().pullRequest, mergeable: 'CONFLICTING' } })?.action,
    ).toBe('update')
  })

  it('escalates a stall or a repeated failure once', () => {
    const red = [{ name: 'ci', status: 'completed', conclusion: 'failure' as const }]
    expect(plan({ checks: red, monitor: { failures: 1 } })?.action).toBe('wait')
    expect(plan({ checks: red, monitor: { failures: 2 } })?.action).toBe('escalate')
    expect(
      plan({ checks: red, monitor: { failures: 2, escalatedAt: new Date(NOW).toISOString() } })
        ?.action,
    ).toBe('wait')
    const stalled = plan(
      { reviews: [] },
      { created: Date.parse(PRESENTED_AT) + 25 * 60 * 60 * 1000 },
    )
    expect(stalled?.action).toBe('escalate')
  })

  it('maps checks and coverage without a verdict of its own', () => {
    expect(monitorChecksGreen(greenChecks())).toBe(true)
    expect(monitorChecksGreen([{ name: 'ci', status: 'in_progress', conclusion: null }])).toBe(
      false,
    )
  })
})

// ---------------------------------------------------------------------------
// Write actions
// ---------------------------------------------------------------------------

interface Harness {
  readonly root: string
  readonly api: Api
  readonly gh: Stub
  readonly git: Stub
  readonly receipts: AutomationReceiptApi & { readonly issued: unknown[] }
  readonly reviews: ReviewStatusApi
  readonly tool: ReturnType<typeof buildMonitorTool>
}

async function harness(
  options: {
    readonly checks?: unknown
    readonly reviews?: unknown
    readonly headRefName?: string
    /** Whether the workflows receipt check accepts the current head. */
    readonly receiptVerified?: boolean
  } = {},
): Promise<Harness> {
  const root = await tempRoot()
  await writeIdentity(root, {
    appLogin: IDENTITY.appLogin,
    ownerLogin: IDENTITY.ownerLogin,
    monitorLogin: IDENTITY.appLogin,
  })
  const api = new Api((method, path) => {
    if (method === 'GET' && path.includes('/reviews')) {
      return {
        status: 200,
        data: options.reviews ?? [
          {
            id: 5,
            user: { login: 'owner' },
            state: 'APPROVED',
            commit_id: HEAD,
            submitted_at: APPROVED_AT,
          },
        ],
      }
    }
    if (method === 'GET' && path.includes('/issues/') && path.includes('/comments')) {
      return { status: 200, data: [] }
    }
    if (method === 'GET' && path.includes('/check-runs')) {
      return { status: 200, data: { check_runs: options.checks ?? greenChecks() } }
    }
    if (method === 'POST' && path.includes('/comments')) {
      return { status: 201, data: { id: 71 } }
    }
    return { status: 404, data: {} }
  })
  const gh = new Stub((command, args) => {
    if (command === 'gh' && args[0] === 'pr' && args[1] === 'list') {
      return ok(
        JSON.stringify([
          {
            number: 5,
            headRefName: options.headRefName ?? 'automation/impl/auth',
            headRefOid: HEAD,
            baseRefName: 'main',
            mergeable: 'MERGEABLE',
          },
        ]),
      )
    }
    return ok()
  })
  const git = new Stub(() => ok())
  const issued: unknown[] = []
  const receipts = {
    issued,
    verify: () =>
      Promise.resolve(
        options.receiptVerified === false
          ? {
              ok: false as const,
              reason: 'the signed receipt digest differs from the current whole-spec PASS digest',
            }
          : { ok: true as const, digest: 'a'.repeat(64), kind: 'adoption' },
      ),
    planDigest: () => Promise.resolve('a'.repeat(64)),
    issue: (input: unknown) => {
      issued.push(input)
      return Promise.resolve({ ok: true as const, digest: 'a'.repeat(64), kind: 'adoption' })
    },
  }
  const reviews: ReviewStatusApi = {
    summaries: () => Promise.resolve({}),
    integrationPass: () => Promise.resolve(true),
  }
  const config = { ...parseBacklogConfig(undefined, root), repository: 'owner/repo' }
  const tool = buildMonitorTool({
    resolveRoot: () => root,
    gh,
    git,
    token: () => Promise.resolve('app-token'),
    api,
    receipts: () => receipts,
    reviews: () => reviews,
    readConfig: () => config,
    now: () => NOW,
  })
  return { root, api, gh, git, receipts, reviews, tool }
}

const EXEC = { agent: { session: { header: { cwd: '' } } } } as unknown as Parameters<
  ReturnType<typeof buildMonitorTool>['execute']
>[1]

describe('monitor write actions', () => {
  it('presents the head and records the comment id', async () => {
    const { api, tool } = await harness()
    const result = (await tool.execute({ action: 'present', pullRequest: 5 }, EXEC)) as {
      presented: { headSha: string; commentId?: number }
    }
    expect(result.presented).toMatchObject({ headSha: HEAD, commentId: 71 })
    expect(api.calls.some((call) => call.method === 'POST')).toBe(true)
  })

  it('records the owner approval and lets the Host sign the receipt', async () => {
    const { root, receipts, tool } = await harness({ receiptVerified: false })
    await writePresentation(root, 5, { headSha: HEAD, presentedAt: PRESENTED_AT, commentId: 1 })
    const result = (await tool.execute({ action: 'approve', pullRequest: 5 }, EXEC)) as {
      ok: boolean
      digest: string
    }
    if (!result.ok) throw new Error(JSON.stringify(result))
    expect(result.ok).toBe(true)
    expect(receipts.issued).toHaveLength(1)
    expect(receipts.issued[0]).toMatchObject({
      workspace: root,
      change: 'auth',
      presentation: { headSha: HEAD },
      ownerLogin: 'owner',
      appLogin: 'dsh-agent[bot]',
    })
    expect(await readApproval(root, 5)).toMatchObject({ commitSha: HEAD, reviewId: 5 })
    expect((await readMonitorRecord(root, 5))?.processedReviews).toEqual([5])
  })

  it('merges a proposal only after the presented head approval and green checks', async () => {
    const { root, gh, tool } = await harness({ headRefName: 'automation/change/auth' })
    await writePresentation(root, 5, { headSha: HEAD, presentedAt: PRESENTED_AT, commentId: 1 })
    // No approval yet: the merge refuses and gh merge is never called.
    expect(await tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)).toMatchObject({
      ok: false,
    })
    expect(gh.calls.some((call) => call.args[1] === 'merge')).toBe(false)
    await writeApproval(root, 5, { reviewId: 5, commitSha: HEAD, approvedAt: APPROVED_AT })
    await writeMonitorRecord(root, 5, { processedReviews: [5] })
    const merged = (await tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)) as {
      ok: boolean
    }
    expect(merged.ok).toBe(true)
    expect(gh.calls.some((call) => call.args[1] === 'merge' && call.args[2] === '5')).toBe(true)

    const red = await harness({
      headRefName: 'automation/change/auth',
      checks: [{ name: 'ci', status: 'completed', conclusion: 'failure' }],
    })
    await writePresentation(red.root, 5, {
      headSha: HEAD,
      presentedAt: PRESENTED_AT,
      commentId: 1,
    })
    await writeApproval(red.root, 5, {
      reviewId: 5,
      commitSha: HEAD,
      approvedAt: APPROVED_AT,
    })
    expect(await red.tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)).toMatchObject({
      ok: false,
    })
    expect(red.gh.calls.some((call) => call.args[1] === 'merge')).toBe(false)
  })

  it('merges the implementation archive commit only once H2 is approved', async () => {
    const { root, gh, tool } = await harness()
    await writePresentation(root, 5, { headSha: HEAD, presentedAt: PRESENTED_AT, commentId: 1 })
    await writeApproval(root, 5, { reviewId: 5, commitSha: HEAD, approvedAt: APPROVED_AT })
    await writeMonitorRecord(root, 5, {
      archive: {
        change: 'auth',
        pullRequest: 5,
        h1: HEAD,
        h2: HEAD,
        archivedAt: new Date(NOW).toISOString(),
      },
    })
    const merged = (await tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)) as {
      ok: boolean
    }
    expect(merged.ok).toBe(true)
    expect(gh.calls.some((call) => call.args[1] === 'merge')).toBe(true)
  })

  it('records the H2 approval without signing a second receipt', async () => {
    const { root, receipts, tool } = await harness()
    await writePresentation(root, 5, { headSha: HEAD, presentedAt: PRESENTED_AT, commentId: 1 })
    await writeMonitorRecord(root, 5, {
      archive: {
        change: 'auth',
        pullRequest: 5,
        h1: HEAD,
        h2: HEAD,
        archivedAt: new Date(NOW).toISOString(),
      },
    })
    const approved = (await tool.execute({ action: 'approve', pullRequest: 5 }, EXEC)) as {
      ok: boolean
      reviewId: number
    }
    expect(approved).toMatchObject({ ok: true, reviewId: 5 })
    expect(receipts.issued).toHaveLength(0)
    expect(await readApproval(root, 5)).toMatchObject({ commitSha: HEAD })
  })

  it('updates a conflicting branch with a base merge and never a force-push', async () => {
    const conflictHarness = await harness()
    const conflictGit = new Stub((command, args) =>
      command === 'git' && args[0] === 'merge'
        ? { exitCode: 1, stdout: '', stderr: 'conflict' }
        : ok(),
    )
    const conflictTool = buildMonitorTool({
      resolveRoot: () => conflictHarness.root,
      gh: conflictHarness.gh,
      git: conflictGit,
      token: () => Promise.resolve('app-token'),
      api: conflictHarness.api,
      receipts: () => conflictHarness.receipts,
      reviews: () => conflictHarness.reviews,
      readConfig: () => ({
        ...parseBacklogConfig(undefined, conflictHarness.root),
        repository: 'owner/repo',
      }),
      now: () => NOW,
    })
    // The update path needs the run checkout lock.
    const { acquireCheckoutLock } = await import('../src/host/state.ts')
    const lockGit = new Stub((command, args) =>
      command === 'git' && args[0] === 'rev-parse' ? ok('automation/impl/auth\n') : ok(),
    )
    await acquireCheckoutLock({
      root: conflictHarness.root,
      job: 'monitor',
      runId: 'run-1',
      git: lockGit,
      ttlMs: 600_000,
      waitMs: 0,
      now: () => NOW,
    })
    const refused = (await conflictTool.execute(
      { action: 'update', pullRequest: 5, runId: 'run-1' },
      EXEC,
    )) as { ok: boolean; conflict?: boolean }
    expect(refused).toMatchObject({ ok: false, conflict: true })
    expect(
      conflictGit.calls.some((call) => call.args[0] === 'merge' && call.args[1] === '--abort'),
    ).toBe(true)
    expect(conflictGit.calls.some((call) => call.args[0] === 'push')).toBe(false)

    const updatedGit = new Stub((command, args) =>
      command === 'git' && args[0] === 'rev-parse' ? ok(`${NEXT}\n`) : ok(),
    )
    const updatedTool = buildMonitorTool({
      resolveRoot: () => conflictHarness.root,
      gh: conflictHarness.gh,
      git: updatedGit,
      token: () => Promise.resolve('app-token'),
      api: conflictHarness.api,
      receipts: () => conflictHarness.receipts,
      reviews: () => conflictHarness.reviews,
      readConfig: () => ({
        ...parseBacklogConfig(undefined, conflictHarness.root),
        repository: 'owner/repo',
      }),
      now: () => NOW,
    })
    const updated = (await updatedTool.execute(
      { action: 'update', pullRequest: 5, runId: 'run-1' },
      EXEC,
    )) as { ok: boolean; head: string }
    expect(updated).toMatchObject({ ok: true, head: NEXT })
    const push = updatedGit.calls.find((call) => call.args[0] === 'push')
    expect(push?.args.join(' ')).not.toContain('--force')
  })

  it('escalates once and posts no second comment', async () => {
    const { root, api, tool } = await harness()
    const first = (await tool.execute({ action: 'escalate', pullRequest: 5 }, EXEC)) as {
      escalated: boolean
    }
    const second = (await tool.execute({ action: 'escalate', pullRequest: 5 }, EXEC)) as {
      escalated: boolean
    }
    expect(first.escalated).toBe(true)
    expect(second.escalated).toBe(false)
    expect(api.calls.filter((call) => call.method === 'POST')).toHaveLength(1)
    expect((await readMonitorRecord(root, 5))?.escalatedAt).toBeDefined()
  })

  it('scans every open automation pull request and reports the decision', async () => {
    const { root, tool } = await harness()
    await writePresentation(root, 5, { headSha: HEAD, presentedAt: PRESENTED_AT, commentId: 1 })
    const scanned = (await tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ number: number; action: string }>
    }
    expect(scanned.decisions.map((decision) => decision.number)).toEqual([5])
    expect(scanned.decisions[0]?.action).toBe('approve')
  })

  it('moves a re-planned change from the A/B refusal through the B approval to the archive', async () => {
    const { root, receipts, tool } = await harness({ receiptVerified: false })
    const implementation = {
      pullRequest: { ...entry().pullRequest, headRefName: 'automation/impl/auth' },
      monitor: { failures: 0 },
      approval: { reviewId: 5, commitSha: HEAD, approvedAt: APPROVED_AT },
      integration: true,
    }
    // Plan B is approved but the receipt still signs plan A: the archive waits.
    expect(plan({ ...implementation, receipt: 'mismatch' })?.action).toBe('approve')
    await writePresentation(root, 5, { headSha: HEAD, presentedAt: PRESENTED_AT, commentId: 1 })
    const signed = (await tool.execute({ action: 'approve', pullRequest: 5 }, EXEC)) as {
      ok: boolean
    }
    expect(signed.ok).toBe(true)
    expect(receipts.issued).toHaveLength(1)
    // With the B receipt current and the integration PASS present, the archive resumes.
    expect(
      plan({
        ...implementation,
        monitor: { processedReviews: [5], failures: 0 },
        receipt: 'match',
      })?.action,
    ).toBe('archive')
  })
})
