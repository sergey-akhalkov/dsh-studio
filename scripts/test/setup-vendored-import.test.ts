import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { rootDir } from '../lib/workspace.ts'

/**
 * The setup bundle's vendored plugin copies must load from a linked checkout
 * without a profile install, so their runtime imports have to resolve from the
 * repository root. This exercises the real generated entry, not a mock.
 */
describe('vendored setup imports', () => {
  it('resolves the vendored OpenSpec host entry', async () => {
    const entry = join(
      rootDir,
      'packages/setup/node_modules/@dsh-studio/plugin-openspec/lib/index.js',
    )
    const module = (await import(pathToFileURL(entry).href)) as {
      name: string
      inject?: string[]
    }
    expect(module.name).toBe('@dsh-studio/plugin-openspec')
    expect(module.inject).toBeUndefined()
  })

  it('ships no removed vendored packages', () => {
    for (const name of ['plugin-nuphus-mcp', 'plugin-mcp-lazy']) {
      const removed = join(rootDir, 'packages/setup/node_modules/@dsh-studio', name)
      expect(existsSync(removed)).toBe(false)
    }
  })
})
