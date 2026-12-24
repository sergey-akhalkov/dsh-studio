import { createHash } from 'node:crypto';
/**
 * Shared explicit cybersecurity-policy refusal facts. The native DSH local
 * child diagnostic is the only trusted provider form; the persisted record
 * error is an engine-generated canonical prefix, never arbitrary prose.
 */
export const CYBER_POLICY_CODE = 'CYBER_POLICY';
export const CYBER_POLICY_ERROR_PREFIX = 'CYBER_POLICY: the provider refused this review under its cybersecurity policy';
const NATIVE_POLICY_DIAGNOSTIC = /^Subagent failure \(code: CYBER_POLICY(?:; HTTP status: \d{3})?\)$/u;
/** Whether a trusted native result diagnostic explicitly names CYBER_POLICY. */
export function isCyberPolicyDiagnostic(value) {
    return typeof value === 'string' && NATIVE_POLICY_DIAGNOSTIC.test(value.trim());
}
/** Render the native DSH failure diagnostic for an explicit structured code. */
export function cyberPolicyDiagnostic(code, status) {
    if (code !== CYBER_POLICY_CODE)
        return undefined;
    const statusText = typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599
        ? `; HTTP status: ${String(status)}`
        : '';
    return `Subagent failure (code: ${CYBER_POLICY_CODE}${statusText})`;
}
/** The engine-generated bounded error persisted on a policy refusal record. */
export function cyberPolicyError(error) {
    return `${CYBER_POLICY_ERROR_PREFIX} (${error}); no approval was produced; inspect the requested objective, authorized scope, expected behavior, and supporting evidence before a revised review or operator-confirmed recovery`;
}
/** Whether text is the engine-generated canonical policy refusal error. */
export function isCyberPolicyErrorText(value) {
    return typeof value === 'string' && value.startsWith(CYBER_POLICY_ERROR_PREFIX);
}
/** A stable content fingerprint binding run evidence to the preserved record. */
export function policyRecordFingerprint(record) {
    return createHash('sha256').update(JSON.stringify(record)).digest('hex');
}
/** Extract a confirmed policy refusal error from an attempt failure. */
export function cyberPolicyFailureError(error) {
    if (typeof error === 'string') {
        if (isCyberPolicyErrorText(error))
            return error;
        return isCyberPolicyDiagnostic(error) ? cyberPolicyError(error) : undefined;
    }
    if (typeof error !== 'object' || error === null)
        return undefined;
    const providerMessage = error.providerMessage;
    if (typeof providerMessage === 'string' && isCyberPolicyDiagnostic(providerMessage)) {
        return cyberPolicyError(providerMessage);
    }
    if (!(error instanceof Error))
        return undefined;
    const message = error.message;
    if (isCyberPolicyErrorText(message))
        return message;
    return isCyberPolicyDiagnostic(message) ? cyberPolicyError(message) : undefined;
}
/** Whether a persisted review record is a canonical confirmed policy refusal. */
export function isCyberPolicyRecord(record) {
    return (record.verdict === 'ERROR' &&
        record.failureClass === 'permission' &&
        isCyberPolicyErrorText(record.error));
}
/** The bounded operator explanation for a confirmed refusal record. */
export function cyberPolicyGuidance(input) {
    return `CYBER_POLICY permission refusal for ${input.change} ${input.unit}${input.reviewer === undefined ? '' : ` by reviewer "${input.reviewer}"`}: the provider refused review (digest ${input.digest}, record ${input.recordPath}); no approval was produced and unchanged redispatch is suspended. A revised eligible review or operator-confirmed /workflows retry-policy ${input.runId ?? '<runId>'} after external resolution can start a new round. Inspect the objective, scope, expected behavior, and evidence; the exact trigger is unknown and provider classification is external.`;
}
/** The reviewer identity a recovery confirmation binds, separate from its routing. */
export function policyReviewerFingerprint(reviewer) {
    return JSON.stringify([
        reviewer.id,
        reviewer.provider,
        reviewer.model ?? null,
        reviewer.reasoningEffort ?? null,
        reviewer.agentOptions ?? null,
    ]);
}
/** The exact refusal and activation binding an operator confirmation covers. */
export function policyRecoveryBindingKey(binding) {
    return JSON.stringify([
        binding.workspace,
        binding.change,
        binding.rule,
        binding.recordPath,
        binding.recordDigest,
        binding.recordError,
        binding.inputDigest,
        binding.reviewerFingerprint,
    ]);
}
export function createPolicyRecoveryStore() {
    const authorizations = [];
    const matches = (entry, key, runId) => entry.key === key && (runId === undefined ? entry.runId === undefined : entry.runId === runId);
    const remove = (key, runId) => {
        const index = authorizations.findIndex((entry) => matches(entry, key, runId));
        if (index < 0)
            return false;
        authorizations.splice(index, 1);
        return true;
    };
    return {
        authorize(binding) {
            authorizations.push({ key: policyRecoveryBindingKey(binding) });
        },
        bind(binding, runId) {
            const key = policyRecoveryBindingKey(binding);
            const entry = authorizations.find((candidate) => matches(candidate, key));
            if (entry === undefined)
                return false;
            entry.runId = runId;
            return true;
        },
        match(binding, runId) {
            const key = policyRecoveryBindingKey(binding);
            return authorizations.some((entry) => matches(entry, key, runId));
        },
        consume(binding, runId) {
            return remove(policyRecoveryBindingKey(binding), runId);
        },
        boundTo(runId) {
            return authorizations.some((entry) => entry.runId === runId);
        },
        revoke(binding, runId) {
            remove(policyRecoveryBindingKey(binding), runId);
        },
    };
}
