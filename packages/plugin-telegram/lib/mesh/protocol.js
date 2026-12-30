/** RPC methods served by a Connector on every machine. */
export const CONNECTOR_METHODS = [
    'connector.status',
    'connector.list',
    'connector.create',
    'connector.prompt',
    'connector.stop',
];
/** RPC methods served by the active Hub. */
export const HUB_METHODS = [
    'hub.events',
    'hub.fileShare',
    'hub.interactionReport',
    'hub.interactionPoll',
    'hub.interactionClose',
    'hub.heartbeat',
];
/** Initial empty replicated state. */
export function emptyHubState() {
    return {
        schema: 1,
        pendingUpdates: [],
        consumedUpdateIds: [],
        pendingEvents: [],
        seenEventIds: [],
        topics: {},
        supersededTopics: [],
        interactions: {},
        actions: {},
        outbox: [],
        completedOutboxIds: [],
        attention: [],
        drafts: {},
    };
}
/** Stable topic key. */
export function topicKey(nodeId, sessionId) {
    return `${nodeId}\u0000${sessionId}`;
}
/** Trim a session title; blank titles are treated as absent. */
export function sessionTitleOf(title) {
    const clean = title?.replace(/\s+/g, ' ').trim();
    return clean === undefined || clean === '' ? undefined : clean;
}
/** Short readable suffix without the opaque `session-` UUID prefix. */
export function shortSessionId(sessionId) {
    const bare = sessionId.startsWith('session-') ? sessionId.slice('session-'.length) : sessionId;
    return bare.slice(0, 8) || 'unknown';
}
/** Human-readable fallback when DSH has not produced a session title yet. */
export function sessionFallbackTitle(sessionId) {
    return `Session ${shortSessionId(sessionId)}`;
}
/** Resolve a display label without ever showing the bare `session-` prefix. */
export function sessionDisplayTitle(sessionId, title) {
    return sessionTitleOf(title) ?? sessionFallbackTitle(sessionId);
}
/** Titles that may still be replaced by DSH once a real title exists. */
export function isProvisionalSessionTitle(sessionId, title) {
    const clean = sessionTitleOf(title);
    return (clean === undefined ||
        clean.startsWith('New session') ||
        clean === sessionFallbackTitle(sessionId) ||
        clean === `Session ${sessionId.slice(0, 8)}`);
}
/** Stable interaction key. */
export function interactionKey(nodeId, callRef) {
    return `${nodeId}\u0000${callRef}`;
}
