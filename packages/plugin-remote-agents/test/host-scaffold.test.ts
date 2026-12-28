import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import * as host from '../src/host/index.js'

const packageDir = join(dirname(fileURLToPath(import.meta.url)), '..')

describe('remote-agents Host scaffold', () => {
  it('loads the Host entry and declares a disabled-by-default bundle row', () => {
    expect(host.name).toBe('@dsh-studio/plugin-remote-agents')
    expect(typeof host.apply).toBe('function')
    expect(host.inject).toEqual([])
    const fragment = readFileSync(join(packageDir, 'cordis.fragment.yml'), 'utf8')
    expect(fragment).toContain('id: dsh-studio-remote-agents')
    expect(fragment).toContain('disabled: true')
  })
})
