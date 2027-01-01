import { describe, expect, it } from 'vitest'
import { itemKey, OpenspecIssuesEngine } from '../../lib/engine.js'
import { markerFor } from '../../lib/provider-contract.js'
import { finishTurn, observe, onlyItem, publish, setupLane } from './helpers.js'

describe('durable publication outbox', () => {
  it('persists summary intent before the provider write and reuses the record on update', async () => {
    const { store, tracker, sessions, engine, binding } = setupLane()
    tracker.addIssue(1, ['openspec-explore'])
    const snapshots: Array<{
      readonly state: string | undefined
      readonly count: number
      readonly target: string | undefined
      readonly generation: number | undefined
    }> = []
    tracker.beforeUpsertComment = (input) => {
      if (!input.body.startsWith('Updated')) return
      const item = onlyItem(store)
      const entry = item.outbox.find((record) => record.id.startsWith('summary:'))
      snapshots.push({
        state: entry?.state,
        count: item.outbox.filter((record) => record.id.startsWith('summary:')).length,
        target: entry?.target,
        generation: entry?.generation,
      })
    }
    await observe(engine, tracker, binding)
    let item = onlyItem(store)
    let summary = item.outbox.find((record) => record.id.startsWith('summary:'))
    expect(summary?.state).toBe('done')
    expect(summary?.kind).toBe('comment')
    expect(summary?.target).toBe('issue:1')
    expect(summary?.generation).toBe(0)
    expect(summary?.marker).toBe(markerFor(`item:${item.workItemId}`))
    expect(summary?.remoteId).toBeDefined()
    const initialId = summary?.id
    const sessionId = item.sessionId

    await publish(engine, store, sessionId, { op: 'summary', body: 'Updated summary' })
    expect(snapshots).toHaveLength(1)
    expect(snapshots[0]?.state).toBe('pending')
    expect(snapshots[0]?.count).toBe(1)
    expect(snapshots[0]?.target).toBe('issue:1')
    expect(snapshots[0]?.generation).toBe(1)
    item = onlyItem(store)
    summary = item.outbox.find((record) => record.id.startsWith('summary:'))
    expect(summary?.id).toBe(initialId)
    expect(summary?.state).toBe('done')
    expect(summary?.generation).toBe(item.generation)
    expect(item.outbox.filter((record) => record.id.startsWith('summary:'))).toHaveLength(1)
    expect(tracker.createdComments).toBe(1)
    expect(sessions.createdSessions).toHaveLength(1)
  })

  it('adopts a marked answer comment after an unknown write on the next scan', async () => {
    const { store, tracker, sessions, engine, binding } = setupLane()
    tracker.addIssue(1, ['openspec-explore'])
    await observe(engine, tracker, binding)
    let item = onlyItem(store)
    const sessionId = item.sessionId
    const upsertsBefore = tracker.upsertCalls
    tracker.upsertFailures.push('unknown-after')
    await expect(
      publish(engine, store, sessionId, {
        op: 'answer',
        body: 'Scoped answer',
        operationId: 'a1',
      }),
    ).rejects.toMatchObject({ code: 'network' })
    item = onlyItem(store)
    const answerId = `answer:${item.workItemId}:a1`
    let entry = item.outbox.find((record) => record.id === answerId)
    expect(entry?.state).toBe('unknown')
    expect(entry?.kind).toBe('comment')
    expect(entry?.target).toBe('issue:1')
    expect(entry?.generation).toBe(1)
    expect(entry?.payloadDigest).toBeDefined()
    expect(item.pendingQuestion).toBeUndefined()
    expect(item.attentionReason).toContain('provider write outcome is unknown')
    expect(tracker.createdComments).toBe(2)

    await observe(engine, tracker, binding)
    item = onlyItem(store)
    entry = item.outbox.find((record) => record.id === answerId)
    expect(entry?.state).toBe('done')
    expect(entry?.remoteId).toBeDefined()
    expect(item.attentionReason).toBeUndefined()
    expect(tracker.createdComments).toBe(2)
    expect(tracker.upsertCalls).toBe(upsertsBefore + 1)
    expect(sessions.prompts).toHaveLength(1)
    expect(sessions.createdSessions).toEqual([sessionId])
  })

  it('reuses the question outbox record when the same ask is republished', async () => {
    const { store, tracker, sessions, engine, binding } = setupLane()
    tracker.addIssue(1, ['openspec-explore'])
    await observe(engine, tracker, binding)
    let item = onlyItem(store)
    const sessionId = item.sessionId
    tracker.upsertFailures.push('unknown-after')
    await expect(
      publish(engine, store, sessionId, {
        op: 'ask',
        question: 'Which scope?',
        operationId: 'q1',
      }),
    ).rejects.toMatchObject({ code: 'network' })
    item = onlyItem(store)
    const questionId = `question:${item.workItemId}:q1`
    expect(item.outbox.find((record) => record.id === questionId)?.state).toBe('unknown')
    expect(item.pendingQuestion).toBeUndefined()
    expect(tracker.createdComments).toBe(2)

    const result = await publish(engine, store, sessionId, {
      op: 'ask',
      question: 'Which scope?',
      operationId: 'q1',
    })
    expect(result).toMatchObject({ ok: true, op: 'ask', questionId })
    item = onlyItem(store)
    expect(item.outbox.filter((record) => record.id === questionId)).toHaveLength(1)
    expect(item.outbox.find((record) => record.id === questionId)?.state).toBe('done')
    expect(item.pendingQuestion?.id).toBe(questionId)
    expect(item.pendingQuestion?.commentId).toBeDefined()
    expect(item.state).toBe('waiting-owner')
    expect(item.attentionReason).toBeUndefined()
    expect(tracker.createdComments).toBe(2)
    expect(sessions.prompts).toHaveLength(1)
  })

  it('adopts an unknown question on retry without minting a session', async () => {
    const { store, tracker, sessions, engine, binding } = setupLane()
    tracker.addIssue(1, ['openspec-explore'])
    await observe(engine, tracker, binding)
    let item = onlyItem(store)
    const sessionId = item.sessionId
    const upsertsBefore = tracker.upsertCalls
    tracker.upsertFailures.push('unknown-after')
    await expect(
      publish(engine, store, sessionId, {
        op: 'ask',
        question: 'Owner decision?',
        operationId: 'q2',
      }),
    ).rejects.toMatchObject({ code: 'network' })
    item = onlyItem(store)
    const questionId = `question:${item.workItemId}:q2`
    expect(item.pendingQuestion).toBeUndefined()
    expect(tracker.createdComments).toBe(2)

    await engine.retry(itemKey(binding, 1))
    item = onlyItem(store)
    expect(item.outbox.find((record) => record.id === questionId)?.state).toBe('done')
    expect(item.outbox.find((record) => record.id === questionId)?.remoteId).toBeDefined()
    expect(item.pendingQuestion?.id).toBe(questionId)
    expect(item.state).toBe('waiting-owner')
    expect(item.attentionReason).toBeUndefined()
    expect(tracker.createdComments).toBe(2)
    expect(tracker.upsertCalls).toBe(upsertsBefore + 1)
    expect(sessions.createdSessions).toEqual([sessionId])
    expect(sessions.ensureCalls).toEqual([sessionId])
    expect(sessions.prompts).toHaveLength(1)
  })

  it('recovers a pending question from a completed question outbox after an interrupted publication', async () => {
    const { store, tracker, sessions, engine, binding } = setupLane()
    tracker.addIssue(1, ['openspec-explore'])
    await observe(engine, tracker, binding)
    let item = onlyItem(store)
    const sessionId = item.sessionId
    const questionId = `question:${item.workItemId}:q-crash`
    await publish(engine, store, sessionId, {
      op: 'ask',
      question: 'Which scope?',
      operationId: 'q-crash',
    })
    item = onlyItem(store)
    expect(item.pendingQuestion?.id).toBe(questionId)
    expect(item.state).toBe('waiting-owner')
    await finishTurn(sessions, engine, sessionId)
    expect(onlyItem(store).job).toBeUndefined()

    store.update((draft) => {
      const current = draft.items[itemKey(binding, 1)]
      if (current === undefined) return
      current.pendingQuestion = undefined
      current.state = 'working'
    })
    const restored = new OpenspecIssuesEngine({
      store,
      adapters: new Map([['github', tracker]]),
      bindings: [binding],
      sessions,
      coordinatorId: 'openspec-issues',
    })
    await observe(restored, tracker, binding)
    item = onlyItem(store)
    expect(item.pendingQuestion?.id).toBe(questionId)
    expect(item.pendingQuestion?.commentId).toBeDefined()
    expect(item.state).toBe('waiting-owner')
    expect(tracker.createdComments).toBe(2)
    expect(sessions.prompts).toHaveLength(1)

    const answer = tracker.addComment(1, 'owner', 'Issue scope only')
    await observe(restored, tracker, binding)
    item = onlyItem(store)
    expect(item.pendingQuestion).toBeUndefined()
    expect(item.processedRevisions[answer.id]).toBe(answer.revision)
    expect(item.pending).toBeUndefined()
    expect(item.job?.phase).toBe('explore')
    expect(tracker.createdComments).toBe(2)
    expect(sessions.prompts).toHaveLength(2)

    await observe(restored, tracker, binding)
    item = onlyItem(store)
    expect(item.pendingQuestion).toBeUndefined()
    expect(item.pending).toBeUndefined()
    expect(tracker.createdComments).toBe(2)
    expect(sessions.prompts).toHaveLength(2)
  })

  it('publishes artifacts through the outbox and adopts an unknown upload on retry', async () => {
    const { store, tracker, sessions, engine, binding } = setupLane({ artifacts: true })
    tracker.addIssue(1, ['openspec-explore'])
    await observe(engine, tracker, binding)
    let item = onlyItem(store)
    const sessionId = item.sessionId
    const args = {
      op: 'artifact',
      name: 'analysis.html',
      mediaType: 'text/html',
      contentBase64: Buffer.from('<p>analysis</p>').toString('base64'),
    }
    tracker.artifactFailures.push('unknown-after')
    await expect(publish(engine, store, sessionId, args)).rejects.toMatchObject({
      code: 'network',
    })
    item = onlyItem(store)
    const entry = item.outbox.find((record) => record.kind === 'artifact')
    expect(entry?.state).toBe('unknown')
    expect(entry?.target).toBe('issue:1')
    expect(entry?.generation).toBe(1)
    expect(entry?.payloadDigest).toBeDefined()
    expect(tracker.artifacts.size).toBe(1)
    expect(item.attentionReason).toContain('provider write outcome is unknown')

    const result = await publish(engine, store, sessionId, args)
    expect(result.ok).toBe(true)
    expect(result.op).toBe('artifact')
    expect(typeof result.url).toBe('string')
    item = onlyItem(store)
    const after = item.outbox.find((record) => record.kind === 'artifact')
    expect(item.outbox.filter((record) => record.kind === 'artifact')).toHaveLength(1)
    expect(after?.state).toBe('done')
    expect(after?.remoteId).toBe('artifact-1')
    expect(tracker.artifacts.size).toBe(1)
    expect(tracker.artifactCalls).toBe(2)
    expect(item.attentionReason).toBeUndefined()
    expect(tracker.createdComments).toBe(1)
    expect(sessions.prompts).toHaveLength(1)
  })

  it('parks an unsupported artifact write and keeps the item parked on unresolved retry', async () => {
    const { store, tracker, sessions, engine, binding } = setupLane()
    tracker.addIssue(1, ['openspec-explore'])
    await observe(engine, tracker, binding)
    const item = onlyItem(store)
    const sessionId = item.sessionId
    await expect(
      publish(engine, store, sessionId, {
        op: 'artifact',
        name: 'analysis.md',
        mediaType: 'text/markdown',
        contentBase64: Buffer.from('# Analysis').toString('base64'),
      }),
    ).rejects.toMatchObject({ code: 'unsupported' })
    let updated = onlyItem(store)
    const entry = updated.outbox.find((record) => record.kind === 'artifact')
    expect(entry?.state).toBe('parked')
    expect(updated.attentionReason).toContain('provider write was refused')

    await engine.retry(itemKey(binding, 1))
    updated = onlyItem(store)
    expect(updated.state).toBe('attention')
    expect(updated.attentionReason).toContain('publication outcome is unresolved')
    expect(updated.outbox.find((record) => record.kind === 'artifact')?.state).toBe('parked')
    expect(sessions.prompts).toHaveLength(1)
    expect(sessions.createdSessions).toEqual([item.sessionId])
    expect(sessions.ensureCalls).toEqual([item.sessionId])
  })

  it('adopts an unknown pull request by branch and marker on the next scan', async () => {
    const { store, tracker, sessions, engine, binding } = setupLane()
    tracker.addIssue(1, ['openspec-explore'])
    await observe(engine, tracker, binding)
    let item = onlyItem(store)
    const sessionId = item.sessionId
    await publish(engine, store, sessionId, { op: 'summary', body: 'Explore result' })
    await publish(engine, store, sessionId, { op: 'reportPublished' })
    await finishTurn(sessions, engine, sessionId)
    tracker.addLabel(1, 'openspec-propose')
    await observe(engine, tracker, binding)
    item = onlyItem(store)
    expect(item.phase).toBe('propose')
    expect(item.job?.generation).toBe(2)

    tracker.ensurePullFailures.push('unknown-after')
    await expect(
      publish(engine, store, sessionId, {
        op: 'ensurePr',
        title: 'Plan',
        body: 'plan-only plan',
      }),
    ).rejects.toMatchObject({ code: 'network' })
    item = onlyItem(store)
    const entry = item.outbox.find((record) => record.kind === 'pr')
    expect(entry?.state).toBe('unknown')
    expect(entry?.target).toBe('pr:propose:1')
    expect(entry?.generation).toBe(2)
    expect(entry?.phase).toBe('propose')
    expect(item.prs).toHaveLength(0)
    expect(tracker.createdPulls).toBe(1)

    await observe(engine, tracker, binding)
    item = onlyItem(store)
    expect(item.outbox.find((record) => record.kind === 'pr')?.state).toBe('done')
    expect(item.outbox.find((record) => record.kind === 'pr')?.remoteId).toBeDefined()
    expect(item.prs).toHaveLength(1)
    expect(item.prs[0]?.phase).toBe('propose')
    expect(item.prs[0]?.iteration).toBe(1)
    expect(item.attentionReason).toBeUndefined()
    expect(tracker.createdPulls).toBe(1)
    expect(sessions.prompts).toHaveLength(2)
  })

  it('reapplies an unknown label automatically and completes a later reportPublished', async () => {
    const { store, tracker, engine, binding } = setupLane()
    tracker.addIssue(1, ['openspec-explore'])
    await observe(engine, tracker, binding)
    let item = onlyItem(store)
    const sessionId = item.sessionId
    tracker.addLabel(1, 'openspec-custom')
    tracker.setLabelFailures.push('unknown-after')
    await publish(engine, store, sessionId, { op: 'summary', body: 'Explore summary' })
    await expect(
      publish(engine, store, sessionId, { op: 'reportPublished' }),
    ).rejects.toMatchObject({
      code: 'network',
    })
    item = onlyItem(store)
    const labelId = `label:issue:1:openspec-explore:remove:1`
    expect(item.outbox.find((record) => record.id === labelId)?.state).toBe('unknown')
    expect(item.state).toBe('working')
    expect(item.attentionReason).toContain('provider write outcome is unknown')

    await engine.dispatchPending(binding)
    item = onlyItem(store)
    expect(item.outbox.find((record) => record.id === labelId)?.state).toBe('done')
    expect(item.attentionReason).toBeUndefined()
    expect(item.state).toBe('working')

    await publish(engine, store, sessionId, { op: 'reportPublished' })
    item = onlyItem(store)
    expect(item.state).toBe('review')
    expect(item.outbox.some((record) => record.state !== 'done')).toBe(false)
    expect(tracker.issues.get(1)?.labels).toContain('openspec-explore-review')
    expect(tracker.issues.get(1)?.labels).toContain('openspec-custom')
    expect(tracker.issues.get(1)?.labels).not.toContain('openspec-explore')
  })

  it('retries a definite refusal in place and keeps one outbox record', async () => {
    const { store, tracker, sessions, engine, binding } = setupLane()
    tracker.addIssue(1, ['openspec-explore'])
    await observe(engine, tracker, binding)
    let item = onlyItem(store)
    const sessionId = item.sessionId
    const answerId = `answer:${item.workItemId}:a2`
    tracker.upsertFailures.push('definite')
    await expect(
      publish(engine, store, sessionId, {
        op: 'answer',
        body: 'Retry answer',
        operationId: 'a2',
      }),
    ).rejects.toMatchObject({ code: 'forbidden' })
    item = onlyItem(store)
    expect(item.outbox.find((record) => record.id === answerId)?.state).toBe('parked')
    expect(item.attentionReason).toContain('provider write was refused')
    expect(tracker.createdComments).toBe(1)

    await publish(engine, store, sessionId, {
      op: 'answer',
      body: 'Retry answer',
      operationId: 'a2',
    })
    item = onlyItem(store)
    expect(item.outbox.find((record) => record.id === answerId)?.state).toBe('done')
    expect(item.outbox.filter((record) => record.id === answerId)).toHaveLength(1)
    expect(tracker.createdComments).toBe(2)
    expect(item.attentionReason).toBeUndefined()
    expect(sessions.createdSessions).toEqual([sessionId])
  })

  it('verifies answer comment content before confirming an unknown update', async () => {
    const { store, tracker, engine, binding } = setupLane()
    tracker.addIssue(1, ['openspec-explore'])
    await observe(engine, tracker, binding)
    let item = onlyItem(store)
    const sessionId = item.sessionId
    const answerId = `answer:${item.workItemId}:u1`
    const marker = markerFor(answerId)
    await publish(engine, store, sessionId, {
      op: 'answer',
      body: 'First answer',
      operationId: 'u1',
    })
    expect(tracker.markerComments.get(marker)?.body).toContain('First answer')

    tracker.upsertFailures.push('unknown-before')
    await expect(
      publish(engine, store, sessionId, {
        op: 'answer',
        body: 'Second answer',
        operationId: 'u1',
      }),
    ).rejects.toMatchObject({ code: 'network' })
    item = onlyItem(store)
    expect(item.outbox.find((record) => record.id === answerId)?.state).toBe('unknown')
    const upsertsBefore = tracker.upsertCalls
    await observe(engine, tracker, binding)
    item = onlyItem(store)
    let entry = item.outbox.find((record) => record.id === answerId)
    expect(entry?.state).toBe('parked')
    expect(entry?.reason).toContain('content did not match')
    expect(tracker.markerComments.get(marker)?.body).toContain('First answer')
    expect(tracker.upsertCalls).toBe(upsertsBefore)

    await publish(engine, store, sessionId, {
      op: 'answer',
      body: 'Second answer',
      operationId: 'u1',
    })
    entry = onlyItem(store).outbox.find((record) => record.id === answerId)
    expect(entry?.state).toBe('done')
    expect(tracker.markerComments.get(marker)?.body).toContain('Second answer')
  })

  it('adopts an applied answer comment update after an unknown outcome', async () => {
    const { store, tracker, engine, binding } = setupLane()
    tracker.addIssue(1, ['openspec-explore'])
    await observe(engine, tracker, binding)
    const item = onlyItem(store)
    const sessionId = item.sessionId
    const answerId = `answer:${item.workItemId}:u2`
    const marker = markerFor(answerId)
    await publish(engine, store, sessionId, {
      op: 'answer',
      body: 'First answer',
      operationId: 'u2',
    })
    tracker.upsertFailures.push('unknown-after')
    await expect(
      publish(engine, store, sessionId, {
        op: 'answer',
        body: 'Second answer',
        operationId: 'u2',
      }),
    ).rejects.toMatchObject({ code: 'network' })
    expect(onlyItem(store).outbox.find((record) => record.id === answerId)?.state).toBe('unknown')
    expect(tracker.markerComments.get(marker)?.body).toContain('Second answer')
    const appliedUpserts = tracker.upsertCalls
    await observe(engine, tracker, binding)
    const entry = onlyItem(store).outbox.find((record) => record.id === answerId)
    expect(entry?.state).toBe('done')
    expect(tracker.upsertCalls).toBe(appliedUpserts)
    expect(onlyItem(store).attentionReason).toBeUndefined()
  })

  it('verifies summary comment content before confirming an unknown update', async () => {
    const { store, tracker, engine, binding } = setupLane()
    tracker.addIssue(1, ['openspec-explore'])
    await observe(engine, tracker, binding)
    let item = onlyItem(store)
    const sessionId = item.sessionId
    const summaryId = `summary:${item.workItemId}`
    const marker = markerFor(`item:${item.workItemId}`)
    const initial = tracker.markerComments.get(marker)?.body
    expect(initial).toContain('## OpenSpec:')

    tracker.upsertFailures.push('unknown-before')
    await expect(
      publish(engine, store, sessionId, { op: 'summary', body: 'Revised summary' }),
    ).rejects.toMatchObject({ code: 'network' })
    item = onlyItem(store)
    expect(item.outbox.find((record) => record.id === summaryId)?.state).toBe('unknown')
    const upsertsBefore = tracker.upsertCalls
    await observe(engine, tracker, binding)
    item = onlyItem(store)
    let summary = item.outbox.find((record) => record.id === summaryId)
    expect(summary?.state).toBe('parked')
    expect(summary?.reason).toContain('content did not match')
    expect(tracker.markerComments.get(marker)?.body).toBe(initial)
    expect(tracker.upsertCalls).toBe(upsertsBefore)

    await publish(engine, store, sessionId, { op: 'summary', body: 'Revised summary' })
    summary = onlyItem(store).outbox.find((record) => record.id === summaryId)
    expect(summary?.state).toBe('done')
    expect(tracker.markerComments.get(marker)?.body).toContain('Revised summary')
  })

  it('adopts an applied summary update after an unknown outcome', async () => {
    const { store, tracker, engine, binding } = setupLane()
    tracker.addIssue(1, ['openspec-explore'])
    await observe(engine, tracker, binding)
    const item = onlyItem(store)
    const sessionId = item.sessionId
    const summaryId = `summary:${item.workItemId}`
    const marker = markerFor(`item:${item.workItemId}`)
    tracker.upsertFailures.push('unknown-after')
    await expect(
      publish(engine, store, sessionId, { op: 'summary', body: 'Final summary' }),
    ).rejects.toMatchObject({ code: 'network' })
    expect(onlyItem(store).outbox.find((record) => record.id === summaryId)?.state).toBe('unknown')
    expect(tracker.markerComments.get(marker)?.body).toContain('Final summary')
    const appliedUpserts = tracker.upsertCalls
    await observe(engine, tracker, binding)
    const summary = onlyItem(store).outbox.find((record) => record.id === summaryId)
    expect(summary?.state).toBe('done')
    expect(tracker.upsertCalls).toBe(appliedUpserts)
    expect(onlyItem(store).attentionReason).toBeUndefined()
  })

  it('does not adopt an old marked pull request update from the previous content', async () => {
    const { store, tracker, sessions, engine, binding } = setupLane()
    tracker.addIssue(1, ['openspec-explore'])
    await observe(engine, tracker, binding)
    const sessionId = onlyItem(store).sessionId
    await publish(engine, store, sessionId, { op: 'summary', body: 'Explore result' })
    await publish(engine, store, sessionId, { op: 'reportPublished' })
    await finishTurn(sessions, engine, sessionId)
    tracker.addLabel(1, 'openspec-propose')
    await observe(engine, tracker, binding)
    const item = onlyItem(store)
    const marker = markerFor(`pr:${item.workItemId}:propose:1`)
    const created = await publish(engine, store, sessionId, {
      op: 'ensurePr',
      title: 'Plan',
      body: 'plan body',
    })
    const prNumber = Number(created.number)
    const prRecordId = 'pr:propose:1'
    expect(onlyItem(store).outbox.find((record) => record.id === prRecordId)?.state).toBe('done')
    expect(tracker.pulls.get(prNumber)?.body).toContain(marker)

    tracker.ensurePullFailures.push('unknown-before')
    await expect(
      publish(engine, store, sessionId, {
        op: 'ensurePr',
        title: 'Plan v2',
        body: 'plan body v2',
      }),
    ).rejects.toMatchObject({ code: 'network' })
    expect(onlyItem(store).outbox.find((record) => record.id === prRecordId)?.state).toBe('unknown')
    const ensureBefore = tracker.ensurePullCalls
    await observe(engine, tracker, binding)
    const entry = onlyItem(store).outbox.find((record) => record.id === prRecordId)
    expect(entry?.state).toBe('parked')
    expect(entry?.reason).toContain('content did not match')
    expect(tracker.ensurePullCalls).toBe(ensureBefore)
    expect(tracker.pulls.get(prNumber)?.title).toBe('Plan')
    expect(tracker.pulls.get(prNumber)?.body).toContain('plan body')
  })

  it('adopts a verified applied pull request update after an unknown outcome', async () => {
    const { store, tracker, sessions, engine, binding } = setupLane()
    tracker.addIssue(1, ['openspec-explore'])
    await observe(engine, tracker, binding)
    const sessionId = onlyItem(store).sessionId
    await publish(engine, store, sessionId, { op: 'summary', body: 'Explore result' })
    await publish(engine, store, sessionId, { op: 'reportPublished' })
    await finishTurn(sessions, engine, sessionId)
    tracker.addLabel(1, 'openspec-propose')
    await observe(engine, tracker, binding)
    const created = await publish(engine, store, sessionId, {
      op: 'ensurePr',
      title: 'Plan',
      body: 'plan body',
    })
    const prNumber = Number(created.number)
    const prRecordId = 'pr:propose:1'
    tracker.ensurePullFailures.push('unknown-after')
    await expect(
      publish(engine, store, sessionId, {
        op: 'ensurePr',
        title: 'Plan v3',
        body: 'plan body v3',
      }),
    ).rejects.toMatchObject({ code: 'network' })
    expect(onlyItem(store).outbox.find((record) => record.id === prRecordId)?.state).toBe('unknown')
    expect(tracker.pulls.get(prNumber)?.title).toBe('Plan v3')
    expect(tracker.pulls.get(prNumber)?.body).toContain('plan body v3')
    const appliedEnsure = tracker.ensurePullCalls
    await observe(engine, tracker, binding)
    const entry = onlyItem(store).outbox.find((record) => record.id === prRecordId)
    expect(entry?.state).toBe('done')
    expect(tracker.ensurePullCalls).toBe(appliedEnsure)
    expect(onlyItem(store).attentionReason).toBeUndefined()
  })

  it('recovers an unknown artifact after restart by provider lookup without uploading again', async () => {
    const { store, tracker, sessions, engine, binding } = setupLane({ artifacts: true })
    tracker.addIssue(1, ['openspec-explore'])
    await observe(engine, tracker, binding)
    let item = onlyItem(store)
    const sessionId = item.sessionId
    const args = {
      op: 'artifact',
      name: 'analysis.html',
      mediaType: 'text/html',
      contentBase64: Buffer.from('<p>analysis</p>').toString('base64'),
    }
    tracker.artifactFailures.push('unknown-after')
    await expect(publish(engine, store, sessionId, args)).rejects.toMatchObject({
      code: 'network',
    })
    item = onlyItem(store)
    const entry = item.outbox.find((record) => record.kind === 'artifact')
    expect(entry?.state).toBe('unknown')
    expect(entry?.target).toBe('issue:1')
    expect(entry?.name).toBe('analysis.html')
    expect(entry?.mediaType).toBe('text/html')
    expect(entry?.marker).toBeDefined()
    expect(tracker.artifacts.size).toBe(1)
    const uploads = tracker.artifactCalls
    await finishTurn(sessions, engine, sessionId)
    expect(onlyItem(store).job).toBeUndefined()

    const restored = new OpenspecIssuesEngine({
      store,
      adapters: new Map([['github', tracker]]),
      bindings: [binding],
      sessions,
      coordinatorId: 'openspec-issues',
    })
    await restored.retry(itemKey(binding, 1))
    item = onlyItem(store)
    const adopted = item.outbox.find((record) => record.kind === 'artifact')
    expect(adopted?.state).toBe('done')
    expect(adopted?.remoteId).toBe('artifact-1')
    expect(tracker.findArtifactCalls).toBeGreaterThan(0)
    expect(tracker.artifactCalls).toBe(uploads)
    expect(tracker.artifacts.size).toBe(1)
    expect(item.attentionReason).toBeUndefined()
  })

  it('keeps an unknown artifact parked when provider lookup cannot find it after restart', async () => {
    const { store, tracker, sessions, engine, binding } = setupLane({ artifacts: true })
    tracker.addIssue(1, ['openspec-explore'])
    await observe(engine, tracker, binding)
    let item = onlyItem(store)
    const sessionId = item.sessionId
    tracker.artifactFailures.push('unknown-after')
    await expect(
      publish(engine, store, sessionId, {
        op: 'artifact',
        name: 'analysis.html',
        mediaType: 'text/html',
        contentBase64: Buffer.from('<p>analysis</p>').toString('base64'),
      }),
    ).rejects.toMatchObject({ code: 'network' })
    item = onlyItem(store)
    const entry = item.outbox.find((record) => record.kind === 'artifact')
    expect(entry?.marker).toBeDefined()
    tracker.artifacts.delete(entry?.marker as string)
    const uploads = tracker.artifactCalls
    await finishTurn(sessions, engine, sessionId)

    const restored = new OpenspecIssuesEngine({
      store,
      adapters: new Map([['github', tracker]]),
      bindings: [binding],
      sessions,
      coordinatorId: 'openspec-issues',
    })
    await restored.retry(itemKey(binding, 1))
    item = onlyItem(store)
    const parked = item.outbox.find((record) => record.kind === 'artifact')
    expect(parked?.state).toBe('parked')
    expect(parked?.reason).toContain('artifact was not found')
    expect(tracker.findArtifactCalls).toBeGreaterThan(0)
    expect(tracker.artifactCalls).toBe(uploads)
    expect(item.state).toBe('attention')
    expect(item.attentionReason).toContain('publication outcome is unresolved')
  })

  it('does not reopen earlier answered questions when a later question was answered', async () => {
    const { store, tracker, sessions, engine, binding } = setupLane()
    tracker.addIssue(1, ['openspec-explore'])
    await observe(engine, tracker, binding)
    let item = onlyItem(store)
    const sessionId = item.sessionId
    await publish(engine, store, sessionId, {
      op: 'ask',
      question: 'First question?',
      operationId: 'q-first',
    })
    tracker.addComment(1, 'owner', 'First answer')
    await observe(engine, tracker, binding)
    item = onlyItem(store)
    expect(item.pendingQuestion).toBeUndefined()
    expect(item.answeredQuestionIds).toEqual([`question:${item.workItemId}:q-first`])
    await publish(engine, store, sessionId, {
      op: 'ask',
      question: 'Second question?',
      operationId: 'q-second',
    })
    tracker.addComment(1, 'owner', 'Second answer')
    await observe(engine, tracker, binding)
    await finishTurn(sessions, engine, sessionId)
    item = onlyItem(store)
    expect(item.answeredQuestionIds).toEqual([
      `question:${item.workItemId}:q-first`,
      `question:${item.workItemId}:q-second`,
    ])
    store.update((draft) => {
      const current = draft.items[itemKey(binding, 1)]
      if (current === undefined) return
      current.pendingQuestion = undefined
      current.state = 'working'
    })
    await observe(engine, tracker, binding)
    expect(onlyItem(store).pendingQuestion).toBeUndefined()
  })
})
