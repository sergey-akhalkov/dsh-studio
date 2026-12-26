import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { stringify as stringifyYaml } from 'yaml'
import {
  checkBundleSelection,
  checkOwnerDependenciesPreserved,
  checkOwnerRowsPreserved,
  checkSetupDefaults,
  checkSetupRows,
  copyRetainedArchives,
  dumpEntryBlock,
  legacyBundles,
  patchExplicitConfig,
  patchExplicitDisabled,
  patchRowIds,
  RETIRED_OWNER_ROWS,
  readBundles,
  retainedArchivePaths,
  retiredOwnerRowsForProfile,
  retiredOwnerRowsNotice,
} from '../lib/dogfood.ts'
import { parseDefaults } from '../lib/generate.ts'
import { rootDir } from '../lib/workspace.ts'

function profileSnapshot(directory: string): Record<string, string> {
  return Object.fromEntries(
    readdirSync(directory)
      .sort()
      .map((name) => [name, readFileSync(join(directory, name)).toString('hex')]),
  )
}

const DUMP = `# == @deepseek-ai/dsh-base
- id: ui-theme
  name: '@deepseek-ai/dsh-client-ui-theme'
  config:
    preference: dark
- id: ui-chat
  name: '@deepseek-ai/dsh-client-ui-chat'
  config:
    transcriptView: compact
    performanceUsage: compact
- id: llm-deepseek
  name: '@deepseek-ai/dsh-llm-deepseek-api-key'
  config:
    models:
      - id: deepseek-flash
        name: DeepSeek-V4.1-Flash
`

describe('dogfood installer arguments', () => {
  it('passes -NoHindsight to the installer', () => {
    const source = readFileSync(join(rootDir, 'scripts/dogfood.ts'), 'utf8')
    const start = source.indexOf('const installerArgs = [')
    expect(start).toBeGreaterThan(-1)
    const end = source.indexOf(']', start)
    expect(source.slice(start, end)).toContain("'-NoHindsight'")
  })
})

describe.skipIf(process.platform !== 'win32')('dogfood legacy refusal', () => {
  it('refuses a throwaway legacy profile before invoking the CLI', () => {
    const home = mkdtempSync(join(tmpdir(), 'dogfood-legacy-'))
    try {
      const profile = join(home, 'profiles', 'legacy-copy')
      mkdirSync(profile, { recursive: true })
      writeFileSync(
        join(profile, 'package.json'),
        `${JSON.stringify(
          {
            dependencies: {
              '@dsh-setup/setup': 'stub',
              '@dsh-setup/plugin-ponytail': 'stub',
            },
            dsh: {
              profile: {
                bundles: ['@dsh-setup/setup', '@dsh-setup/plugin-ponytail'],
              },
            },
          },
          null,
          2,
        )}\n`,
      )
      writeFileSync(
        join(profile, 'cordis.patch.yml'),
        '- id: owner-row\n  config:\n    keep: true\n',
      )
      const before = profileSnapshot(profile)
      const marker = join(home, 'cli-invoked.txt')
      const stub = join(home, 'dsh-stub.cmd')
      writeFileSync(stub, `@echo invoked> "${marker}"\r\n@exit /b 0\r\n`)
      const result = spawnSync(process.execPath, [join(rootDir, 'scripts', 'dogfood.ts')], {
        cwd: rootDir,
        env: {
          ...process.env,
          DSH_HOME: home,
          DSH_PROFILE: 'legacy-copy',
          DSH_CLI: stub,
        },
        encoding: 'utf8',
        timeout: 120_000,
      })
      const output = `${result.stdout}\n${result.stderr}`
      expect(result.status).toBe(1)
      expect(output).toContain('@dsh-setup/setup')
      expect(output).toContain('@dsh-setup/plugin-ponytail')
      expect(output).toContain('Rehearse the copy-only migration in docs/install.md')
      expect(output).toContain('left unchanged')
      expect(existsSync(marker)).toBe(false)
      expect(profileSnapshot(profile)).toEqual(before)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  }, 120_000)
})

describe('patchRowIds', () => {
  it('reads only top-level row targets', () => {
    const patch = [
      '- id: ui-theme',
      '  config:',
      '    preference: dark',
      '- id: llm-deepseek',
      '  config:',
      '    models:',
      '      - id: deepseek-flash',
    ].join('\n')
    expect(patchRowIds(patch)).toEqual(['ui-theme', 'llm-deepseek'])
  })

  it('accepts quoted ids and removes duplicates', () => {
    const patch = ["- id: 'ui-theme'", '- id: "ui-chat"', "- id: 'ui-theme'"].join('\n')
    expect(patchRowIds(patch)).toEqual(['ui-theme', 'ui-chat'])
  })

  it('ignores a line that only looks like a row target', () => {
    expect(patchRowIds('  - id: ui-theme\n- insert:\n    - id: nested\n')).toEqual([])
  })

  it('reads a top-level target with an inline comment, flow style, or a reordered id', () => {
    expect(patchRowIds('- id: commented # keep memory off\n  disabled: true\n')).toEqual([
      'commented',
    ])
    expect(patchRowIds('[{ id: flow, disabled: true }]')).toEqual(['flow'])
    expect(patchRowIds('- disabled: true\n  id: reordered\n')).toEqual(['reordered'])
  })
})

describe('dumpEntryBlock', () => {
  it('captures the row config and stops at the next entry or layer comment', () => {
    expect(dumpEntryBlock(DUMP, 'ui-chat')).toBe(
      [
        '- id: ui-chat',
        "  name: '@deepseek-ai/dsh-client-ui-chat'",
        '  config:',
        '    transcriptView: compact',
        '    performanceUsage: compact',
      ].join('\n'),
    )
  })

  it('does not match a nested id inside another row', () => {
    expect(dumpEntryBlock(DUMP, 'deepseek-flash')).toBeUndefined()
  })

  it('returns undefined for a missing row', () => {
    expect(dumpEntryBlock(DUMP, 'agent-default-model')).toBeUndefined()
  })
})

describe('checkOwnerRowsPreserved', () => {
  it('accepts identical owner rows', () => {
    expect(checkOwnerRowsPreserved(['ui-theme', 'ui-chat'], DUMP, DUMP)).toEqual([])
  })

  it('reports a changed owner row', () => {
    const installed = DUMP.replace('preference: dark', 'preference: light')
    expect(checkOwnerRowsPreserved(['ui-theme'], DUMP, installed)).toEqual([
      'owner row "ui-theme" changed after installation',
    ])
  })

  it('reports a disappeared owner row', () => {
    const installed = DUMP.replace(
      /# == @deepseek-ai\/dsh-base\n- id: ui-theme[\s\S]*?(?=- id:)/,
      '',
    )
    expect(checkOwnerRowsPreserved(['ui-theme'], DUMP, installed)).toContain(
      'owner row "ui-theme" disappeared after installation',
    )
  })

  it('requires only presence when the baseline did not compose the row', () => {
    const baseline = DUMP.replace(
      /# == @deepseek-ai\/dsh-base\n- id: ui-theme[\s\S]*?(?=- id:)/,
      '',
    )
    expect(checkOwnerRowsPreserved(['ui-theme'], baseline, DUMP)).toEqual([])
    expect(checkOwnerRowsPreserved(['ui-theme'], baseline, baseline)).toEqual([
      'owner row "ui-theme" is missing from both dumps',
    ])
  })

  it('allows a setup-added disable when the owner did not set it', () => {
    const before =
      "- id: dsh-setup-adapter\n  name: '@deepseek-ai/dsh-mcp-client'\n  config:\n    serverName: other\n"
    const after =
      "- id: dsh-setup-adapter\n  name: '@deepseek-ai/dsh-mcp-client'\n  disabled: true\n  config:\n    serverName: other\n"
    expect(checkOwnerRowsPreserved(['dsh-setup-adapter'], before, after)).toEqual([])
    expect(
      checkOwnerRowsPreserved(['dsh-setup-adapter'], before, after, new Set(['dsh-setup-adapter'])),
    ).toContain('owner row "dsh-setup-adapter" changed after installation')
    expect(
      checkOwnerRowsPreserved(
        ['dsh-setup-adapter'],
        before,
        after.replace('serverName: other', 'serverName: different'),
      ),
    ).toContain('owner row "dsh-setup-adapter" changed after installation')
  })
})

describe('checkOwnerRowsPreserved owner-only disabled rows', () => {
  const lazyBefore = [
    '- id: dsh-studio-mcp-lazy',
    "  name: '@dsh-studio/plugin-mcp-lazy'",
    '  disabled: true',
    '  config:',
    '    servers:',
    '      - serverName: nuphus-mcp',
  ].join('\n')
  const lazyAfter = lazyBefore.replace('serverName: nuphus-mcp', 'serverName: demo-mcp')
  const observabilityBefore = [
    '- id: dsh-studio-observability',
    "  name: '@dsh-studio/plugin-observability'",
    '  disabled: false',
    '  config:',
    '    rows:',
    '      - id: nuphus-mcp',
  ].join('\n')
  const observabilityAfter = observabilityBefore.replace('- id: nuphus-mcp', '- id: demo-mcp')
  const cases = [
    { row: 'dsh-studio-mcp-lazy', before: lazyBefore, after: lazyAfter },
    {
      row: 'dsh-studio-observability',
      before: observabilityBefore,
      after: observabilityAfter,
    },
  ]

  it('preserves the owner flag while allowing changed inherited config', () => {
    for (const { row, before, after } of cases) {
      expect(
        checkOwnerRowsPreserved([row], before, after, new Set([row]), new Set(), new Set()),
      ).toEqual([])
    }
  })

  it('reports a changed owner disabled flag', () => {
    expect(
      checkOwnerRowsPreserved(
        ['dsh-studio-mcp-lazy'],
        lazyBefore,
        lazyAfter.replace('disabled: true', 'disabled: false'),
        new Set(['dsh-studio-mcp-lazy']),
        new Set(),
        new Set(),
      ),
    ).toEqual(['owner row "dsh-studio-mcp-lazy" changed after installation'])
    expect(
      checkOwnerRowsPreserved(
        ['dsh-studio-observability'],
        observabilityBefore,
        observabilityAfter.replace('disabled: false', 'disabled: true'),
        new Set(['dsh-studio-observability']),
        new Set(),
        new Set(),
      ),
    ).toEqual(['owner row "dsh-studio-observability" changed after installation'])
  })

  it('compares an explicitly owner-set config strictly', () => {
    for (const { row, before, after } of cases) {
      expect(
        checkOwnerRowsPreserved([row], before, after, new Set([row]), new Set(), new Set([row])),
      ).toEqual([`owner row "${row}" changed after installation`])
    }
  })
})

describe('checkOwnerRowsPreserved retired owner rows', () => {
  const nuphusRow =
    "- id: dsh-setup-nuphus-mcp\n  name: '@deepseek-ai/dsh-mcp-client'\n  config:\n    serverName: nuphus-mcp\n"
  const legacyGuidanceRow =
    "- id: dsh-setup-nuphus-guidance\n  name: '@dsh-studio/plugin-nuphus-mcp'\n  config:\n    alwaysOn: true\n"
  const currentGuidanceRow =
    "- id: dsh-studio-nuphus-guidance\n  name: '@dsh-studio/plugin-nuphus-mcp'\n  disabled: false\n"

  it('allows a retired adapter row to disappear after installation', () => {
    expect(
      checkOwnerRowsPreserved(
        ['dsh-setup-nuphus-mcp'],
        nuphusRow,
        '',
        undefined,
        RETIRED_OWNER_ROWS,
      ),
    ).toEqual([])
  })

  it('allows a retired adapter row that is absent from both dumps', () => {
    expect(
      checkOwnerRowsPreserved(['dsh-setup-nuphus-mcp'], '', '', undefined, RETIRED_OWNER_ROWS),
    ).toEqual([])
  })

  it('still reports a changed retired row that survives', () => {
    expect(
      checkOwnerRowsPreserved(
        ['dsh-setup-nuphus-mcp'],
        nuphusRow,
        nuphusRow.replace('serverName: nuphus-mcp', 'serverName: other'),
        undefined,
        RETIRED_OWNER_ROWS,
      ),
    ).toEqual(['owner row "dsh-setup-nuphus-mcp" changed after installation'])
  })

  it('accepts both retired guidance overrides when they disappear or stay absent', () => {
    const ids = ['dsh-setup-nuphus-guidance', 'dsh-studio-nuphus-guidance']
    expect(
      checkOwnerRowsPreserved(
        ids,
        `${legacyGuidanceRow}${currentGuidanceRow}`,
        '',
        new Set(),
        RETIRED_OWNER_ROWS,
      ),
    ).toEqual([])
    expect(checkOwnerRowsPreserved(ids, '', '', new Set(), RETIRED_OWNER_ROWS)).toEqual([])
  })

  it('still reports a changed guidance row that survives', () => {
    expect(
      checkOwnerRowsPreserved(
        ['dsh-studio-nuphus-guidance'],
        currentGuidanceRow,
        currentGuidanceRow.replace('@dsh-studio/plugin-nuphus-mcp', '@dsh-studio/plugin-other'),
        new Set(),
        RETIRED_OWNER_ROWS,
      ),
    ).toEqual(['owner row "dsh-studio-nuphus-guidance" changed after installation'])
  })

  it('accepts combined retired adapter, guidance, and delegation overrides', () => {
    const ids = [
      'dsh-setup-nuphus-mcp',
      'dsh-setup-nuphus-guidance',
      'dsh-studio-nuphus-guidance',
      'dsh-setup-delegation-rules',
    ]
    const baseline = `${nuphusRow}${legacyGuidanceRow}${currentGuidanceRow}- id: dsh-setup-delegation-rules\n  config:\n    reviewers: {}\n`
    expect(
      checkOwnerRowsPreserved(
        ids,
        baseline,
        '',
        new Set(['dsh-setup-nuphus-guidance', 'dsh-studio-nuphus-guidance']),
        RETIRED_OWNER_ROWS,
      ),
    ).toEqual([])
  })

  it('accepts both retired settings page row ids when they disappear or stay absent', () => {
    const ids = ['dsh-setup-settings', 'dsh-studio-settings']
    const settingsRow =
      "- id: dsh-studio-settings\n  name: '@dsh-studio/plugin-settings'\n  disabled: true\n"
    expect(checkOwnerRowsPreserved(ids, settingsRow, '', new Set(), RETIRED_OWNER_ROWS)).toEqual([])
    expect(checkOwnerRowsPreserved(ids, '', '', new Set(), RETIRED_OWNER_ROWS)).toEqual([])
  })

  it('accepts both retired notifications row ids when they disappear or stay absent', () => {
    const ids = ['dsh-setup-notifications', 'dsh-studio-notifications']
    const notificationsRow =
      "- id: dsh-studio-notifications\n  name: '@dsh-studio/plugin-notifications'\n  disabled: true\n"
    expect(
      checkOwnerRowsPreserved(ids, notificationsRow, '', new Set(), RETIRED_OWNER_ROWS),
    ).toEqual([])
    expect(checkOwnerRowsPreserved(ids, '', '', new Set(), RETIRED_OWNER_ROWS)).toEqual([])
  })

  it('accepts both retired worktrees row ids when they disappear or stay absent', () => {
    const ids = ['dsh-setup-worktrees', 'dsh-studio-worktrees']
    const worktreesRow =
      "- id: dsh-studio-worktrees\n  name: '@dsh-studio/plugin-worktrees'\n  disabled: true\n"
    expect(checkOwnerRowsPreserved(ids, worktreesRow, '', new Set(), RETIRED_OWNER_ROWS)).toEqual(
      [],
    )
    expect(checkOwnerRowsPreserved(ids, '', '', new Set(), RETIRED_OWNER_ROWS)).toEqual([])
  })

  it('accepts the retired live-jobs row when it disappears or stays absent', () => {
    const ids = ['dsh-studio-live-jobs']
    const liveJobsRow =
      "- id: dsh-studio-live-jobs\n  name: '@dsh-studio/plugin-live-jobs'\n  disabled: true\n"
    expect(checkOwnerRowsPreserved(ids, liveJobsRow, '', new Set(), RETIRED_OWNER_ROWS)).toEqual([])
    expect(checkOwnerRowsPreserved(ids, '', '', new Set(), RETIRED_OWNER_ROWS)).toEqual([])
  })

  it('accepts the retired workflows row when it disappears or stays absent', () => {
    const ids = ['dsh-studio-workflows']
    const workflowsRow =
      "- id: dsh-studio-workflows\n  name: '@dsh-studio/plugin-workflows'\n  disabled: true\n"
    expect(checkOwnerRowsPreserved(ids, workflowsRow, '', new Set(), RETIRED_OWNER_ROWS)).toEqual(
      [],
    )
    expect(checkOwnerRowsPreserved(ids, '', '', new Set(), RETIRED_OWNER_ROWS)).toEqual([])
  })

  it('still fails when a non-retired owner-patched row disappears', () => {
    expect(checkOwnerRowsPreserved(['ui-theme'], DUMP, '', undefined, RETIRED_OWNER_ROWS)).toEqual([
      'owner row "ui-theme" disappeared after installation',
    ])
  })

  it('accepts the orphaned delegation row but still fails for an active missing row', () => {
    const delegation = '- id: dsh-setup-delegation-rules\n  config:\n    reviewers: {}\n'
    expect(
      checkOwnerRowsPreserved(
        ['dsh-setup-delegation-rules'],
        delegation,
        '',
        undefined,
        RETIRED_OWNER_ROWS,
      ),
    ).toEqual([])
    expect(checkOwnerRowsPreserved(['ui-theme'], DUMP, '', undefined, RETIRED_OWNER_ROWS)).toEqual([
      'owner row "ui-theme" disappeared after installation',
    ])
  })

  it('accepts both retired custom Codex row ids', () => {
    for (const row of ['dsh-setup-codex-subagent', 'dsh-studio-codex-subagent']) {
      expect(checkOwnerRowsPreserved([row], '', '', undefined, RETIRED_OWNER_ROWS)).toEqual([])
    }
  })

  it('accepts the legacy goal-continuity row when it is absent from both dumps', () => {
    expect(
      checkOwnerRowsPreserved(['dsh-setup-goal-continuity'], '', '', undefined, RETIRED_OWNER_ROWS),
    ).toEqual([])
  })

  it('accepts the legacy goal-continuity row when it disappears after installation', () => {
    const legacy = '- id: dsh-setup-goal-continuity\n  config:\n    autoGoal: substantial\n'
    expect(
      checkOwnerRowsPreserved(
        ['dsh-setup-goal-continuity'],
        legacy,
        '',
        undefined,
        RETIRED_OWNER_ROWS,
      ),
    ).toEqual([])
  })

  it('accepts the removed goal supervisor rows and presets as retired', () => {
    const current = '- id: dsh-studio-goal-continuity\n  config:\n    autoGoal: substantial\n'
    expect(
      checkOwnerRowsPreserved(
        ['dsh-studio-goal-continuity'],
        current,
        '',
        undefined,
        RETIRED_OWNER_ROWS,
      ),
    ).toEqual([])
    for (const row of [
      'dsh-studio-goal-controller',
      'preset-goal-reviewer',
      'preset-goal-evaluator',
    ]) {
      expect(checkOwnerRowsPreserved([row], '', '', undefined, RETIRED_OWNER_ROWS)).toEqual([])
    }
  })

  it('keeps active owner rows required alongside a retired goal row', () => {
    const baseline = `${DUMP}- id: dsh-studio-goal-continuity\n  config:\n    autoGoal: substantial\n`
    expect(
      checkOwnerRowsPreserved(
        ['ui-theme', 'dsh-studio-goal-continuity'],
        baseline,
        '',
        undefined,
        RETIRED_OWNER_ROWS,
      ),
    ).toEqual(['owner row "ui-theme" disappeared after installation'])
  })
})

describe('retiredOwnerRowsNotice', () => {
  it('lists retired rows and warns that the legacy goal config is not migrated', () => {
    const notice = retiredOwnerRowsNotice([
      'ui-theme',
      'dsh-setup-nuphus-mcp',
      'dsh-setup-goal-continuity',
    ])
    expect(notice.rows).toEqual(['dsh-setup-nuphus-mcp', 'dsh-setup-goal-continuity'])
    expect(notice.warning).toContain('not migrated')
    expect(notice.warning).toContain('dsh-studio-goal-continuity')
    expect(notice.warning).toContain('docs/install.md#retarget-profile-patch-overrides')
  })

  it('reports nothing when no retired rows are present', () => {
    expect(retiredOwnerRowsNotice(['ui-theme'])).toEqual({ rows: [] })
  })

  it('reports both retired guidance identities found in the owner patch', () => {
    const notice = retiredOwnerRowsNotice([
      'ui-theme',
      'dsh-setup-nuphus-mcp',
      'dsh-setup-nuphus-guidance',
      'dsh-studio-nuphus-guidance',
    ])
    expect(notice).toEqual({
      rows: ['dsh-setup-nuphus-mcp', 'dsh-setup-nuphus-guidance', 'dsh-studio-nuphus-guidance'],
    })
  })
})

describe.skipIf(process.platform !== 'win32')('dogfood caller retired log', () => {
  it('logs both retired guidance ids actually found in an isolated profile', () => {
    const home = mkdtempSync(join(tmpdir(), 'dogfood-retired-log-'))
    try {
      const profile = join(home, 'profiles', 'retired-copy')
      mkdirSync(profile, { recursive: true })
      writeFileSync(join(profile, 'package.json'), '{"name":"owner-copy-test"}\n')
      writeFileSync(
        join(profile, 'cordis.patch.yml'),
        '- id: dsh-setup-nuphus-guidance\n  config: {}\n- id: dsh-studio-nuphus-guidance\n  disabled: false\n',
      )
      const stub = join(home, 'dsh-stub.cmd')
      writeFileSync(stub, '@exit /b 1\r\n')
      const result = spawnSync(process.execPath, [join(rootDir, 'scripts', 'dogfood.ts')], {
        cwd: rootDir,
        env: {
          ...process.env,
          DSH_HOME: home,
          DSH_PROFILE: 'retired-copy',
          DSH_CLI: stub,
        },
        encoding: 'utf8',
        timeout: 120_000,
      })
      const output = `${result.stdout}\n${result.stderr}`
      expect(output).toContain(
        'dogfood: retired owner rows in the owner patch: dsh-setup-nuphus-guidance, dsh-studio-nuphus-guidance',
      )
      const snapshot = /owner profile snapshot (\.tmp\/dogfood-snapshot-[^\s]+)/u.exec(output)?.[1]
      if (snapshot !== undefined) rmSync(join(rootDir, snapshot), { recursive: true, force: true })
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  }, 120_000)

  it('does not report an active standalone Nuphus guidance row as retired', () => {
    const home = mkdtempSync(join(tmpdir(), 'dogfood-standalone-log-'))
    try {
      const profile = join(home, 'profiles', 'standalone-copy')
      mkdirSync(profile, { recursive: true })
      writeFileSync(
        join(profile, 'package.json'),
        `${JSON.stringify({
          name: 'owner-copy-test',
          dependencies: { '@dsh-studio/plugin-nuphus-mcp': '7.0.0-rc2' },
          dsh: { profile: { bundles: ['@dsh-studio/plugin-nuphus-mcp'] } },
        })}\n`,
      )
      writeFileSync(
        join(profile, 'cordis.patch.yml'),
        '- id: dsh-studio-nuphus-guidance\n  config:\n    alwaysOn: false\n',
      )
      const stub = join(home, 'dsh-stub.cmd')
      writeFileSync(stub, '@exit /b 1\r\n')
      const result = spawnSync(process.execPath, [join(rootDir, 'scripts', 'dogfood.ts')], {
        cwd: rootDir,
        env: {
          ...process.env,
          DSH_HOME: home,
          DSH_PROFILE: 'standalone-copy',
          DSH_CLI: stub,
        },
        encoding: 'utf8',
        timeout: 120_000,
      })
      const output = `${result.stdout}\n${result.stderr}`
      expect(output).not.toContain('retired owner rows in the owner patch')
      expect(output).not.toContain('dsh-studio-nuphus-guidance')
      const snapshot = /owner profile snapshot (\.tmp\/dogfood-snapshot-[^\s]+)/u.exec(output)?.[1]
      if (snapshot !== undefined) rmSync(join(rootDir, snapshot), { recursive: true, force: true })
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  }, 120_000)
})

describe('independently selected standalone Nuphus profile', () => {
  const packageName = '@dsh-studio/plugin-nuphus-mcp'
  const rowId = 'dsh-studio-nuphus-guidance'
  const standaloneRow = [
    `- id: ${rowId}`,
    `  name: '${packageName}'`,
    '  config:',
    '    alwaysOn: false',
    '    ownerMarker: keep-custom-guidance',
  ].join('\n')
  const ownerManifest = {
    dependencies: {
      [packageName]: '7.0.0-rc2',
      'huashu-design': 'github:example/huashu#937',
    },
    dsh: {
      profile: {
        bundles: [
          '@deepseek-ai/dsh-base',
          '@deepseek-ai/dsh-web-app',
          packageName,
          'huashu-design',
        ],
      },
    },
  }
  const installedManifest = {
    dependencies: {
      ...ownerManifest.dependencies,
      '@dsh-studio/setup': 'github:example/setup#abc&path:/packages/setup',
    },
    dsh: {
      profile: {
        bundles: [...ownerManifest.dsh.profile.bundles, '@dsh-studio/setup'],
      },
    },
  }

  it('keeps the active standalone row out of retirement while the package is selected', () => {
    const retired = retiredOwnerRowsForProfile(ownerManifest)
    expect(retired.has(rowId)).toBe(false)
    expect(retired.has('dsh-setup-nuphus-guidance')).toBe(true)
    expect(retiredOwnerRowsNotice([rowId, 'dsh-setup-nuphus-guidance'], retired)).toEqual({
      rows: ['dsh-setup-nuphus-guidance'],
    })
    expect(retiredOwnerRowsForProfile({ dsh: { profile: { bundles: [] } } }).has(rowId)).toBe(true)
  })

  it('preserves the dependency, bundle selection, row, and owner config after installation', () => {
    const retired = retiredOwnerRowsForProfile(ownerManifest)
    expect(legacyBundles(ownerManifest)).toEqual([])
    expect(
      checkBundleSelection(readBundles(ownerManifest), readBundles(installedManifest), []),
    ).toEqual([])
    expect(
      checkOwnerDependenciesPreserved(ownerManifest, installedManifest, ['huashu-design']),
    ).toEqual([])
    expect(
      checkOwnerRowsPreserved(
        [rowId],
        standaloneRow,
        standaloneRow,
        new Set(),
        retired,
        new Set([rowId]),
      ),
    ).toEqual([])
  })

  it('rejects loss of the standalone row, owner config, dependency, or selection', () => {
    const retired = retiredOwnerRowsForProfile(ownerManifest)
    expect(
      checkOwnerRowsPreserved([rowId], standaloneRow, '', new Set(), retired, new Set([rowId])),
    ).toEqual([`owner row "${rowId}" disappeared after installation`])
    expect(
      checkOwnerRowsPreserved(
        [rowId],
        standaloneRow,
        standaloneRow.replace('alwaysOn: false', 'alwaysOn: true'),
        new Set(),
        retired,
        new Set([rowId]),
      ),
    ).toEqual([`owner row "${rowId}" changed after installation`])
    const withoutDependency = {
      ...installedManifest,
      dependencies: {
        'huashu-design': 'github:example/huashu#937',
        '@dsh-studio/setup': installedManifest.dependencies['@dsh-studio/setup'],
      },
    }
    expect(
      checkOwnerDependenciesPreserved(ownerManifest, withoutDependency, ['huashu-design']),
    ).toContain(
      `owner dependency "${packageName}" in dependencies changed or disappeared after installation`,
    )
    expect(
      checkBundleSelection(
        readBundles(ownerManifest),
        ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'huashu-design', '@dsh-studio/setup'],
        [],
      ),
    ).toContain(`bundle "${packageName}" was removed or reordered`)
  })
})

describe('legacyBundles', () => {
  it('detects the legacy setup and standalone plugin as dependencies or selections', () => {
    expect(
      legacyBundles({
        dependencies: { '@dsh-setup/setup': 'stub', '@dsh-setup/plugin-ponytail': 'stub' },
        dsh: { profile: { bundles: ['@dsh-setup/plugin-rtk'] } },
      }),
    ).toEqual(['@dsh-setup/plugin-ponytail', '@dsh-setup/plugin-rtk', '@dsh-setup/setup'])
  })

  it('accepts the current identity alone and a retired row id', () => {
    expect(
      legacyBundles({
        dependencies: { '@dsh-studio/setup': 'stub' },
        dsh: { profile: { bundles: ['@dsh-studio/setup'] } },
      }),
    ).toEqual([])
  })

  it('detects a mixed profile whose only legacy copy is optional', () => {
    expect(
      legacyBundles({
        dependencies: { '@dsh-studio/setup': 'stub' },
        optionalDependencies: { '@dsh-setup/setup': 'stub' },
        dsh: { profile: { bundles: ['@dsh-studio/setup'] } },
      }),
    ).toEqual(['@dsh-setup/setup'])
  })

  it('detects a mixed profile whose only legacy copy is a development dependency', () => {
    expect(
      legacyBundles({
        dependencies: { '@dsh-studio/setup': 'stub' },
        devDependencies: { '@dsh-setup/plugin-ponytail': 'stub' },
        dsh: { profile: { bundles: ['@dsh-studio/setup'] } },
      }),
    ).toEqual(['@dsh-setup/plugin-ponytail'])
  })
})

describe('retainedArchivePaths', () => {
  it('returns every profile-local retained archive once, from any dependency field', () => {
    expect(
      retainedArchivePaths({
        dependencies: {
          '@dsh-studio/setup': 'file:.dsh-studio-archives/setup-2.0.0-abc123.tgz',
          other: 'file:./.dsh-studio-archives/other-1.0.0-def456.tar.gz',
        },
        devDependencies: {
          tool: 'file:./.dsh-studio-archives/tool-1.0.0-ghi789.tgz',
        },
        optionalDependencies: {
          optional: 'file:./.dsh-studio-archives/optional-1.0.0-jkl012.tgz',
          // The same archive may be named by more than one field.
          duplicate: 'file:./.dsh-studio-archives/setup-2.0.0-abc123.tgz',
        },
      }),
    ).toEqual([
      '.dsh-studio-archives/setup-2.0.0-abc123.tgz',
      '.dsh-studio-archives/other-1.0.0-def456.tar.gz',
      '.dsh-studio-archives/tool-1.0.0-ghi789.tgz',
      '.dsh-studio-archives/optional-1.0.0-jkl012.tgz',
    ])
  })

  it('ignores absolute, escaping, and unrelated file specs', () => {
    expect(
      retainedArchivePaths({
        dependencies: {
          absolute: 'file:/var/lib/setup.tgz',
          escaping: 'file:../outside/setup.tgz',
          plain: 'file:./vendor/setup.tgz',
          registry: '2.0.0',
        },
        optionalDependencies: { absoluteOptional: 'file:/var/lib/setup.tgz' },
      }),
    ).toEqual([])
  })
})

describe('copyRetainedArchives', () => {
  it('copies each referenced archive once into the profile copy', () => {
    const owner = mkdtempSync(join(tmpdir(), 'dogfood-owner-'))
    const copy = mkdtempSync(join(tmpdir(), 'dogfood-copy-'))
    try {
      mkdirSync(join(owner, '.dsh-studio-archives'), { recursive: true })
      writeFileSync(join(owner, '.dsh-studio-archives', 'setup.tgz'), 'setup')
      writeFileSync(join(owner, '.dsh-studio-archives', 'tool.tgz'), 'tool')
      const copied = copyRetainedArchives(
        {
          dependencies: { setup: 'file:.dsh-studio-archives/setup.tgz' },
          devDependencies: { setupAgain: 'file:./.dsh-studio-archives/setup.tgz' },
          optionalDependencies: { tool: 'file:./.dsh-studio-archives/tool.tgz' },
        },
        owner,
        copy,
      )
      expect(copied).toEqual(['.dsh-studio-archives/setup.tgz', '.dsh-studio-archives/tool.tgz'])
      expect(readFileSync(join(copy, '.dsh-studio-archives', 'setup.tgz'), 'utf8')).toBe('setup')
      expect(readFileSync(join(copy, '.dsh-studio-archives', 'tool.tgz'), 'utf8')).toBe('tool')
    } finally {
      rmSync(owner, { recursive: true, force: true })
      rmSync(copy, { recursive: true, force: true })
    }
  })

  it('refuses a referenced archive that is missing from the owner profile', () => {
    const owner = mkdtempSync(join(tmpdir(), 'dogfood-owner-'))
    const copy = mkdtempSync(join(tmpdir(), 'dogfood-copy-'))
    try {
      expect(() =>
        copyRetainedArchives(
          { optionalDependencies: { setup: 'file:./.dsh-studio-archives/setup.tgz' } },
          owner,
          copy,
        ),
      ).toThrow(/retained archive .* referenced by the profile is missing/u)
    } finally {
      rmSync(owner, { recursive: true, force: true })
      rmSync(copy, { recursive: true, force: true })
    }
  })
})

describe('patchExplicitDisabled', () => {
  it('finds only rows whose entry sets disabled', () => {
    const patch =
      '- id: dsh-setup-adapter\n  config:\n    serverName: other\n- id: dsh-setup-other\n  disabled: false\n'
    expect([...patchExplicitDisabled(patch)]).toEqual(['dsh-setup-other'])
  })

  it('finds an explicit disabled set on a commented id or before the id', () => {
    expect([
      ...patchExplicitDisabled('- id: commented # keep memory off\n  disabled: true\n'),
    ]).toEqual(['commented'])
    expect([...patchExplicitDisabled('- disabled: false\n  id: reordered\n')]).toEqual([
      'reordered',
    ])
  })
})

describe('patchExplicitConfig', () => {
  it('finds only rows whose entry explicitly sets config', () => {
    const patch = [
      '- id: dsh-studio-mcp-lazy',
      '  disabled: true',
      '- id: dsh-studio-observability',
      '  disabled: false',
      '  config:',
      '    rows: []',
      '- id: flow-config',
      '  config: {}',
    ].join('\n')
    expect([...patchExplicitConfig(patch)]).toEqual(['dsh-studio-observability', 'flow-config'])
    expect([...patchExplicitConfig('- id: nested\n  config:\n    child: {}\n')]).toEqual(['nested'])
    expect([...patchExplicitConfig('- id: commented # keep\n  disabled: true\n')]).toEqual([])
  })
})

describe('checkSetupDefaults', () => {
  const themeDefault = { id: 'ui-theme', config: { preference: 'dark' } }
  const modelDefault = {
    id: 'agent-default-model',
    config: { provider: 'deepseek-account', reasoningEffort: 'high' },
  }
  const defaults = [themeDefault, modelDefault]

  it('accepts a default present in the composed profile', () => {
    expect(checkSetupDefaults([themeDefault], [], DUMP)).toEqual([])
  })

  it('reports a missing default row', () => {
    expect(checkSetupDefaults(defaults, [], DUMP)).toContain(
      'setup default row "agent-default-model" is missing from the composed profile',
    )
  })

  it('reports a default value that did not become effective', () => {
    const installed = DUMP.replace('preference: dark', 'preference: light')
    expect(checkSetupDefaults([themeDefault], [], installed)).toContain(
      'setup default "ui-theme" does not match the shipped config',
    )
  })

  it('compares the composed signal map structurally', () => {
    const shipped = {
      id: 'dsh-studio-quoted',
      config: {
        rows: [
          { id: 'delegation-rules', kind: 'signal', match: [{ tool: 'delegate' }] },
          { id: 'mcp-lazy', kind: 'signal', match: [{ tool: 'mcp_tools' }] },
        ],
      },
    }
    const dump = [
      '- id: dsh-studio-quoted',
      "  name: '@dsh-studio/plugin-observability'",
      '  config:',
      '    rows:',
      '      - id: delegation-rules',
      '        kind: signal',
      '        match:',
      '          - tool: delegate',
      '      - id: mcp-lazy',
      '        kind: signal',
      '        match:',
      '          - tool: mcp_tools',
    ].join('\n')
    expect(checkSetupDefaults([shipped], [], dump)).toEqual([])
    const renamed = dump.replace('tool: delegate', 'tool: delegate_nonexistent')
    expect(checkSetupDefaults([shipped], [], renamed)).toEqual([
      'setup default "dsh-studio-quoted" does not match the shipped config',
    ])
    const swapped = dump
      .replace('tool: delegate', 'tool: TEMP')
      .replace('tool: mcp_tools', 'tool: delegate')
      .replace('tool: TEMP', 'tool: mcp_tools')
    expect(checkSetupDefaults([shipped], [], swapped)).toEqual([
      'setup default "dsh-studio-quoted" does not match the shipped config',
    ])
  })

  it('accepts a composed value YAML had to quote', () => {
    const quoted = {
      id: 'dsh-studio-quoted',
      config: { rows: [{ id: 'loop-guard', match: [{ abortPrefix: 'loop-guard:reset:' }] }] },
    }
    const dump = [
      '- id: dsh-studio-quoted',
      "  name: '@dsh-studio/plugin-observability'",
      '  config:',
      '    rows:',
      '      - id: loop-guard',
      '        match:',
      "          - abortPrefix: 'loop-guard:reset:'",
    ].join('\n')
    expect(checkSetupDefaults([quoted], [], dump)).toEqual([])
  })

  it('skips rows the owner patch overrides because the owner value wins', () => {
    expect(checkSetupDefaults(defaults, ['ui-theme'], DUMP)).toEqual([
      'setup default row "agent-default-model" is missing from the composed profile',
    ])
  })

  it('checks an explicit disable default against the composed row', () => {
    const disabledDump =
      "- id: dsh-setup-adapter\n  name: '@deepseek-ai/dsh-mcp-client'\n  disabled: true\n"
    const enabledDump = "- id: dsh-setup-adapter\n  name: '@deepseek-ai/dsh-mcp-client'\n"
    expect(
      checkSetupDefaults([{ id: 'dsh-setup-adapter', disabled: true }], [], disabledDump),
    ).toEqual([])
    expect(
      checkSetupDefaults([{ id: 'dsh-setup-adapter', disabled: true }], [], enabledDump),
    ).toContain('setup default "dsh-setup-adapter" is not disabled in the composed profile')
    expect(
      checkSetupDefaults([{ id: 'dsh-setup-adapter', disabled: false }], [], disabledDump),
    ).toContain('setup default "dsh-setup-adapter" is disabled in the composed profile')
  })

  it('ignores a nested config disabled value', () => {
    const mixed =
      "- id: dsh-setup-adapter\n  name: '@deepseek-ai/dsh-mcp-client'\n  disabled: false\n  config:\n    disabled: true\n"
    expect(checkSetupDefaults([{ id: 'dsh-setup-adapter', disabled: true }], [], mixed)).toContain(
      'setup default "dsh-setup-adapter" is not disabled in the composed profile',
    )
    expect(checkSetupDefaults([{ id: 'dsh-setup-adapter', disabled: false }], [], mixed)).toEqual(
      [],
    )
  })
})

describe('checkSetupDefaults for owner-only disabled rows', () => {
  const setupDefaults = parseDefaults(
    readFileSync(join(rootDir, 'packages', 'setup', 'defaults.yml'), 'utf8'),
  )
  const lazy = setupDefaults.find((entry) => entry.id === 'dsh-studio-mcp-lazy')
  const observability = setupDefaults.find((entry) => entry.id === 'dsh-studio-observability')
  if (lazy === undefined || observability === undefined) {
    throw new Error('the shipped defaults lack the lazy MCP or observability row')
  }
  const ownerRows = ['dsh-studio-mcp-lazy', 'dsh-studio-observability']
  const explicitDisabled = new Set(ownerRows)
  const row = (
    entry: { id: string; config?: Record<string, unknown> },
    overrides: { disabled?: boolean; config?: Record<string, unknown> } = {},
  ): string =>
    stringifyYaml(
      [
        {
          id: entry.id,
          disabled: false,
          config: entry.config,
          ...overrides,
        },
      ],
      { lineWidth: 0, minContentWidth: 0 },
    )
  const newDump = [row(lazy), row(observability)].join('\n')

  it('checks inherited config against the new defaults for both rows', () => {
    expect(
      checkSetupDefaults([lazy, observability], ownerRows, newDump, explicitDisabled, new Set()),
    ).toEqual([])
  })

  it('still allows migrating from old inherited defaults to the new ones', () => {
    const legacyLazy = {
      id: lazy.id,
      config: {
        servers: [
          { serverName: 'nuphus-mcp', transport: 'stdio', command: 'nuphus-mcp' },
          ...((lazy.config?.servers as Array<Record<string, unknown>>) ?? []),
        ],
      },
    }
    const legacyObservability = {
      id: observability.id,
      config: {
        rows: [
          { id: 'nuphus-mcp', label: 'Nuphus MCP', kind: 'guidance' },
          ...((observability.config?.rows as Array<Record<string, unknown>>) ?? []),
        ],
      },
    }
    const oldDump = [row(legacyLazy), row(legacyObservability)].join('\n')
    expect(
      checkOwnerRowsPreserved(ownerRows, oldDump, newDump, explicitDisabled, new Set(), new Set()),
    ).toEqual([])
    expect(
      checkSetupDefaults([lazy, observability], ownerRows, newDump, explicitDisabled, new Set()),
    ).toEqual([])
  })

  it('rejects an enabled lazy row when the profile did not explicitly enable it', () => {
    const enabled = [row(lazy, { disabled: false }), row(observability)].join('\n')
    expect(checkSetupDefaults([lazy, observability], [], enabled)).toContain(
      'setup default "dsh-studio-mcp-lazy" is not disabled in the composed profile',
    )
  })

  it('rejects an empty observability map when the owner only disabled that row', () => {
    const broken = [row(lazy), row(observability, { config: { rows: [] } })].join('\n')
    expect(
      checkSetupDefaults([lazy, observability], ownerRows, broken, explicitDisabled, new Set()),
    ).toContain('setup default "dsh-studio-observability" does not match the shipped config')
  })

  it('keeps an explicitly owner-set config outside the setup defaults comparison', () => {
    const ownerConfig = [row(lazy, { config: { servers: [] } }), row(observability)].join('\n')
    expect(
      checkSetupDefaults(
        [lazy, observability],
        ownerRows,
        ownerConfig,
        explicitDisabled,
        new Set(['dsh-studio-mcp-lazy']),
      ),
    ).toEqual([])
  })
})

describe('checkSetupRows', () => {
  it('accepts composed setup rows', () => {
    expect(checkSetupRows(['ui-theme'], DUMP)).toEqual([])
  })

  it('reports a missing setup row', () => {
    expect(checkSetupRows(['dsh-studio-example'], DUMP)).toEqual([
      'setup row "dsh-studio-example" is missing from the composed profile',
    ])
  })
})

describe('checkBundleSelection', () => {
  const before = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']
  const installBundles = ['@deepseek-ai/dsh-experimental-terminal-bundle']
  const after = [...before, '@deepseek-ai/dsh-experimental-terminal-bundle', '@dsh-studio/setup']

  it('accepts the installer append-only selection', () => {
    expect(checkBundleSelection(before, after, installBundles)).toEqual([])
  })

  it('accepts moving an existing setup bundle last without reordering the owner bundles', () => {
    const owner = [
      '@deepseek-ai/dsh-base',
      '@dsh-studio/setup',
      '@deepseek-ai/dsh-experimental-inspector-profile',
    ]
    const selected = [
      '@deepseek-ai/dsh-base',
      '@deepseek-ai/dsh-experimental-inspector-profile',
      '@dsh-studio/setup',
    ]
    expect(checkBundleSelection(owner, selected, [])).toEqual([])
  })

  it('reports removed or reordered bundles', () => {
    expect(
      checkBundleSelection(before, ['@deepseek-ai/dsh-web-app', '@dsh-studio/setup'], []),
    ).toContain('bundle "@deepseek-ai/dsh-base" was removed or reordered')
  })

  it('reports a setup bundle that is not last', () => {
    const selection = [
      ...before,
      '@dsh-studio/setup',
      '@deepseek-ai/dsh-experimental-terminal-bundle',
    ]
    expect(checkBundleSelection(before, selection, installBundles)).toContain(
      'the setup bundle is not the last selected bundle',
    )
  })

  it('reports duplicate and missing installer bundles', () => {
    const problems = checkBundleSelection(
      before,
      [...before, '@dsh-studio/setup', '@dsh-studio/setup'],
      installBundles,
    )
    expect(problems).toContain('the setup bundle is selected 2 time(s)')
    expect(problems).toContain(
      'installer bundle "@deepseek-ai/dsh-experimental-terminal-bundle" is not selected',
    )
  })
})

describe('readBundles', () => {
  it('reads the recorded selection and tolerates an empty profile', () => {
    expect(readBundles({ dsh: { profile: { bundles: ['@deepseek-ai/dsh-base'] } } })).toEqual([
      '@deepseek-ai/dsh-base',
    ])
    expect(readBundles({})).toEqual([])
  })
})
