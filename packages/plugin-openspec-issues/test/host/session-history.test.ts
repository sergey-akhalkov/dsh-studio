import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { itemKey, OpenspecIssuesEngine } from '../../lib/engine.js'
import { HostSessionDriver } from '../../lib/host-sessions.js'
import { StateStore } from '../../lib/store.js'
import { FakeTracker } from '../support/fake.js'
import { makeBinding, observe, onlyItem } from './helpers.js'

function setupHostSessions(options: { readonly readSession: () => Promise<{ events: [] }> }): {
  readonly engine: OpenspecIssuesEngine
  readonly store: StateStore
  readonly tracker: FakeTracker
  readonly binding: ReturnType<typeof makeBinding>
  readonly driver: HostSessionDriver
  readonly prompts: () => number
} {
  const binding = makeBinding('github')
  const store = new StateStore(join(mkdtempSync(join(tmpdir(), 'openspec-history-')), 'state.json'))
  const tracker = new FakeTracker('github')
  let prompts = 0
  const driver = new HostSessionDriver((name) => {
    if (name === 'sessionController') {
      return {
        create: async (request: { readonly sessionId: string }) => ({
          sessionId: request.sessionId,
        }),
        prompt: async () => {
          prompts += 1
          return { accepted: true }
        },
      }
    }
    if (name === 'sessionQuery') return { readSession: options.readSession }
    return undefined
  })
  const engine = new OpenspecIssuesEngine({
    store,
    adapters: new Map([['github', tracker]]),
    bindings: [binding],
    sessions: driver,
    coordinatorId: 'openspec-issues',
  })
  return { engine, store, tracker, binding, driver, prompts: () => prompts }
}

describe('session history availability', () => {
  it('does not retry an accepted prompt that is not yet present in proven-empty history', async () => {
    const { engine, store, tracker, binding, driver, prompts } = setupHostSessions({
      readSession: async () => ({ events: [] }),
    })
    tracker.addIssue(1, ['openspec-explore'])
    await observe(engine, tracker, binding)
    expect(prompts()).toBe(1)
    expect(onlyItem(store).job?.state).toBe('queued')
    expect(onlyItem(store).state).toBe('working')
    expect(await driver.events('session-1', 0)).toEqual([])

    await engine.syncActiveSessions()
    expect(prompts()).toBe(1)
    expect(onlyItem(store).job?.state).toBe('queued')
    expect(onlyItem(store).state).toBe('working')

    await engine.retry(itemKey(binding, 1))
    expect(prompts()).toBe(1)
    expect(onlyItem(store).job?.state).toBe('queued')
  })

  it('parks on unavailable history and refuses to redeliver an unknown prompt from it', async () => {
    let reachable = false
    const { engine, store, tracker, binding, driver, prompts } = setupHostSessions({
      readSession: async () => {
        if (!reachable) throw new Error('history store is down')
        return { events: [] }
      },
    })
    tracker.addIssue(1, ['openspec-explore'])
    await observe(engine, tracker, binding)
    const sessionId = onlyItem(store).sessionId
    const requestId = onlyItem(store).job?.requestId
    expect(prompts()).toBe(1)
    expect(onlyItem(store).job?.state).toBe('queued')
    await expect(driver.events(sessionId, 0)).rejects.toThrow(/history is unavailable/u)

    await engine.syncActiveSessions()
    let item = onlyItem(store)
    expect(prompts()).toBe(1)
    expect(item.state).toBe('attention')
    expect(item.attentionReason).toContain('session history is unavailable')
    expect(item.job?.state).toBe('queued')
    expect(item.job?.requestId).toBe(requestId)

    store.update((draft) => {
      const entry = draft.items[itemKey(binding, 1)]
      if (entry?.job !== undefined) {
        entry.job.state = 'dispatching'
        entry.job.prompt = 'work'
      }
      if (entry !== undefined) {
        entry.state = 'working'
        entry.attentionReason = undefined
      }
    })
    await engine.retry(itemKey(binding, 1))
    item = onlyItem(store)
    expect(prompts()).toBe(1)
    expect(item.state).toBe('attention')
    expect(item.attentionReason).toContain('session history is unavailable')
    expect(item.job?.state).toBe('unknown')
    expect(item.job?.requestId).toBe(requestId)

    reachable = true
    expect(await driver.events(sessionId, 0)).toEqual([])
  })
})
