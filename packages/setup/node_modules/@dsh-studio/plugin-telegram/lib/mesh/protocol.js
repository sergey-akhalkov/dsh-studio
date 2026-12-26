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
/** Stable interaction key. */
export function interactionKey(nodeId, callRef) {
    return `${nodeId}\u0000${callRef}`;
}
