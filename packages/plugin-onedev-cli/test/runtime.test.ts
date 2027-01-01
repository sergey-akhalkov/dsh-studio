import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  checksumFrom,
  defaultCacheDir,
  MAX_BINARY_BYTES,
  scheduledDelayMs,
  TodRuntimeManager,
} from '../src/host/runtime.js'
import { binaryName, platformDirectory, siteFor, stableVersion } from '../src/host/version.js'
import { deferred, type ReleaseState, releaseFetch, todBinary, waitFor } from './helpers.js'

const HOUR = 60 * 60 * 1000
const tempDirs: string[] = []
const INITIAL_NOW = Date.parse('2026-12-27T10:00:00.000Z')

beforeEach(() => {
  fixedNow = INITIAL_NOW
})

afterEach(async () => {
  for (const directory of tempDirs.splice(0)) {
    if (directory.startsWith(tmpdir())) await rm(directory, { recursive: true, force: true })
  }
})

async function workspace(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-tod-runtime-'))
  tempDirs.push(directory)
  return directory
}

function managerFor(
  cacheDir: string,
  state: ReleaseState,
  overrides: Partial<ConstructorParameters<typeof TodRuntimeManager>[0]> = {},
) {
  const release = releaseFetch(state)
  const manager = new TodRuntimeManager({
    cacheDir,
    platform: 'win32',
    arch: 'x64',
    fetch: release.fetchImpl,
    now: () => fixedNow,
    random: () => 0.5,
    probe: async (executable, version) => {
      try {
        return readFileSync(executable, 'utf8') === `binary-${version}`
      } catch {
        return false
      }
    },
    ...overrides,
  })
  return { manager, release, state }
}

let fixedNow = INITIAL_NOW

describe('OneDev tod distribution metadata', () => {
  it('maps supported platform/architecture pairs and filters stable versions', () => {
    expect(platformDirectory('win32', 'x64')).toBe('windows-amd64')
    expect(platformDirectory('win32', 'arm64')).toBe('windows-arm64')
    expect(platformDirectory('linux', 'x64')).toBe('linux-amd64')
    expect(platformDirectory('linux', 'arm64')).toBe('linux-arm64')
    expect(platformDirectory('darwin', 'x64')).toBe('mac-amd64')
    expect(platformDirectory('darwin', 'arm64')).toBe('mac-arm64')
    expect(platformDirectory('freebsd', 'x64')).toBe('freebsd-amd64')
    expect(platformDirectory('freebsd', 'arm64')).toBe('freebsd-arm64')
    expect(platformDirectory('win32', 'ia32')).toBeUndefined()
    expect(siteFor('win32', 'x64')).toEqual({ directory: 'windows-amd64', binary: 'tod.exe' })
    expect(siteFor('linux', 'arm64')).toEqual({ directory: 'linux-arm64', binary: 'tod' })
    expect(siteFor('darwin', 'x64')).toEqual({ directory: 'mac-amd64', binary: 'tod' })
    expect(siteFor('aix', 'x64')).toBeUndefined()
    expect(binaryName('win32')).toBe('tod.exe')
    expect(binaryName('linux')).toBe('tod')
    expect(stableVersion('v4.6.1')).toBe('4.6.1')
    expect(stableVersion('v4.6.1-rc.1')).toBeUndefined()
    expect(stableVersion('4.6.1')).toBeUndefined()
  })

  it('parses the official checksum body and bounded cache locations', () => {
    const digest = 'a'.repeat(64)
    expect(checksumFrom(`${digest}\n`)).toBe(digest)
    expect(checksumFrom(`${digest.toUpperCase()}  tod.exe\n`)).toBe(digest)
    expect(checksumFrom('not a checksum\n')).toBeUndefined()
    expect(checksumFrom(`${'a'.repeat(63)}\n`)).toBeUndefined()
    expect(MAX_BINARY_BYTES).toBeGreaterThan(9_543_680)
    const drive = String.fromCharCode(67)
    expect(
      defaultCacheDir({ LOCALAPPDATA: `${drive}:\\Local` }, 'win32', `${drive}:\\Profiles\\a`),
    ).toBe(join(`${drive}:\\Local`, 'dsh-studio', 'onedev-cli'))
    expect(defaultCacheDir({}, 'linux', '/home/a')).toBe(
      join('/home/a', '.cache', 'dsh-studio', 'onedev-cli'),
    )
    expect(defaultCacheDir({ XDG_CACHE_HOME: '/xdg' }, 'linux', '/home/a')).toBe(
      join('/xdg', 'dsh-studio', 'onedev-cli'),
    )
    expect(defaultCacheDir({}, 'darwin', '/Users/a')).toBe(
      join('/Users/a', 'Library', 'Caches', 'dsh-studio', 'onedev-cli'),
    )
  })

  it('applies bounded jitter and exponential backoff to scheduling', () => {
    expect(scheduledDelayMs(6 * HOUR, 0, 0)).toBe(Math.round(6 * HOUR * 0.9))
    expect(scheduledDelayMs(6 * HOUR, 0, 1)).toBe(Math.round(6 * HOUR * 1.1))
    expect(scheduledDelayMs(HOUR, 1, 1)).toBeLessThanOrEqual(HOUR)
    expect(scheduledDelayMs(HOUR, 3, 1)).toBeLessThanOrEqual(4 * HOUR)
    expect(scheduledDelayMs(HOUR, 100, 0)).toBeLessThanOrEqual(24 * HOUR)
  })

  it('selects the newest stable OneDev tag and rejects malformed responses', async () => {
    const cacheDir = await workspace()
    const state: ReleaseState = {
      version: '10.0.0',
      binary: todBinary('10.0.0'),
      tags: ['v4.5.0', 'not-a-tag', 'v4.10.0-rc.1', 'v4.6.1', 'v10.0.0'],
    }
    const { manager, release } = managerFor(cacheDir, state)
    expect(await manager.refresh()).toBe(join(cacheDir, 'versions', '10.0.0', 'tod.exe'))
    expect(release.calls[0]).toBe('https://code.onedev.io/~api/repositories/1076/tags')
    await manager.dispose()
    const broken = new TodRuntimeManager({
      cacheDir: await workspace(),
      platform: 'win32',
      arch: 'x64',
      fetch: (async () =>
        new Response(JSON.stringify({ tags: ['v4.6.1'] }), { status: 200 })) as typeof fetch,
      probe: async () => true,
      now: () => fixedNow,
    })
    expect(await broken.refresh()).toBeUndefined()
    expect((await broken.readState()).lastError).toContain('not an array')
    await broken.dispose()
  })
})

describe('managed runtime activation and retention', () => {
  it('installs a checksum-verified runtime once for concurrent callers', async () => {
    const cacheDir = await workspace()
    const state: ReleaseState = { version: '4.6.1', binary: todBinary('4.6.1') }
    const { manager, release } = managerFor(cacheDir, state)
    const [first, second] = await Promise.all([manager.refresh(), manager.refresh()])
    const destination = join(cacheDir, 'versions', '4.6.1', 'tod.exe')
    expect(first).toBe(destination)
    expect(second).toBe(destination)
    expect(readFileSync(destination, 'utf8')).toBe('binary-4.6.1')
    expect(
      release.calls.filter((url) => /\/~sites\/public\/windows-amd64\/tod\.exe$/u.test(url)),
    ).toHaveLength(1)
    expect(
      release.calls.filter((url) => url.endsWith('/windows-amd64/tod.exe.sha256')),
    ).toHaveLength(1)
    expect(manager.currentVersion).toBe('4.6.1')
    const persisted = await manager.readState()
    expect(persisted.activeVersion).toBe('4.6.1')
    expect(persisted.lastError).toBeUndefined()
    expect((await manager.freshness(1)).stale).toBe(false)
    expect(existsSync(join(cacheDir, 'staging'))).toBe(true)
    await manager.dispose()
  })

  it('rejects a checksum mismatch, preserves last-good, and clears the error on success', async () => {
    const cacheDir = await workspace()
    const state: ReleaseState = { version: '4.6.1', binary: todBinary('4.6.1') }
    const { manager } = managerFor(cacheDir, state)
    const original = await manager.refresh()
    expect(original).toBeDefined()
    state.version = '4.7.0'
    state.binary = todBinary('4.7.0')
    state.checksum = '0'.repeat(64)
    expect(await manager.refresh()).toBe(original)
    expect(manager.currentVersion).toBe('4.6.1')
    expect((await manager.readState()).lastError).toContain('checksum mismatch')
    expect(existsSync(join(cacheDir, 'versions', '4.7.0'))).toBe(false)
    state.checksum = undefined
    const next = await manager.refresh()
    expect(next).toBe(join(cacheDir, 'versions', '4.7.0', 'tod.exe'))
    expect(readFileSync(next as string, 'utf8')).toBe('binary-4.7.0')
    expect((await manager.readState()).lastError).toBeUndefined()
    expect((await manager.readState()).previousVersion).toBe('4.6.1')
    state.version = '4.8.0'
    state.binary = todBinary('4.8.0')
    await manager.refresh()
    await waitFor(() => !existsSync(join(cacheDir, 'versions', '4.6.1')))
    expect(existsSync(join(cacheDir, 'versions', '4.7.0'))).toBe(true)
    expect(existsSync(join(cacheDir, 'versions', '4.8.0'))).toBe(true)
    await manager.dispose()
  })

  it('rejects a binary whose version probe disagrees, cleans staging, and recovers later', async () => {
    const cacheDir = await workspace()
    const state: ReleaseState = { version: '4.6.1', binary: Buffer.from('bad') }
    const { manager, release } = managerFor(cacheDir, state)
    expect(await manager.refresh()).toBeUndefined()
    expect(manager.current).toBeUndefined()
    expect((await manager.readState()).lastError).toContain('version probe')
    expect(existsSync(join(cacheDir, 'versions', '4.6.1'))).toBe(false)
    const leftover = join(cacheDir, 'staging', 'abandoned')
    mkdirSync(leftover, { recursive: true })
    writeFileSync(join(leftover, 'tod.exe'), 'partial')
    state.binary = todBinary('4.6.1')
    const calls = release.calls.length
    const installed = await manager.refresh()
    expect(release.calls.length).toBeGreaterThan(calls)
    expect(installed).toBe(join(cacheDir, 'versions', '4.6.1', 'tod.exe'))
    expect(existsSync(leftover)).toBe(false)
    await manager.dispose()
  })

  it('retains the last working runtime when offline and reports stale freshness', async () => {
    const cacheDir = await workspace()
    const state: ReleaseState = { version: '4.6.1', binary: todBinary('4.6.1') }
    const { manager } = managerFor(cacheDir, state)
    const original = await manager.refresh()
    fixedNow += 2 * HOUR
    expect((await manager.freshness(1)).stale).toBe(true)
    const offline = new TodRuntimeManager({
      cacheDir,
      platform: 'win32',
      arch: 'x64',
      fetch: async () => {
        throw new Error('offline')
      },
      probe: async (executable, version) =>
        readFileSync(executable, 'utf8') === `binary-${version}`,
      now: () => fixedNow,
    })
    expect(await offline.refresh()).toBe(original)
    const offlineState = await offline.readState()
    expect(offlineState.lastError).toContain('offline')
    expect(offlineState.lastSuccessfulCheckAt).toBeDefined()
    expect((await offline.freshness(1)).stale).toBe(true)
    fixedNow += 3 * HOUR
    state.version = '4.7.0'
    state.binary = todBinary('4.7.0')
    const { manager: online } = managerFor(cacheDir, state)
    await online.refresh()
    expect((await online.freshness(1)).error).toBeUndefined()
    await manager.dispose()
    await offline.dispose()
    await online.dispose()
  })

  it('defers cleanup of an in-use Windows version without losing the active runtime', async () => {
    const cacheDir = await workspace()
    const state: ReleaseState = { version: '4.6.1', binary: todBinary('4.6.1') }
    const logs: string[] = []
    const { manager } = managerFor(cacheDir, state, {
      removeDirectory: async () => {
        throw new Error('EBUSY')
      },
      log: (message) => logs.push(message),
    })
    await manager.refresh()
    state.version = '4.7.0'
    state.binary = todBinary('4.7.0')
    await manager.refresh()
    state.version = '4.8.0'
    state.binary = todBinary('4.8.0')
    await manager.refresh()
    await waitFor(() => logs.some((line) => line.includes('deferred removal')))
    expect(existsSync(join(cacheDir, 'versions', '4.6.1'))).toBe(true)
    expect(readFileSync(manager.current as string, 'utf8')).toBe('binary-4.8.0')
    await manager.dispose()
  })

  it('installs plain binaries for macOS architectures from the mac site directory', async () => {
    for (const arch of ['x64', 'arm64'] as const) {
      const cacheDir = await workspace()
      const state: ReleaseState = { version: '4.6.1', binary: todBinary('4.6.1') }
      const { manager, release } = managerFor(cacheDir, state, { platform: 'darwin', arch })
      const destination = join(cacheDir, 'versions', '4.6.1', 'tod')
      expect(await manager.refresh()).toBe(destination)
      expect(readFileSync(destination, 'utf8')).toBe('binary-4.6.1')
      const directory = arch === 'x64' ? 'mac-amd64' : 'mac-arm64'
      expect(release.calls.some((url) => url.endsWith(`/${directory}/tod`))).toBe(true)
      await manager.dispose()
    }
  })

  it('rejects unsupported platforms without downloading a binary', async () => {
    const cacheDir = await workspace()
    const state: ReleaseState = { version: '4.6.1', binary: todBinary('4.6.1') }
    const { manager, release } = managerFor(cacheDir, state, { platform: 'aix', arch: 'x64' })
    expect(await manager.refresh()).toBeUndefined()
    expect((await manager.readState()).lastError).toContain('no supported binary')
    expect(release.calls.every((url) => !url.includes('/~sites/public/'))).toBe(true)
    await manager.dispose()
  })

  it('retains versions leased by another live host and recovers a stale selection', async () => {
    const cacheDir = await workspace()
    const state: ReleaseState = { version: '4.6.1', binary: todBinary('4.6.1') }
    const first = managerFor(cacheDir, state)
    const firstPath = join(cacheDir, 'versions', '4.6.1', 'tod.exe')
    expect(await first.manager.refresh()).toBe(firstPath)
    const second = managerFor(cacheDir, state)
    for (const version of ['4.7.0', '4.8.0']) {
      state.version = version
      state.binary = todBinary(version)
      await second.manager.refresh()
    }
    expect(existsSync(join(cacheDir, 'versions', '4.6.1'))).toBe(true)
    expect(readdirSync(join(cacheDir, 'leases'))).toHaveLength(2)
    expect(await first.manager.validate()).toBe(firstPath)
    expect(first.manager.currentVersion).toBe('4.6.1')

    await first.manager.dispose()
    expect(readdirSync(join(cacheDir, 'leases'))).toHaveLength(1)
    await rm(join(cacheDir, 'versions', '4.8.0'), { recursive: true, force: true })
    expect(await second.manager.validate()).toBe(join(cacheDir, 'versions', '4.7.0', 'tod.exe'))
    expect(second.manager.currentVersion).toBe('4.7.0')

    const leasesDir = join(cacheDir, 'leases')
    writeFileSync(
      join(leasesDir, 'dead.json'),
      JSON.stringify({
        token: 'dead',
        version: '4.6.1',
        pid: 2147483647,
        createdAt: fixedNow,
      }),
    )
    state.version = '4.9.0'
    state.binary = todBinary('4.9.0')
    await second.manager.refresh()
    expect(existsSync(join(cacheDir, 'versions', '4.6.1'))).toBe(false)
    expect(existsSync(join(cacheDir, 'versions', '4.7.0'))).toBe(true)
    expect(existsSync(join(leasesDir, 'dead.json'))).toBe(false)
    await second.manager.dispose()
    expect(readdirSync(leasesDir)).toHaveLength(0)
  })
})

describe('runtime locking, automatic modes and disposal', () => {
  it('bounds lock waits and recovers a stale lock file', async () => {
    const cacheDir = await workspace()
    const state: ReleaseState = { version: '4.6.1', binary: todBinary('4.6.1') }
    mkdirSync(cacheDir, { recursive: true })
    const lockFile = join(cacheDir, 'runtime.lock')
    await writeFile(
      lockFile,
      JSON.stringify({ pid: process.pid, token: 'other', createdAt: fixedNow }),
    )
    const { manager } = managerFor(cacheDir, state, {
      now: () => Date.now(),
      lockTimeoutMs: 60,
      lockRetryMs: 10,
      lockStaleMs: 1000,
    })
    expect(await manager.refresh()).toBeUndefined()
    expect((await manager.readState()).lastError).toContain('timed out waiting')
    expect(manager.current).toBeUndefined()
    await rm(lockFile)
    await writeFile(lockFile, 'not-json')
    const old = new Date(Date.now() - 60_000)
    await utimes(lockFile, old, old)
    const recovered = await manager.refresh()
    expect(recovered).toBe(join(cacheDir, 'versions', '4.6.1', 'tod.exe'))
    expect(existsSync(lockFile)).toBe(false)
    await manager.dispose()
  })

  it('serializes two hosts sharing one cache and keeps a valid activation', async () => {
    const cacheDir = await workspace()
    const state: ReleaseState = { version: '4.6.1', binary: todBinary('4.6.1') }
    const firstBase = releaseFetch(state)
    const secondBase = releaseFetch(state)
    const slow = (base: typeof fetch): typeof fetch =>
      (async (input, init) => {
        await new Promise((resolve) => setTimeout(resolve, 15))
        return base(input, init)
      }) as typeof fetch
    const probe = async (executable: string, version: string) =>
      readFileSync(executable, 'utf8') === `binary-${version}`
    const first = new TodRuntimeManager({
      cacheDir,
      platform: 'win32',
      arch: 'x64',
      fetch: slow(firstBase.fetchImpl),
      probe,
      now: () => fixedNow,
      lockTimeoutMs: 5000,
      lockRetryMs: 10,
    })
    const second = new TodRuntimeManager({
      cacheDir,
      platform: 'win32',
      arch: 'x64',
      fetch: slow(secondBase.fetchImpl),
      probe,
      now: () => fixedNow,
      lockTimeoutMs: 5000,
      lockRetryMs: 10,
    })
    const [a, b] = await Promise.all([first.refresh(), second.refresh()])
    expect(a).toBe(join(cacheDir, 'versions', '4.6.1', 'tod.exe'))
    expect(b).toBe(a)
    expect(readFileSync(a as string, 'utf8')).toBe('binary-4.6.1')
    expect((await first.readState()).lastError).toBeUndefined()
    expect((await second.readState()).lastError).toBeUndefined()
    await first.dispose()
    await second.dispose()
  })

  it('honors autoInstall and autoUpdate without unwanted fetches', async () => {
    const cacheDir = await workspace()
    const state: ReleaseState = { version: '4.6.1', binary: todBinary('4.6.1') }
    const { manager, release } = managerFor(cacheDir, state)
    manager.startAuto({ autoInstall: false, autoUpdate: true, refreshHours: 6 })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(release.calls).toHaveLength(0)
    expect(manager.current).toBeUndefined()
    await manager.dispose()
    const installed = managerFor(cacheDir, state)
    await installed.manager.refresh()
    const before = installed.release.calls.length
    state.version = '4.7.0'
    state.binary = todBinary('4.7.0')
    installed.manager.startAuto({ autoInstall: true, autoUpdate: false, refreshHours: 1 })
    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(installed.release.calls.length).toBe(before)
    await installed.manager.dispose()
  })

  it('aborts an in-flight download on disposal and preserves the working runtime', async () => {
    const cacheDir = await workspace()
    const state: ReleaseState = { version: '4.6.1', binary: todBinary('4.6.1') }
    const installed = managerFor(cacheDir, state)
    const original = await installed.manager.refresh()
    await installed.manager.dispose()
    state.version = '4.7.0'
    state.binary = todBinary('4.7.0')
    const base = releaseFetch(state)
    const started = deferred<void>()
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.includes('/~sites/public/') && !url.endsWith('.sha256')) {
        started.resolve()
        return await new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('download aborted')), {
            once: true,
          })
          if (init?.signal?.aborted) reject(new Error('download aborted'))
        })
      }
      return base.fetchImpl(input, init)
    }) as typeof fetch
    const manager = new TodRuntimeManager({
      cacheDir,
      platform: 'win32',
      arch: 'x64',
      fetch: fetchImpl,
      probe: async (executable, version) =>
        readFileSync(executable, 'utf8') === `binary-${version}`,
    })
    const pending = manager.refresh()
    await started.promise
    const disposing = manager.dispose()
    expect(await pending).toBe(original)
    await disposing
    expect(manager.current).toBe(original)
    expect(existsSync(join(cacheDir, 'runtime.lock'))).toBe(false)
    expect(existsSync(join(cacheDir, 'versions', '4.7.0'))).toBe(false)
  })

  it('waits for background validation before disposal completes', async () => {
    const cacheDir = await workspace()
    const binary = join(cacheDir, 'versions', '4.6.1', 'tod.exe')
    mkdirSync(join(cacheDir, 'versions', '4.6.1'), { recursive: true })
    writeFileSync(binary, 'binary-4.6.1')
    const gate = deferred<boolean>()
    const probeStarted = deferred<void>()
    const { manager } = managerFor(
      cacheDir,
      { version: '4.6.1', binary: todBinary('4.6.1') },
      {
        probe: async () => {
          probeStarted.resolve()
          return gate.promise
        },
      },
    )
    manager.startAuto({ autoInstall: false, autoUpdate: false, refreshHours: 1 })
    await probeStarted.promise
    let disposed = false
    const disposing = manager.dispose().then(() => {
      disposed = true
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(disposed).toBe(false)
    gate.resolve(true)
    await disposing
    expect(disposed).toBe(true)
  })
})
