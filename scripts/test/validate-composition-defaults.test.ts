import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'
import { rootDir } from '../lib/workspace.ts'
import {
  assertGoalComposition,
  assertLazyOptOutComposition,
  assertNoRemovedNuphusPackage,
  assertSerenaComposition,
  EXPECTED_GOAL_COMPOSITION,
  findPackageManifest,
  rowBlock,
} from '../validate-composition.ts'

const defaults = readFileSync(join(rootDir, 'packages', 'setup', 'defaults.yml'), 'utf8')
const inventory = parseYaml(
  readFileSync(join(rootDir, 'packages', 'plugin-dependencies', 'dependencies.yml'), 'utf8'),
) as { rows?: Array<{ id?: unknown; pinned?: unknown }> } | null
const serenaPin = inventory?.rows?.find((entry) => entry.id === 'serena-agent')?.pinned
if (typeof serenaPin !== 'string') throw new Error('serena-agent inventory pin is missing')

describe('setup goal-loop composition', () => {
  const loopRow = '- id: dsh-studio-goal-loop\n  config: {}\n'
  const driverRow = '- id: goal-round-driver\n  name: "@deepseek-ai/dsh-goal-round-driver"\n'
  const goalRow = '- id: goal\n  config:\n    defaultMaxGoalRounds: 1000000\n'
  const validatorRow = [
    '- id: preset-goal-validator',
    '  name: "@deepseek-ai/dsh-agent-preset"',
    '  config:',
    '    id: goal-validator',
    '    plugins:',
    '      - id: tool-fs',
    '        name: "@deepseek-ai/dsh-tool-fs"',
    '        config:',
    '          read: true',
    '          write: false',
    '          edit: false',
  ].join('\n')
  const valid = [loopRow, driverRow, goalRow, validatorRow].join('')

  it('ships only the stock driver, the guard, and one read-only validator', () => {
    expect(EXPECTED_GOAL_COMPOSITION).toBe('goal-loop')
    expect(rowBlock(defaults, 'dsh-studio-goal-loop')).not.toBe('')
    expect(rowBlock(defaults, 'goal-round-driver')).toBe('')
    expect(() => assertGoalComposition(valid, 'fixture')).not.toThrow()
  })

  it('rejects a disabled or missing guard, native driver, or validator', () => {
    expect(() => assertGoalComposition(valid.replace(loopRow, ''), 'fixture')).toThrow(
      /goal-loop row is missing/u,
    )
    expect(() =>
      assertGoalComposition(valid.replace('config: {}', 'disabled: true'), 'fixture'),
    ).toThrow(/goal-loop row is disabled/u)
    expect(() => assertGoalComposition(valid.replace(driverRow, ''), 'fixture')).toThrow(
      /native goal-round-driver row is missing/u,
    )
    expect(() =>
      assertGoalComposition(valid.replace(/^ {2}name:.*\n/mu, '  disabled: true\n'), 'fixture'),
    ).toThrow(/native goal-round-driver is disabled/u)
    expect(() => assertGoalComposition(valid.replace(validatorRow, ''), 'fixture')).toThrow(
      /goal-validator preset row is missing/u,
    )
  })

  it('rejects the old supervisor rows and a low default round ceiling', () => {
    expect(() =>
      assertGoalComposition(`${valid}\n- id: dsh-studio-goal-continuity\n`, 'fixture'),
    ).toThrow(/removed dsh-studio-goal-continuity row is mounted/u)
    expect(() => assertGoalComposition(valid.replace('1000000', '256'), 'fixture')).toThrow(
      /defaultMaxGoalRounds/u,
    )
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
