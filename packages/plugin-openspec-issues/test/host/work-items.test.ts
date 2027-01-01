import { unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { itemKey, OpenspecIssuesEngine, sessionIdFor } from '../../lib/engine.js'
import { markerFor } from '../../lib/provider-contract.js'
import { StateStore } from '../../lib/store.js'
import { finishTurn, observe, onlyItem, setupLane } from './helpers.js'

describe('durable work-item identity and lead session lifecycle', () => {
  it('persists the work item and bot-owned marker before reserving the lead session', async () => {
    const { store, tracker, sessions, engine, binding } = setupLane()
    tracker.addIssue(1, ['openspec-explore'])
    sessions.beforeEnsure = (input) => {
      const item = onlyItem(store)
      const marker = markerFor(`item:${item.workItemId}`)
      expect(item.sessionConfirmed).not.toBe(true)
      expect(item.sessionId).toBe(sessionIdFor('openspec-issues', item.workItemId))
      expect(input.sessionId).toBe(item.sessionId)
      expect(tracker.markerComments.get(marker)?.number).toBe(1)
      expect(tracker.markerComments.get(marker)?.body).toContain(marker)
      expect(item.outbox.find((entry) => entry.id.startsWith('summary:'))?.state).toBe('done')
    }
    await observe(engine, tracker, binding)
    const item = onlyItem(store)
    expect(item.workItemId).not.toBe('')
    expect(item.workItemId).not.toBe(String(item.issueNumber))
    expect(item.sessionConfirmed).toBe(true)
    expect(sessions.createdSessions).toEqual([item.sessionId])
    expect(sessions.ensureCalls).toEqual([item.sessionId])
  })

  it('keeps the same item key and session across repeated scans', async () => {
    const { store, tracker, sessions, engine, binding } = setupLane()
    tracker.addIssue(1, ['openspec-explore'])
    await observe(engine, tracker, binding)
    const first = onlyItem(store)
    await observe(engine, tracker, binding)
    await observe(engine, tracker, binding)
    const item = onlyItem(store)
    expect(Object.keys(store.read().items)).toEqual([itemKey(binding, 1)])
    expect(item.workItemId).toBe(first.workItemId)
    expect(item.sessionId).toBe(first.sessionId)
    expect(sessions.createdSessions).toEqual([first.sessionId])
    expect(sessions.ensureCalls).toHaveLength(1)
    expect(sessions.prompts).toHaveLength(1)
    expect(tracker.createdComments).toBe(1)
  })

  it('recovers the work-item identity from a verified bot marker after local state loss', async () => {
    const { store, tracker, sessions, engine, binding, dir } = setupLane()
    tracker.addIssue(1, ['openspec-explore'])
    const issue = tracker.issues.get(1) as { title: string }
    issue.title = `Issue with ${markerFor('item:forged-title')} in its title`
    await observe(engine, tracker, binding)
    const first = onlyItem(store)
    const marker = markerFor(`item:${first.workItemId}`)
    expect(tracker.markerComments.get(marker)?.body).toContain(marker)
    unlinkSync(store.file)

    const recoveredStore = new StateStore(join(dir, 'state.json'))
    const recovered = new OpenspecIssuesEngine({
      store: recoveredStore,
      adapters: new Map([['github', tracker]]),
      bindings: [binding],
      sessions,
      coordinatorId: 'openspec-issues',
    })
    await recovered.processIssue(binding, await tracker.observeIssue(binding, 1))
    const item = onlyItem(recoveredStore)
    expect(item.workItemId).toBe(first.workItemId)
    expect(item.sessionId).toBe(first.sessionId)
    expect(item.sessionId).toBe(sessionIdFor('openspec-issues', first.workItemId))
    expect(sessions.createdSessions).toEqual([first.sessionId])
    expect(sessions.ensureCalls.filter((id) => id === first.sessionId)).toHaveLength(2)
    expect(tracker.createdComments).toBe(1)
    expect(tracker.issues.get(1)?.labels).toEqual(['openspec-explore'])
    expect(item.outbox.find((entry) => entry.id.startsWith('summary:'))?.state).toBe('done')
  })

  it('ignores a non-bot forged marker comment', async () => {
    const { store, tracker, sessions, engine, binding } = setupLane()
    tracker.addIssue(1, ['openspec-explore'])
    tracker.addComment(1, 'owner', `Not a real marker.\n\n${markerFor('item:forged')}`)
    await observe(engine, tracker, binding)
    const item = onlyItem(store)
    expect(item.workItemId).not.toBe('forged')
    expect(item.sessionId).not.toBe(sessionIdFor('openspec-issues', 'forged'))
    expect(tracker.markerComments.has(markerFor(`item:${item.workItemId}`))).toBe(true)
    expect(sessions.createdSessions).toEqual([item.sessionId])
  })

  it('adopts the reserved session when session creation has an unknown outcome', async () => {
    const { store, tracker, sessions, engine, binding } = setupLane()
    tracker.addIssue(1, ['openspec-explore'])
    sessions.failNextEnsureAfterAdd = true
    await observe(engine, tracker, binding)
    const item = onlyItem(store)
    expect(item.sessionConfirmed).toBe(true)
    expect(item.state).toBe('working')
    expect(item.job?.state).toBe('queued')
    expect(sessions.createdSessions).toHaveLength(1)
    expect(sessions.ensureCalls).toHaveLength(1)
    expect(sessions.prompts).toHaveLength(1)
    expect(sessions.prompts[0]?.sessionId).toBe(item.sessionId)
  })

  it('parks a missing lead session without replacement and resumes after explicit rebind', async () => {
    const { store, tracker, sessions, engine, binding } = setupLane()
    tracker.addIssue(1, ['openspec-explore'])
    await observe(engine, tracker, binding)
    const item = onlyItem(store)
    const original = item.sessionId
    await finishTurn(sessions, engine, original)
    sessions.existing.delete(original)
    tracker.removeLabel(1, 'openspec-explore')
    tracker.addLabel(1, 'openspec-propose')
    await observe(engine, tracker, binding)
    const parked = onlyItem(store)
    expect(parked.state).toBe('attention')
    expect(parked.attentionReason).toContain('bound lead session is missing')
    expect(parked.sessionId).toBe(original)
    expect(sessions.createdSessions).toEqual([original])
    expect(sessions.prompts).toHaveLength(1)
    expect(tracker.issues.get(1)?.labels).toContain('openspec-attention')

    sessions.existing.add('session-rebound')
    await engine.rebind(itemKey(binding, 1), 'session-rebound')
    const rebound = onlyItem(store)
    expect(rebound.sessionId).toBe('session-rebound')
    expect(rebound.sessionHistory).toContain(original)
    expect(rebound.sessionConfirmed).toBe(true)
    expect(rebound.state).toBe('working')
    expect(rebound.attentionReason).toBeUndefined()
    expect(rebound.job?.state).toBe('queued')
    expect(sessions.createdSessions).toEqual([original])
    expect(sessions.ensureCalls).toEqual([original])
    expect(sessions.prompts).toHaveLength(2)
    expect(sessions.prompts.at(-1)?.sessionId).toBe('session-rebound')
  })

  it('serializes concurrent first work into one item, one session and one prompt', async () => {
    const { store, tracker, sessions, engine, binding } = setupLane()
    tracker.addIssue(1, ['openspec-explore'])
    const first = await tracker.observeIssue(binding, 1)
    const second = await tracker.observeIssue(binding, 1)
    await Promise.all([engine.processIssue(binding, first), engine.processIssue(binding, second)])
    expect(Object.keys(store.read().items)).toHaveLength(1)
    expect(sessions.createdSessions).toHaveLength(1)
    expect(sessions.ensureCalls).toHaveLength(1)
    expect(sessions.prompts).toHaveLength(1)
    const item = onlyItem(store)
    expect(item.job?.state).toBe('queued')
    expect(item.pending).toBeUndefined()
  })
})
