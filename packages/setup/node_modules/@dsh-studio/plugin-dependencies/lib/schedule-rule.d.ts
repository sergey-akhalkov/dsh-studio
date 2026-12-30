import type { Frequency } from './config.js';
/** Acceptance window after a scheduled occurrence instant. */
export declare const ACCEPTANCE_WINDOW_MS: number;
export type ScheduleTiming = {
    readonly kind: 'weekly';
    readonly weekly: {
        readonly weekdays: readonly number[];
        readonly time: string;
        readonly time_zone: string;
    };
} | {
    readonly kind: 'rrule';
    readonly rrule: string;
};
interface LocalParts {
    readonly year: number;
    readonly month: number;
    readonly day: number;
    readonly hour: number;
    readonly minute: number;
    readonly second: number;
}
export declare function isValidTimeZone(timeZone: string): boolean;
export declare function localTimeZone(): string;
export declare function zonedParts(date: Date, timeZone: string): LocalParts;
/**
 * Build the Schedule timing for a frequency at Monday 09:00 local PC time.
 * Weekly uses the native weekly rule; biweekly and monthly use anchored RRULEs.
 */
export declare function buildTiming(frequency: Frequency, timeZone: string, anchorAt: string | number | Date): ScheduleTiming;
/** First occurrence strictly after `after` for the frequency and optional binding anchor. */
export declare function nextOccurrence(frequency: Frequency, timeZone: string, anchorAt: string | number | Date | undefined, after: string | number | Date): Date;
/** Occurrences from the binding anchor through `to`, keeping only the latest `limit`. */
export declare function occurrencesUpTo(frequency: Frequency, timeZone: string, anchorAt: string | number | Date, to: string | number | Date, limit?: number): Date[];
/** True when the instant is an occurrence of the binding's rule at or after its anchor. */
export declare function isExpectedOccurrence(frequency: Frequency, timeZone: string, anchorAt: string | number | Date, instant: string | number | Date): boolean;
/** Stable revision hash for a binding's frequency, time zone, and anchor. */
export declare function scheduleRevision(frequency: Frequency, timeZone: string, anchorAt: string | number | Date): string;
export {};
