import { type DowngradeAssessment, type RuntimeObligationSnapshot, type ShadowEvaluators, type ShadowObservationRecord, type ShadowObservationReport, ShadowObserver, type ShadowObserverOptions } from './shadow-observation.js';
/**
 * Live host-side shadow differential adapter. Host trigger and decision points
 * hand it pure legacy/runtime evaluators; the adapter records bounded in-memory
 * parity only and never invokes reviewers, publishes evidence, mutates authority
 * or writes files.
 */
export declare const SHADOW_PARITY_ARTIFACT_VERSION = 1;
export declare const SHADOW_PARITY_ARTIFACT_KIND = "workflows-shadow-parity";
export interface ShadowHostOptions extends ShadowObserverOptions {
    /** Reuse an existing bounded observer instead of constructing one. */
    readonly observer?: ShadowObserver;
}
export interface ShadowParityArtifact {
    readonly v: typeof SHADOW_PARITY_ARTIFACT_VERSION;
    readonly kind: typeof SHADOW_PARITY_ARTIFACT_KIND;
    readonly at: number;
    readonly report: ShadowObservationReport;
    readonly downgrade?: DowngradeAssessment;
}
export interface ShadowParityArtifactOptions {
    readonly at?: number;
    readonly downgrade?: DowngradeAssessment;
}
export interface ShadowRollbackAssessment {
    /** True only when shadow parity is verified with no drift and no evaluator failures. */
    readonly ownershipSwitchAllowed: boolean;
    readonly parityVerified: boolean;
    readonly parityBlockers: readonly string[];
    /** Fail-closed readiness of unfinished durable runtime obligations for downgrade. */
    readonly downgrade: DowngradeAssessment;
}
export interface ShadowParityArtifactParseResult {
    readonly artifact?: ShadowParityArtifact;
    readonly error?: string;
}
/**
 * Bounded in-memory host adapter over ShadowObserver. Every evaluator is
 * synchronous and pure; a throw, thenable or malformed outcome is recorded as a
 * failure instead of reaching the host trigger/decision path.
 */
export declare class ShadowHost {
    private readonly observer;
    private readonly now;
    constructor(options?: ShadowHostOptions);
    /** Record one trigger point evaluation; never throws into the host path. */
    observeTrigger<E extends {
        readonly eventId: string;
    }>(point: string, event: E, evaluators: ShadowEvaluators<E>): ShadowObservationRecord | undefined;
    /** Record one gate/decision point evaluation; never throws into the host path. */
    observeDecision<E extends {
        readonly eventId: string;
    }>(point: string, event: E, evaluators: ShadowEvaluators<E>): ShadowObservationRecord | undefined;
    records(): readonly ShadowObservationRecord[];
    report(): ShadowObservationReport;
    clear(): void;
    /** Stable serializable artifact of the current bounded in-memory parity report. */
    artifact(options?: ShadowParityArtifactOptions): ShadowParityArtifact;
    serialize(options?: ShadowParityArtifactOptions): string;
    /** Downgrade readiness of unfinished durable obligations; never mutates them. */
    downgrade(obligations: RuntimeObligationSnapshot): DowngradeAssessment;
    /** Combine live shadow parity with downgrade readiness for ownership switch/rollback. */
    assessRollback(obligations: RuntimeObligationSnapshot): ShadowRollbackAssessment;
    private record;
}
/**
 * Fail-closed ownership-switch and rollback assessment. Switching ownership to
 * runtime needs verified parity; downgrading needs every durable runtime
 * obligation settled or an explicit controlled recovery.
 */
export declare function assessShadowRollback(report: ShadowObservationReport, obligations: RuntimeObligationSnapshot): ShadowRollbackAssessment;
export declare function shadowParityArtifact(report: ShadowObservationReport, options?: ShadowParityArtifactOptions): ShadowParityArtifact;
/** Canonical JSON with sorted keys and one trailing newline, stable across runs. */
export declare function serializeShadowParityArtifact(artifact: ShadowParityArtifact): string;
export declare function parseShadowParityArtifact(json: string): ShadowParityArtifactParseResult;
