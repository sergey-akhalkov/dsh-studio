import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { publicationWindowBounds } from '../src/host/publication-window.ts'
import { backlogTaskMarker, registryIdOf } from '../src/host/schedule.ts'
import { writePublication } from '../src/host/state.ts'
import {
  executeTokenomicsWindow,
  readTokenomicsWindowRecords,
  recordTokenomicsRejection,
  type TokenomicsWindowContext,
  tokenomicsWindowDirectory,
  tokenomicsWindowFile,
  tokenomicsWindowKey,
} from '../src/host/tokenomics-window.ts'
import {
  BOUND_ROOT,
  DAY,
  frozenTokenomicsIntent,
  RECURRENCE,
  T,
  TOKENOMICS_CONFIG,
} from './fixtures/tokenomics/index.ts'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  while (cleanups.length > 0) (await cleanups.pop()?.()) ?? undefined
})

async function tempCheckout(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'tokenomics-window-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  return root
}

function context(
  root: string,
  overrides: Partial<TokenomicsWindowContext> = {},
): TokenomicsWindowContext {
  return {
    checkoutPath: root,
    config: TOKENOMICS_CONFIG,
    callerPrompt: `Run scheduled task ${backlogTaskMarker('tokenomics', root, registryIdOf(BOUND_ROOT))}.`,
    boundRoot: BOUND_ROOT,
    now: T + 17 * 60_000,
    runStart: T + 17 * 60_000,
    callerSessionId: 'session-1',
    ...overrides,
  }
}

async function seededQuiet(root: string, instant: number): Promise<void> {
  const file = tokenomicsWindowFile(root, instant)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(
    file,
    JSON.stringify({ instant, state: 'quiet', outcome: 'quiet', schedule: RECURRENCE }),
  )
}

describe('tokenomics occurrence derivation and fixed windows', () => {
  it('derives the 04:00 UTC cutoff for a late 04:17 delivery and a later retry, with four exact half-open windows', async () => {
    const root = await tempCheckout()
    const claimed = await executeTokenomicsWindow(
      { action: 'claim', runId: 'run-1' },
      context(root),
    )
    expect(claimed.ok).toBe(true)
    if (!claimed.ok) return
    expect(claimed.record?.instant).toBe(T)
    expect(tokenomicsWindowKey(T)).toBe('20261214T040000Z')
    expect(
      tokenomicsWindowFile(root, T).endsWith(join('tokenomics', '20261214T040000Z.json')),
    ).toBe(true)
    expect(
      (await readdir(tokenomicsWindowDirectory(root))).filter((name) => name.endsWith('.json')),
    ).toEqual(['20261214T040000Z.json'])

    // A later delivery at 09:00 resumes the same recorded occurrence, not a shifted cutoff.
    const retried = await executeTokenomicsWindow(
      { action: 'claim', runId: 'run-1' },
      context(root, { now: T + 5 * 60 * 60_000, runStart: T + 5 * 60 * 60_000 }),
    )
    expect(retried.ok && retried.record?.instant).toBe(T)

    // An empty journal in another checkout also anchors T from the registry at 04:00, independent of clock time.
    const second = await tempCheckout()
    const late = await executeTokenomicsWindow(
      { action: 'claim', runId: 'run-late' },
      context(second, { now: T + 5 * 60 * 60_000, runStart: T + 5 * 60 * 60_000 }),
    )
    expect(late.ok && late.record?.instant).toBe(T)

    expect(publicationWindowBounds(T, 'current')).toEqual({ from: T - DAY, to: T })
    expect(publicationWindowBounds(T, 'previous')).toEqual({ from: T - 2 * DAY, to: T - DAY })
    expect(publicationWindowBounds(T, 'recent')).toEqual({ from: T - 7 * DAY, to: T })
    expect(publicationWindowBounds(T, 'historical')).toEqual({ from: T - 30 * DAY, to: T })
  })

  it('resumes a claimed or pending window and replays a terminal outcome without selecting again', async () => {
    const root = await tempCheckout()
    const claimed = await executeTokenomicsWindow(
      { action: 'claim', runId: 'run-1', attempt: 'attempt-1', leaseTtlMs: 4 * 60 * 60_000 },
      context(root),
    )
    expect(claimed.ok).toBe(true)
    if (!claimed.ok) return
    expect(claimed.record?.state).toBe('claimed')
    const resumed = await executeTokenomicsWindow(
      { action: 'claim', runId: 'run-1', attempt: 'attempt-1' },
      context(root, { now: T + 2 * 60 * 60_000, runStart: T + 2 * 60 * 60_000 }),
    )
    expect(resumed.ok && resumed.replayed).toBe(true)
    expect(resumed.ok && resumed.record?.instant).toBe(T)
    const quiet = await executeTokenomicsWindow(
      {
        action: 'complete',
        runId: 'run-1',
        attempt: 'attempt-1',
        outcome: 'quiet',
        report: 'private-report-1',
      },
      context(root, { now: T + 20 * 60_000 }),
    )
    expect(quiet.ok).toBe(true)
    if (!quiet.ok) return
    expect(quiet.record).toMatchObject({
      state: 'quiet',
      outcome: 'quiet',
      report: 'private-report-1',
    })
    const replay = await executeTokenomicsWindow(
      { action: 'claim', runId: 'fresh-session' },
      context(root, { now: T + 3 * 60 * 60_000, runStart: T + 3 * 60 * 60_000 }),
    )
    expect(replay).toMatchObject({
      ok: true,
      replayed: true,
      record: { state: 'quiet', outcome: 'quiet' },
    })
  })

  it('reports multiple missed recurrences as ambiguous with a remedy and makes no publication or new record', async () => {
    const root = await tempCheckout()
    const lastCompleted = T - 4 * DAY
    await seededQuiet(root, lastCompleted)
    const before = await readTokenomicsWindowRecords(root)
    const result = await executeTokenomicsWindow(
      { action: 'claim', runId: 'run-missed' },
      context(root, { now: T + 9 * 60 * 60_000, runStart: T + 9 * 60 * 60_000 }),
    )
    expect(result).toMatchObject({ ok: false, reason: 'window-ambiguous' })
    if (result.ok) return
    expect(result.remedy).toMatch(/reconcile|recover|sync/iu)
    expect(await readTokenomicsWindowRecords(root)).toEqual(before)
  })

  it('refuses a disabled or unbound caller before writing any record', async () => {
    const root = await tempCheckout()
    const disabled = await executeTokenomicsWindow(
      { action: 'claim', runId: 'run-1' },
      context(root, {
        config: { ...TOKENOMICS_CONFIG, jobs: [{ ...TOKENOMICS_CONFIG.jobs[0]!, enabled: false }] },
      }),
    )
    expect(disabled).toMatchObject({ ok: false, reason: 'disabled' })
    const unbound = await executeTokenomicsWindow(
      { action: 'claim', runId: 'run-1' },
      context(root, { callerPrompt: 'ordinary session in the automation checkout' }),
    )
    expect(unbound).toMatchObject({ ok: false, reason: 'caller' })
    expect(await readTokenomicsWindowRecords(root)).toEqual([])
  })
})

describe('durable window claim, freeze, complete, and replay', () => {
  it('binds the live owner, freeze, and complete to the trusted caller session', async () => {
    const root = await tempCheckout()
    const claimed = await executeTokenomicsWindow(
      { action: 'claim', runId: 'shared-run', attempt: 'attempt-a', leaseTtlMs: 1000 },
      context(root, { now: T + 60_000, callerSessionId: 'session-a' }),
    )
    expect(claimed.ok).toBe(true)
    const foreignClaim = await executeTokenomicsWindow(
      { action: 'claim', runId: 'shared-run' },
      context(root, { now: T + 60_500, callerSessionId: 'session-b' }),
    )
    expect(foreignClaim).toMatchObject({ ok: false, reason: 'window-claimed' })
    const foreignQuiet = await executeTokenomicsWindow(
      { action: 'complete', runId: 'shared-run', attempt: 'attempt-a', outcome: 'quiet' },
      context(root, { now: T + 60_500, callerSessionId: 'session-b' }),
    )
    expect(foreignQuiet).toMatchObject({ ok: false, reason: 'owner' })
    const intent = frozenTokenomicsIntent({ runId: 'shared-run' })
    const foreignFreeze = await executeTokenomicsWindow(
      { action: 'freeze', runId: 'shared-run', attempt: 'attempt-a', intent },
      context(root, { now: T + 60_600, callerSessionId: 'session-b' }),
    )
    expect(foreignFreeze).toMatchObject({ ok: false, reason: 'owner' })
    const frozen = await executeTokenomicsWindow(
      { action: 'freeze', runId: 'shared-run', attempt: 'attempt-a', intent },
      context(root, { now: T + 60_700, callerSessionId: 'session-a' }),
    )
    expect(frozen.ok).toBe(true)
    const expiredNow = T + 60_000 + 2000
    const takeover = await executeTokenomicsWindow(
      {
        action: 'claim',
        runId: 'run-b',
        attempt: 'attempt-b',
        leaseTtlMs: 60_000,
      },
      context(root, { now: expiredNow, callerSessionId: 'session-b' }),
    )
    expect(takeover.ok).toBe(true)
    if (!takeover.ok) return
    expect(takeover.record?.owner).toMatchObject({
      runId: 'run-b',
      attempt: 'attempt-b',
      sessionId: 'session-b',
    })
    const oldComplete = await executeTokenomicsWindow(
      { action: 'complete', runId: 'shared-run', attempt: 'attempt-a', outcome: 'published' },
      context(root, {
        now: expiredNow + 100,
        callerSessionId: 'session-a',
        confirmed: async () => true,
      }),
    )
    expect(oldComplete).toMatchObject({ ok: false, reason: 'owner' })
  })

  it('refuses an arbitrary complete withheld transition while the trusted refusal path still records it', async () => {
    const root = await tempCheckout()
    await executeTokenomicsWindow(
      { action: 'claim', runId: 'run-1', attempt: 'attempt-1' },
      context(root, { now: T + 60_000 }),
    )
    const intent = frozenTokenomicsIntent({ runId: 'run-1' })
    await executeTokenomicsWindow(
      { action: 'freeze', runId: 'run-1', attempt: 'attempt-1', intent },
      context(root, { now: T + 60_100 }),
    )
    for (const reason of [undefined, 'fabricated refusal']) {
      const refused = await executeTokenomicsWindow(
        {
          action: 'complete',
          runId: 'run-1',
          attempt: 'attempt-1',
          outcome: 'withheld',
          ...(reason === undefined ? {} : { reason }),
        },
        context(root, { now: T + 60_200 }),
      )
      expect(refused).toMatchObject({ ok: false, reason: 'transition' })
      expect((await readTokenomicsWindowRecords(root))[0]?.state).toBe('pending')
    }
    const recorded = await recordTokenomicsRejection({
      checkoutPath: root,
      occurrence: intent.occurrence,
      runId: intent.runId,
      reason: 'disclosure rejected the frozen draft: commercial-terms',
    })
    expect(recorded.ok && recorded.record?.state).toBe('withheld')
  })

  it('allows only one live claim holder, permits expired takeover, and lets only the current holder freeze or complete', async () => {
    const root = await tempCheckout()
    const first = await executeTokenomicsWindow(
      { action: 'claim', runId: 'run-1', attempt: 'attempt-1', leaseTtlMs: 1000 },
      context(root, { now: T + 60_000 }),
    )
    expect(first.ok).toBe(true)
    if (!first.ok) return
    const blocked = await executeTokenomicsWindow(
      { action: 'claim', runId: 'run-2' },
      context(root, { now: T + 60_500 }),
    )
    expect(blocked).toMatchObject({ ok: false, reason: 'window-claimed' })
    const expiredNow = T + 60_000 + 2000
    const taken = await executeTokenomicsWindow(
      { action: 'claim', runId: 'run-2', attempt: 'attempt-2', leaseTtlMs: 60_000 },
      context(root, { now: expiredNow }),
    )
    expect(taken.ok).toBe(true)
    if (!taken.ok) return
    expect(taken.record?.owner).toMatchObject({ runId: 'run-2', attempt: 'attempt-2' })

    const intent = frozenTokenomicsIntent({ runId: 'run-2' })
    const staleFreeze = await executeTokenomicsWindow(
      { action: 'freeze', runId: 'run-1', attempt: 'attempt-1', intent: frozenTokenomicsIntent() },
      context(root, { now: expiredNow + 100 }),
    )
    expect(staleFreeze).toMatchObject({ ok: false, reason: 'owner' })
    const frozen = await executeTokenomicsWindow(
      { action: 'freeze', runId: 'run-2', attempt: 'attempt-2', intent },
      context(root, { now: expiredNow + 100 }),
    )
    expect(frozen.ok).toBe(true)
    if (!frozen.ok) return
    expect(frozen.record?.state).toBe('pending')
    expect(frozen.record?.selection).toEqual(intent)
    expect(frozen.record?.frozenAt).toBeDefined()

    const wrongComplete = await executeTokenomicsWindow(
      { action: 'complete', runId: 'run-1', attempt: 'attempt-1', outcome: 'quiet' },
      context(root, { now: expiredNow + 200 }),
    )
    expect(wrongComplete).toMatchObject({ ok: false, reason: 'owner' })
    const confirmed = await executeTokenomicsWindow(
      {
        action: 'complete',
        runId: 'run-2',
        attempt: 'attempt-2',
        outcome: 'published',
        report: 'report-frozen',
      },
      context(root, {
        now: expiredNow + 300,
        confirmed: async (selection) => selection.candidateId === 'candidate-1',
      }),
    )
    expect(confirmed.ok).toBe(true)
    if (!confirmed.ok) return
    expect(confirmed.record).toMatchObject({
      state: 'published',
      outcome: 'published',
      report: 'report-frozen',
      selection: intent,
    })
    const replay = await executeTokenomicsWindow(
      { action: 'claim', runId: 'fresh-session' },
      context(root, { now: expiredNow + 500 }),
    )
    expect(replay).toMatchObject({
      ok: true,
      replayed: true,
      record: { state: 'published', outcome: 'published' },
    })
  })

  it('preserves the frozen intent across expired takeover and refuses immutable-field changes or a substitute candidate', async () => {
    const root = await tempCheckout()
    await executeTokenomicsWindow(
      { action: 'claim', runId: 'run-1', attempt: 'attempt-1', leaseTtlMs: 1000 },
      context(root, { now: T + 60_000 }),
    )
    const intent = frozenTokenomicsIntent({ runId: 'run-1' })
    await executeTokenomicsWindow(
      { action: 'freeze', runId: 'run-1', attempt: 'attempt-1', intent },
      context(root, { now: T + 60_100 }),
    )
    const expiredNow = T + 60_000 + 2000
    const takeover = await executeTokenomicsWindow(
      {
        action: 'claim',
        runId: 'run-2',
        attempt: 'attempt-2',
        leaseTtlMs: 60_000,
        report: 'report-2',
      },
      context(root, { now: expiredNow }),
    )
    expect(takeover.ok).toBe(true)
    if (!takeover.ok) return
    expect(takeover.record).toMatchObject({
      state: 'pending',
      selection: intent,
      report: 'report-2',
    })
    const replayFreeze = await executeTokenomicsWindow(
      { action: 'freeze', runId: 'run-2', attempt: 'attempt-2', intent },
      context(root, { now: expiredNow + 100 }),
    )
    expect(replayFreeze.ok && replayFreeze.replayed).toBe(true)
    const changedBody = await executeTokenomicsWindow(
      {
        action: 'freeze',
        runId: 'run-2',
        attempt: 'attempt-2',
        intent: frozenTokenomicsIntent({ runId: 'run-1', body: 'different body' }),
      },
      context(root, { now: expiredNow + 200 }),
    )
    expect(changedBody).toMatchObject({ ok: false })
    const changedCandidate = await executeTokenomicsWindow(
      {
        action: 'freeze',
        runId: 'run-2',
        attempt: 'attempt-2',
        intent: frozenTokenomicsIntent({ runId: 'run-1', candidateId: 'candidate-2' }),
      },
      context(root, { now: expiredNow + 300 }),
    )
    expect(changedCandidate).toMatchObject({ ok: false, reason: 'frozen-intent' })
    expect((await readTokenomicsWindowRecords(root))[0]?.selection).toEqual(intent)

    const unconfirmed = await executeTokenomicsWindow(
      { action: 'complete', runId: 'run-2', attempt: 'attempt-2', outcome: 'published' },
      context(root, { now: expiredNow + 400, confirmed: async () => false }),
    )
    expect(unconfirmed).toMatchObject({ ok: false, reason: 'unconfirmed' })
    expect((await readTokenomicsWindowRecords(root))[0]?.state).toBe('pending')
  })

  it('withholds terminal rejection privately, replays it without publication, and permits the next daily occurrence', async () => {
    const root = await tempCheckout()
    await executeTokenomicsWindow(
      { action: 'claim', runId: 'run-1', attempt: 'attempt-1' },
      context(root, { now: T + 60_000 }),
    )
    const intent = frozenTokenomicsIntent({ runId: 'run-1' })
    await executeTokenomicsWindow(
      { action: 'freeze', runId: 'run-1', attempt: 'attempt-1', intent },
      context(root, { now: T + 60_100 }),
    )
    const rejected = await recordTokenomicsRejection({
      checkoutPath: root,
      occurrence: intent.occurrence,
      runId: intent.runId,
      reason: 'disclosure rejected the frozen draft: commercial-terms',
      diagnostics: ['monetary value withheld'],
    })
    expect(rejected.ok).toBe(true)
    if (!rejected.ok) return
    expect(rejected.record).toMatchObject({
      state: 'withheld',
      outcome: 'withheld',
      selection: intent,
      rejection: 'disclosure rejected the frozen draft: commercial-terms',
      rejectionDiagnostics: ['monetary value withheld'],
    })
    const replay = await executeTokenomicsWindow(
      { action: 'claim', runId: 'run-1' },
      context(root, { now: T + 60_500 }),
    )
    expect(replay).toMatchObject({
      ok: true,
      replayed: true,
      record: { state: 'withheld', outcome: 'withheld' },
    })
    const nextDay = await executeTokenomicsWindow(
      { action: 'claim', runId: 'run-next', attempt: 'attempt-next' },
      context(root, { now: T + DAY + 30 * 60_000, runStart: T + DAY + 30 * 60_000 }),
    )
    expect(nextDay.ok).toBe(true)
    if (!nextDay.ok) return
    expect(nextDay.record?.instant).toBe(T + DAY)
    expect(nextDay.record?.state).toBe('claimed')
    const invalidComplete = await executeTokenomicsWindow(
      { action: 'complete', runId: 'run-next', attempt: 'attempt-next', outcome: 'published' },
      context(root, { now: T + DAY + 31 * 60_000 }),
    )
    expect(invalidComplete).toMatchObject({ ok: false, reason: 'transition' })
    const quiet = await executeTokenomicsWindow(
      {
        action: 'complete',
        runId: 'run-next',
        attempt: 'attempt-next',
        outcome: 'quiet',
        report: 'quiet-report',
      },
      context(root, { now: T + DAY + 32 * 60_000 }),
    )
    expect(quiet.ok && quiet.record?.report).toBe('quiet-report')
  })

  it('replays a reordered validated frozen selection by structural comparison instead of property order', async () => {
    const root = await tempCheckout()
    await executeTokenomicsWindow(
      { action: 'claim', runId: 'run-1', attempt: 'attempt-1' },
      context(root, { now: T + 60_000 }),
    )
    const intent = frozenTokenomicsIntent({
      runId: 'run-1',
      labels: ['tokenomics', 'priority:1'],
    })
    const frozen = await executeTokenomicsWindow(
      { action: 'freeze', runId: 'run-1', attempt: 'attempt-1', intent },
      context(root, { now: T + 60_100 }),
    )
    expect(frozen.ok).toBe(true)
    const reordered = {
      labels: [...intent.labels].reverse(),
      body: intent.body,
      bodyDigest: intent.bodyDigest,
      metadataDigest: intent.metadataDigest,
      intent: intent.intent,
      runId: intent.runId,
      occurrence: intent.occurrence,
      fingerprint: intent.fingerprint,
      title: intent.title,
      candidateId: intent.candidateId,
      type: intent.type,
      mode: intent.mode,
      window: {
        label: intent.window.label,
        to: intent.window.to,
        from: intent.window.from,
        instant: intent.window.instant,
      },
    }
    const replay = await executeTokenomicsWindow(
      { action: 'freeze', runId: 'run-1', attempt: 'attempt-1', intent: reordered },
      context(root, { now: T + 60_200 }),
    )
    expect(replay).toMatchObject({ ok: true, replayed: true })
    expect(replay.ok && replay.record?.selection).toEqual(intent)
    const changed = await executeTokenomicsWindow(
      {
        action: 'freeze',
        runId: 'run-1',
        attempt: 'attempt-1',
        intent: { ...reordered, candidateId: 'candidate-2' },
      },
      context(root, { now: T + 60_300 }),
    )
    expect(changed).toMatchObject({ ok: false, reason: 'frozen-intent' })
  })

  it('matches a rejection by its unique occurrence without requiring the logical run id to equal the Host session id', async () => {
    const root = await tempCheckout()
    await executeTokenomicsWindow(
      { action: 'claim', runId: 'run-1', attempt: 'attempt-1' },
      context(root, { now: T + 60_000, callerSessionId: 'session-1' }),
    )
    const intent = frozenTokenomicsIntent({ runId: 'run-1' })
    await executeTokenomicsWindow(
      { action: 'freeze', runId: 'run-1', attempt: 'attempt-1', intent },
      context(root, { now: T + 60_100, callerSessionId: 'session-1' }),
    )
    const rejected = await recordTokenomicsRejection({
      checkoutPath: root,
      occurrence: intent.occurrence,
      runId: 'session-1',
      reason: 'sanitizer rejected the frozen draft: machine path',
    })
    expect(rejected.ok).toBe(true)
    if (!rejected.ok) return
    expect(rejected.record).toMatchObject({ state: 'withheld', outcome: 'withheld' })
  })

  it('never withholds a pending window whose publication is confirmed or may already have been sent', async () => {
    const root = await tempCheckout()
    await executeTokenomicsWindow(
      { action: 'claim', runId: 'run-1', attempt: 'attempt-1' },
      context(root, { now: T + 60_000 }),
    )
    const intent = frozenTokenomicsIntent({ runId: 'run-1' })
    await executeTokenomicsWindow(
      { action: 'freeze', runId: 'run-1', attempt: 'attempt-1', intent },
      context(root, { now: T + 60_100 }),
    )
    const startedAt = new Date(T + 60_200).toISOString()
    const variants = [
      {
        findings: {
          [intent.fingerprint]: {
            issue: 1,
            lastOccurrence: intent.occurrence,
            occurrences: [intent.occurrence],
            updatedAt: startedAt,
          },
        },
        runs: {},
      },
      {
        findings: {},
        runs: {},
        pending: {
          [intent.fingerprint]: {
            runId: 'run-1',
            occurrence: intent.occurrence,
            startedAt,
            title: intent.title,
            labels: intent.labels,
          },
        },
      },
      {
        findings: {},
        runs: {},
        pendingEvents: [
          {
            fingerprint: intent.fingerprint,
            occurrence: intent.occurrence,
            startedAt,
            labels: intent.labels,
          },
        ],
      },
    ]
    for (const publication of variants) {
      await writePublication(root, 'tokenomics', publication)
      const rejected = await recordTokenomicsRejection({
        checkoutPath: root,
        occurrence: intent.occurrence,
        runId: 'session-1',
        reason: 'disclosure rejected the frozen draft: commercial-terms',
      })
      expect(rejected.ok).toBe(false)
      expect((await readTokenomicsWindowRecords(root))[0]).toMatchObject({
        state: 'pending',
        outcome: 'pending',
        selection: intent,
      })
    }
  })
})

describe('missed recurrence recovery', () => {
  it('records missed periods as quiet terminal history instead of withheld rejections', async () => {
    const root = await tempCheckout()
    await seededQuiet(root, T)
    const now = T + 3 * DAY + 30 * 60_000
    expect(
      await executeTokenomicsWindow(
        { action: 'claim', runId: 'run-ambiguous' },
        context(root, { now, runStart: now }),
      ),
    ).toMatchObject({ ok: false, reason: 'window-ambiguous' })
    const recovered = await executeTokenomicsWindow(
      { action: 'recover' },
      context(root, { now, runStart: now }),
    )
    expect(recovered.ok).toBe(true)
    if (!recovered.ok) return
    expect(recovered.discarded).toEqual([T + DAY, T + 2 * DAY])
    const records = await readTokenomicsWindowRecords(root)
    for (const instant of [T + DAY, T + 2 * DAY]) {
      expect(records.find((record) => record.instant === instant)).toMatchObject({
        state: 'quiet',
        outcome: 'quiet',
      })
    }
    expect(records.some((record) => record.rejection !== undefined)).toBe(false)
    const next = await executeTokenomicsWindow(
      { action: 'claim', runId: 'run-next', attempt: 'attempt-next' },
      context(root, { now, runStart: now }),
    )
    expect(next.ok).toBe(true)
    if (!next.ok) return
    expect(next.record?.instant).toBe(T + 3 * DAY)
  })
})
