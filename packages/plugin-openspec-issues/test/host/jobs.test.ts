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

  it('bounds active jobs per binding and dispatches durable pending work after completion and rebind', async () => {
    const { store, tracker, sessions, engine, binding } = setupLane({ maxActiveItems: 1 })
    for (const number of [1, 2, 3]) {
      tracker.addIssue(number, ['openspec-explore'])
      await observe(engine, tracker, binding, number)
    }
    const itemAt = (number: number) => {
      const item = store.read().items[`${binding.id}:${String(number)}`]
      if (item === undefined) throw new Error(`item ${String(number)} is missing`)
      return item
    }
    expect(sessions.prompts).toHaveLength(1)
    expect(itemAt(1).job?.state).toBe('queued')
    for (const number of [2, 3]) {
      expect(itemAt(number).state).toBe('working')
      expect(itemAt(number).job).toBeUndefined()
      expect(itemAt(number).pending).toBeDefined()
    }

    sessions.existing.add('session-new')
    await engine.rebind(itemKey(binding, 1), 'session-new')
    expect(sessions.prompts).toHaveLength(2)
    expect(sessions.prompts[1]?.sessionId).toBe('session-new')
    expect(itemAt(2).job).toBeUndefined()
    expect(itemAt(2).pending).toBeDefined()

    let active = itemAt(1)
    sessions.complete(active.sessionId, active.job?.requestId ?? '')
    await engine.syncActiveSessions()
    expect(sessions.prompts).toHaveLength(3)
    expect(itemAt(2).job?.state).toBe('queued')
    expect(itemAt(3).job).toBeUndefined()
    expect(itemAt(3).pending).toBeDefined()

    active = itemAt(2)
    sessions.complete(active.sessionId, active.job?.requestId ?? '')
    await engine.syncActiveSessions()
    expect(sessions.prompts).toHaveLength(4)
    expect(itemAt(3).job?.state).toBe('queued')

    active = itemAt(3)
    sessions.complete(active.sessionId, active.job?.requestId ?? '')
    await engine.syncActiveSessions()
    expect(sessions.prompts).toHaveLength(4)
  })

  it('keeps the active-job limit when retry clears a completed job', async () => {
    const { store, tracker, sessions, engine, binding } = setupLane({ maxActiveItems: 1 })
    tracker.addIssue(1, ['openspec-explore'])
    tracker.addIssue(2, ['openspec-explore'])
    await observe(engine, tracker, binding, 1)
    await observe(engine, tracker, binding, 2)
    expect(sessions.prompts).toHaveLength(1)
    store.update((draft) => {
      const item = draft.items[`${binding.id}:1`]
      if (item?.job !== undefined) item.job.state = 'completed'
    })
    await engine.retry(itemKey(binding, 1))
    expect(sessions.prompts).toHaveLength(2)
    expect(store.read().items[`${binding.id}:2`]?.job).toBeUndefined()
    expect(store.read().items[`${binding.id}:2`]?.pending).toBeDefined()
  })

  it('start-phase cleanup removes only status and done labels while preserving human intent labels', async () => {
    const { store, tracker, engine, binding } = setupLane()
    tracker.addIssue(1, ['openspec-explore'])
    await observe(engine, tracker, binding)
    const sessionId = onlyItem(store).sessionId
    await publish(engine, store, sessionId, { op: 'summary', body: 'Explore result' })
    await publish(engine, store, sessionId, { op: 'reportPublished' })
    tracker.addLabel(1, 'openspec-propose')
    tracker.addLabel(1, 'openspec-apply', 'stranger')
    tracker.addLabel(1, 'openspec-custom')
    await observe(engine, tracker, binding)
    const labels = tracker.issues.get(1)?.labels ?? []
    expect(labels).toContain('openspec-propose')
    expect(labels).toContain('openspec-apply')
    expect(labels).toContain('openspec-custom')
    expect(labels).not.toContain('openspec-explore-review')
    const item = onlyItem(store)
    expect(item.phase).toBe('propose')
    expect(item.state).toBe('working')
  })

  it('re-reads the current intent before consuming a command observed earlier', async () => {
    const { store, tracker, sessions, engine, binding } = setupLane()
    tracker.addIssue(1, ['openspec-explore'])
    await observe(engine, tracker, binding)
    const sessionId = onlyItem(store).sessionId
    await publish(engine, store, sessionId, { op: 'summary', body: 'Explore result' })
    await publish(engine, store, sessionId, { op: 'reportPublished' })
    const promptsBefore = sessions.prompts.length
    tracker.addLabel(1, 'openspec-propose')
    const observed = await tracker.observeIssue(binding, 1)
    tracker.removeLabel(1, 'openspec-propose')
    tracker.addLabel(1, 'openspec-apply')
    await engine.processIssue(binding, observed)
    const item = onlyItem(store)
    expect(item.phase).toBe('explore')
    expect(item.state).toBe('review')
    expect(item.intent).toBe('apply')
    expect(sessions.prompts).toHaveLength(promptsBefore)
    expect(tracker.issues.get(1)?.labels).not.toContain('openspec-propose')
    expect(tracker.issues.get(1)?.labels).toContain('openspec-apply')
  })
})
