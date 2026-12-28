import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { gzipSync, strToU8, zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import { ProcessPathRegistry } from '../src/host/environment.ts'
import { runProcess } from '../src/host/process.ts'
import {
  checksumFor,
  compareVersions,
  defaultCacheDir,
  extractRuntimeArchive,
  latestCompleteRelease,
  OPENSPEC_DOWNLOAD_ROOT,
  OPENSPEC_RELEASES_ATOM_URL,
  OpenSpecRuntimeManager,
  parseVersionText,
  releaseAsset,
  resolveRuntimeConfig,
  runtimeRecordPath,
  runtimeVersionDirectory,
  sha256Hex,
  stableVersion,
} from '../src/host/runtime.ts'

const ASSET = 'openspec-windows-x64.zip'
const DRIVE = `${String.fromCharCode(67)}:`
const WINDOWS = `${DRIVE}\\Windows\\System32`
const ROAMING_NPM = `${DRIVE}\\Users\\example\\AppData\\Roaming\\npm`
const tempDirs: string[] = []

function tempDir(prefix = 'dsh-openspec-runtime-'): string {
  const directory = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(directory)
  return directory
}

afterEach(() => {
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function archiveFor(version: string): Uint8Array {
  return zipSync({ 'openspec.exe': strToU8(version), LICENSE: strToU8('MIT') })
}

interface TarEntry {
  name: string
  content?: string
  type?: string
}

function makeTarGz(entries: readonly TarEntry[]): Uint8Array {
  const chunks: Uint8Array[] = []
  for (const entry of entries) {
    const data = strToU8(entry.content ?? '')
    const header = new Uint8Array(512)
    header.set(strToU8(entry.name), 0)
    header.set(strToU8('0000644\0'), 100)
    header.set(strToU8(`${data.length.toString(8).padStart(11, '0')}\0`), 124)
    header[156] = (entry.type ?? '0').charCodeAt(0)
    header.set(strToU8('ustar\0'), 257)
    header.set(strToU8('00'), 263)
    header.set(strToU8('        '), 148)
    let sum = 0
    for (const byte of header) sum += byte
    header.set(strToU8(`${sum.toString(8).padStart(6, '0')}\0 `), 148)
    chunks.push(header)
    const padded = new Uint8Array(Math.ceil(data.length / 512) * 512)
    padded.set(data)
    chunks.push(padded)
  }
  const tar = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.length, 1024))
  let offset = 0
  for (const chunk of chunks) {
    tar.set(chunk, offset)
    offset += chunk.length
  }
  return gzipSync(tar)
}

interface ReleaseState {
  version: string
  archive: Uint8Array
  checksum?: string
  assetListed?: boolean
  checksumFile?: boolean
}

function releaseFetch(releases: ReleaseState[]): {
  fetchImpl: typeof fetch
  calls: string[]
  downloads: () => number
} {
  const calls: string[] = []
  let downloads = 0
  const fetchImpl = async (input: string | URL | Request): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    calls.push(url)
    if (url === OPENSPEC_RELEASES_ATOM_URL) {
      const feed = releases
        .map(
          (release) =>
            `<entry><link href="https://github.com/Fission-AI/OpenSpec/releases/tag/v${release.version}"/></entry>`,
        )
        .join('')
      return new Response(`<feed>${feed}</feed>`, { status: 200 })
    }
    for (const release of releases) {
      if (url === `${OPENSPEC_DOWNLOAD_ROOT}/v${release.version}/SHA256SUMS`) {
        if (release.checksumFile === false) return new Response('missing', { status: 404 })
        const line =
          release.assetListed === false
            ? `${sha256Hex(release.archive)}  other-file.zip\n`
            : `${release.checksum ?? sha256Hex(release.archive)}  ${ASSET}\n`
        return new Response(line, { status: 200 })
      }
      if (url === `${OPENSPEC_DOWNLOAD_ROOT}/v${release.version}/${ASSET}`) {
        downloads += 1
        return new Response(release.archive as unknown as BodyInit, { status: 200 })
      }
    }
    return new Response('not found', { status: 404 })
  }
  return { fetchImpl: fetchImpl as typeof fetch, calls, downloads: () => downloads }
}

function readVersion(executable: string): string | undefined {
  return parseVersionText(readFileSync(executable, 'utf8'))
}

function managerFor(
  cacheDir: string,
  fetchImpl: typeof fetch,
  overrides: Partial<ConstructorParameters<typeof OpenSpecRuntimeManager>[0]> = {},
) {
  const env: Record<string, string | undefined> = {
    PATH: [WINDOWS, ROAMING_NPM].join(';'),
  }
  const registry = new ProcessPathRegistry(env, 'win32')
  const manager = new OpenSpecRuntimeManager({
    platform: 'win32',
    arch: 'x64',
    cacheDir,
    env,
    fetch: fetchImpl,
    probe: async (executable) => readVersion(executable),
    pathRegistry: registry,
    log: () => {},
    lockWaitMs: 2000,
    ...overrides,
  })
  return { manager, env, registry }
}

describe('OpenSpec runtime helpers', () => {
  it('maps platform assets and private cache roots', () => {
    expect(releaseAsset('win32', 'x64')).toBe('openspec-windows-x64.zip')
    expect(releaseAsset('win32', 'arm64')).toBe('openspec-windows-arm64.zip')
    expect(releaseAsset('darwin', 'arm64')).toBe('openspec-darwin-arm64.tar.gz')
    expect(releaseAsset('darwin', 'x64')).toBe('openspec-darwin-x64.tar.gz')
    expect(releaseAsset('linux', 'x64', 'glibc')).toBe('openspec-linux-x64.tar.gz')
    expect(releaseAsset('linux', 'arm64', 'musl')).toBe('openspec-linux-arm64-musl.tar.gz')
    expect(releaseAsset('linux', 'x64', undefined)).toBeUndefined()
    expect(releaseAsset('win32', 'ia32')).toBeUndefined()
    const localAppData = ['C:', 'Users', 'example', 'AppData', 'Local'].join('\\')
    const home = ['C:', 'Users', 'example'].join('\\')
    expect(defaultCacheDir({ LOCALAPPDATA: localAppData }, 'win32', home)).toBe(
      join(localAppData, 'dsh-studio', 'openspec'),
    )
    expect(defaultCacheDir({}, 'win32', home)).toBe(
      join(home, 'AppData', 'Local', 'dsh-studio', 'openspec'),
    )
    expect(defaultCacheDir({}, 'linux', '/opt/example')).toBe(
      join('/opt/example', '.cache', 'dsh-studio', 'openspec'),
    )
    expect(defaultCacheDir({ XDG_CACHE_HOME: 'relative' }, 'linux', '/opt/example')).toBe(
      join('/opt/example', '.cache', 'dsh-studio', 'openspec'),
    )
  })

  it('parses stable versions, compares versions, and finds exact checksums', () => {
    expect(stableVersion('v2.4.2')).toBe('2.4.2')
    expect(stableVersion('v2.4.2-rc.1')).toBeUndefined()
    expect(compareVersions('2.10.0', '2.9.9')).toBeGreaterThan(0)
    expect(checksumFor(`${'a'.repeat(64)}  ${ASSET}\n`, ASSET)).toBe('a'.repeat(64))
    expect(checksumFor(`${'a'.repeat(64)}  other.zip\n`, ASSET)).toBeUndefined()
    expect(() =>
      checksumFor(`${'a'.repeat(64)}  ${ASSET}\n${'b'.repeat(64)}  ${ASSET}\n`, ASSET),
    ).toThrow(/duplicate/u)
    expect(parseVersionText('2.4.2\r\n')).toBe('2.4.2')
    expect(parseVersionText('v2.4.2')).toBeUndefined()
    expect(parseVersionText('not a version')).toBeUndefined()
  })

  it('validates runtime configuration', () => {
    expect(resolveRuntimeConfig({}, {}, 'win32', `${DRIVE}\\Users\\example`)).toMatchObject({
      autoInstall: true,
      cacheDir: join(`${DRIVE}\\Users\\example`, 'AppData', 'Local', 'dsh-studio', 'openspec'),
      updateIntervalHours: 6,
    })
    expect(
      resolveRuntimeConfig(
        {
          autoInstall: false,
          cacheDir: `${DRIVE}\\cache`,
          executable: `${DRIVE}\\tools\\openspec.exe`,
          updateIntervalHours: 1,
        },
        {},
        'win32',
        `${DRIVE}\\Users\\example`,
      ),
    ).toMatchObject({ autoInstall: false, updateIntervalHours: 1 })
    expect(() => resolveRuntimeConfig({ updateIntervalHours: 0 })).toThrow(/between 1 and 168/u)
    expect(() => resolveRuntimeConfig({ updateIntervalHours: 169 })).toThrow(/between 1 and 168/u)
    expect(() => resolveRuntimeConfig({ cacheDir: 'relative-cache' })).toThrow(/absolute path/u)
    expect(() => resolveRuntimeConfig({ executable: 'relative.exe' })).toThrow(/absolute path/u)
    expect(() => resolveRuntimeConfig({ autoInstall: 'yes' as unknown as boolean })).toThrow(
      /boolean/u,
    )
  })

  it('discovers the newest complete stable release and skips incomplete prereleases', async () => {
    const latest = releaseFetch([
      { version: '2.4.4', archive: archiveFor('2.4.4'), checksumFile: false },
      { version: '2.4.3', archive: archiveFor('2.4.3'), assetListed: false },
      { version: '2.5.0-rc.1', archive: archiveFor('2.5.0') },
      { version: '2.4.2', archive: archiveFor('2.4.2') },
      { version: '2.4.1', archive: archiveFor('2.4.1') },
    ])
    const found = await latestCompleteRelease(latest.fetchImpl, 'win32', 'x64', undefined)
    expect(found.version).toBe('2.4.2')
    expect(found.assetName).toBe(ASSET)
    const older = await latestCompleteRelease(
      releaseFetch([{ version: '2.4.2', archive: archiveFor('2.4.2'), checksum: '0'.repeat(64) }])
        .fetchImpl,
      'win32',
      'x64',
      undefined,
    )
    expect(older.version).toBe('2.4.2')
    await expect(latestCompleteRelease(latest.fetchImpl, 'aix', 'x64', undefined)).rejects.toThrow(
      /no supported OpenSpec standalone asset/u,
    )
  })

  it('rejects unapproved release redirects and checksum hosts', async () => {
    const redirect = async (): Promise<Response> =>
      new Response(null, { status: 302, headers: { location: 'https://evil.example/releases' } })
    await expect(
      latestCompleteRelease(redirect as typeof fetch, 'win32', 'x64', undefined),
    ).rejects.toThrow(/not allowed/u)
  })

  it('rejects oversized release metadata and stops stalled requests on abort', async () => {
    const oversized = async (input: string | URL | Request): Promise<Response> => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url === OPENSPEC_RELEASES_ATOM_URL)
        return new Response(
          '<feed><link href="https://github.com/Fission-AI/OpenSpec/releases/tag/v2.4.2"/></feed>',
        )
      return new Response('tiny', {
        status: 200,
        headers: { 'content-length': String(3 * 1024 * 1024) },
      })
    }
    await expect(
      latestCompleteRelease(oversized as typeof fetch, 'win32', 'x64', undefined),
    ).rejects.toThrow(/size limit/u)
    const controller = new AbortController()
    const stalled = (_input: string | URL | Request, init?: RequestInit): Promise<Response> =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
      })
    setTimeout(() => controller.abort(), 20)
    await expect(
      latestCompleteRelease(stalled as typeof fetch, 'win32', 'x64', undefined, controller.signal),
    ).rejects.toThrow(/aborted/u)
  })

  it('extracts only the executable and license from zip and tar archives', () => {
    const zip = extractRuntimeArchive(ASSET, archiveFor('2.4.2'), 'win32')
    expect(new TextDecoder().decode(zip.executable)).toBe('2.4.2')
    expect(new TextDecoder().decode(zip.license)).toBe('MIT')
    const tar = makeTarGz([
      { name: 'openspec', content: '2.4.2' },
      { name: 'LICENSE', content: 'MIT' },
    ])
    const unix = extractRuntimeArchive('openspec-linux-x64.tar.gz', tar, 'linux')
    expect(new TextDecoder().decode(unix.executable)).toBe('2.4.2')
    expect(new TextDecoder().decode(unix.license)).toBe('MIT')
  })

  it('rejects traversal, links, duplicates, and malformed archive entries', () => {
    expect(() =>
      extractRuntimeArchive(ASSET, zipSync({ '../openspec.exe': strToU8('bad') }), 'win32'),
    ).toThrow(/unsafe path/u)
    expect(() =>
      extractRuntimeArchive(
        ASSET,
        zipSync({ 'openspec.exe': strToU8('ok'), LICENSE: strToU8('MIT') }),
        'win32',
      ),
    ).not.toThrow()
    const tarTraversal = makeTarGz([{ name: '../openspec', content: 'bad' }])
    expect(() => extractRuntimeArchive('openspec-linux-x64.tar.gz', tarTraversal, 'linux')).toThrow(
      /unsafe path/u,
    )
    const tarLink = makeTarGz([{ name: 'openspec', type: '2', content: '' }])
    expect(() => extractRuntimeArchive('openspec-linux-x64.tar.gz', tarLink, 'linux')).toThrow(
      /unsupported entry type/u,
    )
    const tarDuplicate = makeTarGz([
      { name: 'openspec', content: 'one' },
      { name: 'openspec', content: 'two' },
    ])
    expect(() => extractRuntimeArchive('openspec-linux-x64.tar.gz', tarDuplicate, 'linux')).toThrow(
      /duplicate entry/u,
    )
    expect(() =>
      extractRuntimeArchive('openspec-linux-x64.tar.gz', strToU8('not gzip'), 'linux'),
    ).toThrow()
    expect(() =>
      extractRuntimeArchive(ASSET, zipSync({ '/openspec.exe': strToU8('bad') }), 'win32'),
    ).toThrow(/unsafe path/u)
    const many: Record<string, Uint8Array> = {}
    for (let index = 0; index < 257; index += 1) many[`file-${String(index)}`] = strToU8('x')
    expect(() => extractRuntimeArchive(ASSET, zipSync(many), 'win32')).toThrow(/too many entries/u)
    const device = makeTarGz([{ name: 'openspec', type: '3', content: '' }])
    expect(() => extractRuntimeArchive('openspec-linux-x64.tar.gz', device, 'linux')).toThrow(
      /unsupported entry type/u,
    )
  })
})

describe('OpenSpec runtime manager', () => {
  it('installs the latest valid release into a versioned private cache and exposes it in PATH', async () => {
    const cacheDir = tempDir()
    const releases: ReleaseState[] = [{ version: '2.4.2', archive: archiveFor('2.4.2') }]
    const source = releaseFetch(releases)
    const { manager, env, registry } = managerFor(cacheDir, source.fetchImpl)
    const selected = await manager.refresh()
    const executable = join(
      runtimeVersionDirectory(cacheDir, 'win32', 'x64', undefined, '2.4.2'),
      'openspec.exe',
    )
    expect(selected).toMatchObject({ executable, version: '2.4.2', source: 'managed' })
    expect(readFileSync(executable, 'utf8')).toBe('2.4.2')
    expect(registry.active).toBe(dirname(executable))
    expect(env.PATH?.split(';')[0]).toBe(dirname(executable))
    expect(manager.status()).toMatchObject({ phase: 'ready', exposure: 'active' })
    const record = JSON.parse(readFileSync(runtimeRecordPath(cacheDir), 'utf8')) as {
      current: { version: string }
    }
    expect(record.current.version).toBe('2.4.2')
  })

  it('delivers the managed directory to a real child process and keeps immutable versions after disposal', async () => {
    const cacheDir = tempDir()
    const releases: ReleaseState[] = [{ version: '2.4.2', archive: archiveFor('2.4.2') }]
    const source = releaseFetch(releases)
    const { manager, env } = managerFor(cacheDir, source.fetchImpl)
    const original = env.PATH
    const probePath = async (path: string | undefined): Promise<string> => {
      const child = await runProcess(
        process.execPath,
        ['-e', 'process.stdout.write(process.env.PATH ?? "")'],
        { timeoutMs: 10_000, env: { ...process.env, PATH: path } },
      )
      expect(child.exitCode).toBe(0)
      return child.stdout.toString('utf8')
    }
    try {
      const first = await manager.refresh()
      expect((await probePath(env.PATH)).split(';')[0]).toBe(dirname(first?.executable ?? ''))
      releases.push({ version: '2.4.3', archive: archiveFor('2.4.3') })
      const second = await manager.refresh()
      expect((await probePath(env.PATH)).split(';')[0]).toBe(dirname(second?.executable ?? ''))
      expect(readFileSync(first?.executable ?? '', 'utf8')).toBe('2.4.2')
      manager.dispose()
      expect(env.PATH).toBe(original)
      expect((await probePath(env.PATH)).split(';')[0]).not.toBe(dirname(second?.executable ?? ''))
      expect(readFileSync(second?.executable ?? '', 'utf8')).toBe('2.4.3')
    } finally {
      manager.dispose()
    }
  })

  it('keeps the previous version as last-good, updates on a newer release, and never downgrades', async () => {
    const cacheDir = tempDir()
    const releases: ReleaseState[] = [{ version: '2.4.2', archive: archiveFor('2.4.2') }]
    const source = releaseFetch(releases)
    const { manager, registry } = managerFor(cacheDir, source.fetchImpl)
    const first = await manager.refresh()
    expect(first?.version).toBe('2.4.2')
    releases.push({ version: '2.4.3', archive: archiveFor('2.4.3') })
    const second = await manager.refresh()
    expect(second?.version).toBe('2.4.3')
    expect(registry.active).toBe(dirname(second?.executable ?? ''))
    const record = JSON.parse(readFileSync(runtimeRecordPath(cacheDir), 'utf8')) as {
      current: { version: string }
      lastGood: { version: string }
    }
    expect(record.current.version).toBe('2.4.3')
    expect(record.lastGood.version).toBe('2.4.2')
    expect(readFileSync(first?.executable ?? '', 'utf8')).toBe('2.4.2')
    releases.splice(0, releases.length, { version: '2.4.2', archive: archiveFor('2.4.2') })
    const downloadsBefore = source.downloads()
    const third = await manager.refresh()
    expect(third?.version).toBe('2.4.3')
    expect(source.downloads()).toBe(downloadsBefore)
  })

  it('preserves the previous runtime when the candidate checksum or probe fails', async () => {
    const cacheDir = tempDir()
    const releases: ReleaseState[] = [{ version: '2.4.2', archive: archiveFor('2.4.2') }]
    const source = releaseFetch(releases)
    const { manager } = managerFor(cacheDir, source.fetchImpl)
    const first = await manager.refresh()
    expect(first?.version).toBe('2.4.2')
    releases.push({ version: '2.4.3', archive: archiveFor('2.4.3'), checksum: '0'.repeat(64) })
    const failed = await manager.refresh()
    expect(failed?.version).toBe('2.4.2')
    expect(manager.status().phase).toBe('ready')
    expect(manager.status().lastError).toMatch(/checksum mismatch/u)
    expect(source.downloads()).toBe(2)
    releases.splice(1, 1, { version: '2.4.3', archive: archiveFor('2.4.3') })
    const badProbe = managerFor(cacheDir, source.fetchImpl, {
      probe: async (executable) =>
        executable.includes('2.4.3') ? '9.9.9' : readVersion(executable),
    })
    expect((await badProbe.manager.refresh())?.version).toBe('2.4.2')
    expect(badProbe.manager.status().lastError).toMatch(/version probe/u)
    expect(readFileSync(first?.executable ?? '', 'utf8')).toBe('2.4.2')
  })

  it('recovers a corrupt current selection from last-good without network access', async () => {
    const cacheDir = tempDir()
    const releases: ReleaseState[] = [{ version: '2.4.2', archive: archiveFor('2.4.2') }]
    const source = releaseFetch(releases)
    const { manager } = managerFor(cacheDir, source.fetchImpl)
    await manager.refresh()
    releases.push({ version: '2.4.3', archive: archiveFor('2.4.3') })
    const latest = await manager.refresh()
    expect(latest?.version).toBe('2.4.3')
    writeFileSync(latest?.executable ?? '', 'corrupt')
    const offline = async (): Promise<Response> => {
      throw new Error('network must not be used during recovery')
    }
    const recovered = managerFor(cacheDir, offline as typeof fetch, { autoInstall: false })
    await recovered.manager.initialize()
    expect(recovered.manager.current?.version).toBe('2.4.2')
    expect(recovered.manager.status().phase).toBe('ready')
    expect(recovered.registry.active).toBe(dirname(recovered.manager.current?.executable ?? ''))
  })

  it('reports a malformed cache record without activating an unverified executable', async () => {
    const cacheDir = tempDir()
    mkdirSync(cacheDir, { recursive: true })
    writeFileSync(runtimeRecordPath(cacheDir), '{not json')
    const offline = async (): Promise<Response> => {
      throw new Error('network must not be used')
    }
    const { manager } = managerFor(cacheDir, offline as typeof fetch, { autoInstall: false })
    await manager.initialize()
    expect(manager.current).toBeUndefined()
    expect(manager.status()).toMatchObject({ phase: 'unavailable', exposure: 'inactive' })
    expect(manager.status().lastError).toMatch(/malformed/u)
  })

  it('rejects a selection record whose executable escapes the cache', async () => {
    const cacheDir = tempDir()
    mkdirSync(cacheDir, { recursive: true })
    writeFileSync(
      runtimeRecordPath(cacheDir),
      JSON.stringify({
        schema: 1,
        generation: 0,
        current: { version: '2.4.2', path: '../outside.exe', sha256: 'a'.repeat(64) },
      }),
    )
    const offline = async (): Promise<Response> => {
      throw new Error('network must not be used')
    }
    const { manager } = managerFor(cacheDir, offline as typeof fetch, { autoInstall: false })
    await manager.initialize()
    expect(manager.current).toBeUndefined()
    expect(manager.status().phase).toBe('unavailable')
  })

  it('serializes concurrent publishers and downloads one archive', async () => {
    const cacheDir = tempDir()
    const source = releaseFetch([{ version: '2.4.2', archive: archiveFor('2.4.2') }])
    const first = managerFor(cacheDir, source.fetchImpl)
    const second = managerFor(cacheDir, source.fetchImpl)
    const [a, b] = await Promise.all([first.manager.refresh(), second.manager.refresh()])
    expect(a?.version).toBe('2.4.2')
    expect(b?.version).toBe('2.4.2')
    expect(source.downloads()).toBe(1)
  })

  it('coalesces concurrent refresh calls on one manager into one update pass', async () => {
    const cacheDir = tempDir()
    const source = releaseFetch([{ version: '2.4.2', archive: archiveFor('2.4.2') }])
    let open: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      open = resolve
    })
    const fetchImpl = async (
      input: string | URL | Request,
      init?: RequestInit,
    ): Promise<Response> => {
      await gate
      return source.fetchImpl(input, init)
    }
    const { manager } = managerFor(cacheDir, fetchImpl as typeof fetch)
    const first = manager.refresh()
    const second = manager.refresh()
    expect(second).toBe(first)
    open?.()
    await Promise.all([first, second])
    expect(source.downloads()).toBe(1)
    expect(manager.status().phase).toBe('ready')
  })

  it('keeps the previous selection when selection metadata cannot be published', async () => {
    const cacheDir = tempDir()
    const releases: ReleaseState[] = [{ version: '2.4.2', archive: archiveFor('2.4.2') }]
    const source = releaseFetch(releases)
    const { manager } = managerFor(cacheDir, source.fetchImpl)
    expect((await manager.refresh())?.version).toBe('2.4.2')
    rmSync(runtimeRecordPath(cacheDir))
    mkdirSync(runtimeRecordPath(cacheDir))
    releases.push({ version: '2.4.3', archive: archiveFor('2.4.3') })
    expect((await manager.refresh())?.version).toBe('2.4.2')
    expect(manager.status().phase).toBe('ready')
    expect(manager.status().lastError).toBeDefined()
  })

  it('does not use the network when management is disabled and reports absence', async () => {
    const cacheDir = tempDir()
    const source = releaseFetch([{ version: '2.4.2', archive: archiveFor('2.4.2') }])
    const { manager } = managerFor(cacheDir, source.fetchImpl, { autoInstall: false })
    await manager.initialize()
    expect(await manager.refresh()).toBeUndefined()
    expect(source.calls).toEqual([])
    expect(manager.status().phase).toBe('unavailable')
  })

  it('uses a validated explicit native executable and rejects invalid overrides', async () => {
    const cacheDir = tempDir()
    const executable = join(cacheDir, 'external-openspec.exe')
    writeFileSync(executable, '2.4.2')
    const offline = async (): Promise<Response> => {
      throw new Error('network must not be used')
    }
    const valid = managerFor(cacheDir, offline as typeof fetch, { executable })
    await valid.manager.start()
    expect(valid.manager.current).toMatchObject({
      executable,
      version: '2.4.2',
      source: 'external',
    })
    expect(valid.registry.active).toBeUndefined()
    expect(valid.manager.status()).toMatchObject({ phase: 'ready', exposure: 'external' })
    const shim = join(cacheDir, 'openspec.cmd')
    writeFileSync(shim, '2.4.2')
    const invalid = managerFor(cacheDir, offline as typeof fetch, { executable: shim })
    await invalid.manager.initialize()
    expect(invalid.manager.current).toBeUndefined()
    expect(invalid.manager.status().phase).toBe('configuration-error')
  })

  it('reports unsupported platforms and configuration errors without throwing', async () => {
    const cacheDir = tempDir()
    const source = releaseFetch([{ version: '2.4.2', archive: archiveFor('2.4.2') }])
    const unsupported = managerFor(cacheDir, source.fetchImpl, { arch: 'ia32' })
    await unsupported.manager.refresh()
    expect(unsupported.manager.current).toBeUndefined()
    expect(unsupported.manager.status().phase).toBe('unsupported')
    const invalid = managerFor(cacheDir, source.fetchImpl, { cacheDir: 'relative-cache' })
    expect(invalid.manager.status().phase).toBe('configuration-error')
    expect(invalid.manager.current).toBeUndefined()
  })

  it('starts refreshing asynchronously, notifies selection changes, and prevents late activation after disposal', async () => {
    const cacheDir = tempDir()
    const releases: ReleaseState[] = [{ version: '2.4.2', archive: archiveFor('2.4.2') }]
    const source = releaseFetch(releases)
    let open: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      open = resolve
    })
    const fetchImpl = async (
      input: string | URL | Request,
      init?: RequestInit,
    ): Promise<Response> => {
      await gate
      return source.fetchImpl(input, init)
    }
    const { manager, env, registry } = managerFor(cacheDir, fetchImpl as typeof fetch)
    const originalPath = env.PATH
    const changes: number[] = []
    manager.onChange(() => changes.push(manager.current?.generation ?? -1))

    await manager.start()
    expect(manager.current).toBeUndefined()
    expect(manager.status().phase).not.toBe('ready')

    manager.dispose()
    open?.()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(changes).toEqual([])
    expect(manager.current).toBeUndefined()
    expect(registry.active).toBeUndefined()
    expect(env.PATH).toBe(originalPath)
  })

  it('emits one selection-change notification per managed generation', async () => {
    const cacheRoot = tempDir()
    const cacheDir = join(cacheRoot, 'cache')
    const aliasDir = join(cacheRoot, 'cache-link')
    mkdirSync(cacheDir, { recursive: true })
    symlinkSync(cacheDir, aliasDir, process.platform === 'win32' ? 'junction' : 'dir')
    const releases: ReleaseState[] = [{ version: '2.4.2', archive: archiveFor('2.4.2') }]
    const source = releaseFetch(releases)
    const { manager } = managerFor(aliasDir, source.fetchImpl)
    const generations: number[] = []
    manager.onChange(() => generations.push(manager.current?.generation ?? -1))
    await manager.refresh()
    releases.push({ version: '2.4.3', archive: archiveFor('2.4.3') })
    await manager.refresh()
    expect(generations).toEqual([1, 2])
  })
})
