import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { deliverIssueWork } from '../src/host/issue-delivery.ts'
import {
  acquireIssueDispatch,
  acquireLease,
  appendJournalEntry,
  bindIssueTask,
  readIssueBinding,
  readJournal,
  readLease,
  recordIssueSession,
  reserveIssueBinding,
} from '../src/host/state.ts'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.()
})

describe('issue delivery expiry', () => {
  it('reconciles an expired issue delivery against tracker state before granting a replacement', async () => {
    const root = await mkdtemp(join(tmpdir(), 'backlog-issue-delivery-'))
    cleanups.push(async () => {
      await rm(root, { recursive: true, force: true })
    })
    await reserveIssueBinding({
      root,
      repository: 'owner/repo',
      issue: 7,
      checkout: root,
      now: () => 1_000,
    })
    await bindIssueTask(root, 7, 'task-7')
    await recordIssueSession(root, 7, 'session-7', () => 1_000)
    const expired = await acquireIssueDispatch({
      root,
      issue: 7,
      delivery: '7/explore/old-event',
      runId: 'old-run',
      stage: 'explore',
      ttlMs: 100,
      now: () => 1_000,
    })
    expect(expired.acquired).toBe(true)
    const prompts: string[] = []
    const delivered = await deliverIssueWork({
      root,
      repository: 'owner/repo',
      issue: 7,
      stage: 'propose',
      event: 'new-event',
      prompt: 'propose the change',
      now: () => 5_000,
      session: {
        prompt: (request) => {
          prompts.push(request.sessionId)
          return Promise.resolve({ accepted: true })
        },
      },
    })
    expect(delivered.status).toBe('confirmed')
    expect(prompts).toEqual(['session-7'])
    const journal = await readJournal(root)
    const dispatchFacts = (journal?.entries ?? []).filter((entry) => entry.kind === 'dispatch')
    expect(
      dispatchFacts.some(
        (entry) =>
          entry.key === '7/7/explore/old-event' &&
          (entry.phase === 'expired' || entry.phase === 'consumed' || entry.phase === 'refused'),
      ),
    ).toBe(true)
    expect(
      dispatchFacts.some(
        (entry) => entry.phase === 'consumed' && entry.key === '7/7/explore/old-event',
      ),
    ).toBe(true)
    expect((await readIssueBinding(root, 7))?.deliveries.at(-1)?.status).toBe('confirmed')
  })

  it('does not consume an expired lease while a delivery cannot confirm its claim', async () => {
    const root = await mkdtemp(join(tmpdir(), 'backlog-issue-delivery-'))
    cleanups.push(async () => {
      await rm(root, { recursive: true, force: true })
    })
    await reserveIssueBinding({
      root,
      repository: 'owner/repo',
      issue: 7,
      checkout: root,
      now: () => 1_000,
    })
    await bindIssueTask(root, 7, 'task-7')
    await recordIssueSession(root, 7, 'session-7', () => 1_000)
    await acquireLease({
      root,
      job: 'implementation',
      runId: 'old-implementation',
      ttlMs: 100,
      now: () => 1_000,
    })
    await appendJournalEntry(root, {
      kind: 'claim',
      key: 'one/old-implementation',
      phase: 'confirmed',
      change: 'one',
      runId: 'old-implementation',
      owner: { job: 'implementation', runId: 'old-implementation' },
      attempt: 'claim-attempt',
      data: { ref: 'refs/heads/automation/claim/one', sha: 'a'.repeat(40) },
    })
    const blocked = await acquireLease({
      root,
      job: 'implementation',
      runId: 'new-implementation',
      ttlMs: 60_000,
      now: () => 5_000,
    })
    expect(blocked).toMatchObject({ acquired: false, expired: true })
    const delivered = await deliverIssueWork({
      root,
      repository: 'owner/repo',
      issue: 7,
      stage: 'remark',
      event: 'remark-1',
      prompt: 'unrelated remark',
      now: () => 5_500,
      session: { prompt: () => Promise.resolve({ accepted: true }) },
    })
    expect(delivered.status).toBe('confirmed')
    const stillBlocked = await acquireLease({
      root,
      job: 'implementation',
      runId: 'new-implementation',
      ttlMs: 60_000,
      now: () => 6_000,
    })
    expect(stillBlocked).toMatchObject({ acquired: false, expired: true })
    expect((await readLease(root, 'implementation', () => 6_000))?.lease.runId).toBe(
      'old-implementation',
    )
    const consumedLease = ((await readJournal(root))?.entries ?? []).filter(
      (entry) => entry.kind === 'lease' && entry.phase === 'consumed',
    )
    expect(consumedLease).toEqual([])
  })

  it('serializes two overlapping first deliveries into one established session', async () => {
    const root = await mkdtemp(join(tmpdir(), 'backlog-issue-delivery-'))
    cleanups.push(async () => {
      await rm(root, { recursive: true, force: true })
    })
    await reserveIssueBinding({
      root,
      repository: 'owner/repo',
      issue: 7,
      checkout: root,
      now: () => 1_000,
    })
    await bindIssueTask(root, 7, 'task-7')
    let creates = 0
    let releaseFirst: ((value: { sessionId: string }) => void) | undefined
    const firstCreate = new Promise<{ sessionId: string }>((resolve) => {
      releaseFirst = resolve
    })
    const prompts: string[] = []
    const session = {
      prompt: (request: { sessionId: string }) => {
        prompts.push(request.sessionId)
        return Promise.resolve({ accepted: true as const })
      },
      create: () => {
        creates += 1
        return creates === 1 ? firstCreate : Promise.resolve({ sessionId: 'session-other' })
      },
    }
    const first = deliverIssueWork({
      root,
      repository: 'owner/repo',
      issue: 7,
      stage: 'explore',
      event: 'event-a',
      prompt: 'explore',
      now: () => 2_000,
      session,
    })
    const second = deliverIssueWork({
      root,
      repository: 'owner/repo',
      issue: 7,
      stage: 'propose',
      event: 'event-b',
      prompt: 'propose',
      now: () => 2_000,
      session,
    })
    await new Promise((resolve) => setTimeout(resolve, 30))
    releaseFirst?.({ sessionId: 'session-first-7' })
    const results = await Promise.all([first, second])
    expect(creates).toBe(1)
    expect(results.map((result) => result.sessionId)).toEqual([
      'session-first-7',
      'session-first-7',
    ])
    expect(prompts).toEqual(['session-first-7'])
    const binding = await readIssueBinding(root, 7)
    expect(binding?.sessionId).toBe('session-first-7')
    expect(binding?.deliveries.map((delivery) => [delivery.status, delivery.sessionId])).toEqual([
      ['confirmed', 'session-first-7'],
      ['confirmed', 'session-first-7'],
    ])
  })
})
