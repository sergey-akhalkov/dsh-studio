import { type ExportCycleOptions, type ExportCycleResult, runExportCycle } from './export-cycle.js'

export interface SchedulerOptions extends ExportCycleOptions {
  /** An idle session starts at most one cycle per window (default one minute). */
  idleDebounceMs?: number
  /** Wall-clock bound for a dispose that waits for an in-flight cycle. */
  disposeTimeoutMs?: number
  /** Cooldown after the first failed cycle; doubles per consecutive failure. */
  minBackoffMs?: number
  /** Upper bound for the failure cooldown. */
  maxBackoffMs?: number
}

export interface ExportScheduler {
  /** Run one cycle unless another is in flight or a failure cooldown is active. */
  run(reason: 'interval' | 'idle' | 'dispose'): Promise<ExportCycleResult | undefined>
  /** Stop future cycles and start one bounded best-effort cycle; never waits. */
  dispose(): Promise<void>
}

const DEFAULT_IDLE_DEBOUNCE_MS = 60_000
const DEFAULT_DISPOSE_TIMEOUT_MS = 120_000
const DEFAULT_MIN_BACKOFF_MS = 5 * 60_000
const DEFAULT_MAX_BACKOFF_MS = 60 * 60_000

/**
 * Serialize export cycles inside one Host process. The repository lock covers
 * other processes; this keeps one process from stacking cycles on itself, and
 * every trigger is fire-and-forget so a turn never waits for memory export.
 * A failed cycle starts a bounded cooldown so an unavailable server is not
 * retried with a full export on every interval.
 */
export function createExportScheduler(options: SchedulerOptions): ExportScheduler {
  const idleDebounceMs = options.idleDebounceMs ?? DEFAULT_IDLE_DEBOUNCE_MS
  const disposeTimeoutMs = options.disposeTimeoutMs ?? DEFAULT_DISPOSE_TIMEOUT_MS
  const minBackoffMs = options.minBackoffMs ?? DEFAULT_MIN_BACKOFF_MS
  const maxBackoffMs = options.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS
  let inFlight: Promise<ExportCycleResult> | undefined
  let lastStartedAt = 0
  let failures = 0
  let nextAllowedAt = 0
  let disposed = false

  const start = (): Promise<ExportCycleResult> => {
    lastStartedAt = Date.now()
    const cycle = runExportCycle({
      config: options.config,
      apiUrl: options.apiUrl,
      log: options.log,
      now: options.now,
      client: options.client,
      git: options.git,
    })
      .then((result) => {
        if (result.outcome === 'failed') {
          failures += 1
          const backoff = Math.min(maxBackoffMs, minBackoffMs * 2 ** (failures - 1))
          nextAllowedAt = Date.now() + backoff
        } else if (result.outcome !== 'locked' && result.outcome !== 'forbidden') {
          failures = 0
          nextAllowedAt = 0
        }
        return result
      })
      .finally(() => {
        inFlight = undefined
      })
    inFlight = cycle
    return cycle
  }

  return {
    run(reason) {
      if (disposed && reason !== 'dispose') return Promise.resolve(undefined)
      if (inFlight !== undefined) return Promise.resolve(undefined)
      if (reason !== 'dispose' && Date.now() < nextAllowedAt) return Promise.resolve(undefined)
      if (reason === 'idle' && Date.now() - lastStartedAt < idleDebounceMs) {
        return Promise.resolve(undefined)
      }
      return start()
    },
    async dispose() {
      if (disposed) return
      disposed = true
      if (inFlight !== undefined) {
        // A cycle is already running: give it the bounded window, never block longer.
        await Promise.race([
          inFlight.then(() => undefined),
          new Promise<void>((resolve) => setTimeout(resolve, disposeTimeoutMs).unref()),
        ])
        return
      }
      // Best effort: start a final cycle and let the process continue.
      void start()
    },
  }
}
