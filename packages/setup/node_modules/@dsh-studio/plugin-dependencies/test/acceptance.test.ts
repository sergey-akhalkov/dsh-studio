import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { defaultSelection, explorePrompt, shortCommit } from '../src/client/plan.ts'
import type { WireRow } from '../src/client/wire.ts'
import { runCheck } from '../src/host/check.ts'
import { INVENTORY } from '../src/host/inventory.generated.ts'
import type { Inventory } from '../src/host/inventory.ts'
import { buildWireRows } from '../src/host/routes.ts'
import { CheckBudget } from '../src/host/sources.ts'
import { fakeFetch, presenceEnvironment } from './host/fixture.ts'

interface AcceptanceFixture {
  readonly checkedAt: string
  readonly runtimes: { readonly dsh: string; readonly node: string }
  readonly rowIds: readonly string[]
  /** The replay's frozen baseline: a pin bump must update this fixture too. */
  readonly inventoryPins: Readonly<Record<string, string | null>>
  /** The expected checked-latest prerelease flag for every replayed row. */
  readonly latestPrerelease: Readonly<Record<string, boolean>>
  readonly presence: { readonly files: readonly string[]; readonly denied: readonly string[] }
  readonly promptLines: readonly string[]
  readonly responses: Readonly<Record<string, unknown>>
}

const fixture = JSON.parse(
  readFileSync(new URL('./fixtures/acceptance.json', import.meta.url), 'utf8'),
) as AcceptanceFixture

const inventory: Inventory = {
  ...INVENTORY,
  rows: INVENTORY.rows.filter((row) => fixture.rowIds.includes(row.id)),
}

describe('dated acceptance replay', () => {
  it('replays the injected sources into per-shape states, the count, the selection, and the prompt', async () => {
    for (const [id, pinned] of Object.entries(fixture.inventoryPins)) {
      expect(inventory.rows.find((row) => row.id === id)?.pinned ?? null).toBe(pinned)
    }
    const network = fakeFetch(fixture.responses)
    const budget = new CheckBudget({
      fetcher: network.fetcher,
      now: () => Date.parse(fixture.checkedAt),
    })
    const checkedAt = new Date(fixture.checkedAt)
    const outcome = await runCheck({
      inventory,
      budget,
      runtimes: fixture.runtimes,
      presence: presenceEnvironment({
        files: fixture.presence.files,
        denied: fixture.presence.denied,
      }),
      now: () => checkedAt,
    })
    const rows = buildWireRows(inventory, outcome)
    const byId = new Map(rows.map((row) => [row.id, row]))
    expect(Object.keys(fixture.latestPrerelease).sort()).toEqual([...fixture.rowIds].sort())
    for (const [id, expected] of Object.entries(fixture.latestPrerelease)) {
      expect(byId.get(id)?.latestPrerelease, id).toBe(expected)
    }
    expect(byId.get('openspec-assets')).toMatchObject({
      shape: 'release',
      state: 'update',
      target: '1.17.0',
      latest: '1.17.0',
      latestPrerelease: false,
      usedBy: 'OpenSpec',
      sourceLabel: 'Fission-AI/OpenSpec',
    })
    expect(byId.get('huashu-design')).toMatchObject({
      shape: 'commit',
      state: 'update',
      target: 'cccccccccccccccccccccccccccccccccccccccc',
      latest: 'v2.0.0',
      latestPrerelease: false,
      usedBy: 'huashu-design',
    })
    expect(byId.get('codex-fork')).toMatchObject({
      shape: 'fork',
      state: 'update',
      target: '0.3.0',
      latest: '0.3.0',
      usedBy: 'Codex subagent',
    })
    expect(byId.get('pnpm')).toMatchObject({
      shape: 'release',
      state: 'update',
      target: '11.28.6',
      latest: '11.28.6',
      usedBy: 'Workspace',
    })
    expect(byId.get('serena-agent')).toMatchObject({
      shape: 'release',
      state: 'decision',
      target: null,
      latest: '2.0.0',
      usedBy: 'Serena MCP',
    })
    expect(byId.get('node')).toMatchObject({
      shape: 'range',
      state: 'current',
      current: '24.18.0',
      latest: '25.0.0',
    })
    expect(byId.get('hindsight-embed')).toMatchObject({
      shape: 'release',
      state: 'current',
      latest: '1.1.0',
      presence: { state: 'installed' },
      usedBy: 'Hindsight',
    })
    expect(byId.get('uv')).toMatchObject({
      shape: 'presence',
      state: 'installed',
      presence: { state: 'installed' },
      usedBy: 'Hindsight',
    })
    const hindsight = inventory.rows.find((entry) => entry.id === 'hindsight-embed')
    expect(hindsight?.update.command).toContain('$ToolVersion')
    expect(hindsight?.update.command).toContain('$ApiVersion')
    expect(hindsight?.owner.field).toContain('$ApiVersion')

    const selection = defaultSelection(rows)
    expect([...selection].sort()).toEqual([
      'codex-fork',
      'huashu-design',
      'openspec-assets',
      'pnpm',
    ])
    // Range and presence rows live in the Environment, never in the selection.
    expect(selection.has('node')).toBe(false)
    expect(selection.has('uv')).toBe(false)

    const prompt = explorePrompt(rows, selection)
    expect(prompt.count).toBe(4)
    expect(prompt.text.split('\n').slice(1, 5)).toEqual(fixture.promptLines)
    expect(prompt.text).toContain('— used by OpenSpec')
    expect(prompt.text).toContain('— used by Workspace')
    expect(prompt.text.endsWith('do not edit files or create a change yet.')).toBe(true)
    expect(network.calls).toHaveLength(9)
  })

  it('names the codex-fork bundled pin in the Codex CLI recipe', () => {
    const codex = INVENTORY.rows.find((row) => row.id === 'openai-codex')
    const steps = codex?.update.followUp.join('\n') ?? ''
    expect(steps).toContain('codex-fork')
    expect(steps).toContain('`@openai/codex`')
    expect(steps).toContain('{target}')
  })

  it('builds the prompt for the CLI row on its own', () => {
    const cli = INVENTORY.rows.find((row) => row.id === 'openspec-cli')
    if (cli === undefined) throw new Error('openspec-cli row missing')
    const row: WireRow = {
      id: cli.id,
      name: cli.name,
      usedBy: cli.usedBy,
      sourceLabel: '@fission-ai/openspec',
      group: cli.group,
      shape: cli.shape,
      state: 'update',
      current: '1.15.0',
      target: '1.17.0',
      latest: '1.17.0',
      latestPrerelease: false,
      detail: 'Update.',
      releaseAvailable: true,
      releaseUrl: null,
      presence: null,
      range: cli.range ?? null,
      owner: cli.owner,
      update: cli.update,
      risk: cli.risk,
    }
    const prompt = explorePrompt([row], new Set(['openspec-cli']))
    expect(prompt.text).toContain('- OpenSpec CLI 1.15.0 -> 1.17.0 — used by OpenSpec')
    expect(prompt.text).not.toContain('Set the `openspec-assets` entry')
    // The inventory row still owns the executable follow-ups the row detail shows.
    expect(cli.update.followUp.join('\n')).toContain('Set the `openspec-assets` entry')
    expect(cli.update.followUp.join('\n')).toContain('pnpm openspec:update --version {target}')
    expect(cli.update.followUp.join('\n')).toContain('prerequisiteCoverage')
  })

  it('uses the short commit form in the prompt', () => {
    expect(shortCommit('cccccccccccccccccccccccccccccccccccccccc')).toBe('ccccccc')
  })
})
