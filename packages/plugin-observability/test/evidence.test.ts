import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { describe, expect, it } from 'vitest'
import {
  collectProjectEvidence,
  collectProjectUsageEvidence,
  EVIDENCE_EPISODE_LIMIT,
  evaluateHypotheses,
  evidenceDistribution,
  evidenceWindow,
  PROJECT_EVIDENCE_SERVICE,
  type ProjectEvidenceApi,
  scorecards,
} from '../src/host/evidence.ts'
import { apply } from '../src/host/index.ts'
import {
  assistantMessage,
  call,
  closer,
  DAY,
  emptySample,
  FixtureQuery,
  type FixtureSession,
  HOUR,
  human,
  INSTANT,
  MINUTE,
  midnightSession,
  nestedToolSession,
  PROJECT,
  parallelChildren,
  result,
  session,
  step,
  unlinkedChild,
} from './fixtures/evidence.ts'

const CURRENT = evidenceWindow('current', INSTANT)

async function collect(
  query: FixtureQuery,
  bounds: { readonly from: number; readonly to: number } = CURRENT,
  extra: { readonly root?: string; readonly exclude?: readonly string[] } = {},
): Promise<Awaited<ReturnType<typeof collectProjectEvidence>>> {
  return collectProjectEvidence({
    query,
    root: extra.root ?? PROJECT,
    from: bounds.from,
    to: bounds.to,
    ...(extra.exclude === undefined ? {} : { exclude: extra.exclude }),
  })
}

async function evidenceOf(
  query: FixtureQuery,
  bounds: { readonly from: number; readonly to: number } = CURRENT,
  extra: { readonly root?: string; readonly exclude?: readonly string[] } = {},
) {
  const result = await collect(query, bounds, extra)
  if (!result.ok) throw new Error(`${result.reason}: ${result.remedy}`)
  return result.evidence
}

/** One root session with a human message, a step, and a completed close. */
function workingSession(id: string, at: number): FixtureSession {
  return session(id, [
    human(at),
    ...step(1, at, 10 * MINUTE),
    closer('completed', at + 12 * MINUTE),
  ])
}

describe('fixed observation windows', () => {
  it('resolves current, previous, recent, and historical bounds from the UTC instant', () => {
    expect(evidenceWindow('current', INSTANT)).toEqual({
      label: 'current',
      from: INSTANT - DAY,
      to: INSTANT,
    })
    expect(evidenceWindow('previous', INSTANT)).toEqual({
      label: 'previous',
      from: INSTANT - 2 * DAY,
      to: INSTANT - DAY,
    })
    expect(evidenceWindow('recent', INSTANT)).toEqual({
      label: 'recent',
      from: INSTANT - 7 * DAY,
      to: INSTANT,
    })
    expect(evidenceWindow('historical', INSTANT)).toEqual({
      label: 'historical',
      from: INSTANT - 30 * DAY,
      to: INSTANT,
    })
  })

  it('reads the current and the previous equal window separately', async () => {
    const query = new FixtureQuery([
      workingSession('current', INSTANT - 2 * HOUR),
      session('previous', [
        human(INSTANT - 26 * HOUR),
        ...step(1, INSTANT - 26 * HOUR),
        closer('completed', INSTANT - 26 * HOUR + 2 * MINUTE),
      ]),
    ])
    const current = await evidenceOf(query)
    expect(current.window).toEqual({ from: CURRENT.from, to: CURRENT.to })
    expect(current.episodes.map((episode) => episode.id)).toEqual(['current#1'])
    const previous = await evidenceOf(query, evidenceWindow('previous', INSTANT))
    expect(previous.episodes.map((episode) => episode.id)).toEqual(['previous#1'])
  })

  it('refuses inverted or non-finite bounds without reading a population', async () => {
    const query = new FixtureQuery([workingSession('current', INSTANT - HOUR)])
    await expect(collect(query, { from: CURRENT.to, to: CURRENT.from })).resolves.toMatchObject({
      ok: false,
      reason: 'invalid window',
    })
    await expect(collect(query, { from: Number.NaN, to: CURRENT.to })).resolves.toMatchObject({
      ok: false,
      reason: 'invalid window',
    })
    expect(query.eventsReads).toEqual([])
  })
})

describe('episode calculations', () => {
  it('counts a nested tool inside its step interval once', async () => {
    const query = new FixtureQuery([nestedToolSession(INSTANT - 2 * HOUR)])
    const evidence = await evidenceOf(query)
    expect(evidence.episodes).toHaveLength(1)
    const [episode] = evidence.episodes
    expect(episode).toMatchObject({
      id: 'nested#1',
      sessionId: 'nested',
      steps: 1,
      toolCalls: 1,
      durationMs: 12 * MINUTE,
      // The tool call at +2..+5 lies inside the step at +0..+10.
      activeMs: 10 * MINUTE,
    })
    expect(evidence.activeMinutes).toMatchObject({ n: 1, p50: 10, p90: 10, p95: 10 })
  })

  it('merges parallel children into the parent episode instead of summing them', async () => {
    const query = new FixtureQuery(parallelChildren(INSTANT - 2 * HOUR))
    const evidence = await evidenceOf(query)
    expect(evidence.sessions).toBe(3)
    expect(evidence.executions).toBe(1)
    expect(evidence.episodeStarts).toBe(1)
    expect(evidence.measuredDurationMs).toBe(30 * MINUTE)
    expect(evidence.measuredActiveMs).toBe(30 * MINUTE)
    expect(evidence.metricCoverage.duration).toBe(1)
    expect(evidence.metricCoverage.resources).toBe(0)
    expect(evidence.episodes).toHaveLength(1)
    expect(evidence.episodes[0]).toMatchObject({
      id: 'parent#1',
      children: 2,
      // Parent work spans 30 minutes; both children lie inside it.
      activeMs: 30 * MINUTE,
    })
    expect(evidence.activeMinutes.p50).toBe(30)
  })

  it('clips an interval crossing local midnight in each adjacent window', async () => {
    const { query, midnight } = midnightSession()
    const before = await evidenceOf(query, { from: midnight - DAY, to: midnight })
    const after = await evidenceOf(query, { from: midnight, to: midnight + DAY })
    expect(before.episodes).toHaveLength(1)
    expect(after.episodes).toHaveLength(1)
    expect(before.executions).toBe(1)
    expect(after.executions).toBe(1)
    expect(before.episodeStarts).toBe(1)
    expect(after.episodeStarts).toBe(0)
    expect(before.measuredDurationMs).toBe(10 * MINUTE)
    expect(after.measuredDurationMs).toBe(10 * MINUTE)
    expect(before.measuredActiveMs).toBe(10 * MINUTE)
    expect(after.measuredActiveMs).toBe(10 * MINUTE)
    expect(before.metricCoverage.duration).toBe(1)
    expect(after.metricCoverage.duration).toBe(1)
    expect(before.metricCoverage.resources).toBe(0)
    // The 20-minute step from 23:50 to 00:10 contributes ten minutes to each
    // window and is counted once in total, never clipped by local day buckets.
    expect(before.episodes[0]?.activeMs).toBe(10 * MINUTE)
    expect(after.episodes[0]?.activeMs).toBe(10 * MINUTE)
    expect((before.episodes[0]?.activeMs ?? 0) + (after.episodes[0]?.activeMs ?? 0)).toBe(
      20 * MINUTE,
    )
  })

  it('reports an unlinked child and keeps the linked owner measured', async () => {
    const query = unlinkedChild(INSTANT - 2 * HOUR)
    const evidence = await evidenceOf(query)
    expect(evidence.unlinkedChildren).toBe(1)
    expect(evidence.episodes.map((episode) => episode.sessionId)).toEqual(['owner'])
    // The orphan's own in-window records still count as an observed session.
    expect(evidence.sessions).toBe(2)
  })

  it('reports unknown percentiles for an empty sample', async () => {
    const evidence = await evidenceOf(emptySample())
    expect(evidence.episodes).toEqual([])
    expect(evidence.sessions).toBe(0)
    expect(evidence.activeMinutes).toEqual({ n: 0 })
    expect(evidence.durationMinutes.p50).toBeUndefined()
    expect(evidence.tokensPerEpisode.p95).toBeUndefined()
    expect(evidence.coverage.coverage).toBe(0)
  })

  it('keeps whole-window aggregates and reports the bounded episode omission', async () => {
    const at = INSTANT - 12 * HOUR
    const events = Array.from({ length: EVIDENCE_EPISODE_LIMIT + 1 }, (_unused, index) => [
      human(at + index * 2 * MINUTE),
      ...step(1, at + index * 2 * MINUTE),
    ]).flat()
    const evidence = await evidenceOf(new FixtureQuery([session('many', events)]))
    expect(evidence.episodes).toHaveLength(EVIDENCE_EPISODE_LIMIT)
    expect(evidence.omittedEpisodes).toBe(1)
    // The distributions still cover the omitted sample.
    expect(evidence.activeMinutes.n).toBe(EVIDENCE_EPISODE_LIMIT + 1)
  })
})

describe('project scope', () => {
  it('refuses an unrelated root and reads no session population', async () => {
    const query = new FixtureQuery([workingSession('current', INSTANT - HOUR)])
    await expect(collect(query, CURRENT, { root: '/elsewhere' })).resolves.toMatchObject({
      ok: false,
      reason: 'unrelated root',
    })
    expect(query.eventsReads).toEqual([])
  })

  it('refuses a root with no recorded project session instead of every workspace', async () => {
    const unresolved = new FixtureQuery([
      session('no-cwd', [human(INSTANT - HOUR)], { cwd: undefined }),
    ])
    await expect(collect(unresolved)).resolves.toMatchObject({
      ok: false,
      reason: 'unrelated root',
    })
    expect(unresolved.eventsReads).toEqual([])
    for (const root of ['', '   ', 'relative/repo', 'D:']) {
      const query = new FixtureQuery([workingSession('current', INSTANT - HOUR)])
      await expect(collect(query, CURRENT, { root })).resolves.toMatchObject({
        ok: false,
        reason: 'invalid root',
      })
      expect(query.eventsReads).toEqual([])
    }
  })

  it('includes sessions beneath the root and excludes a foreign workspace', async () => {
    const nested = session(
      'nested-cwd',
      [
        human(INSTANT - 3 * HOUR),
        ...step(1, INSTANT - 3 * HOUR),
        closer('completed', INSTANT - HOUR),
      ],
      { cwd: '/work/project/worktrees/lane' },
    )
    const query = new FixtureQuery([
      nested,
      session(
        'foreign',
        [
          human(INSTANT - 4 * HOUR),
          ...step(1, INSTANT - 4 * HOUR),
          closer('completed', INSTANT - 4 * HOUR + 2 * MINUTE),
        ],
        { cwd: '/elsewhere' },
      ),
    ])
    const evidence = await evidenceOf(query, CURRENT, { root: '/work/project/' })
    expect(evidence.root).toBe('/work/project')
    expect(evidence.episodes.map((episode) => episode.sessionId)).toEqual(['nested-cwd'])
  })

  it('excludes research sessions and their descendants, preserving unrelated project work', async () => {
    const research = workingSession('research', INSTANT - 5 * HOUR)
    const researchChild = session(
      'research-child',
      [...step(1, INSTANT - 5 * HOUR + 2 * MINUTE), closer('completed', INSTANT - 5 * HOUR)],
      { parent: 'research' },
    )
    const owner = session('owner', [
      human(INSTANT - 4 * HOUR),
      ...step(1, INSTANT - 4 * HOUR, 10 * MINUTE),
      closer('completed', INSTANT - 4 * HOUR + 12 * MINUTE),
    ])
    const ownerChild = session(
      'owner-child',
      [
        ...step(2, INSTANT - 4 * HOUR + 2 * MINUTE, 3 * MINUTE),
        closer('completed', INSTANT - 4 * HOUR, 2),
      ],
      { parent: 'owner', cwd: '/work/project/worktrees/owner' },
    )
    const query = new FixtureQuery([research, researchChild, owner, ownerChild])

    const evidence = await evidenceOf(query, CURRENT, { exclude: ['research'] })
    expect(evidence.excluded).toBe(2)
    expect(evidence.sessions).toBe(2)
    expect(evidence.episodes.map((episode) => episode.sessionId)).toEqual(['owner'])
    expect(query.eventsReads).not.toContain('research')
    expect(query.eventsReads).not.toContain('research-child')

    // An unknown exclusion cannot broaden the measured population.
    const repeated = await evidenceOf(query, CURRENT, { exclude: ['research', 'not-a-session'] })
    expect(repeated).toEqual(evidence)

    // Excluding only the owner's child still keeps the owner measured.
    const narrowed = await evidenceOf(query, CURRENT, { exclude: ['owner-child'] })
    expect(narrowed.excluded).toBe(1)
    expect(narrowed.episodes.map((episode) => episode.sessionId)).toEqual(['owner', 'research'])
  })
})

describe('history and distributions', () => {
  it('measures only the observed samples of an incomplete recent and historical history', async () => {
    const query = new FixtureQuery([
      workingSession('recent-work', INSTANT - 2 * DAY),
      workingSession('old-work', INSTANT - 20 * DAY),
    ])
    const current = await evidenceOf(query)
    expect(current.episodes).toEqual([])
    expect(current.activeMinutes).toEqual({ n: 0 })

    const recent = await evidenceOf(query, evidenceWindow('recent', INSTANT))
    expect(recent.episodes.map((episode) => episode.id)).toEqual(['recent-work#1'])
    expect(recent.activeMinutes.n).toBe(1)

    const historical = await evidenceOf(query, evidenceWindow('historical', INSTANT))
    expect(historical.episodes.map((episode) => episode.id).sort()).toEqual([
      'old-work#1',
      'recent-work#1',
    ])
    // Seven days of history are unavailable, but nothing is invented to fill them.
    expect(historical.activeMinutes).toMatchObject({ n: 2, p50: 10 })
  })

  it('reports no percentiles for an empty sample and all three for a measured one', () => {
    expect(evidenceDistribution([])).toEqual({ n: 0 })
    expect(evidenceDistribution([1, 2, 3, 4])).toEqual({ n: 4, p50: 2, p90: 4, p95: 4 })
  })

  it('keeps attributed child work after the parent episode ended', async () => {
    const from = CURRENT.from
    const parent = session('parent-early', [
      human(from - 10 * MINUTE),
      call('delegate-1', 'delegate', from - 9 * MINUTE),
      ...step(1, from - 10 * MINUTE, 9 * MINUTE),
      closer('completed', from - MINUTE),
    ])
    const child = session(
      'child-late',
      [
        ...step(1, from - 8 * MINUTE, 6 * MINUTE),
        ...step(2, from + 2 * MINUTE, 4 * MINUTE),
        assistantMessage(from + 3 * MINUTE, 200, 2, 1),
      ],
      { parent: 'parent-early' },
    )
    const query = new FixtureQuery([parent, child])
    const current = await evidenceOf(query, CURRENT)
    expect(current.episodes).toHaveLength(1)
    expect(current.episodes[0]).toMatchObject({ steps: 1, tokens: 200 })
    expect(current.coverage.stepsWithUsage).toBe(1)
    // The adjacent previous window holds the parent work while current holds the
    // child work; steps and tokens across both equal the joined window.
    const previous = await evidenceOf(query, evidenceWindow('previous', INSTANT))
    const joined = await evidenceOf(query, evidenceWindow('recent', INSTANT))
    const sumSteps =
      previous.episodes.reduce((total, episode) => total + episode.steps, 0) +
      current.episodes.reduce((total, episode) => total + episode.steps, 0)
    expect(sumSteps).toBe(joined.episodes.reduce((total, episode) => total + episode.steps, 0))
    const sumTokens =
      previous.episodes.reduce((total, episode) => total + episode.tokens, 0) +
      current.episodes.reduce((total, episode) => total + episode.tokens, 0)
    expect(sumTokens).toBe(joined.episodes.reduce((total, episode) => total + episode.tokens, 0))
  })

  it('includes token percentiles only for episodes with recorded usage', async () => {
    const query = new FixtureQuery([
      session('without-usage', [
        human(INSTANT - 3 * HOUR),
        ...step(1, INSTANT - 3 * HOUR),
        closer('completed', INSTANT - 3 * HOUR + 2 * MINUTE),
      ]),
      session('with-usage', [
        human(INSTANT - 90 * MINUTE),
        ...step(1, INSTANT - 90 * MINUTE, 4 * MINUTE),
        assistantMessage(INSTANT - 89 * MINUTE, 150, 1, 1),
        closer('completed', INSTANT - 86 * MINUTE),
      ]),
    ])
    const evidence = await evidenceOf(query)
    expect(evidence.coverage.messagesWithUsage).toBe(1)
    expect(evidence.tokensPerEpisode).toEqual({ n: 1, p50: 150, p90: 150, p95: 150 })
    const noUsage = await evidenceOf(
      new FixtureQuery([
        session('no-usage-only', [
          human(INSTANT - HOUR),
          ...step(1, INSTANT - HOUR),
          closer('completed', INSTANT - HOUR + MINUTE),
        ]),
      ]),
    )
    expect(noUsage.coverage.messagesWithUsage).toBe(0)
    expect(noUsage.tokensPerEpisode).toEqual({ n: 0 })
  })

  it('excludes an episode that only touches the window start with zero work', async () => {
    const from = CURRENT.from
    const query = new FixtureQuery([
      session('boundary', [
        human(from - 5 * MINUTE),
        ...step(1, from - 5 * MINUTE, 5 * MINUTE),
        human(from),
        ...step(2, from, 5 * MINUTE),
        closer('completed', from + 5 * MINUTE, 2),
      ]),
    ])
    const evidence = await evidenceOf(query)
    expect(evidence.episodes).toHaveLength(1)
    expect(evidence.durationMinutes).toEqual({ n: 1, p50: 5, p90: 5, p95: 5 })
  })
})

function snapshotTree(root: string): Record<string, string> {
  const snapshot: Record<string, string> = {}
  const walk = (directory: string): void => {
    for (const name of readdirSync(directory).sort()) {
      const full = join(directory, name)
      const info = statSync(full)
      if (info.isDirectory()) {
        snapshot[`${relative(root, full)}|dir`] = String(info.mtimeMs)
        walk(full)
      } else {
        snapshot[relative(root, full)] = readFileSync(full).toString('base64')
      }
    }
  }
  walk(root)
  return snapshot
}

describe('optional Cordis evidence service', () => {
  it('provides the read-only collection service through the Host context', async () => {
    const query = new FixtureQuery([workingSession('service', INSTANT - HOUR)])
    const provided = new Map<string, unknown>()
    const ctx = {
      effect(callback: () => () => void) {
        callback()
        return () => {}
      },
      connection: { requestRejection: () => undefined },
      tools: { schemas: () => [] },
      sessionQuery: query,
      webServer: {
        register() {
          return () => {}
        },
      },
      provide(name: string, value: unknown) {
        provided.set(name, value)
      },
    } as unknown as Parameters<typeof apply>[0]
    apply(ctx, { rows: [] })
    const service = provided.get(PROJECT_EVIDENCE_SERVICE) as ProjectEvidenceApi | undefined
    expect(service).toBeDefined()
    const result = await service?.collectProjectEvidence({
      root: PROJECT,
      from: CURRENT.from,
      to: CURRENT.to,
    })
    expect(result).toMatchObject({ ok: true, evidence: { sessions: 1 } })
    if (result?.ok === true) {
      expect(result.evidence.episodes.map((episode) => episode.id)).toEqual(['service#1'])
    }
  })

  it('writes no file under the project root or its state across repeated collections', async () => {
    const temp = mkdtempSync(join(tmpdir(), 'observability-evidence-'))
    try {
      const projectRoot = join(temp, 'project')
      mkdirSync(join(projectRoot, '.dsh', 'workflows', 'runs'), { recursive: true })
      writeFileSync(
        join(projectRoot, '.dsh', 'workflows', 'runs', 'run-1.json'),
        '{"state":"running"}',
      )
      writeFileSync(join(projectRoot, 'tracked.txt'), 'unchanged')
      const query = new FixtureQuery([
        session(
          'temp-project',
          [
            human(CURRENT.from + HOUR),
            ...step(1, CURRENT.from + HOUR),
            closer('completed', CURRENT.from + 2 * HOUR),
          ],
          { cwd: projectRoot },
        ),
      ])
      const before = snapshotTree(temp)
      const bounds = evidenceWindow('current', INSTANT)
      const first = await collectProjectEvidence({
        query,
        root: projectRoot,
        from: bounds.from,
        to: bounds.to,
      })
      const second = await collectProjectEvidence({
        query,
        root: projectRoot,
        from: bounds.from,
        to: bounds.to,
      })
      expect(first).toMatchObject({ ok: true, evidence: { sessions: 1 } })
      expect(second).toEqual(first)
      expect(snapshotTree(temp)).toEqual(before)
    } finally {
      rmSync(temp, { recursive: true, force: true })
    }
  })
})

let richSeq = 900_000
function richEvent(type: string, data: Record<string, unknown>, time: number) {
  richSeq += 1
  return { type, seq: richSeq, time, data } as unknown as SessionEvent
}
function richMessage(
  at: number,
  input: number,
  options: {
    readonly output?: number
    readonly cacheRead?: number
    readonly cacheWrite?: number
    readonly provider?: string
    readonly model?: string
    readonly attemptId?: string
  } = {},
) {
  return richEvent(
    'assistant/message',
    {
      turn: 1,
      step: 1,
      ...(options.attemptId === undefined ? {} : { attemptId: options.attemptId }),
      usage: {
        inputTokens: input,
        cacheReadTokens: options.cacheRead ?? 0,
        cacheWriteTokens: options.cacheWrite ?? 0,
        outputTokens: options.output ?? 0,
        totalTokens:
          input + (options.cacheRead ?? 0) + (options.cacheWrite ?? 0) + (options.output ?? 0),
      },
      message: {
        role: 'assistant',
        source: {
          provider: options.provider ?? 'synthetic-provider',
          model: options.model ?? 'model-a',
        },
      },
    },
    at,
  )
}
function richAttempt(
  at: number,
  id: string,
  input: number,
  semantics: 'delta' | 'cumulative' | 'ambiguous' = 'delta',
) {
  return richEvent(
    'assistant/attempt',
    {
      attemptId: id,
      semantics,
      content: 'PRIVATE-ATTEMPT-TEXT-NEVER-KEPT',
      stream: [
        { type: 'text', text: 'PRIVATE-ATTEMPT-TEXT-NEVER-KEPT' },
        ...(semantics === 'cumulative'
          ? [
              {
                type: 'usage',
                usage: {
                  inputTokens: 5,
                  cacheReadTokens: 0,
                  cacheWriteTokens: 0,
                  outputTokens: 0,
                  totalTokens: 5,
                },
              },
              {
                type: 'usage',
                usage: {
                  inputTokens: input,
                  cacheReadTokens: 0,
                  cacheWriteTokens: 0,
                  outputTokens: 0,
                  totalTokens: input,
                },
              },
            ]
          : [
              {
                type: 'usage',
                usage: {
                  inputTokens: input,
                  cacheReadTokens: 0,
                  cacheWriteTokens: 0,
                  outputTokens: 0,
                  totalTokens: input,
                },
              },
            ]),
      ],
    },
    at,
  )
}
function richSession(id: string, at: number, options: Parameters<typeof session>[2] = {}) {
  return session(
    id,
    [
      human(at),
      ...step(1, at, 10 * MINUTE),
      richMessage(at + 2 * MINUTE, 100, { cacheRead: 20, output: 5, cacheWrite: 3 }),
      closer('completed', at + 10 * MINUTE),
    ],
    options,
  )
}

describe('presence-aware project usage source', () => {
  it('gives identical measurements for identical authorized populations and bounds without reading another job', async () => {
    const query = new FixtureQuery([richSession('one', INSTANT - 3 * HOUR)])
    const first = await collectProjectUsageEvidence({
      query,
      root: PROJECT,
      from: CURRENT.from,
      to: CURRENT.to,
    })
    const second = await collectProjectUsageEvidence({
      query,
      root: PROJECT,
      from: CURRENT.from,
      to: CURRENT.to,
    })
    expect(first.ok).toBe(true)
    expect(second).toEqual(first)
    if (!first.ok || !second.ok) return
    expect(first.evidence.episodes).toEqual(second.evidence.episodes)
    expect(first.evidence.coverage).toEqual(second.evidence.coverage)
    expect(first.evidence.usage).toEqual(second.evidence.usage)
    expect(first.evidence.usage.attributed).toMatchObject({
      inputTokens: 100,
      cacheReadTokens: 20,
      cacheWriteTokens: 3,
      outputTokens: 5,
    })
    expect(query.eventsReads).not.toContain('performance')
    expect(query.eventsReads).not.toContain('tokenomics')
  })

  it('attributes inherited prefixes, parallel children, nested descendants, missing parents, non-overlapping parents, idle gaps, and unlinked work exactly once', async () => {
    const base = INSTANT - 4 * HOUR
    const parentEvents = [
      human(base),
      ...step(1, base, 20 * MINUTE),
      richMessage(base + 2 * MINUTE, 100),
      closer('completed', base + 20 * MINUTE),
    ]
    const parent = session('parent', parentEvents)
    const parallelA = session(
      'child-a',
      [
        ...parentEvents.slice(0, 3),
        ...step(2, base + 5 * MINUTE, 3 * MINUTE),
        richMessage(base + 6 * MINUTE, 40),
        closer('completed', base + 8 * MINUTE),
      ],
      { parent: 'parent', inheritedEventCount: 3 },
    )
    const parallelB = session(
      'child-b',
      [
        ...step(1, base + 7 * MINUTE, 3 * MINUTE),
        richMessage(base + 8 * MINUTE, 30),
        closer('completed', base + 10 * MINUTE),
      ],
      { parent: 'parent' },
    )
    const nested = session(
      'grandchild',
      [
        ...step(1, base + 8 * MINUTE, MINUTE),
        richMessage(base + 8 * MINUTE + 30_000, 10),
        closer('completed', base + 9 * MINUTE),
      ],
      { parent: 'child-b' },
    )
    const missingParent = session(
      'orphan',
      [
        ...step(1, base + 12 * MINUTE, 2 * MINUTE),
        richMessage(base + 13 * MINUTE, 70),
        closer('completed', base + 14 * MINUTE),
      ],
      { parent: 'absent-parent' },
    )
    const nonOverlapParent = session('late-parent', [
      human(INSTANT - 10 * HOUR),
      ...step(1, INSTANT - 10 * HOUR, MINUTE),
      closer('completed', INSTANT - 10 * HOUR + 2 * MINUTE),
    ])
    const nonOverlapChild = session(
      'late-child',
      [
        ...step(1, base + 30 * MINUTE, 2 * MINUTE),
        richMessage(base + 31 * MINUTE, 25),
        closer('completed', base + 32 * MINUTE),
      ],
      { parent: 'late-parent' },
    )
    const idle = session('idle', [
      human(base),
      ...step(1, base, 2 * MINUTE),
      richMessage(base + MINUTE, 9),
      closer('completed', base + 2 * MINUTE),
      human(base + 90 * MINUTE),
      ...step(2, base + 90 * MINUTE, 2 * MINUTE),
      richMessage(base + 91 * MINUTE, 11),
      closer('completed', base + 92 * MINUTE, 2),
      richMessage(base + 150 * MINUTE, 5),
    ])
    const result = await collectProjectUsageEvidence({
      query: new FixtureQuery([
        parent,
        parallelA,
        parallelB,
        nested,
        missingParent,
        nonOverlapParent,
        nonOverlapChild,
        idle,
      ]),
      root: PROJECT,
      from: CURRENT.from,
      to: CURRENT.to,
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const evidence = result.evidence
    expect(evidence.episodes.map((episode) => episode.id).sort()).toEqual([
      'idle#1',
      'idle#2',
      'late-parent#1',
      'parent#1',
    ])
    const parentEpisode = evidence.episodes.find((episode) => episode.id === 'parent#1')
    expect([...(parentEpisode?.children ?? [])].sort()).toEqual([
      'child-a',
      'child-b',
      'grandchild',
    ])
    // Parent 100 + child A own 40 + child B 30 + grandchild 10; inherited prefix is not repeated.
    expect(parentEpisode?.usage.inputTokens).toBe(180)
    // Missing parent and a parent with no temporal overlap stay unlinked; outside-episode message is separate.
    expect(evidence.unlinked.map((entry) => entry.sessionId).sort()).toEqual([
      'late-child',
      'orphan',
    ])
    expect(evidence.unlinked.map((entry) => entry.usage.inputTokens).sort((a, b) => a - b)).toEqual(
      [25, 70],
    )
    expect(evidence.usage.unlinked.inputTokens).toBe(95)
    expect(evidence.usage.outsideEpisodes.inputTokens).toBe(5)
    expect(evidence.usage.attributed.inputTokens).toBe(180 + 9 + 11)
    expect(JSON.stringify(evidence)).not.toContain('PRIVATE-ATTEMPT-TEXT')
  })

  it('clips half-open bounds, crossing activity, parent-before-window, and completion after cutoff without leaking later outcomes', async () => {
    const from = CURRENT.from
    const to = CURRENT.to
    const boundary = session('boundaries', [
      human(from - 5 * MINUTE),
      ...step(1, from - 5 * MINUTE, 10 * MINUTE),
      richMessage(from - MINUTE, 1000),
      richMessage(from, 100),
      richMessage(to, 999),
      call('keepalive-call', 'read', to - 5 * MINUTE),
      result('keepalive-call', to - MINUTE),
      closer('completed', to + MINUTE),
    ])
    const parent = session('early-parent', [
      human(from - 10 * MINUTE),
      ...step(1, from - 10 * MINUTE, 15 * MINUTE),
      richMessage(from - 7 * MINUTE, 1000),
      closer('completed', from + 5 * MINUTE),
    ])
    const child = session(
      'late-child',
      [
        ...step(1, from + 2 * MINUTE, 4 * MINUTE),
        richMessage(from + 3 * MINUTE, 200),
        closer('errored', from + 6 * MINUTE),
      ],
      { parent: 'early-parent' },
    )
    const query = new FixtureQuery([boundary, parent, child])
    const current = await collectProjectUsageEvidence({
      query,
      root: PROJECT,
      from,
      to,
      idleGapMinutes: 1500,
    })
    const previous = await collectProjectUsageEvidence({
      query,
      root: PROJECT,
      from: from - DAY,
      to: from,
      idleGapMinutes: 1500,
    })
    const whole = await collectProjectUsageEvidence({
      query,
      root: PROJECT,
      from: from - DAY,
      to,
      idleGapMinutes: 1500,
    })
    expect(current.ok && previous.ok && whole.ok).toBe(true)
    if (!current.ok || !previous.ok || !whole.ok) return
    expect(current.evidence.usage.attributed.inputTokens).toBe(300)
    expect(previous.evidence.usage.attributed.inputTokens).toBe(2000)
    // Episodes that started before the window stay outside the start-time cohort,
    // while their in-window consumption still belongs to event-time window totals.
    expect(current.evidence.episodes).toEqual([])
    expect(current.evidence.outcomes).toMatchObject({
      total: 0,
      outsideWindow: 2,
      verifiedResult: 0,
    })
    expect(current.evidence.cohort?.usage.inputTokens).toBe(0)
    expect(current.evidence.cohort?.routes).toEqual([])
    // The completion after cutoff stays open in the earlier observation, never completed.
    const crossed = previous.evidence.episodes.find((episode) => episode.sessionId === 'boundaries')
    expect(crossed?.outcome).not.toBe('completed')
    expect(crossed?.finalOutcome).toBe('completed')
    expect(crossed?.verifiedResult).toBe(false)
    expect(whole.evidence.outcomes).toMatchObject({
      total: 2,
      completed: 1,
      open: 1,
      outsideWindow: 0,
    })
    expect(
      current.evidence.usage.attributed.inputTokens +
        previous.evidence.usage.attributed.inputTokens,
    ).toBe(whole.evidence.usage.attributed.inputTokens)
  })

  it('keeps start-time cohort outcomes, distributions, and cohort spend complete before the detail cap', async () => {
    const base = INSTANT - 4 * HOUR
    const eligible = Array.from({ length: EVIDENCE_EPISODE_LIMIT + 1 }, (_unused, index) => {
      const at = base - index * 1000
      return session(`cohort-${String(index)}`, [
        human(at),
        ...step(1, at),
        richMessage(at + 10_000, 100),
        closer('completed', at + 20_000),
      ])
    })
    const crossing = session('crossing-before-start', [
      human(CURRENT.from - 4000),
      ...step(1, CURRENT.from - 4000, 2 * MINUTE),
      richMessage(CURRENT.from + 2000, 4000),
      closer('completed', CURRENT.from + 30_000),
    ])
    const result = await collectProjectUsageEvidence({
      query: new FixtureQuery([...eligible, crossing]),
      root: PROJECT,
      from: CURRENT.from,
      to: CURRENT.to,
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const evidence = result.evidence
    expect(evidence.episodes).toHaveLength(EVIDENCE_EPISODE_LIMIT)
    expect(evidence.omittedEpisodes).toBe(1)
    expect(evidence.outcomes).toMatchObject({
      total: EVIDENCE_EPISODE_LIMIT + 1,
      completed: EVIDENCE_EPISODE_LIMIT + 1,
      outsideWindow: 1,
    })
    expect(evidence.outcomes?.tokensPerEpisode.n).toBe(EVIDENCE_EPISODE_LIMIT + 1)
    expect(evidence.cohort?.usage.inputTokens).toBe((EVIDENCE_EPISODE_LIMIT + 1) * 100)
    expect(evidence.cohort?.routes.reduce((sum, route) => sum + route.usage.inputTokens, 0)).toBe(
      (EVIDENCE_EPISODE_LIMIT + 1) * 100,
    )
    expect(evidence.usage.attributed.inputTokens).toBe((EVIDENCE_EPISODE_LIMIT + 1) * 100 + 4000)
    expect(evidence.routes.reduce((sum, route) => sum + route.usage.inputTokens, 0)).toBe(
      (EVIDENCE_EPISODE_LIMIT + 1) * 100 + 4000,
    )
  })

  it('computes cohort component coverage over start-time eligible messages separately from window coverage', async () => {
    const base = INSTANT - 4 * HOUR
    const eligible = [0, 1, 2].map((index) => {
      const at = base + index * 1000
      return session(`cohort-complete-${String(index)}`, [
        human(at),
        ...step(1, at),
        richMessage(at + 10_000, 1000),
        closer('completed', at + 20_000),
      ])
    })
    const crossing = session('crossing-incomplete', [
      human(CURRENT.from - 4000),
      ...step(1, CURRENT.from - 4000, 2 * MINUTE),
      richEvent(
        'assistant/message',
        {
          turn: 1,
          step: 1,
          usage: { inputTokens: 4000, cacheReadTokens: 0, outputTokens: 0 },
          message: {
            role: 'assistant',
            source: { provider: 'synthetic-provider', model: 'model-a' },
          },
        },
        CURRENT.from + 2000,
      ),
      closer('completed', CURRENT.from + 30_000),
    ])
    const result = await collectProjectUsageEvidence({
      query: new FixtureQuery([...eligible, crossing]),
      root: PROJECT,
      from: CURRENT.from,
      to: CURRENT.to,
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.evidence.coverage.componentCoverage).toBeCloseTo(0.75)
    expect(result.evidence.cohort?.componentCoverage).toBe(1)
    expect(result.evidence.usage.attributed.inputTokens).toBe(7000)
    expect(result.evidence.cohort?.usage.inputTokens).toBe(3000)
  })

  it('refuses unrelated or unresolved roots without event reads, narrows with exclusions, and isolates research from workload', async () => {
    const research = richSession('research', INSTANT - 6 * HOUR)
    const researchChild = session(
      'research-child',
      [
        ...step(1, INSTANT - 6 * HOUR + 3 * MINUTE, 2 * MINUTE),
        richMessage(INSTANT - 6 * HOUR + 4 * MINUTE, 77),
        closer('completed', INSTANT - 6 * HOUR + 5 * MINUTE),
      ],
      { parent: 'research' },
    )
    const owner = richSession('owner', INSTANT - 4 * HOUR)
    const query = new FixtureQuery([research, researchChild, owner])
    const unrelated = await collectProjectUsageEvidence({
      query,
      root: '/elsewhere',
      from: CURRENT.from,
      to: CURRENT.to,
    })
    expect(unrelated).toMatchObject({ ok: false, reason: 'unrelated root' })
    expect(query.eventsReads).toEqual([])
    const unresolved = new FixtureQuery([
      session('no-cwd', [human(INSTANT - HOUR)], { cwd: undefined }),
    ])
    expect(
      await collectProjectUsageEvidence({
        query: unresolved,
        root: PROJECT,
        from: CURRENT.from,
        to: CURRENT.to,
      }),
    ).toMatchObject({ ok: false, reason: 'unrelated root' })
    expect(unresolved.eventsReads).toEqual([])
    const narrowed = await collectProjectUsageEvidence({
      query,
      root: PROJECT,
      from: CURRENT.from,
      to: CURRENT.to,
      exclude: ['research', 'not-a-session'],
    })
    expect(narrowed.ok).toBe(true)
    if (!narrowed.ok) return
    expect(narrowed.evidence.excluded).toBe(2)
    expect(narrowed.evidence.episodes.map((episode) => episode.sessionId)).toEqual(['owner'])
    expect(narrowed.evidence.usage.attributed.inputTokens).toBe(100)
    const separate = await collectProjectUsageEvidence({
      query,
      root: PROJECT,
      from: CURRENT.from,
      to: CURRENT.to,
      include: ['research'],
      kind: 'research',
    })
    expect(separate.ok).toBe(true)
    if (!separate.ok) return
    expect(separate.evidence.episodes.map((episode) => episode.sessionId)).toEqual(['research'])
    expect(separate.evidence.usage.attributed.inputTokens).toBe(177)
    const invalidInclude = await collectProjectUsageEvidence({
      query,
      root: PROJECT,
      from: CURRENT.from,
      to: CURRENT.to,
      include: ['foreign-or-unknown'],
      kind: 'research',
    })
    expect(invalidInclude).toMatchObject({ ok: false, reason: 'invalid population' })
  })

  it('exposes scorecard, hypothesis, outcome, active-time, and coverage helpers without a new store or public config', async () => {
    expect(typeof scorecards).toBe('function')
    expect(typeof evaluateHypotheses).toBe('function')
    const result = await collectProjectUsageEvidence({
      query: new FixtureQuery([richSession('helper', INSTANT - 2 * HOUR)]),
      root: PROJECT,
      from: CURRENT.from,
      to: CURRENT.to,
    })
    expect(result).toMatchObject({ ok: true })
    if (!result.ok) return
    expect(result.evidence.coverage).toMatchObject({
      messages: 1,
      messagesWithUsage: 1,
      componentCoverage: 1,
      routeCoverage: 1,
      outcomeCoverage: 1,
    })
    expect(await scorecards([], [], 10)).toEqual([])
    expect(await evaluateHypotheses([], { samples: 0 })).toEqual([])
  })

  it('keeps attempt usage observations in separate attributed and unresolved categories', async () => {
    const at = INSTANT - 2 * HOUR
    const fixture = session('attempts', [
      human(at),
      ...step(1, at, 5 * MINUTE),
      richAttempt(at + MINUTE, 'a-delta', 12, 'delta'),
      richAttempt(at + 2 * MINUTE, 'a-cum', 25, 'cumulative'),
      richAttempt(at + 3 * MINUTE, 'a-amb', 9, 'ambiguous'),
      closer('completed', at + 5 * MINUTE),
    ])
    const result = await collectProjectUsageEvidence({
      query: new FixtureQuery([fixture]),
      root: PROJECT,
      from: CURRENT.from,
      to: CURRENT.to,
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.evidence.usage.attempts).toMatchObject({
      independentDeltas: 1,
      cumulativeSnapshots: 1,
      ambiguous: 1,
    })
    expect(result.evidence.usage.attempts.attributed.inputTokens).toBe(37)
    expect(result.evidence.usage.attempts.unresolved.inputTokens).toBe(9)
    expect(result.evidence.coverage.attemptCoverage).toBeCloseTo(2 / 3)
  })
})
