/**
 * Side-effect-free shadow comparison of legacy and runtime decisions on the
 * same normalized event. Outcomes must be pure values; reviewers/evidence/
 * authority are never invoked here.
 */
export interface ShadowOutcome {
    readonly triggers: Readonly<Record<string, string>>;
    readonly decisions: Readonly<Record<string, string>>;
    readonly obligations: readonly string[];
}
export interface ShadowDifference {
    readonly section: 'triggers' | 'decisions' | 'obligations';
    readonly key: string;
    readonly legacy?: string;
    readonly runtime?: string;
}
export interface ShadowComparison {
    readonly eventId: string;
    readonly equal: boolean;
    readonly differences: readonly ShadowDifference[];
    readonly legacy: ShadowOutcome;
    readonly runtime: ShadowOutcome;
}
export interface ShadowParityReport {
    readonly compared: number;
    readonly equal: number;
    readonly mismatched: number;
    readonly parity: number;
    readonly differences: readonly ShadowComparison[];
}
export declare function normalizeShadowOutcome(outcome: ShadowOutcome): ShadowOutcome;
export declare function compareShadowOutcomes(eventId: string, legacy: ShadowOutcome, runtime: ShadowOutcome): ShadowComparison;
export declare class ShadowComparisonRecorder {
    private readonly entries;
    private readonly capacity;
    constructor(options?: {
        readonly capacity?: number;
    });
    /** Compare pure outcomes; never executes legacy or runtime effects. */
    observe(eventId: string, legacy: ShadowOutcome, runtime: ShadowOutcome): ShadowComparison;
    report(): ShadowParityReport;
    clear(): void;
}
