import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { PackageManifest } from '../lib/workspace.ts'
import { readJson, rootDir, setupDir } from '../lib/workspace.ts'

const vendorRoot = join(setupDir, 'node_modules')
const meshCoreDir = join(vendorRoot, '@dsh-studio', 'mesh-core')

describe('standalone mesh-core packaging', () => {
  it('pins mesh-core as a setup dependency without a bundle row or selection', () => {
    const setup = readJson<PackageManifest>(join(setupDir, 'package.json'))
    const mesh = readJson<PackageManifest>(join(rootDir, 'packages', 'mesh-core', 'package.json'))
    expect(setup.dependencies?.['@dsh-studio/mesh-core']).toBe(mesh.version)
    expect(setup.bundleDependencies).toContain('@dsh-studio/mesh-core')
    const patch = readFileSync(join(setupDir, 'cordis.patch.yml'), 'utf8')
    expect(patch).not.toContain('@dsh-studio/mesh-core')
    expect(patch).not.toContain('dsh-studio-mesh-core')
  })

  it('resolves mesh-core from either vendored plugin without relying on a workspace link', async () => {
    for (const plugin of ['plugin-telegram', 'plugin-remote-agents']) {
      const pluginDir = join(vendorRoot, '@dsh-studio', plugin)
      expect(existsSync(join(pluginDir, 'package.json'))).toBe(true)
      const requireFromPlugin = createRequire(join(pluginDir, 'package.json'))
      const resolved = requireFromPlugin.resolve('@dsh-studio/mesh-core/package.json')
      expect(resolved.replaceAll('\\', '/')).toContain(
        `/packages/setup/node_modules/@dsh-studio/mesh-core/package.json`,
      )
    }
    const entry = pathToFileURL(join(meshCoreDir, 'lib', 'index.js')).href
    const loaded = (await import(entry)) as { readonly MeshTransport?: unknown }
    expect(typeof loaded.MeshTransport).toBe('function')
  })

  it('resolves and runs the installed restore entry point from the generated setup bundle', () => {
    const manifest = readJson<PackageManifest>(join(meshCoreDir, 'package.json'))
    expect(manifest.bin?.['dsh-mesh-restore']).toBe('./lib/restore-cli.js')
    const entry = join(meshCoreDir, 'lib', 'restore-cli.js')
    expect(existsSync(entry)).toBe(true)
    const result = spawnSync(process.execPath, [entry, '--help'], {
      cwd: rootDir,
      encoding: 'utf8',
    })
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0)
    expect(result.stdout).toContain('dsh-mesh-restore')
  })
})
