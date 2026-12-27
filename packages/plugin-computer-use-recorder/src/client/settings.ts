/** Pure draft, validation, and mutation builder for the native recorder settings page. */
import {
  DEFAULT_CONFIG,
  DEFAULT_OUTPUT_HEIGHT,
  DEFAULT_OUTPUT_WIDTH,
  HARD_MAX_OUTPUT_BYTES,
  MAX_OUTPUT_EDGE,
  MAX_OUTPUT_FPS,
  MIN_OUTPUT_BYTES,
  MIN_OUTPUT_EDGE,
  MIN_OUTPUT_FPS,
  type OutputSizeMode,
} from '../host/contracts.js'

export type RecorderSettingsField =
  | 'sizeMode'
  | 'width'
  | 'height'
  | 'weight'
  | 'frameRate'
  | 'duration'

export interface RecorderSettingsDraft {
  readonly sizeMode: OutputSizeMode
  readonly width: string
  readonly height: string
  readonly weight: string
  readonly frameRate: string
  readonly duration: string
}

export type RecorderSettingsOp =
  | {
      readonly op: 'set'
      readonly path: readonly ['outputSizeMode']
      readonly value: OutputSizeMode
    }
  | {
      readonly op: 'set'
      readonly path: readonly [
        'outputWidth' | 'outputHeight' | 'maxOutputBytes' | 'frameRate' | 'maxDurationSeconds',
      ]
      readonly value: number
    }
  | { readonly op: 'unset'; readonly path: readonly ['maxDurationSeconds'] }

export type RecorderSettingsErrors = Partial<Record<RecorderSettingsField, true>>

export type RecorderSettingsBuild =
  | { readonly ok: true; readonly ops: readonly RecorderSettingsOp[] }
  | { readonly ok: false; readonly errors: RecorderSettingsErrors }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function formatWeight(bytes: number): string {
  return String(Number((bytes / 1_000_000).toFixed(4)))
}

function numericField(record: Record<string, unknown>, key: string, fallback: number): string {
  const value = record[key]
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : String(fallback)
}

/** Accepted profile values → editable strings, filling omitted fields with the shipped defaults. */
export function draftFromValues(value: unknown): RecorderSettingsDraft {
  const record = isRecord(value) ? value : {}
  return {
    sizeMode: record.outputSizeMode === 'fixed' ? 'fixed' : 'native',
    width: numericField(record, 'outputWidth', DEFAULT_OUTPUT_WIDTH),
    height: numericField(record, 'outputHeight', DEFAULT_OUTPUT_HEIGHT),
    weight:
      typeof record.maxOutputBytes === 'number' && Number.isFinite(record.maxOutputBytes)
        ? formatWeight(record.maxOutputBytes)
        : formatWeight(DEFAULT_CONFIG.maxOutputBytes),
    frameRate: numericField(record, 'frameRate', DEFAULT_CONFIG.frameRate),
    duration:
      typeof record.maxDurationSeconds === 'number' && Number.isFinite(record.maxDurationSeconds)
        ? String(record.maxDurationSeconds)
        : '',
  }
}

function weightBytes(draft: RecorderSettingsDraft): number | undefined {
  const weight = draft.weight.trim().replace(',', '.')
  if (!/^\d+(?:\.\d+)?$/u.test(weight)) return undefined
  const mb = Number(weight)
  if (!Number.isFinite(mb)) return undefined
  const bytes = Math.round(mb * 1_000_000)
  return bytes >= MIN_OUTPUT_BYTES && bytes <= HARD_MAX_OUTPUT_BYTES ? bytes : undefined
}

function evenEdgeInvalid(value: string): boolean {
  const number = Number(value)
  return (
    !/^\d+$/u.test(value) ||
    !Number.isSafeInteger(number) ||
    number < MIN_OUTPUT_EDGE ||
    number > MAX_OUTPUT_EDGE ||
    number % 2 !== 0
  )
}

/** Validate only the fields the page edits; the Host validates the full config. */
export function validateRecorderSettings(draft: RecorderSettingsDraft): RecorderSettingsErrors {
  const errors: RecorderSettingsErrors = {}
  if (draft.sizeMode === 'fixed') {
    if (evenEdgeInvalid(draft.width.trim())) errors.width = true
    if (evenEdgeInvalid(draft.height.trim())) errors.height = true
  }
  if (weightBytes(draft) === undefined) errors.weight = true
  const frameRate = draft.frameRate.trim()
  const frameRateNumber = Number(frameRate)
  if (
    !/^\d+$/u.test(frameRate) ||
    !Number.isSafeInteger(frameRateNumber) ||
    frameRateNumber < MIN_OUTPUT_FPS ||
    frameRateNumber > MAX_OUTPUT_FPS
  ) {
    errors.frameRate = true
  }
  const duration = draft.duration.trim()
  if (
    duration !== '' &&
    (!/^\d+$/u.test(duration) || !Number.isSafeInteger(Number(duration)) || Number(duration) < 1)
  ) {
    errors.duration = true
  }
  return errors
}

/** Build only the set operations whose normalized value differs from the loaded config. */
export function buildRecorderSettingsOps(
  draft: RecorderSettingsDraft,
  initial: RecorderSettingsDraft = draftFromValues({}),
): RecorderSettingsBuild {
  const errors = validateRecorderSettings(draft)
  if (Object.keys(errors).length > 0) return { ok: false, errors }
  const ops: RecorderSettingsOp[] = []
  if (draft.sizeMode !== initial.sizeMode) {
    ops.push({ op: 'set', path: ['outputSizeMode'], value: draft.sizeMode })
  }
  const width = Number(draft.width.trim())
  if (draft.sizeMode === 'fixed' && width !== Number(initial.width.trim())) {
    ops.push({ op: 'set', path: ['outputWidth'], value: width })
  }
  const height = Number(draft.height.trim())
  if (draft.sizeMode === 'fixed' && height !== Number(initial.height.trim())) {
    ops.push({ op: 'set', path: ['outputHeight'], value: height })
  }
  const bytes = weightBytes(draft)!
  if (bytes !== weightBytes(initial)) {
    ops.push({ op: 'set', path: ['maxOutputBytes'], value: bytes })
  }
  const frameRate = Number(draft.frameRate.trim())
  if (frameRate !== Number(initial.frameRate.trim())) {
    ops.push({ op: 'set', path: ['frameRate'], value: frameRate })
  }
  const duration = draft.duration.trim()
  if (duration !== initial.duration.trim()) {
    if (duration === '') ops.push({ op: 'unset', path: ['maxDurationSeconds'] })
    else ops.push({ op: 'set', path: ['maxDurationSeconds'], value: Number(duration) })
  }
  return { ok: true, ops }
}

export function sameRecorderSettingsDraft(
  left: RecorderSettingsDraft,
  right: RecorderSettingsDraft,
): boolean {
  return (
    left.sizeMode === right.sizeMode &&
    left.width.trim() === right.width.trim() &&
    left.height.trim() === right.height.trim() &&
    left.weight.trim() === right.weight.trim() &&
    left.frameRate.trim() === right.frameRate.trim() &&
    left.duration.trim() === right.duration.trim()
  )
}
