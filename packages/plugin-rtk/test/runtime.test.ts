import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync, strToU8, zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import {
  checksumFor,
  compareVersions,
  defaultCacheDir,
  extractRuntimeArchive,
  RtkRuntimeManager,
  releaseAsset,
  stableVersion,
} from '../src/host/runtime.js'

const ASSET = 'rtk-x86_64-pc-windows-msvc.zip'
function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function makeTarGz(name: string, content: string): Uint8Array {
  const data = strToU8(content)
  const tar = new Uint8Array(512 + Math.ceil(data.length / 512) * 512)
  tar.set(strToU8(name), 0)
  tar.set(strToU8('0000644\0'), 100)
  tar.set(strToU8(`${data.length.toString(8).padStart(11, '0')}\0`), 124)
  tar[156] = '0'.charCodeAt(0)
  tar.set(strToU8('ustar\0'), 257)
  tar.set(strToU8('00'), 263)
  tar.set(strToU8('        '), 148)
  let sum = 0
  for (const byte of tar.subarray(0, 512)) sum += byte
  tar.set(strToU8(`${sum.toString(8).padStart(6, '0')}\0 `), 148)
  tar.set(data, 512)
  return gzipSync(tar)
}

function releaseFetch(state: { version: string; archive: Uint8Array; checksum?: string }) {
  const calls: string[] = []
  const fetchImpl = async (input: string | URL | Request): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    calls.push(url)
    if (url === 'https://github.com/rtk-ai/rtk/releases/latest') {
      return new Response(null, {
        status: 302,
        headers: { location: `https://github.com/rtk-ai/rtk/releases/tag/v${state.version}` },
      })
    }
    if (url.endsWith('/checksums.txt')) {
      return new Response(`${state.checksum ?? sha256(state.archive)}  ${ASSET}\n`)
    }
    if (url.endsWith(`/${ASSET}`)) return new Response(new Uint8Array(state.archive))
    return new Response('not found', { status: 404 })
  }
  return { fetchImpl: fetchImpl as typeof fetch, calls }
}

let cacheDir: string | undefined

afterEach(async () => {
  if (cacheDir !== undefined) await rm(cacheDir, { recursive: true, force: true })
  cacheDir = undefined
})

describe('RTK runtime release helpers', () => {
  it('maps only supported platforms to exact official assets', () => {
    expect(releaseAsset('win32', 'x64')).toBe(ASSET)
    expect(releaseAsset('darwin', 'arm64')).toBe('rtk-aarch64-apple-darwin.tar.gz')
    expect(releaseAsset('linux', 'x64')).toBe('rtk-x86_64-unknown-linux-musl.tar.gz')
    expect(releaseAsset('win32', 'arm64')).toBeUndefined()
  })

  it('parses stable tags, compares versions and finds exact checksums', () => {
    expect(stableVersion('v1.4.0')).toBe('1.4.0')
    expect(stableVersion('v1.5.0-rc.1')).toBeUndefined()
    expect(compareVersions('1.10.0', '1.9.9')).toBeGreaterThan(0)
    expect(checksumFor(`${'a'.repeat(64)}  ${ASSET}\n`, ASSET)).toBe('a'.repeat(64))
    expect(checksumFor(`${'a'.repeat(64)}  other.zip\n`, ASSET)).toBeUndefined()
  })

  it('uses a private cache under LOCALAPPDATA on Windows', () => {
    const localAppData = ['C:', 'Users', 'example', 'AppData', 'Local'].join('\\')
    const home = ['C:', 'Users', 'example'].join('\\')
    expect(defaultCacheDir({ LOCALAPPDATA: localAppData }, 'win32', home)).toBe(
      join(localAppData, 'dsh-studio', 'rtk'),
    )
  })

  it('extracts only the executable from zip and tar.gz archives', () => {
    const zip = zipSync({ 'README.md': strToU8('readme'), 'nested/rtk.exe': strToU8('zip-binary') })
    expect(new TextDecoder().decode(extractRuntimeArchive(ASSET, zip))).toBe('zip-binary')
    const tar = makeTarGz('nested/rtk', 'tar-binary')
    expect(
      new TextDecoder().decode(extractRuntimeArchive('rtk-x86_64-unknown-linux-musl.tar.gz', tar)),
    ).toBe('tar-binary')
    const traversal = zipSync({ '../rtk.exe': strToU8('bad') })
    expect(() => extractRuntimeArchive(ASSET, traversal)).toThrow(/does not contain/u)
  })
})

describe('RTK runtime manager', () => {
  it('installs the latest stable release into an immutable version directory', async () => {
    cacheDir = await mkdtemp(join(tmpdir(), 'dsh-rtk-runtime-'))
    const binary = 'fake-rtk-binary'
    const archive = zipSync({ 'rtk.exe': strToU8(binary), LICENSE: strToU8('license') })
    const { fetchImpl, calls } = releaseFetch({ version: '1.5.0', archive })
    const probed: string[] = []
    const manager = new RtkRuntimeManager({
      cacheDir,
      platform: 'win32',
      arch: 'x64',
      fetch: fetchImpl,
      probe: async (_executable, version) => {
        probed.push(version)
        return true
      },
      log: () => {},
    })

    const installed = await manager.refresh()
    expect(installed).toBe(join(cacheDir, 'versions', '1.5.0', 'rtk.exe'))
    expect(manager.current).toBe(installed)
    expect(existsSync(installed ?? '')).toBe(true)
    expect(await readFile(installed ?? '', 'utf8')).toBe(binary)
    expect(probed.length).toBeGreaterThanOrEqual(1)
    expect(new Set(probed)).toEqual(new Set(['1.5.0']))
    expect(calls.some((url) => url.endsWith(`/v1.5.0/${ASSET}`))).toBe(true)

    const secondFetch = releaseFetch({ version: '1.5.0', archive })
    const second = new RtkRuntimeManager({
      cacheDir,
      platform: 'win32',
      arch: 'x64',
      fetch: secondFetch.fetchImpl,
      probe: async () => true,
    })
    expect(await second.refresh()).toBe(installed)
    expect(secondFetch.calls.some((url) => url.endsWith(`/${ASSET}`))).toBe(false)
  })

  it('keeps the previous version on checksum mismatch or failed probe', async () => {
    cacheDir = await mkdtemp(join(tmpdir(), 'dsh-rtk-runtime-'))
    const archive = zipSync({ 'rtk.exe': strToU8('fake') })
    const good = releaseFetch({ version: '1.5.0', archive })
    const manager = new RtkRuntimeManager({
      cacheDir,
      platform: 'win32',
      arch: 'x64',
      fetch: good.fetchImpl,
      probe: async () => true,
    })
    const installed = await manager.refresh()
    expect(installed).toBeDefined()

    const badChecksum = releaseFetch({ version: '1.6.0', archive, checksum: '0'.repeat(64) })
    const badChecksumManager = new RtkRuntimeManager({
      cacheDir,
      platform: 'win32',
      arch: 'x64',
      fetch: badChecksum.fetchImpl,
      probe: async () => true,
      log: () => {},
    })
    expect(await badChecksumManager.refresh()).toBe(installed)
    expect(existsSync(join(cacheDir, 'versions', '1.6.0'))).toBe(false)

    const badProbe = releaseFetch({ version: '1.6.0', archive })
    const badProbeManager = new RtkRuntimeManager({
      cacheDir,
      platform: 'win32',
      arch: 'x64',
      fetch: badProbe.fetchImpl,
      probe: async (_executable, version) => version === '1.5.0',
      log: () => {},
    })
    expect(await badProbeManager.refresh()).toBe(installed)
    expect(existsSync(join(cacheDir, 'versions', '1.6.0'))).toBe(false)
  })

  it('rejects a damaged cached newest version, falls back, and repairs it from the release', async () => {
    cacheDir = await mkdtemp(join(tmpdir(), 'dsh-rtk-runtime-'))
    const oldDir = join(cacheDir, 'versions', '1.4.0')
    const badDir = join(cacheDir, 'versions', '1.5.0')
    await mkdir(oldDir, { recursive: true })
    await mkdir(badDir, { recursive: true })
    const oldBinary = join(oldDir, 'rtk.exe')
    const badBinary = join(badDir, 'rtk.exe')
    await writeFile(oldBinary, 'good-old')
    await writeFile(badBinary, 'corrupt')
    const archive = zipSync({ 'rtk.exe': strToU8('fixed') })
    const { fetchImpl } = releaseFetch({ version: '1.5.0', archive })
    const probes: string[] = []
    const manager = new RtkRuntimeManager({
      cacheDir,
      platform: 'win32',
      arch: 'x64',
      fetch: fetchImpl,
      probe: async (executable) => {
        const content = await readFile(executable, 'utf8')
        probes.push(`${executable}:${content}`)
        return content === 'good-old' || content === 'fixed'
      },
      log: () => {},
    })

    // The constructor may expose the newest path for immediate use; refresh must verify it.
    expect(manager.current).toBe(badBinary)
    expect(await manager.refresh()).toBe(badBinary)
    expect(await readFile(badBinary, 'utf8')).toBe('fixed')
    expect(probes.some((entry) => entry === `${badBinary}:corrupt`)).toBe(true)
    expect(probes.some((entry) => entry === `${oldBinary}:good-old`)).toBe(true)
  })

  it('validates cached copies without network when auto-install is not used', async () => {
    cacheDir = await mkdtemp(join(tmpdir(), 'dsh-rtk-runtime-'))
    const oldDir = join(cacheDir, 'versions', '1.4.0')
    const badDir = join(cacheDir, 'versions', '1.5.0')
    await mkdir(oldDir, { recursive: true })
    await mkdir(badDir, { recursive: true })
    const oldBinary = join(oldDir, 'rtk.exe')
    await writeFile(oldBinary, 'good')
    await writeFile(join(badDir, 'rtk.exe'), 'bad')
    let fetchCalls = 0
    const manager = new RtkRuntimeManager({
      cacheDir,
      platform: 'win32',
      arch: 'x64',
      fetch: async () => {
        fetchCalls++
        return new Response('not found', { status: 404 })
      },
      probe: async (executable) => executable === oldBinary,
    })
    expect(await manager.validate()).toBe(oldBinary)
    expect(manager.current).toBe(oldBinary)
    expect(fetchCalls).toBe(0)
  })

  it('ignores tags outside the stable vX.Y.Z form', async () => {
    cacheDir = await mkdtemp(join(tmpdir(), 'dsh-rtk-runtime-'))
    const manager = new RtkRuntimeManager({
      cacheDir,
      platform: 'win32',
      arch: 'x64',
      fetch: async () =>
        new Response(null, {
          status: 302,
          headers: { location: 'https://github.com/rtk-ai/rtk/releases/tag/v2.0.0-rc.1' },
        }),
      probe: async () => true,
      log: () => {},
    })
    expect(await manager.refresh()).toBeUndefined()
  })
})
