import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { EncodeRequest } from '../src/host/contracts.js'
import {
  buildMp4Args,
  type CandidatePipeline,
  candidateLadder,
  type DecodeValidator,
  NativeEncoder,
} from '../src/host/media.js'
import { makeMp4 } from './mp4-fixture.js'

function request(outputPath: string, overrides: Partial<EncodeRequest> = {}): EncodeRequest {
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
    maxAttempts: 18,
    deadlineMs: 10_000,
    ...overrides,
  }
}

function sizedMp4(target: number, width: number, height: number, durationMs: number): Buffer {
  const base = makeMp4({ width, height, durationMs })
  if (target === base.length) return base
  if (target < base.length + 8) return base
  const padding = Buffer.alloc(target - base.length - 8)
  const header = Buffer.alloc(8)
  header.writeUInt32BE(target - base.length, 0)
  header.write('free', 4, 4, 'ascii')
  return Buffer.concat([base, header, padding])
}

function arg(args: string[], name: string): string {
  return args[args.indexOf(name) + 1] ?? ''
}

function pipeline(
  write: (width: number, height: number, crf: number, attempt: number) => Buffer | null,
): {
  run: CandidatePipeline
  attempts: number
} {
  const result = {
    attempts: 0,
    run: (async (ffmpegArgs: string[]) => {
      const attempt = result.attempts
      result.attempts += 1
      const scale = arg(ffmpegArgs, '-vf').match(/scale=(\d+):(\d+)/u)
      const width = Number(scale?.[1] ?? 0)
      const height = Number(scale?.[2] ?? 0)
      const crf = Number(arg(ffmpegArgs, '-crf'))
      const output = ffmpegArgs[ffmpegArgs.length - 1] ?? ''
      const file = write(width, height, crf, attempt)
      if (file !== null) {
        const { writeFile } = await import('node:fs/promises')
        await writeFile(output, file)
      }
      return { code: 0, stderr: '' }
    }) as CandidatePipeline,
  }
  return result
}

function validator(expected: {
  width: number
  height: number
  fps: number
  durationMs: number
}): DecodeValidator {
  return async () => ({
    codec: 'h264',
    pixFmt: 'yuv420p',
    width: expected.width,
    height: expected.height,
    fps: expected.fps,
    durationMs: expected.durationMs,
    frames: Math.max(1, Math.round((expected.durationMs / 1000) * expected.fps)),
    hasAudio: false,
  })
}

describe('MP4 encoder command construction and candidate ladder', () => {
  it('builds an explicit High-profile H.264 MP4 command with color tags, square pixels and no audio', () => {
    const args = buildMp4Args('stage.mkv', 'out.mp4', 640, 360, 18, 25, 160)
    expect(args).toEqual(
      expect.arrayContaining(['-c:v', 'libx264', '-preset', 'slow', '-crf', '18']),
    )
    expect(args).toEqual(expect.arrayContaining(['-profile:v', 'high', '-pix_fmt', 'yuv420p']))
    expect(args).toEqual(
      expect.arrayContaining([
        '-color_primaries',
        'bt709',
        '-color_trc',
        'iec61966-2-1',
        '-colorspace',
        'bt709',
        '-color_range',
        'tv',
      ]),
    )
    expect(args).toEqual(expect.arrayContaining(['-an', '-movflags', '+faststart', '-r', '25']))
    expect(args[args.indexOf('-vf') + 1]).toBe(
      'fps=25,scale=640:360:flags=lanczos,format=yuv420p,setsar=1',
    )
    expect(args[args.indexOf('-ss') + 1]).toBe('0.160')
    expect(args).not.toContain('gifski')
    expect(args[args.length - 1]).toBe('out.mp4')
  })

  it('tries CRF 18, 20 and 22 at full size before any smaller dimension', () => {
    const ladder = candidateLadder(720, 576, 18)
    expect(ladder.slice(0, 4)).toEqual([
      { width: 720, height: 576, crf: 18 },
      { width: 720, height: 576, crf: 20 },
      { width: 720, height: 576, crf: 22 },
      { width: 612, height: 490, crf: 18 },
    ])
    expect(ladder).toHaveLength(18)
    expect(ladder.some((candidate) => candidate.width === 240 && candidate.height === 192)).toBe(
      true,
    )
    for (const candidate of ladder) {
      expect(candidate.width % 2).toBe(0)
      expect(candidate.height % 2).toBe(0)
      expect([18, 20, 22]).toContain(candidate.crf)
    }
  })
})

describe('NativeEncoder MP4 admission', () => {
  it('accepts exactly 20,000,000 bytes and rejects 20,000,001 before the next candidate', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'recorder-media-'))
    const exact = join(directory, 'exact.mp4')
    const exactPipeline = pipeline((width, height, _crf) => sizedMp4(20_000_000, width, height, 80))
    const expected = { width: 640, height: 360, fps: 25, durationMs: 80 }
    const exactResult = await new NativeEncoder(exactPipeline.run, validator(expected)).encode(
      request(exact),
    )
    expect(exactResult.bytes).toBe(20_000_000)
    expect(exactResult.frames).toBe(2)
    expect(exactPipeline.attempts).toBe(1)
    expect((await readFile(exact)).length).toBe(20_000_000)

    const over = join(directory, 'over.mp4')
    const overPipeline = pipeline((width, height, _crf, attempt) =>
      attempt === 0
        ? sizedMp4(20_000_001, width, height, 80)
        : makeMp4({ width, height, durationMs: 80 }),
    )
    const overResult = await new NativeEncoder(overPipeline.run, validator(expected)).encode(
      request(over, { maxAttempts: 2 }),
    )
    expect(overPipeline.attempts).toBe(2)
    expect(overResult.attempts[0]).toMatchObject({ crf: 18, bytes: 20_000_001, accepted: false })
    expect(overResult.attempts[1]).toMatchObject({ crf: 20, accepted: true })
    expect(overResult.bytes).toBeLessThanOrEqual(20_000_000)
  })

  it('rejects wrong codec, audio, wrong duration, truncation and corrupted decode without publishing', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'recorder-invalid-'))
    const expected = { width: 640, height: 360, fps: 25, durationMs: 80 }
    const cases: Array<{ name: string; file: (width: number, height: number) => Buffer }> = [
      {
        name: 'codec',
        file: (width, height) => makeMp4({ width, height, durationMs: 80, codec: 'hvc1' }),
      },
      {
        name: 'audio',
        file: (width, height) => makeMp4({ width, height, durationMs: 80, withAudio: true }),
      },
      { name: 'duration', file: (width, height) => makeMp4({ width, height, durationMs: 400 }) },
      {
        name: 'truncated',
        file: (width, height) => makeMp4({ width, height, durationMs: 80, truncateMoov: true }),
      },
    ]
    for (const item of cases) {
      const output = join(directory, `${item.name}.mp4`)
      const run = pipeline((width, height) => item.file(width, height))
      await expect(
        new NativeEncoder(run.run, validator(expected)).encode(request(output, { maxAttempts: 1 })),
      ).rejects.toMatchObject({ code: 'size_budget_unreachable' })
      await expect(readFile(output)).rejects.toThrow()
    }

    const corrupted = join(directory, 'corrupted.mp4')
    const corruptPipeline = pipeline((width, height) => makeMp4({ width, height, durationMs: 80 }))
    const corruptValidator: DecodeValidator = async () => {
      throw new Error('corrupt H.264 payload')
    }
    await expect(
      new NativeEncoder(corruptPipeline.run, corruptValidator).encode(
        request(corrupted, { maxAttempts: 1 }),
      ),
    ).rejects.toMatchObject({ code: 'size_budget_unreachable' })
    await expect(readFile(corrupted)).rejects.toThrow()
  })

  it('rejects a decode whose streams or frame count do not match and falls through to the next candidate', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'recorder-decode-shape-'))
    const output = join(directory, 'shape.mp4')
    const run = pipeline((width, height) => makeMp4({ width, height, durationMs: 80 }))
    let calls = 0
    const badFrames: DecodeValidator = async (_ffmpeg, _path, expected) => {
      calls += 1
      return {
        codec: 'h264',
        pixFmt: 'yuv420p',
        width: expected.width,
        height: expected.height,
        fps: expected.fps,
        durationMs: expected.durationMs,
        frames: calls === 1 ? 0 : 2,
        hasAudio: false,
      }
    }
    const result = await new NativeEncoder(run.run, badFrames).encode(
      request(output, { maxAttempts: 2 }),
    )
    expect(calls).toBe(2)
    expect(result.attempts[0]).toMatchObject({ crf: 18, accepted: false })
    expect(result.attempts[1]).toMatchObject({ crf: 20, accepted: true })
  })

  it('stops the active candidate on abort and never starts another attempt', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'recorder-cancel-'))
    const output = join(directory, 'cancel.mp4')
    const expected = { width: 640, height: 360, fps: 25, durationMs: 80 }
    const controller = new AbortController()
    let calls = 0
    let settled = false
    let received: AbortSignal | undefined
    let started: (() => void) | undefined
    const startedSignal = new Promise<void>((resolve) => {
      started = resolve
    })
    const run: CandidatePipeline = async (_args, _timeout, signal) => {
      calls += 1
      received = signal
      started?.()
      await new Promise<void>((resolve) => {
        if (signal?.aborted) resolve()
        else signal?.addEventListener('abort', () => resolve(), { once: true })
      })
      settled = true
      return { code: null, stderr: 'aborted' }
    }
    const pending = new NativeEncoder(run, validator(expected)).encode(
      request(output, { maxAttempts: 4, signal: controller.signal }),
    )
    await startedSignal
    controller.abort()
    await expect(pending).rejects.toMatchObject({ code: 'encoding_cancelled' })
    expect(settled).toBe(true)
    expect(calls).toBe(1)
    expect(received).toBe(controller.signal)
    await expect(readFile(output)).rejects.toThrow()
  })

  it('passes the abort signal to decode validation and stops before another candidate', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'recorder-cancel-decode-'))
    const output = join(directory, 'cancel.mp4')
    const controller = new AbortController()
    let calls = 0
    let decodeStarted = false
    let decodeSettled = false
    const run = pipeline((width, height) => {
      calls += 1
      return makeMp4({ width, height, durationMs: 80 })
    })
    const bad: DecodeValidator = async (_ffmpeg, _path, _expected, _timeout, signal) => {
      decodeStarted = true
      await new Promise<void>((resolve) => {
        if (signal?.aborted) resolve()
        else signal?.addEventListener('abort', () => resolve(), { once: true })
      })
      decodeSettled = true
      throw new Error('decode cancelled')
    }
    const pending = new NativeEncoder(run.run, bad).encode(
      request(output, { maxAttempts: 4, signal: controller.signal }),
    )
    for (let attempt = 0; attempt < 100 && !decodeStarted; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    expect(decodeStarted).toBe(true)
    controller.abort()
    await expect(pending).rejects.toMatchObject({ code: 'encoding_cancelled' })
    expect(decodeSettled).toBe(true)
    expect(calls).toBe(1)
    await expect(readFile(output)).rejects.toThrow()
  })
})
