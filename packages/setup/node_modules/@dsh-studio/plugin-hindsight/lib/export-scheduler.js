import { runExportCycle } from './export-cycle.js';
const DEFAULT_IDLE_DEBOUNCE_MS = 60_000;
const DEFAULT_DISPOSE_TIMEOUT_MS = 120_000;
const DEFAULT_MIN_BACKOFF_MS = 5 * 60_000;
const DEFAULT_MAX_BACKOFF_MS = 60 * 60_000;
/**
 * Serialize export cycles inside one Host process. The repository lock covers
 * other processes; this keeps one process from stacking cycles on itself, and
 * every trigger is fire-and-forget so a turn never waits for memory export.
 * A failed cycle starts a bounded cooldown so an unavailable server is not
 * retried with a full export on every interval.
 */
export function createExportScheduler(options) {
    const idleDebounceMs = options.idleDebounceMs ?? DEFAULT_IDLE_DEBOUNCE_MS;
    const disposeTimeoutMs = options.disposeTimeoutMs ?? DEFAULT_DISPOSE_TIMEOUT_MS;
    const minBackoffMs = options.minBackoffMs ?? DEFAULT_MIN_BACKOFF_MS;
    const maxBackoffMs = options.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS;
    let inFlight;
    let lastStartedAt = 0;
    let failures = 0;
    let nextAllowedAt = 0;
    let disposed = false;
    const start = () => {
        lastStartedAt = Date.now();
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
                failures += 1;
                const backoff = Math.min(maxBackoffMs, minBackoffMs * 2 ** (failures - 1));
                nextAllowedAt = Date.now() + backoff;
            }
            else if (result.outcome !== 'locked' && result.outcome !== 'forbidden') {
                failures = 0;
                nextAllowedAt = 0;
            }
            return result;
        })
            .finally(() => {
            inFlight = undefined;
        });
        inFlight = cycle;
        return cycle;
    };
    return {
        run(reason) {
            if (disposed && reason !== 'dispose')
                return Promise.resolve(undefined);
            if (inFlight !== undefined)
                return Promise.resolve(undefined);
            if (reason !== 'dispose' && Date.now() < nextAllowedAt)
                return Promise.resolve(undefined);
            if (reason === 'idle' && Date.now() - lastStartedAt < idleDebounceMs) {
                return Promise.resolve(undefined);
            }
            return start();
        },
        async dispose() {
            if (disposed)
                return;
            disposed = true;
            if (inFlight !== undefined) {
                // A cycle is already running: give it the bounded window, never block longer.
                await Promise.race([
                    inFlight.then(() => undefined),
                    new Promise((resolve) => setTimeout(resolve, disposeTimeoutMs).unref()),
                ]);
                return;
            }
            // Best effort: start a final cycle and let the process continue.
            void start();
        },
    };
}
