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
/** Phase names the Workflows plugin journals and the surface documents. */
export declare const PHASE_NAMES: readonly ["queue-wait", "history-seeding", "history-verification", "shared-wait", "shared-hold", "intent", "fingerprint", "recorder"];
/**
 * DSH-owned step boundaries the reader accepts from the compatible host's
 * session journal. Their names are part of the shared timing vocabulary; a
 * host that does not emit them simply leaves the phases unmeasured.
 */
export declare const DSH_PHASE_NAMES: readonly ["turn-start-to-first-step", "tool-permission", "tools-resolve", "prompt-assembly", "after-recorder", "request-to-first-chunk"];
/** The plugin-owned phases shown even when an older step recorded none. */
export declare const MANDATORY_PHASES: readonly ["queue-wait", "history-seeding", "history-verification", "shared-wait", "shared-hold", "intent", "fingerprint", "recorder", "turn-start-to-first-step", "tool-permission", "tools-resolve", "prompt-assembly", "after-recorder", "request-to-first-chunk", "listener:agent/pre-step:workflows:before", "listener:agent/pre-step:workflows:after"];
/** Whether a phase name is one this surface documents or a bounded listener pair. */
export declare function isKnownPhase(phase: string): boolean;
/**
 * Keep only bounded, documented phase pairs. Unknown names, stray fields, and
 * non-finite marks are dropped at the read boundary, never rendered.
 */
export declare function sanitizePhaseSpans(input: unknown): PhaseSpan[];
/** The phase a listener's own work before its delegation is recorded under. */
export declare function listenerBeforePhase(event: string, listener: string): string;
/** The phase a listener's own work after its delegation is recorded under. */
export declare function listenerAfterPhase(event: string, listener: string): string;
/** One measured step reconstructed from DSH-owned session marks. */
export interface DshMeasuredStep {
    readonly turn: number;
    readonly step: number;
    readonly at: number;
    readonly phases: readonly PhaseSpan[];
}
/**
 * Pair DSH-owned session marks by execution id inside one turn and step. Start
 * and end marks from separate events or already-paired span records are both
 * accepted; stray fields, unknown phases, and unmatched ends are dropped at
 * this read boundary. A start without its own end stays an unfinished span.
 */
export declare function measureDshPhases(input: unknown): DshMeasuredStep[];
/**
 * The mutable pairs of one step. A trace is started by the step's own listener
 * and closed by the flush that journals it; work recorded after the flush is
 * dropped rather than mixed into another step.
 */
export declare class PhaseTrace {
    private readonly now;
    private readonly spans;
    private nextId;
    private dropped;
    constructor(now: () => number);
    /**
     * Open one phase and return its operation id. Closing by id pairs the exact
     * operation even when two operations of one phase overlap.
     */
    begin(phase: string): number;
    /** Close one operation by id, or the newest unfinished span of a phase name. */
    end(target: string | number): void;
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
