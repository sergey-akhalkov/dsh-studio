/**
 * Neutral, read-only evidence contracts shared by internal consumers.
 * Nothing in this file carries message text, tool arguments, machine paths in
 * responses, credentials, or commercial terms.
 */
export function observedAbsent() {
    return { status: 'absent' };
}
export function observedInvalid(reason) {
    return { status: 'invalid', reason };
}
export function observedValue(value) {
    return { status: 'value', value };
}
/** Whether an observation carries a usable value. */
export function isObserved(value) {
    return value.status === 'value';
}
export const USAGE_COMPONENTS = [
    'inputTokens',
    'cacheReadTokens',
    'cacheWriteTokens',
    'outputTokens',
];
