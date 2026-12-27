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
  dsh?: { bundle?: { patch?: string }; client?: unknown }
  engines?: { dsh?: string }
  scripts?: Record<string, string>
  dependencies?: Record<string, string>
}

interface PluginModule {
  name: string
  inject: string[]
  apply: (ctx: unknown) => void
}

async function loadPlugin(): Promise<PluginModule> {
  const file = join(packageDir, 'lib', 'index.js')
  if (!existsSync(file)) throw new Error('run `pnpm build` before this test')
  return (await import(pathToFileURL(file).href)) as unknown as PluginModule
}

describe('onedev-cli package', () => {
  it('is a Host-only bundle with publishable runtime and skill assets', async () => {
    expect(manifest.name).toBe('@dsh-studio/plugin-onedev-cli')
    expect(manifest.dsh?.bundle?.patch).toBe('./cordis.patch.yml')
    expect(manifest.dsh?.client).toBeUndefined()
    expect(manifest.exports['./client']).toBeUndefined()
    expect(manifest.scripts).toBeUndefined()
    expect(manifest.dependencies).toBeUndefined()
    expect(manifest.files).toContain('assets/onedev-cli/SKILL.md')
    expect(manifest.files).toContain('cordis.fragment.yml')
    const skill = readFileSync(join(packageDir, 'assets', 'onedev-cli', 'SKILL.md'), 'utf8')
    expect(skill).toMatch(/^---\nname: onedev-cli\n/u)
  })

  it('exports the package identity and required services', async () => {
    const plugin = await loadPlugin()
    expect(plugin.name).toBe('@dsh-studio/plugin-onedev-cli')
    expect(plugin.inject).toEqual(['tools', 'skills'])
  })
})
