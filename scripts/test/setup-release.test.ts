import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { loadShippedDefinitions } from '../../packages/plugin-workflows/src/host/definitions.ts'
import { verifyEvidence } from '../../packages/plugin-workflows/src/host/evidence.ts'
import { withVerifySettings } from '../../packages/plugin-workflows/src/host/parity.ts'

const repo = join(import.meta.dirname, '..', '..')

interface PatchRow {
  id?: string
  disabled?: boolean
  config?: Record<string, unknown>
}

/**
 * The release-gated setup check: the composed owner defaults carry the
 * retained gates and the retired switches, the built setup tree loads, and
 * both accepted verify profiles resolve against the shipped definition.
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

  it('composes the Release B profile with the native review configuration', async () => {
    const parsed = parse(await loadPatch()) as Array<{ insert?: PatchRow[] }> | PatchRow[]
    const rows = parsed.flatMap((entry) => ('insert' in entry ? (entry.insert ?? []) : []))
    expect(rows.find((row) => row.id === 'dsh-setup-delegation-rules')).toBeUndefined()
    const workflows = await configFor('dsh-studio-workflows')
    expect(workflows.reviewers).toMatchObject({
      codex: {
        provider: 'codex',
        fallback: 'flash',
      },
      flash: {
        provider: 'spawn',
        model: 'deepseek-flash',
        reasoningEffort: 'max',
      },
    })
    expect(
      (workflows.reviewers as Record<string, Record<string, unknown>>).codex,
    ).not.toHaveProperty('agentOptions')
    expect(
      (workflows.reviewers as Record<string, Record<string, unknown>>).codex,
    ).not.toHaveProperty('model')
    const shipped = loadShippedDefinitions()
    const reviewSteps = shipped.flatMap((definition) =>
      definition.steps.filter((step) => step.executor === 'review'),
    )
    expect(reviewSteps.map((step) => step.review?.scope).sort()).toEqual(['task', 'whole', 'whole'])
    expect(reviewSteps.every((step) => step.review?.target === 'codex')).toBe(true)
    const identities = shipped
      .map((definition) => definition.settings.gateIdentity)
      .filter((identity): identity is string => identity !== undefined)
    expect(new Set(identities).size).toBe(identities.length)
  })
  it('composes the surviving gate settings', async () => {
    const goal = await configFor('dsh-studio-goal-continuity')
    expect((goal.checkpoint as Record<string, unknown>).automation).toBe(false)
    const workflows = await configFor('dsh-studio-workflows')
    expect((workflows.verify as Record<string, unknown>).commands).toEqual([])
    expect((workflows.timeouts as Record<string, unknown>).review).toBe(1_800_000)
    expect(workflows.reviewQueue).toMatchObject({ enabled: true, maxAttempts: 3 })
    expect((workflows.reviewQueue as Record<string, unknown>).waitTimeoutMs).toBeUndefined()
    expect((workflows.reviewQueue as Record<string, unknown>).concurrency).toBeUndefined()
    expect(workflows.reviewAutostart).toBe(false)
    expect((workflows.reviewQueue as Record<string, unknown>).maxQueued).toBeUndefined()
    const parsed = parse(await loadPatch()) as Array<{ insert?: PatchRow[] }> | PatchRow[]
    const rows = parsed.flatMap((entry) => ('insert' in entry ? (entry.insert ?? []) : []))
    expect(rows.find((row) => row.id === 'dsh-studio-verification-gate')).toBeUndefined()
  })

  it('enables the target controller and preserves Workflows and checkpoint', async () => {
    const parsed = parse(await loadPatch()) as Array<{ insert?: PatchRow[] } | PatchRow>
    const rows = parsed.flatMap((entry) => ('insert' in entry ? (entry.insert ?? []) : []))
    const overrides = parsed.filter((entry): entry is PatchRow => !('insert' in entry))
    const controller = [...rows, ...overrides].find(
      (row) => row.id === 'dsh-studio-goal-controller',
    )
    expect(controller?.disabled).not.toBe(true)
    expect(await configFor('dsh-studio-goal-controller')).toMatchObject({
      enabled: true,
      verificationTimeoutMs: 60000,
      mountProviders: true,
      evaluator: { provider: 'spawn', preset: 'goal-evaluator' },
      ownerDependencyProbes: [],
    })
    expect([...rows, ...overrides].find((row) => row.id === 'goal-round-driver')?.disabled).toBe(
      true,
    )
    expect(rows.find((row) => row.id === 'preset-goal-evaluator')).toMatchObject({
      config: { id: 'goal-evaluator' },
    })
    const continuity = await configFor('dsh-studio-goal-continuity')
    expect(continuity).toMatchObject({
      enabled: true,
      supervise: false,
      checkpoint: { enabled: true, automation: false },
    })
    const workflows = await configFor('dsh-studio-workflows')
    expect(workflows.checkpointApplicability).toMatchObject({ minToolCalls: 4, requireWrite: true })
    expect(workflows.reviewers).toMatchObject({
      codex: { provider: 'codex', fallback: 'flash' },
      flash: { provider: 'spawn', model: 'deepseek-flash', reasoningEffort: 'max' },
    })
    expect(rows.find((row) => row.id === 'dsh-studio-workflows')?.disabled).not.toBe(true)
  })

  it('loads the built setup tree in a fresh profile', async () => {
    const file = join(
      repo,
      'packages',
      'setup',
      'node_modules',
      '@dsh-studio',
      'plugin-workflows',
      'lib/index.js',
    )
    const module = (await import(pathToFileURL(file).href)) as { apply?: unknown }
    expect(typeof module.apply).toBe('function')
  })

  it('loads both accepted verify profiles against the shipped definition', async () => {
    const verify = loadShippedDefinitions().find((entry) => entry.id === 'verify')
    if (verify === undefined) throw new Error('the shipped verify definition is missing')
    const profiles = [
      { commands: ['pnpm check'], maxBlocks: 8 },
      { commands: ['cargo test --locked'], maxBlocks: 129 },
    ] as const
    for (const profile of profiles) {
      const definition = withVerifySettings(verify, profile)
      expect(definition.settings.maxBlocks).toBe(profile.maxBlocks)
      const context = {
        workspace: '/workspace',
        values: {},
        checkCommands: profile.commands,
        lastWriteAt: 100,
        shellResults: profile.commands.map((command, index) => ({
          callId: `check-${String(index)}`,
          command,
          at: 200,
          exitCode: 0,
          foreground: true,
          ok: true,
        })),
      }
      const check = await verifyEvidence({ kind: 'check', source: 'verify-settings' }, context)
      expect(check.ok).toBe(true)
      const wrong = await verifyEvidence(
        { kind: 'check', source: 'verify-settings' },
        { ...context, shellResults: [] },
      )
      expect(wrong.ok).toBe(false)
    }
  })
})
