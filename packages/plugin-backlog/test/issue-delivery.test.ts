import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { deliverIssueWork } from '../src/host/issue-delivery.ts'
import {
  acquireIssueDispatch,
  bindIssueTask,
  readIssueBinding,
  readJournal,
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
})
