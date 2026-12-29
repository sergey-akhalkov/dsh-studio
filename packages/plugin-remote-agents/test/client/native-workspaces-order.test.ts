import { describe, expect, it } from 'vitest'
import {
  createPresentationOrderStore,
  entriesFromTopLevel,
  memoryOrderStorage,
  movePcByStep,
  movePcTo,
  orderTopLevel,
  PC_ORDER_STORAGE_KEY,
  parsePresentationOrder,
  resolveWorkspaceDragEnd,
} from '../../src/client/native-workspaces/presentation-order.js'

const locals = ['local-a', 'local-b', 'local-c']
const pcs = ['pc-1', 'pc-2']

describe('native Workspaces presentation order', () => {
  it('places remote PCs before local groups by default', () => {
    expect(orderTopLevel(locals, pcs, [])).toEqual([
      { kind: 'pc', nodeId: 'pc-1' },
      { kind: 'pc', nodeId: 'pc-2' },
      { kind: 'local', workspaceId: 'local-a' },
      { kind: 'local', workspaceId: 'local-b' },
      { kind: 'local', workspaceId: 'local-c' },
    ])
  })

  it('represents local-A -> remote-PC -> local-B and survives reload', () => {
    const storage = memoryOrderStorage()
    const store = createPresentationOrderStore(storage)
    store.moveToLocal(locals, pcs, 'pc-1', 'local-a', 'after')
    const sequence = orderTopLevel(locals, pcs, store.entries())
    expect(sequence.map((item) => (item.kind === 'pc' ? item.nodeId : item.workspaceId))).toEqual([
      'pc-2',
      'local-a',
      'pc-1',
      'local-b',
      'local-c',
    ])
    const entry = store.entries().find((group) => group.nodeId === 'pc-1')
    expect(entry).toMatchObject({
      afterWorkspaceId: 'local-a',
      beforeWorkspaceId: 'local-b',
      index: 0,
    })
    const saved = storage.data.get(PC_ORDER_STORAGE_KEY)
    expect(saved).toBeTruthy()
    const reopened = createPresentationOrderStore(storage)
    expect(orderTopLevel(locals, pcs, reopened.entries())).toEqual(sequence)
  })

  it('falls back to the surviving side and then the start gap when local anchors disappear', () => {
    const entries = [
      { nodeId: 'pc-1', afterWorkspaceId: 'local-a', beforeWorkspaceId: 'local-b', index: 0 },
      { nodeId: 'pc-2', afterWorkspaceId: 'gone', beforeWorkspaceId: 'local-c', index: 0 },
    ]
    // local-b deleted: pc-1 keeps the surviving afterWorkspaceId side.
    const withoutB = orderTopLevel(['local-a', 'local-c'], pcs, entries)
    expect(withoutB.map((item) => (item.kind === 'pc' ? item.nodeId : item.workspaceId))).toEqual([
      'local-a',
      'pc-1',
      'pc-2',
      'local-c',
    ])
    // both anchors of pc-1 deleted: start gap fallback.
    const withoutAB = orderTopLevel(['local-c'], ['pc-1'], [entries[0]!])
    expect(withoutAB.map((item) => (item.kind === 'pc' ? item.nodeId : item.workspaceId))).toEqual([
      'pc-1',
      'local-c',
    ])
  })

  it('keeps a reordered local anchor as the PC gap boundary', () => {
    const entries = [
      { nodeId: 'pc-1', afterWorkspaceId: 'local-a', beforeWorkspaceId: 'local-b', index: 0 },
    ]
    // local-a moved to the end while local-b survives; afterWorkspaceId wins.
    const reordered = orderTopLevel(['local-b', 'local-c', 'local-a'], pcs, entries)
    expect(reordered.map((item) => (item.kind === 'pc' ? item.nodeId : item.workspaceId))).toEqual([
      'pc-2',
      'local-b',
      'local-c',
      'local-a',
      'pc-1',
    ])
  })

  it('updates the same model from keyboard steps', () => {
    let entries = entriesFromTopLevel(orderTopLevel(locals, pcs, []), locals)
    // pc-2 (last in the start gap) steps right past local-a into the gap after local-a.
    entries = movePcByStep(entries, locals, pcs, 'pc-2', 1)
    expect(
      orderTopLevel(locals, pcs, entries).map((item) =>
        item.kind === 'pc' ? item.nodeId : item.workspaceId,
      ),
    ).toEqual(['pc-1', 'local-a', 'pc-2', 'local-b', 'local-c'])
    entries = movePcByStep(entries, locals, pcs, 'pc-2', -1)
    expect(entries.find((group) => group.nodeId === 'pc-2')).toMatchObject({ index: 1 })
    expect(entries.find((group) => group.nodeId === 'pc-2')?.afterWorkspaceId).toBeUndefined()
  })

  it('moves PC groups relative to other PCs and refuses cross-boundary Host changes', () => {
    const entries = [
      { nodeId: 'pc-1', afterWorkspaceId: 'local-a', beforeWorkspaceId: 'local-b', index: 0 },
      { nodeId: 'pc-2', afterWorkspaceId: 'local-a', beforeWorkspaceId: 'local-b', index: 1 },
    ]
    const moved = movePcTo(entries, locals, pcs, 'pc-2', {
      kind: 'before',
      item: { kind: 'pc', nodeId: 'pc-1' },
    })
    expect(
      orderTopLevel(locals, pcs, moved).map((item) =>
        item.kind === 'pc' ? item.nodeId : item.workspaceId,
      ),
    ).toEqual(['local-a', 'pc-2', 'pc-1', 'local-b', 'local-c'])
    expect(entriesFromTopLevel(orderTopLevel(locals, pcs, moved), locals)).toEqual(moved)
  })

  it('ignores malformed persisted state', () => {
    expect(parsePresentationOrder('{not json')).toEqual({ version: 1, groups: [] })
    expect(
      parsePresentationOrder({
        groups: [
          { nodeId: '', index: 0 },
          { nodeId: 'x', index: 'bad' },
        ],
      }),
    ).toEqual({
      version: 1,
      groups: [],
    })
    expect(
      parsePresentationOrder({
        groups: [
          { nodeId: 'x', index: 2, afterWorkspaceId: 'local-a' },
          { nodeId: 'x', index: 0 },
        ],
      }),
    ).toEqual({
      version: 1,
      groups: [{ nodeId: 'x', afterWorkspaceId: 'local-a', index: 2 }],
    })
  })

  it('uses the active boundary target on drag end and never falls back to a stale host target', () => {
    expect(
      resolveWorkspaceDragEnd(
        { kind: 'pc', id: 'pc-1', half: 'after' },
        { id: 'local-c', half: 'after' },
      ),
    ).toEqual({
      kind: 'boundary',
      target: { kind: 'pc', id: 'pc-1', half: 'after' },
    })
    expect(
      resolveWorkspaceDragEnd(
        { kind: 'local', id: 'local-b', half: 'before' },
        { id: 'local-c', half: 'after' },
      ),
    ).toEqual({
      kind: 'boundary',
      target: { kind: 'local', id: 'local-b', half: 'before' },
    })
    expect(resolveWorkspaceDragEnd(null, { id: 'local-c', half: 'after' })).toEqual({
      kind: 'host',
      target: { id: 'local-c', half: 'after' },
    })
    expect(resolveWorkspaceDragEnd(null, null)).toEqual({ kind: 'none' })
  })
})
