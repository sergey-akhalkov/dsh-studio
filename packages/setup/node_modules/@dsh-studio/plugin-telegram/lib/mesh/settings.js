/** Machine-local LAN mesh settings. Secrets stay in the profile or TLS files, never in state. */
import { readFileSync } from 'node:fs';
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function positiveInt(value) {
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}
/** Validate the machine-local config without touching the network or filesystem. */
export function resolveMeshConfig(value, nodeId) {
    if (!isRecord(value))
        return { kind: 'invalid', reason: 'mesh must be an object' };
    const host = value.listenHost;
    const port = value.listenPort;
    if (typeof host !== 'string' || host.trim() === '')
        return { kind: 'invalid', reason: 'mesh.listenHost is required' };
    if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
        return { kind: 'invalid', reason: 'mesh.listenPort must be an integer from 1 to 65535' };
    }
    for (const key of ['caFile', 'certFile', 'keyFile']) {
        if (typeof value[key] !== 'string' || value[key].trim() === '') {
            return { kind: 'invalid', reason: `mesh.${key} is required` };
        }
    }
    if (!Array.isArray(value.peers))
        return { kind: 'invalid', reason: 'mesh.peers must be an array' };
    const peers = [];
    const ids = new Set([nodeId]);
    for (const [index, raw] of value.peers.entries()) {
        if (!isRecord(raw))
            return { kind: 'invalid', reason: `mesh.peers[${index}] must be an object` };
        const id = raw.id;
        const rawHost = raw.host;
        const rawPort = raw.port;
        if (typeof id !== 'string' || id.length === 0 || id.length > 64) {
            return { kind: 'invalid', reason: `mesh.peers[${index}].id is invalid` };
        }
        if (ids.has(id))
            return { kind: 'invalid', reason: `duplicate or local peer id: ${id}` };
        ids.add(id);
        if (typeof rawHost !== 'string' || rawHost.trim() === '') {
            return { kind: 'invalid', reason: `mesh.peers[${index}].host is required` };
        }
        if (!Number.isSafeInteger(rawPort) || rawPort < 1 || rawPort > 65535) {
            return { kind: 'invalid', reason: `mesh.peers[${index}].port is invalid` };
        }
        peers.push({ id, host: rawHost.trim(), port: rawPort });
    }
    const optional = [
        ['heartbeatIntervalMs', 'heartbeatIntervalMs'],
        ['electionTimeoutMs', 'electionTimeoutMs'],
        ['leaseDurationMs', 'leaseDurationMs'],
        ['handoffDelayMs', 'handoffDelayMs'],
        ['rpcTimeoutMs', 'rpcTimeoutMs'],
        ['pollTimeoutSec', 'pollTimeoutSec'],
        ['questionTtlMs', 'questionTtlMs'],
        ['approvalWaitMs', 'approvalWaitMs'],
        ['failoverTimeoutMs', 'failoverTimeoutMs'],
    ];
    const timings = {};
    for (const [key, label] of optional) {
        if (value[key] === undefined)
            continue;
        const parsed = positiveInt(value[key]);
        if (parsed === undefined)
            return { kind: 'invalid', reason: `mesh.${label} must be a positive integer` };
        timings[key] = parsed;
    }
    const label = typeof value.label === 'string' && value.label.trim() !== '' ? value.label.trim() : undefined;
    const stateDir = typeof value.stateDir === 'string' && value.stateDir.trim() !== ''
        ? value.stateDir.trim()
        : undefined;
    return {
        kind: 'valid',
        config: {
            listenHost: host.trim(),
            listenPort: port,
            peers,
            caFile: value.caFile,
            certFile: value.certFile,
            keyFile: value.keyFile,
            ...(label === undefined ? {} : { label }),
            ...(stateDir === undefined ? {} : { stateDir }),
            ...timings,
        },
    };
}
/** Load PEM files only when this is a voting Hub candidate; files are machine-local. */
export function loadMeshTls(config) {
    return {
        ca: readFileSync(config.caFile),
        cert: readFileSync(config.certFile),
        key: readFileSync(config.keyFile),
    };
}
/** Every configured node is both a Connector and a Hub voter. */
export function meshPeers(config) {
    return config.peers.map((peer) => ({ id: peer.id, host: peer.host, port: peer.port }));
}
/** Stable voter set: local node plus every configured peer. */
export function meshVoters(nodeId, config) {
    return [nodeId, ...config.peers.map((peer) => peer.id)];
}
/** Quorum for the fixed voter set. */
export function meshQuorum(voters) {
    return Math.floor(voters.length / 2) + 1;
}
