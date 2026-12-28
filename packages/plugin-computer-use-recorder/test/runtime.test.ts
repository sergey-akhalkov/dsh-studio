import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { resolveConfig } from '../src/host/config.js'
import type { ProcessRunner } from '../src/host/contracts.js'
import { PackagedRuntimeProvider, qualifyRuntime } from '../src/host/runtime.js'

function hash(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

describe('packaged runtime provider', () => {
  it('unpacks verified gzip assets once into the cache', async () => {
    const root = await mkdtemp(join(tmpdir(), 'recorder-runtime-'))
    const packageDir = join(root, 'package')
    const runtimeDir = join(packageDir, 'runtime', 'win32-x64')
    await mkdir(runtimeDir, { recursive: true })
    const asset = (name: string, content: Buffer) => {
      const compressed = gzipSync(content)
      return {
        name,
        compressed,
        entry: {
          compressed: `runtime/win32-x64/${name}.gz`,
          compressedSha256: hash(compressed),
          executable: name,
          executableSha256: hash(content),
        },
      }
    }
    const ffmpeg = asset('ffmpeg.exe', Buffer.from('fake-ffmpeg'))
    const gifski = asset('gifski.exe', Buffer.from('fake-gifski'))
    await writeFile(join(packageDir, ffmpeg.entry.compressed), ffmpeg.compressed)
    await writeFile(join(packageDir, gifski.entry.compressed), gifski.compressed)
    const lock = {
      schemaVersion: 1,
      platform: 'win32-x64',
      assets: { ffmpeg: ffmpeg.entry, gifski: gifski.entry },
    }
    await writeFile(join(packageDir, 'runtime.provenance.json'), JSON.stringify(lock))
    const cache = join(root, 'cache')
    const provider = new PackagedRuntimeProvider(packageDir, resolveConfig({}), 'win32', {
      LOCALAPPDATA: cache,
    })
    const paths = await provider.resolve()
    expect(paths.ffmpeg).toContain(ffmpeg.entry.compressedSha256)
    expect(await readFile(paths.ffmpeg, 'utf8')).toBe('fake-ffmpeg')
    expect(await readFile(paths.gifski, 'utf8')).toBe('fake-gifski')
    const again = await provider.resolve()
    expect(again).toEqual(paths)
  })

  it('reports unsupported platforms without requesting a runtime', async () => {
    for (const platform of ['darwin', 'linux'] as const) {
      const provider = new PackagedRuntimeProvider('unused', resolveConfig({}), platform, {})
      await expect(provider.resolve()).rejects.toThrow(/only on Windows Desktop/)
    }
    const arm = new PackagedRuntimeProvider('unused', resolveConfig({}), 'win32', {}, 'arm64')
    await expect(arm.resolve()).rejects.toThrow(/only on Windows x64 Desktop/)
  })

  it('reports missing and corrupt packaged assets as unavailable', async () => {
    const root = await mkdtemp(join(tmpdir(), 'recorder-runtime-bad-'))
    await mkdir(join(root, 'runtime', 'win32-x64'), { recursive: true })
    const missing = new PackagedRuntimeProvider(root, resolveConfig({}), 'win32', {
      LOCALAPPDATA: join(root, 'cache'),
    })
    await expect(missing.resolve()).rejects.toThrow(/runtime lock is missing/)

    const content = Buffer.from('runtime')
    const compressed = gzipSync(content)
    const entry = {
      compressed: 'runtime/win32-x64/ffmpeg.exe.gz',
      compressedSha256: hash(compressed),
      executable: 'ffmpeg.exe',
      executableSha256: hash(content),
    }
    await writeFile(join(root, entry.compressed), Buffer.from('corrupt'))
    await writeFile(
      join(root, 'runtime.provenance.json'),
      JSON.stringify({
        schemaVersion: 1,
        platform: 'win32-x64',
        assets: {
          ffmpeg: entry,
          gifski: {
            ...entry,
            compressed: 'runtime/win32-x64/gifski.exe.gz',
            executable: 'gifski.exe',
          },
        },
      }),
    )
    const corrupt = new PackagedRuntimeProvider(root, resolveConfig({}), 'win32', {
      LOCALAPPDATA: join(root, 'cache'),
    })
    await expect(corrupt.resolve()).rejects.toThrow(/checksum mismatch/)
  })
})

describe('recorder runtime qualification', () => {
  const runner = (
    ffmpeg: { code: number | null; stdout?: string; stderr?: string },
    gifski: { code: number | null; stdout?: string; stderr?: string },
  ): ProcessRunner => ({
    spawn() {
      throw new Error('qualification must not spawn a long-lived process')
    },
    async run(_file, args) {
      const selected = args.includes('filter=gfxcapture') ? ffmpeg : gifski
      return {
        code: selected.code,
        signal: null,
        stderr: selected.stderr ?? '',
        stdout: selected.stdout ?? '',
        timedOut: false,
      }
    },
  })

  it('accepts an FFmpeg build with gfxcapture and gifski 1.34.x', async () => {
    await expect(
      qualifyRuntime(
        { ffmpeg: 'ffmpeg.exe', gifski: 'gifski.exe' },
        runner(
          { code: 0, stdout: 'Filter gfxcapture\n  Capture graphics/screen content' },
          { code: 0, stdout: 'gifski 1.34.0' },
        ),
      ),
    ).resolves.toBeUndefined()
  })

  it('rejects an incompatible FFmpeg, gifski version or blocked executable', async () => {
    await expect(
      qualifyRuntime(
        { ffmpeg: 'ffmpeg.exe', gifski: 'gifski.exe' },
        runner(
          { code: 0, stdout: 'Capture graphics/screen content' },
          { code: 0, stdout: 'gifski 1.34.0' },
        ),
      ),
    ).rejects.toThrow(/does not provide the required gfxcapture/)
    await expect(
      qualifyRuntime(
        { ffmpeg: 'ffmpeg.exe', gifski: 'gifski.exe' },
        runner(
          { code: 0, stdout: 'Filter gfxcapture\n  Capture graphics/screen content' },
          { code: 0, stdout: 'gifski 2.0.0' },
        ),
      ),
    ).rejects.toThrow(/not the expected 1.34/)
    const blocked: ProcessRunner = {
      spawn() {
        throw new Error('not spawned')
      },
      async run() {
        throw new Error('EACCES: access denied')
      },
    }
    await expect(
      qualifyRuntime({ ffmpeg: 'ffmpeg.exe', gifski: 'gifski.exe' }, blocked),
    ).rejects.toThrow(/could not start/)
  })
})
