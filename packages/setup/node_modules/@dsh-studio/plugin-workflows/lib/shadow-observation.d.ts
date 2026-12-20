import type { AreaWatermarks, JournalRecord } from './runtime/contracts.js';
import type { OutboxEntry } from './runtime/journal.js';
import { type ShadowComparison, type ShadowOutcome, type ShadowParityReport } from './runtime/shadow.js';
export type ShadowEvaluatorSide = 'legacy' | 'runtime';
export interface ShadowEvaluatorFailure {
    readonly side: ShadowEvaluatorSide;
    readonly message: string;
}
/** Pure outcome evaluators over one already-normalized event. */
export interface ShadowEvaluators<E> {
    readonly legacy: (event: Readonly<E>) => ShadowOutcome;
    readonly runtime: (event: Readonly<E>) => ShadowOutcome;
}
export type ShadowObservationPointKind = 'trigger' | 'decision';
export interface ShadowObservationPoint {
    readonly kind: ShadowObservationPointKind;
    /** The host trigger or decision point id that produced this observation. */
    readonly id: string;
}
export interface ShadowObservationRecord {
    readonly eventId: string;
    readonly observedAt: number;
    readonly equal: boolean;
    readonly comparison: ShadowComparison;
    readonly failures: readonly ShadowEvaluatorFailure[];
    readonly point?: ShadowObservationPoint;
}
export interface ShadowObservationReport extends ShadowParityReport {
    readonly failed: number;
    /** True only after at least one observation with no drift and no evaluator failure. */
    readonly verified: boolean;
}
export interface ShadowObserverOptions {
    readonly capacity?: number;
    readonly now?: () => number;
}
/**
 * Safe wrapper/recorder for shadow mode. Both evaluators receive the same
 * normalized event and must return pure outcomes; evaluator failures are
 * isolated in the record instead of reaching the host path. Records stay in
 * memory within the configured capacity.
 */
export declare class ShadowObserver {
    private readonly entries;
    private readonly capacity;
    private readonly now;
    constructor(options?: ShadowObserverOptions);
    observe<E extends {
        readonly eventId: string;
    }>(event: E, evaluators: ShadowEvaluators<E>, point?: ShadowObservationPoint): ShadowObservationRecord;
    records(): readonly ShadowObservationRecord[];
    report(): ShadowObservationReport;
    clear(): void;
}
/** A persisted event whose area has not reached the settled watermark. */
export interface RuntimeObligationEvent {
    readonly eventId: string;
    readonly area: string;
    readonly sequence: number;
    readonly mandatory: boolean;
}
/** Read-only durable runtime obligations relevant to rollback/downgrade. */
export interface RuntimeObligationSnapshot {
    readonly pendingEvents: readonly RuntimeObligationEvent[];
    readonly pendingOutbox: readonly string[];
    readonly unresolvedEventIds: readonly string[];
    readonly journalReadable: boolean;
}
export interface RuntimeObligationInput {
    readonly records: readonly JournalRecord[];
    readonly watermarks: Readonly<Record<string, AreaWatermarks>>;
    readonly pendingOutbox: readonly OutboxEntry[];
    readonly unresolvedEventIds?: readonly string[];
    readonly journalReadable?: boolean;
}
/** Derive unfinished durable obligations from journal/projection state without writing. */
export declare function collectRuntimeObligations(input: RuntimeObligationInput): RuntimeObligationSnapshot;
export type DowngradeMode = 'normal' | 'controlled-recovery';
export interface DowngradeAssessment {
    readonly mode: DowngradeMode;
    /** True only when no unfinished runtime obligation blocks legacy ownership. */
    readonly allowed: boolean;
    readonly blockers: readonly string[];
    readonly action: string;
}
/**
 * Fail-closed downgrade policy: normal rollback is refused while any durable
 * runtime obligation is unfinished or the journal cannot be proven readable.
 * The obligations are never rewritten or discarded here.
 */
export declare function assessDowngrade(obligations: RuntimeObligationSnapshot): DowngradeAssessment;
