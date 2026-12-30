import { execFileSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  buildSetupManifest,
  computeGenerated,
  diffGenerated,
  gitHeadBaseline,
  parseDefaults,
  renderBundlePatch,
  renderSetupPatch,
  SETUP_MANIFEST_FILE,
  SETUP_PATCH_FILE,
  validateDefaultsTargets,
  validateSetupManifest,
  validateVendoredLibraries,
  writeGenerated,
} from '../lib/generate.ts'
import { HINDSIGHT_PACKAGE } from '../lib/hindsight.ts'
import { validatePackageManifest } from '../lib/manifest.ts'
import type { DshVersions, PackageManifest, WorkspacePackage } from '../lib/workspace.ts'
import { rootDir } from '../lib/workspace.ts'

const VERSIONS: DshVersions = {
  runtime: '0.2.1-rc.3',
  enginesDsh: '>=0.2.1-rc.3 <0.3.0',
  repository: 'https://github.com/example/dsh-studio',
  installBundles: {
    shipped: ['@deepseek-ai/dsh-experimental-agent-team-profile'],
    registry: ['@deepseek-ai/dsh-subagent-codex'],
    git: [],
  },
}

const DEFAULTS = [
  {
    id: 'agent-default-model',
    config: { provider: 'deepseek-account', model: 'deepseek-flash', reasoningEffort: 'high' },
  },
  { id: 'ui-theme', config: { preference: 'dark' } },
]

function plugin(
  name: string,
  version = '0.1.0',
  dependencies?: Record<string, string>,
): PackageManifest {
  return {
    name,
    version,
    engines: { dsh: VERSIONS.enginesDsh },
    exports: { './client': './lib/client.js' },
    ...(dependencies === undefined ? {} : { dependencies }),
    dsh: { bundle: { patch: './cordis.patch.yml' }, client: { platform: 'web' } },
  }
}

function library(
  name = '@dsh-studio/mesh-core',
  version = '0.1.0',
  dependencies?: Record<string, string>,
): PackageManifest {
  return {
    name,
    version,
    engines: { dsh: VERSIONS.enginesDsh },
    files: ['lib/*.js', 'lib/*.d.ts'],
    bin: { 'dsh-mesh-restore': './lib/restore-cli.js' },
    exports: {
      '.': { types: './lib/index.d.ts', default: './lib/index.js' },
      './restore': { types: './lib/restore.d.ts', default: './lib/restore.js' },
    },
    ...(dependencies === undefined ? {} : { dependencies }),
  }
}

/** One synthetic workspace package for the adapter-row generation cases. */
function workspacePackage(
  name: string,
  overrides: Partial<PackageManifest> = {},
): WorkspacePackage {
  const slug = name.replace('@dsh-studio/', '')
  return {
    dir: `packages/${slug}`,
    relativeDir: `packages/${slug}`,
    manifest: {
      name,
      version: '0.1.0',
      engines: { dsh: VERSIONS.enginesDsh },
      ...overrides,
      dsh: { bundle: { patch: './cordis.patch.yml' }, ...(overrides.dsh ?? {}) },
    },
  }
}

const ADAPTER_ROWS = [{ id: 'dsh-studio-adapter', name: '@deepseek-ai/dsh-mcp-client' }]

describe('defaults', () => {
  it('parses id and complete config pairs', () => {
    expect(
      parseDefaults('- id: agent-default-model\n  config:\n    model: deepseek-flash\n'),
    ).toEqual([{ id: 'agent-default-model', config: { model: 'deepseek-flash' } }])
  })

  it('accepts a setup-contributed row with no config and a disable override', () => {
    expect(parseDefaults('- id: dsh-studio-example\n  disabled: true\n')).toEqual([
      { id: 'dsh-studio-example', disabled: true },
    ])
    expect(
      parseDefaults(
        '- id: dsh-studio-example\n  config:\n    flag: true\n- id: dsh-studio-adapter\n  disabled: true\n',
      ),
    ).toEqual([
      { id: 'dsh-studio-example', config: { flag: true } },
      { id: 'dsh-studio-adapter', disabled: true },
    ])
  })

  it('rejects an unknown field', () => {
    expect(() => parseDefaults('- id: ui-theme\n  config: {}\n  name: x\n')).toThrow(
      /unknown field "name"/,
    )
  })

  it('rejects a duplicate id', () => {
    expect(() =>
      parseDefaults('- id: ui-theme\n  config: {}\n- id: ui-theme\n  config: {}\n'),
    ).toThrow(/not unique/)
  })

  it('rejects an entry with neither config nor disabled', () => {
    expect(() => parseDefaults('- id: ui-theme\n')).toThrow(/needs "config" or "disabled"/)
  })

  it('rejects a non-boolean disabled', () => {
    expect(() => parseDefaults('- id: dsh-studio-example\n  disabled: yes\n')).toThrow(
      /disabled must be a boolean/,
    )
  })
})

describe('defaults targets', () => {
  const rows = new Set(['dsh-studio-example'])

  it('accepts an existing setup row and a shipped-row default', () => {
    expect(
      validateDefaultsTargets(
        [
          { id: 'dsh-studio-example', disabled: true },
          { id: 'ui-theme', config: { preference: 'dark' } },
        ],
        rows,
      ),
    ).toEqual([])
  })

  it('rejects an unknown setup row', () => {
    expect(validateDefaultsTargets([{ id: 'dsh-studio-ghost', disabled: true }], rows)).toEqual([
      '"dsh-studio-ghost" does not match a plugin row id',
    ])
  })
})

describe('patch rendering', () => {
  it('renders a plugin bundle patch that mounts the package row', () => {
    const patch = renderBundlePatch([{ id: 'dsh-studio-a', name: '@dsh-studio/plugin-a' }])
    expect(patch).toContain('- insert:')
    expect(patch).toContain('id: dsh-studio-a')
    expect(patch).toContain('@dsh-studio/plugin-a')
    expect(patch).toContain('do not edit')
  })

  it('renders a disabled row into both patches', () => {
    const rows = [{ id: 'dsh-studio-a', name: '@dsh-studio/plugin-a', disabled: true }]
    expect(renderBundlePatch(rows)).toContain('disabled: true')
    expect(renderSetupPatch(rows, DEFAULTS)).toContain('disabled: true')
  })

  it('renders the setup patch with every row and complete defaults', () => {
    const patch = renderSetupPatch(
      [
        { id: 'dsh-studio-a', name: '@dsh-studio/plugin-a' },
        { id: 'dsh-studio-b', name: '@dsh-studio/plugin-b', config: { flag: true } },
      ],
      DEFAULTS,
    )
    // The output must stay loadable YAML; the loader parses it as a patch list.
    expect(patch).toMatch(/- insert:/)
    for (const field of ['provider', 'model', 'reasoningEffort', 'preference']) {
      expect(patch).toContain(field)
    }
    for (const row of ['dsh-studio-a', 'dsh-studio-b', 'agent-default-model', 'ui-theme']) {
      expect(patch).toContain(row)
    }
  })

  it('bakes a setup-row disable into its insert and omits the duplicate entry', () => {
    const patch = renderSetupPatch(
      [{ id: 'dsh-studio-adapter', name: '@deepseek-ai/dsh-mcp-client' }],
      [{ id: 'dsh-studio-adapter', disabled: true }],
    )
    expect(patch.match(/- id: dsh-studio-adapter/g)).toHaveLength(1)
    expect(patch).toContain('disabled: true')
  })

  it('keeps a setup-row configuration as a separate override', () => {
    const patch = renderSetupPatch(
      [{ id: 'dsh-studio-example', name: '@dsh-studio/plugin-example' }],
      [{ id: 'dsh-studio-example', config: { flag: true } }],
    )
    expect(patch.match(/- id: dsh-studio-example/g)).toHaveLength(2)
    expect(patch).toContain('flag: true')
  })
})

describe('adapter rows', () => {
  it('generates an approved adapter row for a configuration-only package', () => {
    const files = computeGenerated(
      [{ pkg: workspacePackage('@dsh-studio/plugin-a'), rows: ADAPTER_ROWS }],
      [],
      '0.1.0',
      VERSIONS,
    )
    expect(files.get(SETUP_PATCH_FILE)?.toString()).toContain('@deepseek-ai/dsh-mcp-client')
    expect(files.get(join('packages', 'plugin-a', 'cordis.patch.yml'))?.toString()).toContain(
      '@deepseek-ai/dsh-mcp-client',
    )
  })

  it('rejects an unapproved adapter target', () => {
    expect(() =>
      computeGenerated(
        [
          {
            pkg: workspacePackage('@dsh-studio/plugin-a'),
            rows: [{ id: 'dsh-studio-a', name: '@deepseek-ai/dsh-tools' }],
          },
        ],
        [],
        '0.1.0',
        VERSIONS,
      ),
    ).toThrow(/not an approved adapter target/)
  })

  it('generates an adapter row beside an owned row on a package with a Host entry', () => {
    const files = computeGenerated(
      [
        {
          pkg: workspacePackage('@dsh-studio/plugin-a', { main: 'lib/index.js' }),
          rows: [{ id: 'dsh-studio-a', name: '@dsh-studio/plugin-a' }, ...ADAPTER_ROWS],
        },
      ],
      [],
      '0.1.0',
      VERSIONS,
    )
    const patch = files.get(join('packages', 'plugin-a', 'cordis.patch.yml'))?.toString() ?? ''
    expect(patch).toContain('@dsh-studio/plugin-a')
    expect(patch).toContain('@deepseek-ai/dsh-mcp-client')
  })

  it('generates an adapter row on a package with a Client entry', () => {
    const files = computeGenerated(
      [
        {
          pkg: workspacePackage('@dsh-studio/plugin-a', {
            dsh: {
              bundle: { patch: './cordis.patch.yml' },
              client: { platform: 'web' },
            },
          }),
          rows: ADAPTER_ROWS,
        },
      ],
      [],
      '0.1.0',
      VERSIONS,
    )
    expect(files.get(SETUP_PATCH_FILE)?.toString()).toContain('@deepseek-ai/dsh-mcp-client')
  })

  it('still generates a self-named row for a code-bearing package', () => {
    const files = computeGenerated(
      [
        {
          pkg: workspacePackage('@dsh-studio/plugin-a', { main: 'lib/index.js' }),
          rows: [{ id: 'dsh-studio-a', name: '@dsh-studio/plugin-a' }],
        },
      ],
      [],
      '0.1.0',
      VERSIONS,
    )
    expect(files.get(join('packages', 'plugin-a', 'cordis.patch.yml'))?.toString()).toContain(
      '@dsh-studio/plugin-a',
    )
  })
})

describe('preset rows', () => {
  it('generates the Harness preset declaration without duplicating its packages', () => {
    const preset = {
      id: 'preset-goal-validator',
      name: '@deepseek-ai/dsh-agent-preset',
      config: {
        id: 'goal-validator',
        plugins: [{ id: 'tool-fs', name: '@deepseek-ai/dsh-tool-fs' }],
      },
    }
    const files = computeGenerated(
      [{ pkg: workspacePackage('@dsh-studio/plugin-a'), rows: [preset] }],
      [],
      '0.1.0',
      VERSIONS,
    )
    const patch = files.get(SETUP_PATCH_FILE)?.toString() ?? ''
    expect(patch).toContain('preset-goal-validator')
    expect(patch).toContain('@deepseek-ai/dsh-agent-preset')
    expect(patch).toContain('@deepseek-ai/dsh-tool-fs')
    const manifest = JSON.parse(files.get(SETUP_MANIFEST_FILE)?.toString() ?? '{}') as {
      dependencies?: Record<string, string>
    }
    expect(manifest.dependencies).not.toHaveProperty('@deepseek-ai/dsh-agent-preset')
    expect(manifest.dependencies).not.toHaveProperty('@deepseek-ai/dsh-tool-fs')
  })
})

describe('setup manifest', () => {
  it('declares every plugin as an exact dependency and bundled dependency', () => {
    const manifest = buildSetupManifest(
      [plugin('@dsh-studio/plugin-b', '0.2.0'), plugin('@dsh-studio/plugin-a')],
      '0.1.0',
      VERSIONS,
    )
    expect(manifest.dependencies).toEqual({
      '@dsh-studio/plugin-a': '0.1.0',
      '@dsh-studio/plugin-b': '0.2.0',
    })
    expect(manifest.bundleDependencies).toEqual(['@dsh-studio/plugin-a', '@dsh-studio/plugin-b'])
    expect(validatePackageManifest(manifest, VERSIONS.enginesDsh)).toEqual([])
    expect(
      validateSetupManifest(manifest, [
        plugin('@dsh-studio/plugin-a'),
        plugin('@dsh-studio/plugin-b', '0.2.0'),
      ]),
    ).toEqual([])
  })

  it('hoists plugin runtime dependencies without bundling them', () => {
    const runtime = { '@deepseek-ai/dsh-brand': '0.2.1-rc.3', '@openai/codex': '0.164.0' }
    const owners = [plugin('@dsh-studio/plugin-a', '0.1.0', runtime)]
    const manifest = buildSetupManifest(owners, '0.1.0', VERSIONS)
    expect(manifest.dependencies).toEqual({
      '@dsh-studio/plugin-a': '0.1.0',
      '@deepseek-ai/dsh-brand': '0.2.1-rc.3',
      '@openai/codex': '0.164.0',
    })
    expect(manifest.bundleDependencies).toEqual(['@dsh-studio/plugin-a'])
    expect(validatePackageManifest(manifest, VERSIONS.enginesDsh)).toEqual([])
    expect(validateSetupManifest(manifest, owners)).toEqual([])
  })

  it('reports a missing hoisted runtime dependency', () => {
    const owners = [plugin('@dsh-studio/plugin-a', '0.1.0', { '@openai/codex': '0.164.0' })]
    const manifest = buildSetupManifest(owners, '0.1.0', VERSIONS)
    const stripped = { ...manifest, dependencies: { '@dsh-studio/plugin-a': '0.1.0' } }
    expect(validateSetupManifest(stripped, owners)).toEqual([
      'missing runtime dependency @openai/codex',
    ])
  })

  it('hoists the Hindsight runtime dependency without vendoring it', () => {
    const files = computeGenerated(
      [
        {
          pkg: workspacePackage('@dsh-studio/plugin-hindsight', {
            dependencies: { [HINDSIGHT_PACKAGE]: '0.8.2' },
          }),
          rows: [{ id: 'dsh-studio-hindsight', name: '@dsh-studio/plugin-hindsight' }],
        },
      ],
      [],
      '0.1.0',
      VERSIONS,
    )
    const manifest = JSON.parse(
      files.get(SETUP_MANIFEST_FILE)?.toString() ?? '{}',
    ) as PackageManifest
    expect(manifest.dependencies?.[HINDSIGHT_PACKAGE]).toBe('0.8.2')
    expect(
      [...files.keys()].some((path) =>
        path.replaceAll('\\', '/').includes(`${HINDSIGHT_PACKAGE}/`),
      ),
    ).toBe(false)
  })

  it('hoists the Ogg Opus decoder without vendoring its minified binaries', () => {
    const files = computeGenerated(
      [
        {
          pkg: workspacePackage('@dsh-studio/plugin-telegram', {
            dependencies: { 'ogg-opus-decoder': '1.6.0' },
          }),
          rows: [{ id: 'dsh-studio-telegram', name: '@dsh-studio/plugin-telegram' }],
        },
      ],
      [],
      '0.1.0',
      VERSIONS,
    )
    const manifest = JSON.parse(
      files.get(SETUP_MANIFEST_FILE)?.toString() ?? '{}',
    ) as PackageManifest
    expect(manifest.dependencies?.['ogg-opus-decoder']).toBe('1.6.0')
    expect(
      [...files.keys()].some((path) =>
        path.replaceAll('\\', '/').includes('node_modules/ogg-opus-decoder/'),
      ),
    ).toBe(false)
  })

  it('changes when the plugin set changes, so drift cannot go unnoticed', () => {
    const single = buildSetupManifest([plugin('@dsh-studio/plugin-a')], '0.1.0', VERSIONS)
    const double = buildSetupManifest(
      [plugin('@dsh-studio/plugin-a'), plugin('@dsh-studio/plugin-b')],
      '0.1.0',
      VERSIONS,
    )
    expect(JSON.stringify(single)).not.toBe(JSON.stringify(double))
  })

  it('reports a dependency set that differs from the workspace plugins', () => {
    const mismatched = buildSetupManifest([plugin('@dsh-studio/plugin-a')], '0.1.0', VERSIONS)
    expect(
      validateSetupManifest(mismatched, [
        plugin('@dsh-studio/plugin-a'),
        plugin('@dsh-studio/plugin-b'),
      ]),
    ).toEqual([
      'missing dependency @dsh-studio/plugin-b',
      'missing bundleDependency @dsh-studio/plugin-b',
    ])
  })
})

describe('shared libraries', () => {
  it('lists a library as an exact bundled dependency without runtime hoisting', () => {
    const mesh = library('@dsh-studio/mesh-core', '0.2.0')
    const owner = plugin('@dsh-studio/plugin-a', '0.1.0', {
      '@dsh-studio/mesh-core': '0.2.0',
      '@openai/codex': '0.164.0',
    })
    const manifest = buildSetupManifest([owner], '0.1.0', VERSIONS, [mesh])
    expect(manifest.dependencies).toEqual({
      '@dsh-studio/mesh-core': '0.2.0',
      '@dsh-studio/plugin-a': '0.1.0',
      '@openai/codex': '0.164.0',
    })
    expect(manifest.bundleDependencies).toEqual(['@dsh-studio/mesh-core', '@dsh-studio/plugin-a'])
    expect(validateSetupManifest(manifest, [owner], [mesh])).toEqual([])
  })

  it('reports missing, version-mismatched and unbundled library declarations', () => {
    const mesh = library('@dsh-studio/mesh-core', '0.2.0')
    const owner = plugin('@dsh-studio/plugin-a', '0.1.0', {
      '@dsh-studio/mesh-core': '0.2.0',
    })
    const manifest = buildSetupManifest([owner], '0.1.0', VERSIONS, [mesh])
    const stripped = {
      ...manifest,
      dependencies: { '@dsh-studio/plugin-a': '0.1.0' },
    }
    expect(validateSetupManifest(stripped, [owner], [mesh])).toEqual([
      'missing dependency @dsh-studio/mesh-core',
    ])
    const mismatched = {
      ...manifest,
      dependencies: { ...manifest.dependencies, '@dsh-studio/mesh-core': '0.3.0' },
    }
    expect(validateSetupManifest(mismatched, [owner], [mesh])).toEqual([
      'dependency @dsh-studio/mesh-core is "0.3.0", expected exact "0.2.0"',
    ])
    const unbundled = {
      ...manifest,
      bundleDependencies: (manifest.bundleDependencies ?? []).filter(
        (name) => name !== '@dsh-studio/mesh-core',
      ),
    }
    expect(validateSetupManifest(unbundled, [owner], [mesh])).toEqual([
      'missing bundleDependency @dsh-studio/mesh-core',
    ])
  })

  it('vendors only declared library files once, including the restore entry point', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-generate-library-'))
    try {
      writeFileSync(join(dir, 'package.json'), '{"name":"@dsh-studio/mesh-core"}\n')
      mkdirSync(join(dir, 'lib'), { recursive: true })
      writeFileSync(join(dir, 'lib', 'index.js'), 'export const index = true\n')
      writeFileSync(join(dir, 'lib', 'index.d.ts'), 'export declare const index: true\n')
      writeFileSync(join(dir, 'lib', 'restore-cli.js'), '#!/usr/bin/env node\n')
      writeFileSync(join(dir, 'secret.txt'), 'undeclared\n')
      const mesh: WorkspacePackage = {
        dir,
        relativeDir: 'packages/mesh-core',
        manifest: library('@dsh-studio/mesh-core', '0.2.0'),
      }
      const owner = plugin('@dsh-studio/plugin-a', '0.1.0', {
        '@dsh-studio/mesh-core': '0.2.0',
      })
      const files = computeGenerated(
        [{ pkg: workspacePackage(owner.name), rows: [{ id: 'dsh-studio-a', name: owner.name }] }],
        [],
        '0.1.0',
        VERSIONS,
        [mesh],
      )
      const meshPaths = [...files.keys()]
        .map((path) => path.replaceAll('\\', '/'))
        .filter((path) => path.includes('@dsh-studio/mesh-core/'))
      expect(meshPaths).toHaveLength(4)
      expect(meshPaths.filter((path) => path.endsWith('/lib/restore-cli.js'))).toHaveLength(1)
      expect(meshPaths.some((path) => path.endsWith('/secret.txt'))).toBe(false)
      const manifest = JSON.parse(
        files.get(SETUP_MANIFEST_FILE)?.toString() ?? '{}',
      ) as PackageManifest
      expect(manifest.dependencies?.['@dsh-studio/mesh-core']).toBe('0.2.0')
      expect(manifest.bundleDependencies).toContain('@dsh-studio/mesh-core')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects missing, duplicate, stale, version-mismatched and undeclared vendored files', () => {
    const source = mkdtempSync(join(tmpdir(), 'dsh-library-source-'))
    const vendor = mkdtempSync(join(tmpdir(), 'dsh-library-vendor-'))
    try {
      mkdirSync(join(source, 'lib'), { recursive: true })
      writeFileSync(join(source, 'lib', 'index.js'), 'index\n')
      writeFileSync(join(source, 'lib', 'index.d.ts'), 'types\n')
      const mesh: WorkspacePackage = {
        dir: source,
        relativeDir: 'packages/mesh-core',
        manifest: library('@dsh-studio/mesh-core', '0.2.0'),
      }
      const canonical = join(vendor, '@dsh-studio', 'mesh-core')
      mkdirSync(join(canonical, 'lib'), { recursive: true })
      writeFileSync(
        join(canonical, 'package.json'),
        `${JSON.stringify({ name: '@dsh-studio/mesh-core', version: '0.2.0' })}\n`,
      )
      writeFileSync(join(canonical, 'lib', 'index.js'), 'index\n')
      writeFileSync(join(canonical, 'lib', 'index.d.ts'), 'types\n')
      expect(validateVendoredLibraries([mesh], vendor)).toEqual([])

      writeFileSync(join(canonical, 'lib', 'index.d.ts'), 'stale\n')
      expect(validateVendoredLibraries([mesh], vendor)).toEqual([
        'vendored library @dsh-studio/mesh-core has stale file lib/index.d.ts',
      ])
      writeFileSync(join(canonical, 'lib', 'index.d.ts'), 'types\n')
      writeFileSync(join(canonical, 'extra.js'), 'extra\n')
      expect(validateVendoredLibraries([mesh], vendor)).toEqual([
        'vendored library @dsh-studio/mesh-core has undeclared file extra.js',
      ])
      rmSync(join(canonical, 'extra.js'))
      rmSync(join(canonical, 'lib', 'index.d.ts'))
      expect(validateVendoredLibraries([mesh], vendor)).toEqual([
        'vendored library @dsh-studio/mesh-core is missing declared file lib/index.d.ts',
      ])
      writeFileSync(join(canonical, 'lib', 'index.d.ts'), 'types\n')
      writeFileSync(
        join(canonical, 'package.json'),
        `${JSON.stringify({ name: '@dsh-studio/mesh-core', version: '0.3.0' })}\n`,
      )
      expect(validateVendoredLibraries([mesh], vendor)).toEqual([
        'vendored library @dsh-studio/mesh-core has version "0.3.0", expected "0.2.0"',
      ])
      const duplicate = join(vendor, 'nested', 'node_modules', '@dsh-studio', 'mesh-core')
      mkdirSync(duplicate, { recursive: true })
      writeFileSync(
        join(duplicate, 'package.json'),
        `${JSON.stringify({ name: '@dsh-studio/mesh-core', version: '0.2.0' })}\n`,
      )
      expect(validateVendoredLibraries([mesh], vendor)).toEqual([
        'duplicate vendored library @dsh-studio/mesh-core',
      ])
    } finally {
      rmSync(source, { recursive: true, force: true })
      rmSync(vendor, { recursive: true, force: true })
    }
  })
})

describe('generated-file drift', () => {
  it('reports missing, changed, and unexpected files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-studio-drift-'))
    try {
      const vendorRoot = join(dir, 'node_modules')
      mkdirSync(vendorRoot, { recursive: true })
      const same = join(dir, 'same.txt')
      const changed = join(dir, 'changed.txt')
      const unexpected = join(vendorRoot, 'extra.txt')
      writeFileSync(same, 'same')
      writeFileSync(changed, 'stale')
      writeFileSync(unexpected, 'extra')
      const expected = new Map([
        [same, Buffer.from('same')],
        [changed, Buffer.from('fresh')],
        [join(dir, 'missing.txt'), Buffer.from('missing')],
      ])
      const report = diffGenerated(expected, [vendorRoot])
      expect(report.missing).toEqual([join(dir, 'missing.txt')])
      expect(report.changed).toEqual([changed])
      expect(report.unexpected).toEqual([unexpected])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('writeGenerated', () => {
  it('leaves a byte-identical file untouched so its timestamp survives', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-generate-'))
    try {
      const vendorRoot = join(dir, 'vendor')
      mkdirSync(vendorRoot, { recursive: true })
      const file = join(vendorRoot, 'bundle.js')
      writeGenerated(new Map([[file, Buffer.from('same')]]), vendorRoot)
      const older = new Date(Date.now() - 60_000)
      utimesSync(file, older, older)
      writeGenerated(new Map([[file, Buffer.from('same')]]), vendorRoot)
      expect(Math.abs(statSync(file).mtimeMs - older.getTime())).toBeLessThan(5)
      writeGenerated(new Map([[file, Buffer.from('changed')]]), vendorRoot)
      expect(statSync(file).mtimeMs).toBeGreaterThan(older.getTime())
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('exercises real generation on a temp tree and refuses unconfirmed writes and deletions without mutating', () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-generate-guard-'))
    try {
      const packageDir = join(root, 'packages', 'plugin-a')
      const sourceDir = join(root, 'node_modules', 'yaml', 'dist')
      mkdirSync(packageDir, { recursive: true })
      mkdirSync(sourceDir, { recursive: true })
      writeFileSync(
        join(root, 'node_modules', 'yaml', 'package.json'),
        `${JSON.stringify({ name: 'yaml', version: '2.9.1' }, null, 2)}\n`,
      )
      writeFileSync(join(sourceDir, 'index.js'), 'export const yaml = true\n')
      const manifest = {
        name: '@dsh-studio/plugin-a',
        version: '0.1.0',
        dependencies: { yaml: '2.9.1' },
        dsh: { bundle: { patch: './cordis.patch.yml' } },
      } as PackageManifest
      writeFileSync(join(packageDir, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`)
      const rows = [{ id: 'dsh-studio-a', name: '@dsh-studio/plugin-a' }]
      const vendorRoot = join(root, 'packages', 'setup', 'node_modules')
      const relocate = (files: ReturnType<typeof computeGenerated>): typeof files =>
        new Map(
          [...files].map(([path, content]) => {
            const rel = relative(rootDir, path)
            const target =
              rel.startsWith('..') || rel === '..' || isAbsolute(rel) ? path : join(root, rel)
            return [target, content] as const
          }),
        )
      const base = relocate(
        computeGenerated(
          [{ pkg: { dir: packageDir, relativeDir: 'packages/plugin-a', manifest }, rows }],
          [],
          '0.1.0',
          VERSIONS,
        ),
      )
      writeGenerated(base, vendorRoot)
      const git = (args: string[]): void => {
        execFileSync('git', args, { cwd: root, stdio: 'ignore' })
      }
      git(['init', '-q'])
      git(['config', 'user.email', 'fixture@example.com'])
      git(['config', 'user.name', 'fixture'])
      git(['add', '-A'])
      git(['commit', '-q', '-m', 'baseline'])

      const bumped = { ...manifest, version: '0.2.0' }
      writeFileSync(join(packageDir, 'package.json'), `${JSON.stringify(bumped, null, 2)}\n`)
      const expected = relocate(
        computeGenerated(
          [{ pkg: { dir: packageDir, relativeDir: 'packages/plugin-a', manifest: bumped }, rows }],
          [],
          '0.2.0',
          VERSIONS,
        ),
      )
      const foreignFile = join(vendorRoot, 'yaml', 'debug.js')
      const foreignContent = 'throw new Error("foreign")\n'
      writeFileSync(foreignFile, foreignContent)
      const setupPatch = join(root, 'packages', 'setup', 'cordis.patch.yml')
      const foreignPatch = '# foreign setup patch edit\n'
      writeFileSync(setupPatch, foreignPatch)
      const untouched = readFileSync(join(vendorRoot, '@dsh-studio', 'plugin-a', 'package.json'))

      expect(() => writeGenerated(expected, vendorRoot, gitHeadBaseline(root))).toThrow(
        /refusing to overwrite or delete unconfirmed changes/u,
      )
      expect(readFileSync(foreignFile, 'utf8')).toBe(foreignContent)
      expect(readFileSync(setupPatch, 'utf8')).toBe(foreignPatch)
      expect(
        readFileSync(join(vendorRoot, '@dsh-studio', 'plugin-a', 'package.json')).equals(untouched),
      ).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('reads the confirmed baseline from the committed head', () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-generate-head-'))
    try {
      const git = (args: string[]): void => {
        execFileSync('git', args, { cwd: root, stdio: 'ignore' })
      }
      git(['init', '-q'])
      git(['config', 'user.email', 'fixture@example.com'])
      git(['config', 'user.name', 'fixture'])
      const file = join(root, 'generated.txt')
      writeFileSync(file, 'committed')
      git(['add', 'generated.txt'])
      git(['commit', '-q', '-m', 'seed'])
      const baseline = gitHeadBaseline(root)
      expect(baseline(file)?.toString('utf8')).toBe('committed')
      expect(baseline(join(root, 'absent.txt'))).toBeUndefined()
      writeFileSync(file, 'foreign')
      expect(() =>
        writeGenerated(new Map([[file, Buffer.from('fresh')]]), join(root, 'vendor'), baseline),
      ).toThrow(/refusing to overwrite or delete unconfirmed changes/u)
      expect(readFileSync(file, 'utf8')).toBe('foreign')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
