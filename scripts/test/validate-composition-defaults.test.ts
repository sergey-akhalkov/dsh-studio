import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { rootDir } from '../lib/workspace.ts'
import {
  assertGoalComposition,
  assertNoRemovedMcpComposition,
  assertNoRemovedPackages,
  EXPECTED_GOAL_COMPOSITION,
  findPackageManifest,
  rowBlock,
} from '../validate-composition.ts'

const defaults = readFileSync(join(rootDir, 'packages', 'setup', 'defaults.yml'), 'utf8')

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
describe('setup removed MCP composition validation', () => {
  const clean = [
    '- id: dsh-studio-observability',
    "  name: '@dsh-studio/plugin-observability'",
    '  config:',
    '    rows: []',
    '',
  ].join('\n')

  it('accepts a composition with no removed lazy row and no static adapter', () => {
    expect(() => assertNoRemovedMcpComposition(clean, 'fixture')).not.toThrow()
  })

  it('rejects a mounted lazy row or a removed proxy tool mention', () => {
    const lazyRow = [
      '- id: dsh-studio-mcp-lazy',
      "  name: '@dsh-studio/plugin-mcp-lazy'",
      '  disabled: true',
      '',
    ].join('\n')
    expect(() => assertNoRemovedMcpComposition(lazyRow, 'fixture')).toThrow(
      /removed dsh-studio-mcp-lazy row is mounted/u,
    )
    expect(() =>
      assertNoRemovedMcpComposition(
        `${clean}- id: custom\n  config:\n    tool: mcp_tools\n`,
        'fixture',
      ),
    ).toThrow(/composed dump still mentions the removed Lazy MCP plugin/u)
  })

  it('rejects a static adapter or a removed Nuphus row', () => {
    expect(() =>
      assertNoRemovedMcpComposition(
        `${clean}- id: custom-mcp\n  name: '@deepseek-ai/dsh-mcp-client'\n`,
        'fixture',
      ),
    ).toThrow(/mounts a static MCP adapter row/u)
    expect(() =>
      assertNoRemovedMcpComposition(
        `${clean}- id: dsh-studio-nuphus-guidance\n  name: '@dsh-studio/plugin-nuphus-mcp'\n`,
        'fixture',
      ),
    ).toThrow(/removed dsh-studio-nuphus-guidance row is mounted/u)
  })
})

describe('setup installed package absence validation', () => {
  const removedPackages = [
    '@dsh-studio/plugin-nuphus-mcp',
    '@dsh-studio/plugin-mcp-lazy',
    '@modelcontextprotocol/client',
  ]

  function fixture(
    profileManifest: unknown = { name: 'fixture', dependencies: {} },
    setupManifest: unknown = {
      name: '@dsh-studio/setup',
      dependencies: { '@deepseek-ai/dsh-cua-bundle': '0.2.2-rc.2' },
      bundleDependencies: ['@dsh-studio/plugin-ponytail'],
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
      expect(() => assertNoRemovedPackages(profileDir, 'fixture')).not.toThrow()
      expect(findPackageManifest(profileDir, removedPackages[0] as string)).toBeUndefined()
    } finally {
      rmSync(profileDir, { recursive: true, force: true })
    }
  })

  it('rejects the removed package in profile or setup dependencies and bundleDependencies', () => {
    for (const removed of removedPackages) {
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
          expect(
            () => assertNoRemovedPackages(profileDir, 'fixture'),
            `${removed}: ${name}`,
          ).toThrow(/still declares removed package/u)
        } finally {
          rmSync(profileDir, { recursive: true, force: true })
        }
      }
    }
  })

  it('rejects an installed removed package even when both manifests omit it', () => {
    for (const removed of removedPackages) {
      const profileDir = fixture()
      try {
        const installed = join(profileDir, 'node_modules', removed)
        mkdirSync(installed, { recursive: true })
        writeFileSync(join(installed, 'package.json'), JSON.stringify({ name: removed }))
        expect(findPackageManifest(profileDir, removed)).toBe(join(installed, 'package.json'))
        expect(() => assertNoRemovedPackages(profileDir, 'fixture')).toThrow(
          /is installed in the profile/u,
        )
      } finally {
        rmSync(profileDir, { recursive: true, force: true })
      }
    }
  })
})
