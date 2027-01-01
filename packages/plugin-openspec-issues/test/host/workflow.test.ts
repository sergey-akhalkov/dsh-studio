import { describe, expect, it } from 'vitest'
import type { ResolvedConfig } from '../../lib/config.js'
import { itemKey } from '../../lib/engine.js'
import { ProviderError } from '../../lib/provider-contract.js'
import { Reconciler } from '../../lib/reconciler.js'
import { decideIntent, prerequisitesMet } from '../../lib/workflow.js'
import { finishTurn, observe, onlyItem, publish, setupLane } from './helpers.js'

async function explorePublished(
  lane: ReturnType<typeof setupLane>,
): Promise<{ readonly sessionId: string }> {
  const { engine, tracker, store, binding } = lane
  tracker.addIssue(1, ['openspec-explore'])
  await observe(engine, tracker, binding)
  const sessionId = onlyItem(store).sessionId
  await publish(engine, store, sessionId, { op: 'summary', body: 'Explore analysis' })
  await publish(engine, store, sessionId, { op: 'reportPublished' })
  await finishTurn(lane.sessions, engine, sessionId)
  return { sessionId }
}

async function proposeReview(lane: ReturnType<typeof setupLane>): Promise<{
  readonly sessionId: string
  readonly prNumber: number
}> {
  const { engine, tracker, store, binding } = lane
  const { sessionId } = await explorePublished(lane)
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

function scanReconciler(lane: ReturnType<typeof setupLane>): Reconciler {
  const { binding, store, engine, tracker } = lane
  const config: ResolvedConfig = {
    scanIntervalSeconds: 60,
    fullSweepSeconds: 3600,
    maxActiveItems: 2,
    cluster: false,
    remoteAgentsStateDir: 'remote-agents',
    bindings: [binding],
  }
  return new Reconciler({
    config,
    adapters: new Map([[binding.provider, tracker]]),
    engine,
    store,
    now: () => Date.parse('2027-01-01T00:00:00Z'),
    random: () => 0,
  })
}

describe('workflow decisions, labels, questions and merge completion', () => {
  it('accepts only intent labels, parks conflicting intents and keeps pending phase intents', () => {
    expect(decideIntent([])).toEqual({ kind: 'none' })
    expect(decideIntent(['openspec-explore'])).toEqual({
      kind: 'accept',
      phase: 'explore',
      nextIteration: false,
    })
    expect(decideIntent(['openspec-propose', 'openspec-apply']).kind).toBe('conflict')
    expect(decideIntent(['openspec-propose-review'])).toEqual({ kind: 'none' })
    expect(decideIntent(['openspec-explore-done'])).toEqual({ kind: 'none' })
  })

  it('parks multiple intents with attention and without choosing a phase', async () => {
    const lane = setupLane()
    const { tracker, store, engine, binding } = lane
    tracker.addIssue(1, ['openspec-explore', 'openspec-propose'])
    await observe(engine, tracker, binding)
    const item = onlyItem(store)
    expect(item.state).toBe('attention')
    expect(item.attentionReason).toContain('multiple OpenSpec intent labels')
    expect(item.phase).toBeUndefined()
    expect(tracker.issues.get(1)?.labels).toContain('openspec-attention')
    expect(lane.sessions.prompts).toHaveLength(0)
  })

  it('removes review labels on verified merge and keeps the phase done label', async () => {
    const lane = setupLane()
    const { tracker, store, engine, binding } = lane
    const { prNumber } = await proposeReview(lane)
    expect(tracker.issues.get(1)?.labels).toEqual(['openspec-propose-review'])
    expect(tracker.pulls.get(prNumber)?.labels).toEqual(['openspec-propose-review'])

    await finishTurn(lane.sessions, engine, onlyItem(store).sessionId)
    tracker.mergePull(prNumber)
    await engine.processPull(binding, await tracker.observePullRequest(binding, prNumber))
    const item = onlyItem(store)
    expect(item.state).toBe('done')
    expect(item.phase).toBe('propose')
    expect(item.reviewed).toBe(false)
    expect(tracker.issues.get(1)?.labels).toContain('openspec-propose-done')
    expect(tracker.issues.get(1)?.labels).not.toContain('openspec-propose-review')
    expect(tracker.pulls.get(prNumber)?.labels).not.toContain('openspec-propose-review')
  })

  it('restores a removed display review label on scan without starting a phase', async () => {
    const lane = setupLane()
    const { tracker, store, engine, binding } = lane
    const { sessionId } = await explorePublished(lane)
    const before = onlyItem(store)
    tracker.removeLabel(1, 'openspec-explore-review')
    expect(tracker.issues.get(1)?.labels ?? []).not.toContain('openspec-explore-review')
    await observe(engine, tracker, binding)
    const after = onlyItem(store)
    expect(tracker.issues.get(1)?.labels).toContain('openspec-explore-review')
    expect(after.phase).toBe('explore')
    expect(after.generation).toBe(before.generation)
    expect(after.state).toBe('review')
    expect(after.job).toBeUndefined()
    expect(lane.sessions.prompts).toHaveLength(1)
    expect(sessionId).toBe(after.sessionId)
  })

  it('restores a removed display review label on the current PR without starting work', async () => {
    const lane = setupLane()
    const { tracker, store, engine, binding } = lane
    const { sessionId, prNumber } = await proposeReview(lane)
    await finishTurn(lane.sessions, engine, sessionId)
    const before = onlyItem(store)
    const promptsBefore = lane.sessions.prompts.length
    await tracker.setLabel(
      binding,
      { target: 'pr', number: prNumber },
      'openspec-propose-review',
      false,
    )
    expect(tracker.pulls.get(prNumber)?.labels).not.toContain('openspec-propose-review')
    await engine.processPull(binding, await tracker.observePullRequest(binding, prNumber))
    let item = onlyItem(store)
    expect(tracker.pulls.get(prNumber)?.labels).toContain('openspec-propose-review')
    expect(item.state).toBe('review')
    expect(item.generation).toBe(before.generation)
    expect(item.job).toBeUndefined()
    expect(lane.sessions.prompts).toHaveLength(promptsBefore)

    await tracker.setLabel(
      binding,
      { target: 'pr', number: prNumber },
      'openspec-propose-review',
      false,
    )
    await observe(engine, tracker, binding)
    item = onlyItem(store)
    expect(tracker.pulls.get(prNumber)?.labels).toContain('openspec-propose-review')
    expect(item.state).toBe('review')
    expect(item.generation).toBe(before.generation)
    expect(item.job).toBeUndefined()
    expect(lane.sessions.prompts).toHaveLength(promptsBefore)
  })

  it('removes a stale intent after verified review and a stale review after verified done', async () => {
    const lane = setupLane()
    const { tracker, store, engine, binding } = lane
    const { sessionId, prNumber } = await proposeReview(lane)
    await finishTurn(lane.sessions, engine, sessionId)
    const reviewed = onlyItem(store)
    tracker.addLabel(1, 'openspec-propose')
    await observe(engine, tracker, binding)
    expect(tracker.issues.get(1)?.labels).not.toContain('openspec-propose')
    expect(tracker.issues.get(1)?.labels).toContain('openspec-propose-review')
    expect(onlyItem(store).generation).toBe(reviewed.generation)
    expect(onlyItem(store).state).toBe('review')

    tracker.mergePull(prNumber)
    await engine.processPull(binding, await tracker.observePullRequest(binding, prNumber))
    expect(onlyItem(store).state).toBe('done')
    tracker.addLabel(1, 'openspec-propose-review')
    await observe(engine, tracker, binding)
    expect(tracker.issues.get(1)?.labels).not.toContain('openspec-propose-review')
    expect(tracker.issues.get(1)?.labels).toContain('openspec-propose-done')
    expect(onlyItem(store).state).toBe('done')
  })

  it('processes review comments while a pending next-phase intent waits', async () => {
    const lane = setupLane()
    const { tracker, store, engine, binding } = lane
    const { sessionId } = await proposeReview(lane)
    await finishTurn(lane.sessions, engine, sessionId)
    const promptsBefore = lane.sessions.prompts.length
    tracker.addLabel(1, 'openspec-apply')
    tracker.addComment(1, 'owner', 'Please clarify the rollout plan')
    await observe(engine, tracker, binding)
    const item = onlyItem(store)
    expect(item.phase).toBe('propose')
    expect(item.state).toBe('review')
    expect(item.intent).toBe('apply')
    expect(item.pending).toBeUndefined()
    expect(item.job?.phase).toBe('propose')
    expect(lane.sessions.prompts).toHaveLength(promptsBefore + 1)
    expect(tracker.issues.get(1)?.labels).toContain('openspec-apply')
    expect(tracker.issues.get(1)?.labels).toContain('openspec-propose-review')
  })

  it('answers a pending question while a next-phase intent waits and consumes the answer once', async () => {
    const lane = setupLane()
    const { tracker, store, engine, binding } = lane
    const { sessionId } = await proposeReview(lane)
    await publish(engine, store, sessionId, {
      op: 'ask',
      question: 'Approve the plan?',
      operationId: 'q1',
    })
    await finishTurn(lane.sessions, engine, sessionId)
    expect(onlyItem(store).state).toBe('waiting-owner')
    expect(onlyItem(store).reviewed).toBe(true)
    const promptsBefore = lane.sessions.prompts.length
    tracker.addLabel(1, 'openspec-apply')
    const answer = tracker.addComment(1, 'owner', 'Yes, proceed with the plan')
    await observe(engine, tracker, binding)
    let item = onlyItem(store)
    expect(item.intent).toBe('apply')
    expect(item.state).toBe('review')
    expect(item.pendingQuestion).toBeUndefined()
    expect(item.job?.phase).toBe('propose')
    expect(item.processedRevisions[answer.id]).toBe(answer.revision)
    expect(item.consumedAnswers).toContain(answer.revision)
    expect(lane.sessions.prompts).toHaveLength(promptsBefore + 1)
    expect(tracker.issues.get(1)?.labels).toContain('openspec-propose-review')
    expect(tracker.issues.get(1)?.labels).not.toContain('openspec-propose')

    await finishTurn(lane.sessions, engine, sessionId)
    const promptsAfter = lane.sessions.prompts.length
    await observe(engine, tracker, binding)
    item = onlyItem(store)
    expect(item.pendingQuestion).toBeUndefined()
    expect(lane.sessions.prompts).toHaveLength(promptsAfter)
  })

  it('ignores comments created before the pending question was published', async () => {
    const lane = setupLane()
    const { tracker, store, engine, binding } = lane
    tracker.addIssue(1, ['openspec-explore'])
    await observe(engine, tracker, binding)
    const sessionId = onlyItem(store).sessionId
    const oldComment = tracker.addComment(1, 'owner', 'Question written before the ask')
    await publish(engine, store, sessionId, {
      op: 'ask',
      question: 'Which scope?',
      operationId: 'q1',
    })
    const answer = tracker.addComment(1, 'owner', 'Visible editor only')
    await observe(engine, tracker, binding)
    const item = onlyItem(store)
    expect(item.pendingQuestion).toBeUndefined()
    expect(item.pending?.reason ?? item.job?.phase).toBeDefined()
    expect(item.processedRevisions[answer.id]).toBe(answer.revision)
    expect(item.processedRevisions[oldComment.id]).toBeUndefined()
    expect(item.job?.phase).toBe('explore')
  })

  it('requires an exact target base branch and the current phase iteration for merge completion', async () => {
    const lane = setupLane()
    const { tracker, store, engine, binding } = lane
    const { prNumber } = await proposeReview(lane)
    await finishTurn(lane.sessions, engine, onlyItem(store).sessionId)
    const pull = tracker.pulls.get(prNumber) as { baseBranch: string; state: string }
    tracker.mergePull(prNumber)
    pull.baseBranch = ''
    await engine.processPull(binding, await tracker.observePullRequest(binding, prNumber))
    expect(onlyItem(store).state).toBe('review')
    expect(tracker.issues.get(1)?.labels).not.toContain('openspec-propose-done')

    pull.baseBranch = 'develop'
    await engine.processPull(binding, await tracker.observePullRequest(binding, prNumber))
    expect(onlyItem(store).state).toBe('review')
    expect(tracker.issues.get(1)?.labels).not.toContain('openspec-propose-done')

    pull.baseBranch = 'main'
    await engine.processPull(binding, await tracker.observePullRequest(binding, prNumber))
    expect(onlyItem(store).state).toBe('done')
    expect(tracker.issues.get(1)?.labels).toContain('openspec-propose-done')
  })

  it('records the observed base branch and keeps Apply blocked after a wrong-branch merge retry chain', async () => {
    const lane = setupLane()
    const { tracker, store, sessions, engine, binding } = lane
    const { sessionId, prNumber } = await proposeReview(lane)
    await finishTurn(sessions, engine, sessionId)
    const pull = tracker.pulls.get(prNumber) as { baseBranch: string }
    pull.baseBranch = 'develop'
    tracker.mergePull(prNumber)
    await engine.processPull(binding, await tracker.observePullRequest(binding, prNumber))
    let item = onlyItem(store)
    const record = item.prs.find((entry) => entry.number === prNumber)
    expect(item.state).toBe('review')
    expect(record?.state).toBe('merged')
    expect(record?.targetBranch).toBe('develop')
    expect(record?.mergeConfirmed).toBe(false)
    expect(prerequisitesMet('apply', item, 'main')).toBe(false)

    await engine.retry(itemKey(binding, 1))
    tracker.addLabel(1, 'openspec-apply')
    await observe(engine, tracker, binding)
    item = onlyItem(store)
    expect(item.phase).toBe('propose')
    expect(item.intent).toBe('apply')
    expect(item.job?.phase).toBe('propose')
    expect(sessions.prompts.at(-1)?.text).toContain('Phase: propose')
  })

  it('resumes merge completion when a completion label write failed and later scans finish', async () => {
    const lane = setupLane()
    const { tracker, store, engine, binding } = lane
    const { sessionId, prNumber } = await proposeReview(lane)
    await finishTurn(lane.sessions, engine, sessionId)
    let failed = false
    tracker.beforeSetLabel = (target, label, present) => {
      if (!failed && target.target === 'pr' && label === 'openspec-propose-review' && !present) {
        failed = true
        throw new ProviderError('forbidden', 'label write failed', true)
      }
    }
    tracker.mergePull(prNumber)
    await expect(
      engine.processPull(binding, await tracker.observePullRequest(binding, prNumber)),
    ).rejects.toMatchObject({ code: 'forbidden' })
    let item = onlyItem(store)
    expect(item.state).toBe('review')
    expect(item.prs.find((entry) => entry.number === prNumber)?.state).toBe('merged')
    expect(tracker.issues.get(1)?.labels).not.toContain('openspec-propose-review')
    expect(tracker.issues.get(1)?.labels).not.toContain('openspec-propose-done')

    await scanReconciler(lane).scanBinding(binding)
    item = onlyItem(store)
    expect(item.state).toBe('done')
    expect(tracker.issues.get(1)?.labels).toContain('openspec-propose-done')
    expect(tracker.issues.get(1)?.labels).not.toContain('openspec-propose-review')
    expect(tracker.pulls.get(prNumber)?.labels).not.toContain('openspec-propose-review')
    expect(tracker.createdPulls).toBe(1)
  })

  it('resumes merge completion on explicit retry without starting another work turn', async () => {
    const lane = setupLane()
    const { tracker, store, engine, binding } = lane
    const { sessionId, prNumber } = await proposeReview(lane)
    await finishTurn(lane.sessions, engine, sessionId)
    let failed = false
    tracker.beforeSetLabel = (target, label, present) => {
      if (!failed && target.target === 'issue' && label === 'openspec-propose-done' && present) {
        failed = true
        throw new ProviderError('forbidden', 'label write failed', true)
      }
    }
    tracker.mergePull(prNumber)
    await expect(
      engine.processPull(binding, await tracker.observePullRequest(binding, prNumber)),
    ).rejects.toMatchObject({ code: 'forbidden' })
    let item = onlyItem(store)
    expect(item.state).toBe('review')
    const promptsBefore = lane.sessions.prompts.length

    await engine.retry(itemKey(binding, 1))
    item = onlyItem(store)
    expect(item.state).toBe('done')
    expect(tracker.issues.get(1)?.labels).toContain('openspec-propose-done')
    expect(tracker.issues.get(1)?.labels).not.toContain('openspec-propose-review')
    expect(tracker.pulls.get(prNumber)?.labels).not.toContain('openspec-propose-review')
    expect(lane.sessions.prompts).toHaveLength(promptsBefore)
  })

  it('keeps an earlier merged plan iteration from completing a newer review iteration', async () => {
    const lane = setupLane()
    const { tracker, store, engine, binding } = lane
    const { sessionId, prNumber } = await proposeReview(lane)
    await finishTurn(lane.sessions, engine, sessionId)
    tracker.mergePull(prNumber)
    await engine.processPull(binding, await tracker.observePullRequest(binding, prNumber))
    expect(onlyItem(store).state).toBe('done')

    tracker.addLabel(1, 'openspec-propose')
    await observe(engine, tracker, binding)
    const next = await publish(engine, store, sessionId, {
      op: 'ensurePr',
      title: 'Plan v2',
      body: 'plan-only plan v2',
    })
    const nextNumber = Number(next.number)
    expect(nextNumber).not.toBe(prNumber)
    await publish(engine, store, sessionId, { op: 'reportPublished' })
    expect(onlyItem(store).state).toBe('review')
    expect(onlyItem(store).planIteration).toBe(2)
    expect(onlyItem(store).prs).toHaveLength(2)

    await engine.processPull(binding, await tracker.observePullRequest(binding, prNumber))
    expect(onlyItem(store).state).toBe('review')
    expect(tracker.issues.get(1)?.labels).toContain('openspec-propose-review')
    expect(tracker.issues.get(1)?.labels).not.toContain('openspec-propose-done')

    tracker.mergePull(nextNumber)
    await engine.processPull(binding, await tracker.observePullRequest(binding, nextNumber))
    expect(onlyItem(store).state).toBe('done')
    expect(tracker.issues.get(1)?.labels).toContain('openspec-propose-done')
  })

  it('unblocks pending Apply only after the current plan iteration is merged', async () => {
    const lane = setupLane()
    const { tracker, store, engine, binding } = lane
    const { sessionId, prNumber } = await proposeReview(lane)
    await finishTurn(lane.sessions, engine, sessionId)
    tracker.addLabel(1, 'openspec-apply')
    await observe(engine, tracker, binding)
    let item = onlyItem(store)
    expect(item.intent).toBe('apply')
    expect(item.phase).toBe('propose')
    expect(prerequisitesMet('apply', item, 'main')).toBe(false)

    tracker.mergePull(prNumber)
    await engine.processPull(binding, await tracker.observePullRequest(binding, prNumber))
    item = onlyItem(store)
    expect(item.phase).toBe('apply')
    expect(item.state).toBe('working')
    expect(item.job?.phase).toBe('apply')
    expect(tracker.issues.get(1)?.labels).toContain('openspec-apply')
    expect(tracker.issues.get(1)?.labels).not.toContain('openspec-propose-done')
  })

  it('clears a cancelled job on retry and invalidates old session delivery on rebind', async () => {
    const lane = setupLane()
    const { tracker, store, sessions, engine, binding } = lane
    tracker.addIssue(1, ['openspec-explore'])
    sessions.promptOutcomes.push('refused')
    await observe(engine, tracker, binding)
    const refused = onlyItem(store)
    expect(refused.state).toBe('attention')
    expect(refused.job?.state).toBe('cancelled')
    await engine.retry(itemKey(binding, 1))
    const retried = onlyItem(store)
    expect(retried.job?.state).toBe('queued')
    expect(retried.job?.id).not.toBe(refused.job?.id)
    expect(sessions.createdSessions).toHaveLength(1)

    const oldSession = retried.sessionId
    const oldJob = retried.job
    sessions.existing.add('session-new')
    await engine.rebind(itemKey(binding, 1), 'session-new')
    const rebound = onlyItem(store)
    expect(rebound.sessionId).toBe('session-new')
    expect(rebound.sessionHistory).toContain(oldSession)
    expect(rebound.job?.id).not.toBe(oldJob?.id)
    expect(rebound.job?.state).toBe('queued')
    expect(sessions.prompts.at(-1)?.sessionId).toBe('session-new')

    const upserts = tracker.upsertCalls
    await expect(
      engine.publish(oldSession, {
        op: 'summary',
        body: 'Old session write',
        jobId: oldJob?.id as string,
      }),
    ).rejects.toMatchObject({ code: 'not-active-session' })
    await expect(
      engine.publish(rebound.sessionId, {
        op: 'summary',
        body: 'Old job write',
        jobId: oldJob?.id as string,
      }),
    ).rejects.toMatchObject({ code: 'stale-generation' })
    expect(tracker.upsertCalls).toBe(upserts)

    sessions.complete(oldSession, oldJob?.requestId ?? '')
    await engine.syncSession(oldSession)
    expect(onlyItem(store).job?.id).toBe(rebound.job?.id)
    await publish(engine, store, rebound.sessionId, { op: 'summary', body: 'New owner result' })
    expect(onlyItem(store).job?.id).toBe(rebound.job?.id)
  })

  it('holds the next phase until the active turn ends when a merge arrives mid-turn', async () => {
    const lane = setupLane()
    const { sessionId, prNumber } = await proposeReview(lane)
    const { engine, tracker, store, binding, sessions } = lane
    const before = sessions.prompts.length
    tracker.addLabel(1, 'openspec-apply')
    await observe(engine, tracker, binding)
    tracker.mergePull(prNumber)
    await engine.processPull(binding, await tracker.observePullRequest(binding, prNumber))
    const during = onlyItem(store)
    expect(during.phase).toBe('apply')
    expect(during.job).toBeDefined()
    expect(sessions.prompts.length).toBe(before)
    await finishTurn(sessions, engine, sessionId)
    expect(sessions.prompts.length).toBe(before + 1)
    expect(onlyItem(store).phase).toBe('apply')
  })
})
