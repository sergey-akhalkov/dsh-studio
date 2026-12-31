import { spawn } from 'node:child_process'
import { readFile, stat, unlink } from 'node:fs/promises'
import {
  type AdaptationAttempt,
  CRF_CANDIDATES,
  type EncodeRequest,
  type EncodeResult,
  type Encoder,
  type EncoderCandidate,
  frameDurationMs,
  OUTPUT_FPS,
  type PreviewRect,
  type RecordingConfig,
} from './contracts.js'
import { RecorderError } from './errors.js'

function even(value: number): number {
  return Math.max(2, Math.round(value / 2) * 2)
}

export function candidateLadder(
  outputWidth: number,
  outputHeight: number,
  maxAttempts: number,
): EncoderCandidate[] {
  const baseWidth = even(outputWidth)
  const baseHeight = even(outputHeight)
  if (baseWidth < 2 || baseHeight < 2) return []
  const multipliers = [1, 0.85, 0.7, 0.55, 0.4]
  const sizes = multipliers.map((value) => ({
    width: even(baseWidth * value),
    height: even(baseHeight * value),
  }))
  const floorScale = 240 / Math.max(baseWidth, baseHeight)
  sizes.push({
    width: even(baseWidth * floorScale),
    height: even(baseHeight * floorScale),
  })
  const seen = new Set<string>()
  const candidates: EncoderCandidate[] = []
  for (const { width, height } of sizes) {
    if (width < 2 || height < 2 || width > baseWidth || height > baseHeight) continue
    const key = `${width}x${height}`
    if (seen.has(key)) continue
    seen.add(key)
    for (const crf of CRF_CANDIDATES) {
      candidates.push({ width, height, crf })
      if (candidates.length >= maxAttempts) return candidates
    }
  }
  return candidates
}

function cropNumbers(crop: PreviewRect): PreviewRect {
  return {
    x: Math.max(0, Math.round(crop.x)),
    y: Math.max(0, Math.round(crop.y)),
    width: Math.max(2, Math.floor(crop.width)),
    height: Math.max(2, Math.floor(crop.height)),
  }
}

export function buildCaptureArgs(
  hwnd: string,
  cropInput: PreviewRect,
  stagePath: string,
  config: RecordingConfig,
  maxDurationSeconds: number | undefined = config.maxDurationSeconds,
): string[] {
  const crop = cropNumbers(cropInput)
  const graph = [
    // The client-area rectangle excludes window decorations (capture_border=0).
    // The visible capture frame is retained explicitly; no borderless-capture request is made.
    `gfxcapture=hwnd=${hwnd}:max_framerate=${config.frameRate}:capture_cursor=0:capture_border=0:display_border=1:dup_frames=1`,
    'hwdownload',
    'format=bgra',
    `fps=${config.frameRate}`,
    `crop=${crop.width}:${crop.height}:${crop.x}:${crop.y}`,
    'format=yuv444p',
  ].join(',')
  return [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-progress',
    'pipe:1',
    '-nostats',
    '-filter_complex',
    graph,
    '-an',
    ...(maxDurationSeconds === undefined ? [] : ['-t', String(maxDurationSeconds)]),
    '-c:v',
    'ffv1',
    '-level',
    '3',
    '-g',
    '1',
    '-pix_fmt',
    'yuv444p',
    '-f',
    'matroska',
    stagePath,
  ]
}

export function buildMp4Args(
  stagePath: string,
  outputPath: string,
  width: number,
  height: number,
  crf: number,
  fps: number = OUTPUT_FPS,
  trimStartMs = 0,
): string[] {
  return [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    ...(trimStartMs > 0 ? ['-ss', (trimStartMs / 1000).toFixed(3)] : []),
    '-i',
    stagePath,
    '-vf',
    `fps=${fps},scale=${width}:${height}:flags=lanczos,format=yuv420p,setsar=1`,
    '-c:v',
    'libx264',
    '-preset',
    'slow',
    '-crf',
    String(crf),
    '-profile:v',
    'high',
    '-pix_fmt',
    'yuv420p',
    '-color_primaries',
    'bt709',
    '-color_trc',
    'iec61966-2-1',
    '-colorspace',
    'bt709',
    '-color_range',
    'tv',
    '-an',
    '-movflags',
    '+faststart',
    '-r',
    String(fps),
    outputPath,
  ]
}

export interface StageInspection {
  durationMs?: number
  trimStartMs: number
  allBlack: boolean
}

export function parseBlackIntervals(stderr: string): Array<{ startMs: number; endMs: number }> {
  const intervals: Array<{ startMs: number; endMs: number }> = []
  const pattern = /black_start:\s*([\d.]+)\s+black_end:\s*([\d.]+)/gu
  for (const match of stderr.matchAll(pattern)) {
    intervals.push({ startMs: Number(match[1]) * 1000, endMs: Number(match[2]) * 1000 })
  }
  return intervals
}

export async function inspectStage(
  runner: {
    run(
      file: string,
      args: string[],
      options?: { timeoutMs?: number; signal?: AbortSignal },
    ): Promise<{ stderr: string }>
  },
  ffmpeg: string,
  stagePath: string,
  fps: number = OUTPUT_FPS,
  signal?: AbortSignal,
): Promise<StageInspection> {
  const frameMs = frameDurationMs(fps)
  if (signal?.aborted) return { trimStartMs: 0, allBlack: false }
  let stderr: string
  try {
    const result = await runner.run(
      ffmpeg,
      [
        '-hide_banner',
        '-i',
        stagePath,
        '-vf',
        'blackdetect=d=0.04:pix_th=0.10',
        '-an',
        '-f',
        'null',
        '-',
      ],
      { timeoutMs: 30_000, signal },
    )
    stderr = result.stderr
  } catch {
    return { trimStartMs: 0, allBlack: false }
  }
  if (signal?.aborted) return { trimStartMs: 0, allBlack: false }
  const durationMs = parseFfmpegDurationMs(stderr)
  const leading = parseBlackIntervals(stderr).find((item) => item.startMs <= 20)
  if (!leading || leading.endMs <= 0) return { durationMs, trimStartMs: 0, allBlack: false }
  if (durationMs !== undefined && leading.endMs >= durationMs - frameMs) {
    return { durationMs, trimStartMs: 0, allBlack: true }
  }
  const trimStartMs = Math.max(frameMs, Math.round(leading.endMs / frameMs) * frameMs)
  if (durationMs !== undefined && trimStartMs >= durationMs) {
    return { durationMs, trimStartMs: 0, allBlack: true }
  }
  return { durationMs, trimStartMs, allBlack: false }
}

export function parseFfmpegDurationMs(stderr: string): number | undefined {
  const match = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/u.exec(stderr)
  if (!match) return undefined
  const ms = Math.round((Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3])) * 1000)
  return Number.isFinite(ms) && ms > 0 ? ms : undefined
}

export async function probeStageDurationMs(
  runner: {
    run(file: string, args: string[], options?: { timeoutMs?: number }): Promise<{ stderr: string }>
  },
  ffmpeg: string,
  stagePath: string,
): Promise<number | undefined> {
  try {
    const result = await runner.run(
      ffmpeg,
      ['-hide_banner', '-i', stagePath, '-map', '0:v:0', '-c', 'copy', '-f', 'null', '-'],
      { timeoutMs: 10_000 },
    )
    return parseFfmpegDurationMs(result.stderr)
  } catch {
    return undefined
  }
}

export interface ParsedMp4 {
  complete: boolean
  majorBrand: string
  videoCodec: string | null
  width: number
  height: number
  durationMs: number
  hasAudio: boolean
  videoTracks: number
  audioTracks: number
}

interface Mp4Track {
  handler?: string
  codec?: string
  width: number
  height: number
  timescale?: number
  duration?: number
}

function mp4Error(message: string): never {
  throw new RecorderError('invalid_mp4', message)
}

/** Minimal complete ISO BMFF walker used to reject truncated or wrong-shape MP4 files without ffprobe. */
export function parseMp4(buffer: Buffer): ParsedMp4 {
  if (buffer.length < 16) mp4Error('MP4 is shorter than its header.')
  const tracks: Mp4Track[] = []
  const containers = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl'])
  let majorBrand = ''
  let movieDurationMs = 0
  let hasMoov = false
  let hasFtyp = false
  const walk = (start: number, end: number, track?: Mp4Track): void => {
    let offset = start
    while (offset < end) {
      if (end - offset < 8) mp4Error('MP4 box header is truncated.')
      let size = buffer.readUInt32BE(offset)
      const type = buffer.subarray(offset + 4, offset + 8).toString('ascii')
      let header = 8
      if (size === 1) {
        if (end - offset < 16) mp4Error(`MP4 box ${type} header is truncated.`)
        const big = buffer.readBigUInt64BE(offset + 8)
        if (big > BigInt(Number.MAX_SAFE_INTEGER)) mp4Error(`MP4 box ${type} is too large.`)
        size = Number(big)
        header = 16
      } else if (size === 0) {
        size = end - offset
      }
      if (size < header || offset + size > end) mp4Error(`MP4 box ${type} is truncated.`)
      const p = offset + header
      const boxEnd = offset + size
      if (type === 'ftyp') {
        if (boxEnd - p < 8) mp4Error('MP4 ftyp box is truncated.')
        hasFtyp = true
        majorBrand = buffer.subarray(p, p + 4).toString('ascii')
      } else if (type === 'moov') {
        hasMoov = true
        walk(p, boxEnd)
      } else if (type === 'trak') {
        const next: Mp4Track = { width: 0, height: 0 }
        tracks.push(next)
        walk(p, boxEnd, next)
      } else if (type === 'mvhd') {
        if (boxEnd - p < 20) mp4Error('MP4 mvhd box is truncated.')
        const version = buffer[p]!
        let timescale: number
        let duration: number
        if (version === 1) {
          if (boxEnd - p < 32) mp4Error('MP4 mvhd box is truncated.')
          timescale = buffer.readUInt32BE(p + 20)
          const value = buffer.readBigUInt64BE(p + 24)
          if (value > BigInt(Number.MAX_SAFE_INTEGER)) mp4Error('MP4 movie duration is too large.')
          duration = Number(value)
        } else {
          timescale = buffer.readUInt32BE(p + 12)
          duration = buffer.readUInt32BE(p + 16)
        }
        if (timescale > 0 && duration > 0) movieDurationMs = (duration / timescale) * 1000
      } else if (type === 'tkhd' && track) {
        const version = buffer[p]!
        const offsetWidth = version === 1 ? p + 88 : p + 76
        const minimum = version === 1 ? 96 : 84
        if (boxEnd - p < minimum) mp4Error('MP4 tkhd box is truncated.')
        track.width = Math.round(buffer.readUInt32BE(offsetWidth) / 65536)
        track.height = Math.round(buffer.readUInt32BE(offsetWidth + 4) / 65536)
      } else if (type === 'mdhd' && track) {
        if (boxEnd - p < 20) mp4Error('MP4 mdhd box is truncated.')
        const version = buffer[p]!
        if (version === 1) {
          if (boxEnd - p < 32) mp4Error('MP4 mdhd box is truncated.')
          track.timescale = buffer.readUInt32BE(p + 20)
          const value = buffer.readBigUInt64BE(p + 24)
          if (value > BigInt(Number.MAX_SAFE_INTEGER)) mp4Error('MP4 track duration is too large.')
          track.duration = Number(value)
        } else {
          track.timescale = buffer.readUInt32BE(p + 12)
          track.duration = buffer.readUInt32BE(p + 16)
        }
      } else if (type === 'hdlr' && track) {
        if (boxEnd - p < 12) mp4Error('MP4 hdlr box is truncated.')
        track.handler = buffer.subarray(p + 8, p + 12).toString('ascii')
      } else if (type === 'stsd' && track) {
        if (boxEnd - p < 16) mp4Error('MP4 stsd box is truncated.')
        const entries = buffer.readUInt32BE(p + 4)
        if (entries < 1) mp4Error('MP4 stsd has no sample description.')
        const entrySize = buffer.readUInt32BE(p + 8)
        if (entrySize < 8 || p + 8 + entrySize > boxEnd) mp4Error('MP4 stsd entry is truncated.')
        track.codec = buffer.subarray(p + 12, p + 16).toString('ascii')
      } else if (containers.has(type)) {
        walk(p, boxEnd, track)
      }
      offset = boxEnd
    }
  }
  walk(0, buffer.length)
  if (!hasFtyp) mp4Error('MP4 has no ftyp box.')
  if (!hasMoov) mp4Error('MP4 has no moov box.')
  const videoTracks = tracks.filter((track) => track.handler === 'vide')
  const audioTracks = tracks.filter((track) => track.handler === 'soun')
  if (videoTracks.length !== 1) mp4Error('MP4 must contain exactly one video track.')
  const video = videoTracks[0]!
  if (!video.codec || video.width < 2 || video.height < 2)
    mp4Error('MP4 video track is missing codec or dimensions.')
  const trackDurationMs =
    video.timescale !== undefined && video.duration !== undefined && video.timescale > 0
      ? (video.duration / video.timescale) * 1000
      : 0
  return {
    complete: true,
    majorBrand,
    videoCodec: video.codec,
    width: video.width,
    height: video.height,
    durationMs: movieDurationMs > 0 ? movieDurationMs : trackDurationMs,
    hasAudio: audioTracks.length > 0,
    videoTracks: videoTracks.length,
    audioTracks: audioTracks.length,
  }
}

export interface DecodeExpectation {
  width: number
  height: number
  fps: number
  durationMs: number
}

export interface DecodeValidation {
  codec: string
  pixFmt: string
  width: number
  height: number
  fps: number
  durationMs: number
  frames: number
  hasAudio: boolean
}

export type CandidatePipeline = (
  ffmpegArgs: string[],
  timeoutMs: number,
  signal?: AbortSignal,
) => Promise<{ code: number | null; stderr: string; stdout?: string }>

export type DecodeValidator = (
  ffmpeg: string,
  outputPath: string,
  expected: DecodeExpectation,
  timeoutMs: number,
  signal?: AbortSignal,
) => Promise<DecodeValidation>

interface ProcessOutput {
  code: number | null
  stderr: string
  stdout: string
  diagnostic: boolean
}

const DECODER_DIAGNOSTIC =
  /\b(error|corrupt(?:ed|ion)?|invalid(?:\s+\w+)?|truncat(?:ed|ion)?|concealment)\b/iu

/** Scans decoder stderr incrementally, checking every byte of each chunk before trimming the window. */
export class DecoderDiagnosticScanner {
  #window = ''
  #found = false

  push(text: string): void {
    const combined = this.#window + text
    if (!this.#found && DECODER_DIAGNOSTIC.test(combined)) this.#found = true
    this.#window = combined.slice(-512)
  }

  get found(): boolean {
    return this.#found
  }
}

export function runProcess(
  file: string,
  args: string[],
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<ProcessOutput> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve({ code: null, stderr: 'Finalization cancelled.', stdout: '', diagnostic: false })
      return
    }
    const child = spawn(file, args, {
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderrHead = ''
    let stderrTail = ''
    let stderrLength = 0
    const scanner = new DecoderDiagnosticScanner()
    let settled = false
    let stopped = false
    let abortListener: (() => void) | undefined
    const finish = (code: number | null): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (signal !== undefined && abortListener !== undefined) {
        signal.removeEventListener('abort', abortListener)
      }
      const stderr = stderrLength <= 64 * 1024 ? stderrHead : `${stderrHead}\n${stderrTail}`
      resolve({ code, stderr, stdout: stdout.slice(-64 * 1024), diagnostic: scanner.found })
    }
    abortListener = () => {
      stopped = true
      child.kill()
    }
    signal?.addEventListener('abort', abortListener, { once: true })
    const timer = setTimeout(
      () => {
        stopped = true
        child.kill()
      },
      Math.max(1, timeoutMs),
    )
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8')
      stderrLength += text.length
      if (stderrHead.length < 64 * 1024) {
        stderrHead += text.slice(0, 64 * 1024 - stderrHead.length)
      }
      stderrTail = (stderrTail + text).slice(-64 * 1024)
      scanner.push(text)
    })
    child.once('error', (error) => {
      stopped = true
      stderrHead += `\n${error.message}`
    })
    child.once('close', (code) => finish(stopped ? null : code))
  })
}

export function evaluateDecodeResult(
  result: { code: number | null; stderr: string; stdout?: string; diagnostic?: boolean },
  expected: DecodeExpectation,
): DecodeValidation {
  if (result.code !== 0) {
    throw new RecorderError(
      'encoding_failed',
      `Candidate did not decode cleanly: ${result.stderr.trim().slice(-512) || 'ffmpeg failed.'}`,
    )
  }
  if (result.diagnostic === true || DECODER_DIAGNOSTIC.test(result.stderr)) {
    throw new RecorderError(
      'encoding_failed',
      'Candidate decoder reported corrupt or invalid data.',
    )
  }
  const videoLine = result.stderr.split(/\r?\n/u).find((line) => line.includes('Video:'))
  if (videoLine === undefined)
    throw new RecorderError('encoding_failed', 'Candidate has no video stream.')
  const video =
    /Video:\s+([^\s,(]+).*?,\s*([a-z][a-z0-9_]*)(?:\([^)]*\))?,\s*(\d+)x(\d+).*?,\s*([0-9.]+)\s+fps/iu.exec(
      videoLine,
    )
  if (!video)
    throw new RecorderError('encoding_failed', 'Candidate video stream could not be parsed.')
  const durationMs = parseFfmpegDurationMs(result.stderr)
  if (durationMs === undefined)
    throw new RecorderError('encoding_failed', 'Candidate duration could not be measured.')
  const frameMatches = [...(result.stdout ?? '').matchAll(/^frame=(\d+)\s*$/gmu)]
  const frames = Number(frameMatches.at(-1)?.[1] ?? 0)
  const hasAudio = /\bAudio:/u.test(result.stderr)
  const frameMs = frameDurationMs(expected.fps)
  const expectedFrames = Math.max(1, Math.round((expected.durationMs / 1000) * expected.fps))
  const validation: DecodeValidation = {
    codec: video[1]!.toLowerCase(),
    pixFmt: video[2]!.toLowerCase(),
    width: Number(video[3]),
    height: Number(video[4]),
    fps: Number(video[5]),
    durationMs,
    frames,
    hasAudio,
  }
  if (
    validation.codec !== 'h264' ||
    validation.pixFmt !== 'yuv420p' ||
    validation.width !== expected.width ||
    validation.height !== expected.height ||
    Math.abs(validation.fps - expected.fps) > 0.01 ||
    validation.hasAudio ||
    Math.abs(validation.durationMs - expected.durationMs) > frameMs ||
    Math.abs(validation.frames - expectedFrames) > 1
  ) {
    throw new RecorderError(
      'encoding_failed',
      'Candidate stream properties or timing do not match.',
    )
  }
  return validation
}

export async function decodeMp4(
  ffmpeg: string,
  outputPath: string,
  expected: DecodeExpectation,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<DecodeValidation> {
  const result = await runProcess(
    ffmpeg,
    [
      '-hide_banner',
      '-nostats',
      '-progress',
      'pipe:1',
      '-xerror',
      '-err_detect',
      'explode',
      '-i',
      outputPath,
      '-map',
      '0:v:0',
      '-f',
      'null',
      '-',
    ],
    timeoutMs,
    signal,
  )
  return evaluateDecodeResult(result, expected)
}

export class NativeEncoder implements Encoder {
  readonly #pipeline: CandidatePipeline | undefined
  readonly #validator: DecodeValidator | undefined

  constructor(pipeline?: CandidatePipeline, validator?: DecodeValidator) {
    this.#pipeline = pipeline
    this.#validator = validator
  }

  async encode(request: EncodeRequest): Promise<EncodeResult> {
    const frameMs = frameDurationMs(request.frameRate)
    const candidates = candidateLadder(
      request.outputWidth,
      request.outputHeight,
      request.maxAttempts,
    )
    if (candidates.length === 0)
      throw new RecorderError('encoding_failed', 'No valid output dimension is available.')
    const attempts: AdaptationAttempt[] = []
    const deadline = Date.now() + request.deadlineMs
    for (const candidate of candidates) {
      if (request.signal?.aborted)
        throw new RecorderError('encoding_cancelled', 'MP4 finalization was cancelled.')
      const remaining = deadline - Date.now()
      if (remaining <= 0)
        throw new RecorderError('encoding_timeout', 'MP4 finalization exceeded its deadline.')
      const ffmpegArgs = buildMp4Args(
        request.stagePath,
        request.outputPath,
        candidate.width,
        candidate.height,
        candidate.crf,
        request.frameRate,
        request.trimStartMs,
      )
      const result = await (this.#pipeline
        ? this.#pipeline(ffmpegArgs, Math.min(remaining, 60_000), request.signal)
        : runProcess(request.ffmpeg, ffmpegArgs, Math.min(remaining, 60_000), request.signal))
      const attempt: AdaptationAttempt = { ...candidate, accepted: false }
      attempts.push(attempt)
      if (request.signal?.aborted) {
        await unlink(request.outputPath).catch(() => undefined)
        throw new RecorderError('encoding_cancelled', 'MP4 finalization was cancelled.')
      }
      if (result.code !== 0) {
        await unlink(request.outputPath).catch(() => undefined)
        continue
      }
      const info = await stat(request.outputPath).catch(() => undefined)
      if (!info || info.size > request.maxOutputBytes) {
        attempt.bytes = info?.size
        await unlink(request.outputPath).catch(() => undefined)
        continue
      }
      attempt.bytes = info.size
      try {
        const mp4 = parseMp4(await readFile(request.outputPath))
        if (
          !mp4.complete ||
          mp4.videoTracks !== 1 ||
          mp4.audioTracks !== 0 ||
          (mp4.videoCodec !== 'avc1' && mp4.videoCodec !== 'avc3') ||
          mp4.width !== candidate.width ||
          mp4.height !== candidate.height ||
          Math.abs(mp4.durationMs - request.expectedDurationMs) > frameMs
        ) {
          await unlink(request.outputPath).catch(() => undefined)
          continue
        }
        const decodeTimeout = Math.min(Math.max(1, deadline - Date.now()), 30_000)
        const decoded = await (this.#validator
          ? this.#validator(
              request.ffmpeg,
              request.outputPath,
              {
                width: candidate.width,
                height: candidate.height,
                fps: request.frameRate,
                durationMs: request.expectedDurationMs,
              },
              decodeTimeout,
              request.signal,
            )
          : decodeMp4(
              request.ffmpeg,
              request.outputPath,
              {
                width: candidate.width,
                height: candidate.height,
                fps: request.frameRate,
                durationMs: request.expectedDurationMs,
              },
              decodeTimeout,
              request.signal,
            ))
        if (request.signal?.aborted) {
          await unlink(request.outputPath).catch(() => undefined)
          throw new RecorderError('encoding_cancelled', 'MP4 finalization was cancelled.')
        }
        if (
          decoded.codec !== 'h264' ||
          decoded.pixFmt !== 'yuv420p' ||
          decoded.width !== candidate.width ||
          decoded.height !== candidate.height ||
          Math.abs(decoded.fps - request.frameRate) > 0.01 ||
          decoded.hasAudio ||
          decoded.frames < 1 ||
          Math.abs(decoded.durationMs - request.expectedDurationMs) > frameMs ||
          Math.abs(decoded.frames - Math.max(1, Math.round(request.expectedDurationMs / frameMs))) >
            1
        ) {
          await unlink(request.outputPath).catch(() => undefined)
          continue
        }
        attempt.accepted = true
        return {
          bytes: info.size,
          width: mp4.width,
          height: mp4.height,
          durationMs: decoded.durationMs,
          frames: decoded.frames,
          attempts,
        }
      } catch {
        await unlink(request.outputPath).catch(() => undefined)
        if (request.signal?.aborted) {
          throw new RecorderError('encoding_cancelled', 'MP4 finalization was cancelled.')
        }
      }
    }
    throw new RecorderError(
      'size_budget_unreachable',
      'No MP4 candidate fit the byte budget and decoding/timing checks.',
    )
  }
}
