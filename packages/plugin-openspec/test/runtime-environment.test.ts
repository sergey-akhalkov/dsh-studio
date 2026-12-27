import { describe, expect, it } from 'vitest'
import { normalizePathEntry, ProcessPathRegistry } from '../src/host/environment.ts'

const DRIVE = `${String.fromCharCode(67)}:`
const WINDOWS = `${DRIVE}\\Windows\\System32`
const ROAMING_NPM = `${DRIVE}\\Users\\example\\AppData\\Roaming\\npm`

describe('Host process PATH registry', () => {
  it('prepends, deduplicates, and preserves unrelated entries', () => {
    const env: NodeJS.ProcessEnv = { PATH: '/usr/bin:/opt/tools:/usr/bin' }
    const registry = new ProcessPathRegistry(env, 'linux')
    const owner = Symbol('owner')
    registry.set(owner, '/opt/example/.cache/openspec')
    expect(env.PATH).toBe('/opt/example/.cache/openspec:/usr/bin:/opt/tools:/usr/bin')
    expect(registry.active).toBe('/opt/example/.cache/openspec')
    registry.set(owner, '/opt/example/.cache/openspec')
    expect(env.PATH).toBe('/opt/example/.cache/openspec:/usr/bin:/opt/tools:/usr/bin')
    registry.delete(owner)
    expect(env.PATH).toBe('/usr/bin:/opt/tools:/usr/bin')
    expect(registry.active).toBeUndefined()
  })

  it('tracks multiple owners and restores the previous managed directory', () => {
    const env: NodeJS.ProcessEnv = { PATH: '/usr/bin' }
    const registry = new ProcessPathRegistry(env, 'linux')
    const first = Symbol('first')
    const second = Symbol('second')
    registry.set(first, '/cache/one')
    expect(env.PATH).toBe('/cache/one:/usr/bin')
    registry.set(second, '/cache/two')
    expect(env.PATH).toBe('/cache/two:/usr/bin')
    registry.delete(second)
    expect(env.PATH).toBe('/cache/one:/usr/bin')
    registry.delete(first)
    expect(env.PATH).toBe('/usr/bin')
  })

  it('handles Windows PATH keys and path identity case-insensitively', () => {
    const env: NodeJS.ProcessEnv = {
      Path: [WINDOWS, ROAMING_NPM].join(';'),
    }
    const registry = new ProcessPathRegistry(env, 'win32')
    const owner = Symbol('win')
    const managed = `${DRIVE}\\Users\\example\\AppData\\Local\\dsh-studio\\openspec`
    registry.set(owner, managed)
    expect(env.Path).toBe(`${managed};${WINDOWS};${ROAMING_NPM}`)
    registry.delete(owner)
    expect(env.Path).toBe(`${WINDOWS};${ROAMING_NPM}`)
    expect(normalizePathEntry(`${DRIVE}/Windows/System32/`, 'win32')).toBe(
      `${DRIVE.toLowerCase()}\\windows\\system32`,
    )
  })

  it('preserves unrelated PATH entries added while a managed contribution is active', () => {
    const env: NodeJS.ProcessEnv = { PATH: '/usr/bin' }
    const registry = new ProcessPathRegistry(env, 'linux')
    const owner = Symbol('owner')
    registry.set(owner, '/cache/one')
    env.PATH = `/opt/new:${env.PATH ?? ''}`
    registry.delete(owner)
    expect(env.PATH).toBe('/opt/new:/usr/bin')
  })
})
