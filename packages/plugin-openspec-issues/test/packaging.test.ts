import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { apply } from '../lib/index.js'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const pkg = fileURLToPath(new URL('../', import.meta.url))

describe('openspec issues package', () => {
  it('is a Host-only bundle with one globally named row', () => {
    const manifest = JSON.parse(readFileSync(`${pkg}package.json`, 'utf8'))
    expect(manifest.name).toBe('@dsh-studio/plugin-openspec-issues')
    expect(manifest.dsh).toEqual({ bundle: { patch: './cordis.patch.yml' } })
    expect(manifest.dsh.client).toBeUndefined()
    const fragment = readFileSync(`${pkg}cordis.fragment.yml`, 'utf8')
    expect(fragment).toContain('id: dsh-studio-openspec-issues')
  })

  it('ships a disabled owner row in the generated setup patch', () => {
    const defaults = readFileSync(`${root}packages/setup/defaults.yml`, 'utf8')
    expect(defaults).toMatch(/- id: dsh-studio-openspec-issues\n\s+disabled: true/)
    const patch = readFileSync(`${root}packages/setup/cordis.patch.yml`, 'utf8')
    expect(patch).toMatch(
      /- id: dsh-studio-openspec-issues\n\s+name: "@dsh-studio\/plugin-openspec-issues"\n\s+disabled: true/,
    )
    expect(patch).not.toContain('@dsh-studio/plugin-openspec-issues/client')
    expect(existsSync(`${pkg}src/client`)).toBe(false)
  })

  it('has no activation effects in the inert skeleton', () => {
    const touched: string[] = []
    const ctx = new Proxy(
      {},
      {
        get(_target, property) {
          touched.push(String(property))
          throw new Error(`unexpected activation access to ${String(property)}`)
        },
      },
    )
    expect(() => apply(ctx as never)).not.toThrow()
    expect(touched).toEqual([])
  })
})
