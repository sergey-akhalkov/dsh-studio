import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

const packageDir = fileURLToPath(new URL('..', import.meta.url))
const vendored = join(
  packageDir,
  '..',
  'setup',
  'node_modules',
  '@dsh-studio',
  'plugin-weekly-git-cleanup',
)

describe('weekly-git-cleanup published package', () => {
  it('publishes every runtime module imported by the Host entry', () => {
    const manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8')) as {
      files: string[]
    }
    expect(manifest.files).toContain('lib/*.js')
    expect(manifest.files).toContain('assets/weekly-cleanup.md')
    for (const file of ['index.js', 'config.js', 'prompt.js', 'schedule.js', 'state.js']) {
      expect(existsSync(join(packageDir, 'lib', file))).toBe(true)
      expect(existsSync(join(vendored, 'lib', file))).toBe(true)
    }
    expect(existsSync(join(vendored, 'assets', 'weekly-cleanup.md'))).toBe(true)
  })

  it('imports the vendored setup copy without missing modules', async () => {
    const url = `${pathToFileURL(join(vendored, 'lib', 'index.js')).href}?t=${String(Date.now())}`
    const plugin = (await import(url)) as {
      name: string
      inject: string[]
      apply: unknown
      Config?: { type?: string }
    }
    expect(plugin.name).toBe('@dsh-studio/plugin-weekly-git-cleanup')
    expect(plugin.inject).toEqual(['schedule', 'sessionController'])
    expect(typeof plugin.apply).toBe('function')
    expect(plugin.Config?.type).toBe('object')
  })

  it('ships the lifecycle companion as a hidden group row', () => {
    for (const dir of [packageDir, vendored]) {
      const patch = parse(readFileSync(join(dir, 'cordis.patch.yml'), 'utf8')) as Array<{
        insert: unknown[]
      }>
      expect(patch.flatMap((entry) => entry.insert)).toEqual([
        {
          id: 'dsh-studio-weekly-git-cleanup',
          name: '@dsh-studio/plugin-weekly-git-cleanup',
        },
        {
          id: 'dsh-studio-weekly-git-cleanup-lifecycle',
          name: '@dsh-studio/plugin-weekly-git-cleanup',
          group: true,
          config: [],
        },
      ])
    }
  })
})
