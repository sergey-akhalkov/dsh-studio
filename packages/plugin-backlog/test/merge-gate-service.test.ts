import { describe, expect, it } from 'vitest'
import { mergeGateService } from '../src/host/index.ts'

const HEAD = 'a'.repeat(40)
const BASE = 'b'.repeat(40)
const input = {
  workspace: '/change',
  change: 'auth',
  branch: 'automation/impl/auth',
  base: 'origin/main',
}

describe('workflows merge gate adapter', () => {
  it('refuses an absent or partial service', () => {
    expect(mergeGateService(undefined)).toBeUndefined()
    expect(mergeGateService({ authorize: 'not-a-function' })).toBeUndefined()
    expect(mergeGateService({ baseUpdate: () => undefined })).toBeUndefined()
  })

  it('binds both methods and forwards the resolved worktree', async () => {
    const calls: unknown[] = []
    const service = {
      marker: 'bound',
      authorize(payload: typeof input) {
        calls.push({ method: 'authorize', self: this.marker, payload })
        return Promise.resolve({ ok: false as const, reason: 'authorization denied' })
      },
      baseUpdate(payload: typeof input) {
        calls.push({ method: 'baseUpdate', self: this.marker, payload })
        return Promise.resolve({
          ok: true as const,
          head: HEAD,
          transition: 'updated' as const,
        })
      },
    }
    const adapter = mergeGateService(service)
    if (adapter === undefined) throw new Error('compatible merge gate was rejected')
    await expect(adapter.authorize(input)).resolves.toEqual({
      ok: false,
      reason: 'authorization denied',
    })
    await expect(adapter.baseUpdate(input)).resolves.toEqual({
      ok: true,
      head: HEAD,
      transition: 'updated',
    })
    expect(calls).toEqual([
      { method: 'authorize', self: 'bound', payload: input },
      { method: 'baseUpdate', self: 'bound', payload: input },
    ])
  })

  it('fails closed on incompatible authorization responses', async () => {
    for (const response of [
      null,
      [],
      {},
      { ok: 'true' },
      { ok: false },
      { ok: false, reason: '' },
    ]) {
      const adapter = mergeGateService({
        authorize: () => Promise.resolve(response),
        baseUpdate: () => Promise.resolve({ ok: true, head: HEAD, transition: 'no-op' }),
      })
      if (adapter === undefined) throw new Error('compatible merge gate was rejected')
      await expect(adapter.authorize(input), JSON.stringify(response)).rejects.toThrow(
        /authorization response is incompatible/u,
      )
    }
    const allowed = mergeGateService({
      authorize: () => Promise.resolve({ ok: true }),
      baseUpdate: () => Promise.resolve({ ok: true, head: HEAD, transition: 'no-op' }),
    })
    await expect(allowed?.authorize(input)).resolves.toEqual({ ok: true })
  })

  it('fails closed on incompatible base-update responses', async () => {
    const invalid = [
      null,
      [],
      {},
      { ok: 'false', reason: 'no' },
      { ok: true },
      { ok: true, head: 'not-a-commit', transition: 'updated' },
      { ok: true, head: HEAD, transition: 'pushed' },
      { ok: false },
      { ok: false, reason: '' },
      { ok: false, reason: 'conflict', conflict: { baseHead: BASE } },
      { ok: false, reason: 'conflict', conflict: { baseHead: 'x', branchHead: HEAD } },
    ]
    for (const response of invalid) {
      const adapter = mergeGateService({
        authorize: () => Promise.resolve({ ok: true }),
        baseUpdate: () => Promise.resolve(response),
      })
      if (adapter === undefined) throw new Error('compatible merge gate was rejected')
      await expect(adapter.baseUpdate(input), JSON.stringify(response)).rejects.toThrow(
        /base-update response is incompatible/u,
      )
    }
    const conflict = mergeGateService({
      authorize: () => Promise.resolve({ ok: true }),
      baseUpdate: () =>
        Promise.resolve({
          ok: false,
          reason: 'the automatic merge conflicts with the base',
          conflict: { baseHead: BASE, branchHead: HEAD },
        }),
    })
    await expect(conflict?.baseUpdate(input)).resolves.toEqual({
      ok: false,
      reason: 'the automatic merge conflicts with the base',
      conflict: { baseHead: BASE, branchHead: HEAD },
    })
  })
})
