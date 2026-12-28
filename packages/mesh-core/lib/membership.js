/** Replicated cluster membership: voter/worker roles and membership change context. */
import { isRecord } from './guards.js';
const MEMBERSHIP_CHANGE_KINDS = [
    'voter.add',
    'voter.remove',
    'worker.add',
    'worker.remove',
];
export function workersOf(config) {
    return config.workers ?? [];
}
export function isVoter(config, nodeId) {
    return config.voters.includes(nodeId);
}
export function isWorker(config, nodeId) {
    return workersOf(config).includes(nodeId);
}
export function membershipRoleOf(config, nodeId) {
    const voter = isVoter(config, nodeId);
    const worker = isWorker(config, nodeId);
    if (voter && worker)
        return 'both';
    if (voter)
        return 'voter';
    if (worker)
        return 'worker';
    return undefined;
}
function isEndpoint(value) {
    return (isRecord(value) &&
        typeof value.host === 'string' &&
        value.host.length > 0 &&
        typeof value.port === 'number' &&
        Number.isSafeInteger(value.port) &&
        value.port >= 1 &&
        value.port <= 65535);
}
export function isMembershipChange(value) {
    if (!isRecord(value))
        return false;
    if (typeof value.kind !== 'string' ||
        !MEMBERSHIP_CHANGE_KINDS.includes(value.kind)) {
        return false;
    }
    if (typeof value.nodeId !== 'string' || value.nodeId.length === 0)
        return false;
    if (value.endpoint !== undefined && !isEndpoint(value.endpoint))
        return false;
    return true;
}
export function cloneMembershipChange(change) {
    return {
        kind: change.kind,
        nodeId: change.nodeId,
        ...(change.endpoint === undefined
            ? {}
            : { endpoint: { host: change.endpoint.host, port: change.endpoint.port } }),
        ...(change.authorization === undefined ? {} : { authorization: change.authorization }),
    };
}
