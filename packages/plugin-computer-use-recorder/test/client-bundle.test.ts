import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('recorder Client bundle', () => {
  it('registers under the package name and exports apply without touching the Host at load', () => {
    const code = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
    let loaded: {
      id?: string
      factory?: (require: (name: string) => unknown) => Record<string, unknown>
    } = {}
    const scope = {
      __ModuleLoader__: {
        load(entry: typeof loaded) {
          loaded = entry
        },
      },
    }
    new Function('window', code)(scope)
    expect(loaded.id).toBe('@dsh-studio/plugin-computer-use-recorder')
    const exports = loaded.factory?.((name) => {
      if (name === 'react' || name === 'react/jsx-runtime') return {}
      throw new Error(`unexpected external import: ${name}`)
    })
    expect(typeof exports?.apply).toBe('function')
  })
})
