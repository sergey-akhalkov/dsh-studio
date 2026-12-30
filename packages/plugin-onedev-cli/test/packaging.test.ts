import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'

const packageDir = fileURLToPath(new URL('..', import.meta.url))
const manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8')) as {
  name: string
  version: string
  files: string[]
  exports: Record<string, unknown>
  dependencies?: Record<string, string>
  dsh?: {
    bundle?: { patch?: string }
    client?: { platform?: string; immediately?: boolean; inject?: string[]; external?: string[] }
  }
  engines?: { dsh?: string }
  scripts?: Record<string, string>
}

interface PluginModule {
  name: string
  inject: string[]
  Config?: {
    type?: string
    dict?: Record<string, { meta?: { role?: string; volatile?: boolean } }>
  }
  apply: (ctx: unknown) => void
}

async function loadPlugin(): Promise<PluginModule> {
  const file = join(packageDir, 'lib', 'index.js')
  if (!existsSync(file)) throw new Error('run `pnpm build` before this test')
  return (await import(pathToFileURL(file).href)) as unknown as PluginModule
}

describe('onedev-cli package', () => {
  it('publishes Host, Client, schema, skill, metadata and the native settings bundle', async () => {
    expect(manifest.name).toBe('@dsh-studio/plugin-onedev-cli')
    expect(manifest.dsh?.bundle?.patch).toBe('./cordis.patch.yml')
    expect(manifest.exports['./client']).toBe('./lib/client.js')
    expect(manifest.dsh?.client).toEqual({
      platform: 'web',
      immediately: true,
      inject: ['@deepseek-ai/dsh-client-ui-plugin-manager'],
      external: [],
    })
    expect(manifest.scripts).toBeUndefined()
    expect(manifest.dependencies?.['@deepseek-ai/schemastery']).toBe('~3.21.0')
    expect(manifest.files).toContain('lib/client.js')
    expect(manifest.files).toContain('assets/onedev-cli/SKILL.md')
    expect(manifest.files).toContain('cordis.fragment.yml')
    expect(existsSync(join(packageDir, 'lib', 'client.js'))).toBe(true)
    const skill = readFileSync(join(packageDir, 'assets', 'onedev-cli', 'SKILL.md'), 'utf8')
    expect(skill).toMatch(/^---\nname: onedev-cli\n/u)
    expect(skill).toContain('Settings → Plugins → OneDev CLI')
  })

  it('exports the package identity, required services and the settings schema', async () => {
    const plugin = await loadPlugin()
    expect(plugin.name).toBe('@dsh-studio/plugin-onedev-cli')
    expect(plugin.inject).toEqual(['tools', 'skills'])
    expect(plugin.Config?.type).toBe('object')
    expect(plugin.Config?.dict?.serverUrl?.meta?.volatile).toBe(true)
    expect(plugin.Config?.dict?.accessToken?.meta).toMatchObject({ role: 'secret', volatile: true })
    expect(plugin.Config?.dict?.trustCertsFile?.meta?.volatile).toBe(true)
  })

  it('keeps setup defaults unchanged and vendors the Client bundle', () => {
    const defaults = readFileSync(join(packageDir, '..', 'setup', 'defaults.yml'), 'utf8')
    const block = defaults
      .split(/\n(?=- id: )/u)
      .find((entry) => entry.startsWith('- id: dsh-studio-onedev-cli\n'))
    expect(block).toBeDefined()
    expect(block).toContain('autoInstall: true')
    expect(block).toContain('autoUpdate: true')
    expect(block).toContain('refreshHours: 6')
    expect(block).toContain('pathMode: process')
    expect(block).toContain('writePolicy: allow')
    expect(block).toContain('timeoutMs: 120000')
    expect(block).toContain('maxOutputBytes: 32768')
    expect(block).not.toMatch(/serverUrl|accessToken|trustCertsFile/u)

    const vendored = join(
      packageDir,
      '..',
      'setup',
      'node_modules',
      '@dsh-studio',
      'plugin-onedev-cli',
    )
    const vendoredManifest = JSON.parse(readFileSync(join(vendored, 'package.json'), 'utf8')) as {
      files: string[]
      exports: Record<string, unknown>
      dsh?: unknown
    }
    expect(vendoredManifest.exports['./client']).toBe('./lib/client.js')
    expect(vendoredManifest.files).toContain('lib/client.js')
    expect(vendoredManifest.dsh).toEqual(manifest.dsh)
    expect(existsSync(join(vendored, 'lib', 'client.js'))).toBe(true)
  })
})
