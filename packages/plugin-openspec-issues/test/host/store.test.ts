import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { emptyState, StateStore, type WorkItemRecord } from '../../lib/store.js'

function item(id: string): WorkItemRecord {
  return {
    workItemId: id,
    bindingId: 'main',
    issueNumber: 1,
    issueUrl: 'https://example.test/issues/1',
    sessionId: `session-${id}`,
    workspaceId: 'ws-1',
    agentPreset: 'openspec-issues',
    phase: 'explore',
    state: 'working',
    generation: 1,
    planIteration: 0,
    processedRevisions: {},
    consumedAnswers: [],
    prs: [],
    outbox: [],
  }
}

describe('openspec issues durable store', () => {
  it('round-trips binding cursors, items and outbox state', () => {
    const dir = mkdtempSync(join(tmpdir(), 'openspec-issues-store-'))
    const file = join(dir, 'state.json')
    const store = new StateStore(file)
    expect(store.read()).toEqual(emptyState())
    store.update((state) => {
      state.bindings.main = { cursor: 'c1', lastScanAt: '2027-01-01T00:00:00.000Z' }
      state.items.main_1 = {
        ...item('id-1'),
        outbox: [{ id: 'op-1', kind: 'comment', state: 'pending', marker: 'm-1' }],
      }
    })
    const reloaded = new StateStore(file).read()
    expect(reloaded.items.main_1?.sessionId).toBe('session-id-1')
    expect(reloaded.items.main_1?.outbox[0]?.marker).toBe('m-1')
    expect(reloaded.bindings.main?.cursor).toBe('c1')
  })

  it('preserves the previous file when atomic replacement fails', () => {
    const dir = mkdtempSync(join(tmpdir(), 'openspec-issues-store-'))
    const file = join(dir, 'state.json')
    const store = new StateStore(file)
    store.update((state) => {
      state.bindings.main = { cursor: 'before' }
    })
    const previous = readFileSync(file, 'utf8')
    const failing = new StateStore(file, {
      renameSync: () => {
        throw new Error('rename failed')
      },
    })
    expect(() =>
      failing.update((state) => {
        state.bindings.main = { cursor: 'after' }
      }),
    ).toThrow(/rename failed/)
    expect(readFileSync(file, 'utf8')).toBe(previous)
  })

  it('fails closed on corrupt or unsupported state without echoing content', () => {
    const dir = mkdtempSync(join(tmpdir(), 'openspec-issues-store-'))
    const file = join(dir, 'state.json')
    writeFileSync(file, '{not json with secret-token-value}', 'utf8')
    expect(() => new StateStore(file).read()).toThrow(/state/i)
    try {
      new StateStore(file).read()
    } catch (error) {
      expect(String(error)).not.toContain('secret-token-value')
    }
    writeFileSync(file, JSON.stringify({ version: 99, bindings: {}, items: {} }), 'utf8')
    expect(() => new StateStore(file).read()).toThrow(/version|schema/i)
  })

  it('serializes updates for one item while allowing independent items', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'openspec-issues-store-'))
    const store = new StateStore(join(dir, 'state.json'))
    const order: string[] = []
    const first = store.withItemLock('item-a', async () => {
      order.push('a1-start')
      await new Promise((resolve) => setTimeout(resolve, 20))
      order.push('a1-end')
    })
    const second = store.withItemLock('item-a', async () => {
      order.push('a2')
    })
    const other = store.withItemLock('item-b', async () => {
      order.push('b')
    })
    await Promise.all([first, second, other])
    expect(order.indexOf('a1-start')).toBeLessThan(order.indexOf('a1-end'))
    expect(order.indexOf('a1-end')).toBeLessThan(order.indexOf('a2'))
    expect(order).toContain('b')
  })

  it('rejects state records carrying forbidden secret or body fields in diagnostics', () => {
    const dir = mkdtempSync(join(tmpdir(), 'openspec-issues-store-'))
    const file = join(dir, 'state.json')
    const base = emptyState()
    writeFileSync(
      file,
      JSON.stringify({
        ...base,
        items: { main_1: { ...item('id-1'), accessToken: 'leaked-value' } },
      }),
      'utf8',
    )
    expect(() => new StateStore(file).read()).toThrow(/state/i)
    try {
      new StateStore(file).read()
    } catch (error) {
      expect(String(error)).not.toContain('leaked-value')
    }
  })

  it('validates item and outbox structure and forbidden fields across the whole state', () => {
    const invalidItems: unknown[] = [
      null,
      { ...item('id-1'), workItemId: '' },
      { ...item('id-1'), sessionId: undefined },
      { ...item('id-1'), outbox: [{ id: 'op', kind: 'comment', state: 'pending' }] },
      { ...item('id-1'), outbox: [{ id: 'op', kind: 'bad', state: 'pending', marker: 'm' }] },
      { ...item('id-1'), state: 'unknown' },
    ]
    for (const invalid of invalidItems) {
      const dir = mkdtempSync(join(tmpdir(), 'openspec-issues-store-'))
      const file = join(dir, 'state.json')
      writeFileSync(file, JSON.stringify({ version: 1, bindings: {}, items: { main_1: invalid } }), 'utf8')
      expect(() => new StateStore(file).read()).toThrow(/invalid state|state/i)
    }

    const dir = mkdtempSync(join(tmpdir(), 'openspec-issues-store-'))
    const file = join(dir, 'state.json')
    writeFileSync(
      file,
      JSON.stringify({ version: 1, bindings: { main: { accessToken: 'bindings-secret' } }, items: {} }),
      'utf8',
    )
    expect(() => new StateStore(file).read()).toThrow(/forbidden|state/i)
    try {
      new StateStore(file).read()
    } catch (error) {
      expect(String(error)).not.toContain('bindings-secret')
    }

    const store = new StateStore(join(dir, 'update.json'))
    store.update((state) => {
      state.bindings.main = { cursor: 'keep' }
    })
    const before = readFileSync(join(dir, 'update.json'), 'utf8')
    expect(() =>
      store.update((state) => {
        state.items.bad = { ...item('bad'), outbox: [{ id: 'x', kind: 'comment', state: 'bogus', marker: 'm' }] }
      }),
    ).toThrow(/invalid state/)
    expect(readFileSync(join(dir, 'update.json'), 'utf8')).toBe(before)
  })
})
