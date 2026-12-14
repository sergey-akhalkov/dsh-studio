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
import { describe, expect, it } from 'vitest'
import {
  collectProjectEvidence,
  EVIDENCE_EPISODE_LIMIT,
  evidenceDistribution,
  evidenceWindow,
  PROJECT_EVIDENCE_SERVICE,
  type ProjectEvidenceApi,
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
