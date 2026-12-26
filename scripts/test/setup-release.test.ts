import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

const repo = join(import.meta.dirname, '..', '..')

interface PatchRow {
  id?: string
  disabled?: boolean
  config?: Record<string, unknown>
}

/**
 * The release-gated setup check: the composed owner defaults drop the removed
 * Workflows row, keep the goal-loop guard and validator, and the built setup
 * tree loads in a fresh profile.
 */
describe('setup release composition', () => {
  const loadPatch = async () => {
    const text = await readFile(join(repo, 'packages', 'setup', 'cordis.patch.yml'), 'utf8')
    return text
  }

  const configFor = async (id: string): Promise<Record<string, unknown>> => {
    const parsed = parse(await loadPatch()) as Array<{ insert?: PatchRow[] }> | PatchRow[]
    const rows = parsed.flatMap((entry) => ('insert' in entry ? (entry.insert ?? []) : []))
    const overrides = parsed.filter((entry): entry is PatchRow => !('insert' in entry))
    const configured = [...rows, ...overrides].filter((row) => row.id === id)
    const withConfig = configured.filter((row) => row.config !== undefined)
    const last = withConfig.at(-1)
    if (last?.config === undefined) throw new Error(`row "${id}" has no composed config`)
    return last.config
  }

  it('does not compose the removed Workflows or verification-gate rows', async () => {
    const parsed = parse(await loadPatch()) as Array<{ insert?: PatchRow[] }> | PatchRow[]
    const rows = parsed.flatMap((entry) => ('insert' in entry ? (entry.insert ?? []) : []))
    const overrides = parsed.filter((entry): entry is PatchRow => !('insert' in entry))
    expect(rows.find((row) => row.id === 'dsh-setup-delegation-rules')).toBeUndefined()
    expect(rows.find((row) => row.id === 'dsh-studio-workflows')).toBeUndefined()
    expect(overrides.find((row) => row.id === 'dsh-studio-workflows')).toBeUndefined()
    expect(rows.find((row) => row.id === 'dsh-studio-verification-gate')).toBeUndefined()
    expect(rows.find((row) => row.id === 'dsh-studio-live-jobs')).toBeUndefined()
  })

  it('enables the native driver with the goal-loop guard and validator', async () => {
    const parsed = parse(await loadPatch()) as Array<{ insert?: PatchRow[] } | PatchRow>
    const rows = parsed.flatMap((entry) => ('insert' in entry ? (entry.insert ?? []) : []))
    const overrides = parsed.filter((entry): entry is PatchRow => !('insert' in entry))
    const loop = [...rows, ...overrides].find((row) => row.id === 'dsh-studio-goal-loop')
    expect(loop?.disabled).not.toBe(true)
    expect(
      [...rows, ...overrides].find((row) => row.id === 'goal-round-driver')?.disabled,
    ).not.toBe(true)
    expect(await configFor('goal')).toMatchObject({ defaultMaxGoalRounds: 1_000_000 })
    expect(rows.find((row) => row.id === 'preset-goal-validator')).toMatchObject({
      config: { id: 'goal-validator' },
    })
    for (const removed of [
      'dsh-studio-goal-controller',
      'dsh-studio-goal-continuity',
      'preset-goal-evaluator',
      'preset-goal-reviewer',
    ]) {
      expect([...rows, ...overrides].find((row) => row.id === removed)).toBeUndefined()
    }
  })

  it('loads a built setup-vendored plugin in a fresh profile', async () => {
    const file = join(
      repo,
      'packages',
      'setup',
      'node_modules',
      '@dsh-studio',
      'plugin-rtk',
      'lib/index.js',
    )
    const module = (await import(pathToFileURL(file).href)) as { apply?: unknown }
    expect(typeof module.apply).toBe('function')
  })
})
