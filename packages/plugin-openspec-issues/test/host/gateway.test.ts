import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { BindingConfig, ResolvedConfig } from '../../lib/config.js'
import { OpenspecIssuesEngine } from '../../lib/engine.js'
import { markerFor } from '../../lib/provider-contract.js'
import { Reconciler } from '../../lib/reconciler.js'
import { StateStore } from '../../lib/store.js'
import {
  deferred,
  finishTurn,
  makeBinding,
  observe,
  onlyItem,
  publish,
  ScriptedSessions,
  ScriptedTracker,
  setupLane,
} from './helpers.js'

async function explorePublished(lane: ReturnType<typeof setupLane>): Promise<string> {
  const { engine, tracker, store, binding } = lane
  tracker.addIssue(1, ['openspec-explore'])
  await observe(engine, tracker, binding)
  const sessionId = onlyItem(store).sessionId
  await publish(engine, store, sessionId, { op: 'summary', body: 'Explore analysis' })
  await publish(engine, store, sessionId, { op: 'reportPublished' })
  await finishTurn(lane.sessions, engine, sessionId)
  return sessionId
}

async function proposeReview(lane: ReturnType<typeof setupLane>): Promise<{
  readonly sessionId: string
  readonly prNumber: number
}> {
  const { engine, tracker, store, binding } = lane
  const sessionId = await explorePublished(lane)
  tracker.addLabel(1, 'openspec-propose')
  await observe(engine, tracker, binding)
  const created = await publish(engine, store, sessionId, {
    op: 'ensurePr',
    title: 'Plan',
    body: 'plan-only plan',
  })
  const prNumber = Number(created.number)
  await publish(engine, store, sessionId, { op: 'reportPublished' })
  return { sessionId, prNumber }
}

describe('publication gateway', () => {
  it('requires the current job identity and rejects non-active sessions and forbidden operations', async () => {
    const lane = setupLane()
    const { tracker, store, engine, binding } = lane
    tracker.addIssue(1, ['openspec-explore'])
    await observe(engine, tracker, binding)
    const sessionId = onlyItem(store).sessionId
    const jobId = onlyItem(store).job?.id as string
    const upserts = tracker.upsertCalls
    const labelCalls = tracker.setLabelCalls

    await expect(
      engine.publish(sessionId, { op: 'summary', body: 'No job identity' }),
    ).rejects.toMatchObject({ code: 'invalid-request' })
    await expect(
      engine.publish(sessionId, { op: 'summary', body: 'Wrong job', jobId: 'job:other' }),
    ).rejects.toMatchObject({ code: 'stale-generation' })
    await expect(
      engine.publish('other-session', { op: 'summary', body: 'Wrong caller', jobId }),
    ).rejects.toMatchObject({ code: 'not-active-session' })
    expect(tracker.upsertCalls).toBe(upserts)

    await engine.publish(sessionId, { op: 'summary', body: 'Bound summary', jobId })
    expect(tracker.upsertCalls).toBe(upserts + 1)

    for (const op of ['merge', 'release', 'approve', 'done', 'label', 'retry', 'rebind']) {
      await expect(
        engine.publish(sessionId, { op, body: 'forbidden', jobId }),
      ).rejects.toMatchObject({ code: 'operation-not-allowed' })
    }
    expect(tracker.upsertCalls).toBe(upserts + 1)
    expect(tracker.setLabelCalls).toBe(labelCalls)
  })

  it('requires verified current publication evidence for reportPublished', async () => {
    const lane = setupLane()
    const { tracker, store, engine, binding } = lane
    tracker.addIssue(1, ['openspec-explore'])
    await observe(engine, tracker, binding)
    const sessionId = onlyItem(store).sessionId
    const jobId = onlyItem(store).job?.id as string

    await expect(engine.publish(sessionId, { op: 'reportPublished', jobId })).rejects.toMatchObject(
      { code: 'summary-required' },
    )
    expect(onlyItem(store).state).toBe('working')
    expect(tracker.issues.get(1)?.labels).toEqual(['openspec-explore'])

    await engine.publish(sessionId, { op: 'summary', body: 'Explore result', jobId })
    await engine.publish(sessionId, { op: 'reportPublished', jobId })
    let item = onlyItem(store)
    expect(item.state).toBe('review')
    expect(item.reviewed).toBe(true)
    expect(item.publicationEvidence?.jobId).toBe(jobId)
    expect(item.publicationEvidence?.summaryDigest).toBeDefined()
    expect(tracker.issues.get(1)?.labels).toEqual(['openspec-explore-review'])

    await finishTurn(lane.sessions, engine, sessionId)
    tracker.addComment(1, 'owner', 'Please refine the summary')
    await observe(engine, tracker, binding)
    item = onlyItem(store)
    const nextJobId = item.job?.id as string
    expect(nextJobId).not.toBe(jobId)
    await expect(
      engine.publish(sessionId, { op: 'reportPublished', jobId: nextJobId }),
    ).rejects.toMatchObject({ code: 'summary-required' })
    await engine.publish(sessionId, { op: 'summary', body: 'Revised result', jobId: nextJobId })
    await engine.publish(sessionId, { op: 'reportPublished', jobId: nextJobId })
    expect(onlyItem(store).state).toBe('review')
  })

  it('rejects reportPublished while an owner question is pending', async () => {
    const lane = setupLane()
    const { tracker, store, engine, binding } = lane
    tracker.addIssue(1, ['openspec-explore'])
    await observe(engine, tracker, binding)
    const sessionId = onlyItem(store).sessionId
    await publish(engine, store, sessionId, { op: 'summary', body: 'Explore result' })
    await publish(engine, store, sessionId, {
      op: 'ask',
      question: 'Which scope?',
      operationId: 'q1',
    })
    await expect(
      publish(engine, store, sessionId, { op: 'reportPublished' }),
    ).rejects.toMatchObject({ code: 'question-pending' })
    expect(onlyItem(store).state).toBe('waiting-owner')
    expect(tracker.issues.get(1)?.labels).toEqual(['openspec-explore'])
  })

  it('freshly verifies an open phase PR with the configured base and current iteration', async () => {
    const lane = setupLane()
    const { tracker, store, engine, binding } = lane
    const { sessionId, prNumber } = await proposeReview(lane)
    const pull = tracker.pulls.get(prNumber) as {
      state: string
      baseBranch: string
      headBranch: string
    }
    await expect(
      publish(engine, store, sessionId, { op: 'reportPublished' }),
    ).resolves.toMatchObject({ ok: true })

    pull.state = 'closed'
    await expect(
      publish(engine, store, sessionId, { op: 'reportPublished' }),
    ).rejects.toMatchObject({ code: 'pr-required' })
    pull.state = 'open'

    pull.baseBranch = 'develop'
    await expect(
      publish(engine, store, sessionId, { op: 'reportPublished' }),
    ).rejects.toMatchObject({ code: 'pr-required' })
    pull.baseBranch = ''
    await expect(
      publish(engine, store, sessionId, { op: 'reportPublished' }),
    ).rejects.toMatchObject({ code: 'pr-required' })
    pull.baseBranch = 'main'

    pull.headBranch = 'openspec/1/propose-other'
    await expect(
      publish(engine, store, sessionId, { op: 'reportPublished' }),
    ).rejects.toMatchObject({ code: 'pr-required' })
    pull.headBranch = 'openspec/1/propose-1'

    store.update((draft) => {
      const item = draft.items[`${binding.id}:1`]
      if (item !== undefined) item.planIteration = 2
    })
    await expect(
      publish(engine, store, sessionId, { op: 'reportPublished' }),
    ).rejects.toMatchObject({ code: 'pr-required' })
    store.update((draft) => {
      const item = draft.items[`${binding.id}:1`]
      if (item !== undefined) item.planIteration = 1
    })
    await publish(engine, store, sessionId, { op: 'reportPublished' })
    expect(onlyItem(store).state).toBe('review')
  })

  it('rejects cross-item targets and allows only PRs issued for this work item', async () => {
    const lane = setupLane()
    const { tracker, store, engine, binding } = lane
    tracker.addIssue(1, ['openspec-explore'])
    tracker.addIssue(2, ['openspec-explore'])
    await observe(engine, tracker, binding, 1)
    await observe(engine, tracker, binding, 2)
    const state = store.read()
    const first = state.items[`${binding.id}:1`]
    const second = state.items[`${binding.id}:2`]
    if (first === undefined || second === undefined) throw new Error('missing items')
    const prRecord = (number: number, issueNumber: number) => ({
      phase: 'propose' as const,
      iteration: 1,
      number,
      url: `https://tracker.test/pr/${String(number)}`,
      headBranch: `openspec/${String(issueNumber)}/propose-1`,
      targetBranch: 'main',
      state: 'open' as const,
    })
    store.update((draft) => {
      draft.items[`${binding.id}:1`]?.prs.push(prRecord(888, 1))
      draft.items[`${binding.id}:2`]?.prs.push(prRecord(999, 2))
    })
    const sessionId = first.sessionId
    const own = await publish(engine, store, sessionId, {
      op: 'answer',
      body: 'Own PR answer',
      operationId: 'own',
      targetType: 'pr',
      number: 888,
    })
    expect(own).toMatchObject({ ok: true, op: 'answer' })
    const marker = markerFor(`answer:${first.workItemId}:own`)
    expect(tracker.markerComments.get(marker)).toMatchObject({ target: 'pr', number: 888 })

    await expect(
      publish(engine, store, sessionId, {
        op: 'answer',
        body: 'Cross item PR',
        operationId: 'cross',
        targetType: 'pr',
        number: 999,
      }),
    ).rejects.toMatchObject({ code: 'invalid-request' })
    await expect(
      publish(engine, store, sessionId, {
        op: 'answer',
        body: 'Cross item issue',
        operationId: 'cross-issue',
        number: 2,
      }),
    ).rejects.toMatchObject({ code: 'invalid-request' })
    await expect(
      publish(engine, store, sessionId, {
        op: 'answer',
        body: 'Bad target type',
        operationId: 'bad-type',
        targetType: 'discussion',
      }),
    ).rejects.toMatchObject({ code: 'invalid-request' })
    expect(second.issueNumber).toBe(2)
  })

  it('serializes publish calls per item and rechecks job binding after awaited writes', async () => {
    const lane = setupLane()
    const { tracker, store, engine, binding } = lane
    tracker.addIssue(1, ['openspec-explore'])
    await observe(engine, tracker, binding)
    const sessionId = onlyItem(store).sessionId
    const entered = deferred()
    const release = deferred()
    const order: string[] = []
    tracker.beforeUpsertComment = async (input) => {
      order.push(input.body)
      if (input.body === 'first') {
        entered.resolve()
        await release.promise
      }
    }
    const first = publish(engine, store, sessionId, { op: 'summary', body: 'first' })
    await entered.promise
    const second = publish(engine, store, sessionId, {
      op: 'answer',
      body: 'second',
      operationId: 'a1',
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(order).toEqual(['first'])
    release.resolve()
    await Promise.all([first, second])
    expect(order).toEqual(['first', 'second'])
    const item = onlyItem(store)
    expect(item.outbox.find((entry) => entry.id === `answer:${item.workItemId}:a1`)?.state).toBe(
      'done',
    )

    const race = setupLane()
    race.tracker.addIssue(1, ['openspec-explore'])
    await observe(race.engine, race.tracker, race.binding)
    const raceSession = onlyItem(race.store).sessionId
    const raceJob = onlyItem(race.store).job?.id as string
    race.tracker.beforeUpsertComment = async (input) => {
      if (input.body === 'race') {
        race.store.update((draft) => {
          const entry = draft.items[`${race.binding.id}:1`]
          if (entry !== undefined) entry.generation += 1
        })
      }
    }
    await expect(
      race.engine.publish(raceSession, { op: 'summary', body: 'race', jobId: raceJob }),
    ).rejects.toMatchObject({ code: 'stale-generation' })
    expect(onlyItem(race.store).publicationEvidence).toBeUndefined()
  })

  it('resolves per-binding adapters and caches the bot actor by binding id', async () => {
    class CountingTracker extends ScriptedTracker {
      actorCalls = 0
      listCalls = 0
      override async getActor(): Promise<string> {
        this.actorCalls += 1
        return 'bot'
      }
      override async listCandidateIssues(
        binding: BindingConfig,
        since?: string,
      ): Promise<Awaited<ReturnType<ScriptedTracker['listCandidateIssues']>>> {
        this.listCalls += 1
        return await super.listCandidateIssues(binding, since)
      }
    }
    const store = new StateStore(
      join(mkdtempSync(join(tmpdir(), 'openspec-binding-adapters-')), 'state.json'),
    )
    const firstBinding = makeBinding('github', { id: 'first', scope: 'owner/first' })
    const secondBinding = makeBinding('github', { id: 'second', scope: 'owner/second' })
    const first = new CountingTracker('github')
    const second = new CountingTracker('github')
    const providerDefault = new CountingTracker('github')
    const bindingAdapters = new Map<string, CountingTracker>([
      ['first', first],
      ['second', second],
    ])
    const engine = new OpenspecIssuesEngine({
      store,
      adapters: new Map([['github', providerDefault]]),
      bindingAdapters,
      bindings: [firstBinding, secondBinding],
      sessions: new ScriptedSessions(),
    })
    first.addIssue(1, ['openspec-explore'])
    second.addIssue(2, ['openspec-explore'])
    await engine.processIssue(firstBinding, await first.observeIssue(firstBinding, 1))
    await engine.processIssue(firstBinding, await first.observeIssue(firstBinding, 1))
    await engine.processIssue(secondBinding, await second.observeIssue(secondBinding, 2))
    expect(first.actorCalls).toBe(1)
    expect(second.actorCalls).toBe(1)
    expect(first.createdComments).toBe(1)
    expect(second.createdComments).toBe(1)
    expect(providerDefault.createdComments).toBe(0)
    expect(providerDefault.actorCalls).toBe(0)

    const config: ResolvedConfig = {
      scanIntervalSeconds: 60,
      fullSweepSeconds: 3600,
      maxActiveItems: 2,
      cluster: false,
      remoteAgentsStateDir: 'remote-agents',
      bindings: [firstBinding, secondBinding],
    }
    const reconciler = new Reconciler({
      config,
      adapters: new Map([['github', providerDefault]]),
      bindingAdapters,
      engine,
      store,
      now: () => 0,
      random: () => 0,
    })
    await reconciler.scanBinding(firstBinding)
    await reconciler.scanBinding(secondBinding)
    expect(first.listCalls).toBe(1)
    expect(second.listCalls).toBe(1)
    expect(providerDefault.listCalls).toBe(0)
  })
})
