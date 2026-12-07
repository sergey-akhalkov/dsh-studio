import { type ExportCycleOptions, type ExportCycleResult } from './export-cycle.js';
export interface SchedulerOptions extends ExportCycleOptions {
    /** An idle session starts at most one cycle per window (default one minute). */
    idleDebounceMs?: number;
    /** Wall-clock bound for a dispose that waits for an in-flight cycle. */
    disposeTimeoutMs?: number;
    /** Cooldown after the first failed cycle; doubles per consecutive failure. */
    minBackoffMs?: number;
    /** Upper bound for the failure cooldown. */
    maxBackoffMs?: number;
}
export interface ExportScheduler {
    /** Run one cycle unless another is in flight or a failure cooldown is active. */
    run(reason: 'interval' | 'idle' | 'dispose'): Promise<ExportCycleResult | undefined>;
    /** Stop future cycles and start one bounded best-effort cycle; never waits. */
    dispose(): Promise<void>;
}
/**
 * Serialize export cycles inside one Host process. The repository lock covers
 * other processes; this keeps one process from stacking cycles on itself, and
 * every trigger is fire-and-forget so a turn never waits for memory export.
 * A failed cycle starts a bounded cooldown so an unavailable server is not
 * retried with a full export on every interval.
 */
export declare function createExportScheduler(options: SchedulerOptions): ExportScheduler;
