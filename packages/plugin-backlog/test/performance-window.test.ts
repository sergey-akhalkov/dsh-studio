import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { BacklogConfig } from '../src/host/config.ts'
import type {
  FrozenPublicationIntent,
  PerformanceWindowRecord,
} from '../src/host/performance-contract.ts'
import {
  buildPerformanceWindowTool,
  DEFAULT_WINDOW_LEASE_MS,
  executePerformanceWindow,
  performanceDiscardFile,
  performanceWindowFile,
  performanceWindowKey,
  readPerformanceWindowRecords,
} from '../src/host/performance-window.ts'
import { backlogTaskMarker, registryIdOf } from '../src/host/schedule.ts'
import { readPublication, writePublication } from '../src/host/state.ts'
import {
  BOUND_ROOT,
  CONFIG,
  DAY,
  frozenIntent,
  MINUTE,
  RECURRENCE,
  T,
} from './fixtures/performance/index.ts'

type WindowContext = Parameters<typeof executePerformanceWindow>[1]

let root = ''
let now = T + 17 * MINUTE

function context(overrides: Partial<WindowContext> = {}): WindowContext {
  const config: BacklogConfig = { ...CONFIG, checkoutPath: root }
  return {
    checkoutPath: root,
    config,
    callerPrompt: `Task marker: ${backlogTaskMarker('performance-tuning', root, registryIdOf(BOUND_ROOT))}.`,
    boundRoot: BOUND_ROOT,
    now,
    ...overrides,
  }
}

function intent(overrides: Partial<FrozenPublicationIntent> = {}): FrozenPublicationIntent {
  return frozenIntent({
    title: '[Performance][Optimize] Workflows - eliminate repeated history verification',
    ...overrides,
  })
}

async function claim(runId = 'run-a', attempt = 'a1', extra: Record<string, unknown> = {}) {
  return executePerformanceWindow(
    { action: 'claim', runId, attempt, leaseTtlMs: 60_000, ...extra },
    context(),
  )
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'performance-window-'))
  now = T + 17 * MINUTE
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('performance window ownership', () => {
  it('claims the derived scheduled window and records its UTC file', async () => {
    const result = await claim()
    expect(result).toMatchObject({
      ok: true,
      action: 'claim',
      record: {
        instant: T,
        state: 'claimed',
        owner: { runId: 'run-a', attempt: 'a1' },
      },
    })
    expect(performanceWindowKey(T)).toBe('20261214T030000Z')
    expect((await readPerformanceWindowRecords(root)).map((record) => record.instant)).toEqual([T])
    // A late delivery and a retry resolve to the same scheduled instant.
    const retry = await claim()
    expect(retry).toMatchObject({ ok: true, replayed: true, record: { instant: T } })
  })

  it('refuses a competing live owner until the lease expires', async () => {
    await claim('run-a', 'a1')
    const competing = await executePerformanceWindow(
      { action: 'claim', runId: 'run-b', attempt: 'b1', leaseTtlMs: 60_000 },
      context(),
    )
    expect(competing).toMatchObject({ ok: false, reason: 'window-claimed' })
    now += 61_000
    const takeover = await executePerformanceWindow(
      { action: 'claim', runId: 'run-b', attempt: 'b1', leaseTtlMs: 60_000 },
      context(),
    )
    expect(takeover).toMatchObject({
      ok: true,
      record: { state: 'claimed', owner: { runId: 'run-b', attempt: 'b1' } },
    })
    // The expired attempt can no longer freeze the window.
    const stale = await executePerformanceWindow(
      { action: 'freeze', runId: 'run-a', attempt: 'a1', intent: intent() },
      context(),
    )
    expect(stale).toMatchObject({ ok: false })
  })

  it('reconciles an expired pending window without substituting its intent', async () => {
    const first = await claim('run-a', 'a1')
    if (!first.ok) throw new Error('claim failed')
    await executePerformanceWindow(
      { action: 'freeze', runId: 'run-a', attempt: 'a1', intent: intent() },
      context(),
    )
    now += 61_000
    const confirmed = await executePerformanceWindow(
      { action: 'claim', runId: 'run-b', attempt: 'b1' },
      context({ confirmed: () => Promise.resolve(true) }),
    )
    expect(confirmed).toMatchObject({
      ok: true,
      replayed: true,
      record: { state: 'published', outcome: 'published' },
    })

    // Unconfirmed expiry hands the same frozen selection to the new attempt.
    root = mkdtempSync(join(tmpdir(), 'performance-window-'))
    now = T + 17 * MINUTE
    await claim('run-a', 'a1')
    await executePerformanceWindow(
      { action: 'freeze', runId: 'run-a', attempt: 'a1', intent: intent() },
      context(),
    )
    now += 61_000
    const takeover = await executePerformanceWindow(
      { action: 'claim', runId: 'run-b', attempt: 'b1' },
      context({ confirmed: () => Promise.resolve(false) }),
    )
    expect(takeover).toMatchObject({
      ok: true,
      record: { state: 'pending', owner: { runId: 'run-b', attempt: 'b1' } },
    })
    if (!takeover.ok || takeover.record === undefined) return
    expect(takeover.record.selection).toEqual(intent())
    const same = await executePerformanceWindow(
      { action: 'freeze', runId: 'run-b', attempt: 'b1', intent: intent() },
      context(),
    )
    expect(same).toMatchObject({ ok: true, replayed: true })
    const different = await executePerformanceWindow(
      {
        action: 'freeze',
        runId: 'run-b',
        attempt: 'b1',
        intent: intent({ candidateId: 'different-candidate' }),
      },
      context(),
    )
    expect(different).toMatchObject({ ok: false, reason: 'frozen-intent' })
  })

  it('freezes the complete intent once, idempotently, and refuses another one', async () => {
    await claim('run-a', 'a1')
    const frozen = await executePerformanceWindow(
      { action: 'freeze', runId: 'run-a', attempt: 'a1', intent: intent() },
      context(),
    )
    expect(frozen).toMatchObject({
      ok: true,
      record: { state: 'pending', selection: intent() },
    })
    const again = await executePerformanceWindow(
      { action: 'freeze', runId: 'run-a', attempt: 'a1', intent: intent() },
      context(),
    )
    expect(again).toMatchObject({ ok: true, replayed: true })
    const changed = await executePerformanceWindow(
      {
        action: 'freeze',
        runId: 'run-a',
        attempt: 'a1',
        intent: intent({ candidateId: 'another-candidate' }),
      },
      context(),
    )
    expect(changed).toMatchObject({ ok: false, reason: 'frozen-intent' })
    const wrongOwner = await executePerformanceWindow(
      { action: 'freeze', runId: 'run-b', attempt: 'a1', intent: intent() },
      context(),
    )
    expect(wrongOwner).toMatchObject({ ok: false, reason: 'owner' })
  })

  it('completes quiet only from claimed and published only from confirmed pending by its owner', async () => {
    await claim('run-a', 'a1')
    const publishedFromClaimed = await executePerformanceWindow(
      { action: 'complete', runId: 'run-a', attempt: 'a1', outcome: 'published' },
      context({ confirmed: () => Promise.resolve(true) }),
    )
    expect(publishedFromClaimed).toMatchObject({ ok: false, reason: 'transition' })
    const quiet = await executePerformanceWindow(
      { action: 'complete', runId: 'run-a', attempt: 'a1', outcome: 'quiet', report: 'runs/quiet' },
      context(),
    )
    expect(quiet).toMatchObject({ ok: true, record: { state: 'quiet', outcome: 'quiet' } })
    const replay = await claim('run-other', 'other-attempt')
    expect(replay).toMatchObject({
      ok: true,
      replayed: true,
      record: { state: 'quiet', outcome: 'quiet' },
    })
    const lateFreeze = await executePerformanceWindow(
      { action: 'freeze', runId: 'run-other', attempt: 'other-attempt', intent: intent() },
      context(),
    )
    expect(lateFreeze).toMatchObject({ ok: false, reason: 'terminal' })

    // A fresh window for the pending/published transition.
    root = mkdtempSync(join(tmpdir(), 'performance-window-'))
    now = T + 17 * MINUTE
    await claim('run-a', 'a1')
    await executePerformanceWindow(
      { action: 'freeze', runId: 'run-a', attempt: 'a1', intent: intent() },
      context(),
    )
    const quietFromPending = await executePerformanceWindow(
      { action: 'complete', runId: 'run-a', attempt: 'a1', outcome: 'quiet' },
      context(),
    )
    expect(quietFromPending).toMatchObject({ ok: false, reason: 'transition' })
    const unconfirmed = await executePerformanceWindow(
      { action: 'complete', runId: 'run-a', attempt: 'a1', outcome: 'published' },
      context({ confirmed: () => Promise.resolve(false) }),
    )
    expect(unconfirmed).toMatchObject({ ok: false, reason: 'unconfirmed' })
    const stillPending = await readPerformanceWindowRecords(root)
    expect(stillPending[0]?.state).toBe('pending')
    const wrongAttempt = await executePerformanceWindow(
      { action: 'complete', runId: 'run-a', attempt: 'other', outcome: 'published' },
      context({ confirmed: () => Promise.resolve(true) }),
    )
    expect(wrongAttempt).toMatchObject({ ok: false, reason: 'owner' })
    const confirmed = await executePerformanceWindow(
      { action: 'complete', runId: 'run-a', attempt: 'a1', outcome: 'published', report: 'runs/1' },
      context({ confirmed: () => Promise.resolve(true) }),
    )
    expect(confirmed).toMatchObject({
      ok: true,
      record: { state: 'published', outcome: 'published', report: 'runs/1' },
    })
    // A replay in another session publishes nothing and reports the stored outcome.
    const otherSession = await executePerformanceWindow(
      { action: 'claim', runId: 'run-b', attempt: 'b1' },
      context(),
    )
    expect(otherSession).toMatchObject({
      ok: true,
      replayed: true,
      record: { state: 'published', outcome: 'published' },
    })
  })

  it('defaults publication confirmation to the shared publication record', async () => {
    await claim('run-a', 'a1')
    await executePerformanceWindow(
      { action: 'freeze', runId: 'run-a', attempt: 'a1', intent: intent() },
      context(),
    )
    const before = await executePerformanceWindow(
      { action: 'complete', runId: 'run-a', attempt: 'a1', outcome: 'published' },
      context(),
    )
    expect(before).toMatchObject({ ok: false, reason: 'unconfirmed' })
    await writePublication(root, 'performance-tuning', {
      findings: {
        [intent().fingerprint]: {
          issue: 7,
          lastOccurrence: intent().occurrence,
          updatedAt: new Date(now).toISOString(),
          occurrences: [intent().occurrence],
        },
      },
      runs: { 'session-a': 1 },
    })
    expect(
      (await readPublication(root, 'performance-tuning'))?.findings[intent().fingerprint]?.issue,
    ).toBe(7)
    const after = await executePerformanceWindow(
      { action: 'complete', runId: 'run-a', attempt: 'a1', outcome: 'published' },
      context(),
    )
    expect(after).toMatchObject({ ok: true, record: { state: 'published' } })
  })
})

describe('missed-period recovery', () => {
  function publishedAt(instant: number): PerformanceWindowRecord {
    return { instant, state: 'published', outcome: 'published' }
  }

  it('marks missed periods discarded, preserves outcomes, and lets the next daily run publish', async () => {
    // Seed a completed boundary three days back while the latest recurrence is T.
    const directory = join(root, '.dsh', 'backlog', 'performance')
    await mkdir(directory, { recursive: true })
    await writeFile(
      performanceWindowFile(root, T - 3 * DAY),
      `${JSON.stringify(publishedAt(T - 3 * DAY))}\n`,
    )
    const blocked = await executePerformanceWindow({ action: 'claim', runId: 'run-a' }, context())
    expect(blocked).toMatchObject({ ok: false, reason: 'window-ambiguous' })
    const recovered = await executePerformanceWindow({ action: 'recover' }, context())
    expect(recovered).toMatchObject({
      ok: true,
      action: 'recover',
      discarded: [T - 2 * DAY, T - DAY],
    })
    const records = await readPerformanceWindowRecords(root)
    expect(records.find((record) => record.instant === T - 3 * DAY)).toMatchObject({
      state: 'published',
      outcome: 'published',
    })
    expect(
      records.filter((record) => record.state === 'discarded').map((record) => record.instant),
    ).toEqual([T - 2 * DAY, T - DAY])
    const next = await claim('run-a', 'a1')
    expect(next).toMatchObject({ ok: true, record: { instant: T, state: 'claimed' } })
    if (!next.ok || next.record === undefined) return
    await executePerformanceWindow(
      { action: 'freeze', runId: 'run-a', attempt: 'a1', intent: intent() },
      context(),
    )
    const published = await executePerformanceWindow(
      { action: 'complete', runId: 'run-a', attempt: 'a1', outcome: 'published' },
      context({ confirmed: () => Promise.resolve(true) }),
    )
    expect(published).toMatchObject({ ok: true, record: { state: 'published', instant: T } })
  })

  it('recovers each missed DAILY occurrence on the following day before claiming the new instant', async () => {
    const directory = join(root, '.dsh', 'backlog', 'performance')
    await mkdir(directory, { recursive: true })
    await writeFile(
      performanceWindowFile(root, T - 3 * DAY),
      `${JSON.stringify(publishedAt(T - 3 * DAY))}\n`,
    )
    const firstRecovery = await executePerformanceWindow({ action: 'recover' }, context())
    expect(firstRecovery).toMatchObject({ ok: true, discarded: [T - 2 * DAY, T - DAY] })
    now = T + DAY + 17 * MINUTE
    const blocked = await executePerformanceWindow(
      { action: 'claim', runId: 'run-next' },
      context(),
    )
    expect(blocked).toMatchObject({ ok: false, reason: 'window-ambiguous' })
    const secondRecovery = await executePerformanceWindow({ action: 'recover' }, context())
    expect(secondRecovery).toMatchObject({ ok: true, discarded: [T] })
    const records = await readPerformanceWindowRecords(root)
    expect(
      records.filter((record) => record.state === 'discarded').map((record) => record.instant),
    ).toEqual([T - 2 * DAY, T - DAY, T])
    expect(records.find((record) => record.instant === T - 3 * DAY)).toMatchObject({
      state: 'published',
      outcome: 'published',
    })
    const next = await claim('run-next', 'n1')
    expect(next).toMatchObject({ ok: true, record: { instant: T + DAY, state: 'claimed' } })
  })

  it('refuses recovery with an unfinished window or an ambiguous journal and writes nothing', async () => {
    await claim('run-a', 'a1')
    const before = readdirSync(join(root, '.dsh', 'backlog', 'performance')).sort()
    const unfinished = await executePerformanceWindow({ action: 'recover' }, context())
    expect(unfinished).toMatchObject({ ok: false, reason: 'unfinished-window' })
    expect(readdirSync(join(root, '.dsh', 'backlog', 'performance')).sort()).toEqual(before)

    root = mkdtempSync(join(tmpdir(), 'performance-window-'))
    now = T + 17 * MINUTE
    const ambiguousDirectory = join(root, '.dsh', 'backlog', 'performance')
    await mkdir(ambiguousDirectory, { recursive: true })
    await writeFile(
      performanceWindowFile(root, T - 3 * DAY + 1),
      `${JSON.stringify({ ...publishedAt(T - 3 * DAY + 1), schedule: RECURRENCE })}\n`,
    )
    const ambiguous = await executePerformanceWindow({ action: 'recover' }, context())
    expect(ambiguous).toMatchObject({ ok: false, reason: 'ambiguous-journal' })
    expect(await readPerformanceWindowRecords(root)).toHaveLength(1)
  })

  it('refuses recovery for an unbound caller or a disabled job', async () => {
    const unbound = await executePerformanceWindow(
      { action: 'recover' },
      context({ callerPrompt: 'ordinary session' }),
    )
    expect(unbound).toMatchObject({ ok: false, reason: 'caller' })
    const disabledConfig: BacklogConfig = {
      ...CONFIG,
      checkoutPath: root,
      jobs: CONFIG.jobs.map((job) => ({ ...job, enabled: false })),
    }
    const disabled = await executePerformanceWindow(
      { action: 'recover' },
      context({ config: disabledConfig }),
    )
    expect(disabled).toMatchObject({ ok: false, reason: 'disabled' })
    expect(await readPerformanceWindowRecords(root)).toEqual([])
  })
})

describe('review regressions', () => {
  it('binds occurrence to the derived window and refuses a reused occurrence next day', async () => {
    await claim('run-a', 'a1')
    await executePerformanceWindow(
      { action: 'freeze', runId: 'run-a', attempt: 'a1', intent: intent() },
      context(),
    )
    const published = await executePerformanceWindow(
      { action: 'complete', runId: 'run-a', attempt: 'a1', outcome: 'published' },
      context({ confirmed: () => Promise.resolve(true) }),
    )
    expect(published).toMatchObject({ ok: true, record: { state: 'published' } })
    now = T + DAY + 17 * MINUTE
    const next = await executePerformanceWindow(
      { action: 'claim', runId: 'run-b', attempt: 'b1', leaseTtlMs: 60_000 },
      context(),
    )
    expect(next).toMatchObject({ ok: true, record: { instant: T + DAY, state: 'claimed' } })
    const nextWindow = { instant: T + DAY, from: T, to: T + DAY, label: 'current' as const }
    const staleOccurrence = intent({
      window: nextWindow,
      occurrence: performanceWindowKey(T),
    })
    const refused = await executePerformanceWindow(
      { action: 'freeze', runId: 'run-b', attempt: 'b1', intent: staleOccurrence },
      context(),
    )
    expect(refused).toMatchObject({ ok: false, reason: 'intent' })
    expect(
      (await readPerformanceWindowRecords(root)).find((record) => record.instant === T + DAY),
    ).toMatchObject({ state: 'claimed' })
    const fresh = intent({
      window: nextWindow,
      occurrence: performanceWindowKey(T + DAY),
    })
    const accepted = await executePerformanceWindow(
      { action: 'freeze', runId: 'run-b', attempt: 'b1', intent: fresh },
      context(),
    )
    expect(accepted).toMatchObject({ ok: true, record: { state: 'pending' } })
  })

  it('validates fingerprint and digest formats and leaves the window claimed on error', async () => {
    await claim('run-a', 'a1')
    const badFingerprint = await executePerformanceWindow(
      { action: 'freeze', runId: 'run-a', attempt: 'a1', intent: intent({ fingerprint: 'bad' }) },
      context(),
    )
    expect(badFingerprint).toMatchObject({ ok: false, reason: 'intent' })
    expect((await readPerformanceWindowRecords(root))[0]?.state).toBe('claimed')
    const wrongFingerprint = await executePerformanceWindow(
      {
        action: 'freeze',
        runId: 'run-a',
        attempt: 'a1',
        intent: intent({ fingerprint: '0'.repeat(16) }),
      },
      context(),
    )
    expect(wrongFingerprint).toMatchObject({ ok: false, reason: 'intent' })
    const badDigest = await executePerformanceWindow(
      { action: 'freeze', runId: 'run-a', attempt: 'a1', intent: intent({ bodyDigest: 'xyz' }) },
      context(),
    )
    expect(badDigest).toMatchObject({ ok: false, reason: 'intent' })
    expect((await readPerformanceWindowRecords(root))[0]?.state).toBe('claimed')
    const accepted = await executePerformanceWindow(
      { action: 'freeze', runId: 'run-a', attempt: 'a1', intent: intent() },
      context(),
    )
    expect(accepted).toMatchObject({ ok: true, record: { state: 'pending' } })
  })

  it('defaults the lease long enough for the investigation and rejects a foreign frozen selection', async () => {
    expect(DEFAULT_WINDOW_LEASE_MS).toBeGreaterThanOrEqual(30 * 60_000)
    const claimed = await executePerformanceWindow(
      { action: 'claim', runId: 'run-a', attempt: 'a1' },
      context(),
    )
    expect(claimed).toMatchObject({ ok: true })
    const later = await executePerformanceWindow(
      { action: 'freeze', runId: 'run-a', attempt: 'a1', intent: intent() },
      context({ now: T + 47 * MINUTE }),
    )
    expect(later).toMatchObject({ ok: true, record: { state: 'pending' } })

    root = mkdtempSync(join(tmpdir(), 'performance-window-'))
    now = T + 17 * MINUTE
    await mkdir(join(root, '.dsh', 'backlog', 'performance'), { recursive: true })
    const foreign = intent({
      window: { instant: T, from: T - DAY, to: T, label: 'current' },
      occurrence: performanceWindowKey(T - DAY),
    })
    await writeFile(
      performanceWindowFile(root, T),
      `${JSON.stringify({
        instant: T,
        state: 'pending',
        owner: { runId: 'run-a', attempt: 'a1' },
        leaseExpiresAt: now - 1,
        selection: foreign,
      })}\n`,
    )
    const takeover = await executePerformanceWindow(
      { action: 'claim', runId: 'run-b', attempt: 'b1', leaseTtlMs: 60_000 },
      context({ confirmed: () => Promise.resolve(true) }),
    )
    expect(takeover).toMatchObject({
      ok: true,
      replayed: false,
      record: { state: 'pending', owner: { runId: 'run-b', attempt: 'b1' } },
    })
    const refused = await executePerformanceWindow(
      { action: 'complete', runId: 'run-b', attempt: 'b1', outcome: 'published' },
      context({ confirmed: () => Promise.resolve(true) }),
    )
    expect(refused).toMatchObject({ ok: false, reason: 'intent' })
  })

  it('writes all missed-period marks in one atomic file and leaves the journal unchanged on failure', async () => {
    await mkdir(join(root, '.dsh', 'backlog', 'performance'), { recursive: true })
    await writeFile(
      performanceWindowFile(root, T - 3 * DAY),
      `${JSON.stringify({ instant: T - 3 * DAY, state: 'published', outcome: 'published' })}\n`,
    )
    // Make the single discard index path a directory so the atomic rename fails.
    await mkdir(performanceDiscardFile(root), { recursive: true })
    const failed = await executePerformanceWindow({ action: 'recover' }, context())
    expect(failed).toMatchObject({ ok: false, reason: 'journal' })
    await rm(performanceDiscardFile(root), { recursive: true, force: true })
    const records = await readPerformanceWindowRecords(root)
    expect(records.filter((record) => record.state === 'discarded')).toEqual([])
    expect(records).toHaveLength(1)
  })
})

describe('performance window tool', () => {
  const exec = {
    signal: new AbortController().signal,
  } as unknown as ToolRunContext

  it('reads the journal without writing and refuses invalid arguments', async () => {
    const definition = buildPerformanceWindowTool({
      resolveRoot: () => root,
      readConfig: () => ({ ...CONFIG, checkoutPath: root }),
      mainRoot: () => BOUND_ROOT,
      callerPrompt: () =>
        `Task marker: ${backlogTaskMarker('performance-tuning', root, registryIdOf(BOUND_ROOT))}.`,
      now: () => now,
    })
    expect(definition.name).toBe('performance_window')
    const empty = await definition.execute({ action: 'read' }, exec)
    expect(empty).toMatchObject({ ok: true, action: 'read', records: [] })
    expect(readdirSync(root).sort()).toEqual([])
    const invalid = await definition.execute(
      { action: 'complete', runId: 'run-a', attempt: 'a1' },
      exec,
    )
    expect(invalid).toMatchObject({ ok: false, reason: 'arguments' })
    const claimed = await definition.execute(
      { action: 'claim', runId: 'run-a', attempt: 'a1' },
      exec,
    )
    expect(claimed).toMatchObject({ ok: true, record: { state: 'claimed' } })
  })
})
