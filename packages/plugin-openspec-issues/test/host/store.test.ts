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
      state.bindings.main = {
        cursor: 'c1',
        lastScanAt: '2027-01-01T00:00:00.000Z',
        identity: {
          id: 'main',
          provider: 'github',
          server: 'github.com',
          scope: 'owner/repo',
          nodeId: 'local',
          workspaceId: 'ws-1',
          targetBranch: 'main',
          agentPreset: 'openspec-issues',
        },
        actor: 'bot',
      }
      state.items.main_1 = {
        ...item('id-1'),
        outbox: [{ id: 'op-1', kind: 'comment', state: 'pending', marker: 'm-1' }],
      }
    })
    const reloaded = new StateStore(file).read()
    expect(reloaded.items.main_1?.sessionId).toBe('session-id-1')
    expect(reloaded.items.main_1?.outbox[0]?.marker).toBe('m-1')
    expect(reloaded.bindings.main?.cursor).toBe('c1')
    expect(reloaded.bindings.main?.identity?.workspaceId).toBe('ws-1')
    expect(reloaded.bindings.main?.actor).toBe('bot')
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
      writeFileSync(
        file,
        JSON.stringify({ version: 1, bindings: {}, items: { main_1: invalid } }),
        'utf8',
      )
      expect(() => new StateStore(file).read()).toThrow(/invalid state|state/i)
    }

    const dir = mkdtempSync(join(tmpdir(), 'openspec-issues-store-'))
    const file = join(dir, 'state.json')
    writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        bindings: { main: { accessToken: 'bindings-secret' } },
        items: {},
      }),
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
        state.items.bad = {
          ...item('bad'),
          outbox: [{ id: 'x', kind: 'comment', state: 'bogus' as never, marker: 'm' }],
        }
      }),
    ).toThrow(/invalid state/)
    expect(readFileSync(join(dir, 'update.json'), 'utf8')).toBe(before)
  })

  it('rejects non-string enum values before membership checks', () => {
    const cases: Array<[string, (record: Record<string, unknown>) => void]> = [
      [
        'item state',
        (record) => {
          record.state = ['working']
        },
      ],
      [
        'item phase',
        (record) => {
          record.phase = ['explore']
        },
      ],
      [
        'item intent',
        (record) => {
          record.intent = ['propose']
        },
      ],
      [
        'outbox kind',
        (record) => {
          record.outbox = [{ id: 'op', kind: ['comment'], state: 'pending', marker: 'm' }]
        },
      ],
      [
        'outbox state',
        (record) => {
          record.outbox = [{ id: 'op', kind: 'comment', state: ['pending'], marker: 'm' }]
        },
      ],
      [
        'outbox phase',
        (record) => {
          record.outbox = [
            {
              id: 'op',
              kind: 'comment',
              state: 'pending',
              marker: 'm',
              phase: ['propose'],
            },
          ]
        },
      ],
      [
        'pr state',
        (record) => {
          record.prs = [
            {
              phase: 'apply',
              iteration: 0,
              number: 1,
              url: 'https://example.test/pr/1',
              headBranch: 'head',
              targetBranch: 'main',
              state: ['open'],
            },
          ]
        },
      ],
      [
        'pr phase',
        (record) => {
          record.prs = [
            {
              phase: ['apply'],
              iteration: 0,
              number: 1,
              url: 'https://example.test/pr/1',
              headBranch: 'head',
              targetBranch: 'main',
              state: 'open',
            },
          ]
        },
      ],
      [
        'job state',
        (record) => {
          record.job = {
            id: 'job-1',
            requestId: 'req-1',
            generation: 1,
            phase: 'apply',
            promptDigest: 'digest',
            state: ['pending'],
            createdAt: '2027-01-01T00:00:00.000Z',
          }
        },
      ],
      [
        'job phase',
        (record) => {
          record.job = {
            id: 'job-1',
            requestId: 'req-1',
            generation: 1,
            phase: ['apply'],
            promptDigest: 'digest',
            state: 'pending',
            createdAt: '2027-01-01T00:00:00.000Z',
          }
        },
      ],
      [
        'pending reason',
        (record) => {
          record.pending = {
            key: 'pending-1',
            phase: 'apply',
            generation: 1,
            reason: ['intent'],
          }
        },
      ],
      [
        'pending phase',
        (record) => {
          record.pending = {
            key: 'pending-1',
            phase: ['apply'],
            generation: 1,
            reason: 'intent',
          }
        },
      ],
      [
        'pending question phase',
        (record) => {
          record.pendingQuestion = {
            id: 'question-1',
            phase: ['explore'],
            generation: 1,
            target: 'issue',
            publishedAt: '2027-01-01T00:00:00.000Z',
            consumedAnswers: [],
          }
        },
      ],
    ]
    for (const [, mutate] of cases) {
      const dir = mkdtempSync(join(tmpdir(), 'openspec-issues-store-'))
      const file = join(dir, 'state.json')
      const record: Record<string, unknown> = { ...item('id-1') }
      mutate(record)
      writeFileSync(
        file,
        JSON.stringify({ version: 1, bindings: {}, items: { main_1: record } }),
        'utf8',
      )
      expect(() => new StateStore(file).read()).toThrow(/invalid state/)
    }
  })

  it('never echoes arbitrary long binding or item keys in diagnostics', () => {
    const dir = mkdtempSync(join(tmpdir(), 'openspec-issues-store-'))
    const file = join(dir, 'state.json')
    const marker = `long-state-key-${'k'.repeat(20_000)}`
    const states = [
      { version: 1, bindings: { [marker]: { cursor: 7 } }, items: {} },
      {
        version: 1,
        bindings: {},
        items: { [marker]: { ...item('id-1'), state: 'unknown' } },
      },
    ]
    for (const state of states) {
      writeFileSync(file, JSON.stringify(state), 'utf8')
      let message = ''
      try {
        new StateStore(file).read()
      } catch (error) {
        message = String(error)
      }
      expect(message).toMatch(/invalid state/)
      expect(message).not.toContain(marker)
      expect(message).not.toContain('k'.repeat(64))
      expect(message.length).toBeLessThan(200)
    }
  })
})
