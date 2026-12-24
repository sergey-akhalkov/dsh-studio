import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { collectProjectUsageEvidence } from '../../plugin-observability/src/host/evidence.ts'
import { apply as applyObservability } from '../../plugin-observability/src/host/index.ts'
import type { Row } from '../../plugin-observability/src/host/rows.ts'
import {
  closer,
  FixtureQuery,
  session as fixtureSession,
  human,
  step,
} from '../../plugin-observability/test/fixtures/evidence.ts'
import type { CommandResult, CommandRunner } from '../src/host/command.ts'
import { parseBacklogConfig, resolveCheckoutPath } from '../src/host/config.ts'
import { buildPublishTool, type PublishInput } from '../src/host/publisher.ts'
import {
  applyBacklogTasks,
  backlogTaskMarker,
  registryIdOf,
  type ScheduleApi,
  type ScheduleTask,
} from '../src/host/schedule.ts'
import { writeIdentity, writeTaskBinding } from '../src/host/state.ts'
import {
  accountModes,
  allocateSubscription,
  costPerVerifiedResult,
  estimateComponentCost,
} from '../src/host/tokenomics-accounting.ts'
import {
  collectTokenomicsEvidence,
  type ProjectUsageResultShape,
  type TokenomicsEvidenceDeps,
  type TokenomicsEvidenceSource,
} from '../src/host/tokenomics-evidence.ts'
import {
  assertFrozenSelection,
  buildFrozenIntent,
  buildPublicDraft,
  buildRecurrenceComment,
  canonicalTitleFor,
  checkTokenomicsDisclosure,
  reconcileExistingWork,
  tokenomicsOperationGuard,
  tokenomicsPublishGuard,
  verifyTokenomicsFollowUp,
} from '../src/host/tokenomics-publication.ts'
import {
  evaluateGuardrails,
  qualifyCandidate,
  rankCandidates,
  selectFinding,
} from '../src/host/tokenomics-ranking.ts'
import { loadTokenomicsConfig, resolveTariff } from '../src/host/tokenomics-tariffs.ts'
import {
  executeTokenomicsWindow,
  readTokenomicsWindowRecords,
  recordTokenomicsRejection,
  type TokenomicsWindowContext,
  tokenomicsWindowDirectory,
} from '../src/host/tokenomics-window.ts'
import {
  DAY,
  HOUR,
  MINUTE,
  preservedGuardrails,
  SYNTHETIC_TARIFFS,
  syntheticUsage,
  T,
  TOKENOMICS_CONFIG,
  tokenomicsCandidate,
  tokenomicsGap,
} from './fixtures/tokenomics/index.ts'

const cleanups: Array<() => void> = []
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
        readdirSync(full)
        result[`${relative(root, full)}|dir`] = 'dir'
        walk(full)
      } catch {
        result[relative(root, full)] = readFileSync(full).toString('base64')
      }
    }
  }
  walk(root)
  return result
}

let previousDshHome: string | undefined
let base = ''
let dshHome = ''
let project = ''
let automation = ''
let seq = 0
type FixtureEvent = Parameters<typeof fixtureSession>[1][number]

beforeEach(() => {
  previousDshHome = process.env.DSH_HOME
  base = mkdtempSync(join(tmpdir(), 'tokenomics-acceptance-'))
  cleanups.push(() => rmSync(base, { recursive: true, force: true }))
  dshHome = join(base, 'dsh-home')
  project = join(base, 'main')
  automation = resolveCheckoutPath(project)
  mkdirSync(dshHome, { recursive: true })
  mkdirSync(join(project, '.dsh', 'workflows', 'runs'), { recursive: true })
  mkdirSync(automation, { recursive: true })
  writeFileSync(join(project, 'tracked.txt'), 'unchanged tracked content\n')
  writeFileSync(
    join(project, '.dsh', 'workflows', 'runs', 'synthetic-run.json'),
    '{"state":"completed"}',
  )
  writeFileSync(join(project, 'index.fixture'), 'index placeholder')
  process.env.DSH_HOME = dshHome
})

function event(type: string, data: Record<string, unknown>, time: number): FixtureEvent {
  seq += 1
  return { type, seq, time, data } as unknown as FixtureEvent
}

function message(
  at: number,
  input: number,
  options: {
    readonly output?: number
    readonly cacheRead?: number
    readonly cacheWrite?: number
    readonly provider?: string
    readonly model?: string
    readonly includeTotal?: boolean
    readonly omitUsage?: boolean
  } = {},
) {
  const output = options.output ?? 10
  const cacheRead = options.cacheRead ?? 0
  const cacheWrite = options.cacheWrite ?? 0
  return event(
    'assistant/message',
    {
      turn: 1,
      step: 1,
      ...(options.omitUsage === true
        ? {}
        : {
            usage: {
              inputTokens: input,
              cacheReadTokens: cacheRead,
              cacheWriteTokens: cacheWrite,
              outputTokens: output,
              ...(options.includeTotal === false
                ? {}
                : { totalTokens: input + cacheRead + cacheWrite + output }),
            },
          }),
      message: {
        role: 'assistant',
        source: {
          provider: options.provider ?? 'synthetic-provider',
          model: options.model ?? 'synthetic-model',
        },
      },
    },
    at,
  )
}

function attempt(
  at: number,
  id: string,
  input: number,
  kind: 'delta' | 'cumulative' | 'ambiguous',
) {
  return event(
    'assistant/attempt',
    {
      attemptId: id,
      semantics: kind,
      content: 'private synthetic attempt text never returned',
      stream: [
        { type: 'text', text: 'private synthetic attempt text never returned' },
        {
          type: 'usage',
          usage: {
            inputTokens: input,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: 1,
            totalTokens: input + 1,
          },
        },
      ],
    },
    at,
  )
}

function acceptanceConfig() {
  const parsed = parseBacklogConfig(
    JSON.stringify({ checkout: automation, jobs: [{ id: 'tokenomics', enabled: true, cap: 5 }] }),
    project,
  )
  return { ...parsed, checkoutPath: automation }
}

let latestContextNow = T + 17 * MINUTE

function context(overrides: Partial<TokenomicsWindowContext> = {}): TokenomicsWindowContext {
  latestContextNow = overrides.now ?? T + 17 * MINUTE
  return {
    checkoutPath: automation,
    config: { ...TOKENOMICS_CONFIG, checkoutPath: automation },
    callerPrompt: `Task ${backlogTaskMarker('tokenomics', automation, registryIdOf(project))}`,
    boundRoot: project,
    now: T + 17 * MINUTE,
    runStart: T + 17 * MINUTE,
    callerSessionId: 'acceptance-session',
    ...overrides,
  }
}

function usageSource(): TokenomicsEvidenceSource {
  return {
    collectProjectUsageEvidence: async (query) => {
      const result = await collectProjectUsageEvidence({
        query: new FixtureQuery(acceptanceSessions),
        root: query.root,
        from: query.from,
        to: query.to,
        ...(query.exclude === undefined ? {} : { exclude: query.exclude }),
        ...(query.include === undefined ? {} : { include: query.include }),
        ...(query.kind === undefined ? {} : { kind: query.kind }),
      })
      return result as unknown as ProjectUsageResultShape
    },
  }
}

const acceptanceSessions = Array.from({ length: 0 }, (_unused, index) =>
  fixtureSession(`placeholder-${String(index)}`, [], { cwd: '/placeholder' }),
)

function seedSessions() {
  const workEvents = [
    human(T - 3 * HOUR),
    ...step(1, T - 3 * HOUR, 10 * MINUTE),
    message(T - 2 * HOUR - 54 * MINUTE, 1_000_000, {
      cacheRead: 2_000_000,
      cacheWrite: 0,
      output: 250_000,
      includeTotal: false,
    }),
    attempt(T - 2 * HOUR - 50 * MINUTE, 'failed-attempt', 100, 'delta'),
    attempt(T - 2 * HOUR - 49 * MINUTE, 'ambiguous-attempt', 7, 'ambiguous'),
    closer('completed', T - 2 * HOUR - 30 * MINUTE),
  ]
  const childOwn = [
    event('step/start', { turn: 2, step: 1 }, T - 2 * HOUR - 40 * MINUTE),
    message(T - 2 * HOUR - 39 * MINUTE, 50_000, { output: 1000 }),
  ]
  const work1 = fixtureSession('work-1', workEvents, { cwd: project })
  const child = fixtureSession('child-1', [...workEvents, ...childOwn], {
    cwd: project,
    parent: 'work-1',
    inheritedEventCount: workEvents.length,
  })
  const work2 = fixtureSession(
    'work-2',
    [
      human(T - 2 * HOUR),
      ...step(1, T - 2 * HOUR, 5 * MINUTE),
      message(T - 2 * HOUR + MINUTE, 10_000, {
        provider: 'codex',
        model: 'codex-default',
        output: 100,
      }),
      message(T - 2 * HOUR + 2 * MINUTE, 5_000, {
        omitUsage: true,
        output: 0,
        provider: 'synthetic-extra',
        model: 'synthetic-extra-model',
      }),
      closer('completed', T - 2 * HOUR + 4 * MINUTE),
    ],
    { cwd: project },
  )
  const orphan = fixtureSession(
    'orphan-child',
    [
      ...step(1, T - HOUR, 2 * MINUTE),
      message(T - HOUR + MINUTE, 1000, { output: 100 }),
      closer('completed', T - HOUR + 2 * MINUTE),
    ],
    { cwd: project, parent: 'missing-parent' },
  )
  const old = fixtureSession(
    'old-work',
    [
      human(T - 30 * HOUR),
      ...step(1, T - 30 * HOUR, 3 * MINUTE),
      message(T - 30 * HOUR + MINUTE, 500),
      closer('completed', T - 30 * HOUR + 2 * MINUTE),
    ],
    { cwd: project },
  )
  const research = fixtureSession(
    'research-1',
    [
      human(T + 2 * MINUTE),
      ...step(1, T + 2 * MINUTE, 2 * MINUTE),
      message(T + 3 * MINUTE, 900),
      closer('completed', T + 4 * MINUTE),
    ],
    { cwd: automation },
  )
  const researchChild = fixtureSession(
    'research-child',
    [
      ...step(1, T + 2 * MINUTE + 30_000, MINUTE),
      message(T + 3 * MINUTE + 30_000, 50),
      closer('completed', T + 4 * MINUTE),
    ],
    { cwd: automation, parent: 'research-1' },
  )
  return [work1, child, work2, orphan, old, research, researchChild]
}

describe('tokenomics isolated acceptance: collection and accounting', () => {
  it('exercises all three measurement modes, four components, tariffs, boundaries, subscription limits, attempts, unlinked children, adjacent windows, and insufficient outcomes', async () => {
    const sessions = seedSessions()
    acceptanceSessions.splice(0, acceptanceSessions.length, ...sessions)
    writeFileSync(
      join(project, '.dsh', 'tokenomics.json'),
      JSON.stringify({
        tariffs: [
          {
            provider: 'synthetic-provider',
            model: 'synthetic-model',
            billingMode: 'metered',
            currency: 'SYN',
            effectiveFrom: '2026-01-01T00:00:00Z',
            effectiveTo: '2026-12-14T03:00:00Z',
            inputPerMillion: 2,
            cacheReadPerMillion: 0.5,
            cacheWritePerMillion: 3,
            outputPerMillion: 8,
          },
          {
            provider: 'synthetic-provider',
            model: 'synthetic-model',
            billingMode: 'metered',
            currency: 'SYN',
            effectiveFrom: '2026-12-14T03:00:00Z',
            inputPerMillion: 4,
            cacheReadPerMillion: 1,
            cacheWritePerMillion: 6,
            outputPerMillion: 16,
          },
        ],
      }),
    )
    await writeIdentity(automation, {
      appLogin: 'synthetic-app[bot]',
      ownerLogin: 'owner',
      monitorLogin: 'synthetic-app[bot]',
    })
    await writeTaskBinding(automation, {
      checkout: automation,
      mainRoot: project,
      jobs: { tokenomics: 'task-1' },
    })
    const mainBefore = snapshot(project)
    const deps = {
      boundRoot: project,
      automationCheckout: automation,
      config: {
        ...TOKENOMICS_CONFIG,
        checkoutPath: automation,
        jobs: [{ ...TOKENOMICS_CONFIG.jobs[0]!, cap: 5 }],
      },
      callerPrompt: context().callerPrompt,
      callerSessionId: 'research-1',
      now: T + 17 * MINUTE,
      runStart: T + 17 * MINUTE,
      isDirectory: () => true,
      loadRecords: async () => [],
      loadResearchSessions: async () => ['research-1'],
      loadTariffs: loadTokenomicsConfig,
      source: usageSource(),
    }
    const current = await collectTokenomicsEvidence({ window: 'current' }, deps)
    expect(current.ok).toBe(true)
    if (!current.ok) return
    expect(current.mode).toBe('estimated')
    expect(current.window).toEqual({ from: T - DAY, to: T, label: 'current' })
    const usage = current.usage as {
      components: {
        inputTokens: number
        cacheReadTokens: number
        cacheWriteTokens: number
        outputTokens: number
        messages: number
        completeMessages: number
      }
      attempts: {
        attributed: { inputTokens: number }
        unresolved: { inputTokens: number }
        independentDeltas: number
        ambiguous: number
      }
      byRoute: Array<{ provider?: string; model?: string; resolved: boolean }>
    }
    expect(usage.components).toMatchObject({
      inputTokens: 1_000_000 + 50_000 + 10_000,
      cacheReadTokens: 2_000_000,
      cacheWriteTokens: 0,
      outputTokens: 250_000 + 1000 + 100,
    })
    expect(usage.components.messages).toBeGreaterThan(usage.components.completeMessages)
    expect(
      usage.byRoute.some(
        (route) =>
          route.provider === 'synthetic-provider' &&
          route.model === 'synthetic-model' &&
          route.resolved,
      ),
    ).toBe(true)
    expect(usage.byRoute.some((route) => route.model === 'codex-default' && !route.resolved)).toBe(
      true,
    )
    expect(usage.attempts.independentDeltas).toBe(1)
    expect(usage.attempts.ambiguous).toBe(1)
    expect(usage.attempts.unresolved.inputTokens).toBe(7)
    expect(usage.attempts.attributed.inputTokens).toBe(100)
    const cost = current.cost as {
      mode: string
      unknown: string[]
      totals: Array<{ mode: string; currency?: string; amount: number }>
    }
    expect(cost.mode).toBe('estimated')
    expect(cost.unknown.length).toBeGreaterThan(0)
    const outcomes = current.outcomes as {
      verifiedResult: number
      percentiles: { tokensPerEpisode: { p50?: number } }
    }
    expect(outcomes.verifiedResult).toBe(0)
    const effectiveness = current.effectiveness as { known: boolean; reason: string }
    expect(effectiveness.known).toBe(false)
    expect(effectiveness.reason).toMatch(/horizon|zero verified results|insufficient|unsupported/u)
    const candidates = current.candidates as Array<{
      type: string
      gap?: { missingMeasurement: string; observedExposure: number; savings: string }
    }>
    expect(
      candidates.some(
        (candidate) =>
          candidate.type === 'measurement-gap' &&
          candidate.gap?.missingMeasurement.includes('child') === true,
      ),
    ).toBe(true)
    expect(JSON.stringify(current)).not.toContain('private synthetic attempt text')
    const research = current.research as {
      available: boolean
      partial: boolean
      cutoff: number
      usage: { inputTokens: number; outputTokens: number }
      netSaving: string
    }
    expect(research).toMatchObject({
      available: true,
      partial: true,
      cutoff: T + 17 * MINUTE,
      netSaving: 'unknown',
    })
    expect(research.usage.inputTokens).toBe(950)
    expect(research.usage.outputTokens).toBe(20)

    // Adjacent windows reconcile; research stays outside the workload in both.
    const previous = await collectTokenomicsEvidence({ window: 'previous' }, deps)
    const recent = await collectTokenomicsEvidence({ window: 'recent' }, deps)
    expect(previous.ok && recent.ok).toBe(true)
    if (!previous.ok || !recent.ok) return
    const inputOf = (value: Record<string, unknown>) =>
      (value.usage as { components: { inputTokens: number } }).components.inputTokens
    expect(inputOf(previous as unknown as Record<string, unknown>)).toBe(500)
    expect(
      inputOf(current as unknown as Record<string, unknown>) +
        inputOf(previous as unknown as Record<string, unknown>),
    ).toBe(inputOf(recent as unknown as Record<string, unknown>))

    // Three modes: confirmed billed precedence, estimated tariff, and resource-only.
    const modes = accountModes({
      billed: [
        { amount: 12, currency: 'SYN', population: 'pop', attributable: true, confirmed: true },
      ],
      estimated: [{ amount: 7, currency: 'SYN', population: 'pop', complete: true }],
      resource: [{ amount: 1000, unit: 'tokens', population: 'pop' }],
    })
    expect(modes.mode).toBe('billed')
    expect(modes.entries.some((entry) => entry.mode === 'estimated')).toBe(false)
    const resourceOnly = accountModes({ resource: [{ amount: 42, unit: 'tokens' }] })
    expect(resourceOnly.mode).toBe('resource')
    // Mixed routes, missing fields, explicit zeros, and tariff boundaries.
    expect(
      estimateComponentCost(syntheticUsage({ W: 0 }), {
        inputPerMillion: 2,
        cacheReadPerMillion: 0.5,
        outputPerMillion: 8,
        currency: 'SYN',
      }),
    ).toMatchObject({ ok: true })
    expect(
      estimateComponentCost(syntheticUsage({ W: undefined }), SYNTHETIC_TARIFFS[1]!),
    ).toMatchObject({ ok: false })
    const tariffAtBoundary = resolveTariff(
      [
        {
          provider: 'p',
          model: 'm',
          billingMode: 'metered',
          currency: 'SYN',
          effectiveFrom: '2026-01-01T00:00:00Z',
          effectiveTo: '2026-12-14T03:00:00Z',
          inputPerMillion: 1,
        },
        {
          provider: 'p',
          model: 'm',
          billingMode: 'metered',
          currency: 'SYN',
          effectiveFrom: '2026-12-14T03:00:00Z',
          inputPerMillion: 2,
        },
      ],
      { provider: 'p', model: 'm' },
      Date.UTC(2026, 11, 14, 3),
    )
    expect(tariffAtBoundary.ok && tariffAtBoundary.tariff.inputPerMillion).toBe(2)
    const subscription = allocateSubscription({
      subscriptionAmount: 100,
      currency: 'SYN',
      allocationBasis: 'task-minutes',
      billingPeriodFrom: '2026-12-01T00:00:00Z',
      billingPeriodTo: '2027-01-01T00:00:00Z',
      billingPeriodQuotaUnits: 10_000,
      observedPeriodFrom: '2026-12-01T00:00:00Z',
      observedPeriodTo: '2027-01-01T00:00:00Z',
      taskQuotaUnits: 250,
      taskBasis: 'task-minutes',
      quotaUnit: 'quota-units',
      taskUnit: 'quota-units',
    })
    expect(subscription).toMatchObject({
      ok: true,
      allocatedCost: 2.5,
      isAllocation: true,
      confirmedPaymentSaving: false,
    })
    expect(
      allocateSubscription({
        subscriptionAmount: 100,
        allocationBasis: 'task-minutes',
        billingPeriodFrom: '2026-12-01T00:00:00Z',
        billingPeriodTo: '2027-01-01T00:00:00Z',
        billingPeriodQuotaUnits: 0,
      }),
    ).toMatchObject({ ok: false })
    // Insufficient outcome evidence and incompatible cohorts remain unknown.
    const insufficient = costPerVerifiedResult({
      episodes: [
        {
          id: 'one',
          start: T - HOUR,
          completedAt: T - 30 * MINUTE,
          outcome: 'completed',
          checkpoints: [{ outcome: 'done', verifiedCount: 1 }],
        },
      ],
      attempts: [{ episodeId: 'one', cost: 5, mode: 'estimated', unit: 'SYN' }],
      cohort: { from: T - 7 * DAY, to: T, mode: 'estimated', unit: 'SYN' },
    })
    expect(insufficient).toMatchObject({ ok: false, reason: 'insufficient-observations' })
    const unknown = costPerVerifiedResult({
      episodes: [],
      cohort: { from: T - 7 * DAY, to: T, mode: 'resource', unit: 'tokens' },
    })
    expect(unknown).toMatchObject({ ok: false, reason: 'zero-verified-results' })
    expect(
      checkTokenomicsDisclosure({
        body: 'Resource use fell 20% relative; see docs/contributing.md.',
        mode: 'resource',
      }),
    ).toEqual({ ok: true })
    expect(snapshot(project)).toEqual(mainBefore)
    expect(readdirSync(dshHome)).toEqual([])
  })
})

interface StubTask {
  id: string
  title: string
  prompt: string
  rrule: string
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
    return task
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
    if (request.action === 'delete')
      this.tasks = this.tasks.filter((task) => task.id !== request.id)
    else {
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
  let loseNextCreate = false
  let failAfterComment = false
  let lastWasComment = false
  const runner: CommandRunner = {
    run: (_command, args): Promise<CommandResult> => {
      calls.push([...args])
      if (lastWasComment && args[1] === 'view' && failAfterComment) {
        lastWasComment = false
        failAfterComment = false
        return Promise.resolve({ exitCode: 1, stdout: '', stderr: 'could not be read back' })
      }
      lastWasComment = false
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
        if (loseNextCreate) {
          loseNextCreate = false
          return Promise.resolve({ exitCode: 1, stdout: '', stderr: 'lost create response' })
        }
        return Promise.resolve({
          exitCode: 0,
          stdout: `https://github.com/owner/name/issues/${String(number)}`,
          stderr: '',
        })
      }
      if (args[0] === 'issue' && args[1] === 'view') {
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
        lastWasComment = true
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
            )
              issue.labels.push(args[index + 1] ?? '')
          }
        }
        return Promise.resolve({ exitCode: 0, stdout: 'ok', stderr: '' })
      }
      return Promise.resolve({ exitCode: 1, stdout: '', stderr: `unsupported ${args.join(' ')}` })
    },
  }
  return {
    runner,
    calls,
    issues,
    loseNextCreate: () => {
      loseNextCreate = true
    },
    failNextReadbackAfterComment: () => {
      failAfterComment = true
    },
  }
}

function publishToolFor(root: string, rig: ReturnType<typeof acceptanceGithub>, tokens: string[]) {
  return buildPublishTool({
    resolveRoot: () => root,
    gh: rig.runner,
    token: async () => {
      tokens.push('token')
      return 'ghs_app'
    },
    readConfig: () => ({ ...TOKENOMICS_CONFIG, checkoutPath: root }) as PublishInput['config'],
    now: () => latestContextNow,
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

function execFor(runId: string): ToolRunContext {
  return {
    signal: new AbortController().signal,
    agent: { id: runId },
  } as unknown as ToolRunContext
}

describe('tokenomics isolated acceptance: schedule, windows, publication, and follow-up', () => {
  it('supports disabled/bootstrap/sync with a stubbed schedule and keeps private state out of the main project', async () => {
    await writeIdentity(automation, {
      appLogin: 'synthetic-app[bot]',
      ownerLogin: 'owner',
      monitorLogin: 'synthetic-app[bot]',
    })
    const schedule = new StubSchedule()
    const mainBefore = snapshot(project)
    const disabled = parseBacklogConfig(JSON.stringify({ checkout: automation }), project)
    const disabledPlan = await applyBacklogTasks({
      config: disabled,
      checkoutPath: automation,
      registryRoot: project,
      schedule,
    })
    expect(disabled.jobs.find((job) => job.id === 'tokenomics')?.enabled).toBe(false)
    expect(disabledPlan.tasks.some((task) => task.title === 'Backlog: tokenomics')).toBe(false)
    expect(schedule.tasks.some((task) => task.title === 'Backlog: tokenomics')).toBe(false)
    const enabled = acceptanceConfig()
    const bootstrap = await applyBacklogTasks({
      config: enabled,
      checkoutPath: automation,
      registryRoot: project,
      schedule,
    })
    expect(bootstrap.created.filter((id) => id === 'tokenomics')).toEqual(['tokenomics'])
    const tokenomicsTask = schedule.tasks.find((task) => task.title === 'Backlog: tokenomics')
    expect(tokenomicsTask?.rrule).toBe('DTSTART:20260101T040000Z\nRRULE:FREQ=DAILY')
    expect(tokenomicsTask?.prompt).toContain(tokenomicsMarkerForAutomation())
    expect(schedule.tasks.filter((task) => task.title === 'Backlog: tokenomics')).toHaveLength(1)
    const repeat = await applyBacklogTasks({
      config: enabled,
      checkoutPath: automation,
      registryRoot: project,
      schedule,
    })
    expect(repeat.created).toEqual([])
    expect(snapshot(project)).toEqual(mainBefore)
    expect(snapshot(dshHome)).toEqual({})
  })

  it('covers both finding types, guardrail regressions, quiet, recurrence, concurrency, lost response, failed read-back, commercial rejection, replay, and follow-up with at most one finding per window', async () => {
    await writeIdentity(automation, {
      appLogin: 'synthetic-app[bot]',
      ownerLogin: 'owner',
      monitorLogin: 'synthetic-app[bot]',
    })
    await writeTaskBinding(automation, {
      checkout: automation,
      mainRoot: project,
      jobs: { tokenomics: 'task-1' },
    })
    mkdirSync(join(automation, '.dsh', 'backlog', 'approvals'), { recursive: true })
    writeFileSync(
      join(automation, '.dsh', 'backlog', 'approvals', '42.json'),
      '{"approval":"sentinel"}',
    )
    const approvalsBefore = readFileSync(
      join(automation, '.dsh', 'backlog', 'approvals', '42.json'),
      'utf8',
    )
    const mainBefore = snapshot(project)
    const rig = acceptanceGithub()
    const tokens: string[] = []
    const tool = publishToolFor(automation, rig, tokens)

    // Concurrent delivery of the same occurrence: only one claim holder.
    const first = await executeTokenomicsWindow(
      { action: 'claim', runId: 'run-a', attempt: 'attempt-a', leaseTtlMs: 4 * HOUR },
      context({ now: T + 5 * MINUTE, callerSessionId: 'run-a' }),
    )
    expect(first.ok).toBe(true)
    const competitor = await executeTokenomicsWindow(
      { action: 'claim', runId: 'run-b', attempt: 'attempt-b' },
      context({ now: T + 6 * MINUTE, callerSessionId: 'run-b' }),
    )
    expect(competitor).toMatchObject({ ok: false, reason: 'window-claimed' })
    // Quiet window and replay.
    const quiet = await executeTokenomicsWindow(
      {
        action: 'complete',
        runId: 'run-a',
        attempt: 'attempt-a',
        outcome: 'quiet',
        report: 'quiet-private-report',
      },
      context({ now: T + 7 * MINUTE, callerSessionId: 'run-a' }),
    )
    expect(quiet.ok).toBe(true)
    const quietReplay = await executeTokenomicsWindow(
      { action: 'claim', runId: 'fresh' },
      context({ now: T + 15 * MINUTE, callerSessionId: 'fresh' }),
    )
    expect(quietReplay).toMatchObject({ ok: true, replayed: true, record: { state: 'quiet' } })

    // Guardrail regressions block verified optimization: lower spend with higher CPVR, abandonment, and slower active time.
    const regressed = evaluateGuardrails({
      scorecards: [
        {
          rowId: 'row',
          label: 'synthetic',
          matched: true,
          deltas: { verifiedShare: 0, activeMinutesP50: 4 },
          treated: { n: 10 },
          control: { n: 10 },
        },
      ],
      completion: {
        verifiedBefore: 0.5,
        verifiedAfter: 0.7,
        overallBefore: 0.6,
        overallAfter: 0.4,
        failedBefore: 0.1,
        failedAfter: 0.2,
        cutBefore: 0.05,
        cutAfter: 0.05,
      },
      activeTime: { beforeP50: 10, afterP50: 14, beforeP90: 20, afterP90: 30 },
      verificationPreserved: true,
      ownerIntervention: { before: 1, after: 1 },
      processEffort: { before: 2, after: 2 },
      costPerVerifiedResult: { before: 10, after: 12 },
      workloadComparable: true,
      routeComparable: true,
      tariffComparable: true,
      cacheComparable: true,
      mechanismDemonstrated: true,
    })
    expect(regressed.preserved).toBe(false)
    expect(regressed.regressed).toBe(true)
    const blocked = tokenomicsCandidate({
      id: 'blocked-opt',
      guardrails: preservedGuardrails().map((entry) =>
        entry.name === 'overall-completion' ? { ...entry, status: 'regressed' } : entry,
      ),
    })
    expect(qualifyCandidate(blocked).level).not.toBe('verified')
    expect(selectFinding({ ranking: rankCandidates([blocked]) }).outcome).toBe('quiet')

    // Both finding types: verified optimization and qualifying measurement gap.
    const optimizationCandidate = tokenomicsCandidate({ id: 'verified-opt' })
    const optimizationTitle = canonicalTitleFor({
      type: 'optimization',
      component: optimizationCandidate.component,
      mechanism: optimizationCandidate.mechanism,
    })
    const optimizationDraft = buildPublicDraft({
      type: 'optimization',
      mode: 'resource',
      unit: 'tokens/day',
      component: optimizationCandidate.component,
      mechanism: optimizationCandidate.mechanism,
      impact: {
        supportedSaving: '1200 tokens/day',
        affectedResults: 5,
        rank: 1,
        totalRanked: 1,
        evidenceQuality: 'verified',
        causeConfidence: 'controlled',
      },
      selection: {
        rationale: 'Highest verified resource saving.',
        candidates: [
          { label: 'Candidate A', summary: 'repeated context', impact: '1200 tokens/day' },
        ],
      },
      evidence: {
        window: { from: '2026-12-07T04:00:00Z', to: '2026-12-14T04:00:00Z', label: 'recent' },
        occurrences: 5,
        independentSamples: 3,
        coverage: '100%',
        baselineProvenance: 'controlled',
        calculationMethod: 'observed minus baseline',
        publicSafeValues: '1200 tokens/day',
      },
      cause: 'Unchanged context was repeatedly transmitted.',
      direction: 'Reuse unchanged context for the next comparable work.',
      acceptance: ['cost per verified result falls over seven comparable days'],
      guardrails: ['verified completion preserved', 'active time p50 and p90 preserved'],
    })
    expect(optimizationTitle).toContain('[Tokenomics][Optimize]')
    const gap = tokenomicsGap({
      id: 'child-gap',
      observedExposure: 5000,
      blockedDecision: 'decide child attribution',
    })
    const gapCandidate = tokenomicsCandidate({
      id: 'gap-cand',
      type: 'measurement-gap',
      mechanism: gap.missingMeasurement,
      missingMeasurement: gap.missingMeasurement,
      gap,
    })
    const gapSelection = selectFinding({ ranking: rankCandidates([gapCandidate]), gaps: [gap] })
    expect(gapSelection.outcome).toBe('measurement-gap')
    const measurementDraft = buildPublicDraft({
      type: 'measurement-gap',
      mode: 'resource',
      unit: 'tokens',
      component: 'Observability',
      mechanism: gap.missingMeasurement,
      missingMeasurement: gap.missingMeasurement,
      impact: {
        observedExposure: '5000 tokens',
        affectedResults: 49,
        rank: 1,
        totalRanked: 1,
        evidenceQuality: 'observed',
        causeConfidence: 'unknown',
      },
      selection: { rationale: 'Observed exposure blocks a decision.', candidates: [] },
      evidence: {
        window: { from: '2026-12-07T04:00:00Z', to: '2026-12-14T04:00:00Z', label: 'recent' },
        coverage: 'coverage limitations listed',
        observedExposure: '5000 tokens',
      },
      cause: 'Unresolved child sessions carry recorded consumption.',
      direction:
        'Capture the smallest durable relationship linking a child launch to its originating operation.',
      acceptance: ['attribute parallel children and adjacent windows exactly once'],
      guardrails: ['no child content is published'],
    })
    expect(measurementDraft.body).toContain('Recoverable savings: unknown')

    // Quiet replay does not reconsider; day 2 creates the canonical optimization issue.
    const day2 = T + DAY
    const claim2 = await executeTokenomicsWindow(
      { action: 'claim', runId: 'run-create', attempt: 'attempt-create', leaseTtlMs: 4 * HOUR },
      context({
        now: day2 + 17 * MINUTE,
        runStart: day2 + 17 * MINUTE,
        callerSessionId: 'run-create',
      }),
    )
    expect(claim2.ok).toBe(true)
    if (!claim2.ok) return
    const intentCreate = buildFrozenIntent({
      window: { instant: claim2.record!.instant, from: day2 - DAY, to: day2, label: 'current' },
      mode: 'resource',
      type: 'optimization',
      candidateId: optimizationCandidate.id,
      title: optimizationDraft.title,
      runId: 'run-create',
      intent: 'create',
      body: optimizationDraft.body,
      labels: optimizationDraft.labels,
    })
    const frozenCreate = await executeTokenomicsWindow(
      { action: 'freeze', runId: 'run-create', attempt: 'attempt-create', intent: intentCreate },
      context({ now: day2 + 18 * MINUTE, callerSessionId: 'run-create' }),
    )
    expect(frozenCreate.ok).toBe(true)
    expect(
      await assertFrozenSelection({
        root: automation,
        config: acceptanceConfig(),
        jobId: 'tokenomics',
        title: intentCreate.title,
        body: intentCreate.body,
        labels: ['tokenomics'],
        occurrence: intentCreate.occurrence,
        runId: 'run-create',
        callerSessionId: 'run-create',
        now: day2 + 18 * MINUTE,
      }),
    ).toMatchObject({ ok: true })
    const created = await tool.execute(
      {
        job: 'tokenomics',
        title: intentCreate.title,
        body: intentCreate.body,
        labels: ['tokenomics'],
        occurrence: intentCreate.occurrence,
      },
      execFor('run-create'),
    )
    expect(created).toMatchObject({ action: 'created', issue: 100 })
    const published2 = await executeTokenomicsWindow(
      { action: 'complete', runId: 'run-create', attempt: 'attempt-create', outcome: 'published' },
      context({ now: day2 + 20 * MINUTE, callerSessionId: 'run-create' }),
    )
    expect(published2.ok).toBe(true)
    expect(tokens).toHaveLength(1)

    // Day 3: canonical recurrence is a comment, consuming the window allowance even with cap 5.
    const day3 = T + 2 * DAY
    const claim3 = await executeTokenomicsWindow(
      { action: 'claim', runId: 'run-comment', attempt: 'attempt-comment', leaseTtlMs: 4 * HOUR },
      context({
        now: day3 + 17 * MINUTE,
        runStart: day3 + 17 * MINUTE,
        callerSessionId: 'run-comment',
      }),
    )
    expect(claim3.ok).toBe(true)
    if (!claim3.ok) return
    const existingIssue = rig.issues.find((issue) => issue.number === 100)
    if (existingIssue === undefined) throw new Error('created issue missing')
    const reconciled = reconcileExistingWork(optimizationCandidate, {
      issues: [
        {
          number: existingIssue.number,
          title: existingIssue.title,
          body: existingIssue.body,
          appAuthor: true,
          author: existingIssue.author.login,
          state: 'OPEN',
          labels: existingIssue.labels,
        },
      ],
      appLogin: 'synthetic-app@[bot]',
    })
    expect(reconciled).toMatchObject({ status: 'full', action: 'comment', canonicalIssue: 100 })
    const recurrenceBody = buildRecurrenceComment({
      type: 'optimization',
      metrics: [{ label: 'Tokens/day', previous: '1400', current: '1200', delta: '-200' }],
      affectedResults: { previous: 5, current: 5, delta: 0 },
      coverageDelta: 'unchanged',
    })
    const intentComment = buildFrozenIntent({
      window: { instant: claim3.record!.instant, from: day3 - DAY, to: day3, label: 'current' },
      mode: 'resource',
      type: 'optimization',
      candidateId: optimizationCandidate.id,
      title: optimizationDraft.title,
      runId: 'run-comment',
      intent: 'comment',
      body: recurrenceBody,
      labels: ['tokenomics'],
    })
    await executeTokenomicsWindow(
      { action: 'freeze', runId: 'run-comment', attempt: 'attempt-comment', intent: intentComment },
      context({ now: day3 + 18 * MINUTE, callerSessionId: 'run-comment' }),
    )
    const commented = await tool.execute(
      {
        job: 'tokenomics',
        title: intentComment.title,
        body: intentComment.body,
        labels: ['tokenomics'],
        occurrence: intentComment.occurrence,
      },
      execFor('run-comment'),
    )
    expect(commented).toMatchObject({ action: 'commented', issue: 100 })
    expect(existingIssue.comments).toHaveLength(1)
    expect(
      (
        await executeTokenomicsWindow(
          {
            action: 'complete',
            runId: 'run-comment',
            attempt: 'attempt-comment',
            outcome: 'published',
          },
          context({ now: day3 + 20 * MINUTE, callerSessionId: 'run-comment' }),
        )
      ).ok,
    ).toBe(true)
    await expect(
      tool.execute(
        {
          job: 'tokenomics',
          title: intentComment.title,
          body: intentComment.body,
          labels: ['tokenomics'],
          occurrence: intentComment.occurrence,
        },
        execFor('run-comment'),
      ),
    ).rejects.toThrow(/no frozen tokenomics publication intent/u)
    expect(existingIssue.comments).toHaveLength(1)

    // Day 4: a lost create response stays pending; retry reconciles one create with no duplicate comment.
    const day4 = T + 3 * DAY
    const claim4 = await executeTokenomicsWindow(
      { action: 'claim', runId: 'run-lost', attempt: 'attempt-lost', leaseTtlMs: 4 * HOUR },
      context({
        now: day4 + 17 * MINUTE,
        runStart: day4 + 17 * MINUTE,
        callerSessionId: 'run-lost',
      }),
    )
    expect(claim4.ok).toBe(true)
    if (!claim4.ok) return
    const secondTitle = canonicalTitleFor({
      type: 'optimization',
      component: 'Observability',
      mechanism: 'avoid repeated recomputation',
    })
    const secondBody = optimizationDraft.body
    const intentLost = buildFrozenIntent({
      window: { instant: claim4.record!.instant, from: day4 - DAY, to: day4, label: 'current' },
      mode: 'resource',
      type: 'optimization',
      candidateId: 'second-opt',
      title: secondTitle,
      runId: 'run-lost',
      intent: 'create',
      body: secondBody,
      labels: ['tokenomics'],
    })
    await executeTokenomicsWindow(
      { action: 'freeze', runId: 'run-lost', attempt: 'attempt-lost', intent: intentLost },
      context({ now: day4 + 18 * MINUTE, callerSessionId: 'run-lost' }),
    )
    rig.loseNextCreate()
    await expect(
      tool.execute(
        {
          job: 'tokenomics',
          title: intentLost.title,
          body: intentLost.body,
          labels: ['tokenomics'],
          occurrence: intentLost.occurrence,
        },
        execFor('run-lost'),
      ),
    ).rejects.toThrow(/creating the issue failed/u)
    expect(
      (await readTokenomicsWindowRecords(automation)).find((record) => record.instant === day4)
        ?.state,
    ).toBe('pending')
    const retryLost = await tool.execute(
      {
        job: 'tokenomics',
        title: intentLost.title,
        body: intentLost.body,
        labels: ['tokenomics'],
        occurrence: intentLost.occurrence,
      },
      execFor('run-lost'),
    )
    expect(retryLost).toMatchObject({ action: 'created' })
    expect(rig.issues.filter((issue) => issue.title === secondTitle)).toHaveLength(1)
    expect(rig.issues.find((issue) => issue.title === secondTitle)?.comments).toHaveLength(0)
    expect(
      (
        await executeTokenomicsWindow(
          { action: 'complete', runId: 'run-lost', attempt: 'attempt-lost', outcome: 'published' },
          context({ now: day4 + 20 * MINUTE, callerSessionId: 'run-lost' }),
        )
      ).ok,
    ).toBe(true)

    // Day 5: failed read-back leaves a comment intent pending.
    const day5 = T + 4 * DAY
    const claim5 = await executeTokenomicsWindow(
      { action: 'claim', runId: 'run-readback', attempt: 'attempt-readback', leaseTtlMs: 4 * HOUR },
      context({
        now: day5 + 17 * MINUTE,
        runStart: day5 + 17 * MINUTE,
        callerSessionId: 'run-readback',
      }),
    )
    expect(claim5.ok).toBe(true)
    if (!claim5.ok) return
    const intentReadback = buildFrozenIntent({
      window: { instant: claim5.record!.instant, from: day5 - DAY, to: day5, label: 'current' },
      mode: 'resource',
      type: 'optimization',
      candidateId: 'second-opt',
      title: secondTitle,
      runId: 'run-readback',
      intent: 'comment',
      body: recurrenceBody,
      labels: ['tokenomics'],
    })
    await executeTokenomicsWindow(
      {
        action: 'freeze',
        runId: 'run-readback',
        attempt: 'attempt-readback',
        intent: intentReadback,
      },
      context({ now: day5 + 18 * MINUTE, callerSessionId: 'run-readback' }),
    )
    rig.failNextReadbackAfterComment()
    await expect(
      tool.execute(
        {
          job: 'tokenomics',
          title: intentReadback.title,
          body: intentReadback.body,
          labels: ['tokenomics'],
          occurrence: intentReadback.occurrence,
        },
        execFor('run-readback'),
      ),
    ).rejects.toThrow(/could not be read back/u)
    expect(
      (await readTokenomicsWindowRecords(automation)).find((record) => record.instant === day5)
        ?.state,
    ).toBe('pending')
    const reconciledReadback = await tool.execute(
      {
        job: 'tokenomics',
        title: intentReadback.title,
        body: intentReadback.body,
        labels: ['tokenomics'],
        occurrence: intentReadback.occurrence,
      },
      execFor('run-readback'),
    )
    expect(reconciledReadback).toMatchObject({ action: 'unchanged' })
    expect(
      (
        await executeTokenomicsWindow(
          {
            action: 'complete',
            runId: 'run-readback',
            attempt: 'attempt-readback',
            outcome: 'published',
          },
          context({ now: day5 + 22 * MINUTE, callerSessionId: 'run-readback' }),
        )
      ).ok,
    ).toBe(true)

    // Day 6: commercial disclosure rejection withholds privately, permits no retry/substitute, and frees day 7.
    const day6 = T + 5 * DAY
    const claim6 = await executeTokenomicsWindow(
      { action: 'claim', runId: 'run-reject', attempt: 'attempt-reject', leaseTtlMs: 4 * HOUR },
      context({
        now: day6 + 17 * MINUTE,
        runStart: day6 + 17 * MINUTE,
        callerSessionId: 'run-reject',
      }),
    )
    expect(claim6.ok).toBe(true)
    if (!claim6.ok) return
    const commercialBody = '## 1. Expected daily impact\n\ninputPerMillion: 2'
    const intentReject = buildFrozenIntent({
      window: { instant: claim6.record!.instant, from: day6 - DAY, to: day6, label: 'current' },
      mode: 'resource',
      type: 'optimization',
      candidateId: 'rejected-opt',
      title: canonicalTitleFor({
        type: 'optimization',
        component: 'Workflows',
        mechanism: 'rejected mechanism',
      }),
      runId: 'run-reject',
      intent: 'create',
      body: commercialBody,
      labels: ['tokenomics'],
    })
    await executeTokenomicsWindow(
      { action: 'freeze', runId: 'run-reject', attempt: 'attempt-reject', intent: intentReject },
      context({ now: day6 + 18 * MINUTE, callerSessionId: 'run-reject' }),
    )
    const callsBeforeReject = rig.calls.length
    const tokensBeforeReject = tokens.length
    await expect(
      tool.execute(
        {
          job: 'tokenomics',
          title: intentReject.title,
          body: intentReject.body,
          labels: ['tokenomics'],
          occurrence: intentReject.occurrence,
        },
        execFor('run-reject'),
      ),
    ).rejects.toThrow(/disclosure check rejected/u)
    expect(rig.calls).toHaveLength(callsBeforeReject)
    expect(tokens).toHaveLength(tokensBeforeReject)
    const withheld = (await readTokenomicsWindowRecords(automation)).find(
      (record) => record.instant === day6,
    )
    expect(withheld).toMatchObject({
      state: 'withheld',
      outcome: 'withheld',
      selection: intentReject,
    })
    const freshReplay = await executeTokenomicsWindow(
      { action: 'claim', runId: 'fresh-replay' },
      context({
        now: day6 + 30 * MINUTE,
        runStart: day6 + 30 * MINUTE,
        callerSessionId: 'fresh-replay',
      }),
    )
    expect(freshReplay).toMatchObject({ ok: true, replayed: true, record: { state: 'withheld' } })
    const day7 = T + 6 * DAY
    const claim7 = await executeTokenomicsWindow(
      { action: 'claim', runId: 'run-measure', attempt: 'attempt-measure', leaseTtlMs: 4 * HOUR },
      context({
        now: day7 + 17 * MINUTE,
        runStart: day7 + 17 * MINUTE,
        callerSessionId: 'run-measure',
      }),
    )
    expect(claim7.ok).toBe(true)
    if (!claim7.ok) return
    // Publish the measurement-gap finding for day 7.
    const intentMeasure = buildFrozenIntent({
      window: { instant: claim7.record!.instant, from: day7 - DAY, to: day7, label: 'current' },
      mode: 'resource',
      type: 'measurement-gap',
      candidateId: gapCandidate.id,
      title: measurementDraft.title,
      runId: 'run-measure',
      intent: 'create',
      body: measurementDraft.body,
      labels: measurementDraft.labels,
    })
    await executeTokenomicsWindow(
      { action: 'freeze', runId: 'run-measure', attempt: 'attempt-measure', intent: intentMeasure },
      context({ now: day7 + 18 * MINUTE, callerSessionId: 'run-measure' }),
    )
    const measurePublished = await tool.execute(
      {
        job: 'tokenomics',
        title: intentMeasure.title,
        body: intentMeasure.body,
        labels: ['tokenomics'],
        occurrence: intentMeasure.occurrence,
      },
      execFor('run-measure'),
    )
    expect(measurePublished).toMatchObject({ action: 'created' })
    expect(
      rig.issues.some(
        (issue) => issue.title === measurementDraft.title && issue.labels.includes('tokenomics'),
      ),
    ).toBe(true)
    expect(
      (
        await executeTokenomicsWindow(
          {
            action: 'complete',
            runId: 'run-measure',
            attempt: 'attempt-measure',
            outcome: 'published',
          },
          context({ now: day7 + 20 * MINUTE, callerSessionId: 'run-measure' }),
        )
      ).ok,
    ).toBe(true)

    // Follow-up verification: improvement stops recurrence, missed target does not; never auto-close or approve.
    const followTarget = {
      candidateId: 'second-opt',
      baselineCost: 100,
      targetCost: 80,
      unit: 'tokens',
      mode: 'resource' as const,
      guardrails: preservedGuardrails(),
    }
    const improved = verifyTokenomicsFollowUp(followTarget, {
      comparable: true,
      observedCost: 70,
      samples: 3,
      unit: 'tokens',
      mode: 'resource',
      guardrails: preservedGuardrails(),
    })
    expect(improved).toMatchObject({
      status: 'improved',
      stopRecurrence: true,
      autoClose: false,
      ownerApproval: false,
    })
    expect(
      verifyTokenomicsFollowUp(followTarget, {
        comparable: true,
        observedCost: 90,
        samples: 3,
        unit: 'tokens',
        mode: 'resource',
        guardrails: preservedGuardrails(),
      }),
    ).toMatchObject({ status: 'missed-target', stopRecurrence: false })
    expect(
      verifyTokenomicsFollowUp(followTarget, {
        comparable: true,
        observedCost: 70,
        samples: 3,
        unit: 'tokens',
        mode: 'resource',
        guardrails: [{ name: 'active-time-p90', status: 'regressed' }],
      }),
    ).toMatchObject({ status: 'regressed', autoClose: false, ownerApproval: false })

    // Data integrity: main project unchanged, approvals preserved, private state only under automation .dsh, no live services touched.
    expect(snapshot(project)).toEqual(mainBefore)
    expect(readFileSync(join(automation, '.dsh', 'backlog', 'approvals', '42.json'), 'utf8')).toBe(
      approvalsBefore,
    )
    expect(snapshot(dshHome)).toEqual({})
    const privateEntries = readdirSync(tokenomicsWindowDirectory(automation)).filter((name) =>
      name.endsWith('.json'),
    )
    expect(privateEntries.length).toBeGreaterThanOrEqual(6)
    expect(readdirSync(join(automation, '.dsh', 'backlog', 'publications'))).toEqual(
      expect.arrayContaining(['tokenomics.json']),
    )
  })
})

function checkpointDone(at: number) {
  return event(
    'tool/call',
    {
      turn: 1,
      step: 1,
      callId: `checkpoint-${String(seq)}`,
      name: 'work_checkpoint',
      arguments: JSON.stringify({ outcome: 'done', verified: ['verified'], next: 'finish' }),
    },
    at,
  )
}

function collectedSource(
  fixtures: readonly ReturnType<typeof fixtureSession>[],
  rows?: readonly Row[],
): TokenomicsEvidenceSource {
  return {
    collectProjectUsageEvidence: async (query) => {
      const result = await collectProjectUsageEvidence({
        query: new FixtureQuery(fixtures),
        root: query.root,
        from: query.from,
        to: query.to,
        ...(query.exclude === undefined ? {} : { exclude: query.exclude }),
        ...(query.include === undefined ? {} : { include: query.include }),
        ...(query.kind === undefined ? {} : { kind: query.kind }),
        ...(rows === undefined ? {} : { rows }),
      })
      return result as unknown as ProjectUsageResultShape
    },
  }
}

function registeredObservabilitySource(
  fixtures: readonly ReturnType<typeof fixtureSession>[],
  rows: readonly Row[],
): TokenomicsEvidenceSource {
  const provided = new Map<string, unknown>()
  const ctx = {
    effect(callback: () => () => void) {
      callback()
      return () => {}
    },
    connection: { requestRejection: () => undefined },
    tools: { schemas: () => [] },
    sessionQuery: new FixtureQuery(fixtures),
    webServer: {
      register() {
        return () => {}
      },
    },
    provide(name: string, value: unknown) {
      provided.set(name, value)
    },
  } as unknown as Parameters<typeof applyObservability>[0]
  applyObservability(ctx, { rows, minEpisodes: 10 })
  return provided.get('observabilityEvidence') as TokenomicsEvidenceSource
}

function issueDeps(overrides: Partial<TokenomicsEvidenceDeps> = {}): TokenomicsEvidenceDeps {
  const job = TOKENOMICS_CONFIG.jobs[0]
  return {
    boundRoot: project,
    automationCheckout: automation,
    config: {
      ...TOKENOMICS_CONFIG,
      checkoutPath: automation,
      jobs: job === undefined ? [] : [{ ...job, cap: 5 }],
    },
    callerPrompt: context().callerPrompt,
    now: T + 17 * MINUTE,
    runStart: T + 17 * MINUTE,
    isDirectory: () => true,
    loadRecords: async () => [],
    loadResearchSessions: async () => [],
    loadTariffs: async () => ({ ok: true, present: false, entries: [], diagnostics: [] }),
    ...overrides,
  }
}

describe('tokenomics whole-spec review repairs', () => {
  it('prices each assistant message by its own consumption time across a tariff boundary', async () => {
    const tariffs = [
      {
        provider: 'synthetic-provider',
        model: 'synthetic-model',
        billingMode: 'metered' as const,
        currency: 'SYN',
        effectiveFrom: '2026-12-01T00:00:00Z',
        effectiveTo: '2026-12-14T03:00:00Z',
        inputPerMillion: 2,
      },
      {
        provider: 'synthetic-provider',
        model: 'synthetic-model',
        billingMode: 'metered' as const,
        currency: 'SYN',
        effectiveFrom: '2026-12-14T03:00:00Z',
        inputPerMillion: 4,
      },
    ]
    const boundaryHistory = (before: number, after: number) => {
      const work = fixtureSession(
        'boundary-work',
        [
          human(T - 65 * MINUTE),
          ...step(1, T - 65 * MINUTE, 12 * MINUTE),
          message(T - 61 * MINUTE, before, { output: 0 }),
          message(T - 60 * MINUTE, after, { output: 0 }),
          closer('completed', T - 54 * MINUTE),
        ],
        { cwd: project },
      )
      return collectedSource([work])
    }
    const amountOf = async (before: number, after: number) => {
      const deps = issueDeps({
        source: boundaryHistory(before, after),
        loadTariffs: async () => ({ ok: true, present: true, entries: tariffs, diagnostics: [] }),
      })
      const result = await collectTokenomicsEvidence({ window: 'recent' }, deps)
      expect(result.ok).toBe(true)
      if (!result.ok) return undefined
      const cost = result.cost as {
        totals: Array<{ mode: string; amount: number; currency?: string }>
      }
      return cost.totals.find((entry) => entry.mode === 'estimated')
    }
    expect(await amountOf(1_000_000, 1_000_000)).toMatchObject({ amount: 6, currency: 'SYN' })
    expect(await amountOf(1_500_000, 500_000)).toMatchObject({ amount: 5, currency: 'SYN' })
    expect(await amountOf(500_000, 1_500_000)).toMatchObject({ amount: 7, currency: 'SYN' })
  })

  it('computes cohort outcomes and cost per verified result before the 200-episode detail cap', async () => {
    const base = T - 3 * HOUR
    const fixtures = Array.from({ length: 211 }, (_unused, index) => {
      const at = base - index * 10_000
      const completed = index <= 27 || index >= 200
      const verified = index <= 2 || index >= 200
      return fixtureSession(
        `episode-${String(index)}`,
        [
          human(at),
          ...step(1, at, 2 * MINUTE),
          message(at + 30_000, 1000, { output: 0 }),
          ...(verified ? [checkpointDone(at + MINUTE)] : []),
          ...(completed ? [closer('completed', at + 90_000)] : []),
        ],
        { cwd: project },
      )
    })
    let collected: ProjectUsageResultShape | undefined
    const source: TokenomicsEvidenceSource = {
      collectProjectUsageEvidence: async (query) => {
        const result = await collectProjectUsageEvidence({
          query: new FixtureQuery(fixtures),
          root: query.root,
          from: query.from,
          to: query.to,
          ...(query.exclude === undefined ? {} : { exclude: query.exclude }),
          ...(query.include === undefined ? {} : { include: query.include }),
          ...(query.kind === undefined ? {} : { kind: query.kind }),
        })
        collected = result as unknown as ProjectUsageResultShape
        return collected
      },
    }
    const result = await collectTokenomicsEvidence({ window: 'recent' }, issueDeps({ source }))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(collected?.ok).toBe(true)
    if (collected?.ok === true) {
      expect(collected.evidence.episodes).toHaveLength(200)
      expect(collected.evidence.omittedEpisodes).toBe(11)
    }
    expect(result.outcomes).toMatchObject({
      total: 211,
      completed: 39,
      verifiedResult: 14,
      open: 172,
    })
    expect(result.omitted).toMatchObject({ episodes: 11 })
    expect(result.effectiveness).toMatchObject({
      known: true,
      mode: 'resource',
      unit: 'tokens',
      verifiedResults: 14,
    })
    expect((result.effectiveness as { value: number }).value).toBeCloseTo(211_000 / 14)
  })

  it('keeps monetary effectiveness unknown when confirmed charges cover only part of the measured cohort', async () => {
    const base = T - 3 * HOUR
    const fixtures = Array.from({ length: 10 }, (_unused, index) => {
      const at = base + index * 1000
      return fixtureSession(
        `partial-billed-${String(index)}`,
        [
          human(at),
          ...step(1, at, 2 * MINUTE),
          message(at + 30_000, 100, {
            output: 0,
            provider: index < 5 ? 'synthetic-provider' : 'other-provider',
            model: index < 5 ? 'synthetic-model' : 'other-model',
          }),
          checkpointDone(at + MINUTE),
          closer('completed', at + 90_000),
        ],
        { cwd: project },
      )
    })
    const run = async (billedCharges: NonNullable<TokenomicsEvidenceDeps['billedCharges']>) => {
      const result = await collectTokenomicsEvidence(
        { window: 'recent' },
        issueDeps({ source: collectedSource(fixtures), billedCharges }),
      )
      expect(result.ok).toBe(true)
      if (!result.ok) throw new Error('collection failed')
      return result
    }
    const partial = await run([
      {
        amount: 12,
        currency: 'SYN',
        population: 'synthetic-provider/synthetic-model',
        attributable: true,
        confirmed: true,
      },
    ])
    const partialCost = partial.cost as {
      billingCoverage: number
      totals: Array<{ mode: string; unit: string; amount: number; currency?: string }>
    }
    expect(partialCost.billingCoverage).toBeCloseTo(0.5)
    expect(partialCost.totals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ mode: 'billed', amount: 12, currency: 'SYN' }),
        expect.objectContaining({ mode: 'resource', unit: 'tokens', amount: 1000 }),
      ]),
    )
    expect(partial.effectiveness).toMatchObject({
      known: false,
      verifiedResults: 10,
      unit: 'tokens',
    })
    expect((partial.effectiveness as { value?: number }).value).toBeUndefined()
    expect((partial.effectiveness as { reason: string }).reason).toMatch(/confirmed charge basis/iu)

    const unmatched = await run([
      {
        amount: 12,
        currency: 'SYN',
        population: 'unmatched-cohort',
        attributable: true,
        confirmed: true,
      },
    ])
    const unmatchedCost = unmatched.cost as {
      billingCoverage: number
      totals: Array<{ mode: string; amount: number }>
    }
    expect(unmatchedCost.billingCoverage).toBe(0)
    expect(unmatchedCost.totals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ mode: 'billed', amount: 12 }),
        expect.objectContaining({ mode: 'resource', amount: 1000 }),
      ]),
    )
    expect(unmatched.effectiveness).toMatchObject({ known: false, verifiedResults: 10 })

    const complete = await run([
      {
        amount: 6,
        currency: 'SYN',
        population: 'synthetic-provider/synthetic-model',
        attributable: true,
        confirmed: true,
      },
      {
        amount: 6,
        currency: 'SYN',
        population: 'other-provider/other-model',
        attributable: true,
        confirmed: true,
      },
    ])
    expect((complete.cost as { billingCoverage: number }).billingCoverage).toBe(1)
    expect(complete.effectiveness).toMatchObject({
      known: true,
      mode: 'billed',
      unit: 'SYN',
      verifiedResults: 10,
    })
    expect((complete.effectiveness as { value: number }).value).toBeCloseTo(1.2)
  })

  it('keeps a boundary-start episode outside the eligible cohort while preserving its in-window spend', async () => {
    const recentFrom = T - 7 * DAY
    const base = T - 3 * HOUR
    const fixtures = Array.from({ length: 211 }, (_unused, index) => {
      const at = base - index * 10_000
      const completed = index <= 27 || index >= 200
      const verified = index <= 2 || index >= 200
      return fixtureSession(
        `cohort-episode-${String(index)}`,
        [
          human(at),
          ...step(1, at, 2 * MINUTE),
          message(at + 30_000, 1000, { output: 0 }),
          ...(verified ? [checkpointDone(at + MINUTE)] : []),
          ...(completed ? [closer('completed', at + 90_000)] : []),
        ],
        { cwd: project },
      )
    })
    const boundary = fixtureSession(
      'boundary-crossing-episode',
      [
        human(recentFrom - 4000),
        ...step(1, recentFrom - 4000, 2 * MINUTE),
        message(recentFrom + 2000, 4000, { output: 0 }),
        checkpointDone(recentFrom + 10_000),
        closer('completed', recentFrom + 60_000),
      ],
      { cwd: project },
    )
    let recentEvidence: ProjectUsageResultShape | undefined
    const source: TokenomicsEvidenceSource = {
      collectProjectUsageEvidence: async (query) => {
        const result = await collectProjectUsageEvidence({
          query: new FixtureQuery([...fixtures, boundary]),
          root: query.root,
          from: query.from,
          to: query.to,
          ...(query.exclude === undefined ? {} : { exclude: query.exclude }),
          ...(query.include === undefined ? {} : { include: query.include }),
          ...(query.kind === undefined ? {} : { kind: query.kind }),
        })
        if (query.from === recentFrom && query.to === T) {
          recentEvidence = result as unknown as ProjectUsageResultShape
        }
        return result as unknown as ProjectUsageResultShape
      },
    }
    const result = await collectTokenomicsEvidence({ window: 'recent' }, issueDeps({ source }))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(recentEvidence?.ok).toBe(true)
    if (recentEvidence?.ok === true) {
      expect(recentEvidence.evidence.episodes).toHaveLength(200)
      expect(recentEvidence.evidence.omittedEpisodes).toBe(11)
      expect(recentEvidence.evidence.outcomes).toMatchObject({
        total: 211,
        completed: 39,
        verifiedResult: 14,
        open: 172,
        outsideWindow: 1,
      })
      expect(recentEvidence.evidence.cohort?.usage.inputTokens).toBe(211_000)
      expect(recentEvidence.evidence.usage.attributed.inputTokens).toBe(215_000)
    }
    expect(result.outcomes).toMatchObject({
      total: 211,
      completed: 39,
      verifiedResult: 14,
      open: 172,
      outsideWindow: 1,
      cohortTokens: 211_000,
    })
    expect(result.omitted).toMatchObject({ episodes: 11 })
    expect(result.effectiveness).toMatchObject({
      known: true,
      mode: 'resource',
      unit: 'tokens',
      verifiedResults: 14,
    })
    expect((result.effectiveness as { value: number }).value).toBeCloseTo(211_000 / 14)
    expect(
      (result.cost as { totals: Array<{ mode: string; unit: string; amount: number }> }).totals,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ mode: 'resource', unit: 'tokens', amount: 215_000 }),
      ]),
    )
  })

  it('keeps historical-only exposure and comparative occurrences out of current daily qualification across all four windows', async () => {
    const readRow: Row = {
      id: 'read',
      label: 'Read signal',
      kind: 'signal',
      match: [{ tool: 'read' }],
    }
    const oldBase = T - 3 * DAY
    const todayBase = T - 3 * HOUR
    const fixtures: Array<ReturnType<typeof fixtureSession>> = []
    for (let index = 0; index < 10; index += 1) {
      const at = todayBase + index * 1000
      fixtures.push(
        fixtureSession(
          `today-normal-${String(index)}`,
          [
            human(at),
            ...step(1, at, 2 * MINUTE),
            message(at + 30_000, 1000, { output: 0 }),
            closer('completed', at + 90_000),
          ],
          { cwd: project },
        ),
      )
    }
    for (let index = 0; index < 10; index += 1) {
      const at = oldBase + index * 1000
      for (const side of ['control', 'treated'] as const) {
        const treated = side === 'treated'
        fixtures.push(
          fixtureSession(
            `history-${side}-${String(index)}`,
            [
              human(at),
              ...step(1, at, (treated ? 10 : 20) * MINUTE),
              ...(treated
                ? [
                    event(
                      'tool/call',
                      {
                        turn: 1,
                        step: 1,
                        callId: `read-${String(index)}`,
                        name: 'read',
                        arguments: '{}',
                      },
                      at + 30_000,
                    ),
                  ]
                : []),
              message(at + 2 * MINUTE, treated ? 4000 : 5000, { output: 0 }),
              checkpointDone(at + 3 * MINUTE),
              closer('completed', at + (treated ? 11 : 21) * MINUTE),
            ],
            { cwd: project },
          ),
        )
      }
    }
    const orphan = (id: string, at: number, tokens: number) =>
      fixtureSession(
        id,
        [
          ...step(2, at, 2 * MINUTE),
          message(at + MINUTE, tokens, { output: 0 }),
          closer('completed', at + 2 * MINUTE, 2),
        ],
        { parent: 'missing-parent', cwd: project },
      )
    fixtures.push(orphan('orphan-history', oldBase + 12 * MINUTE, 4000))
    const source = registeredObservabilitySource(fixtures, [readRow])
    type CandidateShape = {
      readonly id: string
      readonly type: string
      readonly currentExposure: number
      readonly occurrences: number
      readonly independentSamples: number
      readonly supportedRange?: { readonly lower: number; readonly upper: number }
      readonly gap?: { readonly observedExposure: number; readonly currentExposure?: number }
    }
    for (const label of ['current', 'previous', 'recent', 'historical'] as const) {
      const result = await collectTokenomicsEvidence({ window: label }, issueDeps({ source }))
      expect(result.ok, label).toBe(true)
      if (!result.ok) continue
      const candidates = result.candidates as CandidateShape[]
      if (label === 'recent' || label === 'historical') {
        const gapCandidate = candidates.find(
          (entry) => entry.id === 'measurement:child-attribution',
        )
        expect(gapCandidate, label).toMatchObject({
          currentExposure: 0,
          gap: { observedExposure: 4000, currentExposure: 0 },
        })
        const comparison = candidates.find((entry) => entry.id === 'comparison:read')
        expect(comparison, label).toMatchObject({
          currentExposure: 0,
          occurrences: 10,
          independentSamples: 10,
        })
        expect(comparison?.supportedRange, label).toBeUndefined()
      } else {
        expect(
          candidates.every((entry) => entry.currentExposure <= 0),
          label,
        ).toBe(true)
      }
      const ranking = rankCandidates(candidates as never)
      expect(
        ranking.order.some((entry) => entry.id === 'comparison:read'),
        label,
      ).toBe(false)
      const gaps = candidates.flatMap((entry) => (entry.gap === undefined ? [] : [entry.gap]))
      expect(selectFinding({ ranking, gaps: gaps as never }).outcome, label).toBe('quiet')
    }

    const withCurrent = [...fixtures, orphan('orphan-current', T - 2 * HOUR, 500)]
    const recentResult = await collectTokenomicsEvidence(
      { window: 'recent' },
      issueDeps({ source: registeredObservabilitySource(withCurrent, [readRow]) }),
    )
    expect(recentResult.ok).toBe(true)
    if (!recentResult.ok) return
    const currentCandidates = recentResult.candidates as CandidateShape[]
    const gap = currentCandidates.find((entry) => entry.id === 'measurement:child-attribution')
    expect(gap).toMatchObject({
      currentExposure: 500,
      gap: { observedExposure: 4500, currentExposure: 500 },
    })
    const selection = selectFinding({
      ranking: rankCandidates(currentCandidates as never),
      gaps: currentCandidates.flatMap((entry) =>
        entry.gap === undefined ? [] : [entry.gap],
      ) as never,
    })
    expect(selection).toMatchObject({
      outcome: 'measurement-gap',
      gap: { id: 'measurement:child-attribution' },
    })
  })

  it('carries matched scorecard comparisons through the registered source and qualifies comparison candidates with opposite speed changes', async () => {
    const readRow: Row = {
      id: 'read',
      label: 'Read signal',
      kind: 'signal',
      match: [{ tool: 'read' }],
    }
    const history = (treatedActiveMinutes: number) => {
      const base = T - 3 * HOUR
      const fixtures: Array<ReturnType<typeof fixtureSession>> = []
      for (let index = 0; index < 20; index += 1) {
        const at = base + index * 1000
        for (const side of ['control', 'treated'] as const) {
          const treated = side === 'treated'
          const activeMinutes = treated ? treatedActiveMinutes : 20
          const events: FixtureEvent[] = [
            human(at),
            ...step(1, at, activeMinutes * MINUTE),
            ...(treated
              ? [
                  event(
                    'tool/call',
                    {
                      turn: 1,
                      step: 1,
                      callId: `read-${String(index)}`,
                      name: 'read',
                      arguments: '{}',
                    },
                    at + 30_000,
                  ),
                ]
              : []),
            message(at + 2 * MINUTE, treated ? 4000 : 5000, { output: 0 }),
            checkpointDone(at + 3 * MINUTE),
            closer('completed', at + (activeMinutes + 1) * MINUTE),
          ]
          fixtures.push(fixtureSession(`${side}-${String(index)}`, events, { cwd: project }))
        }
      }
      return fixtures
    }
    const run = async (treatedActiveMinutes: number) => {
      const source = registeredObservabilitySource(history(treatedActiveMinutes), [readRow])
      const result = await collectTokenomicsEvidence({ window: 'recent' }, issueDeps({ source }))
      expect(result.ok).toBe(true)
      if (!result.ok) throw new Error('collection failed')
      return result
    }
    const faster = await run(10)
    const slower = await run(30)
    const comparisonsOf = (result: Record<string, unknown>) =>
      result.guardrails as {
        comparison: string
        comparisons: Array<{
          rowId: string
          matched: boolean
          treated: { n: number }
          control: { n: number }
          deltas: { tokensP50?: number; activeMinutesP50?: number }
        }>
      }
    const fasterGuardrails = comparisonsOf(faster)
    const slowerGuardrails = comparisonsOf(slower)
    expect(fasterGuardrails.comparison).toBe('matched-scorecards')
    const fasterRead = fasterGuardrails.comparisons.find((entry) => entry.rowId === 'read')
    expect(fasterRead).toMatchObject({
      matched: true,
      treated: { n: 20 },
      control: { n: 20 },
      deltas: { tokensP50: -1000, activeMinutesP50: -10 },
    })
    const slowerRead = slowerGuardrails.comparisons.find((entry) => entry.rowId === 'read')
    expect(slowerRead?.deltas.activeMinutesP50).toBe(10)
    const candidatesOf = (result: Record<string, unknown>) =>
      result.candidates as Array<{
        id: string
        guardrails: Array<{ name: string; status: string }>
      }>
    const fasterCandidate = candidatesOf(faster).find((entry) => entry.id === 'comparison:read')
    const slowerCandidate = candidatesOf(slower).find((entry) => entry.id === 'comparison:read')
    expect(fasterCandidate).toBeDefined()
    expect(slowerCandidate).toBeDefined()
    expect(
      fasterCandidate?.guardrails.find((entry) => entry.name === 'active-time-p50')?.status,
    ).toBe('preserved')
    expect(
      slowerCandidate?.guardrails.find((entry) => entry.name === 'active-time-p50')?.status,
    ).toBe('regressed')
    if (fasterCandidate !== undefined) {
      const qualified = qualifyCandidate(fasterCandidate as never)
      expect(qualified.level).toBe('measured')
      expect(qualified.gates).not.toContain('guardrail-regressed:active-time-p50')
    }
    if (slowerCandidate !== undefined) {
      const qualified = qualifyCandidate(slowerCandidate as never)
      expect(qualified.level).not.toBe('verified')
      expect(qualified.gates).toContain('guardrail-regressed:active-time-p50')
    }
  })

  it('uses comparable confirmed billed charges for cost per verified result while keeping resource metrics separate', async () => {
    const base = T - 3 * HOUR
    const fixtures = Array.from({ length: 10 }, (_unused, index) => {
      const at = base + index * 1000
      return fixtureSession(
        `billed-${String(index)}`,
        [
          human(at),
          ...step(1, at, 2 * MINUTE),
          message(at + 30_000, 100, { output: 0 }),
          checkpointDone(at + MINUTE),
          closer('completed', at + 90_000),
        ],
        { cwd: project },
      )
    })
    const result = await collectTokenomicsEvidence(
      { window: 'recent' },
      issueDeps({
        source: collectedSource(fixtures),
        loadTariffs: async () => ({
          ok: true,
          present: true,
          entries: SYNTHETIC_TARIFFS,
          diagnostics: [],
        }),
        billedCharges: [
          {
            amount: 12,
            currency: 'SYN',
            population: 'default',
            attributable: true,
            confirmed: true,
          },
        ],
      }),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.mode).toBe('billed')
    const cost = result.cost as {
      totals: Array<{ mode: string; amount: number; currency?: string; unit: string }>
    }
    expect(cost.totals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ mode: 'billed', amount: 12, currency: 'SYN' }),
        expect.objectContaining({ mode: 'resource', unit: 'tokens', amount: 1000 }),
      ]),
    )
    expect(result.effectiveness).toMatchObject({
      known: true,
      mode: 'billed',
      unit: 'SYN',
      verifiedResults: 10,
    })
    expect((result.effectiveness as { value: number }).value).toBeCloseTo(1.2)
    const incompatible = await collectTokenomicsEvidence(
      { window: 'recent' },
      issueDeps({
        source: collectedSource(fixtures),
        loadTariffs: async () => ({
          ok: true,
          present: true,
          entries: SYNTHETIC_TARIFFS,
          diagnostics: [],
        }),
        billedCharges: [
          {
            amount: 12,
            currency: 'SYN',
            population: 'default',
            attributable: true,
            confirmed: true,
          },
          {
            amount: 8,
            currency: 'OTHER',
            population: 'default',
            attributable: true,
            confirmed: true,
          },
        ],
      }),
    )
    expect(incompatible.ok).toBe(true)
    if (!incompatible.ok) return
    expect(incompatible.effectiveness).toMatchObject({ known: false })
    const incompatibleCost = incompatible.cost as { compatible: boolean }
    expect(incompatibleCost.compatible).toBe(false)
  })
})

describe('tokenomics r4 whole-spec review repairs', () => {
  it('keeps fully covered route charges valid and rejects an extra charge for an unmatched route', async () => {
    const base = T - 3 * HOUR
    const fixtures = Array.from({ length: 10 }, (_unused, index) => {
      const at = base + index * 1000
      return fixtureSession(
        `r4-billed-${String(index)}`,
        [
          human(at),
          ...step(1, at, 2 * MINUTE),
          message(at + 30_000, 100, {
            output: 0,
            provider: index < 5 ? 'synthetic-provider' : 'other-provider',
            model: index < 5 ? 'synthetic-model' : 'other-model',
          }),
          checkpointDone(at + MINUTE),
          closer('completed', at + 90_000),
        ],
        { cwd: project },
      )
    })
    const run = async (billedCharges: NonNullable<TokenomicsEvidenceDeps['billedCharges']>) => {
      const result = await collectTokenomicsEvidence(
        { window: 'recent' },
        issueDeps({ source: collectedSource(fixtures), billedCharges }),
      )
      expect(result.ok).toBe(true)
      if (!result.ok) throw new Error('collection failed')
      return result
    }
    const covered = await run([
      {
        amount: 12,
        currency: 'SYN',
        population: 'synthetic-provider/synthetic-model',
        attributable: true,
        confirmed: true,
      },
      {
        amount: 8,
        currency: 'SYN',
        population: 'other-provider/other-model',
        attributable: true,
        confirmed: true,
      },
    ])
    expect((covered.cost as { billingCoverage: number }).billingCoverage).toBe(1)
    expect(covered.effectiveness).toMatchObject({
      known: true,
      mode: 'billed',
      unit: 'SYN',
      verifiedResults: 10,
      value: 2,
    })

    const withForeign = await run([
      {
        amount: 12,
        currency: 'SYN',
        population: 'synthetic-provider/synthetic-model',
        attributable: true,
        confirmed: true,
      },
      {
        amount: 8,
        currency: 'SYN',
        population: 'other-provider/other-model',
        attributable: true,
        confirmed: true,
      },
      {
        amount: 10,
        currency: 'SYN',
        population: 'outside/model',
        attributable: true,
        confirmed: true,
      },
    ])
    const cost = withForeign.cost as {
      billingCoverage: number
      totals: Array<{ mode: string; unit: string; amount: number }>
    }
    expect(cost.billingCoverage).toBe(0)
    expect(cost.totals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ mode: 'resource', unit: 'tokens', amount: 1000 }),
      ]),
    )
    expect(withForeign.effectiveness).toMatchObject({
      known: false,
      verifiedResults: 10,
    })
    expect((withForeign.effectiveness as { value?: number }).value).toBeUndefined()
  })

  it('keeps the start-time cohort measurable when a boundary-start episode has incomplete components', async () => {
    for (const [label, days] of [
      ['recent', 7],
      ['historical', 30],
    ] as const) {
      const from = T - days * DAY
      const inside = T - 3 * HOUR
      const eligible = [0, 1, 2].map((index) => {
        const at = inside + index * 1000
        return fixtureSession(
          `r4-cohort-${label}-${String(index)}`,
          [
            human(at),
            ...step(1, at, 2 * MINUTE),
            message(at + 30_000, 1000, { output: 0 }),
            checkpointDone(at + MINUTE),
            closer('completed', at + 90_000),
          ],
          { cwd: project },
        )
      })
      const boundaryStart = from - 4000
      const boundary = fixtureSession(
        `r4-boundary-${label}`,
        [
          human(boundaryStart),
          ...step(1, boundaryStart, 2 * MINUTE),
          event(
            'assistant/message',
            {
              turn: 1,
              step: 1,
              usage: { inputTokens: 4000, cacheReadTokens: 0, outputTokens: 0 },
              message: {
                role: 'assistant',
                source: { provider: 'synthetic-provider', model: 'synthetic-model' },
              },
            },
            from + 2000,
          ),
          checkpointDone(from + 10_000),
          closer('completed', from + 60_000),
        ],
        { cwd: project },
      )
      const result = await collectTokenomicsEvidence(
        { window: label },
        issueDeps({ source: collectedSource([...eligible, boundary]) }),
      )
      expect(result.ok, label).toBe(true)
      if (!result.ok) continue
      expect(result.coverage, label).toMatchObject({ componentCoverage: 0.75 })
      expect(result.missing, label).toEqual(
        expect.arrayContaining([expect.objectContaining({ area: 'usage.components' })]),
      )
      expect(result.outcomes, label).toMatchObject({
        total: 3,
        completed: 3,
        verifiedResult: 3,
        outsideWindow: 1,
        cohortTokens: 3000,
      })
      expect(result.effectiveness, label).toMatchObject({
        known: true,
        mode: 'resource',
        unit: 'tokens',
        verifiedResults: 3,
        value: 1000,
      })
    }
  })

  it('confirms a single current firing without a matched current control pair', async () => {
    const readRow: Row = {
      id: 'read',
      label: 'Read signal',
      kind: 'signal',
      match: [{ tool: 'read' }],
    }
    const oldBase = T - 3 * DAY
    const today = T - 3 * HOUR
    const fixtures: Array<ReturnType<typeof fixtureSession>> = []
    for (let index = 0; index < 10; index += 1) {
      const at = oldBase + index * 1000
      for (const side of ['control', 'treated'] as const) {
        const treated = side === 'treated'
        fixtures.push(
          fixtureSession(
            `r4-history-${side}-${String(index)}`,
            [
              human(at),
              ...step(1, at, (treated ? 10 : 20) * MINUTE),
              ...(treated
                ? [
                    event(
                      'tool/call',
                      {
                        turn: 1,
                        step: 1,
                        callId: `r4-read-${String(index)}`,
                        name: 'read',
                        arguments: '{}',
                      },
                      at + 30_000,
                    ),
                  ]
                : []),
              message(at + 2 * MINUTE, treated ? 4000 : 5000, { output: 0 }),
              checkpointDone(at + 3 * MINUTE),
              closer('completed', at + (treated ? 11 : 21) * MINUTE),
            ],
            { cwd: project },
          ),
        )
      }
    }
    fixtures.push(
      fixtureSession(
        'r4-today-fired',
        [
          human(today),
          ...step(1, today, 10 * MINUTE),
          event(
            'tool/call',
            {
              turn: 1,
              step: 1,
              callId: 'r4-today-read',
              name: 'read',
              arguments: '{}',
            },
            today + 30_000,
          ),
          message(today + 2 * MINUTE, 4000, { output: 0 }),
          checkpointDone(today + 3 * MINUTE),
          closer('completed', today + 11 * MINUTE),
        ],
        { cwd: project },
      ),
    )
    const source = registeredObservabilitySource(fixtures, [readRow])
    type CandidateShape = {
      readonly id: string
      readonly currentExposure: number
      readonly occurrences: number
      readonly independentSamples: number
      readonly baselineSamples?: number
      readonly supportedRange?: { readonly lower: number; readonly upper: number }
    }
    for (const label of ['recent', 'historical'] as const) {
      const result = await collectTokenomicsEvidence({ window: label }, issueDeps({ source }))
      expect(result.ok, label).toBe(true)
      if (!result.ok) continue
      const guardrails = result.guardrails as {
        comparisons: Array<{
          rowId: string
          matched: boolean
          treated: { n: number }
          control: { n: number }
        }>
      }
      expect(
        guardrails.comparisons.find((entry) => entry.rowId === 'read'),
        label,
      ).toMatchObject({
        matched: true,
        treated: { n: 10 },
        control: { n: 10 },
      })
      const candidates = result.candidates as CandidateShape[]
      const candidate = candidates.find((entry) => entry.id === 'comparison:read')
      expect(candidate, label).toMatchObject({
        currentExposure: 1,
        occurrences: 10,
        independentSamples: 10,
        baselineSamples: 10,
        supportedRange: { lower: 1000, upper: 1000 },
      })
      const ranking = rankCandidates(candidates as never)
      expect(
        ranking.order.some((entry) => entry.id === 'comparison:read'),
        label,
      ).toBe(true)
    }
  })

  it('sums comparative daily saving over confirmed current executions while keeping median difference comparative', async () => {
    const readRow: Row = {
      id: 'read',
      label: 'Read signal',
      kind: 'signal',
      match: [{ tool: 'read' }],
    }
    const history = (firedToday: number) => {
      const oldBase = T - 3 * DAY
      const today = T - 3 * HOUR
      const fixtures: Array<ReturnType<typeof fixtureSession>> = []
      for (let index = 0; index < 10; index += 1) {
        const at = oldBase + index * 1000
        for (const side of ['control', 'treated'] as const) {
          const treated = side === 'treated'
          fixtures.push(
            fixtureSession(
              `r4-daily-history-${side}-${String(index)}`,
              [
                human(at),
                ...step(1, at, (treated ? 10 : 20) * MINUTE),
                ...(treated
                  ? [
                      event(
                        'tool/call',
                        {
                          turn: 1,
                          step: 1,
                          callId: `r4-daily-read-${String(index)}`,
                          name: 'read',
                          arguments: '{}',
                        },
                        at + 30_000,
                      ),
                    ]
                  : []),
                message(at + 2 * MINUTE, treated ? 4000 : 5000, { output: 0 }),
                checkpointDone(at + 3 * MINUTE),
                closer('completed', at + (treated ? 11 : 21) * MINUTE),
              ],
              { cwd: project },
            ),
          )
        }
      }
      for (let index = 0; index < firedToday; index += 1) {
        const at = today + index * 1000
        fixtures.push(
          fixtureSession(
            `r4-daily-today-${String(index)}`,
            [
              human(at),
              ...step(1, at, 10 * MINUTE),
              event(
                'tool/call',
                {
                  turn: 1,
                  step: 1,
                  callId: `r4-daily-today-read-${String(index)}`,
                  name: 'read',
                  arguments: '{}',
                },
                at + 30_000,
              ),
              message(at + 2 * MINUTE, 4000, { output: 0 }),
              checkpointDone(at + 3 * MINUTE),
              closer('completed', at + 11 * MINUTE),
            ],
            { cwd: project },
          ),
        )
      }
      return fixtures
    }
    type CandidateShape = {
      readonly id: string
      readonly currentExposure: number
      readonly observedCost: number
      readonly baseline?: { readonly cost: number }
      readonly supportedRange?: { readonly lower: number; readonly upper: number }
    }
    const run = async (firedToday: number) => {
      const result = await collectTokenomicsEvidence(
        { window: 'recent' },
        issueDeps({ source: registeredObservabilitySource(history(firedToday), [readRow]) }),
      )
      expect(result.ok).toBe(true)
      if (!result.ok) throw new Error('collection failed')
      const guardrails = result.guardrails as {
        comparisons: Array<{ rowId: string; deltas: { tokensP50?: number } }>
      }
      expect(guardrails.comparisons.find((entry) => entry.rowId === 'read')?.deltas.tokensP50).toBe(
        -1000,
      )
      const candidate = (result.candidates as CandidateShape[]).find(
        (entry) => entry.id === 'comparison:read',
      )
      if (candidate === undefined) throw new Error('comparison candidate missing')
      return candidate
    }
    const low = await run(1)
    const high = await run(3)
    expect(low).toMatchObject({
      currentExposure: 1,
      supportedRange: { lower: 1000, upper: 1000 },
    })
    expect(high).toMatchObject({
      currentExposure: 3,
      supportedRange: { lower: 3000, upper: 3000 },
    })
    expect(high.observedCost - (high.baseline?.cost ?? 0)).toBe(3000)
    expect(qualifyCandidate(low as never).level).toBe('measured')
    expect(qualifyCandidate(high as never).level).toBe('measured')
    const ranked = rankCandidates([
      { ...low, id: 'comparison:a-low' },
      { ...high, id: 'comparison:b-high' },
    ] as never)
    expect(ranked.order.map((entry) => entry.id)).toEqual(['comparison:b-high', 'comparison:a-low'])
  })
})

describe('tokenomics r5 whole-spec review repairs', () => {
  it('counts a general invoice and its route detail once and keeps unprovable independence unknown', async () => {
    const base = T - 3 * HOUR
    const fixtures = Array.from({ length: 10 }, (_unused, index) => {
      const at = base + index * 1000
      return fixtureSession(
        `r5-billed-${String(index)}`,
        [
          human(at),
          ...step(1, at, 2 * MINUTE),
          message(at + 30_000, 100, {
            output: 0,
            provider: index < 5 ? 'synthetic-provider' : 'other-provider',
            model: index < 5 ? 'synthetic-model' : 'other-model',
          }),
          checkpointDone(at + MINUTE),
          closer('completed', at + 90_000),
        ],
        { cwd: project },
      )
    })
    const run = async (billedCharges: NonNullable<TokenomicsEvidenceDeps['billedCharges']>) => {
      const result = await collectTokenomicsEvidence(
        { window: 'recent' },
        issueDeps({ source: collectedSource(fixtures), billedCharges }),
      )
      expect(result.ok).toBe(true)
      if (!result.ok) throw new Error('collection failed')
      return result
    }
    const general = {
      amount: 20,
      currency: 'SYN',
      population: 'default',
      attributable: true,
      confirmed: true,
      refs: ['bill-a', 'bill-b'],
    }
    const detail = (amount: number, refs: readonly string[]) => ({
      amount,
      currency: 'SYN',
      population:
        amount === 12 ? 'synthetic-provider/synthetic-model' : 'other-provider/other-model',
      attributable: true,
      confirmed: true,
      refs,
    })
    const expectOnce = async (
      billedCharges: NonNullable<TokenomicsEvidenceDeps['billedCharges']>,
    ) => {
      const result = await run(billedCharges)
      const cost = result.cost as {
        billingCoverage: number
        totals: Array<{ mode: string; amount: number; currency?: string }>
      }
      expect(cost.billingCoverage).toBe(1)
      expect(
        cost.totals
          .filter((entry) => entry.mode === 'billed')
          .reduce((sum, entry) => sum + entry.amount, 0),
      ).toBe(20)
      expect(result.effectiveness).toMatchObject({
        known: true,
        mode: 'billed',
        unit: 'SYN',
        verifiedResults: 10,
        value: 2,
      })
    }
    await expectOnce([general, detail(12, ['bill-a', 'bill-b']), detail(8, ['bill-a', 'bill-b'])])
    await expectOnce([general, detail(12, ['bill-a']), detail(8, ['bill-b'])])
    for (const billedCharges of [
      [general, detail(12, ['bill-a', 'bill-b']), detail(9, ['bill-a', 'bill-b'])],
      [general, detail(12, []), detail(8, [])],
    ]) {
      const result = await run(billedCharges)
      const cost = result.cost as { unknown: readonly string[] }
      expect(cost.unknown).toContain('overlapping-billed-charges')
      expect(result.effectiveness).toMatchObject({ known: false, verifiedResults: 10 })
      expect((result.effectiveness as { value?: number }).value).toBeUndefined()
    }
  })

  it('ranks different comparative signals in one measured workload population by daily saving', async () => {
    const readRow: Row = {
      id: 'read',
      label: 'Read signal',
      kind: 'signal',
      match: [{ tool: 'read' }],
    }
    const searchRow: Row = {
      id: 'search',
      label: 'Search signal',
      kind: 'signal',
      match: [{ tool: 'search' }],
    }
    const oldBase = T - 3 * DAY
    const today = T - 3 * HOUR
    const fixtures: Array<ReturnType<typeof fixtureSession>> = []
    const toolCall = (name: string, callId: string, at: number) =>
      event('tool/call', { turn: 1, step: 1, callId, name, arguments: '{}' }, at)
    for (let index = 0; index < 27; index += 1) {
      const at = oldBase + index * 1000
      fixtures.push(
        fixtureSession(
          `r5-history-treated-${String(index)}`,
          [
            human(at),
            ...step(1, at, 10 * MINUTE),
            toolCall('read', `r5-history-read-${String(index)}`, at + 30_000),
            toolCall('search', `r5-history-search-${String(index)}`, at + 31_000),
            message(at + 2 * MINUTE, 4000, { output: 0 }),
            checkpointDone(at + 3 * MINUTE),
            closer('completed', at + 11 * MINUTE),
          ],
          { cwd: project },
        ),
      )
      fixtures.push(
        fixtureSession(
          `r5-history-control-${String(index)}`,
          [
            human(at),
            ...step(1, at, 20 * MINUTE),
            message(at + 2 * MINUTE, 5000, { output: 0 }),
            checkpointDone(at + 3 * MINUTE),
            closer('completed', at + 21 * MINUTE),
          ],
          { cwd: project },
        ),
      )
    }
    fixtures.push(
      fixtureSession(
        'r5-current-read',
        [
          human(today),
          ...step(1, today, 10 * MINUTE),
          toolCall('read', 'r5-current-read-call', today + 30_000),
          message(today + 2 * MINUTE, 4000, { output: 0 }),
          checkpointDone(today + 3 * MINUTE),
          closer('completed', today + 11 * MINUTE),
        ],
        { cwd: project },
      ),
    )
    for (let index = 0; index < 3; index += 1) {
      const at = today + (index + 1) * 1000
      fixtures.push(
        fixtureSession(
          `r5-current-search-${String(index)}`,
          [
            human(at),
            ...step(1, at, 10 * MINUTE),
            toolCall('search', `r5-current-search-call-${String(index)}`, at + 30_000),
            message(at + 2 * MINUTE, 4000, { output: 0 }),
            checkpointDone(at + 3 * MINUTE),
            closer('completed', at + 11 * MINUTE),
          ],
          { cwd: project },
        ),
      )
    }
    const result = await collectTokenomicsEvidence(
      { window: 'recent' },
      issueDeps({ source: registeredObservabilitySource(fixtures, [readRow, searchRow]) }),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const guardrails = result.guardrails as {
      comparisons: Array<{
        rowId: string
        matched: boolean
        treated: { n: number }
        control: { n: number }
        deltas: { tokensP50?: number }
      }>
    }
    for (const rowId of ['read', 'search']) {
      const comparison = guardrails.comparisons.find((entry) => entry.rowId === rowId)
      expect(comparison).toMatchObject({
        matched: true,
        deltas: { tokensP50: -1000 },
      })
      expect(comparison?.treated.n).toBeGreaterThanOrEqual(27)
      expect(comparison?.control.n).toBeGreaterThanOrEqual(27)
    }
    type CandidateShape = {
      readonly id: string
      readonly currentExposure: number
      readonly population?: string
      readonly supportedRange?: { readonly lower: number; readonly upper: number }
    }
    const candidates = result.candidates as CandidateShape[]
    const read = candidates.find((entry) => entry.id === 'comparison:read')
    const search = candidates.find((entry) => entry.id === 'comparison:search')
    expect(read).toMatchObject({
      currentExposure: 1,
      supportedRange: { lower: 1000, upper: 1000 },
    })
    expect(search).toMatchObject({
      currentExposure: 3,
      supportedRange: { lower: 3000, upper: 3000 },
    })
    expect(read?.population).toBe('workload')
    expect(search?.population).toBe('workload')
    const ranked = rankCandidates(candidates as never)
    expect(ranked.order.slice(0, 2).map((entry) => [entry.id, entry.rank])).toEqual([
      ['comparison:search', 1],
      ['comparison:read', 2],
    ])
    expect(ranked.globalWinner?.id).toBe('comparison:search')
    expect(ranked.withheldGlobalWinner).toBe(false)
  })
})
function tokenomicsMarkerForAutomation(): string {
  return backlogTaskMarker('tokenomics', automation, registryIdOf(project))
}
