/**
 * Paired phase timing for one recorded step. Every mark shares the journal's
 * clock and one bounded journal record per step carries the pairs, so a reader
 * can tell waiting from work and an unfinished phase stays visibly unfinished
 * instead of reading as a fast one.
 */
/** One paired mark; `end` is absent while the phase is unfinished. */
export interface PhaseSpan {
    readonly phase: string;
    readonly start: number;
    readonly end?: number;
}
/** Spans one step record keeps; a later mark is counted, never summarized. */
export declare const MAX_PHASE_SPANS = 32;
/** The phase a listener's own work before its delegation is recorded under. */
export declare function listenerBeforePhase(event: string): string;
/** The phase a listener's own work after its delegation is recorded under. */
export declare function listenerAfterPhase(event: string): string;
/**
 * The mutable pairs of one step. A trace is started by the step's own listener
 * and closed by the flush that journals it; work recorded after the flush is
 * dropped rather than mixed into another step.
 */
export declare class PhaseTrace {
    private readonly now;
    private readonly spans;
    private dropped;
    constructor(now: () => number);
    /** Open one phase; the same name may be opened again after it closed. */
    begin(phase: string): void;
    /** Close the newest unfinished span of one phase; an unopened name is ignored. */
    end(phase: string): void;
    /** Pair one phase around work; a throwing or abandoned body still closes it. */
    measure<T>(phase: string, work: () => Promise<T>): Promise<T>;
    /** A phase whose start has no end: the step was cut off before it finished. */
    unfinished(): boolean;
    /** The bounded pairs, plus whether a mark beyond the bound was dropped. */
    snapshot(): {
        readonly spans: readonly PhaseSpan[];
        readonly dropped: boolean;
    };
    /** How many pairs the trace holds, for the flush's own bound. */
    size(): number;
}
