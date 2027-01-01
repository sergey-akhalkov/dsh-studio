import { describe, expect, it } from 'vitest'
import { COMMAND_USAGE, commandHandler } from '../../lib/commands.js'
import { itemKey, OrchestratorError } from '../../lib/engine.js'
import { observe, onlyItem, publish, setupLane } from './helpers.js'

describe('operator commands and sanitized status', () => {
  it('returns read-only status with fixed reason codes and no raw provider or secret text', async () => {
    const lane = setupLane()
    const { tracker, store, engine, binding } = lane
    tracker.addIssue(1, ['openspec-explore'])
    await observe(engine, tracker, binding)
    store.update((draft) => {
      draft.bindings[binding.id] = {
        cursor: 'cursor-1',
        lastScanAt: '2027-01-01T00:00:00.000Z',
        backoffUntil: '2027-01-01T00:05:00.000Z',
        lastError: 'raw provider failure sk-secret-123',
      }
      const item = draft.items[itemKey(binding, 1)]
      if (item !== undefined) {
        item.state = 'attention'
        item.attentionReason = 'token ghp_secret-456 from comment body'
      }
    })
    const triggers: Array<string | undefined> = []
    const handler = commandHandler({
      engine,
      reconciler: { trigger: (bindingId?: string) => triggers.push(bindingId) },
    })
    const output = await handler({ rawInput: 'status' })
    expect(output.kind).toBe('success')
    expect(output.text).not.toContain('sk-secret-123')
    expect(output.text).not.toContain('ghp_secret-456')
    expect(output.text).not.toContain('raw provider failure')
    const status = JSON.parse(output.text) as {
      bindings: Array<{ id: string; cursor: string | null; lastError: string | null }>
      counts: Record<string, number>
      items: Array<{ attentionReason: string | null; state: string }>
    }
    expect(status.bindings[0]).toMatchObject({
      id: binding.id,
      cursor: 'cursor-1',
      lastError: 'scan-failed',
    })
    expect(status.items[0]).toMatchObject({
      attentionReason: 'attention-required',
      state: 'attention',
    })
    expect(status.counts.parked).toBe(1)
    expect(triggers).toEqual([])

    store.update((draft) => {
      const item = draft.items[itemKey(binding, 1)]
      if (item === undefined) return
      item.state = 'working'
      item.attentionReason = 'provider write outcome is unknown; retry reconciles (state: working)'
    })
    const mapped = engine.status() as {
      items: Array<{ attentionReason: string | null }>
    }
    expect(mapped.items[0]?.attentionReason).toBe('publication-unknown')
  })

  it('dispatches human reconcile, retry and rebind commands and hides raw errors', async () => {
    const calls: string[] = []
    const triggers: Array<string | undefined> = []
    const handler = commandHandler({
      engine: {
        status: () => ({ ok: true }),
        retry: async (key: string) => {
          calls.push(`retry:${key}`)
          if (key === 'raw-error') throw new Error('provider leaked sk-secret-999')
          if (key === 'missing')
            throw new OrchestratorError('item-missing', 'work item is not known')
        },
        rebind: async (key: string, sessionId: string) => {
          calls.push(`rebind:${key}:${sessionId}`)
        },
      },
      reconciler: { trigger: (bindingId?: string) => triggers.push(bindingId) },
    })
    expect(await handler({ rawInput: 'reconcile gh' })).toEqual({
      kind: 'success',
      text: 'reconciliation requested',
    })
    expect(await handler({ rawInput: 'reconcile' })).toEqual({
      kind: 'success',
      text: 'reconciliation requested',
    })
    expect(triggers).toEqual(['gh', undefined])

    const retried = await handler({ rawInput: 'retry main:1' })
    expect(retried.text).toBe('retry requested')
    expect(calls).toContain('retry:main:1')
    expect(triggers.at(-1)).toBeUndefined()

    const rebound = await handler({ rawInput: 'rebind main:1 session-2' })
    expect(rebound.text).toBe('work item rebound to the existing session')
    expect(calls).toContain('rebind:main:1:session-2')

    expect((await handler({ rawInput: 'unknown' })).text).toBe(COMMAND_USAGE)
    const hidden = await handler({ rawInput: 'retry raw-error' })
    expect(hidden.text).toBe('operation failed')
    expect(hidden.text).not.toContain('sk-secret-999')
    expect((await handler({ rawInput: 'retry missing' })).text).toBe('work item is not known')
  })

  it('retries an unknown publication without minting a session and rebinds only to existing sessions', async () => {
    const lane = setupLane()
    const { tracker, store, sessions, engine, binding } = lane
    tracker.addIssue(1, ['openspec-explore'])
    await observe(engine, tracker, binding)
    const sessionId = onlyItem(store).sessionId
    await publish(engine, store, sessionId, { op: 'summary', body: 'Explore result' })
    tracker.setLabelFailures.push('unknown-after')
    await expect(
      publish(engine, store, sessionId, { op: 'reportPublished' }),
    ).rejects.toMatchObject({ code: 'network' })
    expect(onlyItem(store).attentionReason).toContain('provider write outcome is unknown')
    const created = sessions.createdSessions.length
    const prompts = sessions.prompts.length
    const triggers: Array<string | undefined> = []
    const handler = commandHandler({
      engine,
      reconciler: { trigger: (bindingId?: string) => triggers.push(bindingId) },
    })
    const retry = await handler({ rawInput: `retry ${itemKey(binding, 1)}` })
    expect(retry.text).toBe('retry requested')
    expect(triggers).toHaveLength(1)
    expect(onlyItem(store).outbox.some((entry) => entry.state === 'unknown')).toBe(false)
    expect(onlyItem(store).attentionReason).toBeUndefined()
    expect(sessions.createdSessions).toHaveLength(created)
    expect(sessions.prompts).toHaveLength(prompts)

    sessions.existing.add('session-new')
    const rebound = await handler({
      rawInput: `rebind ${itemKey(binding, 1)} session-new`,
    })
    expect(rebound.text).toBe('work item rebound to the existing session')
    const item = onlyItem(store)
    expect(item.sessionId).toBe('session-new')
    expect(item.sessionHistory).toContain(sessionId)
    const missing = await handler({
      rawInput: `rebind ${itemKey(binding, 1)} missing-session`,
    })
    expect(missing.text).toBe('the named session does not exist')
    expect(onlyItem(store).sessionId).toBe('session-new')
  })

  it('refuses operator-like operations through the model publication tool', async () => {
    const lane = setupLane()
    const { tracker, store, engine, binding } = lane
    tracker.addIssue(1, ['openspec-explore'])
    await observe(engine, tracker, binding)
    const sessionId = onlyItem(store).sessionId
    const upserts = tracker.upsertCalls
    for (const op of ['status', 'reconcile', 'retry', 'rebind']) {
      await expect(
        publish(engine, store, sessionId, { op, body: 'operator request' }),
      ).rejects.toMatchObject({ code: 'operation-not-allowed' })
    }
    expect(tracker.upsertCalls).toBe(upserts)
  })
})
