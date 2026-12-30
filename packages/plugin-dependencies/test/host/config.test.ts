import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Config, resolveConfig } from '../../src/host/config.ts'
import { readJournal } from '../../src/host/state.ts'
import { cleanupTemp, createFakeContext, makeHost, registryOf, tempDir } from './fakes.ts'

const winPath = (drive: string, tail: string): string => drive + ':' + tail

afterEach(cleanupTemp)

describe('Dependencies host config', () => {
  it('resolves defaults: weekly, all repositories, default remote-agents and DSH home paths', () => {
    const root = tempDir()
    const resolved = resolveConfig({}, {}, root)
    expect(resolved.frequency).toBe('weekly')
    expect(resolved.repositories).toBeUndefined()
    expect(resolved.standaloneConfirmedFor).toBeUndefined()
    expect(resolved.remoteAgentsStateDir).toBe(resolve(join(root, '.dsh', 'remote-agents')))
    expect(resolved.dshHome).toBe(resolve(join(root, '.dsh')))
  })

  it('honours DSH_HOME and absolute overrides', () => {
    const root = tempDir()
    const home = join(root, 'home')
    const dshHome = join(root, 'custom-home')
    const fromEnv = resolveConfig({}, { DSH_HOME: dshHome }, home)
    expect(fromEnv.dshHome).toBe(resolve(dshHome))
    expect(fromEnv.remoteAgentsStateDir).toBe(resolve(join(dshHome, 'remote-agents')))

    const override = join(root, 'remote-override')
    const withOverride = resolveConfig(
      { remoteAgentsStateDir: override, frequency: 'monthly', repositories: ['b', 'a', 'b'] },
      {},
      home,
    )
    expect(withOverride.frequency).toBe('monthly')
    expect(withOverride.repositories).toEqual(['b', 'a'])
    expect(withOverride.remoteAgentsStateDir).toBe(resolve(override))
  })

  it('unwraps volatile field references produced by the schema', () => {
    const root = tempDir()
    const override = join(root, 'remote')
    const resolved = resolveConfig(
      {
        frequency: { get: () => 'biweekly' },
        repositories: { get: () => ['repo-b', 'repo-a'] },
        standaloneConfirmedFor: { get: () => 'removal-9' },
        remoteAgentsStateDir: { get: () => override },
      },
      {},
      root,
    )
    expect(resolved.frequency).toBe('biweekly')
    expect(resolved.repositories).toEqual(['repo-b', 'repo-a'])
    expect(resolved.standaloneConfirmedFor).toBe('removal-9')
    expect(resolved.remoteAgentsStateDir).toBe(resolve(override))
  })

  it('validates frequency, repository list, and absolute state directory overrides', () => {
    expect(() => resolveConfig({ frequency: 'hourly' })).toThrow(/frequency/)
    expect(() => resolveConfig({ repositories: 'repo-a' })).toThrow(/repositories/)
    expect(() => resolveConfig({ repositories: ['repo-a', 7] })).toThrow(/repositories/)
    expect(() => resolveConfig({ remoteAgentsStateDir: 'relative/remote-agents' })).toThrow(
      /absolute/,
    )
    expect(resolveConfig({ standaloneConfirmedFor: '   ' }).standaloneConfirmedFor).toBeUndefined()
  })

  it('exports a volatile Schemastery schema with the documented row keys', () => {
    const defaults = Config({}) as unknown as Record<string, { get(): unknown }>
    expect(defaults.frequency?.get()).toBe('weekly')
    expect(defaults.repositories?.get()).toBeUndefined()
    expect(defaults.standaloneConfirmedFor?.get()).toBeUndefined()
    expect(defaults.remoteAgentsStateDir?.get()).toBeUndefined()

    const explicit = Config({
      frequency: 'monthly',
      repositories: [],
      standaloneConfirmedFor: 'removal-1',
      remoteAgentsStateDir: winPath('C', '\\dsh\\remote-agents'),
    }) as unknown as Record<string, { get(): unknown }>
    expect(explicit.frequency?.get()).toBe('monthly')
    expect(explicit.repositories?.get()).toEqual([])
    expect(explicit.standaloneConfirmedFor?.get()).toBe('removal-1')
    expect(explicit.remoteAgentsStateDir?.get()).toBe(winPath('C', '\\dsh\\remote-agents'))
  })

  it('uses <DSH_HOME>/dependencies as the default Host state directory', async () => {
    const root = tempDir()
    const dshHome = join(root, 'dsh-home')
    const fake = createFakeContext({
      workspaceRegistry: registryOf([]),
    })
    const host = makeHost(fake, {}, { stateDir: undefined, env: { DSH_HOME: dshHome }, home: root })
    await host.start()
    const stateDir = join(dshHome, 'dependencies')
    expect(existsSync(join(stateDir, 'journal.json'))).toBe(true)
    expect(readJournal(stateDir).hostStartedAt).toBe('2026-12-30T10:00:00.000Z')
  })
})
