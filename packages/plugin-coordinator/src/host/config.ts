import z from '@deepseek-ai/schemastery'

/**
 * The coordinator's owner defaults, also restated by the complete
 * `dsh-studio-coordinator` row in `packages/setup/defaults.yml`. Every
 * threshold takes effect when its value is reached.
 */
export const DEFAULT_CONFIG = {
  /** Context pressure percentage for quiet-point rotation. */
  quietPressurePercent: 60,
  /** Context pressure percentage for immediate rotation. */
  immediatePressurePercent: 85,
  /** Manager turns for quiet-point rotation. */
  quietTurns: 40,
  /** Manager idle minutes for quiet-point rotation. */
  idleMinutes: 120,
  /** Consecutive manager failures for immediate rotation. */
  consecutiveFailures: 2,
  /** Minutes an open topic waits for a coordinator decision before fallback. */
  answerMinutes: 30,
} as const satisfies CoordinatorConfig

export interface CoordinatorConfig {
  readonly quietPressurePercent: number
  readonly immediatePressurePercent: number
  readonly quietTurns: number
  readonly idleMinutes: number
  readonly consecutiveFailures: number
  readonly answerMinutes: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function integer(value: unknown, key: string, fallback: number, min: number, max?: number): number {
  if (value === undefined) return fallback
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < min ||
    (max !== undefined && value > max)
  ) {
    const range = max === undefined ? `>= ${min}` : `between ${min} and ${max}`
    throw new Error(`coordinator ${key} must be an integer ${range}`)
  }
  return value
}

/**
 * Project one rendered row config onto the resolved configuration. An omitted
 * value takes its default and an invalid value fails the load instead of
 * silently falling back.
 */
export function resolveConfig(raw: unknown = {}): CoordinatorConfig {
  if (!isRecord(raw)) throw new Error('the coordinator config must be an object')
  return {
    quietPressurePercent: integer(
      raw.quietPressurePercent,
      'quietPressurePercent',
      DEFAULT_CONFIG.quietPressurePercent,
      0,
      100,
    ),
    immediatePressurePercent: integer(
      raw.immediatePressurePercent,
      'immediatePressurePercent',
      DEFAULT_CONFIG.immediatePressurePercent,
      0,
      100,
    ),
    quietTurns: integer(raw.quietTurns, 'quietTurns', DEFAULT_CONFIG.quietTurns, 1),
    idleMinutes: integer(raw.idleMinutes, 'idleMinutes', DEFAULT_CONFIG.idleMinutes, 0),
    consecutiveFailures: integer(
      raw.consecutiveFailures,
      'consecutiveFailures',
      DEFAULT_CONFIG.consecutiveFailures,
      1,
    ),
    answerMinutes: integer(raw.answerMinutes, 'answerMinutes', DEFAULT_CONFIG.answerMinutes, 1),
  }
}

const configSchema: ReturnType<typeof z.object> = z.object({
  quietPressurePercent: z
    .number()
    .min(0)
    .max(100)
    .step(1)
    .default(DEFAULT_CONFIG.quietPressurePercent)
    .description('Context pressure percentage that requests a quiet-point rotation'),
  immediatePressurePercent: z
    .number()
    .min(0)
    .max(100)
    .step(1)
    .default(DEFAULT_CONFIG.immediatePressurePercent)
    .description('Context pressure percentage that rotates the manager immediately'),
  quietTurns: z
    .number()
    .min(1)
    .step(1)
    .default(DEFAULT_CONFIG.quietTurns)
    .description('Manager turns that request a quiet-point rotation'),
  idleMinutes: z
    .number()
    .min(0)
    .step(1)
    .default(DEFAULT_CONFIG.idleMinutes)
    .description('Manager idle minutes that request a quiet-point rotation'),
  consecutiveFailures: z
    .number()
    .min(1)
    .step(1)
    .default(DEFAULT_CONFIG.consecutiveFailures)
    .description('Consecutive manager failures that rotate the manager immediately'),
  answerMinutes: z
    .number()
    .min(1)
    .step(1)
    .default(DEFAULT_CONFIG.answerMinutes)
    .description('Minutes an unanswered topic waits before the plugin settles it'),
})

/** Cordis's schema hook; `apply` reads the resolved values once at mount. */
export const Config: ReturnType<typeof z.object> = configSchema
