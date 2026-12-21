/**
 * Shared explicit cybersecurity-policy refusal facts. The native DSH local
 * child diagnostic is the only trusted provider form; the persisted record
 * error is an engine-generated canonical prefix, never arbitrary prose.
 */
export declare const CYBER_POLICY_CODE = "CYBER_POLICY";
export declare const CYBER_POLICY_ERROR_PREFIX = "CYBER_POLICY: the provider refused this review under its cybersecurity policy";
/** Whether a trusted native result diagnostic explicitly names CYBER_POLICY. */
export declare function isCyberPolicyDiagnostic(value: unknown): boolean;
/** Render the native DSH failure diagnostic for an explicit structured code. */
export declare function cyberPolicyDiagnostic(code: unknown, status?: unknown): string | undefined;
/** The engine-generated bounded error persisted on a policy refusal record. */
export declare function cyberPolicyError(error: string): string;
/**
 * Confirmed policy refusal diagnostics kept on the failed run when an
 * exceptional round preserves a prior blocking record byte-for-byte.
 */
export interface PolicyRefusalEvidence {
    readonly code: typeof CYBER_POLICY_CODE;
    readonly error: string;
    readonly reviewer: string;
    readonly attempts: number;
    readonly digest: string;
    readonly inputDigest?: string;
    readonly scopeDigest?: string;
    readonly recordPath: string;
    readonly recordDigest: string;
    readonly recordFingerprint: string;
    readonly covered: readonly string[];
}
/** Whether text is the engine-generated canonical policy refusal error. */
export declare function isCyberPolicyErrorText(value: unknown): boolean;
/** A stable content fingerprint binding run evidence to the preserved record. */
export declare function policyRecordFingerprint(record: unknown): string;
/** Extract a confirmed policy refusal error from an attempt failure. */
export declare function cyberPolicyFailureError(error: unknown): string | undefined;
/** Whether a persisted review record is a canonical confirmed policy refusal. */
export declare function isCyberPolicyRecord(record: {
    readonly verdict?: unknown;
    readonly failureClass?: unknown;
    readonly error?: unknown;
}): boolean;
/** The bounded operator explanation for a confirmed refusal record. */
export declare function cyberPolicyGuidance(input: {
    readonly change: string;
    readonly unit: string;
    readonly reviewer?: string;
    readonly digest: string;
    readonly recordPath: string;
    readonly runId?: string;
}): string;
/** One host-owned, single-use policy recovery authorization's binding facts. */
export interface PolicyRecoveryBinding {
    readonly workspace: string;
    readonly change: string;
    readonly rule: string;
    readonly recordPath: string;
    readonly recordDigest: string;
    readonly recordError: string;
    readonly inputDigest: string;
    readonly reviewerFingerprint: string;
}
/** The reviewer identity a recovery confirmation binds, separate from its routing. */
export declare function policyReviewerFingerprint(reviewer: {
    readonly id: string;
    readonly provider: string;
    readonly model?: string;
    readonly reasoningEffort?: string;
    readonly agentOptions?: Readonly<Record<string, unknown>>;
}): string;
/** The exact refusal and activation binding an operator confirmation covers. */
export declare function policyRecoveryBindingKey(binding: PolicyRecoveryBinding): string;
/** Host-lifetime, single-use, in-memory confirmation records. */
export interface PolicyRecoveryStore {
    /** Remember one deliberate operator confirmation for the exact binding. */
    authorize(binding: PolicyRecoveryBinding): void;
    /** Bind one unbound confirmation to the round it admitted. */
    bind(binding: PolicyRecoveryBinding, runId: string): boolean;
    /**
     * Whether an unconsumed confirmation matches this refusal. Without `runId`
     * only an unbound confirmation matches an admission check; with `runId` only
     * the confirmation bound to that admitted round matches the dispatch.
     */
    match(binding: PolicyRecoveryBinding, runId?: string): boolean;
    /** Atomically consume one matching confirmation immediately before dispatch. */
    consume(binding: PolicyRecoveryBinding, runId?: string): boolean;
    /** Whether one admitted run carries a bound recovery authorization. */
    boundTo(runId: string): boolean;
    /** Discard a confirmation that could not be dispatched. */
    revoke(binding: PolicyRecoveryBinding, runId?: string): void;
}
export declare function createPolicyRecoveryStore(): PolicyRecoveryStore;
