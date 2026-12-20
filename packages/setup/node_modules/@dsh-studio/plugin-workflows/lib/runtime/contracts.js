/** Shared wire contracts for the zero-latency Workflows runtime. No I/O in this module. */
export const RUNTIME_CONTRACT_VERSION = 1;
export const MAX_EVENT_PAYLOAD_BYTES = 4096;
export const MAX_EVENT_TEXT_LENGTH = 1024;
export const PRIORITY = {
    requiredEvent: 0,
    gateOrCancel: 1,
    admissionOrPublish: 2,
    snapshotOrDigest: 3,
    reconciliationOrRetention: 4,
};
/** Pure structural check; it never inspects the filesystem. */
export function validateWorkflowEvent(value) {
    if (typeof value !== 'object' || value === null)
        return undefined;
    const event = value;
    if (event.v !== RUNTIME_CONTRACT_VERSION)
        return undefined;
    if (!nonEmptyString(event.eventId) || !nonEmptyString(event.producerId))
        return undefined;
    if (!nonNegativeInteger(event.producerEpoch) || !nonNegativeInteger(event.sequence))
        return undefined;
    if (!nonEmptyString(event.workspaceId) || typeof event.kind !== 'string')
        return undefined;
    if (typeof event.observedAt !== 'number' || !Number.isFinite(event.observedAt))
        return undefined;
    if (event.sessionId !== undefined && !nonEmptyString(event.sessionId))
        return undefined;
    if (event.turnId !== undefined && !nonEmptyString(event.turnId))
        return undefined;
    if (event.stepId !== undefined && !nonEmptyString(event.stepId))
        return undefined;
    if (typeof event.payload !== 'object' || event.payload === null || Array.isArray(event.payload))
        return undefined;
    if (!compactPayload(event.payload))
        return undefined;
    if (event.dedupeKey !== undefined && !nonEmptyString(event.dedupeKey))
        return undefined;
    return event;
}
function nonEmptyString(value) {
    return typeof value === 'string' && value.length > 0 && value.length <= MAX_EVENT_TEXT_LENGTH;
}
function nonNegativeInteger(value) {
    return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}
function compactPayload(payload) {
    for (const [key, value] of Object.entries(payload)) {
        if (key.length === 0 || key.length > 128)
            return false;
        if (Array.isArray(value)) {
            if (value.length > 128)
                return false;
            if (!value.every((entry) => compactPrimitive(entry)))
                return false;
        }
        else if (!compactPrimitive(value))
            return false;
    }
    return true;
}
function compactPrimitive(value) {
    if (value === null)
        return true;
    if (typeof value === 'boolean')
        return true;
    if (typeof value === 'number')
        return Number.isFinite(value);
    return typeof value === 'string' && value.length <= MAX_EVENT_TEXT_LENGTH;
}
/** Returns false for absent, expired, or boundary-mismatched decisions. */
export function preparedDecisionAllows(decision, request) {
    if (decision === undefined)
        return false;
    if (decision.verdict !== 'ALLOW')
        return false;
    if (decision.expiresAt <= request.now)
        return false;
    if (decision.scopeId !== request.scopeId || decision.operation !== request.operation)
        return false;
    if (decision.operationFingerprint !== request.operationFingerprint)
        return false;
    if (decision.authorizationId === undefined || decision.authorizationId === '')
        return false;
    const expected = request.boundaries;
    const actual = decision.boundaries;
    return (actual.runtimeEpoch === expected.runtimeEpoch &&
        actual.workspaceGeneration === expected.workspaceGeneration &&
        actual.definitionsRevision === expected.definitionsRevision &&
        actual.storeRevision === expected.storeRevision &&
        actual.changeRevision === expected.changeRevision &&
        actual.evidenceRevision === expected.evidenceRevision &&
        actual.ownerFrontier === expected.ownerFrontier &&
        actual.evaluatedThrough >= expected.evaluatedThrough);
}
export function submittedReceipt(requestId, runId) {
    return {
        ok: true,
        requestId,
        status: 'submitted',
        durable: false,
        phase: 'queued',
        ...(runId === undefined ? {} : { runId }),
    };
}
export function acceptedReceipt(requestId, runId, phase) {
    return { ok: true, requestId, status: 'accepted', durable: true, phase, runId };
}
