import z from '@deepseek-ai/schemastery'
import {
  DEFAULT_CONFIG,
  DEFAULT_OUTPUT_HEIGHT,
  DEFAULT_OUTPUT_SIZE_MODE,
  DEFAULT_OUTPUT_WIDTH,
  HARD_MAX_OUTPUT_BYTES,
  MAX_OUTPUT_EDGE,
  MAX_OUTPUT_FPS,
  MIN_OUTPUT_BYTES,
  MIN_OUTPUT_EDGE,
  MIN_OUTPUT_FPS,
  OUTPUT_FPS,
  type OutputSizeMode,
  type RecordingConfig,
} from './contracts.js'

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function integerIn(
  raw: Record<string, unknown>,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const value = raw[name]
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(`computer-use-recorder: ${name} must be an integer from ${min} to ${max}`)
  }
  return value
}

function optionalPath(raw: Record<string, unknown>, name: string): string | undefined {
  const value = raw[name]
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`computer-use-recorder: ${name} must be a non-empty string`)
  }
  return value
}

function readVolatile(value: unknown): unknown {
  if (
    typeof value === 'object' &&
    value !== null &&
    'get' in value &&
    typeof (value as { get?: unknown }).get === 'function'
  ) {
    return (value as { get(): unknown }).get()
  }
  return value
}

/** Unwrap live references produced for volatile schema fields. */
export function unwrapRecordingConfig(rawInput?: unknown): Record<string, unknown> {
  const raw = { ...record(rawInput) }
  for (const key of [
    'maxOutputBytes',
    'outputWidth',
    'outputHeight',
    'outputSizeMode',
    'frameRate',
    'maxDurationSeconds',
  ] as const) {
    raw[key] = readVolatile(raw[key])
  }
  return raw
}

function outputSizeModeIn(raw: Record<string, unknown>): OutputSizeMode {
  const value = raw.outputSizeMode
  if (value === undefined) return DEFAULT_OUTPUT_SIZE_MODE
  if (value !== 'native' && value !== 'fixed') {
    throw new Error("computer-use-recorder: outputSizeMode must be 'native' or 'fixed'")
  }
  return value
}

function evenEdgeIn(raw: Record<string, unknown>, name: string, fallback: number): number {
  const value = integerIn(raw, name, fallback, MIN_OUTPUT_EDGE, MAX_OUTPUT_EDGE)
  if (value % 2 !== 0) {
    throw new Error(`computer-use-recorder: ${name} must be an even integer`)
  }
  return value
}

/** Validate configuration; invalid values disable recording instead of being silently relaxed. */
export function resolveConfig(rawInput?: unknown): RecordingConfig {
  const raw = unwrapRecordingConfig(rawInput)
  if (Object.hasOwn(raw, 'gifskiPath')) {
    throw new Error('computer-use-recorder: gifskiPath is no longer supported; use ffmpegPath')
  }
  return {
    frameRate: integerIn(raw, 'frameRate', OUTPUT_FPS, MIN_OUTPUT_FPS, MAX_OUTPUT_FPS),
    maxDurationSeconds: optionalDurationIn(raw),
    outputSizeMode: outputSizeModeIn(raw),
    maxOutputBytes: integerIn(
      raw,
      'maxOutputBytes',
      DEFAULT_CONFIG.maxOutputBytes,
      MIN_OUTPUT_BYTES,
      HARD_MAX_OUTPUT_BYTES,
    ),
    outputWidth: evenEdgeIn(raw, 'outputWidth', DEFAULT_OUTPUT_WIDTH),
    outputHeight: evenEdgeIn(raw, 'outputHeight', DEFAULT_OUTPUT_HEIGHT),
    maxConcurrentRecordings: integerIn(
      raw,
      'maxConcurrentRecordings',
      DEFAULT_CONFIG.maxConcurrentRecordings,
      1,
      2,
    ),
    maxStagingBytes: integerIn(
      raw,
      'maxStagingBytes',
      DEFAULT_CONFIG.maxStagingBytes,
      1_048_576,
      1_073_741_824,
    ),
    maxCapturePixels: integerIn(
      raw,
      'maxCapturePixels',
      DEFAULT_CONFIG.maxCapturePixels,
      1,
      8_294_400,
    ),
    preflightTimeoutMs: integerIn(
      raw,
      'preflightTimeoutMs',
      DEFAULT_CONFIG.preflightTimeoutMs,
      1_000,
      60_000,
    ),
    finalizationTimeoutMs: integerIn(
      raw,
      'finalizationTimeoutMs',
      DEFAULT_CONFIG.finalizationTimeoutMs,
      10_000,
      300_000,
    ),
    maxEncodeAttempts: integerIn(raw, 'maxEncodeAttempts', DEFAULT_CONFIG.maxEncodeAttempts, 1, 36),
    ffmpegPath: optionalPath(raw, 'ffmpegPath'),
  }
}

/**
 * Cordis Config schema for the profile row. The recording controls are
 * volatile so they appear in the Plugins settings form and update live.
 */
const configSchema: ReturnType<typeof z.object> = z.object({
  outputSizeMode: z
    .union([z.const('native'), z.const('fixed')])
    .default(DEFAULT_OUTPUT_SIZE_MODE)
    .volatile()
    .description(
      'Video size: native uses the DSH window pixel size; fixed uses output width x height',
    ),
  outputWidth: z
    .number()
    .step(2)
    .min(MIN_OUTPUT_EDGE)
    .max(MAX_OUTPUT_EDGE)
    .default(DEFAULT_OUTPUT_WIDTH)
    .volatile()
    .description('Video width in pixels (even, 240–1440)'),
  outputHeight: z
    .number()
    .step(2)
    .min(MIN_OUTPUT_EDGE)
    .max(MAX_OUTPUT_EDGE)
    .default(DEFAULT_OUTPUT_HEIGHT)
    .volatile()
    .description('Video height in pixels (even, 240–1440)'),
  maxOutputBytes: z
    .number()
    .step(1)
    .min(MIN_OUTPUT_BYTES)
    .max(HARD_MAX_OUTPUT_BYTES)
    .default(DEFAULT_CONFIG.maxOutputBytes)
    .volatile()
    .description('Maximum MP4 file size in bytes'),
  frameRate: z
    .number()
    .step(1)
    .min(MIN_OUTPUT_FPS)
    .max(MAX_OUTPUT_FPS)
    .default(OUTPUT_FPS)
    .volatile()
    .description('Video frame rate in fps (10–30)'),
  maxDurationSeconds: z
    .number()
    .step(1)
    .min(1)
    .volatile()
    .description('Optional maximum recording duration in seconds; empty means no limit'),
  maxConcurrentRecordings: z
    .number()
    .step(1)
    .min(1)
    .max(2)
    .default(DEFAULT_CONFIG.maxConcurrentRecordings)
    .description('Maximum concurrent recordings per Host'),
  maxStagingBytes: z
    .number()
    .step(1)
    .min(1_048_576)
    .max(1_073_741_824)
    .default(DEFAULT_CONFIG.maxStagingBytes)
    .description('Maximum lossless staging bytes per recording'),
  maxCapturePixels: z
    .number()
    .step(1)
    .min(1)
    .max(8_294_400)
    .default(DEFAULT_CONFIG.maxCapturePixels)
    .description('Maximum capture pixel area'),
  preflightTimeoutMs: z
    .number()
    .step(1)
    .min(1_000)
    .max(60_000)
    .default(DEFAULT_CONFIG.preflightTimeoutMs)
    .description('Preview preflight timeout in milliseconds'),
  finalizationTimeoutMs: z
    .number()
    .step(1)
    .min(10_000)
    .max(300_000)
    .default(DEFAULT_CONFIG.finalizationTimeoutMs)
    .description('Video finalization timeout in milliseconds'),
  maxEncodeAttempts: z
    .number()
    .step(1)
    .min(1)
    .max(36)
    .default(DEFAULT_CONFIG.maxEncodeAttempts)
    .description('Maximum video adaptation attempts'),
  ffmpegPath: z.string().description('Optional explicit FFmpeg executable path override'),
})

/** Cordis schema hook consumed by the Plugins page configuration form. */
export const Config: ReturnType<typeof z.object> = configSchema
function optionalDurationIn(raw: Record<string, unknown>): number | undefined {
  const value = raw.maxDurationSeconds
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new Error('computer-use-recorder: maxDurationSeconds must be a positive integer when set')
  }
  return value
}
