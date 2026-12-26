import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { inject } from '../src/host/index.ts'

/**
 * Manifest and package-shape verification for the coordinator bundle: the
 * version, engine pin, exports, publishable files, row id, and absence of
 * install-time scripts are the installer's contract.
 */

const packageDir = fileURLToPath(new URL('..', import.meta.url))
const repositoryRoot = fileURLToPath(new URL('../../../', import.meta.url))
const PACKAGE_NAME = '@dsh-studio/plugin-coordinator'

function readJson(relative: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(repositoryRoot, relative), 'utf8')) as Record<string, unknown>
}

describe('coordinator package metadata', () => {
  const manifest = readJson('packages/plugin-coordinator/package.json')
  const rootManifest = readJson('package.json')
  const dsh = readJson('dsh.json')

  it('uses the repository version, the exact engine range, and the bundle patch', () => {
    expect(manifest.name).toBe(PACKAGE_NAME)
    expect(manifest.version).toBe(rootManifest.version)
    expect((manifest.engines as Record<string, unknown>).dsh).toBe(dsh.enginesDsh)
    expect(manifest.dsh).toMatchObject({
      bundle: { patch: './cordis.patch.yml' },
      client: {
        platform: 'web',
        immediately: true,
        inject: ['@deepseek-ai/dsh-client-ui-workspace'],
        external: ['@deepseek-ai/dsh-client-ui-primitives'],
      },
    })
  })

  it('exports both halves and every publishable asset', () => {
    expect(manifest.main).toBe('lib/index.js')
    expect(manifest.types).toBe('lib/index.d.ts')
    const exports = manifest.exports as Record<string, unknown>
    expect(exports['.']).toEqual({ types: './lib/index.d.ts', default: './lib/index.js' })
    expect(exports['./client']).toBe('./lib/client.js')
    expect(exports['./cordis.patch.yml']).toBe('./cordis.patch.yml')
    expect(exports['./cordis.fragment.yml']).toBe('./cordis.fragment.yml')
    expect(exports['./locale/*.json']).toBe('./locale/*.json')
    expect(exports['./icon']).toBe('./icon.svg')
    expect(exports['./package.json']).toBe('./package.json')
    const files = manifest.files as string[]
    for (const file of [
      'icon.svg',
      'locale/*.json',
      'lib/index.js',
      'lib/index.d.ts',
      'lib/client.js',
      'cordis.patch.yml',
      'cordis.fragment.yml',
    ]) {
      expect(files).toContain(file)
    }
  })

  it('declares the shared peer and pins every imported DSH package', () => {
    expect(manifest.peerDependencies).toEqual({ '@deepseek-ai/cordis': '~4.3.0' })
    const devDependencies = manifest.devDependencies as Record<string, string>
    expect(devDependencies['@deepseek-ai/cordis']).toBe('4.3.0')
    expect(devDependencies['@deepseek-ai/dsh-client-ui-primitives']).toBe(dsh.runtime)
    expect(devDependencies['@deepseek-ai/dsh-llm']).toBe(dsh.runtime)
    const inventory = readFileSync(
      join(repositoryRoot, 'packages/plugin-dependencies/dependencies.yml'),
      'utf8',
    )
    const start = inventory.indexOf('  - id: schemastery\n')
    const end = inventory.indexOf('\n  - id: ', start + 1)
    const block = inventory.slice(start, end === -1 ? undefined : end)
    const range = /^ {4}range: "([^"]+)"$/mu.exec(block)?.[1]
    expect(range).toBeDefined()
    expect((manifest.dependencies as Record<string, string>)['@deepseek-ai/schemastery']).toBe(
      range,
    )
  })

  it('declares no install-time scripts', () => {
    for (const name of ['preinstall', 'install', 'postinstall', 'prepare', 'prepack']) {
      expect(manifest.scripts).toBeUndefined()
      expect((manifest as Record<string, unknown>)[name]).toBeUndefined()
    }
  })

  it('injects the DSH 0.4 timer service name', () => {
    expect(inject).toContain('std:timer')
    expect(inject).not.toContain('timer')
  })

  it('declares the globally unique fragment row', () => {
    const fragment = readFileSync(join(packageDir, 'cordis.fragment.yml'), 'utf8')
    expect(fragment).toContain('- id: dsh-studio-coordinator')
    const packagesDir = join(repositoryRoot, 'packages')
    const owners = readdirSync(packagesDir)
      .filter((entry) => entry.startsWith('plugin-'))
      .filter((entry) => {
        const path = join(packagesDir, entry, 'cordis.fragment.yml')
        return existsSync(path) && readFileSync(path, 'utf8').includes('dsh-studio-coordinator')
      })
    expect(owners).toEqual(['plugin-coordinator'])
  })

  it('ships the market metadata and an SVG icon', () => {
    const locale = JSON.parse(readFileSync(join(packageDir, 'locale', 'en.json'), 'utf8')) as {
      meta?: { title?: unknown; description?: unknown }
    }
    expect(locale.meta?.title).toBe('Coordinator')
    expect(typeof locale.meta?.description).toBe('string')
    const icon = readFileSync(join(packageDir, 'icon.svg'), 'utf8')
    expect(icon).toContain('<svg')
    expect(icon).toContain('xmlns="http://www.w3.org/2000/svg"')
  })

  it('is referenced by the root TypeScript project so the build emits it', () => {
    const rootTsconfig = readJson('tsconfig.json') as {
      references?: Array<{ path?: string }>
    }
    expect(
      rootTsconfig.references?.some(
        (reference) => reference.path === './packages/plugin-coordinator',
      ),
    ).toBe(true)
    expect(existsSync(join(packageDir, 'tsconfig.json'))).toBe(true)
  })
})
