import { writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const probes = vi.hoisted(() => ({
  versions: [] as Array<{ executable: string; credentials: unknown }>,
  checks: [] as Array<{ executable: string; version: string; credentials: unknown }>,
}))

vi.mock('../src/host/process.js', () => ({
  probeTodVersion: async (
    executable: string,
    options?: { credentials?: Record<string, unknown> },
  ) => {
    probes.versions.push({ executable, credentials: options?.credentials })
    return '4.6.1'
  },
  probeTod: async (
    executable: string,
    version: string,
    options?: { credentials?: Record<string, unknown> },
  ) => {
    probes.checks.push({ executable, version, credentials: options?.credentials })
    return true
  },
}))

import { TodResolver } from '../src/host/resolver.js'
import { TodRuntimeManager } from '../src/host/runtime.js'
import { type ReleaseState, releaseFetch, todBinary } from './helpers.js'

const tempDirs: string[] = []

afterEach(async () => {
  for (const directory of tempDirs.splice(0)) {
    if (directory.startsWith(tmpdir())) await rm(directory, { recursive: true, force: true })
  }
})

async function workspace(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-tod-live-probes-'))
  tempDirs.push(directory)
  return directory
}

describe('OneDev CLI live settings in runtime probes', () => {
  it('passes current saved credentials to configured and system version probes', async () => {
    const root = await workspace()
    const configured = join(root, 'configured-tod.exe')
    writeFileSync(configured, 'configured')
    const manager = new TodRuntimeManager({
      cacheDir: join(root, 'cache'),
      platform: process.platform,
      probe: async () => false,
    })
    let settings: { serverUrl?: string; accessToken?: string } = {
      serverUrl: 'https://first.example.com',
      accessToken: 'first-token',
    }
    const resolver = new TodResolver({
      manager,
      configuredExecutable: configured,
      platform: process.platform,
      credentials: async () => settings,
    })
    await expect(resolver.select()).resolves.toEqual({
      path: configured,
      version: '4.6.1',
      source: 'configured',
    })
    expect(probes.versions).toEqual([{ executable: configured, credentials: settings }])

    settings = { accessToken: 'second-token' }
    const next = new TodResolver({
      manager,
      configuredExecutable: configured,
      platform: process.platform,
      credentials: async () => settings,
    })
    await expect(next.select()).resolves.toMatchObject({ path: configured })
    expect(probes.versions[1]).toEqual({ executable: configured, credentials: settings })
    await manager.dispose()
  })

  it('passes current saved credentials to managed candidate verification and validation', async () => {
    const root = await workspace()
    const state: ReleaseState = {
      version: '4.6.1',
      binary: todBinary('4.6.1'),
      tags: ['v4.6.1'],
    }
    const release = releaseFetch(state)
    let settings: { serverUrl?: string; accessToken?: string } = {
      accessToken: 'first-token',
    }
    const first = new TodRuntimeManager({
      cacheDir: join(root, 'cache'),
      platform: 'win32',
      arch: 'x64',
      fetch: release.fetchImpl,
      credentials: () => settings,
    })
    expect(await first.refresh()).toBe(join(root, 'cache', 'versions', '4.6.1', 'tod.exe'))
    expect(probes.checks.length).toBeGreaterThan(0)
    expect(probes.checks[0]).toMatchObject({
      version: '4.6.1',
      credentials: { accessToken: 'first-token' },
    })
    await first.dispose()

    settings = { serverUrl: 'https://second.example.com', accessToken: 'second-token' }
    const second = new TodRuntimeManager({
      cacheDir: join(root, 'cache'),
      platform: 'win32',
      arch: 'x64',
      fetch: release.fetchImpl,
      credentials: () => settings,
    })
    expect(await second.validate()).toBe(join(root, 'cache', 'versions', '4.6.1', 'tod.exe'))
    expect(probes.checks.at(-1)?.credentials).toEqual({
      serverUrl: 'https://second.example.com',
      accessToken: 'second-token',
    })
    await second.dispose()
  })
})
