import { describe, expect, it } from 'vitest'
import { backlogTaskMarker, registryIdOf } from '../src/host/schedule.ts'
import {
  buildTokenomicsEvidenceTool,
  collectTokenomicsEvidence,
  type ProjectUsageEvidenceShape,
  type ProjectUsageQueryShape,
  type ProjectUsageResultShape,
  type TokenomicsEvidenceDeps,
  type UsageTotalShape,
} from '../src/host/tokenomics-evidence.ts'
import {
  AUTOMATION_CHECKOUT,
  BOUND_ROOT,
  DAY,
  MINUTE,
  SYNTHETIC_TARIFFS,
  T,
  TOKENOMICS_CONFIG,
  tokenomicsCandidate,
  tokenomicsMarker,
} from './fixtures/tokenomics/index.ts'

function totals(overrides: Partial<UsageTotalShape> = {}): UsageTotalShape {
  return {
    inputTokens: 100,
    cacheReadTokens: 20,
    cacheWriteTokens: 10,
    outputTokens: 30,
    totalTokens: 160,
    messages: 1,
    messagesWithUsage: 1,
    completeMessages: 1,
    ...overrides,
  }
}

function route(
  provider: string | undefined,
  model: string | undefined,
  usage: UsageTotalShape,
  resolved = true,
) {
  return {
    ...(provider === undefined ? {} : { provider }),
    ...(model === undefined ? {} : { model }),
    resolved,
    usage,
    attempts: 0,
  }
}

function episode(
  id: string,
  overrides: Partial<ProjectUsageEvidenceShape['episodes'][number]> = {},
) {
  return {
    id,
    sessionId: id,
    start: T - 2 * 60 * MINUTE,
    end: T - 60 * MINUTE,
    durationMs: 60 * MINUTE,
    activeMs: 20 * MINUTE,
    steps: 2,
    toolCalls: 1,
    outcome: 'completed',
    verified: true,
    verifiedResult: true,
    finalOutcome: 'completed',
    finalVerifiedResult: true,
    checkpoints: [{ at: T - 70 * MINUTE, outcome: 'done', verifiedCount: 1 }],
    humanMessages: 1,
    failures: 0,
    children: [],
    usage: totals(),
    ...overrides,
  }
}

function syntheticEvidence(
  overrides: Partial<ProjectUsageEvidenceShape> = {},
): ProjectUsageEvidenceShape {
  const zero = totals({
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    messages: 0,
    messagesWithUsage: 0,
    completeMessages: 0,
  })
  const { usage: usageOverride, coverage: coverageOverride, ...rest } = overrides
  const attributed = usageOverride?.attributed ?? totals()
  return {
    root: BOUND_ROOT,
    window: { from: T - DAY, to: T },
    sessions: 2,
    excluded: 0,
    unlinkedChildren: 0,
    episodes: [episode('episode-1')],
    omittedEpisodes: 0,
    usage: {
      attributed,
      own: attributed,
      children: zero,
      outsideEpisodes: zero,
      unlinked: zero,
      attempts: {
        attributed: zero,
        unresolved: zero,
        independentDeltas: 0,
        cumulativeSnapshots: 0,
        alreadyRepresented: 0,
        ambiguous: 0,
      },
      ...usageOverride,
    },
    routes: rest.routes ?? [route('synthetic-provider', 'synthetic-model', attributed)],
    attempts: [],
    unlinked: [],
    outsideEpisodes: [],
    coverage: {
      steps: 2,
      stepsWithUsage: 2,
      messages: 1,
      messagesWithUsage: 1,
      stepCoverage: 1,
      messageCoverage: 1,
      componentCoverage: 1,
      routeCoverage: 1,
      attemptCoverage: 1,
      outcomeCoverage: 1,
      coverage: 1,
      ...coverageOverride,
    },
    ...rest,
  }
}

function baseDeps(overrides: Partial<TokenomicsEvidenceDeps> = {}): {
  deps: TokenomicsEvidenceDeps
  sourceCalls: ProjectUsageQueryShape[]
  tariffCalls: string[]
} {
  const sourceCalls: ProjectUsageQueryShape[] = []
  const tariffCalls: string[] = []
  const evidence = syntheticEvidence()
  const deps: TokenomicsEvidenceDeps = {
    boundRoot: BOUND_ROOT,
    automationCheckout: AUTOMATION_CHECKOUT,
    config: TOKENOMICS_CONFIG,
    callerPrompt: `Scheduled task ${tokenomicsMarker()}`,
    now: T + 30 * MINUTE,
    runStart: T + 17 * MINUTE,
    isDirectory: () => true,
    loadRecords: async () => [],
    loadResearchSessions: async () => [],
    loadTariffs: async (root) => {
      tariffCalls.push(root)
      return { ok: true, present: false, entries: [], diagnostics: [] }
    },
    source: {
      collectProjectUsageEvidence: async (query) => {
        sourceCalls.push(query)
        return { ok: true, evidence } as ProjectUsageResultShape
      },
    },
    ...overrides,
  }
  return { deps, sourceCalls, tariffCalls }
}

describe('tokenomics evidence authorization and refusal order', () => {
  it('refuses absence of marker, another job marker, ordinary caller, disabled job, unrelated root, unsupported window, and missing source before project or tariff reads', async () => {
    const cases: Array<[Partial<TokenomicsEvidenceDeps>, Record<string, unknown>, string]> = [
      [
        { config: TOKENOMICS_CONFIG, callerPrompt: `Task ${tokenomicsMarker()}` },
        { window: 'recent' },
        'ok',
      ],
      [
        { config: TOKENOMICS_CONFIG, callerPrompt: 'ordinary session in automation checkout' },
        {},
        'caller',
      ],
      [
        { config: TOKENOMICS_CONFIG, callerPrompt: 'marker job=performance-tuning checkout=x' },
        {},
        'caller',
      ],
      [
        {
          config: {
            ...TOKENOMICS_CONFIG,
            jobs: [{ ...TOKENOMICS_CONFIG.jobs[0]!, enabled: false }],
          },
        },
        {},
        'disabled',
      ],
      [{}, { root: '/unrelated-root' }, 'unrelated-root'],
      [{}, { window: 'yesterday' }, 'unsupported-window'],
      [{ source: undefined }, {}, 'required-source'],
      [
        {
          callerPrompt: `Task ${backlogTaskMarker('tokenomics', AUTOMATION_CHECKOUT, 'other-registry')}`,
        },
        {},
        'caller',
      ],
      [
        {
          callerPrompt: `Task ${backlogTaskMarker('tokenomics', '/other-checkout', registryIdOf(BOUND_ROOT))}`,
        },
        {},
        'caller',
      ],
    ]
    for (const [overrides, request, expected] of cases) {
      const { deps, sourceCalls, tariffCalls } = baseDeps(overrides)
      const result = await collectTokenomicsEvidence(request, deps)
      if (expected === 'ok') {
        expect(result.ok).toBe(true)
      } else {
        expect(result, expected).toMatchObject({ ok: false, reason: expected })
      }
      if (expected !== 'ok') {
        expect(sourceCalls, expected).toEqual([])
        expect(tariffCalls, expected).toEqual([])
      }
    }
    const { deps, sourceCalls, tariffCalls } = baseDeps({ isDirectory: () => false })
    expect(await collectTokenomicsEvidence({}, deps)).toMatchObject({
      ok: false,
      reason: 'unreadable-root',
    })
    expect(sourceCalls).toEqual([])
    expect(tariffCalls).toEqual([])
    // Relative root is refused before any read.
    const invalidRoot = baseDeps()
    expect(
      await collectTokenomicsEvidence({ root: 'relative/main' }, invalidRoot.deps),
    ).toMatchObject({ ok: false, reason: 'root' })
    expect(invalidRoot.sourceCalls).toEqual([])
  })

  it('passes only narrowing exclusions to the authorized source and degrades explicit optional tariff/source failures', async () => {
    const { deps, sourceCalls, tariffCalls } = baseDeps({
      callerSessionId: 'caller-session',
      loadResearchSessions: async () => ['research-session'],
    })
    const result = await collectTokenomicsEvidence(
      { window: 'current', exclude: ['extra-session', 'extra-session'] },
      deps,
    )
    expect(result.ok).toBe(true)
    expect(sourceCalls).toHaveLength(2)
    const workloadQuery = sourceCalls.find((query) => query.kind === 'workload')
    expect(workloadQuery).toMatchObject({
      root: BOUND_ROOT,
      from: T - DAY,
      to: T,
      kind: 'workload',
    })
    expect(workloadQuery?.exclude).toEqual(
      expect.arrayContaining(['extra-session', 'research-session', 'caller-session']),
    )
    expect(sourceCalls.find((query) => query.kind === 'research')).toMatchObject({
      root: AUTOMATION_CHECKOUT,
      kind: 'research',
      include: expect.arrayContaining(['research-session', 'caller-session']),
    })
    expect(tariffCalls).toEqual([BOUND_ROOT])
    if (!result.ok) return
    expect(result.mode).toBe('resource')
    expect(result.missing).toEqual(
      expect.arrayContaining([expect.objectContaining({ area: 'tariffs' })]),
    )
    expect(result.sources).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'tariffs', status: 'missing' })]),
    )
    // Invalid tariff diagnostics degrade only affected monetary values.
    const invalid = baseDeps({
      loadTariffs: async () => ({
        ok: false,
        present: true,
        entries: [],
        diagnostics: [
          { path: 'tariffs[0].inputPerMillion', message: 'rate must be finite and non-negative' },
        ],
      }),
    })
    const invalidResult = await collectTokenomicsEvidence({}, invalid.deps)
    expect(invalidResult.ok).toBe(true)
    if (!invalidResult.ok) return
    expect(invalidResult.missing).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ area: 'tariffs.tariffs[0].inputPerMillion' }),
      ]),
    )
    expect((invalidResult.sources as Array<{ name: string; status: string }>)[1]?.status).toBe(
      'invalid',
    )
    // Required source failure returns one actionable remedy and no successful empty bundle.
    const failed = baseDeps({
      source: {
        collectProjectUsageEvidence: async () => ({
          ok: false,
          reason: 'unreadable source',
          remedy: 'Restore the observability service and retry',
        }),
      },
    })
    expect(await collectTokenomicsEvidence({}, failed.deps)).toEqual({
      ok: false,
      reason: 'required-source',
      remedy: 'Restore the observability service and retry',
    })
    const throwing = baseDeps({
      source: {
        collectProjectUsageEvidence: async () => {
          throw new Error('source crashed')
        },
      },
    })
    expect(await collectTokenomicsEvidence({}, throwing.deps)).toMatchObject({
      ok: false,
      reason: 'required-source',
    })
  })
})

describe('bounded aggregate evidence response and failure reporting', () => {
  it('returns every required field with provenance, coverage, routes, attempts, costs, unknown percentiles when absent, and no raw content', async () => {
    const zero = totals({
      inputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      messages: 0,
      messagesWithUsage: 0,
      completeMessages: 0,
    })
    const evidence = syntheticEvidence({
      episodes: [
        episode('episode-1', {
          usage: totals({
            inputTokens: 400,
            outputTokens: 100,
            totalTokens: 500,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
          }),
        }),
        episode('episode-2', {
          outcome: 'failed',
          verified: false,
          verifiedResult: false,
          finalOutcome: 'failed',
          activeMs: 10 * MINUTE,
          usage: totals({
            inputTokens: 100,
            outputTokens: 20,
            totalTokens: 120,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
          }),
        }),
        episode('episode-3', {
          outcome: 'open',
          verified: false,
          verifiedResult: false,
          finalOutcome: 'open',
        }),
      ],
      routes: [
        route(
          'synthetic-provider',
          'synthetic-model',
          totals({
            inputTokens: 400,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: 60,
            totalTokens: 460,
          }),
        ),
        route(
          'codex',
          'codex-default',
          totals({
            inputTokens: 100,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: 10,
            totalTokens: 110,
          }),
          false,
        ),
      ],
      usage: {
        attributed: totals(),
        own: totals(),
        children: zero,
        outsideEpisodes: zero,
        unlinked: totals({
          inputTokens: 30,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          outputTokens: 5,
          totalTokens: 35,
          messages: 1,
        }),
        attempts: {
          attributed: totals({
            inputTokens: 7,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: 2,
            totalTokens: 9,
          }),
          unresolved: totals({
            inputTokens: 3,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: 1,
            totalTokens: 4,
          }),
          independentDeltas: 1,
          cumulativeSnapshots: 0,
          alreadyRepresented: 1,
          ambiguous: 1,
        },
      },
      coverage: {
        steps: 2,
        stepsWithUsage: 1,
        messages: 2,
        messagesWithUsage: 1,
        stepCoverage: 0.5,
        messageCoverage: 0.5,
        componentCoverage: 0.5,
        routeCoverage: 0.5,
        attemptCoverage: 0.5,
        outcomeCoverage: 0.5,
        coverage: 0.5,
      },
      unlinkedChildren: 1,
      unlinked: [
        {
          sessionId: 'unlinked-child',
          parentSession: 'missing-parent',
          usage: totals(),
          attempts: [],
        },
      ],
    })
    const { deps } = baseDeps({
      loadTariffs: async () => ({
        ok: true,
        present: true,
        entries: SYNTHETIC_TARIFFS,
        diagnostics: [],
      }),
      source: { collectProjectUsageEvidence: async () => ({ ok: true, evidence }) },
    })
    const result = await collectTokenomicsEvidence({ window: 'recent' }, deps)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    for (const key of [
      'window',
      'mode',
      'sources',
      'coverage',
      'usage',
      'cost',
      'outcomes',
      'effectiveness',
      'guardrails',
      'candidates',
      'research',
      'missing',
      'omitted',
    ]) {
      expect(result).toHaveProperty(key)
    }
    expect(result.window).toEqual({ from: T - 7 * DAY, to: T, label: 'recent' })
    expect(result.sources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'sessions',
          status: 'read',
          provenance: expect.stringContaining('observabilityEvidence'),
        }),
        expect.objectContaining({
          name: 'tariffs',
          status: 'read',
          observations: SYNTHETIC_TARIFFS.length,
        }),
      ]),
    )
    expect(result.coverage).toMatchObject({
      stepCoverage: 0.5,
      messageCoverage: 0.5,
      componentCoverage: 0.5,
      routeCoverage: 0.5,
      attemptCoverage: 0.5,
      tariffCoverage: expect.any(Number),
    })
    const usage = result.usage as Record<string, unknown>
    expect(usage).toHaveProperty('components')
    expect(usage).toHaveProperty('byRoute')
    expect(usage).toHaveProperty('attempts')
    const cost = result.cost as { mode: string; totals: Array<{ mode: string }>; unknown: string[] }
    expect(cost.mode).toBe('estimated')
    expect(cost.totals.some((entry) => entry.mode === 'estimated')).toBe(true)
    expect(cost.unknown.length).toBeGreaterThan(0)
    const outcomes = result.outcomes as Record<string, unknown>
    expect(outcomes).toMatchObject({
      completed: 1,
      verifiedResult: 1,
      failed: 1,
      open: 1,
      total: 3,
      percentiles: { activeMinutes: { n: 3 }, tokensPerEpisode: { n: 3 } },
    })
    const effectiveness = result.effectiveness as Record<string, unknown>
    expect(effectiveness).toHaveProperty('known')
    expect(effectiveness).toHaveProperty('reason')
    expect(effectiveness).toHaveProperty('mode')
    expect(effectiveness).toHaveProperty('unit')
    const guardrails = result.guardrails as { checks: unknown[]; comparison: string }
    expect(guardrails.comparison).toBe('current-window-only')
    expect(Array.isArray(guardrails.checks)).toBe(true)
    const candidates = result.candidates as Array<{
      type: string
      gap?: { observedExposure: number; savings: string; blockedDecision: string }
    }>
    expect(
      candidates.some(
        (candidate) =>
          candidate.type === 'measurement-gap' &&
          candidate.gap?.savings === 'unknown' &&
          candidate.gap.observedExposure > 0,
      ),
    ).toBe(true)
    expect(result.missing).toEqual(
      expect.arrayContaining([expect.objectContaining({ area: 'usage.components' })]),
    )
    const research = result.research as Record<string, unknown>
    expect(research).toMatchObject({
      available: false,
      partial: true,
      cutoff: T + 30 * MINUTE,
      netSaving: 'unknown',
    })
    const text = JSON.stringify(result)
    expect(text).not.toContain('PRIVATE-')
    expect(text).not.toContain('inputPerMillion')
    expect(text).not.toContain('Authorization')
    expect(text).not.toContain('credentials')
    expect(text).not.toContain(BOUND_ROOT)
    // No sample means absent percentiles, never zero.
    const empty = baseDeps({
      source: {
        collectProjectUsageEvidence: async () => ({
          ok: true,
          evidence: syntheticEvidence({
            episodes: [],
            usage: {
              attributed: totals({ messages: 0 }),
              own: totals({ messages: 0 }),
              children: totals({ messages: 0 }),
              outsideEpisodes: totals({ messages: 0 }),
              unlinked: totals({ messages: 0 }),
              attempts: syntheticEvidence().usage.attempts,
            },
          }),
        }),
      },
    })
    const emptyResult = await collectTokenomicsEvidence({}, empty.deps)
    expect(emptyResult.ok).toBe(true)
    if (emptyResult.ok) {
      const emptyOutcomes = emptyResult.outcomes as {
        percentiles: Record<string, { n: number; p50?: number }>
      }
      expect(emptyOutcomes.percentiles.activeMinutes).toEqual({ n: 0 })
      expect(emptyOutcomes.percentiles.activeMinutes?.p50).toBeUndefined()
    }
  })

  it('bounds candidates and reports omitted counts and a coverage limitation without returning an unbounded dump', async () => {
    const extras = Array.from({ length: 50 }, (_unused, index) =>
      tokenomicsCandidate({
        id: `extra-${String(index)}`,
        component: 'Workflows',
        mechanism: `extra synthetic candidate ${String(index)}`,
      }),
    )
    const { deps } = baseDeps({ candidates: extras, maxBytes: 2500 })
    const result = await collectTokenomicsEvidence({}, deps)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(Buffer.byteLength(JSON.stringify(result), 'utf8')).toBeLessThanOrEqual(2500)
    const omitted = result.omitted as { candidates: number }
    expect(omitted.candidates).toBeGreaterThan(0)
    expect(result.missing).toEqual(
      expect.arrayContaining([expect.objectContaining({ area: 'candidate-bundle' })]),
    )
    expect((result.coverage as Record<string, unknown>).candidateCoverage).toBeLessThan(1)
  })

  it('handles optional unknown percentiles and optional failure without fabricating values', async () => {
    const failedResearch = baseDeps({
      callerSessionId: 'caller-research',
      loadResearchSessions: async () => ['research-root'],
      source: {
        collectProjectUsageEvidence: async (query) => {
          if (query.kind === 'research')
            return {
              ok: false,
              reason: 'incomplete research source',
              remedy: 'Retry with instrumentation',
            }
          return { ok: true, evidence: syntheticEvidence() }
        },
      },
    })
    const result = await collectTokenomicsEvidence({}, failedResearch.deps)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.research).toMatchObject({ available: false, partial: true, netSaving: 'unknown' })
    expect((result.research as { limitation?: string }).limitation).toBe(
      'incomplete research source',
    )
    expect(result.missing).toEqual(
      expect.arrayContaining([expect.objectContaining({ area: 'research' })]),
    )
  })
})

describe('separate research accounting at its own cutoff', () => {
  it('isolates late investigation activity after T from unchanged workload bounds and measurements', async () => {
    const now = T + 2 * 60 * 60_000
    const queries: ProjectUsageQueryShape[] = []
    const workload = syntheticEvidence({
      window: { from: T - DAY, to: T },
      usage: {
        attributed: totals({
          inputTokens: 500,
          cacheReadTokens: 100,
          cacheWriteTokens: 0,
          outputTokens: 50,
          totalTokens: 650,
        }),
        own: totals({
          inputTokens: 500,
          cacheReadTokens: 100,
          cacheWriteTokens: 0,
          outputTokens: 50,
          totalTokens: 650,
        }),
        children: totals({
          inputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          outputTokens: 0,
          totalTokens: 0,
          messages: 0,
        }),
        outsideEpisodes: totals({
          inputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          outputTokens: 0,
          totalTokens: 0,
          messages: 0,
        }),
        unlinked: totals({
          inputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          outputTokens: 0,
          totalTokens: 0,
          messages: 0,
        }),
        attempts: syntheticEvidence().usage.attempts,
      },
      routes: [
        route(
          'synthetic-provider',
          'synthetic-model',
          totals({
            inputTokens: 500,
            cacheReadTokens: 100,
            cacheWriteTokens: 0,
            outputTokens: 50,
            totalTokens: 650,
          }),
        ),
      ],
    })
    const research = syntheticEvidence({
      window: { from: T - DAY, to: now },
      sessions: 2,
      usage: {
        attributed: totals({
          inputTokens: 900,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          outputTokens: 100,
          totalTokens: 1000,
        }),
        own: totals({
          inputTokens: 900,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          outputTokens: 100,
          totalTokens: 1000,
        }),
        children: totals({
          inputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          outputTokens: 0,
          totalTokens: 0,
          messages: 0,
        }),
        outsideEpisodes: totals({
          inputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          outputTokens: 0,
          totalTokens: 0,
          messages: 0,
        }),
        unlinked: totals({
          inputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          outputTokens: 0,
          totalTokens: 0,
          messages: 0,
        }),
        attempts: syntheticEvidence().usage.attempts,
      },
      routes: [
        route(
          'synthetic-provider',
          'synthetic-model',
          totals({
            inputTokens: 900,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: 100,
            totalTokens: 1000,
          }),
        ),
      ],
    })
    const deps: TokenomicsEvidenceDeps = {
      ...baseDeps().deps,
      now,
      callerSessionId: 'research-investigation',
      loadResearchSessions: async () => ['research-investigation'],
      loadTariffs: async () => ({
        ok: true,
        present: true,
        entries: SYNTHETIC_TARIFFS,
        diagnostics: [],
      }),
      source: {
        collectProjectUsageEvidence: async (query) => {
          queries.push(query)
          return { ok: true, evidence: query.kind === 'research' ? research : workload }
        },
      },
    }
    const result = await collectTokenomicsEvidence({ window: 'current' }, deps)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(queries).toHaveLength(2)
    const workloadQuery = queries.find((query) => query.kind === 'workload')
    const researchQuery = queries.find((query) => query.kind === 'research')
    expect(workloadQuery).toMatchObject({ root: BOUND_ROOT, from: T - DAY, to: T })
    expect(workloadQuery?.exclude).toEqual(expect.arrayContaining(['research-investigation']))
    expect(researchQuery).toMatchObject({
      root: AUTOMATION_CHECKOUT,
      from: T - DAY,
      to: now,
      include: ['research-investigation'],
      kind: 'research',
    })
    expect(result.window).toEqual({ from: T - DAY, to: T, label: 'current' })
    expect(result.usage).toMatchObject({ components: { inputTokens: 500, outputTokens: 50 } })
    const researchResult = result.research as Record<string, unknown>
    expect(researchResult).toMatchObject({
      available: true,
      partial: true,
      cutoff: now,
      sessions: 2,
      netSaving: 'unknown',
      usage: { inputTokens: 900, outputTokens: 100 },
    })
    expect(JSON.stringify(result.research)).not.toContain('netBenefit')
    expect(result.missing).toEqual(
      expect.arrayContaining([expect.objectContaining({ area: 'research' })]),
    )
    // Separate research cost remains separate from the workload cost summary.
    expect(result.cost).not.toEqual(researchResult.cost)
  })
})

describe('cost per verified result basis completeness', () => {
  it('falls back to resource mode when only part of the route table is priced', async () => {
    const evidence = syntheticEvidence({
      episodes: [1, 2, 3].map((index) =>
        episode(`episode-${String(index)}`, {
          start: T - index * MINUTE - 3 * MINUTE,
          end: T - index * MINUTE - 2 * MINUTE,
        }),
      ),
      routes: [
        route('synthetic-provider', 'synthetic-model', totals()),
        route('unpriced-provider', 'unpriced-model', totals()),
      ],
      usage: {
        attributed: totals({
          inputTokens: 200,
          cacheReadTokens: 40,
          cacheWriteTokens: 20,
          outputTokens: 60,
          totalTokens: 320,
        }),
        own: totals({
          inputTokens: 200,
          cacheReadTokens: 40,
          cacheWriteTokens: 20,
          outputTokens: 60,
          totalTokens: 320,
        }),
        children: totals({
          inputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          outputTokens: 0,
          totalTokens: 0,
          messages: 0,
          messagesWithUsage: 0,
          completeMessages: 0,
        }),
        outsideEpisodes: totals({
          inputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          outputTokens: 0,
          totalTokens: 0,
          messages: 0,
          messagesWithUsage: 0,
          completeMessages: 0,
        }),
        unlinked: totals({
          inputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          outputTokens: 0,
          totalTokens: 0,
          messages: 0,
          messagesWithUsage: 0,
          completeMessages: 0,
        }),
        attempts: syntheticEvidence().usage.attempts,
      },
    })
    const { deps } = baseDeps({
      loadTariffs: async () => ({
        ok: true,
        present: true,
        entries: SYNTHETIC_TARIFFS,
        diagnostics: [],
      }),
      source: { collectProjectUsageEvidence: async () => ({ ok: true, evidence }) },
    })
    const result = await collectTokenomicsEvidence({ window: 'recent' }, deps)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const effectiveness = result.effectiveness as Record<string, unknown>
    expect(effectiveness).toMatchObject({
      known: true,
      mode: 'resource',
      unit: 'tokens',
      verifiedResults: 3,
    })
    // Attributed tokens across both routes (160 each), not a partial monetary subtotal.
    expect(effectiveness.value).toBe((160 * 2) / 3)
  })

  it('keeps partial confirmed charges out of whole-cohort effectiveness through the registered evidence tool', async () => {
    const zero = totals({
      inputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      messages: 0,
      messagesWithUsage: 0,
      completeMessages: 0,
    })
    const routeUsage = (amount: number) =>
      totals({
        inputTokens: amount,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 0,
        totalTokens: amount,
        messages: 5,
        messagesWithUsage: 5,
        completeMessages: 5,
      })
    const evidence = syntheticEvidence({
      episodes: Array.from({ length: 10 }, (_unused, index) =>
        episode(`billed-route-${String(index)}`, {
          start: T - 3 * 60 * MINUTE + index * 1000,
          end: T - 2 * 60 * MINUTE + index * 1000,
        }),
      ),
      routes: [
        route('synthetic-provider', 'synthetic-model', routeUsage(800)),
        route('other-provider', 'other-model', routeUsage(800)),
      ],
      usage: {
        attributed: totals({
          inputTokens: 1600,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          outputTokens: 0,
          totalTokens: 1600,
          messages: 10,
          messagesWithUsage: 10,
          completeMessages: 10,
        }),
        own: zero,
        children: zero,
        outsideEpisodes: zero,
        unlinked: zero,
        attempts: syntheticEvidence().usage.attempts,
      },
    })
    const tool = buildTokenomicsEvidenceTool({
      resolveRoot: () => AUTOMATION_CHECKOUT,
      readConfig: () => TOKENOMICS_CONFIG,
      mainRoot: () => BOUND_ROOT,
      callerPrompt: () => `Scheduled task ${tokenomicsMarker()}`,
      now: () => T + 30 * MINUTE,
      runStart: () => T + 17 * MINUTE,
      evidenceService: () => ({
        collectProjectUsageEvidence: async () => ({ ok: true, evidence }),
      }),
      loadTariffs: async () => ({ ok: true, present: false, entries: [], diagnostics: [] }),
      billedCharges: [
        {
          amount: 12,
          currency: 'SYN',
          population: 'synthetic-provider/synthetic-model',
          attributable: true,
          confirmed: true,
        },
      ],
      isDirectory: () => true,
    })
    const result = (await tool.execute({ window: 'recent' }, {} as never)) as Record<
      string,
      unknown
    >
    expect(result.ok).toBe(true)
    const cost = result.cost as {
      billingCoverage: number
      totals: Array<{ mode: string; unit: string; amount: number; currency?: string }>
    }
    expect(cost.billingCoverage).toBeCloseTo(0.5)
    expect(cost.totals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ mode: 'billed', amount: 12, currency: 'SYN' }),
        expect.objectContaining({ mode: 'resource', unit: 'tokens', amount: 1600 }),
      ]),
    )
    expect(result.effectiveness).toMatchObject({
      known: false,
      verifiedResults: 10,
      unit: 'tokens',
    })
  })

  it('keeps effectiveness unknown when component coverage or attribution is incomplete', async () => {
    const evidence = syntheticEvidence({
      episodes: [1, 2, 3].map((index) =>
        episode(`episode-${String(index)}`, {
          start: T - index * MINUTE - 3 * MINUTE,
          end: T - index * MINUTE - 2 * MINUTE,
        }),
      ),
      coverage: {
        steps: 2,
        stepsWithUsage: 1,
        messages: 2,
        messagesWithUsage: 1,
        stepCoverage: 0.5,
        messageCoverage: 0.5,
        componentCoverage: 0.5,
        routeCoverage: 0.5,
        attemptCoverage: 0.5,
        outcomeCoverage: 0.5,
        coverage: 0.5,
      },
    })
    const { deps } = baseDeps({
      loadTariffs: async () => ({ ok: true, present: true, entries: [], diagnostics: [] }),
      source: { collectProjectUsageEvidence: async () => ({ ok: true, evidence }) },
    })
    const result = await collectTokenomicsEvidence({ window: 'recent' }, deps)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.effectiveness).toMatchObject({
      known: false,
      mode: 'unknown',
      verifiedResults: 3,
    })
    expect((result.effectiveness as Record<string, unknown>).reason).toMatch(/coverage/iu)
  })
})

describe('tokenomics evidence hardening regressions', () => {
  it('counts independent attempts once in resource totals, marks attempts monetary pricing unknown, and never leaks source paths', async () => {
    const base = syntheticEvidence()
    const attemptUsage = totals({
      inputTokens: 60,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      totalTokens: 60,
    })
    const evidence = {
      ...base,
      usage: {
        ...base.usage,
        attempts: { ...base.usage.attempts, attributed: attemptUsage },
      },
      routes: [route('synthetic-provider', 'synthetic-model', base.usage.attributed)],
    }
    const { deps } = baseDeps({
      source: { collectProjectUsageEvidence: async () => ({ ok: true, evidence }) },
      loadTariffs: async () => ({
        ok: true,
        present: true,
        entries: SYNTHETIC_TARIFFS,
        diagnostics: [],
      }),
    })
    const result = await collectTokenomicsEvidence({ window: 'recent' }, deps)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const cost = result.cost as {
      totals: Array<{ mode: string; unit: string; amount: number }>
      entries: Array<{ mode: string; status: string; population?: string }>
    }
    const resourceTotal = cost.totals.find(
      (entry) => entry.mode === 'resource' && entry.unit === 'tokens',
    )
    expect(resourceTotal?.amount).toBe(160 + 60)
    expect(cost.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ mode: 'estimated', status: 'unknown', population: 'attempts' }),
      ]),
    )
    const failing = baseDeps({
      source: {
        collectProjectUsageEvidence: async () => {
          throw new Error('ENOENT: private synthetic path /synthetic/owner/session.jsonl')
        },
      },
    })
    const failed = await collectTokenomicsEvidence({}, failing.deps)
    expect(failed).toMatchObject({ ok: false, reason: 'required-source' })
    expect(JSON.stringify(failed)).not.toContain('ENOENT')
    expect(JSON.stringify(failed)).not.toContain('private synthetic path')
  })

  it('reports unknown token percentiles and no supported resource total when no assistant message has usage', async () => {
    const base = syntheticEvidence()
    const zero = totals({
      inputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      messages: 0,
      messagesWithUsage: 0,
      completeMessages: 0,
    })
    const evidence = {
      ...base,
      episodes: [episode('episode-no-usage', { usage: totals({ messagesWithUsage: 0 }) })],
      usage: {
        ...base.usage,
        attributed: totals({ messages: 1, messagesWithUsage: 0, completeMessages: 0 }),
      },
      routes: [route('synthetic-provider', 'synthetic-model', zero)],
    }
    const { deps } = baseDeps({
      source: { collectProjectUsageEvidence: async () => ({ ok: true, evidence }) },
    })
    const result = await collectTokenomicsEvidence({ window: 'recent' }, deps)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const outcomes = result.outcomes as {
      percentiles: { tokensPerEpisode: { n: number; p50?: number } }
    }
    expect(outcomes.percentiles.tokensPerEpisode).toEqual({ n: 0 })
    const cost = result.cost as { totals: Array<{ mode: string; unit: string }> }
    expect(cost.totals.some((entry) => entry.mode === 'resource' && entry.unit === 'tokens')).toBe(
      false,
    )
  })
})
