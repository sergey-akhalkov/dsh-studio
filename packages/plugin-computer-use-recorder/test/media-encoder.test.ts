import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { EncodeRequest } from '../src/host/contracts.js'
import { type CandidatePipeline, NativeEncoder } from '../src/host/media.js'

function gifBytes(frames: number, delayCs: number, width: number, height: number): Buffer {
  const parts: Buffer[] = [Buffer.from('GIF89a', 'ascii')]
  const lsd = Buffer.alloc(7)
  lsd.writeUInt16LE(width, 0)
  lsd.writeUInt16LE(height, 2)
  lsd[4] = 0x80
  parts.push(lsd, Buffer.from([0, 0, 0, 255, 255, 255]))
  for (let i = 0; i < frames; i += 1) {
    const gce = Buffer.alloc(8)
    gce[0] = 0x21
    gce[1] = 0xf9
    gce[2] = 4
    gce.writeUInt16LE(delayCs, 4)
    parts.push(gce)
    const image = Buffer.alloc(15)
    image[0] = 0x2c
    image.writeUInt16LE(width, 5)
    image.writeUInt16LE(height, 7)
    image[10] = 2
    image[11] = 2
    image[12] = 0x44
    image[13] = 0x01
    image[14] = 0
    parts.push(image)
  }
  parts.push(Buffer.from([0x3b]))
  return Buffer.concat(parts)
}

function sizedGif(
  target: number,
  frames: number,
  delayCs: number,
  width: number,
  height: number,
): Buffer {
  const base = gifBytes(frames, delayCs, width, height)
  const body = base.subarray(0, base.length - 1)
  const budget = target - body.length - 4
  if (budget < 2) return base
  const comment: Buffer[] = [Buffer.from([0x21, 0xfe])]
  const blocks = Math.max(1, Math.ceil(budget / 256))
  let left = budget - blocks
  for (let index = 0; index < blocks; index += 1) {
    const remainingBlocks = blocks - index
    const size = Math.min(255, left - (remainingBlocks - 1))
    comment.push(Buffer.from([size]), Buffer.alloc(size))
    left -= size
  }
  comment.push(Buffer.from([0, 0x3b]))
  return Buffer.concat([body, ...comment])
}

function loopedGif(width: number, height: number): Buffer {
  const base = gifBytes(2, 4, width, height)
  const loop = Buffer.from([
    0x21, 0xff, 11, 0x4e, 0x45, 0x54, 0x53, 0x43, 0x41, 0x50, 0x45, 0x32, 0x2e, 0x30, 3, 1, 0, 0, 0,
  ])
  return Buffer.concat([base.subarray(0, base.length - 1), loop, Buffer.from([0x3b])])
}

function request(outputPath: string, overrides: Partial<EncodeRequest> = {}): EncodeRequest {
  return {
    ffmpeg: 'ffmpeg.exe',
    gifski: 'gifski.exe',
    stagePath: 'stage.mkv',
    outputPath,
    sourceWidth: 2,
    sourceHeight: 2,
    expectedDurationMs: 80,
    trimStartMs: 0,
    frameRate: 25,
    maxOutputBytes: 20_000_000,
    outputWidth: 2,
    outputHeight: 2,
    maxAttempts: 18,
    deadlineMs: 10_000,
    ...overrides,
  }
}

function arg(args: string[], name: string): string {
  return args[args.indexOf(name) + 1] ?? ''
}

function pipeline(write: (width: number, height: number, attempt: number) => Buffer | null): {
  run: CandidatePipeline
  attempts: number
} {
  const result = {
    attempts: 0,
    run: (async (_ffmpegArgs: string[], gifskiArgs: string[]) => {
      const attempt = result.attempts
      result.attempts += 1
      const width = Number(arg(gifskiArgs, '--width'))
      const height = Number(arg(gifskiArgs, '--height'))
      const output = arg(gifskiArgs, '-o')
      const gif = write(width, height, attempt)
      if (gif !== null) {
        const { writeFile } = await import('node:fs/promises')
        await writeFile(output, gif)
      }
      return { code: 0, stderr: '' }
    }) as CandidatePipeline,
  }
  return result
}

describe('NativeEncoder candidate validation', () => {
  it('accepts a complete candidate at exactly 20,000,000 bytes and rejects 20,000,001 bytes', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'recorder-media-'))
    const exact = join(directory, 'exact.gif')
    const exactPipeline = pipeline((width, height) => sizedGif(20_000_000, 2, 4, width, height))
    const exactResult = await new NativeEncoder(exactPipeline.run).encode(request(exact))
    expect(exactResult.bytes).toBe(20_000_000)
    expect(exactPipeline.attempts).toBe(1)
    expect((await readFile(exact)).length).toBe(20_000_000)

    const over = join(directory, 'over.gif')
    const overPipeline = pipeline((width, height, attempt) =>
      attempt === 0
        ? sizedGif(20_000_001, 2, 4, width, height)
        : sizedGif(200, 2, 4, width, height),
    )
    const overResult = await new NativeEncoder(overPipeline.run).encode(
      request(over, { maxAttempts: 2 }),
    )
    expect(overPipeline.attempts).toBe(2)
    expect(overResult.attempts[0]).toMatchObject({ bytes: 20_000_001, accepted: false })
    expect(overResult.attempts[1]?.accepted).toBe(true)
    expect(overResult.bytes).toBeLessThanOrEqual(20_000_000)
  })

  it('accepts a coalesced static GIF whose one image spans the full duration', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'recorder-static-'))
    const output = join(directory, 'static.gif')
    const run = pipeline((width, height) => gifBytes(1, 200, width, height))
    const result = await new NativeEncoder(run.run).encode(
      request(output, { expectedDurationMs: 2000, maxAttempts: 1 }),
    )
    expect(result.imageBlocks).toBe(1)
    expect(result.durationMs).toBe(2000)
  })

  it('rejects wrong duration, infinite looping, truncation and no-fit without publishing', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'recorder-invalid-'))
    const wrongDuration = pipeline((width, height) => gifBytes(2, 4, width, height))
    await expect(
      new NativeEncoder(wrongDuration.run).encode(
        request(join(directory, 'duration.gif'), { expectedDurationMs: 2000, maxAttempts: 1 }),
      ),
    ).rejects.toMatchObject({ code: 'size_budget_unreachable' })

    const looping = pipeline((width, height) => loopedGif(width, height))
    await expect(
      new NativeEncoder(looping.run).encode(
        request(join(directory, 'loop.gif'), { maxAttempts: 1 }),
      ),
    ).rejects.toMatchObject({ code: 'size_budget_unreachable' })

    const truncated = pipeline((width, height) => gifBytes(2, 4, width, height).subarray(0, -1))
    await expect(
      new NativeEncoder(truncated.run).encode(
        request(join(directory, 'truncated.gif'), { maxAttempts: 1 }),
      ),
    ).rejects.toMatchObject({ code: 'size_budget_unreachable' })

    const oversized = pipeline((width, height) => sizedGif(1001, 2, 4, width, height))
    const noFitPath = join(directory, 'no-fit.gif')
    await expect(
      new NativeEncoder(oversized.run).encode(
        request(noFitPath, { maxOutputBytes: 1000, maxAttempts: 1 }),
      ),
    ).rejects.toMatchObject({ code: 'size_budget_unreachable' })
    await expect(readFile(noFitPath)).rejects.toThrow()
  })
})
