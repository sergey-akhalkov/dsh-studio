import { describe, expect, it } from 'vitest'
import { runCheck } from '../../src/host/check.ts'
import type { PresenceResult } from '../../src/host/presence.ts'
import { CheckBudget } from '../../src/host/sources.ts'
import { fakeFetch, inventory, presenceEnvironment, row } from './fixture.ts'

const NOW = new Date('2026-11-28T12:00:00.000Z')

const runtimeRow = row({
  id: 'openspec-runtime',
  shape: 'presence',
  source: { kind: 'github', repository: 'Fission-AI/OpenSpec' },
  owner: { document: 'docs/openspec.md' },
  presence: { command: 'openspec', locations: ['managed-runtime'] },
})

async function observe(managedRuntime?: () => Promise<PresenceResult> | PresenceResult): Promise<{
  outcome: Awaited<ReturnType<typeof runCheck>>
  calls: { url: string }[]
}> {
  const network = fakeFetch({})
  const budget = new CheckBudget({ fetcher: network.fetcher, now: () => NOW.getTime() })
  const outcome = await runCheck({
    inventory: inventory([runtimeRow]),
    budget,
    runtimes: { node: '24.22.3' },
    presence: presenceEnvironment({}),
    ...(managedRuntime === undefined ? {} : { managedRuntime }),
    now: () => NOW,
  })
  return { outcome, calls: network.calls }
}

describe('managed OpenSpec runtime observation', () => {
  it('reports a selected managed runtime without PATH lookup or network access', async () => {
    const { outcome, calls } = await observe(() => ({
      state: 'installed',
      path: 'cache/openspec.exe',
      version: '2.4.2',
      source: 'managed',
      detail: 'OpenSpec 2.4.2 is available (plugin-managed private runtime).',
    }))
    expect(calls).toEqual([])
    expect(outcome.complete).toBe(true)
    expect(outcome.rows[0]).toMatchObject({
      state: 'installed',
      current: null,
      target: null,
      latest: null,
      presence: { state: 'installed', version: '2.4.2', source: 'managed' },
    })
    expect(outcome.rows[0]?.detail).toContain('plugin-managed private runtime')
  })

  it('reports a configured external override and keeps its warning separate', async () => {
    const { outcome } = await observe(() => ({
      state: 'installed',
      path: 'tools/openspec.exe',
      version: '2.4.3',
      source: 'external',
      detail:
        'OpenSpec 2.4.3 is available (external executable override). Update warning: refresh failed.',
    }))
    expect(outcome.rows[0]).toMatchObject({
      state: 'installed',
      presence: { state: 'installed', version: '2.4.3', source: 'external' },
    })
    expect(outcome.rows[0]?.detail).toContain('Update warning: refresh failed.')
  })

  it('reports unavailable states as managed runtime guidance, not global npm repair', async () => {
    const { outcome } = await observe(() => ({
      state: 'not-installed',
      detail:
        'The OpenSpec runtime configuration is invalid: missing absolute cacheDir. Fix the runtime configuration and retry.',
    }))
    expect(outcome.complete).toBe(true)
    expect(outcome.rows[0]).toMatchObject({ state: 'needs-attention', current: null })
    expect(outcome.rows[0]?.detail).toContain('missing absolute cacheDir')
    expect(outcome.rows[0]?.detail).not.toContain('npm install')
  })

  it('reports an unobservable runtime as could-not-check', async () => {
    const absent = await observe()
    expect(absent.outcome.complete).toBe(false)
    expect(absent.outcome.rows[0]?.state).toBe('could-not-check')
    const failed = await observe(() => {
      throw new Error('service stopped')
    })
    expect(failed.outcome.rows[0]?.state).toBe('could-not-check')
    expect(failed.outcome.rows[0]?.detail).toContain('service stopped')
  })
})
