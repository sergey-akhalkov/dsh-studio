import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { checksumFor, GhRuntimeManager, scheduledDelayMs } from '../src/host/runtime.js'
import { assetFor, releaseAsset, stableVersion } from '../src/host/version.js'
import { deferred, makeGhZip, type ReleaseState, releaseFetch, waitFor } from './helpers.js'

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
  const directory = await mkdtemp(join(tmpdir(), 'dsh-gh-runtime-'))
  tempDirs.push(directory)
  return directory
}

const WINDOWS = 'gh_VERSION_windows_amd64.zip'

function managerFor(
  cacheDir: string,
  state: { version: string; archiveName: string; archive: Uint8Array; checksum?: string },
  overrides: Partial<ConstructorParameters<typeof GhRuntimeManager>[0]> = {},
) {
  const release = releaseFetch(state)
  const manager = new GhRuntimeManager({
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

function archiveOf(version: string): Uint8Array {
  return makeGhZip(`binary-${version}`)
}

describe('GitHub CLI release metadata', () => {
  it('maps supported platforms and filters stable versions', () => {
    expect(releaseAsset('win32', 'x64')).toBe(WINDOWS)
    expect(assetFor('win32', 'arm64', '2.1.0')).toBe('gh_2.1.0_windows_arm64.zip')
    expect(assetFor('linux', 'x64', '2.1.0')).toBe('gh_2.1.0_linux_amd64.tar.gz')
    expect(assetFor('linux', 'arm64', '2.1.0')).toBe('gh_2.1.0_linux_arm64.tar.gz')
    expect(assetFor('darwin', 'x64', '2.1.0')).toBe('gh_2.1.0_macOS_amd64.zip')
    expect(assetFor('darwin', 'arm64', '2.1.0')).toBe('gh_2.1.0_macOS_arm64.zip')
    expect(releaseAsset('freebsd', 'x64')).toBeUndefined()
    expect(stableVersion('v2.108.0')).toBe('2.108.0')
    expect(stableVersion('v2.108.0-rc.1')).toBeUndefined()
    expect(
      checksumFor(`${'a'.repeat(64)}  ${WINDOWS}\n`, WINDOWS.replace('VERSION', '1.0.0')),
    ).toBeUndefined()
  })

  it('applies bounded jitter and exponential backoff to scheduling', () => {
    expect(scheduledDelayMs(6 * HOUR, 0, 0)).toBe(Math.round(6 * HOUR * 0.9))
    expect(scheduledDelayMs(6 * HOUR, 0, 1)).toBe(Math.round(6 * HOUR * 1.1))
    expect(scheduledDelayMs(HOUR, 1, 1)).toBeLessThanOrEqual(HOUR)
    expect(scheduledDelayMs(HOUR, 3, 1)).toBeLessThanOrEqual(4 * HOUR)
    expect(scheduledDelayMs(HOUR, 100, 0)).toBeLessThanOrEqual(24 * HOUR)
  })
})

describe('managed runtime activation and retention', () => {
  it('installs a checksum-verified runtime once for concurrent callers', async () => {
    const cacheDir = await workspace()
    const state: ReleaseState = {
      version: '2.10.0',
      archiveName: 'gh_2.10.0_windows_amd64.zip',
      archive: archiveOf('2.10.0'),
    }
    const { manager, release } = managerFor(cacheDir, state)
    const [first, second] = await Promise.all([manager.refresh(), manager.refresh()])
    const destination = join(cacheDir, 'versions', '2.10.0', 'gh.exe')
    expect(first).toBe(destination)
    expect(second).toBe(destination)
    expect(readFileSync(destination, 'utf8')).toBe('binary-2.10.0')
    expect(release.calls.filter((url) => url.endsWith('.zip'))).toHaveLength(1)
    expect(manager.currentVersion).toBe('2.10.0')
    const persisted = await manager.readState()
    expect(persisted.activeVersion).toBe('2.10.0')
    expect(persisted.lastError).toBeUndefined()
    expect((await manager.freshness(1)).stale).toBe(false)
    expect(existsSync(join(cacheDir, 'staging'))).toBe(true)
    await manager.dispose()
  })

  it('rejects a checksum mismatch, preserves last-good, and clears the error on success', async () => {
    const cacheDir = await workspace()
    const state: ReleaseState = {
      version: '2.10.0',
      archiveName: 'gh_2.10.0_windows_amd64.zip',
      archive: archiveOf('2.10.0'),
    }
    const { manager } = managerFor(cacheDir, state)
    const original = await manager.refresh()
    expect(original).toBeDefined()
    state.version = '2.11.0'
    state.archiveName = 'gh_2.11.0_windows_amd64.zip'
    state.archive = archiveOf('2.11.0')
    state.checksum = '0'.repeat(64)
    expect(await manager.refresh()).toBe(original)
    expect(manager.currentVersion).toBe('2.10.0')
    expect((await manager.readState()).lastError).toContain('checksum mismatch')
    expect(existsSync(join(cacheDir, 'versions', '2.11.0'))).toBe(false)
    state.checksum = undefined
    const next = await manager.refresh()
    expect(next).toBe(join(cacheDir, 'versions', '2.11.0', 'gh.exe'))
    expect(readFileSync(next as string, 'utf8')).toBe('binary-2.11.0')
    expect((await manager.readState()).lastError).toBeUndefined()
    expect((await manager.readState()).previousVersion).toBe('2.10.0')
    state.version = '2.12.0'
    state.archiveName = 'gh_2.12.0_windows_amd64.zip'
    state.archive = archiveOf('2.12.0')
    await manager.refresh()
    await waitFor(() => !existsSync(join(cacheDir, 'versions', '2.10.0')))
    expect(existsSync(join(cacheDir, 'versions', '2.11.0'))).toBe(true)
    expect(existsSync(join(cacheDir, 'versions', '2.12.0'))).toBe(true)
    await manager.dispose()
  })

  it('rejects a bad version probe, cleans staging, and recovers on the next update', async () => {
    const cacheDir = await workspace()
    const state = {
      version: '2.10.0',
      archiveName: 'gh_2.10.0_windows_amd64.zip',
      archive: makeGhZip('bad'),
    }
    const { manager, release } = managerFor(cacheDir, state)
    expect(await manager.refresh()).toBeUndefined()
    expect(manager.current).toBeUndefined()
    expect((await manager.readState()).lastError).toContain('version probe')
    expect(existsSync(join(cacheDir, 'versions', '2.10.0'))).toBe(false)
    const leftover = join(cacheDir, 'staging', 'abandoned')
    mkdirSync(leftover, { recursive: true })
    writeFileSync(join(leftover, 'gh.exe'), 'partial')
    state.archive = archiveOf('2.10.0')
    const calls = release.calls.length
    const installed = await manager.refresh()
    expect(release.calls.length).toBeGreaterThan(calls)
    expect(installed).toBe(join(cacheDir, 'versions', '2.10.0', 'gh.exe'))
    expect(existsSync(leftover)).toBe(false)
    await manager.dispose()
  })

  it('retains the last working runtime when offline and reports stale freshness', async () => {
    const cacheDir = await workspace()
    const state = {
      version: '2.10.0',
      archiveName: 'gh_2.10.0_windows_amd64.zip',
      archive: archiveOf('2.10.0'),
    }
    const { manager } = managerFor(cacheDir, state)
    const original = await manager.refresh()
    fixedNow += 2 * HOUR
    expect((await manager.freshness(1)).stale).toBe(true)
    const offline = new GhRuntimeManager({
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
    state.version = '2.11.0'
    state.archiveName = 'gh_2.11.0_windows_amd64.zip'
    state.archive = archiveOf('2.11.0')
    const { manager: online } = managerFor(cacheDir, state)
    await online.refresh()
    expect((await online.freshness(1)).error).toBeUndefined()
    await manager.dispose()
    await offline.dispose()
    await online.dispose()
  })

  it('defers cleanup of an in-use Windows version without losing the active runtime', async () => {
    const cacheDir = await workspace()
    const state = {
      version: '2.10.0',
      archiveName: 'gh_2.10.0_windows_amd64.zip',
      archive: archiveOf('2.10.0'),
    }
    const logs: string[] = []
    const { manager } = managerFor(cacheDir, state, {
      removeDirectory: async () => {
        throw new Error('EBUSY')
      },
      log: (message) => logs.push(message),
    })
    await manager.refresh()
    state.version = '2.11.0'
    state.archiveName = 'gh_2.11.0_windows_amd64.zip'
    state.archive = archiveOf('2.11.0')
    await manager.refresh()
    state.version = '2.12.0'
    state.archiveName = 'gh_2.12.0_windows_amd64.zip'
    state.archive = archiveOf('2.12.0')
    await manager.refresh()
    await waitFor(() => logs.some((line) => line.includes('deferred removal')))
    expect(existsSync(join(cacheDir, 'versions', '2.10.0'))).toBe(true)
    expect(readFileSync(manager.current as string, 'utf8')).toBe('binary-2.12.0')
    await manager.dispose()
  })

  it('installs and activates macOS gh binaries from ZIP assets', async () => {
    for (const arch of ['x64', 'arm64'] as const) {
      const cacheDir = await workspace()
      const archiveArch = arch === 'x64' ? 'amd64' : 'arm64'
      const state: ReleaseState = {
        version: '2.10.0',
        archiveName: `gh_2.10.0_macOS_${archiveArch}.zip`,
        archive: makeGhZip('binary-2.10.0', `gh_2.10.0_macOS_${archiveArch}/bin/gh`),
      }
      const { manager } = managerFor(cacheDir, state, { platform: 'darwin', arch })
      const destination = join(cacheDir, 'versions', '2.10.0', 'gh')
      expect(await manager.refresh()).toBe(destination)
      expect(readFileSync(destination, 'utf8')).toBe('binary-2.10.0')
      await manager.dispose()
    }
  })

  it('retains versions leased by another live host and recovers a stale selection', async () => {
    const cacheDir = await workspace()
    const state: ReleaseState = {
      version: '2.10.0',
      archiveName: 'gh_2.10.0_windows_amd64.zip',
      archive: archiveOf('2.10.0'),
    }
    const first = managerFor(cacheDir, state)
    const firstPath = join(cacheDir, 'versions', '2.10.0', 'gh.exe')
    expect(await first.manager.refresh()).toBe(firstPath)
    const second = managerFor(cacheDir, state)
    for (const version of ['2.11.0', '2.12.0']) {
      state.version = version
      state.archiveName = `gh_${version}_windows_amd64.zip`
      state.archive = archiveOf(version)
      await second.manager.refresh()
    }
    expect(existsSync(join(cacheDir, 'versions', '2.10.0'))).toBe(true)
    expect(readdirSync(join(cacheDir, 'leases'))).toHaveLength(2)
    expect(await first.manager.validate()).toBe(firstPath)
    expect(first.manager.currentVersion).toBe('2.10.0')

    await first.manager.dispose()
    expect(readdirSync(join(cacheDir, 'leases'))).toHaveLength(1)
    await rm(join(cacheDir, 'versions', '2.12.0'), { recursive: true, force: true })
    expect(await second.manager.validate()).toBe(join(cacheDir, 'versions', '2.11.0', 'gh.exe'))
    expect(second.manager.currentVersion).toBe('2.11.0')

    const leasesDir = join(cacheDir, 'leases')
    writeFileSync(
      join(leasesDir, 'dead.json'),
      JSON.stringify({
        token: 'dead',
        version: '2.10.0',
        pid: 2147483647,
        createdAt: fixedNow,
      }),
    )
    state.version = '2.13.0'
    state.archiveName = 'gh_2.13.0_windows_amd64.zip'
    state.archive = archiveOf('2.13.0')
    await second.manager.refresh()
    expect(existsSync(join(cacheDir, 'versions', '2.10.0'))).toBe(false)
    expect(existsSync(join(cacheDir, 'versions', '2.11.0'))).toBe(true)
    expect(existsSync(join(leasesDir, 'dead.json'))).toBe(false)
    await second.manager.dispose()
    expect(readdirSync(leasesDir)).toHaveLength(0)
  })
})

describe('runtime locking, automatic modes and disposal', () => {
  it('bounds lock waits and recovers a stale lock file', async () => {
    const cacheDir = await workspace()
    const state = {
      version: '2.10.0',
      archiveName: 'gh_2.10.0_windows_amd64.zip',
      archive: archiveOf('2.10.0'),
    }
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
    expect(recovered).toBe(join(cacheDir, 'versions', '2.10.0', 'gh.exe'))
    expect(existsSync(lockFile)).toBe(false)
    await manager.dispose()
  })

  it('serializes two hosts sharing one cache and keeps a valid activation', async () => {
    const cacheDir = await workspace()
    const state = {
      version: '2.10.0',
      archiveName: 'gh_2.10.0_windows_amd64.zip',
      archive: archiveOf('2.10.0'),
    }
    const firstBase = releaseFetch(state)
    const secondBase = releaseFetch(state)
    const slow = (base: typeof fetch): typeof fetch =>
      (async (input, init) => {
        await new Promise((resolve) => setTimeout(resolve, 15))
        return base(input, init)
      }) as typeof fetch
    const probe = async (executable: string, version: string) =>
      readFileSync(executable, 'utf8') === `binary-${version}`
    const first = new GhRuntimeManager({
      cacheDir,
      platform: 'win32',
      arch: 'x64',
      fetch: slow(firstBase.fetchImpl),
      probe,
      now: () => fixedNow,
      lockTimeoutMs: 5000,
      lockRetryMs: 10,
    })
    const second = new GhRuntimeManager({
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
    expect(a).toBe(join(cacheDir, 'versions', '2.10.0', 'gh.exe'))
    expect(b).toBe(a)
    expect(readFileSync(a as string, 'utf8')).toBe('binary-2.10.0')
    expect((await first.readState()).lastError).toBeUndefined()
    expect((await second.readState()).lastError).toBeUndefined()
    await first.dispose()
    await second.dispose()
  })

  it('honors autoInstall and autoUpdate without unwanted fetches', async () => {
    const cacheDir = await workspace()
    const state = {
      version: '2.10.0',
      archiveName: 'gh_2.10.0_windows_amd64.zip',
      archive: archiveOf('2.10.0'),
    }
    const { manager, release } = managerFor(cacheDir, state)
    manager.startAuto({ autoInstall: false, autoUpdate: true, refreshHours: 6 })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(release.calls).toHaveLength(0)
    expect(manager.current).toBeUndefined()
    await manager.dispose()
    const installed = managerFor(cacheDir, state)
    await installed.manager.refresh()
    const before = installed.release.calls.length
    state.version = '2.11.0'
    state.archiveName = 'gh_2.11.0_windows_amd64.zip'
    state.archive = archiveOf('2.11.0')
    installed.manager.startAuto({ autoInstall: true, autoUpdate: false, refreshHours: 1 })
    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(installed.release.calls.length).toBe(before)
    await installed.manager.dispose()
  })

  it('aborts an in-flight download on disposal and preserves the working runtime', async () => {
    const cacheDir = await workspace()
    const state = {
      version: '2.10.0',
      archiveName: 'gh_2.10.0_windows_amd64.zip',
      archive: archiveOf('2.10.0'),
    }
    const installed = managerFor(cacheDir, state)
    const original = await installed.manager.refresh()
    await installed.manager.dispose()
    state.version = '2.11.0'
    state.archiveName = 'gh_2.11.0_windows_amd64.zip'
    state.archive = archiveOf('2.11.0')
    const base = releaseFetch(state)
    const started = deferred<void>()
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.endsWith('.zip')) {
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
    const manager = new GhRuntimeManager({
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
    expect(existsSync(join(cacheDir, 'versions', '2.11.0'))).toBe(false)
  })
})
