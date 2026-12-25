import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'
import { rootDir } from '../lib/workspace.ts'
import {
  assertBaselineGoalComposition,
  assertCodexRouteDefaults,
  assertGoalComposition,
  assertGoalContinuityDefaults,
  assertLazyOptOutComposition,
  assertNoRemovedNuphusPackage,
  assertSerenaComposition,
  assertTargetGoalComposition,
  EXPECTED_GOAL_COMPOSITION,
  findPackageManifest,
  rowBlock,
} from '../validate-composition.ts'

/**
 * The composition validator asserts the shipped goal-continuity defaults on a
 * packed profile; this checks the source defaults independently of `pnpm pack`.
 */

const defaults = readFileSync(join(rootDir, 'packages', 'setup', 'defaults.yml'), 'utf8')
const inventory = parseYaml(
  readFileSync(join(rootDir, 'packages', 'plugin-dependencies', 'dependencies.yml'), 'utf8'),
) as { rows?: Array<{ id?: unknown; pinned?: unknown }> } | null
const serenaPin = inventory?.rows?.find((entry) => entry.id === 'serena-agent')?.pinned
if (typeof serenaPin !== 'string') throw new Error('serena-agent inventory pin is missing')
const row = rowBlock(defaults, 'dsh-studio-goal-continuity')
const codexRow = rowBlock(defaults, 'dsh-studio-codex-subagent')

describe('setup goal-continuity defaults', () => {
  it('ships the reversible policy and the bounded recovery default', () => {
    expect(row).not.toBe('')
    expect(() => assertGoalContinuityDefaults(row, 'defaults.yml')).not.toThrow()
  })

  it('rejects a policy other than reversible', () => {
    const wrong = row.replace('assumptionPolicy: reversible', 'assumptionPolicy: operational')
    expect(wrong).not.toBe(row)
    expect(() => assertGoalContinuityDefaults(wrong, 'defaults.yml')).toThrow(/assumptionPolicy/u)
  })

  it('rejects the 0 immediate-block override as the shipped default', () => {
    const override = row.replace('maxContinuityStops: 3', 'maxContinuityStops: 0')
    expect(override).not.toBe(row)
    expect(() => assertGoalContinuityDefaults(override, 'defaults.yml')).toThrow(
      /maxContinuityStops/u,
    )
  })

  it('rejects a maxContinuityStops outside the recovery block', () => {
    const misplaced = row.replace(/^ {6}maxContinuityStops: 3$/mu, '    maxContinuityStops: 0')
    expect(misplaced).not.toBe(row)
    expect(() => assertGoalContinuityDefaults(misplaced, 'defaults.yml')).toThrow(
      /maxContinuityStops/u,
    )
  })
})

describe('goal execution composition validation modes', () => {
  const controllerRow = [
    '- id: dsh-studio-goal-controller',
    '  config:',
    '    enabled: true',
    '    retryDelaysMs:',
    '      - 5000',
    '      - 15000',
    '    leaseMs: 120000',
    '    reconcileIntervalMs: 30000',
    '    roundCeilingIncrement: 1000',
    '    verificationTimeoutMs: 60000',
    '    mountProviders: true',
    '    evaluator:',
    '      provider: spawn',
    '      preset: goal-evaluator',
    '    ownerDependencyProbes: []',
  ].join('\n')
  const evaluatorRow = [
    '- id: preset-goal-evaluator',
    '  name: "@deepseek-ai/dsh-agent-preset"',
    '  config:',
    '    id: goal-evaluator',
    '    plugins:',
    '      - id: tool-fs',
    '        name: "@deepseek-ai/dsh-tool-fs"',
    '        config:',
    '          read: true',
    '          write: false',
    '          edit: false',
  ].join('\n')
  const workflowsRow = [
    '- id: dsh-studio-workflows',
    '  config:',
    '    checkpointApplicability:',
    '      minToolCalls: 4',
    '    reviewers:',
    '      flash:',
    '        provider: spawn',
    '    reviewAutostart: false',
  ].join('\n')
  const baselineDump = [
    row.replace('supervise: false', 'supervise: true'),
    controllerRow.replace('  config:', '  disabled: true\n  config:'),
    '- id: goal-round-driver',
    workflowsRow,
  ].join('\n')
  const targetDump = [
    row,
    controllerRow,
    '- id: goal-round-driver\n  disabled: true',
    evaluatorRow,
    workflowsRow,
  ].join('\n')

  it('ships the target Goal Controller composition by default', () => {
    expect(EXPECTED_GOAL_COMPOSITION).toBe('target')
    expect(() => assertGoalComposition(targetDump, 'target', 'fixture')).not.toThrow()
    expect(() => assertGoalComposition(baselineDump, 'baseline', 'fixture')).not.toThrow()
    expect(() => assertBaselineGoalComposition(baselineDump, 'fixture')).not.toThrow()
    expect(() => assertGoalComposition(baselineDump, 'target', 'fixture')).toThrow(
      /goal-controller row is disabled/u,
    )
    expect(() => assertGoalComposition(targetDump, 'baseline', 'fixture')).toThrow(
      /goal-controller row is enabled|goal-continuity row lacks "supervise: true"/u,
    )
  })

  it('validates exclusive target ownership while retaining Workflows and checkpoint', () => {
    expect(() => assertGoalComposition(targetDump, 'target', 'fixture')).not.toThrow()
    expect(() => assertTargetGoalComposition(targetDump, 'fixture')).not.toThrow()
    expect(() => assertBaselineGoalComposition(targetDump, 'fixture')).toThrow(
      /goal-controller row is enabled|goal-continuity row lacks "supervise: true"/u,
    )
  })

  it('rejects a target that loses Workflows, checkpoint, or exclusive supervisor control', () => {
    const noWorkflows = targetDump.replace(workflowsRow, '')
    expect(() => assertTargetGoalComposition(noWorkflows, 'fixture')).toThrow(
      /target Workflows row is missing/u,
    )
    const disabledCheckpoint = targetDump.replace(
      '    checkpoint:\n      enabled: true',
      '    checkpoint:\n      enabled: false',
    )
    expect(disabledCheckpoint).not.toBe(targetDump)
    expect(() => assertTargetGoalComposition(disabledCheckpoint, 'fixture')).toThrow(
      /lost the enabled checkpoint/u,
    )
    const legacySupervisor = targetDump.replace('supervise: false', 'supervise: true')
    expect(() => assertTargetGoalComposition(legacySupervisor, 'fixture')).toThrow(
      /must set supervise: false/u,
    )
    const noEvaluator = targetDump.replace(evaluatorRow, '')
    expect(() => assertTargetGoalComposition(noEvaluator, 'fixture')).toThrow(
      /goal-evaluator preset row is missing/u,
    )
  })
})

describe('setup Codex route defaults', () => {
  it('ships the model and reasoning effort used for change delegation', () => {
    expect(codexRow).not.toBe('')
    expect(() => assertCodexRouteDefaults(codexRow, 'defaults.yml')).not.toThrow()
  })

  it('rejects another model or reasoning effort as the shipped default', () => {
    const wrongModel = codexRow.replace('model: gpt-6.3-astra', 'model: gpt-6.2-alt')
    expect(wrongModel).not.toBe(codexRow)
    expect(() => assertCodexRouteDefaults(wrongModel, 'defaults.yml')).toThrow(/model/u)
    const wrongEffort = codexRow.replace('reasoningEffort: xhigh', 'reasoningEffort: high')
    expect(wrongEffort).not.toBe(codexRow)
    expect(() => assertCodexRouteDefaults(wrongEffort, 'defaults.yml')).toThrow(/reasoningEffort/u)
  })
})

describe('setup Serena-only composition validation', () => {
  const clean = [
    '- id: dsh-studio-mcp-lazy',
    "  name: '@dsh-studio/plugin-mcp-lazy'",
    '  config:',
    '    servers:',
    '      - serverName: serena',
    '        transport: stdio',
    '        command: uvx',
    '        args:',
    '          - --from',
    `          - serena-agent==${serenaPin}`,
    '          - serena',
    '          - start-mcp-server',
    '          - --context=vscode',
    '          - --enable-web-dashboard=false',
    '          - --enable-gui-log-window=false',
    '        toolCallTimeoutMs: 120000',
    '- id: dsh-studio-serena-guidance',
    "  name: '@dsh-studio/plugin-serena'",
    '- id: dsh-studio-observability',
    "  name: '@dsh-studio/plugin-observability'",
    '  config:',
    '    rows:',
    '      - id: mcp-lazy',
    '        kind: signal',
    '      - id: serena',
    '        kind: guidance',
    '',
  ].join('\n')

  it('accepts exactly one complete Serena server and enabled guidance', () => {
    expect(() => assertSerenaComposition(clean, 'fixture')).not.toThrow()
  })

  it('rejects a second lazy server or a removed Nuphus signal', () => {
    const extra = clean.replace(
      '        toolCallTimeoutMs: 120000\n- id: dsh-studio-serena-guidance',
      '        toolCallTimeoutMs: 120000\n      - serverName: nuphus-mcp\n        transport: stdio\n        command: nuphus-mcp\n        toolCallTimeoutMs: 120000\n- id: dsh-studio-serena-guidance',
    )
    expect(extra).not.toBe(clean)
    expect(() => assertSerenaComposition(extra, 'fixture')).toThrow(/exactly one lazy MCP server/u)
    expect(() =>
      assertSerenaComposition(
        clean.replace(
          '      - id: serena\n        kind: guidance',
          '      - id: nuphus-mcp\n        kind: guidance',
        ),
        'fixture',
      ),
    ).toThrow(/removed Nuphus identifier/u)
  })

  it('rejects incomplete Serena settings, missing guidance, and static adapters', () => {
    expect(() =>
      assertSerenaComposition(
        clean.replace('toolCallTimeoutMs: 120000', 'toolCallTimeoutMs: 1000'),
        'fixture',
      ),
    ).toThrow(/complete shipped serena object/u)
    expect(() =>
      assertSerenaComposition(
        clean.replace(
          "  name: '@dsh-studio/plugin-serena'",
          "  name: '@deepseek-ai/dsh-mcp-client'",
        ),
        'fixture',
      ),
    ).toThrow(/static MCP adapter/u)
    expect(() =>
      assertSerenaComposition(
        clean.replace(
          "- id: dsh-studio-serena-guidance\n  name: '@dsh-studio/plugin-serena'\n",
          '',
        ),
        'fixture',
      ),
    ).toThrow(/enabled dsh-studio-serena-guidance/u)
  })
})

describe('setup installed package absence validation', () => {
  const removed = '@dsh-studio/plugin-nuphus-mcp'

  function fixture(
    profileManifest: unknown = { name: 'fixture', dependencies: {} },
    setupManifest: unknown = {
      name: '@dsh-studio/setup',
      dependencies: { '@deepseek-ai/dsh-cua-bundle': '0.2.2-rc.2' },
      bundleDependencies: ['@dsh-studio/plugin-serena'],
    },
  ): string {
    const profileDir = mkdtempSync(join(tmpdir(), 'validate-composition-'))
    writeFileSync(join(profileDir, 'package.json'), JSON.stringify(profileManifest))
    const setupDir = join(profileDir, 'node_modules', '@dsh-studio', 'setup')
    mkdirSync(setupDir, { recursive: true })
    writeFileSync(join(setupDir, 'package.json'), JSON.stringify(setupManifest))
    return profileDir
  }

  it('accepts an installed setup and profile without the removed package', () => {
    const profileDir = fixture()
    try {
      expect(() => assertNoRemovedNuphusPackage(profileDir, 'fixture')).not.toThrow()
      expect(findPackageManifest(profileDir, removed)).toBeUndefined()
    } finally {
      rmSync(profileDir, { recursive: true, force: true })
    }
  })

  it('rejects the removed package in profile or setup dependencies and bundleDependencies', () => {
    const cases: Array<[string, unknown, unknown]> = [
      [
        'profile dependencies',
        { name: 'fixture', dependencies: { [removed]: '7.0.0-rc2' } },
        undefined,
      ],
      [
        'profile optionalDependencies',
        { name: 'fixture', optionalDependencies: { [removed]: '7.0.0-rc2' } },
        undefined,
      ],
      [
        'setup dependencies',
        undefined,
        { name: '@dsh-studio/setup', dependencies: { [removed]: '7.0.0-rc2' } },
      ],
      [
        'setup bundleDependencies',
        undefined,
        { name: '@dsh-studio/setup', bundleDependencies: [removed] },
      ],
    ]
    for (const [name, profileManifest, setupManifest] of cases) {
      const profileDir =
        profileManifest === undefined || setupManifest === undefined
          ? fixture(profileManifest ?? { name: 'fixture' }, setupManifest ?? undefined)
          : fixture(profileManifest, setupManifest)
      try {
        expect(() => assertNoRemovedNuphusPackage(profileDir, 'fixture'), name).toThrow(
          /still declares removed package/u,
        )
      } finally {
        rmSync(profileDir, { recursive: true, force: true })
      }
    }
  })

  it('rejects an installed removed package even when both manifests omit it', () => {
    const profileDir = fixture()
    try {
      const installed = join(profileDir, 'node_modules', '@dsh-studio', 'plugin-nuphus-mcp')
      mkdirSync(installed, { recursive: true })
      writeFileSync(join(installed, 'package.json'), JSON.stringify({ name: removed }))
      expect(findPackageManifest(profileDir, removed)).toBe(join(installed, 'package.json'))
      expect(() => assertNoRemovedNuphusPackage(profileDir, 'fixture')).toThrow(
        /is installed in the profile/u,
      )
    } finally {
      rmSync(profileDir, { recursive: true, force: true })
    }
  })
})

describe('setup empty lazy server opt-out validation', () => {
  const optOut = [
    '- id: dsh-studio-mcp-lazy',
    "  name: '@dsh-studio/plugin-mcp-lazy'",
    '  config:',
    '    servers: []',
    '- id: dsh-studio-serena-guidance',
    "  name: '@dsh-studio/plugin-serena'",
    '',
  ].join('\n')

  it('accepts an enabled proxy row with no configured servers', () => {
    expect(() => assertLazyOptOutComposition(optOut, 'fixture')).not.toThrow()
  })

  it('rejects a disabled lazy row because its proxy tools would not register', () => {
    expect(() =>
      assertLazyOptOutComposition(
        optOut.replace(
          '- id: dsh-studio-mcp-lazy\n',
          '- id: dsh-studio-mcp-lazy\n  disabled: true\n',
        ),
        'fixture',
      ),
    ).toThrow(/must stay enabled/u)
  })

  it('rejects a non-empty list and a missing proxy row', () => {
    expect(() =>
      assertLazyOptOutComposition(
        optOut.replace(
          '    servers: []',
          '    servers:\n      - serverName: serena\n        transport: stdio\n        command: uvx',
        ),
        'fixture',
      ),
    ).toThrow(/a server stayed in the lazy list/u)
    expect(() => assertLazyOptOutComposition('', 'fixture')).toThrow(/proxy row was removed/u)
  })
})
