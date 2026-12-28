import { describe, expect, it } from 'vitest'
import { transformLockfileText, transformManifestText } from '../lib/release-version.ts'

describe('shared library release synchronization', () => {
  const names = new Set(['@dsh-studio/plugin-a', '@dsh-studio/mesh-core'])

  it('bumps the library version and the plugin pinned dependency together', () => {
    const mesh = JSON.parse(
      transformManifestText(
        `${JSON.stringify({ name: '@dsh-studio/mesh-core', version: '1.0.0' })}\n`,
        '1.1.0-rc.1',
        names,
      ),
    ) as { version: string }
    expect(mesh.version).toBe('1.1.0-rc.1')
    const plugin = JSON.parse(
      transformManifestText(
        `${JSON.stringify({
          name: '@dsh-studio/plugin-a',
          version: '1.0.0',
          dependencies: { '@dsh-studio/mesh-core': '1.0.0', other: '1.0.0' },
        })}\n`,
        '1.1.0-rc.1',
        names,
      ),
    ) as { version: string; dependencies: Record<string, string> }
    expect(plugin.version).toBe('1.1.0-rc.1')
    expect(plugin.dependencies).toEqual({
      '@dsh-studio/mesh-core': '1.1.0-rc.1',
      other: '1.0.0',
    })
  })

  it('updates the lockfile importer specifier for the library', () => {
    const lockfile = [
      "lockfileVersion: '9.0'",
      'importers:',
      '  packages/plugin-a:',
      '    dependencies:',
      "      '@dsh-studio/mesh-core':",
      '        specifier: 1.0.0',
      '        version: link:../mesh-core',
      '  packages/mesh-core: {}',
      '',
    ].join('\n')
    const updated = transformLockfileText(lockfile, '1.1.0-rc.1', names)
    expect(updated).toContain("'@dsh-studio/mesh-core':\n        specifier: 1.1.0-rc.1")
    expect(updated).not.toContain('specifier: 1.0.0')
  })
})
