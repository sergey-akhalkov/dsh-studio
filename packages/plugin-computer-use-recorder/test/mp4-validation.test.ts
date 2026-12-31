import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { EncodeRequest } from '../src/host/contracts.js'
import {
  DecoderDiagnosticScanner,
  evaluateDecodeResult,
  NativeEncoder,
  parseMp4,
} from '../src/host/media.js'
import { makeMp4 } from './mp4-fixture.js'

function withGarbageMdat(base: Buffer): Buffer {
  const garbage = Buffer.from('not-a-valid-avc-stream')
  const header = Buffer.alloc(8)
  header.writeUInt32BE(8 + garbage.length, 0)
  header.write('mdat', 4, 4, 'ascii')
  return Buffer.concat([base, header, garbage])
}

function request(outputPath: string): EncodeRequest {
  return {
    ffmpeg: 'ffmpeg.exe',
    stagePath: 'stage.mkv',
    outputPath,
    sourceWidth: 640,
    sourceHeight: 360,
    expectedDurationMs: 80,
    trimStartMs: 0,
    frameRate: 25,
    maxOutputBytes: 20_000_000,
    outputWidth: 640,
    outputHeight: 360,
    maxAttempts: 1,
    deadlineMs: 10_000,
  }
}

describe('MP4 structural validation', () => {
  it('accepts a complete H.264 MP4 with expected dimensions and duration', () => {
    const parsed = parseMp4(makeMp4({ width: 640, height: 360, durationMs: 80 }))
    expect(parsed).toMatchObject({
      complete: true,
      majorBrand: 'isom',
      videoCodec: 'avc1',
      width: 640,
      height: 360,
      durationMs: 80,
      hasAudio: false,
      videoTracks: 1,
      audioTracks: 0,
    })
  })

  it('rejects missing moov, truncated moov and truncated mdat boxes', () => {
    expect(() => parseMp4(makeMp4({ omitFtyp: true }))).toThrow(/ftyp/)
    expect(() => parseMp4(makeMp4({ omitMoov: true }))).toThrow(/moov|exactly one video track/)
    expect(() => parseMp4(makeMp4({ truncateMoov: true }))).toThrow(/truncated/)
    const mdatHeader = Buffer.alloc(8)
    mdatHeader.writeUInt32BE(100, 0)
    mdatHeader.write('mdat', 4, 4, 'ascii')
    expect(() => parseMp4(Buffer.concat([makeMp4(), mdatHeader, Buffer.from('short')]))).toThrow(
      /truncated/,
    )
  })

  it('reports wrong codec and audio tracks for admission rejection', () => {
    expect(parseMp4(makeMp4({ codec: 'hvc1' })).videoCodec).toBe('hvc1')
    expect(parseMp4(makeMp4({ codec: 'av01' })).videoCodec).toBe('av01')
    expect(parseMp4(makeMp4({ withAudio: true }))).toMatchObject({
      hasAudio: true,
      audioTracks: 1,
    })
  })

  it('keeps structurally valid MP4 with garbage H.264 payload structurally complete', () => {
    const parsed = parseMp4(withGarbageMdat(makeMp4({ width: 640, height: 360, durationMs: 80 })))
    expect(parsed).toMatchObject({ complete: true, videoCodec: 'avc1' })
  })
})

describe('MP4 decoder admission', () => {
  it('rejects a structurally valid MP4 whose H.264 payload does not decode without saving it', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'recorder-corrupt-'))
    const output = join(directory, 'corrupt.mp4')
    const corrupt = withGarbageMdat(makeMp4({ width: 640, height: 360, durationMs: 80 }))
    const pipeline = async (args: string[]) => {
      await writeFile(args[args.length - 1] ?? output, corrupt)
      return { code: 0, stderr: '' }
    }
    const decode = async () => {
      throw new Error('Invalid NAL unit / corrupt payload')
    }
    await expect(new NativeEncoder(pipeline, decode).encode(request(output))).rejects.toMatchObject(
      {
        code: 'size_budget_unreachable',
      },
    )
    await expect(readFile(output)).rejects.toThrow()
  })

  it('rejects zero or too-few decoded frames', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'recorder-frames-'))
    const output = join(directory, 'frames.mp4')
    let call = 0
    const pipeline = async (args: string[]) => {
      call += 1
      await writeFile(
        args[args.length - 1] ?? output,
        makeMp4({ width: 640, height: 360, durationMs: 80 }),
      )
      return { code: 0, stderr: '' }
    }
    const decode = async () => ({
      codec: 'h264',
      pixFmt: 'yuv420p',
      width: 640,
      height: 360,
      fps: 25,
      durationMs: 80,
      frames: 0,
      hasAudio: false,
    })
    await expect(new NativeEncoder(pipeline, decode).encode(request(output))).rejects.toMatchObject(
      {
        code: 'size_budget_unreachable',
      },
    )
    expect(call).toBe(1)
    await expect(readFile(output)).rejects.toThrow()
  })

  it('rejects decoder diagnostics even when the process exits successfully', () => {
    const expected = { width: 640, height: 360, fps: 25, durationMs: 80 }
    const validStderr =
      'Duration: 00:00:00.08, start: 0.000000\nStream #0:0: Video: h264 (High), yuv420p(tv), 640x360, 25 fps'
    expect(() =>
      evaluateDecodeResult(
        { code: 0, stderr: validStderr, stdout: 'frame=2\n', diagnostic: true },
        expected,
      ),
    ).toThrow(/corrupt or invalid/)
    expect(() =>
      evaluateDecodeResult(
        { code: 0, stderr: `${validStderr}\n[av1] invalid NAL unit`, stdout: 'frame=2\n' },
        expected,
      ),
    ).toThrow(/corrupt or invalid/)
    expect(
      evaluateDecodeResult({ code: 0, stderr: validStderr, stdout: 'frame=2\n' }, expected),
    ).toMatchObject({ codec: 'h264', pixFmt: 'yuv420p', frames: 2 })
  })

  it('scans every byte of a long streamed stderr chunk before trimming its diagnostic window', () => {
    const scanner = new DecoderDiagnosticScanner()
    scanner.push(`${'x'.repeat(2000)} Error while decoding ${'y'.repeat(2000)}`)
    expect(scanner.found).toBe(true)
    const clean = new DecoderDiagnosticScanner()
    clean.push('x'.repeat(2000))
    expect(clean.found).toBe(false)
  })
})
