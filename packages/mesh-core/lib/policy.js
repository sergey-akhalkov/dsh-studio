/** Pluggable authorization policy hook for replicated mesh commands. */
export function policyOk() {
    return { ok: true };
}
export function policyFailure(code, message) {
    return { ok: false, code, message };
}
/** An explicit policy for legacy enrollment paths that authorize outside owner proofs. */
export function allowAllPolicy(name) {
    return {
        name,
        authorizeIngress: () => policyOk(),
        authorizeApply: () => policyOk(),
    };
}
