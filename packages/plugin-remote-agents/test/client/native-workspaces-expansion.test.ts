import { describe, expect, it } from 'vitest'
import {
  createRemoteExpansionStore,
  parseRemoteExpansion,
  REMOTE_EXPANSION_STORAGE_KEY,
} from '../../src/client/native-workspaces/workspace-expansion.js'

function memoryStorage() {
  const data = new Map<string, string>()
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value)
    },
  }
}

describe('remote workspace expansion persistence', () => {
  it('ignores malformed or non-boolean persisted entries', () => {
    expect(parseRemoteExpansion('{not json')).toEqual({})
    expect(parseRemoteExpansion('[]')).toEqual({})
    expect(parseRemoteExpansion({ 'rw-a': false, 'rw-b': 'no', '': true })).toEqual({
      'rw-a': false,
    })
  })

  it('restores collapsed and expanded remote workspaces after a plugin reload or DSH restart', () => {
    const storage = memoryStorage()
    const first = createRemoteExpansionStore(storage)
    first.set('rw-pc-a-1', false)
    first.set('rw-pc-a-2', true)
    expect(storage.data.get(REMOTE_EXPANSION_STORAGE_KEY)).toBeTruthy()

    const restarted = createRemoteExpansionStore(storage)
    expect(restarted.getSnapshot()).toEqual({
      'rw-pc-a-1': false,
      'rw-pc-a-2': true,
    })
  })

  it('seeds legacy stock view-store state without replacing newer remote choices', () => {
    const storage = memoryStorage()
    const store = createRemoteExpansionStore(storage)
    store.set('rw-pc-a-1', true)
    store.seed({
      'rw-pc-a-1': false,
      'rw-pc-a-2': false,
    })
    expect(store.getSnapshot()).toEqual({
      'rw-pc-a-1': true,
      'rw-pc-a-2': false,
    })
    expect(createRemoteExpansionStore(storage).getSnapshot()).toEqual({
      'rw-pc-a-1': true,
      'rw-pc-a-2': false,
    })
  })
})
