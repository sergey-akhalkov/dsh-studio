import { createHash } from 'node:crypto';
export const DEFAULT_CAPABILITIES = {
    issueComments: true,
    editOwnComment: true,
    threadedReplies: false,
    labels: true,
    labelEvents: true,
    pullRequests: true,
    mergeObservation: true,
    artifacts: false,
    htmlArtifacts: false,
    reactions: false,
};
export class ProviderError extends Error {
    code;
    definite;
    status;
    retryAfterMs;
    constructor(code, message, definite, status, retryAfterMs) {
        super(message);
        this.code = code;
        this.definite = definite;
        this.status = status;
        this.retryAfterMs = retryAfterMs;
        this.name = 'ProviderError';
    }
}
const MARKER_PREFIX = '<!-- dsh-openspec-issues:';
const MARKER_SUFFIX = ' -->';
export function markerFor(id) {
    if (id.includes('-->') || id.includes('\0'))
        throw new Error('invalid marker id');
    return `${MARKER_PREFIX}${id}${MARKER_SUFFIX}`;
}
export function markerOf(text) {
    const start = text.indexOf(MARKER_PREFIX);
    if (start === -1)
        return undefined;
    const end = text.indexOf(MARKER_SUFFIX, start + MARKER_PREFIX.length);
    if (end === -1)
        return undefined;
    return text.slice(start + MARKER_PREFIX.length, end);
}
export function hasMarker(text, marker) {
    return text.includes(marker);
}
export function withMarker(body, marker) {
    return body.includes(marker) ? body : `${body.trimEnd()}\n\n${marker}`;
}
export function revisionOf(id, body, updatedAt, context) {
    const hash = createHash('sha256')
        .update(id)
        .update('\0')
        .update(updatedAt)
        .update('\0')
        .update(body);
    if (context !== undefined && context !== '')
        hash.update('\0').update(context);
    return hash.digest('hex');
}
export function isRateLimitStatus(status, headers) {
    return (status === 429 ||
        (status === 403 &&
            (headers['x-ratelimit-remaining'] === '0' || headers['retry-after'] !== undefined)));
}
