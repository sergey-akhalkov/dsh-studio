import {
  DEFAULT_CONFIG,
  HARD_MAX_OUTPUT_BYTES,
  MAX_DURATION_SECONDS,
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

/** Validate configuration; invalid values disable recording instead of being silently relaxed. */
export function resolveConfig(rawInput?: unknown): RecordingConfig {
  const raw = record(rawInput)
  return {
    maxDurationSeconds: integerIn(
      raw,
      'maxDurationSeconds',
      DEFAULT_CONFIG.maxDurationSeconds,
      1,
      MAX_DURATION_SECONDS,
    ),
    maxOutputBytes: integerIn(
      raw,
      'maxOutputBytes',
      DEFAULT_CONFIG.maxOutputBytes,
      65536,
      HARD_MAX_OUTPUT_BYTES,
    ),
    maxOutputLongEdge: integerIn(
      raw,
      'maxOutputLongEdge',
      DEFAULT_CONFIG.maxOutputLongEdge,
      240,
      1440,
    ),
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
    gifskiPath: optionalPath(raw, 'gifskiPath'),
  }
}
