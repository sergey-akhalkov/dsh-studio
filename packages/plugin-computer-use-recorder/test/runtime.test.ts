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
  it('unpacks the verified FFmpeg gzip asset once into the cache and never resolves gifski', async () => {
    const root = await mkdtemp(join(tmpdir(), 'recorder-runtime-'))
    const packageDir = join(root, 'package')
    const runtimeDir = join(packageDir, 'runtime', 'win32-x64')
    await mkdir(runtimeDir, { recursive: true })
    const content = Buffer.from('fake-ffmpeg')
    const compressed = gzipSync(content)
    const ffmpeg = {
      compressed: 'runtime/win32-x64/ffmpeg.exe.gz',
      compressedSha256: hash(compressed),
      executable: 'ffmpeg.exe',
      executableSha256: hash(content),
    }
    await writeFile(join(packageDir, ffmpeg.compressed), compressed)
    const lock = { schemaVersion: 1, platform: 'win32-x64', assets: { ffmpeg } }
    await writeFile(join(packageDir, 'runtime.provenance.json'), JSON.stringify(lock))
    const cache = join(root, 'cache')
    const provider = new PackagedRuntimeProvider(packageDir, resolveConfig({}), 'win32', {
      LOCALAPPDATA: cache,
      DSH_RECORDER_GIFSKI: 'C:\\old-gifski.exe',
    })
    const paths = await provider.resolve()
    expect(paths.ffmpeg).toContain(ffmpeg.compressedSha256)
    expect(await readFile(paths.ffmpeg, 'utf8')).toBe('fake-ffmpeg')
    expect(paths).toEqual({ ffmpeg: expect.stringContaining(ffmpeg.compressedSha256) })
    expect(Object.keys(paths)).toEqual(['ffmpeg'])
    const again = await provider.resolve()
    expect(again).toEqual(paths)
    expect(() => resolveConfig({ gifskiPath: 'old-gifski.exe' })).toThrow(
      /gifskiPath is no longer supported/,
    )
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
      JSON.stringify({ schemaVersion: 1, platform: 'win32-x64', assets: { ffmpeg: entry } }),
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
    encoder: { code: number | null; stdout?: string; stderr?: string } = {
      code: 0,
      stdout: 'Encoder libx264 [libx264 H.264 / AVC / MPEG-4 AVC]',
    },
    muxer: { code: number | null; stdout?: string; stderr?: string } = {
      code: 0,
      stdout: 'Muxer mp4 [MP4 (MPEG-4 Part 14)]',
    },
  ): ProcessRunner => ({
    spawn() {
      throw new Error('qualification must not spawn a long-lived process')
    },
    async run(_file, args) {
      const selected = args.includes('filter=gfxcapture')
        ? ffmpeg
        : args.includes('encoder=libx264')
          ? encoder
          : args.includes('muxer=mp4')
            ? muxer
            : { code: 1, stdout: '', stderr: 'unexpected qualification command' }
      return {
        code: selected.code,
        signal: null,
        stderr: selected.stderr ?? '',
        stdout: selected.stdout ?? '',
        timedOut: false,
      }
    },
  })

  const okFfmpeg = { code: 0, stdout: 'Filter gfxcapture\n  Capture graphics/screen content' }

  it('accepts FFmpeg with gfxcapture, libx264 and the MP4 muxer', async () => {
    await expect(
      qualifyRuntime({ ffmpeg: 'ffmpeg.exe' }, runner(okFfmpeg)),
    ).resolves.toBeUndefined()
  })

  it('rejects missing gfxcapture, libx264 or MP4 muxer and blocked executables', async () => {
    await expect(
      qualifyRuntime(
        { ffmpeg: 'ffmpeg.exe' },
        runner({ code: 0, stdout: 'Capture graphics/screen content' }),
      ),
    ).rejects.toThrow(/does not provide the required gfxcapture/)
    await expect(
      qualifyRuntime(
        { ffmpeg: 'ffmpeg.exe' },
        runner(okFfmpeg, { code: 0, stdout: 'Encoder libx265' }),
      ),
    ).rejects.toThrow(/does not provide the required libx264/)
    await expect(
      qualifyRuntime(
        { ffmpeg: 'ffmpeg.exe' },
        runner(okFfmpeg, undefined, { code: 0, stdout: 'Muxer matroska' }),
      ),
    ).rejects.toThrow(/does not provide the required MP4 muxer/)
    const blocked: ProcessRunner = {
      spawn() {
        throw new Error('not spawned')
      },
      async run() {
        throw new Error('EACCES: access denied')
      },
    }
    await expect(qualifyRuntime({ ffmpeg: 'ffmpeg.exe' }, blocked)).rejects.toThrow(
      /could not start/,
    )
  })
})
