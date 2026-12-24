import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { collectProjectEvidence } from '../../plugin-observability/src/host/evidence.ts'
import {
  closer,
  FixtureQuery,
  session as fixtureSession,
  human,
  step,
} from '../../plugin-observability/test/fixtures/evidence.ts'
import type { CommandResult, CommandRunner } from '../src/host/command.ts'
import {
  type BacklogConfig,
  copyRegistryToCheckout,
  parseBacklogConfig,
} from '../src/host/config.ts'
import { apply } from '../src/host/index.ts'
import type {
  FrozenPublicationIntent,
  ProjectEvidenceApi,
} from '../src/host/performance-contract.ts'
import { collectPerformanceEvidence } from '../src/host/performance-evidence.ts'
import {
  canonicalTitleFor,
  performanceFingerprint,
  performanceFrozenLabels,
  performanceOperationGuard,
  performancePublishGuard,
  publicationDigests,
  reconcilePerformanceCandidate,
  selectPerformanceFinding,
} from '../src/host/performance-publication.ts'
import { rankCandidates, register } from '../src/host/performance-ranking.ts'
import {
  createPerformanceSources,
  type PerformanceSourceApis,
} from '../src/host/performance-sources.ts'
import {
  executePerformanceWindow,
  performanceWindowFile,
  performanceWindowKey,
  readPerformanceWindowRecords,
  recordPerformanceRejection,
} from '../src/host/performance-window.ts'
import { buildPublishTool } from '../src/host/publisher.ts'
import {
  applyBacklogTasks,
  backlogTaskMarker,
  registryIdOf,
  type ScheduleApi,
  type ScheduleTask,
} from '../src/host/schedule.ts'
import { writeIdentity, writeTaskBinding } from '../src/host/state.ts'
import { typedFreshSessionExec } from './fixtures/dsh-session.ts'
import {
  DAY,
  frozenIntent,
  HOUR,
  MINUTE,
  performanceCandidate,
  performanceGap,
  T,
} from './fixtures/performance/index.ts'

interface TestTool {
  readonly name: string
  readonly execute: (args: unknown, exec: unknown) => Promise<unknown>
}

interface AcceptedEvidence {
  readonly ok: true
  readonly mode: string
  readonly window: { readonly label: string; readonly from: number; readonly to: number }
  readonly candidates: readonly {
    readonly id: string
    readonly type: string
    readonly component: string
    readonly mechanism: string
    readonly claim: string
    readonly occurrences: number
    readonly samples: number
    readonly level: string
    readonly gate: readonly string[]
    readonly percentiles?: { readonly p50: number; readonly p90: number; readonly p95: number }
    readonly baseline?: { readonly durationMs: number; readonly source: string }
    readonly measuredExcessMs?: number
    readonly gap?: { readonly exposureMs: number }
    readonly refs: readonly string[]
  }[]
  readonly sources: readonly {
    readonly source: string
    readonly status: string
    readonly observations: number
    readonly reason?: string
  }[]
  readonly coverage: readonly { readonly area: string; readonly covered: boolean }[]
  readonly missing: readonly { readonly area: string; readonly reason: string }[]
  readonly omitted?: { readonly candidates: number }
}

const cleanups: Array<() => void> = []
let previousDshHome: string | undefined

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.()
  if (previousDshHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousDshHome
})

function snapshot(root: string): Record<string, string> {
  const result: Record<string, string> = {}
  const walk = (directory: string): void => {
    for (const name of readdirSync(directory).sort()) {
      const full = join(directory, name)
      try {
        const entries = readdirSync(full)
        result[`${relative(root, full)}|dir`] = String(entries.length)
        walk(full)
      } catch {
        result[relative(root, full)] = readFileSync(full).toString('base64')
      }
    }
  }
  walk(root)
  return result
}

function fileSnapshot(root: string): Record<string, string> {
  const result: Record<string, string> = {}
  const walk = (directory: string): void => {
    for (const name of readdirSync(directory).sort()) {
      const full = join(directory, name)
      try {
        readdirSync(full)
        walk(full)
      } catch {
        result[relative(root, full).replaceAll('\\', '/')] = readFileSync(full).toString('base64')
      }
    }
  }
  walk(root)
  return result
}

function accepted(result: unknown): AcceptedEvidence {
  if (typeof result !== 'object' || result === null || (result as { ok?: unknown }).ok !== true) {
    throw new Error(
      `expected a successful performance evidence bundle, got ${JSON.stringify(result)}`,
    )
  }
  return result as AcceptedEvidence
}

function candidateOf(bundle: AcceptedEvidence, id: string) {
  const candidate = bundle.candidates.find((entry) => entry.id === id)
  if (candidate === undefined) {
    throw new Error(
      `missing candidate ${id}; got ${bundle.candidates.map((entry) => entry.id).join(', ')}`,
    )
  }
  return candidate
}

let base = ''
let project = ''
let automation = ''
let dshHome = ''

beforeEach(async () => {
  previousDshHome = process.env.DSH_HOME
  base = mkdtempSync(join(tmpdir(), 'performance-acceptance-'))
  cleanups.push(() => rmSync(base, { recursive: true, force: true }))
  dshHome = join(base, 'dsh-home')
  project = join(base, 'project')
  automation = join(base, 'project-automation')
  mkdirSync(dshHome, { recursive: true })
  mkdirSync(join(project, '.dsh', 'workflows', 'runs'), { recursive: true })
  mkdirSync(join(project, '.dsh', 'workflows', 'records', 'task-review', 'change'), {
    recursive: true,
  })
  mkdirSync(join(project, '.dsh', 'workflows', 'events'), { recursive: true })
  mkdirSync(join(project, '.vitest', 'json'), { recursive: true })
  mkdirSync(join(project, '.git'), { recursive: true })
  writeFileSync(join(project, 'tracked.txt'), 'tracked content')
  writeFileSync(join(project, 'index.fixture'), 'index placeholder')
  writeFileSync(join(project, '.git', 'index'), 'index sentinel')
  writeFileSync(join(project, '.dsh', 'workflows', 'runs', 'run.json'), '{"state":"completed"}')
  mkdirSync(automation, { recursive: true })
  writeFileSync(join(automation, 'tracked.txt'), 'automation tracked content')
  process.env.DSH_HOME = dshHome
  await writeTaskBinding(automation, {
    checkout: automation,
    mainRoot: project,
    jobs: { 'performance-tuning': 'task-1' },
  })
})

function acceptanceConfig(): BacklogConfig {
  const parsed = parseBacklogConfig(
    JSON.stringify({
      checkout: automation,
      repository: 'owner/name',
      jobs: [{ id: 'performance-tuning', enabled: true }],
    }),
    project,
  )
  return { ...parsed, checkoutPath: automation }
}

function context(now = T + 17 * MINUTE, callerSessionId?: string) {
  const config = acceptanceConfig()
  return {
    checkoutPath: automation,
    config,
    callerPrompt: `Task marker: ${backlogTaskMarker('performance-tuning', automation, registryIdOf(project))}.`,
    boundRoot: project,
    now,
    ...(callerSessionId === undefined ? {} : { callerSessionId }),
  }
}

function hostExec(sessionId: string, createdAt: number): ToolRunContext {
  return typedFreshSessionExec({
    prompt: `Task marker: ${backlogTaskMarker('performance-tuning', automation, registryIdOf(project))}.`,
    createdAt,
    cwd: automation,
    sessionId,
  })
}

function makeHost(services: Readonly<Record<string, unknown>> = {}): {
  tools: Map<string, TestTool>
  credentials: { calls: number }
} {
  const tools = new Map<string, TestTool>()
  const credentials = {
    calls: 0,
    readRecord: () => {
      credentials.calls += 1
      return Promise.resolve(undefined as never)
    },
  }
  const ctx = {
    credentials,
    skills: { registerProvider: () => undefined },
    tools: {
      register: (tool: TestTool) => {
        tools.set(tool.name, tool)
        return () => undefined
      },
      get: (name: string) => tools.get(name),
    },
    get: (service: string) => {
      if (service === 'credentials') return credentials
      return services[service]
    },
  }
  apply(ctx as never)
  return { tools, credentials }
}

interface StubTask {
  id: string
  title: string
  prompt: string
  rrule?: string
  status?: string
}

class StubSchedule implements ScheduleApi {
  tasks: StubTask[] = []
  creates = 0
  private next = 1
  async create(request: {
    title: string
    prompt: string
    timing: { rrule: string }
    target: { create: { cwd: string } }
  }): Promise<ScheduleTask> {
    this.creates += 1
    const task: StubTask = {
      id: `task-${String(this.next)}`,
      title: request.title,
      prompt: request.prompt,
      rrule: request.timing.rrule,
      status: 'active',
    }
    this.next += 1
    this.tasks.push(task)
    return task as ScheduleTask
  }
  async list(request: { limit?: number; offset?: number }) {
    const offset = request.offset ?? 0
    const limit = request.limit ?? 100
    return { items: this.tasks.slice(offset, offset + limit), total: this.tasks.length }
  }
  async edit(
    request:
      | { id: string; action: 'delete' }
      | {
          id: string
          action: 'update'
          patch: { title?: string; prompt?: string; timing?: { rrule: string }; target?: unknown }
        },
  ) {
    if (request.action === 'delete') {
      this.tasks = this.tasks.filter((task) => task.id !== request.id)
    } else {
      const task = this.tasks.find((entry) => entry.id === request.id)
      if (task !== undefined) {
        if (request.patch.title !== undefined) task.title = request.patch.title
        if (request.patch.prompt !== undefined) task.prompt = request.patch.prompt
        if (request.patch.timing !== undefined) task.rrule = request.patch.timing.rrule
      }
    }
    return { ok: true }
  }
}

interface AcceptanceIssue {
  number: number
  title: string
  body: string
  state: 'OPEN' | 'CLOSED'
  labels: string[]
  author: { login: string; is_bot: boolean }
  comments: Array<{ author: { login: string; is_bot: boolean }; body: string }>
}

function acceptanceGithub(initial: AcceptanceIssue[] = []) {
  const calls: string[][] = []
  const issues = initial.map((issue) => ({
    ...issue,
    labels: [...issue.labels],
    comments: [...issue.comments],
  }))
  const runner: CommandRunner = {
    run: (_command, args): Promise<CommandResult> => {
      calls.push([...args])
      if (args[0] === 'issue' && args[1] === 'list') {
        const labelIndex = args.indexOf('--label')
        const label = labelIndex === -1 ? undefined : args[labelIndex + 1]
        return Promise.resolve({
          exitCode: 0,
          stdout: JSON.stringify(
            issues
              .filter((issue) => label === undefined || issue.labels.includes(label))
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
        const number =
          issues.length === 0 ? 100 : Math.max(...issues.map((issue) => issue.number)) + 1
        issues.push({
          number,
          title,
          body,
          state: 'OPEN',
          labels,
          author: { login: 'synthetic-app[bot]', is_bot: true },
          comments: [],
        })
        return Promise.resolve({
          exitCode: 0,
          stdout: `https://github.com/owner/name/issues/${String(number)}`,
          stderr: '',
        })
      }
      if (args[0] === 'issue' && args[1] === 'view') {
        const number = Number(args[2])
        const issue = issues.find((entry) => entry.number === number)
        if (issue === undefined) {
          return Promise.resolve({ exitCode: 1, stdout: '', stderr: 'missing' })
        }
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
        if (issue === undefined) {
          return Promise.resolve({ exitCode: 1, stdout: '', stderr: 'missing' })
        }
        issue.comments.push({
          author: { login: 'synthetic-app[bot]', is_bot: true },
          body: args[args.indexOf('--body') + 1] ?? '',
        })
        return Promise.resolve({ exitCode: 0, stdout: 'ok', stderr: '' })
      }
      if (args[0] === 'issue' && args[1] === 'reopen') {
        const issue = issues.find((entry) => entry.number === Number(args[2]))
        if (issue !== undefined) issue.state = 'OPEN'
        return Promise.resolve({ exitCode: 0, stdout: 'ok', stderr: '' })
      }
      if (args[0] === 'issue' && args[1] === 'edit') {
        const issue = issues.find((entry) => entry.number === Number(args[2]))
        if (issue !== undefined) {
          for (let index = 0; index < args.length; index += 1) {
            if (
              args[index] === '--add-label' &&
              args[index + 1] !== undefined &&
              !issue.labels.includes(args[index + 1] ?? '')
            ) {
              issue.labels.push(args[index + 1] ?? '')
            }
          }
        }
        return Promise.resolve({ exitCode: 0, stdout: 'ok', stderr: '' })
      }
      return Promise.resolve({
        exitCode: 1,
        stdout: '',
        stderr: `unsupported ${args.join(' ')}`,
      })
    },
  }
  return { runner, calls, issues }
}

function syntheticApis(queries: unknown[]): PerformanceSourceApis {
  const evidence: Awaited<ReturnType<ProjectEvidenceApi['collectProjectEvidence']>> = {
    ok: true,
    evidence: {
      root: project,
      window: { from: T - DAY, to: T },
      sessions: 2,
      excluded: 1,
      unlinkedChildren: 0,
      episodes: [
        {
          id: 'episode-1',
          sessionId: 'owner-session',
          start: T - 4 * HOUR,
          end: T - 3 * HOUR,
          durationMs: HOUR,
          activeMs: 45 * MINUTE,
          steps: 6,
          toolCalls: 20,
          tokens: 8000,
          children: 1,
          outcome: 'completed',
          verified: true,
          failures: 0,
        },
      ],
      omittedEpisodes: 0,
      activeMinutes: { n: 1, p50: 45, p90: 45, p95: 45 },
      durationMinutes: { n: 1, p50: 60, p90: 60, p95: 60 },
      tokensPerEpisode: { n: 1, p50: 8000, p90: 8000, p95: 8000 },
      toolCallsPerEpisode: { n: 1, p50: 20, p90: 20, p95: 20 },
      coverage: {
        steps: 6,
        stepsWithUsage: 6,
        messages: 4,
        messagesWithUsage: 4,
        stepCoverage: 1,
        messageCoverage: 1,
        coverage: 1,
      },
    },
  }
  return {
    projectEvidence: {
      collectProjectEvidence: (query) => {
        queries.push(query)
        return Promise.resolve(evidence)
      },
    },
    workflowPhases: () =>
      Promise.resolve([
        {
          id: 'workflow:review',
          component: 'workflows',
          mechanism: 'review-admission',
          startedAt: T - HOUR,
          completedAt: T - 45 * MINUTE,
          samples: 3,
          baseline: { durationMs: 8 * MINUTE, source: 'controlled' },
          factors: {
            Q: { score: 3, evidence: 'controlled measurement' },
            A: { score: 3, evidence: 'isolated mechanism' },
            S: { score: 2, evidence: 'two windows' },
            G: { score: 1, evidence: 'small growth' },
            E: { score: 1, evidence: 'local change' },
            R: { score: 1, evidence: 'isolated behavior' },
            F: { score: 1, evidence: 'ready measurement' },
          },
          coverage: 1,
          verification: 'compare the next comparable window',
        },
      ]),
    reviewRecords: () =>
      Promise.resolve([
        {
          id: 'review:1',
          component: 'workflows',
          mechanism: 'review-admission',
          requestedAt: T - HOUR,
          publishedAt: T - 50 * MINUTE,
          completedAt: T - 40 * MINUTE,
        },
      ]),
    buildMeasurements: () => Promise.resolve(undefined),
    testMeasurements: () => Promise.resolve(undefined),
    ciTimings: () => Promise.resolve(undefined),
    interactionEvidence: () => Promise.resolve(undefined),
  }
}

function publishToolFor(
  config: BacklogConfig,
  rig: ReturnType<typeof acceptanceGithub>,
  tokens: string[],
  now: () => number,
) {
  return buildPublishTool({
    resolveRoot: () => automation,
    gh: rig.runner,
    token: async () => {
      tokens.push('token')
      return 'ghs_app'
    },
    readConfig: () => config,
    now,
    guard: (input) => performancePublishGuard(input),
    authorizeOperation: (input) => performanceOperationGuard(input),
    draftLabels: (input) => performanceFrozenLabels(input),
    onRejected: async (rejected) => {
      const logicalRunId = rejected.logicalRunId ?? rejected.runId
      const recorded = await recordPerformanceRejection({
        checkoutPath: rejected.root,
        ...(rejected.occurrence === undefined ? {} : { occurrence: rejected.occurrence }),
        ...(logicalRunId === undefined ? {} : { runId: logicalRunId }),
        reason: `sanitizer rejected the frozen draft: ${rejected.rule}`,
      })
      if (!recorded.ok) throw new Error(recorded.remedy)
    },
  })
}

describe('performance tuning acceptance in a throwaway workspace', () => {
  it('collects all four selectors, excludes research/caller sessions, and leaves the project unchanged', async () => {
    const before = snapshot(project)
    const queries: unknown[] = []
    const sources = createPerformanceSources(syntheticApis(queries))
    const baseDeps = {
      boundRoot: project,
      automationCheckout: automation,
      config: acceptanceConfig(),
      callerPrompt: context().callerPrompt,
      callerSessionId: 'caller-session',
      researchExclusions: ['research-session'],
      now: T + 17 * MINUTE,
      records: [],
      sources,
      isDirectory: (path: string) => path === project || path === automation,
    }
    for (const label of ['current', 'previous', 'recent', 'historical'] as const) {
      const result = await collectPerformanceEvidence({ window: label }, baseDeps)
      expect(result.ok).toBe(true)
      if (!result.ok) continue
      expect(result.window.label).toBe(label)
      expect(result.sources.find((entry) => entry.source === 'sessions')?.status).toBe('read')
      expect(result.sources.find((entry) => entry.source === 'ci')?.status).toBe('unavailable')
      expect(result.missing.some((entry) => entry.area === 'ci')).toBe(true)
    }
    // current also collects the seven-day repeatability pass, so it reads twice.
    expect(queries.length).toBe(5)
    for (const query of queries) {
      expect(query).toMatchObject({
        root: project,
        exclude: ['research-session', 'caller-session'],
      })
    }
    expect(snapshot(project)).toEqual(before)
    expect(snapshot(dshHome)).toEqual({})
  })

  it('selects both finding types and quiet, freezes before publishing, and replays a fresh session', async () => {
    const projectBefore = snapshot(project)
    const verified = performanceCandidate({ id: 'winning' })
    const gap = performanceCandidate({
      id: 'gap',
      type: 'measurement-gap',
      component: 'workflows',
      mechanism: 'review admission latency',
      gap: performanceGap({
        id: 'gap',
        exposureMs: 2 * HOUR,
        coverage: { kind: 'duration', value: 0.5 },
      }),
      baseline: undefined,
      impact: undefined,
    })
    const entries = register([verified, gap])
    const ranking = rankCandidates(entries)
    const optimization = selectPerformanceFinding({
      entries,
      ranking,
      reconciliations: [
        reconcilePerformanceCandidate(verified, {}),
        reconcilePerformanceCandidate(gap, {}),
      ],
    })
    expect(optimization.outcome).toBe('optimization')
    const failed = performanceCandidate({
      id: 'failed',
      factors: { Q: { score: 3, evidence: 'measured' }, A: { score: 1, evidence: 'unknown' } },
    })
    const failureEntries = [...register([failed]), ...register([gap])]
    const gapSelection = selectPerformanceFinding({
      entries: failureEntries,
      ranking: rankCandidates(register([failed])),
      reconciliations: [
        reconcilePerformanceCandidate(failed, {}),
        reconcilePerformanceCandidate(gap, {}),
      ],
    })
    expect(gapSelection.outcome).toBe('measurement-gap')
    const quietEntries = register([failed])
    const quietSelection = selectPerformanceFinding({
      entries: quietEntries,
      ranking: rankCandidates(quietEntries),
      reconciliations: [reconcilePerformanceCandidate(failed, {})],
    })
    expect(quietSelection.outcome).toBe('quiet')

    const title = canonicalTitleFor({
      type: 'optimization',
      component: 'workflows',
      mechanism: 'mechanism-winning',
    })
    const body = '## 1. Expected daily impact\n\nSafe aggregate body.'
    const occurrence = '20261214T030000Z'
    const digests = publicationDigests({
      title,
      body,
      labels: ['performance-optimization'],
      occurrence,
    })
    const intent: FrozenPublicationIntent = frozenIntent({
      title,
      fingerprint: performanceFingerprint(title),
      candidateId: 'winning',
      occurrence,
      body,
      labels: ['performance-optimization'],
      bodyDigest: digests.bodyDigest,
      metadataDigest: digests.metadataDigest,
    })
    const first = await executePerformanceWindow(
      { action: 'claim', runId: 'run-1', attempt: 'a1', leaseTtlMs: 60_000 },
      context(),
    )
    expect(first).toMatchObject({ ok: true, record: { state: 'claimed', instant: T } })
    const frozen = await executePerformanceWindow(
      { action: 'freeze', runId: 'run-1', attempt: 'a1', intent },
      context(),
    )
    expect(frozen).toMatchObject({ ok: true, record: { state: 'pending', selection: intent } })
    expect(readdirSync(join(automation, '.dsh', 'backlog', 'performance'))).toContain(
      '20261214T030000Z.json',
    )
    await expect(
      performancePublishGuard({
        root: automation,
        config: acceptanceConfig(),
        jobId: 'performance-tuning',
        title,
        body,
        labels: ['performance-optimization'],
        occurrence,
        runId: 'run-1',
      }),
    ).resolves.toBeUndefined()
    // Interruption: a new session after the lease expires reconciles the same pending intent.
    const second = await executePerformanceWindow(
      { action: 'claim', runId: 'run-2', attempt: 'b1', leaseTtlMs: 10 * MINUTE },
      context(T + 30 * MINUTE),
    )
    expect(second).toMatchObject({
      ok: true,
      record: { state: 'pending', owner: { runId: 'run-2', attempt: 'b1' }, selection: intent },
    })
    const confirmed = await executePerformanceWindow(
      { action: 'complete', runId: 'run-2', attempt: 'b1', outcome: 'published' },
      { ...context(T + 31 * MINUTE), confirmed: () => Promise.resolve(true) },
    )
    expect(confirmed).toMatchObject({ ok: true, record: { state: 'published' } })
    // A fresh session replay publishes nothing and reports the stored outcome.
    const replay = await executePerformanceWindow(
      { action: 'claim', runId: 'fresh-session', attempt: 'c1' },
      context(T + 32 * MINUTE),
    )
    expect(replay).toMatchObject({ ok: true, replayed: true, record: { state: 'published' } })
    expect(await readPerformanceWindowRecords(automation)).toHaveLength(1)
    // Recovery after two missed periods marks only the missed instants as discarded.
    const recoveryCheckout = join(base, 'recovery-automation')
    mkdirSync(join(recoveryCheckout, '.dsh', 'backlog', 'performance'), { recursive: true })
    writeFileSync(
      performanceWindowFile(recoveryCheckout, T - 3 * DAY),
      `${JSON.stringify({ instant: T - 3 * DAY, state: 'published', outcome: 'published' })}\n`,
    )
    const recoveryConfig = { ...acceptanceConfig(), checkoutPath: recoveryCheckout }
    const recoverContext = {
      checkoutPath: recoveryCheckout,
      config: recoveryConfig,
      callerPrompt: `Task marker: ${backlogTaskMarker('performance-tuning', recoveryCheckout, registryIdOf(project))}.`,
      boundRoot: project,
      now: T + 33 * MINUTE,
    }
    const ambiguous = await executePerformanceWindow(
      { action: 'claim', runId: 'run-x' },
      recoverContext,
    )
    expect(ambiguous).toMatchObject({ ok: false, reason: 'window-ambiguous' })
    const recovered = await executePerformanceWindow({ action: 'recover' }, recoverContext)
    expect(recovered).toMatchObject({
      ok: true,
      discarded: [T - 2 * DAY, T - DAY],
    })
    expect(snapshot(project)).toEqual(projectBefore)
    expect(snapshot(dshHome)).toEqual({})
  })

  it('feeds raw project history through the registered tool, excludes research descendants everywhere, and selects both finding types', async () => {
    mkdirSync(join(automation, '.dsh', 'backlog', 'performance'), { recursive: true })
    writeFileSync(
      join(automation, '.dsh', 'backlog.json'),
      JSON.stringify({
        checkout: automation,
        repository: 'owner/name',
        jobs: [{ id: 'performance-tuning', enabled: true }],
      }),
    )
    writeFileSync(
      performanceWindowFile(automation, T - DAY),
      `${JSON.stringify({
        instant: T - DAY,
        state: 'quiet',
        outcome: 'quiet',
        researchSessions: ['research-parent'],
      })}\n`,
    )
    const sessions = [
      fixtureSession(
        'owner-work-1',
        [
          human(T - 30 * MINUTE),
          ...step(1, T - 30 * MINUTE, 5 * MINUTE),
          closer('completed', T - 25 * MINUTE),
        ],
        { cwd: project, createdAt: T - 30 * MINUTE },
      ),
      fixtureSession(
        'owner-work-2',
        [
          human(T - 25 * MINUTE),
          ...step(1, T - 25 * MINUTE, 10 * MINUTE),
          closer('completed', T - 15 * MINUTE),
        ],
        { cwd: project, createdAt: T - 25 * MINUTE },
      ),
      fixtureSession(
        'owner-work-3',
        [
          human(T - 20 * MINUTE),
          ...step(1, T - 20 * MINUTE, 15 * MINUTE),
          closer('completed', T - 5 * MINUTE),
        ],
        { cwd: project, createdAt: T - 20 * MINUTE },
      ),
      fixtureSession(
        'research-parent',
        [
          human(T - 5 * HOUR),
          ...step(1, T - 5 * HOUR, 2 * HOUR),
          closer('completed', T - 3 * HOUR),
        ],
        { cwd: project, createdAt: T - 5 * HOUR },
      ),
      fixtureSession(
        'research-child',
        [
          human(T - 4 * HOUR),
          ...step(1, T - 4 * HOUR, 100 * MINUTE),
          closer('completed', T - 2 * HOUR - 20 * MINUTE),
        ],
        { cwd: project, parent: 'research-parent', createdAt: T - 4 * HOUR },
      ),
      fixtureSession(
        'caller-session',
        [
          human(T - 8 * HOUR),
          ...step(1, T - 8 * HOUR, 3 * HOUR),
          closer('completed', T - 5 * HOUR),
        ],
        { cwd: project, createdAt: T - 8 * HOUR },
      ),
    ]
    const query = new FixtureQuery(sessions)
    const workflowLines = [
      ...[10, 11, 12].map((minutes, index) => ({
        v: 1,
        session: `owner-work-${String(index + 1)}`,
        kind: 'agent/step-phases',
        phases: [
          {
            phase: 'tool:read',
            start: T - 40 * MINUTE + index * MINUTE,
            end: T - 40 * MINUTE + index * MINUTE + minutes * MINUTE,
          },
        ],
      })),
      ...['research-parent', 'research-child', 'caller-session'].map((session) => ({
        v: 1,
        session,
        kind: 'agent/step-phases',
        phases: [{ phase: 'tool:read', start: T - 250 * MINUTE, end: T - 20 * MINUTE }],
      })),
    ]
    writeFileSync(
      join(project, '.dsh', 'workflows', 'events', 'history.jsonl'),
      `${workflowLines.map((line) => JSON.stringify(line)).join('\n')}\n`,
    )
    for (const [name, session] of [
      ['owner', 'owner-work-1'],
      ['research', 'research-child'],
    ] as const) {
      writeFileSync(
        join(project, '.dsh', 'workflows', 'records', 'task-review', 'change', `${name}.json`),
        JSON.stringify({
          rule: 'task-review',
          change: 'change',
          phase: 'task',
          time: new Date(T - 30 * MINUTE).toISOString(),
          settledAt: new Date(T - 20 * MINUTE).toISOString(),
          session,
          runId: `review-${name}`,
        }),
      )
      writeFileSync(
        join(project, '.dsh', 'workflows', 'runs', `review-${name}.json`),
        JSON.stringify({
          id: `review-${name}`,
          definition: 'task-review',
          context: { name: 'change', taskId: 'task-1' },
          steps: [
            {
              phases: {
                requestedAt: new Date(T - 30 * MINUTE).toISOString(),
                verdictAt: new Date(T - 24 * MINUTE).toISOString(),
                settledAt: new Date(T - 20 * MINUTE).toISOString(),
              },
            },
          ],
        }),
      )
    }
    writeFileSync(
      join(project, '.vitest', 'json', 'output.json'),
      JSON.stringify({
        sessionId: 'owner-work-1',
        startTime: T - 15 * MINUTE,
        testResults: [
          {
            name: join(project, 'packages', 'a.test.ts'),
            startTime: T - 15 * MINUTE,
            endTime: T - 10 * MINUTE,
          },
          {
            name: join(project, 'packages', 'b.test.ts'),
            startTime: T - 14 * MINUTE,
            endTime: T - 10 * MINUTE,
          },
          {
            name: join(project, 'packages', 'research.test.ts'),
            sessionId: 'research-child',
            startTime: T - 50 * MINUTE,
            endTime: T - 20 * MINUTE,
          },
        ],
      }),
    )
    const observabilityEvidence: ProjectEvidenceApi = {
      collectProjectEvidence: async (evidenceQuery) => {
        const result = await collectProjectEvidence({
          query,
          root: evidenceQuery.root,
          from: evidenceQuery.from,
          to: evidenceQuery.to,
          ...(evidenceQuery.exclude === undefined ? {} : { exclude: evidenceQuery.exclude }),
        })
        return result as unknown as Awaited<
          ReturnType<ProjectEvidenceApi['collectProjectEvidence']>
        >
      },
    }
    const { tools } = makeHost({ observabilityEvidence, sessionQuery: query })
    const tool = tools.get('performance_evidence')
    expect(tool).toBeDefined()
    if (tool === undefined) return
    const projectBefore = fileSnapshot(project)
    const exec = hostExec('caller-session', T + 17 * MINUTE)
    const expectedBounds = {
      current: [T - DAY, T],
      previous: [T - 2 * DAY, T - DAY],
      recent: [T - 7 * DAY, T],
      historical: [T - 30 * DAY, T],
    } as const
    let current: AcceptedEvidence | undefined
    for (const label of ['current', 'previous', 'recent', 'historical'] as const) {
      const result = accepted(await tool.execute({ window: label }, exec))
      expect(result.window).toEqual({
        label,
        from: expectedBounds[label][0],
        to: expectedBounds[label][1],
      })
      if (label === 'current') current = result
    }
    if (current === undefined) throw new Error('current window missing')
    expect(current.mode).toBe('insufficient')
    const statuses = new Map(current.sources.map((source) => [source.source, source]))
    expect(statuses.get('sessions')).toMatchObject({ status: 'read' })
    expect(statuses.get('workflows')).toMatchObject({ status: 'read', observations: 3 })
    expect(statuses.get('reviews')).toMatchObject({ status: 'read', observations: 1 })
    expect(statuses.get('tests')).toMatchObject({ status: 'read', observations: 2 })
    expect(statuses.get('builds')).toMatchObject({ status: 'unavailable' })
    expect(statuses.get('ci')).toMatchObject({ status: 'unavailable' })
    expect(statuses.get('interactions')).toMatchObject({ status: 'unavailable' })
    expect(current.missing.map((entry) => entry.area)).toEqual(
      expect.arrayContaining(['ci', 'builds', 'interactions']),
    )
    const sessionCandidate = candidateOf(current, 'sessions:episode-duration')
    expect(sessionCandidate.samples).toBe(3)
    expect(sessionCandidate.occurrences).toBe(3)
    expect(sessionCandidate.percentiles?.p95).toBeLessThan(30 * MINUTE)
    const workflowCandidate = candidateOf(current, 'workflows:phase:tool:read')
    expect(workflowCandidate).toMatchObject({
      type: 'optimization',
      occurrences: 3,
      samples: 3,
      baseline: { source: 'comparable' },
    })
    expect(workflowCandidate.level).not.toBe('verified')
    expect(workflowCandidate.measuredExcessMs).toBeGreaterThan(0)
    expect(candidateOf(current, 'reviews:task-review:task')).toMatchObject({
      occurrences: 1,
      samples: 1,
    })
    const testCandidate = candidateOf(current, 'tests:vitest')
    expect(testCandidate.percentiles?.p95).toBeLessThan(10 * MINUTE)
    expect(current.omitted).toBeUndefined()
    const serialized = JSON.stringify(current)
    expect(serialized).not.toContain(project)
    expect(serialized).not.toContain('research-parent')
    expect(serialized).not.toContain('research-child')
    expect(serialized).not.toContain('owner-work-1')
    expect(serialized).not.toContain('caller-session')

    const confirmation = (basis: 'confirmed' | 'estimated') => ({
      candidateId: 'workflows:phase:tool:read',
      baseline: { durationMs: 6 * MINUTE, source: 'controlled', attainable: true, samples: 3 },
      ownerWaits: [
        { from: T - 12 * MINUTE, to: T, recoverableMs: 4 * MINUTE, basis, taskId: 'task-1' },
      ],
      taskGraphs: [
        {
          id: 'task-1',
          operations: [
            {
              id: 'review',
              durationMs: 12 * MINUTE,
              dependsOn: [],
              candidateId: 'workflows:phase:tool:read',
              baselineMs: 6 * MINUTE,
            },
          ],
        },
      ],
      factors: {
        Q: { score: 2, evidence: 'controlled coverage 1 with three independent runs' },
        A: { score: 2, evidence: 'isolated mechanism evidence ref:a' },
      },
      verification: 'compare review duration in the next comparable window',
      coverage: 1,
      tasks: ['task-1'],
    })
    for (const basis of ['confirmed', 'estimated'] as const) {
      const result = accepted(
        await tool.execute({ window: 'current', confirmations: [confirmation(basis)] }, exec),
      )
      expect(result.mode).toBe(basis)
      expect(candidateOf(result, 'workflows:phase:tool:read')).toMatchObject({
        type: 'optimization',
        level: 'verified',
        gate: [],
      })
    }
    const gapResult = accepted(
      await tool.execute(
        {
          window: 'current',
          confirmations: [
            {
              candidateId: 'workflows:phase:tool:read',
              gap: {
                id: 'gap',
                exposureMs: 0,
                blockedDecision: 'decide whether review admission latency has a reachable baseline',
                missingMeasurement: 'confirm review admission latency baseline',
                checkedSources: ['workflows'],
                acceptance: ['record three comparable runs in the next window'],
              },
            },
          ],
        },
        exec,
      ),
    )
    expect(candidateOf(gapResult, 'workflows:phase:tool:read')).toMatchObject({
      type: 'measurement-gap',
      gap: { exposureMs: (10 + 11 + 12) * MINUTE },
    })
    expect(fileSnapshot(project)).toEqual(projectBefore)
    expect(snapshot(dshHome)).toEqual({})
  })

  it('bootstraps and syncs a disabled job, tracks DAILY INTERVAL and DTSTART changes over completed windows, and stops removing only its task', async () => {
    const schedule = new StubSchedule()
    const writeRegistry = (jobs: unknown[]) => {
      mkdirSync(join(project, '.dsh'), { recursive: true })
      writeFileSync(
        join(project, '.dsh', 'backlog.json'),
        JSON.stringify({ checkout: automation, repository: 'owner/name', jobs }),
      )
    }
    writeRegistry([{ id: 'performance-tuning', enabled: false }])
    const disabled = parseBacklogConfig(
      readFileSync(join(project, '.dsh', 'backlog.json'), 'utf8'),
      project,
    )
    expect(disabled.jobs.find((job) => job.id === 'performance-tuning')?.enabled).toBe(false)
    const disabledPlan = await applyBacklogTasks({
      config: disabled,
      checkoutPath: automation,
      registryRoot: project,
      schedule,
    })
    expect(disabledPlan.created).not.toContain('performance-tuning')
    expect(schedule.tasks.some((task) => task.title === 'Backlog: performance-tuning')).toBe(false)

    writeRegistry([{ id: 'performance-tuning', enabled: true }])
    const enabled = parseBacklogConfig(
      readFileSync(join(project, '.dsh', 'backlog.json'), 'utf8'),
      project,
    )
    await copyRegistryToCheckout(project, automation)
    const bootstrap = await applyBacklogTasks({
      config: enabled,
      checkoutPath: automation,
      registryRoot: project,
      schedule,
    })
    expect(bootstrap.created).toContain('performance-tuning')
    const performanceTasks = () =>
      schedule.tasks.filter((task) => task.title === 'Backlog: performance-tuning')
    expect(performanceTasks()).toHaveLength(1)
    expect(performanceTasks()[0]).toMatchObject({
      rrule: 'DTSTART:20260101T030000Z\nRRULE:FREQ=DAILY',
      prompt: expect.stringContaining(
        backlogTaskMarker('performance-tuning', automation, registryIdOf(project)),
      ),
    })
    const repeated = await applyBacklogTasks({
      config: enabled,
      checkoutPath: automation,
      registryRoot: project,
      schedule,
    })
    expect(repeated.created).toEqual([])
    expect(performanceTasks()).toHaveLength(1)
    const projectBefore = fileSnapshot(project)
    const automationFilesBefore = fileSnapshot(automation)
    const { tools } = makeHost({ schedule })
    const windowTool = tools.get('performance_window')
    expect(windowTool).toBeDefined()
    if (windowTool === undefined) return

    const aligned = T - DAY
    const firstClaim = await windowTool.execute(
      { action: 'claim', runId: 'run-1', attempt: 'a1' },
      hostExec('session-1', aligned + 17 * MINUTE),
    )
    expect(firstClaim).toMatchObject({ ok: true, record: { instant: aligned, state: 'claimed' } })
    expect(
      await windowTool.execute(
        { action: 'complete', runId: 'run-1', attempt: 'a1', outcome: 'quiet', report: 'quiet-1' },
        hostExec('session-1', aligned + 18 * MINUTE),
      ),
    ).toMatchObject({ ok: true, record: { state: 'quiet' } })

    writeRegistry([
      {
        id: 'performance-tuning',
        enabled: true,
        rrule: 'DTSTART:20260101T030000Z\nRRULE:FREQ=DAILY;INTERVAL=2',
      },
    ])
    const intervalConfig = parseBacklogConfig(
      readFileSync(join(project, '.dsh', 'backlog.json'), 'utf8'),
      project,
    )
    await copyRegistryToCheckout(project, automation)
    const intervalPlan = await applyBacklogTasks({
      config: intervalConfig,
      checkoutPath: automation,
      registryRoot: project,
      schedule,
    })
    expect(intervalPlan.updated).toContain('performance-tuning')
    expect(performanceTasks()[0]?.rrule).toBe(
      'DTSTART:20260101T030000Z\nRRULE:FREQ=DAILY;INTERVAL=2',
    )
    const intervalClaim = await windowTool.execute(
      { action: 'claim', runId: 'run-2', attempt: 'a2' },
      hostExec('session-2', aligned + 2 * DAY + 17 * MINUTE),
    )
    expect(intervalClaim).toMatchObject({
      ok: true,
      record: { instant: aligned + 2 * DAY, state: 'claimed' },
    })
    expect(
      await windowTool.execute(
        { action: 'complete', runId: 'run-2', attempt: 'a2', outcome: 'quiet', report: 'quiet-2' },
        hostExec('session-2', aligned + 2 * DAY + 18 * MINUTE),
      ),
    ).toMatchObject({ ok: true, record: { state: 'quiet' } })

    const changedStart = Date.UTC(2026, 11, 20, 3)
    writeRegistry([
      {
        id: 'performance-tuning',
        enabled: true,
        rrule: 'DTSTART:20261220T030000Z\nRRULE:FREQ=DAILY',
      },
    ])
    const shiftedConfig = parseBacklogConfig(
      readFileSync(join(project, '.dsh', 'backlog.json'), 'utf8'),
      project,
    )
    await copyRegistryToCheckout(project, automation)
    const shiftedPlan = await applyBacklogTasks({
      config: shiftedConfig,
      checkoutPath: automation,
      registryRoot: project,
      schedule,
    })
    expect(shiftedPlan.updated).toContain('performance-tuning')
    expect(performanceTasks()[0]?.rrule).toBe('DTSTART:20261220T030000Z\nRRULE:FREQ=DAILY')
    const shiftedClaim = await windowTool.execute(
      { action: 'claim', runId: 'run-3', attempt: 'a3' },
      hostExec('session-3', changedStart + 17 * MINUTE),
    )
    expect(shiftedClaim).toMatchObject({
      ok: true,
      record: { instant: changedStart, state: 'claimed' },
    })
    expect(
      await windowTool.execute(
        { action: 'complete', runId: 'run-3', attempt: 'a3', outcome: 'quiet', report: 'quiet-3' },
        hostExec('session-3', changedStart + 18 * MINUTE),
      ),
    ).toMatchObject({ ok: true, record: { state: 'quiet' } })
    const records = await readPerformanceWindowRecords(automation)
    expect(
      records
        .map((record) => [record.instant, record.state])
        .sort((left, right) => Number(left[0]) - Number(right[0])),
    ).toEqual([
      [aligned, 'quiet'],
      [aligned + 2 * DAY, 'quiet'],
      [changedStart, 'quiet'],
    ])

    writeRegistry([{ id: 'performance-tuning', enabled: false }])
    const removedConfig = parseBacklogConfig(
      readFileSync(join(project, '.dsh', 'backlog.json'), 'utf8'),
      project,
    )
    await copyRegistryToCheckout(project, automation)
    const removedPlan = await applyBacklogTasks({
      config: removedConfig,
      checkoutPath: automation,
      registryRoot: project,
      schedule,
    })
    expect(removedPlan.removed).toContain('performance-tuning')
    expect(performanceTasks()).toHaveLength(0)
    expect(await readPerformanceWindowRecords(automation)).toHaveLength(3)
    const projectAfter = fileSnapshot(project)
    for (const [path, contents] of Object.entries(projectAfter)) {
      if (path === '.dsh/backlog.json') continue
      expect(contents).toBe(projectBefore[path])
    }
    expect(snapshot(dshHome)).toEqual({})
    const automationFilesAfter = fileSnapshot(automation)
    for (const [path, contents] of Object.entries(automationFilesAfter)) {
      if (
        path === '.dsh/.gitignore' ||
        path === '.dsh/backlog.json' ||
        path.startsWith('.dsh/backlog/')
      ) {
        continue
      }
      expect(contents).toBe(automationFilesBefore[path])
    }
  })

  it('replays a frozen draft from a fresh session, rejects unsafe content terminally, advances the next window, and refuses label collisions before tokens', async () => {
    const config = acceptanceConfig()
    await writeIdentity(automation, {
      appLogin: 'synthetic-app[bot]',
      ownerLogin: 'owner',
      monitorLogin: 'synthetic-app[bot]',
    })
    const projectBefore = fileSnapshot(project)
    const automationBefore = fileSnapshot(automation)
    const dshHomeBefore = snapshot(dshHome)
    const rig = acceptanceGithub()
    const tokens: string[] = []
    let currentNow = T + 19 * MINUTE
    const publishTool = publishToolFor(config, rig, tokens, () => currentNow)
    const title = canonicalTitleFor({
      type: 'optimization',
      component: 'Workflows',
      mechanism: 'eliminate repeated history verification',
    })
    const body =
      '## 1. Expected daily impact\n\nOwner wait declines by two minutes per day.\n\n## 6. Acceptance criteria\n\nComparable p95 stays under five minutes.'
    const labels = ['performance-optimization']
    const occurrence = performanceWindowKey(T)
    const digests = publicationDigests({ title, body, labels, occurrence })
    const intent = frozenIntent({
      title,
      fingerprint: performanceFingerprint(title),
      candidateId: 'winning',
      occurrence,
      runId: 'run-1',
      body,
      labels,
      bodyDigest: digests.bodyDigest,
      metadataDigest: digests.metadataDigest,
    })
    expect(
      await executePerformanceWindow(
        { action: 'claim', runId: 'run-1', attempt: 'a1', leaseTtlMs: 10 * MINUTE },
        context(T + 17 * MINUTE, 'session-1'),
      ),
    ).toMatchObject({ ok: true, record: { state: 'claimed', instant: T } })
    expect(
      await executePerformanceWindow(
        { action: 'freeze', runId: 'run-1', attempt: 'a1', intent },
        context(T + 18 * MINUTE, 'session-1'),
      ),
    ).toMatchObject({ ok: true, record: { state: 'pending' } })
    const second = await executePerformanceWindow(
      { action: 'claim', runId: 'run-2', attempt: 'b1', leaseTtlMs: 10 * MINUTE },
      context(T + 30 * MINUTE, 'session-2'),
    )
    expect(second).toMatchObject({
      ok: true,
      record: {
        state: 'pending',
        owner: { runId: 'run-2', attempt: 'b1', sessionId: 'session-2' },
        selection: intent,
      },
    })
    if (!second.ok || second.record?.selection === undefined) {
      throw new Error('pending frozen selection was not retained')
    }
    const stored = second.record.selection
    expect(stored).toMatchObject({ title, body, labels, occurrence })
    currentNow = T + 31 * MINUTE
    const published = await publishTool.execute(
      {
        job: 'performance-tuning',
        title: stored.title,
        body: stored.body,
        labels: stored.labels,
        occurrence: stored.occurrence,
        runId: stored.runId,
      },
      hostExec('session-2', currentNow),
    )
    expect(published).toMatchObject({ action: 'created', issue: 100 })
    expect(rig.issues).toHaveLength(1)
    expect(rig.issues[0]).toMatchObject({ title, state: 'OPEN', labels })
    expect(rig.issues[0]?.body.startsWith(body)).toBe(true)
    expect(tokens).toHaveLength(1)
    expect(
      await executePerformanceWindow(
        { action: 'complete', runId: 'run-2', attempt: 'b1', outcome: 'published' },
        { ...context(T + 32 * MINUTE, 'session-2'), confirmed: () => Promise.resolve(true) },
      ),
    ).toMatchObject({ ok: true, record: { state: 'published' } })
    const replay = await executePerformanceWindow(
      { action: 'claim', runId: 'run-3', attempt: 'c1' },
      context(T + 33 * MINUTE, 'session-3'),
    )
    expect(replay).toMatchObject({ ok: true, replayed: true, record: { state: 'published' } })
    currentNow = T + 34 * MINUTE
    const tokensBeforeReplay = tokens.length
    await expect(
      publishTool.execute(
        {
          job: 'performance-tuning',
          title: stored.title,
          body: stored.body,
          labels: stored.labels,
          occurrence: stored.occurrence,
          runId: stored.runId,
        },
        hostExec('session-3', currentNow),
      ),
    ).rejects.toThrow(/no frozen performance publication intent exists/u)
    expect(tokens).toHaveLength(tokensBeforeReplay)
    expect(rig.issues).toHaveLength(1)

    const day2 = T + DAY
    expect(
      await executePerformanceWindow(
        { action: 'claim', runId: 'run-4', attempt: 'd1' },
        context(day2 + 17 * MINUTE, 'session-4'),
      ),
    ).toMatchObject({ ok: true, record: { instant: day2, state: 'claimed' } })
    const unsafeTitle = canonicalTitleFor({
      type: 'optimization',
      component: 'Workflows',
      mechanism: 'remove redundant build cache',
    })
    const machinePath = ['C:', 'Users', 'private', 'project', 'file.ts'].join('\\')
    const unsafeBody = `## 1. Expected daily impact\n\nOpen ${machinePath} to inspect.`
    const unsafeOccurrence = performanceWindowKey(day2)
    const unsafeDigests = publicationDigests({
      title: unsafeTitle,
      body: unsafeBody,
      labels,
      occurrence: unsafeOccurrence,
    })
    const unsafeIntent = frozenIntent({
      window: { instant: day2, from: day2 - DAY, to: day2, label: 'current' },
      title: unsafeTitle,
      fingerprint: performanceFingerprint(unsafeTitle),
      candidateId: 'unsafe',
      occurrence: unsafeOccurrence,
      runId: 'run-4',
      body: unsafeBody,
      labels,
      bodyDigest: unsafeDigests.bodyDigest,
      metadataDigest: unsafeDigests.metadataDigest,
    })
    expect(
      await executePerformanceWindow(
        { action: 'freeze', runId: 'run-4', attempt: 'd1', intent: unsafeIntent },
        context(day2 + 18 * MINUTE, 'session-4'),
      ),
    ).toMatchObject({ ok: true, record: { state: 'pending' } })
    currentNow = day2 + 19 * MINUTE
    await expect(
      publishTool.execute(
        {
          job: 'performance-tuning',
          title: unsafeTitle,
          body: unsafeBody,
          labels,
          occurrence: unsafeOccurrence,
          runId: 'run-4',
        },
        hostExec('session-4', currentNow),
      ),
    ).rejects.toThrow(/machine path/u)
    expect(rig.issues).toHaveLength(1)
    const rejectedRecord = (await readPerformanceWindowRecords(automation)).find(
      (record) => record.instant === day2,
    )
    expect(rejectedRecord).toMatchObject({
      state: 'rejected',
      outcome: 'rejected',
      rejection: expect.stringContaining('machine path'),
      selection: { body: unsafeBody, title: unsafeTitle },
      researchSessions: expect.arrayContaining(['session-4']),
    })
    const day3 = T + 2 * DAY
    expect(
      await executePerformanceWindow(
        { action: 'claim', runId: 'run-5', attempt: 'e1' },
        context(day3 + 17 * MINUTE, 'session-5'),
      ),
    ).toMatchObject({ ok: true, record: { instant: day3, state: 'claimed' } })

    for (const [key, value] of [
      ['approval', 'Performance-Optimization'],
      ['explore', 'performance-optimization'],
    ] as const) {
      const collisionConfig = {
        ...parseBacklogConfig(
          JSON.stringify({
            checkout: automation,
            repository: 'owner/name',
            labels: { [key]: value },
            jobs: [{ id: 'performance-tuning', enabled: true }],
          }),
          project,
        ),
        checkoutPath: automation,
      }
      const collisionTokens: string[] = []
      const collisionCalls: string[][] = []
      const collisionTool = buildPublishTool({
        resolveRoot: () => automation,
        gh: {
          run: (_command, args) => {
            collisionCalls.push([...args])
            return Promise.resolve({ exitCode: 0, stdout: '[]', stderr: '' })
          },
        },
        token: async () => {
          collisionTokens.push('token')
          return 'ghs_app'
        },
        readConfig: () => collisionConfig,
        now: () => currentNow,
        guard: (input) => performancePublishGuard(input),
        authorizeOperation: (input) => performanceOperationGuard(input),
      })
      await expect(
        collisionTool.execute(
          {
            job: 'performance-tuning',
            title,
            body,
            labels,
            occurrence,
            runId: 'run-1',
          },
          hostExec('session-6', currentNow),
        ),
      ).rejects.toThrow(new RegExp(`labels\\.${key}`, 'u'))
      expect(collisionTokens).toHaveLength(0)
      expect(collisionCalls).toEqual([])
    }
    const draftTokens: string[] = []
    const draftCalls: string[][] = []
    const draftTool = buildPublishTool({
      resolveRoot: () => automation,
      gh: {
        run: (_command, args) => {
          draftCalls.push([...args])
          return Promise.resolve({ exitCode: 0, stdout: '[]', stderr: '' })
        },
      },
      token: async () => {
        draftTokens.push('token')
        return 'ghs_app'
      },
      readConfig: () => config,
      now: () => currentNow,
      guard: (input) => performancePublishGuard(input),
      authorizeOperation: (input) => performanceOperationGuard(input),
    })
    await expect(
      draftTool.execute(
        {
          job: 'performance-tuning',
          title,
          body,
          labels: [...labels, config.labels.approval],
          occurrence,
          runId: 'run-1',
        },
        hostExec('session-7', currentNow),
      ),
    ).rejects.toThrow(/owner label|approval/u)
    expect(draftTokens).toHaveLength(0)
    expect(draftCalls).toEqual([])

    expect(fileSnapshot(project)).toEqual(projectBefore)
    expect(snapshot(dshHome)).toEqual(dshHomeBefore)
    const automationAfter = fileSnapshot(automation)
    for (const [path, contents] of Object.entries(automationAfter)) {
      if (
        path === '.dsh/.gitignore' ||
        path === '.dsh/backlog.json' ||
        path.startsWith('.dsh/backlog/')
      ) {
        continue
      }
      expect(contents).toBe(automationBefore[path])
    }
    expect(readdirSync(join(automation, '.dsh', 'backlog', 'performance')).sort()).toEqual(
      [T, day2, day3].map((instant) => `${performanceWindowKey(instant)}.json`).sort(),
    )
    expect(readdirSync(join(project, '.dsh'))).not.toContain('backlog')
  })
})
