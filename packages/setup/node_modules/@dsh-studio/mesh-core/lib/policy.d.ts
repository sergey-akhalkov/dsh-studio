/** Pluggable authorization policy hook for replicated mesh commands. */
export type PolicyResult = {
    readonly ok: true;
} | {
    readonly ok: false;
    readonly code: string;
    readonly message: string;
};
/**
 * A plugin supplies the policy for its own commands. The mesh core never
 * imposes owner-device proofs on a plugin whose policy does not require them.
 */
export interface MeshAuthorizationPolicy<TCommand = unknown, TState = unknown> {
    readonly name: string;
    authorizeIngress(command: TCommand, state: TState, now: number): PolicyResult | Promise<PolicyResult>;
    authorizeApply(command: TCommand, state: TState): PolicyResult | Promise<PolicyResult>;
}
export declare function policyOk(): PolicyResult;
export declare function policyFailure(code: string, message: string): PolicyResult;
/** An explicit policy for legacy enrollment paths that authorize outside owner proofs. */
export declare function allowAllPolicy<TCommand = unknown, TState = unknown>(name: string): MeshAuthorizationPolicy<TCommand, TState>;
