import { describe, expect, it } from 'vitest'
import { itemKey, OpenspecIssuesEngine } from '../../lib/engine.js'
import { finishTurn, observe, onlyItem, publish, setupLane } from './helpers.js'

describe('serialized jobs, coalesced observations and delivery recovery', () => {
  it('coalesces comments during a busy turn and keeps one follow-up across reportPublished', async () => {
    const { store, tracker, sessions, engine, binding } = setupLane()
    tracker.addIssue(1, ['openspec-explore'])
    await observe(engine, tracker, binding)
    const sessionId = onlyItem(store).sessionId
    const firstPrompt = sessions.prompts[0]
    expect(firstPrompt).toBeDefined()

    tracker.addComment(1, 'owner', 'First note')
    tracker.addComment(1, 'owner', 'Second note')
    await observe(engine, tracker, binding)
    let item = onlyItem(store)
    expect(item.pending?.reason).toBe('comments')
    expect(item.pending?.key).toContain('comments:')
    expect(Object.keys(item.processedRevisions)).toHaveLength(2)
    expect(sessions.prompts).toHaveLength(1)

    await publish(engine, store, sessionId, { op: 'summary', body: 'Explore notes' })
    await publish(engine, store, sessionId, { op: 'reportPublished' })
    item = onlyItem(store)
    expect(item.state).toBe('review')
    expect(item.pending?.reason).toBe('comments')
    expect(sessions.prompts).toHaveLength(1)

    tracker.addComment(1, 'owner', 'Third note')
    await observe(engine, tracker, binding)
    item = onlyItem(store)
    expect(item.pending?.reason).toBe('comments')
    expect(Object.keys(item.processedRevisions)).toHaveLength(3)
    expect(sessions.prompts).toHaveLength(1)

    sessions.complete(sessionId, firstPrompt?.requestId ?? '')
    await engine.syncActiveSessions()
    item = onlyItem(store)
    expect(sessions.prompts).toHaveLength(2)
    expect(item.job?.state).toBe('queued')
    expect(item.job?.generation).toBe(1)
    expect(item.pending).toBeUndefined()
    expect(item.state).toBe('review')

    await finishTurn(sessions, engine, sessionId)
    expect(sessions.prompts).toHaveLength(2)
    expect(onlyItem(store).job).toBeUndefined()
    await observe(engine, tracker, binding)
    expect(sessions.prompts).toHaveLength(2)
  })

  it('supersedes an old running job when a new command arrives', async () => {
    const { store, tracker, sessions, engine, binding } = setupLane()
    tracker.addIssue(1, ['openspec-explore'])
    await observe(engine, tracker, binding)
    const sessionId = onlyItem(store).sessionId
    const oldJob = onlyItem(store).job
    const oldPrompt = sessions.prompts[0]
    expect(oldJob?.generation).toBe(1)

    tracker.removeLabel(1, 'openspec-explore')
    tracker.addLabel(1, 'openspec-propose')
    await observe(engine, tracker, binding)
    let item = onlyItem(store)
    expect(item.generation).toBe(2)
    expect(item.phase).toBe('propose')
    expect(item.state).toBe('working')
    expect(item.pending?.reason).toBe('intent')
    expect(item.job?.generation).toBe(1)
    expect(sessions.prompts).toHaveLength(1)

    const labelsBefore = (tracker.issues.get(1)?.labels ?? []).join(',')
    const setLabelCalls = tracker.setLabelCalls
    const upsertCalls = tracker.upsertCalls
    await expect(
      publish(engine, store, sessionId, { op: 'summary', body: 'stale' }),
    ).rejects.toMatchObject({
      code: 'stale-generation',
    })
    await expect(
      publish(engine, store, sessionId, { op: 'reportPublished' }),
    ).rejects.toMatchObject({
      code: 'stale-generation',
    })
    await expect(
      publish(engine, store, sessionId, { op: 'answer', body: 'stale', operationId: 'old' }),
    ).rejects.toMatchObject({ code: 'stale-generation' })
    expect(tracker.setLabelCalls).toBe(setLabelCalls)
    expect(tracker.upsertCalls).toBe(upsertCalls)
    expect((tracker.issues.get(1)?.labels ?? []).join(',')).toBe(labelsBefore)
    expect(labelsBefore).not.toContain('openspec-propose-review')
    item = onlyItem(store)
    expect(item.pending?.reason).toBe('intent')
    expect(item.job?.generation).toBe(1)

    sessions.complete(sessionId, oldPrompt?.requestId ?? '')
    await engine.syncActiveSessions()
    item = onlyItem(store)
    expect(sessions.prompts).toHaveLength(2)
    expect(sessions.prompts.at(-1)?.sessionId).toBe(sessionId)
    expect(item.job?.generation).toBe(2)
    expect(item.job?.phase).toBe('propose')
    expect(item.job?.state).toBe('queued')
    expect(item.pending).toBeUndefined()
  })

  it('clears a refused job on retry and dispatches the work again', async () => {
    const { store, tracker, sessions, engine, binding } = setupLane()
    tracker.addIssue(1, ['openspec-explore'])
    sessions.promptOutcomes.push('refused')
    await observe(engine, tracker, binding)
    let item = onlyItem(store)
    expect(item.state).toBe('attention')
    expect(item.attentionReason).toBe('lead session refused the job prompt')
    expect(item.job?.state).toBe('cancelled')
    expect(item.pending).toBeUndefined()
    expect(sessions.prompts).toHaveLength(1)
    expect(tracker.issues.get(1)?.labels).toContain('openspec-attention')

    await engine.retry(itemKey(binding, 1))
    item = onlyItem(store)
    expect(item.state).toBe('working')
    expect(item.attentionReason).toBeUndefined()
    expect(item.job?.state).toBe('queued')
    expect(item.pending).toBeUndefined()
    expect(sessions.prompts).toHaveLength(2)
    expect(sessions.createdSessions).toEqual([item.sessionId])
    expect(sessions.ensureCalls).toEqual([item.sessionId])
  })

  it('does not re-dispatch the original pending observation after an unknown prompt completes', async () => {
    const { store, tracker, sessions, engine, binding } = setupLane()
    tracker.addIssue(1, ['openspec-explore'])
    sessions.promptOutcomes.push('unknown')
    await observe(engine, tracker, binding)
    let item = onlyItem(store)
    const sessionId = item.sessionId
    const jobId = item.job?.id
    const requestId = item.job?.requestId ?? ''
    expect(item.state).toBe('attention')
    expect(item.job?.state).toBe('unknown')
    expect(item.pending).toBeUndefined()
    expect(item.job?.prompt).toBeDefined()
    expect(sessions.prompts).toHaveLength(1)

    sessions.complete(sessionId, requestId)
    await engine.syncActiveSessions()
    item = onlyItem(store)
    expect(item.state).toBe('working')
    expect(item.job).toBeUndefined()
    expect(item.lastCompletedJob).toBe(jobId)
    expect(item.pending).toBeUndefined()
    expect(sessions.prompts).toHaveLength(1)
    expect(sessions.createdSessions).toEqual([sessionId])
  })

  it('adopts an unknown prompt found in the session log without completing it', async () => {
    const { store, tracker, sessions, engine, binding } = setupLane()
    tracker.addIssue(1, ['openspec-explore'])
    sessions.promptOutcomes.push('unknown')
    await observe(engine, tracker, binding)
    const item = onlyItem(store)
    const sessionId = item.sessionId
    const requestId = item.job?.requestId ?? ''
    sessions.eventsBySession.set(sessionId, [
      { seq: 1, type: 'turn/start', data: { turn: 1 } },
      { seq: 2, type: 'user/message', data: { source: { rpcId: requestId } } },
    ])
    await engine.syncSession(sessionId)
    const updated = onlyItem(store)
    expect(updated.state).toBe('working')
    expect(updated.attentionReason).toBeUndefined()
    expect(updated.job?.state).toBe('queued')
    expect(updated.job?.cursor).toBe(0)
    expect(sessions.prompts).toHaveLength(1)

    sessions.eventsBySession.set(sessionId, [
      { seq: 1, type: 'turn/start', data: { turn: 1 } },
      { seq: 2, type: 'user/message', data: { source: { rpcId: 'unrelated-request' } } },
      { seq: 3, type: 'turn/end', data: { turn: 1 } },
    ])
    await engine.syncSession(sessionId)
    expect(onlyItem(store).job?.state).toBe('queued')
  })

  it('explicit retry re-delivers the same stable request when the prompt is absent from the log', async () => {
    const { store, tracker, sessions, engine, binding } = setupLane()
    tracker.addIssue(1, ['openspec-explore'])
    sessions.promptOutcomes.push('unknown')
    await observe(engine, tracker, binding)
    const item = onlyItem(store)
    const oldJobId = item.job?.id
    const oldRequestId = item.job?.requestId
    await engine.retry(itemKey(binding, 1))
    const updated = onlyItem(store)
    expect(sessions.prompts).toHaveLength(2)
    expect(sessions.prompts[0]?.requestId).toBe(oldRequestId)
    expect(sessions.prompts[1]?.requestId).toBe(oldRequestId)
    expect(updated.job?.id).toBe(oldJobId)
    expect(updated.job?.state).toBe('queued')
    expect(updated.state).toBe('working')
    expect(updated.attentionReason).toBeUndefined()
    expect(sessions.createdSessions).toEqual([item.sessionId])
    expect(sessions.ensureCalls).toEqual([item.sessionId])
  })

  it('resumes observation of a queued job after restart without a duplicate prompt', async () => {
    const { store, tracker, sessions, engine, binding } = setupLane()
    tracker.addIssue(1, ['openspec-explore'])
    await observe(engine, tracker, binding)
    const item = onlyItem(store)
    expect(item.job?.state).toBe('queued')
    expect(sessions.prompts).toHaveLength(1)
    const restored = new OpenspecIssuesEngine({
      store,
      adapters: new Map([['github', tracker]]),
      bindings: [binding],
      sessions,
      coordinatorId: 'openspec-issues',
    })
    await restored.syncActiveSessions()
    expect(sessions.prompts).toHaveLength(1)
    expect(onlyItem(store).job?.state).toBe('queued')
    sessions.complete(item.sessionId, item.job?.requestId ?? '')
    await restored.syncActiveSessions()
    expect(onlyItem(store).job).toBeUndefined()
    expect(onlyItem(store).lastCompletedJob).toBe(item.job?.id)
  })

  it('moves the active job from the old session to the rebound session', async () => {
    const { store, tracker, sessions, engine, binding } = setupLane()
    tracker.addIssue(1, ['openspec-explore'])
    await observe(engine, tracker, binding)
    const item = onlyItem(store)
    const oldSession = item.sessionId
    const oldJob = item.job
    sessions.existing.add('session-new')
    await engine.rebind(itemKey(binding, 1), 'session-new')
    const updated = onlyItem(store)
    expect(updated.sessionId).toBe('session-new')
    expect(updated.sessionHistory).toContain(oldSession)
    expect(sessions.ensureCalls).toEqual([oldSession])
    expect(sessions.createdSessions).toEqual([oldSession])
    expect(sessions.prompts).toHaveLength(2)
    expect(sessions.prompts[0]?.sessionId).toBe(oldSession)
    expect(sessions.prompts[1]?.sessionId).toBe('session-new')
    expect(updated.job?.id).not.toBe(oldJob?.id)
    expect(updated.job?.state).toBe('queued')
    expect(updated.job?.generation).toBe(updated.generation)
    expect(updated.pending).toBeUndefined()
    await finishTurn(sessions, engine, 'session-new')
    expect(onlyItem(store).job).toBeUndefined()
  })

  it('keeps a question-answer observation across reportPublished until the turn ends', async () => {
    const { store, tracker, sessions, engine, binding } = setupLane()
    tracker.addIssue(1, ['openspec-explore'])
    await observe(engine, tracker, binding)
    const sessionId = onlyItem(store).sessionId
    await publish(engine, store, sessionId, { op: 'summary', body: 'Explore notes' })
    await publish(engine, store, sessionId, {
      op: 'ask',
      question: 'Which scope?',
      operationId: 'q1',
    })
    tracker.addComment(1, 'owner', 'Issue-only scope')
    await observe(engine, tracker, binding)
    let item = onlyItem(store)
    expect(item.pendingQuestion).toBeUndefined()
    expect(item.pending?.reason).toBe('question-answer')
    expect(item.state).toBe('working')
    expect(sessions.prompts).toHaveLength(1)

    await publish(engine, store, sessionId, { op: 'reportPublished' })
    item = onlyItem(store)
    expect(item.state).toBe('review')
    expect(item.pending?.reason).toBe('question-answer')
    expect(sessions.prompts).toHaveLength(1)

    await finishTurn(sessions, engine, sessionId)
    item = onlyItem(store)
    expect(sessions.prompts).toHaveLength(2)
    expect(item.pending).toBeUndefined()
    expect(item.job?.state).toBe('queued')
    expect(item.generation).toBe(1)
  })
})
