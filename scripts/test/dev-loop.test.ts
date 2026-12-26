import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import {
  artifactSnapshot,
  changedArtifacts,
  reviewActivity,
  runDev,
  runHindsightSetup,
} from '../dev.ts'
import { quoteShellArgument } from '../lib/cli.ts'
import {
  ACCEPTED_FLAGS,
  assertDevHome,
  classifyArtifacts,
  cliDisplay,
  devProfilePaths,
  findPlugin,
  hostArgs,
  initArgs,
  installArgs,
  linkSpec,
  managedNames,
  mirrorDependencyRemovals,
  mirroredInstallSpec,
  mirrorPlan,
  parseDevArgs,
  patchBaseText,
  patchText,
  profileRelativeSpec,
  recompositionTrigger,
  reconcilePlan,
  removeArgs,
  resolveDevHome,
  resolveHome,
  setupRowIds,
  staleRowTargets,
  withPinnedBundles,
  workspaceDevPlugins,
} from '../lib/dev-loop.ts'
import {
  listPluginPackages,
  rootDir,
  SETUP_PACKAGE_NAME,
  type WorkspacePackage,
} from '../lib/workspace.ts'

const PLUGINS = [
  {
    name: '@dsh-studio/plugin-alpha',
    dir: '/repo/packages/plugin-alpha',
    shortName: 'plugin-alpha',
  },
  { name: '@dsh-studio/plugin-beta', dir: '/repo/packages/plugin-beta', shortName: 'plugin-beta' },
]

function entries(text: string): Array<Record<string, unknown>> {
  return parse(text) as Array<Record<string, unknown>>
}

describe('parseDevArgs', () => {
  it('defaults to setup mode', () => {
    expect(parseDevArgs([])).toEqual({ mode: 'setup', refresh: false })
  })

  it('selects one plugin with either flag form', () => {
    expect(parseDevArgs(['--plugin', 'plugin-alpha'])).toEqual({
      mode: 'plugin',
      plugin: 'plugin-alpha',
      refresh: false,
    })
    expect(parseDevArgs(['--plugin=plugin-alpha', '--refresh'])).toEqual({
      mode: 'plugin',
      plugin: 'plugin-alpha',
      refresh: true,
    })
  })

  it('rejects an unsupported argument naming the accepted flags', () => {
    expect(() => parseDevArgs(['--bogus'])).toThrow(/unsupported argument "--bogus"/)
    expect(() => parseDevArgs(['--bogus'])).toThrow(ACCEPTED_FLAGS)
  })

  it('rejects a missing or flag-like plugin value', () => {
    expect(() => parseDevArgs(['--plugin'])).toThrow(/--plugin needs a plugin name/)
    expect(() => parseDevArgs(['--plugin', '--refresh'])).toThrow(/--plugin needs a plugin name/)
    expect(() => parseDevArgs(['--plugin='])).toThrow(/--plugin needs a plugin name/)
  })
})

describe('findPlugin', () => {
  it('matches the package name and the directory name', () => {
    expect(findPlugin(PLUGINS, '@dsh-studio/plugin-beta').shortName).toBe('plugin-beta')
    expect(findPlugin(PLUGINS, 'plugin-alpha').name).toBe('@dsh-studio/plugin-alpha')
  })

  it('names the requested package and the accepted ones when unknown', () => {
    expect(() => findPlugin(PLUGINS, 'plugin-omega')).toThrow(/unknown plugin "plugin-omega"/)
    expect(() => findPlugin(PLUGINS, 'plugin-omega')).toThrow(/plugin-alpha, plugin-beta/)
  })
})

describe('managedNames', () => {
  it('lists the setup bundle, every workspace plugin, and both legacy spellings', () => {
    expect(managedNames(PLUGINS)).toEqual([
      SETUP_PACKAGE_NAME,
      '@dsh-studio/plugin-alpha',
      '@dsh-studio/plugin-beta',
      '@dsh-setup/setup',
      '@dsh-setup/plugin-alpha',
      '@dsh-setup/plugin-beta',
      '@dsh-setup/plugin-delegation-rules',
      '@dsh-studio/plugin-nuphus-mcp',
      '@dsh-setup/plugin-nuphus-mcp',
    ])
  })
})

describe('staleRowTargets', () => {
  const setupPatch = [
    '- insert:',
    '    - id: dsh-studio-hindsight',
    '    - id: dsh-studio-workflows',
    '- id: dsh-studio-telegram',
    '  disabled: true',
  ].join('\n')
  const current = setupRowIds(setupPatch)

  it('reads inserted and configured row ids from the generated setup patch', () => {
    expect([...current]).toEqual([
      'dsh-studio-hindsight',
      'dsh-studio-workflows',
      'dsh-studio-telegram',
    ])
  })

  it('reports a legacy row id that has a current counterpart', () => {
    expect(staleRowTargets('- id: dsh-setup-hindsight\n  disabled: true\n', current)).toEqual([
      { id: 'dsh-setup-hindsight', retarget: 'dsh-studio-hindsight' },
    ])
  })

  it('reads a legacy row id that carries an inline comment', () => {
    expect(
      staleRowTargets('- id: dsh-setup-hindsight # keep memory off\n  disabled: true\n', current),
    ).toEqual([{ id: 'dsh-setup-hindsight', retarget: 'dsh-studio-hindsight' }])
  })

  it('reads a flow-style legacy row target', () => {
    expect(staleRowTargets('[{ id: dsh-setup-hindsight, disabled: true }]', current)).toEqual([
      { id: 'dsh-setup-hindsight', retarget: 'dsh-studio-hindsight' },
    ])
  })

  it('reads a legacy row id that follows the disabled flag', () => {
    expect(staleRowTargets('- disabled: true\n  id: dsh-setup-hindsight\n', current)).toEqual([
      { id: 'dsh-setup-hindsight', retarget: 'dsh-studio-hindsight' },
    ])
  })

  it('keeps a retired row id without a counterpart a no-op', () => {
    expect(
      staleRowTargets(
        '- id: dsh-setup-nuphus-mcp\n  disabled: true\n- id: dsh-setup-delegation-rules\n  config: {}\n',
        current,
      ),
    ).toEqual([])
  })
})

describe('linkSpec', () => {
  it('links a checkout with forward slashes', () => {
    expect(linkSpec('/repo\\packages\\plugin-alpha')).toBe('link:/repo/packages/plugin-alpha')
  })
})

describe('mirroredInstallSpec', () => {
  it('names the dependency for a registry version or range', () => {
    expect(mirroredInstallSpec('registry-plugin', '1.2.3')).toBe('registry-plugin@1.2.3')
    expect(mirroredInstallSpec('registry-plugin', '^1.2.3')).toBe('registry-plugin@^1.2.3')
    expect(mirroredInstallSpec('@scope/registry-plugin', '~2.0.0')).toBe(
      '@scope/registry-plugin@~2.0.0',
    )
  })

  it('keeps a protocol spec as it is', () => {
    expect(mirroredInstallSpec('huashu-design', 'github:example/huashu#937')).toBe(
      'github:example/huashu#937',
    )
    expect(mirroredInstallSpec('local-plugin', 'link:/repo/packages/plugin-alpha')).toBe(
      'link:/repo/packages/plugin-alpha',
    )
    expect(mirroredInstallSpec('packed-plugin', 'file:./vendor/plugin.tgz')).toBe(
      'file:./vendor/plugin.tgz',
    )
  })
})

describe('profileRelativeSpec', () => {
  const PROFILE = '/harness/profiles/desktop'
  it('resolves a relative file or link target against the source profile', () => {
    expect(profileRelativeSpec('file:./vendor/plugin.tgz', PROFILE)).toBe(
      'file:/harness/profiles/desktop/vendor/plugin.tgz',
    )
    expect(profileRelativeSpec('link:../shared/plugin', PROFILE)).toBe(
      'link:/harness/profiles/shared/plugin',
    )
    expect(profileRelativeSpec('file:vendor/plugin.tgz', PROFILE)).toBe(
      'file:/harness/profiles/desktop/vendor/plugin.tgz',
    )
  })

  it('keeps absolute and non-path specs as they are', () => {
    expect(profileRelativeSpec('file:/var/lib/plugin.tgz', PROFILE)).toBe(
      'file:/var/lib/plugin.tgz',
    )
    expect(profileRelativeSpec('link:/repo/packages/plugin-alpha', PROFILE)).toBe(
      'link:/repo/packages/plugin-alpha',
    )
    expect(profileRelativeSpec('github:example/huashu#937', PROFILE)).toBe(
      'github:example/huashu#937',
    )
    expect(profileRelativeSpec('1.2.3', PROFILE)).toBe('1.2.3')
  })
})

describe('mirrorPlan', () => {
  // A legacy Desktop profile: both spellings of every managed first-party name,
  // the retired standalone delegation plugin, an unrelated registry dependency,
  // and unrelated user bundles.
  const DESKTOP = {
    dependencies: {
      '@dsh-setup/setup': 'github:example/setup#abc&path:/packages/setup',
      'huashu-design': 'github:alchaincyf/huashu-design#937',
      'registry-plugin': '1.2.3',
      '@dsh-setup/plugin-alpha': 'link:/repo/packages/plugin-alpha',
      '@dsh-setup/plugin-delegation-rules': 'github:example/rules#abc',
    },
    dsh: {
      profile: {
        bundles: [
          '@deepseek-ai/dsh-base',
          '@deepseek-ai/dsh-web-app',
          '@deepseek-ai/dsh-experimental-session-search',
          'huashu-design',
          '@dsh-setup/plugin-alpha',
          '@dsh-setup/plugin-delegation-rules',
          '@dsh-setup/setup',
        ],
      },
    },
  }

  it('mirrors the desktop selection for setup mode', () => {
    const plan = mirrorPlan(DESKTOP, SETUP_PACKAGE_NAME, managedNames(PLUGINS))
    expect(plan?.bundles).toEqual([
      '@deepseek-ai/dsh-base',
      '@deepseek-ai/dsh-web-app',
      '@deepseek-ai/dsh-experimental-session-search',
      'huashu-design',
      SETUP_PACKAGE_NAME,
    ])
    expect(plan?.installs).toEqual([
      { name: 'huashu-design', spec: 'github:alchaincyf/huashu-design#937' },
      { name: 'registry-plugin', spec: '1.2.3' },
    ])
  })

  it('adds pinned third-party bundles before the requested target and replaces stale pins', () => {
    const base = mirrorPlan(DESKTOP, SETUP_PACKAGE_NAME, managedNames(PLUGINS))
    if (base === undefined) throw new Error('the Desktop fixture must produce a mirror plan')
    const answerSpec =
      'github:QingYunA/answer-me-with-html#0cb929d89232ab64a70c96620410f026a43b087a'
    const plan = withPinnedBundles(
      base,
      [
        { name: 'huashu-design', spec: 'github:alchaincyf/huashu-design#new' },
        { name: 'answer-me-with-html', spec: answerSpec },
      ],
      SETUP_PACKAGE_NAME,
    )
    expect(plan.bundles).toEqual([
      '@deepseek-ai/dsh-base',
      '@deepseek-ai/dsh-web-app',
      '@deepseek-ai/dsh-experimental-session-search',
      'huashu-design',
      'answer-me-with-html',
      SETUP_PACKAGE_NAME,
    ])
    expect(plan.installs).toEqual([
      { name: 'registry-plugin', spec: '1.2.3' },
      { name: 'huashu-design', spec: 'github:alchaincyf/huashu-design#new' },
      { name: 'answer-me-with-html', spec: answerSpec },
    ])
  })

  it('mirrors the desktop selection for plugin mode without the setup', () => {
    const plan = mirrorPlan(DESKTOP, '@dsh-studio/plugin-beta', managedNames(PLUGINS))
    expect(plan?.bundles).not.toContain(SETUP_PACKAGE_NAME)
    expect(plan?.bundles).not.toContain('@dsh-setup/plugin-alpha')
    expect(plan?.bundles).not.toContain('@dsh-setup/setup')
    expect(plan?.bundles).not.toContain('@dsh-setup/plugin-delegation-rules')
    expect(plan?.bundles.at(-1)).toBe('@dsh-studio/plugin-beta')
    expect(plan?.installs.map((entry) => entry.name)).toEqual(['huashu-design', 'registry-plugin'])
  })

  it('drops both retired Nuphus identities and keeps CUA and unrelated bundles', () => {
    const desktop = {
      dependencies: {
        '@dsh-studio/plugin-nuphus-mcp': '7.0.0-rc2',
        '@dsh-setup/plugin-nuphus-mcp': 'github:example/nuphus#abc',
        '@dsh-setup/plugin-delegation-rules': 'github:example/rules#abc',
        '@deepseek-ai/dsh-cua-bundle': '0.2.2-rc.2',
        'registry-plugin': '1.2.3',
      },
      dsh: {
        profile: {
          bundles: [
            '@deepseek-ai/dsh-cua-bundle',
            'huashu-design',
            '@dsh-studio/plugin-nuphus-mcp',
            '@dsh-setup/plugin-nuphus-mcp',
            '@dsh-setup/plugin-delegation-rules',
            '@dsh-studio/plugin-alpha',
          ],
        },
      },
    }
    const plan = mirrorPlan(desktop, '@dsh-studio/plugin-beta', managedNames(PLUGINS))
    expect(plan?.bundles).toEqual([
      '@deepseek-ai/dsh-cua-bundle',
      'huashu-design',
      '@dsh-studio/plugin-beta',
    ])
    expect(plan?.installs).toEqual([
      { name: '@deepseek-ai/dsh-cua-bundle', spec: '0.2.2-rc.2' },
      { name: 'registry-plugin', spec: '1.2.3' },
    ])
    for (const retired of [
      '@dsh-studio/plugin-nuphus-mcp',
      '@dsh-setup/plugin-nuphus-mcp',
      '@dsh-setup/plugin-delegation-rules',
    ]) {
      expect(plan?.bundles).not.toContain(retired)
      expect(plan?.installs.map((entry) => entry.name)).not.toContain(retired)
    }
  })

  it('returns undefined without a desktop profile', () => {
    expect(mirrorPlan(undefined, SETUP_PACKAGE_NAME, managedNames(PLUGINS))).toBeUndefined()
  })
})

describe('mirrorDependencyRemovals', () => {
  const mirror = mirrorPlan(
    {
      dependencies: {
        '@dsh-setup/setup': 'github:example/setup#abc',
        'huashu-design': 'github:example/huashu#937',
        'registry-plugin': '1.2.3',
      },
      dsh: {
        profile: {
          bundles: ['@deepseek-ai/dsh-base', 'huashu-design', '@dsh-setup/setup'],
        },
      },
    },
    SETUP_PACKAGE_NAME,
    managedNames(PLUGINS),
  )

  it('drops every direct dependency outside the target and the Desktop mirror', () => {
    expect(
      mirrorDependencyRemovals(
        {
          dependencies: {
            [SETUP_PACKAGE_NAME]: 'link:/repo/packages/setup',
            'huashu-design': 'github:example/huashu#old',
            'registry-plugin': '1.2.3',
            'old-local-plugin': '1.0.0',
          },
          optionalDependencies: { 'old-optional': '1.0.0' },
          devDependencies: { 'old-dev': '1.0.0' },
        },
        mirror ?? { bundles: [], installs: [] },
        SETUP_PACKAGE_NAME,
      ),
    ).toEqual(['old-local-plugin', 'old-optional', 'old-dev'])
  })

  it('keeps the requested target and allows a stale mirrored spec to be updated', () => {
    expect(
      mirrorDependencyRemovals(
        {
          dependencies: {
            [SETUP_PACKAGE_NAME]: 'link:/repo/packages/setup',
            'huashu-design': 'github:example/huashu#old',
          },
        },
        mirror ?? { bundles: [], installs: [] },
        SETUP_PACKAGE_NAME,
      ),
    ).toEqual([])
  })
})

describe('resolveHome', () => {
  it('prefers a non-empty DSH_HOME', () => {
    expect(resolveHome({ DSH_HOME: '/harness' }, '/default')).toBe('/harness')
  })

  it('falls back when DSH_HOME is unset or blank', () => {
    expect(resolveHome({}, '/default')).toBe('/default')
    expect(resolveHome({ DSH_HOME: '  ' }, '/default')).toBe('/default')
  })
})

describe('resolveDevHome', () => {
  it('defaults to the resolved live home plus -dev', () => {
    expect(resolveDevHome({ DSH_HOME: '/harness/live' }, '/harness/live')).toBe(
      resolve('/harness/live-dev'),
    )
  })

  it('honors a non-empty DSH_DEV_HOME and treats blank as unset', () => {
    expect(resolveDevHome({ DSH_DEV_HOME: '/sandbox/dev' }, '/harness/live')).toBe(
      resolve('/sandbox/dev'),
    )
    expect(resolveDevHome({ DSH_HOME: '/harness/live', DSH_DEV_HOME: '   ' })).toBe(
      resolve('/harness/live-dev'),
    )
  })

  it('refuses the live home, its ancestors, its descendants, and the Desktop profile', () => {
    for (const unsafe of [
      '/harness/live',
      '/harness',
      '/harness/live/nested',
      '/harness/live/profiles',
      '/harness/live/profiles/dev',
      '/harness/live/profiles/desktop',
      '/harness/live/profiles/desktop/vendor',
    ]) {
      expect(() => assertDevHome('/harness/live', unsafe)).toThrow(/development home/)
    }
    expect(assertDevHome('/harness/live', '/harness/live-dev')).toBe(resolve('/harness/live-dev'))
    expect(assertDevHome('/harness/live', '/sandbox/dev')).toBe(resolve('/sandbox/dev'))
  })
})

describe('devProfilePaths', () => {
  it('points at the development profile under the home', () => {
    expect(devProfilePaths('/harness')).toEqual({
      profileDir: join('/harness', 'profiles', 'dev'),
      manifestPath: join('/harness', 'profiles', 'dev', 'package.json'),
      patchPath: join('/harness', 'profiles', 'dev', 'cordis.patch.yml'),
    })
  })

  it('refuses the desktop profile', () => {
    expect(() => devProfilePaths('/harness', 'desktop')).toThrow(
      /profile "desktop" is managed exclusively by the Desktop application/,
    )
  })
})

describe('reconcilePlan', () => {
  const managed = managedNames(PLUGINS)

  it('switches setup mode to a plugin without leaving the setup selection', () => {
    const plan = reconcilePlan(
      { dependencies: { [SETUP_PACKAGE_NAME]: 'link:/repo/packages/setup' } },
      [SETUP_PACKAGE_NAME],
      '@dsh-studio/plugin-alpha',
      managed,
    )
    expect(plan).toEqual({
      removals: [SETUP_PACKAGE_NAME],
      bundleRemovals: [],
      addition: '@dsh-studio/plugin-alpha',
    })
  })

  it('switches a plugin back to setup mode', () => {
    const plan = reconcilePlan(
      { dependencies: { '@dsh-setup/plugin-alpha': 'link:/repo/packages/plugin-alpha' } },
      ['@dsh-setup/plugin-alpha'],
      SETUP_PACKAGE_NAME,
      managed,
    )
    expect(plan).toEqual({
      removals: ['@dsh-setup/plugin-alpha'],
      bundleRemovals: [],
      addition: SETUP_PACKAGE_NAME,
    })
  })

  it('switches one plugin to another and leaves unrelated dependencies alone', () => {
    const plan = reconcilePlan(
      {
        dependencies: {
          '@dsh-setup/plugin-alpha': 'link:/repo/packages/plugin-alpha',
          'huashu-design': 'github:alchaincyf/huashu-design#abc',
        },
      },
      ['@dsh-setup/plugin-alpha', 'huashu-design'],
      '@dsh-studio/plugin-beta',
      managed,
    )
    expect(plan.removals).toEqual(['@dsh-setup/plugin-alpha'])
    expect(plan.removals).not.toContain('huashu-design')
    expect(plan.bundleRemovals).toEqual([])
  })

  it('reuses the same mode without a removal', () => {
    const plan = reconcilePlan(
      { dependencies: { '@dsh-studio/plugin-alpha': 'link:/repo/packages/plugin-alpha' } },
      ['@dsh-studio/plugin-alpha'],
      '@dsh-studio/plugin-alpha',
      managed,
    )
    expect(plan.removals).toEqual([])
    expect(plan.bundleRemovals).toEqual([])
  })

  it('drops a legacy setup selection and keeps unrelated user bundles', () => {
    const plan = reconcilePlan(
      {
        dependencies: {
          '@dsh-setup/setup': 'link:/repo/packages/setup',
          'huashu-design': 'github:example/huashu#937',
        },
      },
      ['@dsh-setup/setup', 'huashu-design'],
      SETUP_PACKAGE_NAME,
      managed,
    )
    expect(plan.removals).toEqual(['@dsh-setup/setup'])
    expect(plan.bundleRemovals).toEqual([])
    expect(plan.addition).toBe(SETUP_PACKAGE_NAME)
  })

  it('drops a reused legacy plugin beside unrelated bundles', () => {
    const plan = reconcilePlan(
      {
        dependencies: {
          '@dsh-setup/plugin-alpha': 'link:/repo/packages/plugin-alpha',
          'huashu-design': 'github:example/huashu#937',
        },
      },
      ['@dsh-setup/plugin-alpha', 'huashu-design'],
      '@dsh-studio/plugin-beta',
      managed,
    )
    expect(plan.removals).toEqual(['@dsh-setup/plugin-alpha'])
    expect(plan.bundleRemovals).toEqual([])
  })

  it('drops the retired delegation plugin beside unrelated bundles', () => {
    const plan = reconcilePlan(
      {
        dependencies: {
          '@dsh-setup/plugin-delegation-rules': 'github:example/rules#abc',
          'huashu-design': 'github:example/huashu#937',
        },
      },
      ['@dsh-setup/plugin-delegation-rules', 'huashu-design'],
      SETUP_PACKAGE_NAME,
      managed,
    )
    expect(plan.removals).toEqual(['@dsh-setup/plugin-delegation-rules'])
    expect(plan.bundleRemovals).toEqual([])
  })

  it('retires both Nuphus identities when only recorded as dependencies', () => {
    const plan = reconcilePlan(
      {
        dependencies: {
          '@dsh-studio/plugin-nuphus-mcp': '7.0.0-rc2',
          '@dsh-setup/plugin-nuphus-mcp': 'github:example/nuphus#abc',
          '@deepseek-ai/dsh-cua-bundle': '0.2.2-rc.2',
        },
      },
      ['@deepseek-ai/dsh-cua-bundle'],
      SETUP_PACKAGE_NAME,
      managed,
    )
    expect(plan).toEqual({
      removals: ['@dsh-studio/plugin-nuphus-mcp', '@dsh-setup/plugin-nuphus-mcp'],
      bundleRemovals: [],
      addition: SETUP_PACKAGE_NAME,
    })
  })

  it('retires both Nuphus identities when only recorded as bundle selections', () => {
    const plan = reconcilePlan(
      { dependencies: { '@deepseek-ai/dsh-cua-bundle': '0.2.2-rc.2' } },
      [
        '@dsh-studio/plugin-nuphus-mcp',
        '@dsh-setup/plugin-nuphus-mcp',
        '@deepseek-ai/dsh-cua-bundle',
        'huashu-design',
      ],
      '@dsh-studio/plugin-beta',
      managed,
    )
    expect(plan).toEqual({
      removals: [],
      bundleRemovals: ['@dsh-studio/plugin-nuphus-mcp', '@dsh-setup/plugin-nuphus-mcp'],
      addition: '@dsh-studio/plugin-beta',
    })
  })

  it('retires a stale package recorded only in optionalDependencies', () => {
    const plan = reconcilePlan(
      {
        dependencies: { 'keep-dep': '1.0.0' },
        optionalDependencies: {
          '@dsh-studio/plugin-nuphus-mcp': '7.0.0-rc2',
          'keep-optional': '1.0.0',
        },
        devDependencies: { 'keep-dev': '1.0.0' },
      },
      ['@dsh-studio/plugin-nuphus-mcp'],
      SETUP_PACKAGE_NAME,
      managed,
    )
    expect(plan.removals).toEqual(['@dsh-studio/plugin-nuphus-mcp'])
    expect(plan.bundleRemovals).toEqual([])
    expect(plan.removals).not.toContain('keep-optional')
  })

  it('retires a stale package recorded only in devDependencies', () => {
    const plan = reconcilePlan(
      {
        dependencies: { 'keep-dep': '1.0.0' },
        optionalDependencies: { 'keep-optional': '1.0.0' },
        devDependencies: {
          '@dsh-setup/plugin-nuphus-mcp': 'github:example/nuphus#abc',
          'keep-dev': '1.0.0',
        },
      },
      ['@dsh-setup/plugin-nuphus-mcp'],
      SETUP_PACKAGE_NAME,
      managed,
    )
    expect(plan.removals).toEqual(['@dsh-setup/plugin-nuphus-mcp'])
    expect(plan.bundleRemovals).toEqual([])
    expect(plan.removals).not.toContain('keep-dev')
  })
})

describe('patchText', () => {
  const MIXED = [
    '- id: ui-theme',
    "  name: '@deepseek-ai/dsh-client-ui-theme'",
    '  config:',
    '    preference: dark',
    '    disabled: !!js false',
    '- id: hmr',
    "  name: '@deepseek-ai/dsh-hmr'",
    '  config:',
    "    root: ['/old/lib']",
    '# sessions follow',
    '- id: sessions',
    '  name: "@deepseek-ai/dsh-session-persistence"',
    '  config:',
    '    path: !!js dshHomePath("sessions")',
    '',
  ].join('\n')

  it('removes only the owned entry in setup mode and keeps unrelated !!js values', () => {
    const output = patchText(MIXED, 'setup')
    expect(output).not.toContain('@deepseek-ai/dsh-hmr')
    expect(output).toContain('disabled: !!js false')
    expect(output).toContain('path: !!js dshHomePath("sessions")')
    expect(output).toContain('# sessions follow')
  })

  it('replaces the owned entry in plugin mode with an empty watch root', () => {
    const output = patchText(MIXED, 'plugin')
    expect(output).toContain('disabled: !!js false')
    expect(output).toContain('path: !!js dshHomePath("sessions")')
    expect(output.match(/id: hmr/gu)).toHaveLength(1)
    expect(output).not.toContain('/old/lib')
    expect(entries(output).find((entry) => entry.id === 'hmr')).toEqual({
      id: 'hmr',
      name: '@deepseek-ai/dsh-hmr',
      config: { root: [] },
    })
  })

  it('leaves a nested array inside an unrelated tagged value alone', () => {
    const nested = [
      '- id: weird',
      '  name: "@deepseek-ai/dsh-weird"',
      '  config:',
      '    value: !!js |',
      '      []',
      '',
    ].join('\n')
    const output = patchText(nested, 'plugin')
    expect(output).toContain('value: !!js |')
    expect(output).toContain('      []')
    expect(output.match(/id: hmr/gu)).toHaveLength(1)
  })

  it('handles an empty root array that carries an inline comment', () => {
    const output = patchText('[] # local overrides', 'plugin')
    expect(output).toContain('local overrides')
    expect(entries(output)).toHaveLength(1)
  })

  it('finds an owned entry whose id carries an inline comment', () => {
    const commented = [
      '- id: hmr # module watcher',
      '  name: "@deepseek-ai/dsh-hmr"',
      '  config:',
      "    root: ['/old/lib']",
      '',
    ].join('\n')
    expect(patchText(commented, 'setup')).not.toContain('id: hmr')
    const output = patchText(commented, 'plugin')
    expect(output.match(/id: hmr/gu)).toHaveLength(1)
    expect(entries(output).find((entry) => entry.id === 'hmr')).toEqual({
      id: 'hmr',
      name: '@deepseek-ai/dsh-hmr',
      config: { root: [] },
    })
    expect(output).not.toContain('/old/lib')
  })

  it('replaces the shipped empty-array marker and keeps the template comments', () => {
    const template = '# Your patch layer for this dsh profile\n# keep me\n[]\n'
    const output = patchText(template, 'plugin')
    expect(output).toContain('# Your patch layer for this dsh profile')
    expect(output).toContain('# keep me')
    expect(entries(output)).toEqual([
      { id: 'hmr', name: '@deepseek-ai/dsh-hmr', config: { root: [] } },
    ])
  })

  it('is idempotent in plugin mode', () => {
    const once = patchText('[]', 'plugin')
    const twice = patchText(once, 'plugin')
    expect(twice.match(/id: hmr/gu)).toHaveLength(1)
    expect(entries(twice)).toEqual([
      {
        id: 'hmr',
        name: '@deepseek-ai/dsh-hmr',
        config: { root: [] },
      },
    ])
  })

  it('removes the entry when plugin mode switches back to setup mode', () => {
    const withEntry = patchText('[]', 'plugin')
    expect(patchText(withEntry, 'setup')).not.toContain('id: hmr')
  })

  it('keeps an empty patch a valid YAML array for setup mode', () => {
    const onlyEntry = patchText('[]', 'plugin')
    expect(patchText(onlyEntry, 'setup')).toBe('[]\n')
    expect(patchText('', 'setup')).toBe('[]\n')
    expect(entries(patchText('', 'setup'))).toEqual([])
  })

  it('rejects a patch whose first content is not an array', () => {
    expect(() => patchText('id: hmr', 'setup')).toThrow(/not a YAML array/)
  })

  it('removes an entry whose indicator is on its own line', () => {
    const text = [
      '-',
      '  id: hmr',
      '  name: "@deepseek-ai/dsh-hmr"',
      '  config:',
      '    root: ["/old/lib"]',
      '-',
      '  id: x',
      '  name: y',
      '',
    ].join('\n')
    const removed = patchText(text, 'setup')
    expect(removed).not.toContain('@deepseek-ai/dsh-hmr')
    expect(entries(removed)).toEqual([{ id: 'x', name: 'y' }])
    const replaced = patchText(text, 'plugin')
    expect(entries(replaced)).toHaveLength(2)
    expect(entries(replaced)[1]).toMatchObject({ id: 'x' })
  })

  it('keeps an unrelated trailing block scalar identical when appending', () => {
    const text =
      '- id: prompt\n  name: "@deepseek-ai/dsh-prompt"\n  config:\n    prompt: |+\n      Keep this ending\n\n\n'
    const before = entries(text)[0]
    const output = patchText(text, 'plugin')
    expect(entries(output)).toHaveLength(2)
    expect(entries(output)[0]).toEqual(before)
  })

  it('appends to a non-empty flow sequence', () => {
    const flow =
      '[{id: ui-theme, name: "@deepseek-ai/dsh-client-ui-theme", config: {preference: dark}}]'
    const output = patchText(flow, 'plugin')
    const parsed = entries(output)
    expect(parsed).toHaveLength(2)
    expect(parsed[0]).toMatchObject({ id: 'ui-theme' })
    expect(parsed[1]).toMatchObject({
      id: 'hmr',
      config: { root: [] },
    })
  })

  it('replaces and removes an owned item inside a flow sequence', () => {
    const flow =
      '[{id: hmr, name: "@deepseek-ai/dsh-hmr", config: {root: ["/old/lib"]}}, {id: x, name: y}]'
    const replaced = patchText(flow, 'plugin')
    expect(replaced).not.toContain('/old/lib')
    expect(entries(replaced)[0]).toEqual({
      id: 'hmr',
      name: '@deepseek-ai/dsh-hmr',
      config: { root: [] },
    })
    expect(entries(replaced)).toHaveLength(2)
    const removed = patchText(flow, 'setup')
    expect(removed).not.toContain('@deepseek-ai/dsh-hmr')
    expect(entries(removed)).toEqual([{ id: 'x', name: 'y' }])
  })

  it('edits an indented block sequence without corrupting the indicator', () => {
    const indented = [
      '  - id: hmr',
      '    name: "@deepseek-ai/dsh-hmr"',
      '    config:',
      '      root: ["/old/lib"]',
      '  - id: x',
      '    name: y',
      '',
    ].join('\n')
    const removed = patchText(indented, 'setup')
    expect(removed).not.toContain('@deepseek-ai/dsh-hmr')
    expect(entries(removed)).toEqual([{ id: 'x', name: 'y' }])
    const replaced = patchText(indented, 'plugin')
    expect(replaced).not.toContain('  - - id: hmr')
    expect(entries(replaced)).toHaveLength(2)
  })

  it('handles an indicator that carries a comment', () => {
    const commented = [
      '- # module watcher',
      '  id: hmr',
      '  name: "@deepseek-ai/dsh-hmr"',
      '  config:',
      '    root: ["/old/lib"]',
      '- id: x',
      '  name: y',
      '',
    ].join('\n')
    const removed = patchText(commented, 'setup')
    expect(removed).not.toContain('@deepseek-ai/dsh-hmr')
    expect(entries(removed)).toEqual([{ id: 'x', name: 'y' }])
    const replaced = patchText(commented, 'plugin')
    expect(entries(replaced)).toHaveLength(2)
    expect(entries(replaced)[1]).toEqual({ id: 'x', name: 'y' })
  })

  it('handles an anchored indicator', () => {
    const anchored = [
      '- &watcher',
      '  id: hmr',
      '  name: "@deepseek-ai/dsh-hmr"',
      '  config:',
      '    root: ["/old/lib"]',
      '- id: x',
      '  name: y',
      '',
    ].join('\n')
    const removed = patchText(anchored, 'setup')
    expect(removed).not.toContain('@deepseek-ai/dsh-hmr')
    expect(entries(removed)).toEqual([{ id: 'x', name: 'y' }])
    const replaced = patchText(anchored, 'plugin')
    expect(entries(replaced)).toHaveLength(2)
  })

  it('appends to a flow sequence that already ends with a comma', () => {
    const flow = '[{id: x, name: y},]'
    const output = patchText(flow, 'plugin')
    expect(output).not.toContain(',,')
    expect(entries(output)).toHaveLength(2)
  })

  it('does not treat a comma inside a trailing comment as a separator', () => {
    const flow = '[{id: x, name: y} # keep x,\n]'
    const output = patchText(flow, 'plugin')
    expect(output).toContain('# keep x,')
    expect(entries(output)).toHaveLength(2)
  })

  it('appends before a document terminator', () => {
    const terminated = '- id: x\n  name: y\n...\n'
    const output = patchText(terminated, 'plugin')
    const parsed = entries(output)
    expect(parsed).toHaveLength(2)
    expect(parsed[0]).toEqual({ id: 'x', name: 'y' })
  })
})

describe('patchBaseText', () => {
  const DESKTOP = '- id: ui-chat\n  name: "@deepseek-ai/dsh-client-ui-chat"\n'
  const OWN = [
    '- id: locale',
    '  name: "@deepseek-ai/dsh-client-locale"',
    '  config:',
    '    preference: en',
    '- id: ui-settings-general',
    '  name: "@deepseek-ai/dsh-client-ui-settings-general"',
    '  config:',
    '    welcomeNoticeVersion: 2026-09-28.1',
    '',
  ].join('\n')

  it('seeds a development patch with no entries of its own from the desktop patch', () => {
    expect(patchBaseText('# template\n[]\n', DESKTOP)).toBe(DESKTOP)
    expect(patchBaseText('', DESKTOP)).toBe(DESKTOP)
    expect(patchBaseText(undefined, DESKTOP)).toBe(DESKTOP)
    expect(patchBaseText('[] # local overrides\n', DESKTOP)).toBe(DESKTOP)
  })

  it('keeps browser-owned language and notice acknowledgement beside the current Desktop patch', () => {
    const existing = `${DESKTOP}${OWN}`
    const currentDesktop = `${DESKTOP}- id: later\n  name: y\n`
    const merged = entries(patchBaseText(existing, currentDesktop) ?? '')
    expect(merged).toContainEqual({ id: 'later', name: 'y' })
    expect(merged).toContainEqual({
      id: 'locale',
      name: '@deepseek-ai/dsh-client-locale',
      config: { preference: 'en' },
    })
    expect(merged).toContainEqual({
      id: 'ui-settings-general',
      name: '@deepseek-ai/dsh-client-ui-settings-general',
      config: { welcomeNoticeVersion: '2026-09-28.1' },
    })
  })

  it('fills missing browser-owned settings into an empty Desktop copy', () => {
    const merged = entries(patchBaseText(OWN, '[]\n') ?? '')
    expect(merged).toEqual(entries(OWN))
  })

  it('lets an explicit Desktop value win over the old development value', () => {
    const desktop = [
      '- id: locale',
      '  name: "@deepseek-ai/dsh-client-locale"',
      '  config:',
      '    preference: ru',
      '',
    ].join('\n')
    const merged = entries(patchBaseText(OWN, desktop) ?? '')
    expect(merged.filter((row) => row.id === 'locale')).toEqual([
      {
        id: 'locale',
        name: '@deepseek-ai/dsh-client-locale',
        config: { preference: 'ru' },
      },
    ])
  })

  it('keeps other Desktop fields while filling only the missing browser-owned field', () => {
    const desktop = [
      '- id: ui-settings-general',
      '  name: "@deepseek-ai/dsh-client-ui-settings-general"',
      '  config:',
      '    other: keep',
      '',
    ].join('\n')
    const merged = entries(patchBaseText(OWN, desktop) ?? '')
    expect(merged).toContainEqual({
      id: 'ui-settings-general',
      name: '@deepseek-ai/dsh-client-ui-settings-general',
      config: { other: 'keep', welcomeNoticeVersion: '2026-09-28.1' },
    })
  })

  it('does not carry unrelated development entries into the Desktop copy', () => {
    const existing = [
      DESKTOP,
      '- id: ui-theme',
      '  name: "@deepseek-ai/dsh-client-ui-theme"',
      '  config:',
      '    preference: light',
      '',
    ].join('\n')
    const merged = entries(patchBaseText(existing, DESKTOP) ?? '')
    expect(merged).toEqual(entries(DESKTOP))
  })

  it('falls back to the existing text without a desktop profile', () => {
    expect(patchBaseText('# template\n[]\n', undefined)).toBe('# template\n[]\n')
    expect(patchBaseText(undefined, undefined)).toBeUndefined()
  })

  it('rejects a development patch that is not a YAML array', () => {
    expect(() => patchBaseText('id: x\n', undefined)).toThrow(/not a YAML array/)
    expect(() => patchBaseText(DESKTOP, 'id: x\n')).toThrow(/not a YAML array/)
  })
})

describe('command arguments', () => {
  it('boots the host without opening a browser', () => {
    expect(hostArgs()).toEqual(['--profile', 'dev', '--no-open'])
  })

  it('creates the profile from the web template and exits', () => {
    expect(initArgs()).toEqual([
      '--profile',
      'dev',
      '--from-default-profile',
      'web',
      '--dump-config',
    ])
  })

  it('installs and removes through the CLI plugin command', () => {
    expect(installArgs('dev', 'link:/repo/packages/plugin-alpha')).toEqual([
      'plugin',
      '--profile',
      'dev',
      'add',
      'link:/repo/packages/plugin-alpha',
    ])
    expect(removeArgs('dev', SETUP_PACKAGE_NAME)).toEqual([
      'plugin',
      '--profile',
      'dev',
      'remove',
      SETUP_PACKAGE_NAME,
    ])
  })
})

describe('cliDisplay', () => {
  it('names the source, the resolved line and the reported version', () => {
    expect(
      cliDisplay({
        commandLine: 'pnpm dlx @deepseek-ai/dsh@0.2.2-rc.2',
        executable: 'x',
        source: 'dlx',
      }),
    ).toBe('Harness CLI (dlx): pnpm dlx @deepseek-ai/dsh@0.2.2-rc.2')
    expect(
      cliDisplay(
        { commandLine: 'dsh.cmd', executable: 'dsh.cmd', source: 'installed' },
        '0.2.2-rc.5',
      ),
    ).toBe('Harness CLI (installed): dsh.cmd (version 0.2.2-rc.5)')
  })
})

describe('recompositionTrigger', () => {
  it('returns the full patch with one standalone comment and keeps the last value', () => {
    expect(recompositionTrigger('- id: x\n  config:\n    preference: dark')).toBe(
      '- id: x\n  config:\n    preference: dark\n# dev rebuild 1\n',
    )
    expect(recompositionTrigger('[]\n')).toBe('[]\n# dev rebuild 1\n')
    expect(recompositionTrigger('')).toBe('# dev rebuild 1\n')
  })

  it('replaces the previous trigger on each rebuild and continues its number', () => {
    const first = recompositionTrigger('- id: x\n')
    expect(first).toBe('- id: x\n# dev rebuild 1\n')
    const second = recompositionTrigger(first)
    expect(second).toBe('- id: x\n# dev rebuild 2\n')
    expect(second.match(/# dev rebuild/gu)).toHaveLength(1)
  })

  it('folds legacy stacked triggers into one above the highest, keeping YAML and user comments', () => {
    const legacy = [
      '- id: keep # user comment',
      '# dev rebuild 2',
      '',
      '# dev rebuild 9  ',
      '  disabled: true # nested',
      '  # dev rebuild 99',
      '# user note',
      '',
    ].join('\n')
    expect(recompositionTrigger(legacy)).toBe(
      [
        '- id: keep # user comment',
        '',
        '  disabled: true # nested',
        '  # dev rebuild 99',
        '# user note',
        '# dev rebuild 10',
        '',
      ].join('\n'),
    )
  })

  it('continues above an existing marker after a restart and handles CRLF', () => {
    const restarted = recompositionTrigger('- id: x\n# dev rebuild 1\n')
    expect(restarted).toBe('- id: x\n# dev rebuild 2\n')
    expect(recompositionTrigger('a: 1\r\n# dev rebuild 4\r\n')).toBe('a: 1\r\n# dev rebuild 5\n')
    expect(recompositionTrigger('a: 1\n# dev rebuild 4\nb: 2')).toBe(
      'a: 1\nb: 2\n# dev rebuild 5\n',
    )
  })
})

describe('classifyArtifacts', () => {
  it('classifies client, host, both and nothing', () => {
    expect(classifyArtifacts(['packages/a/lib/client.js'])).toBe('client')
    expect(classifyArtifacts(['packages/a/lib/index.js'])).toBe('host')
    expect(classifyArtifacts(['packages/a/lib/index.js', 'packages/a/lib/client.js'])).toBe('both')
    expect(classifyArtifacts([])).toBe('none')
  })

  it('ignores declarations, maps and files outside lib', () => {
    expect(classifyArtifacts(['packages/a/lib/index.d.ts', 'packages/a/lib/index.js.map'])).toBe(
      'none',
    )
    expect(classifyArtifacts(['packages/a/src/index.ts'])).toBe('none')
  })

  it('accepts Windows separators', () => {
    expect(classifyArtifacts(['packages\\a\\lib\\index.js'])).toBe('host')
  })

  it('treats a nested module named client.js as host code', () => {
    expect(classifyArtifacts(['packages/a/lib/host/client.js'])).toBe('host')
    expect(classifyArtifacts(['packages/a/lib/client.js'])).toBe('client')
  })
})

describe('reviewActivity', () => {
  function withRunStore(check: (root: string) => void): void {
    const root = mkdtempSync(join(tmpdir(), 'dsh-dev-reviews-'))
    try {
      mkdirSync(join(root, '.dsh', 'workflows', 'runs'), { recursive: true })
      check(root)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }

  it('holds for every review definition in both live statuses', () => {
    withRunStore((root) => {
      const ids: string[] = []
      for (const definition of ['task-review', 'spec-review', 'integration-review']) {
        for (const status of ['running', 'blocked']) {
          const id = `run-${definition}-${status}`
          storeRun(root, id, { definition: { id: definition }, status })
          ids.push(id)
        }
      }
      const activity = reviewActivity(root)
      expect(activity.hold).toBe(true)
      expect(activity.runs).toEqual([...ids].sort())
      expect(activity.problem).toBeUndefined()
    })
  })

  it('ignores inactive statuses, unrelated workflows, and foreign workspaces', () => {
    withRunStore((root) => {
      for (const status of ['completed', 'failed', 'cancelled', 'interrupted']) {
        storeRun(root, `run-${status}`, { status })
      }
      storeRun(root, 'run-verify', { definition: { id: 'verify' } })
      storeRun(root, 'run-foreign', { workspaceKey: '/elsewhere/checkout' })
      const activity = reviewActivity(root)
      expect(activity.hold).toBe(false)
      expect(activity.runs).toEqual([])
    })
  })

  it('counts a live review from another session', () => {
    withRunStore((root) => {
      storeRun(root, 'run-a', { session: 'other-session' })
      storeRun(root, 'run-b', { session: 'this-session', status: 'blocked' })
      expect(reviewActivity(root).runs).toEqual(['run-a', 'run-b'])
    })
  })

  it('matches the checkout with either separator, a trailing slash, and Windows case', () => {
    withRunStore((root) => {
      const slashed = root.replaceAll('\\', '/')
      storeRun(root, 'run-a', { workspaceKey: `${slashed}/` })
      if (process.platform === 'win32') {
        storeRun(root, 'run-b', { workspaceKey: slashed.toUpperCase() })
      }
      expect(reviewActivity(root).runs).toEqual(
        process.platform === 'win32' ? ['run-a', 'run-b'] : ['run-a'],
      )
    })
  })

  it('treats absent storage as no activity', () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-dev-reviews-'))
    try {
      expect(reviewActivity(root)).toEqual({ hold: false, runs: [] })
      expect(reviewActivity(root, ['run-a'])).toEqual({ hold: false, runs: [] })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('ignores temporary files and other non-run files', () => {
    withRunStore((root) => {
      const runs = join(root, '.dsh', 'workflows', 'runs')
      writeFileSync(join(runs, 'run-a.json.1234.abcd.tmp'), '{"status":"running"}\n', 'utf8')
      writeFileSync(join(runs, 'notes.txt'), '{"status":"running"}\n', 'utf8')
      expect(reviewActivity(root).hold).toBe(false)
      storeRun(root, 'run-a')
      expect(reviewActivity(root).runs).toEqual(['run-a'])
    })
  })

  it('reports an unreadable record and keeps the live review visible', () => {
    withRunStore((root) => {
      storeRun(root, 'run-a')
      mkdirSync(join(root, '.dsh', 'workflows', 'runs', 'run-bad.json'))
      writeFileSync(join(root, '.dsh', 'workflows', 'runs', 'run-torn.json'), '{', 'utf8')
      const activity = reviewActivity(root)
      expect(activity.hold).toBe(true)
      expect(activity.runs).toEqual(['run-a'])
      expect(activity.problem).toContain('run-bad.json')
      rmSync(join(root, '.dsh', 'workflows', 'runs', 'run-bad.json'), { recursive: true })
      rmSync(join(root, '.dsh', 'workflows', 'runs', 'run-torn.json'))
      expect(reviewActivity(root)).toEqual({ hold: true, runs: ['run-a'] })
    })
  })

  it('holds a change-intake run only while its spec review or approval is due', () => {
    withRunStore((root) => {
      const authoring = ['requirements', 'architecture', 'interface', 'create-change', 'spec']
      const steps = (overrides: Record<string, string>) =>
        [...authoring, 'spec-review', 'approval'].map((id) => ({
          id,
          state: overrides[id] ?? 'open',
        }))
      const authored = Object.fromEntries(authoring.map((id) => [id, 'done']))
      storeRun(root, 'run-authoring', { definition: { id: 'change-intake' }, steps: steps({}) })
      storeRun(root, 'run-review', {
        definition: { id: 'change-intake' },
        steps: steps({ ...authored, 'spec-review': 'open' }),
      })
      storeRun(root, 'run-approval', {
        definition: { id: 'change-intake' },
        steps: steps({ ...authored, 'spec-review': 'done', approval: 'blocked' }),
      })
      expect(reviewActivity(root).runs).toEqual(['run-approval', 'run-review'])
    })
  })

  it('rechecks known runs only, then rescans once they clear', () => {
    withRunStore((root) => {
      storeRun(root, 'run-a')
      storeRun(root, 'run-b')
      expect(reviewActivity(root, ['run-a']).runs).toEqual(['run-a'])
      storeRun(root, 'run-a', { status: 'completed' })
      expect(reviewActivity(root, ['run-a']).runs).toEqual(['run-b'])
      storeRun(root, 'run-b', { status: 'completed' })
      expect(reviewActivity(root, ['run-a', 'run-b'])).toEqual({ hold: false, runs: [] })
    })
  })
})

const FAKE_CLI = [
  "import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'",
  "import { spawn } from 'node:child_process'",
  "import { join } from 'node:path'",
  '',
  'const args = process.argv.slice(2)',
  'const home = process.env.DSH_HOME',
  "const profileDir = join(home, 'profiles', 'dev')",
  "const manifestPath = join(profileDir, 'package.json')",
  "const patchPath = join(profileDir, 'cordis.patch.yml')",
  '',
  'function readManifest() {',
  '  if (!existsSync(manifestPath)) {',
  "    return { name: 'dsh-profile-dev', private: true, dependencies: {}, dsh: { profile: { bundles: [] } } }",
  '  }',
  "  return JSON.parse(readFileSync(manifestPath, 'utf8'))",
  '}',
  'function writeManifest(m) {',
  '  mkdirSync(profileDir, { recursive: true })',
  "  writeFileSync(manifestPath, JSON.stringify(m, null, 2) + '\\n')",
  '}',
  '',
  "if (args.includes('--version')) {",
  "  console.log('0.0.0-test')",
  '  process.exit(0)',
  '}',
  "if (args[0] === '--profile' && args.includes('--dump-config')) {",
  '  const m = readManifest()',
  '  m.dsh = m.dsh || {}',
  '  m.dsh.profile = m.dsh.profile || {}',
  "  m.dsh.profile.bundles = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']",
  '  writeManifest(m)',
  '  if (!existsSync(patchPath)) {',
  '    mkdirSync(profileDir, { recursive: true })',
  "    writeFileSync(patchPath, '# template\\n[]\\n')",
  '  }',
  '  process.exit(0)',
  '}',
  "if (args[0] === 'plugin') {",
  '  const action = args[3]',
  '  const spec = args[4]',
  '  const m = readManifest()',
  '  m.dependencies = m.dependencies || {}',
  '  m.dsh = m.dsh || {}',
  '  m.dsh.profile = m.dsh.profile || {}',
  '  m.dsh.profile.bundles = m.dsh.profile.bundles || []',
  "  if (action === 'add') {",
  "    if ((spec.startsWith('file:') || spec.startsWith('link:')) && !existsSync(spec.slice(5))) {",
  "      console.error('missing source: ' + spec)",
  '      process.exit(1)',
  '    }',
  "    if (!spec.startsWith('link:')) {",
  "      const log = join(process.env.FAKE_STATE_DIR, 'installs.txt')",
  "      const existing = existsSync(log) ? readFileSync(log, 'utf8') : ''",
  "      writeFileSync(log, existing + spec + '\\n')",
  '      if (spec === process.env.FAKE_GIT_BUNDLE_SPEC) {',
  "        const name = process.env.FAKE_GIT_BUNDLE_NAME || 'pinned-bundle'",
  '        m.dependencies[name] = spec',
  '        writeManifest(m)',
  '      }',
  '      process.exit(0)',
  '    }',
  '    const dir = spec.slice(5)',
  "    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))",
  '    m.dependencies[pkg.name] = spec',
  '    if (!m.dsh.profile.bundles.includes(pkg.name)) m.dsh.profile.bundles.push(pkg.name)',
  "  } else if (action === 'remove') {",
  "    const fields = ['dependencies', 'optionalDependencies', 'devDependencies']",
  '    for (const field of fields) {',
  '      if (m[field] && Object.prototype.hasOwnProperty.call(m[field], spec)) {',
  '        delete m[field][spec]',
  '        m.dsh.profile.bundles = m.dsh.profile.bundles.filter(function (name) { return name !== spec })',
  '        writeManifest(m)',
  '        process.exit(0)',
  '      }',
  '    }',
  "    console.error('ERR_PNPM_CANNOT_REMOVE_MISSING_DEPS Cannot remove ' + spec + ': it is not listed in dependencies')",
  '    process.exit(1)',
  '  }',
  '  writeManifest(m)',
  '  process.exit(0)',
  '}',
  '',
  "const port = process.env.FAKE_PORT || '31999'",
  "writeFileSync(join(process.env.FAKE_STATE_DIR, 'host-home.txt'), home || '')",
  "writeFileSync(join(process.env.FAKE_STATE_DIR, 'host-profile.txt'), process.env.DSH_PROFILE || '')",
  "writeFileSync(join(process.env.FAKE_STATE_DIR, 'host-profile-dir.txt'), process.env.DSH_PROFILE_DIR || '')",
  "const grandchild = spawn(process.execPath, [join(process.env.FAKE_STATE_DIR, 'fake-grandchild.mjs')], { stdio: 'ignore', detached: process.platform === 'win32' })",
  "writeFileSync(join(process.env.FAKE_STATE_DIR, 'host.pid'), String(process.pid))",
  "writeFileSync(join(process.env.FAKE_STATE_DIR, 'grandchild.pid'), String(grandchild.pid))",
  "console.log('dsh web: http://127.0.0.1:' + port + '/')",
  "if (process.env.FAKE_HOST_MODE === 'exit-now') process.exit(0)",
  "const stopFile = join(process.env.FAKE_STATE_DIR, 'stop')",
  'setInterval(function () { if (existsSync(stopFile)) process.exit(0) }, 50)',
  '',
].join('\n')

interface Harness {
  root: string
  home: string
  devHome: string
  stateDir: string
  pluginDir: string
  setupPackageDir: string
  env: NodeJS.ProcessEnv
  logs: string[]
  genLog: string
  cliLine: string
  watcherCommand: string
  genCommand: string
  packages: WorkspacePackage[]
  cleanup: () => void
}

function createHarness(): Harness {
  const root = mkdtempSync(join(tmpdir(), 'dsh-dev-loop-'))
  const home = join(root, 'home')
  const devHome = join(root, 'home-dev')
  const stateDir = join(root, 'state')
  mkdirSync(stateDir, { recursive: true })
  writeFileSync(
    join(stateDir, 'fake-grandchild.mjs'),
    "import { existsSync } from 'node:fs'\nconst stop = process.env.FAKE_STATE_DIR + '/stop'\nsetInterval(function () { if (existsSync(stop)) process.exit(0) }, 50)\n",
    'utf8',
  )
  const pluginDir = join(root, 'packages', 'plugin-alpha')
  mkdirSync(join(pluginDir, 'lib'), { recursive: true })
  writeFileSync(
    join(pluginDir, 'package.json'),
    JSON.stringify({ name: '@dsh-studio/plugin-alpha', version: '0.54.0' }),
    'utf8',
  )
  writeFileSync(join(pluginDir, 'lib', 'index.js'), '// host\n', 'utf8')
  writeFileSync(join(pluginDir, 'lib', 'client.js'), '// client\n', 'utf8')
  const setupPackageDir = join(root, 'packages', 'setup')
  mkdirSync(setupPackageDir, { recursive: true })
  writeFileSync(
    join(setupPackageDir, 'package.json'),
    JSON.stringify({ name: '@dsh-studio/setup', version: '0.54.0' }),
    'utf8',
  )
  writeFileSync(
    join(setupPackageDir, 'cordis.patch.yml'),
    [
      '- insert:',
      '    - id: dsh-studio-hindsight',
      '      name: "@dsh-studio/plugin-hindsight"',
      '    - id: dsh-studio-workflows',
      '      name: "@dsh-studio/plugin-workflows"',
      '',
    ].join('\n'),
    'utf8',
  )
  const desktopDir = join(home, 'profiles', 'desktop')
  mkdirSync(desktopDir, { recursive: true })
  writeFileSync(
    join(desktopDir, 'package.json'),
    `${JSON.stringify(
      {
        name: 'dsh-profile-desktop',
        private: true,
        dependencies: {
          '@dsh-setup/setup': 'github:example/setup#abc&path:/packages/setup',
          'huashu-design': 'github:example/huashu#937',
          'registry-plugin': '1.2.3',
          '@dsh-setup/plugin-delegation-rules': 'github:example/rules#abc',
        },
        dsh: {
          profile: {
            bundles: [
              '@deepseek-ai/dsh-base',
              '@deepseek-ai/dsh-web-app',
              '@deepseek-ai/dsh-experimental-session-search',
              'huashu-design',
              '@dsh-setup/plugin-delegation-rules',
              '@dsh-setup/setup',
            ],
          },
        },
      },
      null,
      2,
    )}\n`,
    'utf8',
  )
  writeFileSync(
    join(desktopDir, 'cordis.patch.yml'),
    '- id: ui-chat\n  name: "@deepseek-ai/dsh-client-ui-chat"\n  config:\n    transcriptView: standard\n',
    'utf8',
  )
  const fakeCli = join(root, 'fake-cli.mjs')
  writeFileSync(fakeCli, FAKE_CLI, 'utf8')
  const fakeWatcher = join(root, 'fake-watcher.mjs')
  writeFileSync(
    fakeWatcher,
    [
      "import { writeFileSync } from 'node:fs'",
      "import { join } from 'node:path'",
      "writeFileSync(join(process.env.FAKE_STATE_DIR, 'watcher.pid'), String(process.pid))",
      'setInterval(function () {}, 1000)',
      '',
    ].join('\n'),
    'utf8',
  )
  const fakeGen = join(root, 'fake-gen.mjs')
  writeFileSync(
    fakeGen,
    [
      "import { appendFileSync, existsSync } from 'node:fs'",
      "import { join } from 'node:path'",
      'const state = process.env.FAKE_STATE_DIR',
      "appendFileSync(join(state, 'gen.log'), 'gen\\n')",
      "if (existsSync(join(state, 'gen.fail'))) {",
      "  console.error('gen failed for the test')",
      '  process.exit(1)',
      '}',
      '',
    ].join('\n'),
    'utf8',
  )
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DSH_HOME: home,
    DSH_CLI: `${quoteShellArgument(process.execPath)} ${quoteShellArgument(fakeCli)}`,
    FAKE_STATE_DIR: stateDir,
  }
  return {
    root,
    home,
    devHome,
    stateDir,
    pluginDir,
    setupPackageDir,
    env,
    logs: [],
    genLog: join(stateDir, 'gen.log'),
    cliLine: env.DSH_CLI ?? '',
    watcherCommand: `${quoteShellArgument(process.execPath)} ${quoteShellArgument(fakeWatcher)}`,
    genCommand: `${quoteShellArgument(process.execPath)} ${quoteShellArgument(fakeGen)}`,
    packages: [
      {
        dir: pluginDir,
        relativeDir: 'packages/plugin-alpha',
        manifest: { name: '@dsh-studio/plugin-alpha', version: '0.54.0' },
      },
    ],
    cleanup: () => {
      try {
        rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      } catch {
        // A temp directory one surviving process still holds is left to the OS.
      }
    },
  }
}

async function waitFor(predicate: () => boolean, timeoutMs = 15_000): Promise<void> {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs)
      throw new Error('timed out waiting for the development host')
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

/** Write one stored workflow run under a checkout for the runner's scheduling read. */
function storeRun(root: string, id: string, fields: Record<string, unknown> = {}): void {
  const directory = join(root, '.dsh', 'workflows', 'runs')
  mkdirSync(directory, { recursive: true })
  writeFileSync(
    join(directory, `${id}.json`),
    `${JSON.stringify(
      {
        v: 1,
        id,
        workspaceKey: root.replaceAll('\\', '/'),
        status: 'running',
        definition: { id: 'task-review' },
        session: 'session-a',
        steps: [],
        ...fields,
      },
      null,
      2,
    )}\n`,
    'utf8',
  )
}

function genCount(harness: Harness): number {
  if (!existsSync(harness.genLog)) return 0
  return readFileSync(harness.genLog, 'utf8')
    .split('\n')
    .filter((line) => line !== '').length
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function waitDead(pid: number, timeoutMs = 5000): Promise<boolean> {
  const started = Date.now()
  while (alive(pid)) {
    if (Date.now() - started > timeoutMs) return false
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  return true
}

function readPid(harness: Harness, name: string): number {
  return Number(readFileSync(join(harness.stateDir, name), 'utf8'))
}

async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address !== null ? address.port : 0
  await new Promise<void>((resolve) => server.close(() => resolve()))
  return port
}

/** Ask every fixture process to exit through a shared stop file, never by a stored numeric pid. */
async function stopFixtures(harness: Harness): Promise<void> {
  writeFileSync(join(harness.stateDir, 'stop'), 'stop\n', 'utf8')
  for (const name of ['host.pid', 'grandchild.pid']) {
    const file = join(harness.stateDir, name)
    if (!existsSync(file)) continue
    const pid = Number(readFileSync(file, 'utf8'))
    if (Number.isInteger(pid) && pid > 0) await waitDead(pid, 3000)
    rmSync(file, { force: true })
  }
}

/** Forget a fixture pid once its death is confirmed, so no later teardown can signal a reused pid. */
function retirePid(harness: Harness, name: string): void {
  const file = join(harness.stateDir, name)
  if (existsSync(file)) rmSync(file, { force: true })
}

interface ActiveRun {
  controller?: AbortController
  run?: Promise<number>
}

/** Abort and await every run, stop fixture processes by stop file, then remove the temp tree. */
async function teardown(harness: Harness, running: readonly ActiveRun[]): Promise<void> {
  for (const entry of running) entry.controller?.abort()
  for (const entry of running) {
    if (entry.run !== undefined) {
      try {
        await entry.run
      } catch {
        // A failed expectation must not skip the process cleanup.
      }
    }
  }
  await stopFixtures(harness)
  harness.cleanup()
}

describe('runDev (fake CLI, no Harness installation)', () => {
  it('links a plugin, prints the exact CLI line and URL, and runs no gen in plugin mode', async () => {
    const harness = createHarness()
    const port = await freePort()
    harness.env.FAKE_PORT = String(port)
    const entry: ActiveRun = { controller: new AbortController() }
    const running: ActiveRun[] = [entry]
    try {
      entry.run = runDev({
        argv: ['--plugin', 'plugin-alpha'],
        env: harness.env,
        cwd: harness.root,
        home: harness.home,
        packages: harness.packages,
        hindsight: false,
        gitBundles: [],
        runtimeVersion: '0.0.0',
        genCommand: harness.genCommand,
        watcherCommand: harness.watcherCommand,
        log: (line) => harness.logs.push(line),
        signal: entry.controller?.signal,
      })
      await waitFor(() => harness.logs.includes(`development page: http://127.0.0.1:${port}/`))
      const manifest = JSON.parse(
        readFileSync(join(harness.devHome, 'profiles', 'dev', 'package.json'), 'utf8'),
      ) as { dependencies: Record<string, string>; dsh: { profile: { bundles: string[] } } }
      expect(manifest.dependencies['@dsh-studio/plugin-alpha']).toBe(
        `link:${harness.pluginDir.replaceAll('\\', '/')}`,
      )
      expect(manifest.dsh.profile.bundles).toEqual([
        '@deepseek-ai/dsh-base',
        '@deepseek-ai/dsh-web-app',
        '@deepseek-ai/dsh-experimental-session-search',
        'huashu-design',
        '@dsh-studio/plugin-alpha',
      ])
      const patch = readFileSync(
        join(harness.devHome, 'profiles', 'dev', 'cordis.patch.yml'),
        'utf8',
      )
      expect(patch).toContain('- id: ui-chat')
      expect(patch).toContain('- id: hmr')
      expect(patch).toContain('root: []')
      expect(patch).not.toContain(harness.pluginDir.replaceAll('\\', '/'))
      expect(readFileSync(join(harness.stateDir, 'installs.txt'), 'utf8')).toContain(
        'github:example/huashu#937',
      )
      // A registry dependency is installed by naming it with its range; a bare
      // version would otherwise resolve to the wrong package.
      expect(readFileSync(join(harness.stateDir, 'installs.txt'), 'utf8').split('\n')).toContain(
        'registry-plugin@1.2.3',
      )
      expect(manifest.dependencies).not.toHaveProperty('@dsh-setup/plugin-delegation-rules')
      expect(harness.logs).toContain(
        `Harness CLI (override): ${harness.cliLine} (version 0.0.0-test)`,
      )
      expect(() => readFileSync(harness.genLog, 'utf8')).toThrow()
      entry.controller?.abort()
      expect(await entry.run).toBe(130)
      const hostPid = readPid(harness, 'host.pid')
      expect(await waitDead(hostPid)).toBe(true)
      retirePid(harness, 'host.pid')
      const grandchildPid = readPid(harness, 'grandchild.pid')
      expect(await waitDead(grandchildPid)).toBe(true)
      retirePid(harness, 'grandchild.pid')
    } finally {
      await teardown(harness, running)
    }
  }, 30_000)

  it('installs and selects the dsh.json pinned bundles in the setup dev profile', async () => {
    const harness = createHarness()
    const port = await freePort()
    const spec = 'github:QingYunA/answer-me-with-html#0cb929d89232ab64a70c96620410f026a43b087a'
    harness.env.FAKE_PORT = String(port)
    harness.env.FAKE_GIT_BUNDLE_SPEC = spec
    harness.env.FAKE_GIT_BUNDLE_NAME = 'answer-me-with-html'
    const entry: ActiveRun = { controller: new AbortController() }
    const running: ActiveRun[] = [entry]
    try {
      entry.run = runDev({
        argv: [],
        env: harness.env,
        cwd: harness.root,
        home: harness.home,
        packages: harness.packages,
        hindsight: false,
        setupPackageDir: harness.setupPackageDir,
        runtimeVersion: '0.0.0',
        genCommand: harness.genCommand,
        watcherCommand: harness.watcherCommand,
        log: (line) => harness.logs.push(line),
        signal: entry.controller?.signal,
      })
      await waitFor(() => harness.logs.includes(`development page: http://127.0.0.1:${port}/`))
      const manifest = JSON.parse(
        readFileSync(join(harness.devHome, 'profiles', 'dev', 'package.json'), 'utf8'),
      ) as { dependencies: Record<string, string>; dsh: { profile: { bundles: string[] } } }
      expect(manifest.dependencies['answer-me-with-html']).toBe(spec)
      expect(readFileSync(join(harness.stateDir, 'installs.txt'), 'utf8').split('\n')).toContain(
        spec,
      )
      const bundles = manifest.dsh.profile.bundles
      expect(bundles).toContain('answer-me-with-html')
      expect(bundles.at(-1)).toBe('@dsh-studio/setup')
      expect(bundles.indexOf('answer-me-with-html')).toBeLessThan(
        bundles.indexOf('@dsh-studio/setup'),
      )
      expect(harness.logs).toContain(`installing pinned bundle ${spec} into the dev profile`)
      entry.controller?.abort()
      expect(await entry.run).toBe(130)
      const hostPid = readPid(harness, 'host.pid')
      expect(await waitDead(hostPid)).toBe(true)
      retirePid(harness, 'host.pid')
      const grandchildPid = readPid(harness, 'grandchild.pid')
      expect(await waitDead(grandchildPid)).toBe(true)
      retirePid(harness, 'grandchild.pid')
    } finally {
      await teardown(harness, running)
    }
  }, 30_000)

  it('runs the host in a dedicated home with copied settings and no Desktop session state', async () => {
    const harness = createHarness()
    const port = await freePort()
    harness.env.FAKE_PORT = String(port)
    harness.env.DSH_PROFILE = 'desktop'
    harness.env.DSH_PROFILE_DIR = join(harness.home, 'profiles', 'desktop')
    const liveFiles: Record<string, string> = {
      '.credentials.yaml': 'refs:\n  DEEPSEEK_API_KEY: test\n',
      '.env': 'TEST_SETTING=live\n',
      'AGENTS.md': '# Live instructions\n',
      'cordis.patch.yml': '- id: home-setting\n  disabled: false\n',
      'skills/demo/SKILL.md': '---\nname: demo\n---\n',
      'sessions/ws/session-live/session.v4.jsonl.zstd': 'desktop-session\n',
      'storages/workspace.json': '{"desktop":true}\n',
      'attachments/a.bin': 'attachment\n',
      'cache/cache.bin': 'cache\n',
      'logs/host.log': 'log\n',
      'llm-deepseek/files-v3.json': '{}\n',
      '.anonymous-user-id': 'desktop-id\n',
      '.dsh-setup-telegram.json': '{}\n',
      'hindsight-export.json': '{}\n',
      '.dsh-studio-backups/backup.txt': 'backup\n',
      'profiles/desktop/.dsh-setup-question-timeout.json': '{"timed":true}\n',
      'profiles/desktop/cordis.yml': '# desktop cordis\n[]\n',
      'profiles/desktop/pnpm-workspace.yaml': 'packages:\n  - .\n',
      'profiles/desktop/.npmrc': 'strict-peer-dependencies=false\n',
      'profiles/desktop/node_modules/dep/index.js': 'module.exports = 1\n',
      'profiles/desktop/.plugin-manager/logs/log.txt': 'manager\n',
      'profiles/dev/package.json': '{"name":"old-live-dev"}\n',
    }
    for (const [relative, content] of Object.entries(liveFiles)) {
      const path = join(harness.home, relative)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, content, 'utf8')
    }
    const desktopManifestPath = join(harness.home, 'profiles', 'desktop', 'package.json')
    const desktopManifestBefore = readFileSync(desktopManifestPath, 'utf8')
    const desktopPatchPath = join(harness.home, 'profiles', 'desktop', 'cordis.patch.yml')
    const desktopPatchBefore = readFileSync(desktopPatchPath, 'utf8')
    const entry: ActiveRun = { controller: new AbortController() }
    const running: ActiveRun[] = [entry]
    try {
      entry.run = runDev({
        argv: ['--plugin', 'plugin-alpha'],
        env: harness.env,
        cwd: harness.root,
        home: harness.home,
        packages: harness.packages,
        hindsight: false,
        gitBundles: [],
        runtimeVersion: '0.0.0',
        genCommand: harness.genCommand,
        watcherCommand: harness.watcherCommand,
        log: (line) => harness.logs.push(line),
        signal: entry.controller?.signal,
      })
      await waitFor(() => harness.logs.includes(`development page: http://127.0.0.1:${port}/`))
      expect(harness.logs).toContain(`development home: ${harness.devHome}`)

      for (const relative of [
        '.credentials.yaml',
        '.env',
        'AGENTS.md',
        'cordis.patch.yml',
        'skills/demo/SKILL.md',
        'profiles/dev/.dsh-setup-question-timeout.json',
        'profiles/dev/cordis.yml',
        'profiles/dev/pnpm-workspace.yaml',
        'profiles/dev/.npmrc',
      ]) {
        const source = relative.replace(/^profiles\/dev\//u, 'profiles/desktop/')
        expect(readFileSync(join(harness.devHome, relative), 'utf8')).toBe(liveFiles[source])
      }
      for (const relative of [
        'sessions',
        'storages',
        'attachments',
        'cache',
        'logs',
        'llm-deepseek',
        '.anonymous-user-id',
        '.dsh-setup-telegram.json',
        'hindsight-export.json',
        '.dsh-studio-backups',
        'profiles/dev/node_modules',
        'profiles/dev/.plugin-manager',
        'profiles/dev/pnpm-lock.yaml',
      ]) {
        expect(existsSync(join(harness.devHome, relative))).toBe(false)
      }

      expect(readFileSync(join(harness.stateDir, 'host-home.txt'), 'utf8')).toBe(harness.devHome)
      expect(readFileSync(join(harness.stateDir, 'host-profile.txt'), 'utf8')).toBe('')
      expect(readFileSync(join(harness.stateDir, 'host-profile-dir.txt'), 'utf8')).toBe('')
      expect(readFileSync(desktopManifestPath, 'utf8')).toBe(desktopManifestBefore)
      expect(readFileSync(desktopPatchPath, 'utf8')).toBe(desktopPatchBefore)
      for (const relative of [
        'sessions/ws/session-live/session.v4.jsonl.zstd',
        'profiles/dev/package.json',
      ]) {
        expect(readFileSync(join(harness.home, relative), 'utf8')).toBe(liveFiles[relative])
      }
      entry.controller?.abort()
      expect(await entry.run).toBe(130)
    } finally {
      await teardown(harness, running)
    }
  }, 40_000)

  it('refreshes the Desktop copy each launch and keeps development session state', async () => {
    const harness = createHarness()
    const port = await freePort()
    harness.env.FAKE_PORT = String(port)
    const first: ActiveRun = { controller: new AbortController() }
    const second: ActiveRun = { controller: new AbortController() }
    const running: ActiveRun[] = [first, second]
    const devDir = join(harness.devHome, 'profiles', 'dev')
    const devPatchPath = join(devDir, 'cordis.patch.yml')
    const devManifestPath = join(devDir, 'package.json')
    const desktopDir = join(harness.home, 'profiles', 'desktop')
    const desktopManifestPath = join(desktopDir, 'package.json')
    const desktopPatchPath = join(desktopDir, 'cordis.patch.yml')
    try {
      first.run = runDev({
        argv: ['--plugin', 'plugin-alpha'],
        env: harness.env,
        cwd: harness.root,
        home: harness.home,
        packages: harness.packages,
        hindsight: false,
        gitBundles: [],
        runtimeVersion: '0.0.0',
        genCommand: harness.genCommand,
        watcherCommand: harness.watcherCommand,
        log: (line) => harness.logs.push(line),
        signal: first.controller?.signal,
      })
      await waitFor(() => harness.logs.includes(`development page: http://127.0.0.1:${port}/`))
      first.controller?.abort()
      expect(await first.run).toBe(130)

      // Development-only state that the next launch must keep.
      const webSession = join(harness.devHome, 'sessions', 'ws', 'session-web', 'session.v4.jsonl')
      mkdirSync(dirname(webSession), { recursive: true })
      writeFileSync(webSession, 'web-session\n', 'utf8')
      const webWorkspace = join(harness.devHome, 'storages', 'workspace.json')
      mkdirSync(dirname(webWorkspace), { recursive: true })
      writeFileSync(webWorkspace, '{"web":true}\n', 'utf8')

      // Development-only settings and a stale installed dependency.
      writeFileSync(
        devPatchPath,
        `${readFileSync(devPatchPath, 'utf8')}- id: dev-page-setting\n  name: "@deepseek-ai/dsh-dev-page"\n`,
        'utf8',
      )
      const staleManifest = JSON.parse(readFileSync(devManifestPath, 'utf8')) as {
        dependencies: Record<string, string>
        dsh: { profile: { bundles: string[] } }
      }
      staleManifest.dependencies['dev-only-plugin'] = '1.0.0'
      staleManifest.dependencies['huashu-design'] = 'github:example/huashu#old'
      staleManifest.dsh.profile.bundles.push('dev-only-bundle')
      writeFileSync(devManifestPath, `${JSON.stringify(staleManifest, null, 2)}\n`, 'utf8')

      // Desktop changes: a new patch, a new dependency/bundle, and a removed dependency.
      const nextDesktopPatch =
        '- id: locale\n  name: "@deepseek-ai/dsh-client-locale"\n  config:\n    preference: en\n'
      writeFileSync(desktopPatchPath, nextDesktopPatch, 'utf8')
      const nextDesktop = JSON.parse(readFileSync(desktopManifestPath, 'utf8')) as {
        dependencies: Record<string, string>
        dsh: { profile: { bundles: string[] } }
      }
      delete nextDesktop.dependencies['huashu-design']
      nextDesktop.dependencies['new-desktop-plugin'] = '2.0.0'
      nextDesktop.dsh.profile.bundles = nextDesktop.dsh.profile.bundles.filter(
        (name) => name !== 'huashu-design',
      )
      nextDesktop.dsh.profile.bundles.push('new-desktop-plugin')
      writeFileSync(desktopManifestPath, `${JSON.stringify(nextDesktop, null, 2)}\n`, 'utf8')

      harness.logs.length = 0
      second.run = runDev({
        argv: [],
        env: harness.env,
        cwd: harness.root,
        home: harness.home,
        packages: harness.packages,
        hindsight: false,
        gitBundles: [],
        setupPackageDir: harness.setupPackageDir,
        runtimeVersion: '0.0.0',
        genCommand: harness.genCommand,
        watcherCommand: harness.watcherCommand,
        log: (line) => harness.logs.push(line),
        signal: second.controller?.signal,
      })
      await waitFor(() => harness.logs.includes(`development page: http://127.0.0.1:${port}/`))

      const patch = readFileSync(devPatchPath, 'utf8')
      expect(patch).toBe(nextDesktopPatch)
      expect(patch).not.toContain('dev-page-setting')
      const manifest = JSON.parse(readFileSync(devManifestPath, 'utf8')) as {
        dependencies: Record<string, string>
        dsh: { profile: { bundles: string[] } }
      }
      expect(manifest.dependencies['dev-only-plugin']).toBeUndefined()
      expect(manifest.dependencies['huashu-design']).toBeUndefined()
      expect(manifest.dependencies['@dsh-studio/setup']).toBe(
        `link:${harness.setupPackageDir.replaceAll('\\', '/')}`,
      )
      expect(manifest.dsh.profile.bundles).toContain('new-desktop-plugin')
      expect(manifest.dsh.profile.bundles).not.toContain('dev-only-bundle')
      expect(manifest.dsh.profile.bundles).not.toContain('huashu-design')
      const installs = readFileSync(join(harness.stateDir, 'installs.txt'), 'utf8').split('\n')
      expect(installs).toContain('new-desktop-plugin@2.0.0')
      const output = harness.logs.join('\n')
      expect(output).toContain('removing dev-only-plugin from the dev profile')
      expect(output).toContain('removing huashu-design from the dev profile')
      expect(readFileSync(webSession, 'utf8')).toBe('web-session\n')
      expect(readFileSync(webWorkspace, 'utf8')).toBe('{"web":true}\n')
      expect(existsSync(join(harness.home, 'sessions', 'ws', 'session-web'))).toBe(false)
      second.controller?.abort()
      expect(await second.run).toBe(130)
    } finally {
      await teardown(harness, running)
    }
  }, 40_000)

  it('refuses an overlapping development home before touching either home', async () => {
    const harness = createHarness()
    try {
      for (const unsafe of [harness.home, harness.root, join(harness.home, 'nested')]) {
        await expect(
          runDev({
            argv: ['--plugin', 'plugin-alpha'],
            env: { ...harness.env, DSH_DEV_HOME: unsafe },
            cwd: harness.root,
            home: harness.home,
            packages: harness.packages,
            hindsight: false,
            gitBundles: [],
            log: (line) => harness.logs.push(line),
          }),
        ).rejects.toThrow(/development home/)
      }
      expect(existsSync(join(harness.home, 'profiles', 'dev'))).toBe(false)
      expect(existsSync(join(harness.stateDir, 'host.pid'))).toBe(false)
      expect(harness.logs).toEqual([])
    } finally {
      await teardown(harness, [])
    }
  }, 30_000)

  it('resolves a desktop-relative file source against the desktop profile', async () => {
    const harness = createHarness()
    const port = await freePort()
    harness.env.FAKE_PORT = String(port)
    // The archive exists only inside the Desktop profile, so a spec resolved
    // against the repository would fail the fake CLI before the host starts.
    const desktopDir = join(harness.home, 'profiles', 'desktop')
    const desktopManifestPath = join(desktopDir, 'package.json')
    const archive = join(desktopDir, 'vendor', 'plugin.tgz')
    mkdirSync(dirname(archive), { recursive: true })
    writeFileSync(archive, 'archive\n', 'utf8')
    const desktopManifest = JSON.parse(readFileSync(desktopManifestPath, 'utf8')) as {
      dependencies: Record<string, string>
    }
    desktopManifest.dependencies['packed-plugin'] = 'file:./vendor/plugin.tgz'
    writeFileSync(desktopManifestPath, `${JSON.stringify(desktopManifest, null, 2)}\n`, 'utf8')
    const entry: ActiveRun = { controller: new AbortController() }
    const running: ActiveRun[] = [entry]
    try {
      entry.run = runDev({
        argv: [],
        env: harness.env,
        cwd: harness.root,
        home: harness.home,
        packages: harness.packages,
        hindsight: false,
        gitBundles: [],
        setupPackageDir: harness.setupPackageDir,
        runtimeVersion: '0.0.0',
        genCommand: harness.genCommand,
        watcherCommand: harness.watcherCommand,
        log: (line) => harness.logs.push(line),
        signal: entry.controller?.signal,
      })
      await waitFor(() => harness.logs.includes(`development page: http://127.0.0.1:${port}/`))
      const installs = readFileSync(join(harness.stateDir, 'installs.txt'), 'utf8')
      expect(installs.split('\n')).toContain(`file:${archive.replaceAll('\\', '/')}`)
      entry.controller?.abort()
      expect(await entry.run).toBe(130)
    } finally {
      await teardown(harness, running)
    }
  }, 40_000)

  it('switches a reused profile to setup mode and replaces its old settings from Desktop', async () => {
    const harness = createHarness()
    const port = await freePort()
    harness.env.FAKE_PORT = String(port)
    const first: ActiveRun = { controller: new AbortController() }
    const second: ActiveRun = { controller: new AbortController() }
    const running: ActiveRun[] = [first, second]
    try {
      first.run = runDev({
        argv: ['--plugin', 'plugin-alpha'],
        env: harness.env,
        cwd: harness.root,
        home: harness.home,
        packages: harness.packages,
        hindsight: false,
        gitBundles: [],
        runtimeVersion: '0.0.0',
        genCommand: harness.genCommand,
        watcherCommand: harness.watcherCommand,
        log: (line) => harness.logs.push(line),
        signal: first.controller?.signal,
      })
      await waitFor(() => harness.logs.includes(`development page: http://127.0.0.1:${port}/`))
      first.controller?.abort()
      expect(await first.run).toBe(130)

      const patchPath = join(harness.devHome, 'profiles', 'dev', 'cordis.patch.yml')
      // Page-written settings in the development copy must not survive: the
      // next start mirrors the current Desktop patch again.
      writeFileSync(
        patchPath,
        `${readFileSync(patchPath, 'utf8')}- id: keep\n  name: "@deepseek-ai/dsh-keep"\n`,
        'utf8',
      )

      harness.logs.length = 0
      second.run = runDev({
        argv: [],
        env: harness.env,
        cwd: harness.root,
        home: harness.home,
        packages: harness.packages,
        hindsight: false,
        gitBundles: [],
        setupPackageDir: harness.setupPackageDir,
        runtimeVersion: '0.0.0',
        genCommand: harness.genCommand,
        watcherCommand: harness.watcherCommand,
        log: (line) => harness.logs.push(line),
        signal: second.controller?.signal,
      })
      await waitFor(() => harness.logs.includes(`development page: http://127.0.0.1:${port}/`))
      const manifest = JSON.parse(
        readFileSync(join(harness.devHome, 'profiles', 'dev', 'package.json'), 'utf8'),
      ) as { dependencies: Record<string, string>; dsh: { profile: { bundles: string[] } } }
      expect(Object.keys(manifest.dependencies)).toEqual(['@dsh-studio/setup'])
      expect(manifest.dsh.profile.bundles).not.toContain('@dsh-studio/plugin-alpha')
      expect(manifest.dsh.profile.bundles).toContain('@dsh-studio/setup')
      const patch = readFileSync(patchPath, 'utf8')
      expect(patch).toContain('- id: ui-chat')
      expect(patch).not.toContain('- id: keep')
      expect(patch).not.toContain('@deepseek-ai/dsh-hmr')
      expect(readFileSync(harness.genLog, 'utf8')).toContain('gen')

      // A Client-only rebuild publishes output and writes no trigger.
      const settled = patch.trimEnd()
      writeFileSync(patchPath, settled, 'utf8')
      const genBefore = genCount(harness)
      const clientFile = join(harness.pluginDir, 'lib', 'client.js')
      const clientTime = new Date(Date.now() + 4000)
      utimesSync(clientFile, clientTime, clientTime)
      await waitFor(() => harness.logs.some((line) => line.includes('client bundle refreshed')))
      expect(genCount(harness)).toBe(genBefore + 1)
      expect(readFileSync(patchPath, 'utf8')).toBe(settled)

      // The trigger is appended to the current Desktop-derived patch.
      const nested = join(harness.pluginDir, 'lib', 'index.js')
      const later = new Date(Date.now() + 5000)
      utimesSync(nested, later, later)
      await waitFor(() => harness.logs.some((line) => line.includes('host rebuild detected')))
      const triggered = readFileSync(patchPath, 'utf8')
      expect(triggered.startsWith(`${settled}\n# dev rebuild 1\n`)).toBe(true)
      expect(triggered.match(/# dev rebuild/gu)).toHaveLength(1)
      expect(triggered.endsWith('# dev rebuild 1\n')).toBe(true)
      const parsed = parse(triggered) as Array<Record<string, unknown>>
      expect(parsed.find((entry) => entry.id === 'ui-chat')).toEqual({
        id: 'ui-chat',
        name: '@deepseek-ai/dsh-client-ui-chat',
        config: { transcriptView: 'standard' },
      })

      // A second Host rebuild replaces the marker instead of appending another.
      const evenLater = new Date(Date.now() + 9000)
      utimesSync(nested, evenLater, evenLater)
      await waitFor(
        () => harness.logs.filter((line) => line.includes('host rebuild detected')).length >= 2,
      )
      const rebuilt = readFileSync(patchPath, 'utf8')
      expect(rebuilt.startsWith(`${settled}\n# dev rebuild 2\n`)).toBe(true)
      expect(rebuilt.match(/# dev rebuild/gu)).toHaveLength(1)
      expect(rebuilt.endsWith('# dev rebuild 2\n')).toBe(true)

      second.controller?.abort()
      expect(await second.run).toBe(130)
    } finally {
      await teardown(harness, running)
    }
  }, 40_000)

  it('refuses a stale row target before writing the patch or starting the host', async () => {
    const harness = createHarness()
    const stalePatch = '- id: dsh-setup-hindsight # keep memory off\n  disabled: true\n'
    const desktopPatchPath = join(harness.home, 'profiles', 'desktop', 'cordis.patch.yml')
    const devPatchPath = join(harness.devHome, 'profiles', 'dev', 'cordis.patch.yml')
    const devManifestPath = join(harness.devHome, 'profiles', 'dev', 'package.json')
    try {
      // An absent development profile seeded from a legacy Desktop patch with a
      // commented opt-out: the guard must parse the seed and refuse before the
      // development profile is initialized or its patch is written.
      writeFileSync(desktopPatchPath, stalePatch, 'utf8')
      const seeded = await runDev({
        argv: [],
        env: harness.env,
        cwd: harness.root,
        home: harness.home,
        packages: harness.packages,
        hindsight: false,
        gitBundles: [],
        setupPackageDir: harness.setupPackageDir,
        runtimeVersion: '0.0.0',
        genCommand: harness.genCommand,
        watcherCommand: harness.watcherCommand,
        log: (line) => harness.logs.push(line),
      })
      expect(seeded).toBe(1)
      expect(harness.logs.join('\n')).toContain(
        'the dev patch still targets the stale row "dsh-setup-hindsight"; retarget it to "dsh-studio-hindsight"',
      )
      expect(readFileSync(desktopPatchPath, 'utf8')).toBe(stalePatch)
      expect(existsSync(devManifestPath)).toBe(false)
      expect(existsSync(devPatchPath)).toBe(false)
      expect(existsSync(join(harness.stateDir, 'host.pid'))).toBe(false)

      // A reused development profile carrying the same opt-out.
      harness.logs.length = 0
      mkdirSync(join(harness.devHome, 'profiles', 'dev'), { recursive: true })
      writeFileSync(devPatchPath, stalePatch, 'utf8')
      const reused = await runDev({
        argv: [],
        env: harness.env,
        cwd: harness.root,
        home: harness.home,
        packages: harness.packages,
        hindsight: false,
        gitBundles: [],
        setupPackageDir: harness.setupPackageDir,
        runtimeVersion: '0.0.0',
        genCommand: harness.genCommand,
        watcherCommand: harness.watcherCommand,
        log: (line) => harness.logs.push(line),
      })
      expect(reused).toBe(1)
      expect(harness.logs.join('\n')).toContain(
        'the dev patch still targets the stale row "dsh-setup-hindsight"; retarget it to "dsh-studio-hindsight"',
      )
      expect(readFileSync(devPatchPath, 'utf8')).toBe(stalePatch)
      expect(existsSync(join(harness.stateDir, 'host.pid'))).toBe(false)
    } finally {
      await teardown(harness, [])
    }
  }, 40_000)

  it('mirrors retired Desktop rows verbatim and drops reused dev-only selections', async () => {
    const harness = createHarness()
    const port = await freePort()
    harness.env.FAKE_PORT = String(port)
    const devDir = join(harness.devHome, 'profiles', 'dev')
    const desktopPatchPath = join(harness.home, 'profiles', 'desktop', 'cordis.patch.yml')
    writeFileSync(
      desktopPatchPath,
      `${readFileSync(desktopPatchPath, 'utf8')}${[
        '- id: dsh-setup-nuphus-mcp',
        '  disabled: true',
        '- id: dsh-setup-nuphus-guidance',
        '  config: {}',
        '- id: dsh-studio-nuphus-guidance',
        '  disabled: false',
        '- id: desktop-keep',
        '  name: "@deepseek-ai/dsh-desktop-keep"',
        '',
      ].join('\n')}`,
      'utf8',
    )
    mkdirSync(devDir, { recursive: true })
    writeFileSync(
      join(devDir, 'package.json'),
      `${JSON.stringify(
        {
          name: 'dsh-profile-dev',
          private: true,
          dependencies: {
            '@dsh-setup/setup': 'link:/old/packages/setup',
            '@dsh-setup/plugin-delegation-rules': 'github:example/rules#abc',
            '@dsh-studio/plugin-nuphus-mcp': '7.0.0-rc2',
            '@dsh-setup/plugin-nuphus-mcp': 'github:example/nuphus#abc',
            '@deepseek-ai/dsh-cua-bundle': '0.2.2-rc.2',
            'huashu-design': 'github:example/huashu#937',
          },
          dsh: {
            profile: {
              bundles: [
                '@dsh-setup/setup',
                '@dsh-setup/plugin-delegation-rules',
                '@dsh-studio/plugin-nuphus-mcp',
                '@dsh-setup/plugin-nuphus-mcp',
                '@deepseek-ai/dsh-cua-bundle',
                'huashu-design',
              ],
            },
          },
        },
        null,
        2,
      )}\n`,
      'utf8',
    )
    writeFileSync(
      join(devDir, 'cordis.patch.yml'),
      [
        '- id: dsh-setup-nuphus-mcp',
        '  disabled: true',
        '- id: dsh-setup-nuphus-guidance',
        '  config: {}',
        '- id: dsh-studio-nuphus-guidance',
        '  disabled: false',
        '- id: ui-chat',
        '  name: "@deepseek-ai/dsh-client-ui-chat"',
        '- id: dev-only',
        '  name: "@deepseek-ai/dsh-dev-only"',
        '',
      ].join('\n'),
      'utf8',
    )
    const entry: ActiveRun = { controller: new AbortController() }
    try {
      entry.run = runDev({
        argv: [],
        env: harness.env,
        cwd: harness.root,
        home: harness.home,
        packages: harness.packages,
        hindsight: false,
        gitBundles: [],
        setupPackageDir: harness.setupPackageDir,
        runtimeVersion: '0.0.0',
        genCommand: harness.genCommand,
        watcherCommand: harness.watcherCommand,
        log: (line) => harness.logs.push(line),
        signal: entry.controller?.signal,
      })
      await waitFor(() => harness.logs.includes(`development page: http://127.0.0.1:${port}/`))
      expect(harness.logs.join('\n')).toContain('removing @dsh-setup/setup from the dev profile')
      expect(harness.logs.join('\n')).toContain(
        'removing @dsh-setup/plugin-delegation-rules from the dev profile',
      )
      expect(harness.logs.join('\n')).toContain(
        'removing @dsh-studio/plugin-nuphus-mcp from the dev profile',
      )
      expect(harness.logs.join('\n')).toContain(
        'removing @dsh-setup/plugin-nuphus-mcp from the dev profile',
      )
      expect(harness.logs.join('\n')).toContain(
        'removing @deepseek-ai/dsh-cua-bundle from the dev profile',
      )
      const manifest = JSON.parse(readFileSync(join(devDir, 'package.json'), 'utf8')) as {
        dependencies: Record<string, string>
        dsh: { profile: { bundles: string[] } }
      }
      expect(manifest.dependencies['@dsh-studio/setup']).toBe(
        `link:${harness.setupPackageDir.replaceAll('\\', '/')}`,
      )
      expect(manifest.dependencies['@dsh-setup/setup']).toBeUndefined()
      expect(manifest.dsh.profile.bundles).toContain('@dsh-studio/setup')
      expect(manifest.dsh.profile.bundles).not.toContain('@dsh-setup/setup')
      expect(manifest.dsh.profile.bundles).not.toContain('@dsh-setup/plugin-delegation-rules')
      expect(manifest.dependencies).not.toHaveProperty('@dsh-studio/plugin-nuphus-mcp')
      expect(manifest.dependencies).not.toHaveProperty('@dsh-setup/plugin-nuphus-mcp')
      expect(manifest.dependencies).not.toHaveProperty('@deepseek-ai/dsh-cua-bundle')
      expect(manifest.dependencies['huashu-design']).toBe('github:example/huashu#937')
      expect(manifest.dsh.profile.bundles).not.toContain('@dsh-studio/plugin-nuphus-mcp')
      expect(manifest.dsh.profile.bundles).not.toContain('@dsh-setup/plugin-nuphus-mcp')
      expect(manifest.dsh.profile.bundles).not.toContain('@deepseek-ai/dsh-cua-bundle')
      expect(manifest.dsh.profile.bundles).toContain('huashu-design')
      // Retired rows from Desktop are copied verbatim; development-only rows
      // from the previous run are replaced by the Desktop patch.
      const patch = readFileSync(join(devDir, 'cordis.patch.yml'), 'utf8')
      for (const id of [
        'dsh-setup-nuphus-mcp',
        'dsh-setup-nuphus-guidance',
        'dsh-studio-nuphus-guidance',
      ]) {
        expect(patch).toContain(`- id: ${id}`)
      }
      expect(patch).toContain('- id: desktop-keep')
      expect(patch).not.toContain('- id: dev-only')
      entry.controller?.abort()
      expect(await entry.run).toBe(130)
      const hostPid = readPid(harness, 'host.pid')
      expect(await waitDead(hostPid)).toBe(true)
      retirePid(harness, 'host.pid')
    } finally {
      await teardown(harness, [entry])
    }
  }, 40_000)

  it('drops a managed selection-only bundle without calling plugin remove for a missing dependency', async () => {
    const harness = createHarness()
    const port = await freePort()
    harness.env.FAKE_PORT = String(port)
    const devDir = join(harness.devHome, 'profiles', 'dev')
    mkdirSync(devDir, { recursive: true })
    writeFileSync(
      join(devDir, 'package.json'),
      `${JSON.stringify(
        {
          name: 'dsh-profile-dev',
          private: true,
          dependencies: { 'huashu-design': 'github:example/huashu#937' },
          optionalDependencies: { 'unrelated-optional': '1.0.0' },
          devDependencies: { 'unrelated-dev': '1.0.0' },
          dsh: {
            profile: {
              bundles: ['@dsh-studio/plugin-nuphus-mcp', 'huashu-design'],
            },
          },
        },
        null,
        2,
      )}\n`,
      'utf8',
    )
    writeFileSync(
      join(devDir, 'cordis.patch.yml'),
      '- id: ui-chat\n  name: "@deepseek-ai/dsh-client-ui-chat"\n',
      'utf8',
    )
    const entry: ActiveRun = { controller: new AbortController() }
    try {
      entry.run = runDev({
        argv: [],
        env: harness.env,
        cwd: harness.root,
        home: harness.home,
        packages: harness.packages,
        hindsight: false,
        gitBundles: [],
        setupPackageDir: harness.setupPackageDir,
        runtimeVersion: '0.0.0',
        genCommand: harness.genCommand,
        watcherCommand: harness.watcherCommand,
        log: (line) => harness.logs.push(line),
        signal: entry.controller?.signal,
      })
      await waitFor(() => harness.logs.includes(`development page: http://127.0.0.1:${port}/`))
      const output = harness.logs.join('\n')
      expect(output).toContain(
        'dropping @dsh-studio/plugin-nuphus-mcp from the dev profile bundles',
      )
      expect(output).not.toContain('cannot remove')
      expect(output).not.toContain('removing @dsh-studio/plugin-nuphus-mcp')
      const manifest = JSON.parse(readFileSync(join(devDir, 'package.json'), 'utf8')) as {
        dependencies: Record<string, string>
        optionalDependencies: Record<string, string>
        devDependencies: Record<string, string>
        dsh: { profile: { bundles: string[] } }
      }
      expect(manifest.dependencies['huashu-design']).toBe('github:example/huashu#937')
      expect(manifest.optionalDependencies).toEqual({})
      expect(manifest.devDependencies).toEqual({})
      expect(output).toContain('removing unrelated-optional from the dev profile')
      expect(output).toContain('removing unrelated-dev from the dev profile')
      expect(manifest.dsh.profile.bundles).not.toContain('@dsh-studio/plugin-nuphus-mcp')
      expect(manifest.dsh.profile.bundles).toContain('@dsh-studio/setup')
      expect(manifest.dsh.profile.bundles).toContain('huashu-design')
      expect(manifest.dependencies).toHaveProperty('@dsh-studio/setup')
      entry.controller?.abort()
      expect(await entry.run).toBe(130)
      const hostPid = readPid(harness, 'host.pid')
      expect(await waitDead(hostPid)).toBe(true)
      retirePid(harness, 'host.pid')
    } finally {
      await teardown(harness, [entry])
    }
  }, 40_000)

  it('rejects removed Nuphus plugin targets as unknown before touching the profile', async () => {
    for (const requested of [
      'plugin-nuphus-mcp',
      '@dsh-studio/plugin-nuphus-mcp',
      '@dsh-setup/plugin-nuphus-mcp',
    ]) {
      const logs: string[] = []
      const base = mkdtempSync(join(tmpdir(), 'dev-removed-target-'))
      const home = join(base, 'home')
      try {
        await expect(
          runDev({
            argv: ['--plugin', requested],
            env: {},
            cwd: rootDir,
            home,
            packages: listPluginPackages(),
            hindsight: false,
            gitBundles: [],
            log: (line) => logs.push(line),
          }),
        ).rejects.toThrow(/unknown plugin/u)
        expect(logs).toEqual([])
        expect(existsSync(home)).toBe(false)
      } finally {
        rmSync(base, { recursive: true, force: true })
      }
    }
  })

  it('reports an unconfirmed host tree with its pid and leaves the orphan untouched', async () => {
    const harness = createHarness()
    const running: ActiveRun[] = []
    try {
      harness.env.FAKE_HOST_MODE = 'exit-now'
      const code = await runDev({
        argv: ['--plugin', 'plugin-alpha'],
        env: harness.env,
        cwd: harness.root,
        home: harness.home,
        packages: harness.packages,
        hindsight: false,
        gitBundles: [],
        runtimeVersion: '0.0.0',
        genCommand: harness.genCommand,
        watcherCommand: harness.watcherCommand,
        log: (line) => harness.logs.push(line),
      })
      expect(code).toBe(1)
      const unconfirmed = harness.logs.find((line) => line.includes('had already exited'))
      expect(unconfirmed).toMatch(
        /^host \(pid \d+\) had already exited; its process tree could not be confirmed terminated$/u,
      )
      const hostPid = readPid(harness, 'host.pid')
      expect(await waitDead(hostPid)).toBe(true)
      retirePid(harness, 'host.pid')
      const grandchild = readPid(harness, 'grandchild.pid')
      expect(alive(grandchild)).toBe(true)
      writeFileSync(join(harness.stateDir, 'stop'), 'stop\n', 'utf8')
      expect(await waitDead(grandchild)).toBe(true)
      retirePid(harness, 'grandchild.pid')
    } finally {
      await teardown(harness, running)
    }
  }, 30_000)

  it('never terminates a foreign listener and reports only its own trees', async () => {
    const harness = createHarness()
    const port = await freePort()
    const foreign = createServer()
    await new Promise<void>((resolve) => foreign.listen(port, '127.0.0.1', resolve))
    const entry: ActiveRun = { controller: new AbortController() }
    const running: ActiveRun[] = [entry]
    try {
      harness.env.FAKE_PORT = String(port)
      entry.run = runDev({
        argv: ['--plugin', 'plugin-alpha'],
        env: harness.env,
        cwd: harness.root,
        home: harness.home,
        packages: harness.packages,
        hindsight: false,
        gitBundles: [],
        runtimeVersion: '0.0.0',
        genCommand: harness.genCommand,
        watcherCommand: harness.watcherCommand,
        log: (line) => harness.logs.push(line),
        signal: entry.controller?.signal,
      })
      await waitFor(() => harness.logs.includes(`development page: http://127.0.0.1:${port}/`))
      const marker = harness.logs.length
      entry.controller?.abort()
      expect(await entry.run).toBe(130)
      const cleanup = harness.logs
        .slice(marker)
        .filter((line) => /stopped|terminated|exited|could not terminate/u.test(line))
      expect(cleanup).toEqual(['development host stopped'])
      expect(foreign.listening).toBe(true)
    } finally {
      await new Promise<void>((resolve) => foreign.close(() => resolve()))
      await teardown(harness, running)
    }
  }, 30_000)

  function startDev(
    harness: Harness,
    entry: ActiveRun,
    argv: readonly string[],
    beforeTriggerWrite?: () => void,
  ): Promise<number> {
    return runDev({
      argv,
      env: harness.env,
      cwd: harness.root,
      home: harness.home,
      packages: harness.packages,
      setupPackageDir: harness.setupPackageDir,
      hindsight: false,
      gitBundles: [],
      runtimeVersion: '0.0.0',
      genCommand: harness.genCommand,
      watcherCommand: harness.watcherCommand,
      log: (line) => harness.logs.push(line),
      signal: entry.controller?.signal,
      ...(beforeTriggerWrite === undefined ? {} : { beforeTriggerWrite }),
    })
  }

  function touch(file: string, milliseconds: number): void {
    const stamp = new Date(Date.now() + milliseconds)
    utimesSync(file, stamp, stamp)
  }

  async function pause(milliseconds: number): Promise<void> {
    await new Promise<void>((resolve) => setTimeout(resolve, milliseconds))
  }

  it('defers host rebuilds while reviews are live and applies the latest output once', async () => {
    const harness = createHarness()
    const port = await freePort()
    harness.env.FAKE_PORT = String(port)
    const entry: ActiveRun = { controller: new AbortController() }
    const running: ActiveRun[] = [entry]
    try {
      storeRun(harness.root, 'run-task', { definition: { id: 'task-review' }, session: 'one' })
      storeRun(harness.root, 'run-integration', {
        definition: { id: 'integration-review' },
        status: 'blocked',
        session: 'two',
      })
      entry.run = startDev(harness, entry, [])
      await waitFor(() => harness.logs.includes(`development page: http://127.0.0.1:${port}/`))
      const patchPath = join(harness.devHome, 'profiles', 'dev', 'cordis.patch.yml')
      const hostPid = readPid(harness, 'host.pid')
      const hostFile = join(harness.pluginDir, 'lib', 'index.js')
      const clientFile = join(harness.pluginDir, 'lib', 'client.js')

      touch(hostFile, 5000)
      await waitFor(() => harness.logs.some((line) => line.includes('host rebuild deferred')))
      expect(readFileSync(patchPath, 'utf8')).not.toContain('# dev rebuild')

      // The Client half keeps advancing, including in a mixed rebuild.
      const genBefore = genCount(harness)
      touch(clientFile, 6000)
      await waitFor(() => harness.logs.some((line) => line.includes('client bundle refreshed')))
      expect(genCount(harness)).toBe(genBefore + 1)
      expect(readFileSync(patchPath, 'utf8')).not.toContain('# dev rebuild')

      touch(hostFile, 7000)
      touch(clientFile, 8000)
      await waitFor(
        () => harness.logs.filter((line) => line.includes('client bundle refreshed')).length >= 2,
      )
      expect(readFileSync(patchPath, 'utf8')).not.toContain('# dev rebuild')
      expect(readPid(harness, 'host.pid')).toBe(hostPid)

      // One review settling still holds the update; the last one releases it.
      storeRun(harness.root, 'run-task', {
        definition: { id: 'task-review' },
        status: 'completed',
      })
      await pause(1500)
      expect(readFileSync(patchPath, 'utf8')).not.toContain('# dev rebuild')

      storeRun(harness.root, 'run-integration', {
        definition: { id: 'integration-review' },
        status: 'completed',
      })
      await waitFor(() =>
        harness.logs.some((line) => line.includes('deferred host rebuild applied')),
      )
      const applied = readFileSync(patchPath, 'utf8')
      expect(applied.match(/# dev rebuild/gu)).toHaveLength(1)
      expect(applied.trimEnd().endsWith('# dev rebuild 1')).toBe(true)
      expect(applied).toContain('- id: ui-chat')
      expect(readPid(harness, 'host.pid')).toBe(hostPid)

      // No further artifact edit is needed to apply; quiet ticks keep one trigger.
      await pause(1500)
      expect(readFileSync(patchPath, 'utf8').match(/# dev rebuild/gu)).toHaveLength(1)

      entry.controller?.abort()
      expect(await entry.run).toBe(130)
    } finally {
      await teardown(harness, running)
    }
  }, 40_000)

  it('keeps a host rebuild pending when setup generation fails', async () => {
    const harness = createHarness()
    const port = await freePort()
    harness.env.FAKE_PORT = String(port)
    const entry: ActiveRun = { controller: new AbortController() }
    const running: ActiveRun[] = [entry]
    try {
      entry.run = startDev(harness, entry, [])
      await waitFor(() => harness.logs.includes(`development page: http://127.0.0.1:${port}/`))
      const patchPath = join(harness.devHome, 'profiles', 'dev', 'cordis.patch.yml')
      const settled = readFileSync(patchPath, 'utf8')
      writeFileSync(join(harness.stateDir, 'gen.fail'), 'fail\n', 'utf8')
      touch(join(harness.pluginDir, 'lib', 'index.js'), 5000)
      await waitFor(() => harness.logs.some((line) => line.includes('pnpm gen failed')))
      expect(readFileSync(patchPath, 'utf8')).toBe(settled)
      await pause(1500)
      expect(readFileSync(patchPath, 'utf8')).toBe(settled)

      rmSync(join(harness.stateDir, 'gen.fail'))
      await waitFor(() => harness.logs.some((line) => line.includes('host rebuild detected')))
      expect(readFileSync(patchPath, 'utf8').match(/# dev rebuild/gu)).toHaveLength(1)
      entry.controller?.abort()
      expect(await entry.run).toBe(130)
    } finally {
      await teardown(harness, running)
    }
  }, 30_000)

  it('retains a host rebuild while review state is unreadable, then recovers', async () => {
    const harness = createHarness()
    const port = await freePort()
    harness.env.FAKE_PORT = String(port)
    const entry: ActiveRun = { controller: new AbortController() }
    const running: ActiveRun[] = [entry]
    const broken = join(harness.root, '.dsh', 'workflows', 'runs', 'run-broken.json')
    try {
      entry.run = startDev(harness, entry, ['--plugin', 'plugin-alpha'])
      await waitFor(() => harness.logs.includes(`development page: http://127.0.0.1:${port}/`))
      const patchPath = join(harness.devHome, 'profiles', 'dev', 'cordis.patch.yml')
      mkdirSync(broken, { recursive: true })
      touch(join(harness.pluginDir, 'lib', 'index.js'), 5000)
      await waitFor(() => harness.logs.some((line) => line.includes('cannot read review state')))
      expect(readFileSync(patchPath, 'utf8')).not.toContain('# dev rebuild')
      await pause(1500)
      expect(readFileSync(patchPath, 'utf8')).not.toContain('# dev rebuild')

      rmSync(broken, { recursive: true })
      await waitFor(() =>
        harness.logs.some((line) => line.includes('deferred host rebuild applied')),
      )
      expect(readFileSync(patchPath, 'utf8').match(/# dev rebuild/gu)).toHaveLength(1)
      entry.controller?.abort()
      expect(await entry.run).toBe(130)
    } finally {
      await teardown(harness, running)
    }
  }, 30_000)

  it('does not restart the host when a review appears before the fallback', async () => {
    const harness = createHarness()
    const port = await freePort()
    harness.env.FAKE_PORT = String(port)
    const entry: ActiveRun = { controller: new AbortController() }
    const running: ActiveRun[] = [entry]
    const patchPath = join(harness.devHome, 'profiles', 'dev', 'cordis.patch.yml')
    try {
      let appeared = false
      entry.run = startDev(harness, entry, ['--plugin', 'plugin-alpha'], () => {
        if (appeared) return
        appeared = true
        storeRun(harness.root, 'run-late', { definition: { id: 'spec-review' } })
      })
      await waitFor(() => harness.logs.includes(`development page: http://127.0.0.1:${port}/`))
      const hostPid = readPid(harness, 'host.pid')
      chmodSync(patchPath, 0o444)
      touch(join(harness.pluginDir, 'lib', 'index.js'), 5000)
      await waitFor(() => harness.logs.some((line) => line.includes('not restarted')))
      expect(readPid(harness, 'host.pid')).toBe(hostPid)
      expect(readFileSync(patchPath, 'utf8')).not.toContain('# dev rebuild')

      // The write path recovers once the review settles and the patch is writable.
      chmodSync(patchPath, 0o666)
      storeRun(harness.root, 'run-late', {
        definition: { id: 'spec-review' },
        status: 'completed',
      })
      await waitFor(() =>
        harness.logs.some((line) => line.includes('deferred host rebuild applied')),
      )
      expect(readFileSync(patchPath, 'utf8').match(/# dev rebuild/gu)).toHaveLength(1)
      expect(readPid(harness, 'host.pid')).toBe(hostPid)
      entry.controller?.abort()
      expect(await entry.run).toBe(130)
    } finally {
      if (existsSync(patchPath)) chmodSync(patchPath, 0o666)
      await teardown(harness, running)
    }
  }, 30_000)

  it('restarts only the owned host child when the trigger cannot be written', async () => {
    const harness = createHarness()
    const port = await freePort()
    harness.env.FAKE_PORT = String(port)
    const entry: ActiveRun = { controller: new AbortController() }
    const running: ActiveRun[] = [entry]
    const patchPath = join(harness.devHome, 'profiles', 'dev', 'cordis.patch.yml')
    try {
      entry.run = startDev(harness, entry, ['--plugin', 'plugin-alpha'])
      await waitFor(() => harness.logs.includes(`development page: http://127.0.0.1:${port}/`))
      await waitFor(() => existsSync(join(harness.stateDir, 'watcher.pid')))
      const oldHost = readPid(harness, 'host.pid')
      const watcherPid = readPid(harness, 'watcher.pid')
      chmodSync(patchPath, 0o444)
      touch(join(harness.pluginDir, 'lib', 'index.js'), 5000)
      await waitFor(() =>
        harness.logs.some((line) => line.includes('restarting the development host')),
      )
      await waitFor(() => readPid(harness, 'host.pid') !== oldHost)
      expect(await waitDead(oldHost)).toBe(true)
      expect(readPid(harness, 'watcher.pid')).toBe(watcherPid)
      expect(alive(watcherPid)).toBe(true)
      chmodSync(patchPath, 0o666)
      entry.controller?.abort()
      expect(await entry.run).toBe(130)
    } finally {
      if (existsSync(patchPath)) chmodSync(patchPath, 0o666)
      await teardown(harness, running)
    }
  }, 30_000)

  it('writes no trigger after stopping with deferred host work', async () => {
    const harness = createHarness()
    const port = await freePort()
    harness.env.FAKE_PORT = String(port)
    const entry: ActiveRun = { controller: new AbortController() }
    const running: ActiveRun[] = [entry]
    try {
      storeRun(harness.root, 'run-live')
      entry.run = startDev(harness, entry, ['--plugin', 'plugin-alpha'])
      await waitFor(() => harness.logs.includes(`development page: http://127.0.0.1:${port}/`))
      const patchPath = join(harness.devHome, 'profiles', 'dev', 'cordis.patch.yml')
      touch(join(harness.pluginDir, 'lib', 'index.js'), 5000)
      await waitFor(() => harness.logs.some((line) => line.includes('host rebuild deferred')))
      entry.controller?.abort()
      expect(await entry.run).toBe(130)
      storeRun(harness.root, 'run-live', { status: 'completed' })
      await pause(1500)
      expect(readFileSync(patchPath, 'utf8')).not.toContain('# dev rebuild')
    } finally {
      await teardown(harness, running)
    }
  }, 30_000)
})

describe('runHindsightSetup', () => {
  it('runs the installer Hindsight phase on Windows when interactive', () => {
    const calls: Array<{ command: string; args: readonly string[] }> = []
    const envs: NodeJS.ProcessEnv[] = []
    const logs: string[] = []
    runHindsightSetup({
      platform: 'win32',
      interactive: true,
      scriptPath: '/repo/install.ps1',
      home: '/state/dsh-home',
      run: (command, args, env) => {
        calls.push({ command, args })
        envs.push(env)
        return 0
      },
      log: (line) => logs.push(line),
    })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.command).toBe('powershell.exe')
    expect(calls[0]?.args).toEqual([
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      '/repo/install.ps1',
      '-HindsightOnly',
      '-DshHome',
      '/state/dsh-home',
    ])
    // Windows PowerShell 5.1 would auto-load PowerShell 7's Security module.
    expect(envs[0]).toBeDefined()
    expect(envs[0]).not.toHaveProperty('PSModulePath')
    expect(logs).toContain('running the Hindsight phase from install.ps1 before the host starts')
  })

  it('prints the command instead of prompting without a terminal', () => {
    const calls: unknown[] = []
    const logs: string[] = []
    runHindsightSetup({
      platform: 'win32',
      interactive: false,
      scriptPath: '/repo/install.ps1',
      home: '/state/dsh-home',
      run: (command, args) => {
        calls.push([command, args])
        return 0
      },
      log: (line) => logs.push(line),
    })
    expect(calls).toHaveLength(0)
    expect(
      logs.some((line) => line.includes('install.ps1') && line.includes('-HindsightOnly')),
    ).toBe(true)
  })

  it('does nothing outside Windows and reports a failed phase', () => {
    const logs: string[] = []
    runHindsightSetup({
      platform: 'linux',
      scriptPath: '/repo/install.ps1',
      home: '/state/dsh-home',
      run: () => {
        throw new Error('must not run')
      },
      log: (line) => logs.push(line),
    })
    expect(logs).toEqual([])
    const failures: string[] = []
    runHindsightSetup({
      platform: 'win32',
      interactive: true,
      scriptPath: '/repo/install.ps1',
      home: '/state/dsh-home',
      run: () => 1,
      log: (line) => failures.push(line),
    })
    expect(failures).toContain('Hindsight phase exited with 1; the host starts without memory')
  })
})

describe('artifactSnapshot', () => {
  it('captures nested host artifacts and reports their change', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-dev-snapshot-'))
    const pkgDir = join(dir, 'packages', 'plugin-alpha')
    mkdirSync(join(pkgDir, 'lib', 'host'), { recursive: true })
    writeFileSync(join(pkgDir, 'lib', 'client.js'), '// client', 'utf8')
    const nested = join(pkgDir, 'lib', 'host', 'nested.js')
    writeFileSync(nested, '// nested', 'utf8')
    const packages: WorkspacePackage[] = [
      {
        dir: pkgDir,
        relativeDir: 'packages/plugin-alpha',
        manifest: { name: '@dsh-studio/plugin-alpha', version: '0.54.0' },
      },
    ]
    try {
      const before = artifactSnapshot(packages)
      expect(before.has(nested)).toBe(true)
      const later = new Date(Date.now() + 5000)
      utimesSync(nested, later, later)
      expect(changedArtifacts(before, artifactSnapshot(packages))).toContain(nested)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('workspaceDevPlugins', () => {
  it('maps package names and directory names', () => {
    const packages: WorkspacePackage[] = [
      {
        dir: '/repo/packages/plugin-alpha',
        relativeDir: 'packages/plugin-alpha',
        manifest: { name: '@dsh-studio/plugin-alpha', version: '0.54.0' },
      },
    ]
    expect(workspaceDevPlugins(packages)).toEqual([
      {
        name: '@dsh-studio/plugin-alpha',
        dir: '/repo/packages/plugin-alpha',
        shortName: 'plugin-alpha',
      },
    ])
  })
})
