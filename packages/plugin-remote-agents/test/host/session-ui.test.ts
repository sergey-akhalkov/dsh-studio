import { describe, expect, it } from 'vitest'
import { RemoteSessionUiReader } from '../../src/host/session-ui.js'

describe('owning-Host Forge/worktree status reader', () => {
  it('reports unavailable when the target Host has no Forge or worktree service', async () => {
    const reader = new RemoteSessionUiReader({})
    await expect(reader.read('forge', 's1')).resolves.toEqual({ available: false, state: null })
    await expect(reader.read('worktree', 's1')).resolves.toEqual({ available: false, state: null })
    reader.dispose()
  })

  it('reads the real Forge/worktree follow state for a live session without touching local paths', async () => {
    const live = { id: 's1', snapshotEvents: () => [] }
    const forgeState = {
      directory: '/remote/work',
      checkout: { state: 'ready' },
      worktree: { created: null },
    }
    const reader = new RemoteSessionUiReader({
      sessions: { get: (id) => (id === 's1' ? live : undefined) },
      forgePanel: {
        async *follow(session, signal) {
          expect(session).toBe(live)
          yield forgeState
          await new Promise<void>((resolve) => {
            signal.addEventListener('abort', () => resolve(), { once: true })
          })
        },
      },
      worktreeUi: {
        async *follow() {
          yield {
            directory: '/remote/work',
            checkout: { state: 'ready', checkout: { branch: 'main', commit: 'abc1234' } },
            worktree: {
              created: null,
              request: null,
              creation: null,
              failure: null,
              missing: null,
              restoration: null,
              waiting: null,
              editable: true,
            },
          }
        },
      },
    })
    const first = await reader.read('forge', 's1')
    expect(first).toMatchObject({ available: true, state: forgeState })
    await expect(reader.read('worktree', 's1')).resolves.toMatchObject({
      available: true,
      state: { worktree: { created: null } },
    })
    reader.dispose()
  })

  it('resolves a cold session through the Host session controller and revisits it', async () => {
    const session = { id: 'cold-s1', snapshotEvents: () => [] }
    let revisited = false
    const reader = new RemoteSessionUiReader({
      sessionController: {
        resolveAgent: async (id) =>
          id === 'cold-s1' ? { agent: { session } } : { error: 'not found' },
      },
      worktreeUi: {
        async *follow(s) {
          expect(s).toBe(session)
          yield { directory: '/remote/work', worktree: { created: null } }
        },
        async revisit(s) {
          expect(s).toBe(session)
          revisited = true
          return { directory: '/remote/work', worktree: { created: { branch: 'restored' } } }
        },
      },
    })
    const read = await reader.read('worktree', 'cold-s1')
    expect(read).toMatchObject({ available: true, state: { worktree: { created: null } } })
    const revisitedResult = await reader.revisit('worktree', 'cold-s1')
    expect(revisited).toBe(true)
    expect(revisitedResult).toMatchObject({
      available: true,
      state: { worktree: { created: { branch: 'restored' } } },
    })
    reader.dispose()
  })
})
