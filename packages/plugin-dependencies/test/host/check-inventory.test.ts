import { describe, expect, it } from 'vitest'
import { checkInventory } from '../../src/host/check.ts'
import { INVENTORY } from '../../src/host/inventory.generated.ts'
import type { Inventory, InventoryRow } from '../../src/host/inventory.ts'
import { CheckBudget } from '../../src/host/sources.ts'
import {
  failingFetch,
  fakeFetch,
  inventory,
  presenceEnvironment,
  type Responses,
  row,
} from './fixture.ts'

const NOW = new Date('2026-11-28T12:00:00.000Z')
const TARGET_ROOT = '/checkout/automation'
const RUNNERS = { dsh: '0.2.2-rc.2', node: '24.18.0' }
const GITHUB_RELEASES = 'https://api.github.com/repos/o/r/releases?per_page=100'

const library: InventoryRow = row({
  id: 'library',
  shape: 'release',
  pinned: '1.15.0',
  source: { kind: 'github', repository: 'o/r' },
})

async function check(
  document: Inventory,
  responses: Responses | { readonly __fail: true },
  options: { root?: string; totalMs?: number; perRequestMs?: number } = {},
) {
  const network = '__fail' in responses ? failingFetch() : fakeFetch(responses)
  const budget = new CheckBudget({
    fetcher: network.fetcher,
    totalMs: options.totalMs ?? 5_000,
    perRequestMs: options.perRequestMs ?? 1_000,
    now: () => NOW.getTime(),
  })
  const outcome = await checkInventory({
    root: options.root ?? TARGET_ROOT,
    inventory: document,
    budget,
    runtimes: RUNNERS,
    presence: presenceEnvironment({}),
    now: () => NOW,
  })
  return { outcome, calls: network.calls }
}

function resultFor(outcome: Awaited<ReturnType<typeof checkInventory>>, id: string) {
  const found = outcome.rows.find((row) => row.id === id)
  if (found === undefined) throw new Error(`row ${id} missing`)
  return found
}

describe('shared inventory check', () => {
  it('checks the target checkout inventory, not the installed bundle pins', async () => {
    const installed = INVENTORY.rows.find((entry) => entry.id === 'fflate')
    if (installed === undefined) throw new Error('the installed inventory has no fflate row')
    const pin = installed.pinned
    if (pin === null) throw new Error('the installed inventory has no fflate pin')
    const older = '0.0.1'
    const { outcome } = await check(inventory([{ ...installed, pinned: older }]), {
      'https://registry.npmjs.org/fflate': { versions: { [older]: {}, [pin]: {} } },
    })
    expect(outcome.rows.map((entry) => entry.id)).toEqual(['fflate'])
    expect(resultFor(outcome, 'fflate')).toMatchObject({
      current: older,
      state: 'update',
      target: pin,
    })
  })

  it('fails a checkout without a readable inventory with one remedy', async () => {
    const network = failingFetch()
    const options = {
      root: TARGET_ROOT,
      budget: new CheckBudget({ fetcher: network.fetcher, now: () => NOW.getTime() }),
      runtimes: RUNNERS,
      presence: presenceEnvironment({}),
    }
    await expect(checkInventory({ ...options, inventory: undefined })).rejects.toThrow(
      `The checkout "${TARGET_ROOT}" has no readable packages/plugin-dependencies/dependencies.yml`,
    )
    await expect(checkInventory({ ...options, inventory: inventory([]) })).rejects.toThrow(
      /retry the check\.$/u,
    )
    expect(network.calls).toHaveLength(0)
  })

  it('reports only the rows of one failed source as could not check', async () => {
    const healthy = row({ id: 'healthy', shape: 'release', pinned: '1.0.0' })
    const { outcome } = await check(inventory([library, healthy]), {
      'https://registry.npmjs.org/healthy': { versions: { '1.0.0': {}, '1.1.0': {} } },
    })
    expect(resultFor(outcome, 'library').state).toBe('could-not-check')
    expect(resultFor(outcome, 'healthy')).toMatchObject({ state: 'update', target: '1.1.0' })
    expect(outcome.degraded).toBe(false)
    expect(outcome.complete).toBe(false)
  })

  it('keeps the request and deadline bounds', async () => {
    const never = (): Promise<Response> => new Promise(() => {})
    const { outcome, calls } = await check(
      inventory([library]),
      { [GITHUB_RELEASES]: never },
      { totalMs: 25 },
    )
    const result = resultFor(outcome, 'library')
    expect(result.state).toBe('could-not-check')
    expect(result.releaseAvailable).toBe(false)
    expect(calls).toHaveLength(1)
  })

  it('refuses a redirect without contacting its target', async () => {
    const { outcome, calls } = await check(inventory([library]), {
      [GITHUB_RELEASES]: new Response(null, {
        status: 302,
        headers: { location: 'https://evil.example/releases' },
      }),
    })
    expect(resultFor(outcome, 'library').state).toBe('could-not-check')
    expect(calls.map((call) => call.url)).toEqual([GITHUB_RELEASES])
    expect(calls.some((call) => call.url.includes('evil.example'))).toBe(false)
    expect(calls.every((call) => call.init.redirect === 'manual')).toBe(true)
  })
})
