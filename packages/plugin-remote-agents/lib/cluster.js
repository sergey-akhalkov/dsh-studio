/**
 * Remote-agents Host cluster service.
 *
 * Owns this PC's node identity, trust roster, activation state, owner-device
 * authority and the replicated Raft membership/owner-trust state. It never
 * holds an owner private key or a silent signing API: owner authority is a
 * public key in replicated state and proofs are verified through an injected
 * `OwnerProofVerifier`. Node identity private keys stay in owner-protected
 * files under the configured state directory and are never exposed in status
 * or admin responses.
 *
 * WebAuthn registration/assertion acceptance (platform authenticator
 * ceremony, user-verification flags and origin binding on the browser side) is
 * delegated to the Client acceptance in task 4.8. The Host validates the
 * registration fields, `userVerified`, rpId/origin and can additionally call an
 * injected `OwnerRegistrationVerifier`.
 */
import { createPrivateKey, createPublicKey, randomBytes, randomUUID, sign } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync, } from 'node:fs';
import { join } from 'node:path';
import { applyOwnerTrustCommand, bootstrapOwnerTrust, confirmJoiner, consumeOwnerProof, createJoinRequest, deriveNodeFingerprint, derivePairingCode, emptyOwnerTrustState, FileRaftStorage, generateNodeIdentity, isMembershipChange, isRecord, OwnerAuthorityError, ownerPayloadHash, ownerTrustCommandBinding, PairingError, policyFailure, policyOk, RAFT_STATE_FORMAT, RAFT_STATE_VERSION, RaftError, RaftNode, readClusterSetupStatus, TrustRegistry, verifyNodeCredential, verifyOwnerProofAtApply, verifyOwnerProofAtIngress, writeClusterSetupStatus, } from '@dsh-studio/mesh-core';
const SCHEMA = 1;
const ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
const CLUSTER_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;
const DEFAULT_INVITATION_TTL_MS = 10 * 60_000;
const OPTIONAL_BINDING_FIELDS = [
    'requestId',
    'taskId',
    'sessionId',
    'toolCallId',
    'leaderTerm',
    'leaderEpoch',
];
export const LOCAL_OWNER_UI = Object.freeze({ kind: 'local-owner-ui' });
export class ClusterError extends Error {
    code;
    name = 'ClusterError';
    constructor(code, message, options) {
        super(message, options);
        this.code = code;
    }
}
export function initialClusterState(clusterId) {
    return {
        schema: 1,
        clusterId,
        ownerTrust: emptyOwnerTrustState(clusterId),
        revokedNodes: [],
    };
}
function randomId() {
    return randomBytes(12).toString('hex');
}
function isValidNodeId(value) {
    return typeof value === 'string' && ID_PATTERN.test(value);
}
function isNetworkPort(value, allowZero) {
    return (typeof value === 'number' &&
        Number.isSafeInteger(value) &&
        value <= 65535 &&
        (allowZero ? value >= 0 : value >= 1));
}
function isValidPsk(value) {
    if (typeof value !== 'string' || value.length === 0 || value.length > 2048)
        return false;
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value))
        return false;
    const bytes = Buffer.from(value, 'base64');
    return bytes.length >= 16 && bytes.length <= 1024;
}
function uniqueIds(value, label) {
    const result = [];
    for (const item of value) {
        if (!isValidNodeId(item)) {
            throw new ClusterError('invalid-config', `joined ${label} id is invalid`);
        }
        if (result.includes(item)) {
            throw new ClusterError('invalid-config', `joined ${label} id is duplicated`);
        }
        result.push(item);
    }
    return result;
}
function toClusterError(error, fallback) {
    if (error instanceof ClusterError)
        return error;
    if (error instanceof PairingError) {
        return new ClusterError(error.code, error.message, { cause: error });
    }
    if (error instanceof OwnerAuthorityError) {
        return new ClusterError(error.code, error.message, { cause: error });
    }
    if (error instanceof RaftError) {
        return new ClusterError(error.code, error.message, { cause: error });
    }
    return new ClusterError(fallback, error instanceof Error ? error.message : 'cluster operation failed', { cause: error });
}
function isDefiniteAdmissionFailure(error) {
    const code = error instanceof ClusterError
        ? error.code
        : isRecord(error) && typeof error.code === 'string'
            ? error.code
            : undefined;
    if (code === undefined)
        return false;
    return new Set([
        'confirmation-required',
        'confirmation-mismatch',
        'confirmation-invalid',
        'invitation-expired',
        'invitation-used',
        'invalid-invitation',
        'already-trusted',
        'owner-proof-required',
        'invalid-proof',
        'binding-mismatch',
        'unknown-owner-device',
        'proof-expired',
        'proof-not-yet-valid',
        'proof-replayed',
        'not-leader',
        'not-configured',
        'admin-forbidden',
        'admin-unavailable',
        'invalid-request',
        'invalid-config',
        'not-trusted',
        'already-configured',
        'owner-ui-required',
        'local-confirmation-required',
        'cluster-mismatch',
        'membership-failed',
    ]).has(code);
}
function isOwnerProof(value) {
    if (!isRecord(value))
        return false;
    return (value.version === 1 &&
        typeof value.proofId === 'string' &&
        value.proofId !== '' &&
        typeof value.nonce === 'string' &&
        value.nonce !== '' &&
        typeof value.credentialId === 'string' &&
        value.credentialId !== '' &&
        typeof value.action === 'string' &&
        value.action !== '' &&
        typeof value.targetNode === 'string' &&
        value.targetNode !== '' &&
        typeof value.payloadHash === 'string' &&
        value.payloadHash !== '' &&
        typeof value.issuedAt === 'number' &&
        Number.isFinite(value.issuedAt) &&
        typeof value.expiresAt === 'number' &&
        Number.isFinite(value.expiresAt) &&
        value.expiresAt > value.issuedAt &&
        typeof value.userVerified === 'boolean' &&
        typeof value.signature === 'string' &&
        value.signature !== '');
}
function proofFromAuthorization(authorization) {
    return isOwnerProof(authorization) ? authorization : undefined;
}
/** Canonical owner-proof binding for an elementary membership change. */
export function membershipProofBinding(clusterId, change) {
    return {
        action: change.kind,
        targetNode: change.nodeId,
        payloadHash: ownerPayloadHash({
            clusterId,
            kind: change.kind,
            nodeId: change.nodeId,
            ...(change.endpoint === undefined
                ? {}
                : { endpoint: { host: change.endpoint.host, port: change.endpoint.port } }),
        }),
    };
}
/** Canonical owner-proof binding for revoking a node. */
export function nodeRevokeProofBinding(clusterId, nodeId) {
    return {
        action: 'node.revoke',
        targetNode: nodeId,
        payloadHash: ownerPayloadHash({ clusterId, kind: 'node.revoke', nodeId }),
    };
}
function bindingMatches(proof, binding) {
    if (proof.action !== binding.action ||
        proof.targetNode !== binding.targetNode ||
        proof.payloadHash !== binding.payloadHash) {
        return false;
    }
    for (const field of OPTIONAL_BINDING_FIELDS) {
        if (proof[field] !== binding[field])
            return false;
    }
    return true;
}
function policyFailureFrom(error) {
    if (error instanceof OwnerAuthorityError) {
        return policyFailure(error.code, error.message);
    }
    return policyFailure('owner-authority-error', 'owner authority check failed');
}
/**
 * Membership policy for proof-carrying cluster changes. Ingress checks expiry
 * against the injected wall clock; apply never reads local wall time.
 */
export function createRemoteAgentsMembershipPolicy(config, verifier) {
    async function authorize(change, state, now) {
        const proof = proofFromAuthorization(change.authorization);
        if (proof === undefined) {
            return policyFailure('owner-proof-required', 'owner-device proof is required');
        }
        const removal = change.kind === 'voter.remove' || change.kind === 'worker.remove';
        if (proof.action === 'node.revoke') {
            if (!removal) {
                return policyFailure('binding-mismatch', 'owner proof is for another command');
            }
            const binding = nodeRevokeProofBinding(config.clusterId, change.nodeId);
            const alreadyRevoked = state.revokedNodes.some((item) => item.nodeId === change.nodeId);
            if (alreadyRevoked) {
                if (!bindingMatches(proof, binding) ||
                    proof.userVerified !== true ||
                    !state.ownerTrust.consumedProofIds.includes(proof.proofId)) {
                    return policyFailure('binding-mismatch', 'owner proof is for another command');
                }
                return policyOk();
            }
            try {
                if (now === undefined) {
                    await verifyOwnerProofAtApply(proof, binding, state.ownerTrust, config, verifier);
                }
                else {
                    await verifyOwnerProofAtIngress(proof, binding, state.ownerTrust, config, verifier, now);
                }
                return policyOk();
            }
            catch (error) {
                return policyFailureFrom(error);
            }
        }
        if (proof.action !== change.kind) {
            return policyFailure('binding-mismatch', 'owner proof is for another command');
        }
        const binding = membershipProofBinding(config.clusterId, change);
        try {
            if (now === undefined) {
                await verifyOwnerProofAtApply(proof, binding, state.ownerTrust, config, verifier);
            }
            else {
                await verifyOwnerProofAtIngress(proof, binding, state.ownerTrust, config, verifier, now);
            }
            return policyOk();
        }
        catch (error) {
            return policyFailureFrom(error);
        }
    }
    return {
        name: 'remote-agents-owner-membership',
        authorizeIngress: (change, state, now) => authorize(change, state, now),
        authorizeApply: (change, state) => authorize(change, state),
    };
}
function validateBootstrappedOwnerTrust(value, config) {
    if (!isRecord(value))
        return undefined;
    if (value.clusterId !== config.clusterId ||
        value.configured !== true ||
        value.revision !== 1 ||
        !Array.isArray(value.ownerDevices) ||
        value.ownerDevices.length !== 1 ||
        !Array.isArray(value.consumedProofIds) ||
        value.consumedProofIds.length !== 0) {
        return undefined;
    }
    const device = value.ownerDevices[0];
    if (!isRecord(device))
        return undefined;
    if (typeof device.credentialId !== 'string' ||
        device.credentialId.trim() === '' ||
        typeof device.publicKey !== 'string' ||
        device.publicKey.trim() === '' ||
        device.rpId !== config.rpId ||
        device.origin !== config.origin ||
        typeof device.addedAt !== 'number' ||
        !Number.isFinite(device.addedAt) ||
        (device.label !== undefined && typeof device.label !== 'string')) {
        return undefined;
    }
    return {
        clusterId: config.clusterId,
        configured: true,
        revision: 1,
        ownerDevices: [
            {
                credentialId: device.credentialId,
                publicKey: device.publicKey,
                rpId: device.rpId,
                origin: device.origin,
                ...(device.label === undefined ? {} : { label: device.label }),
                addedAt: device.addedAt,
            },
        ],
        consumedProofIds: [],
    };
}
/**
 * Deterministic reducer for the cluster trust slice. Apply-time verification
 * has no wall-clock input; rejected commands leave the state untouched.
 */
export async function applyClusterCommand(state, entry, config, verifier) {
    const command = entry.command;
    if (isRecord(command) && command.type === 'cluster.genesis') {
        if (entry.index !== 1 ||
            state.ownerTrust.configured ||
            state.ownerTrust.revision !== 0 ||
            state.ownerTrust.ownerDevices.length > 0 ||
            state.revokedNodes.length > 0) {
            return state;
        }
        if (command.clusterId !== config.clusterId || command.localConfirmation !== true) {
            return state;
        }
        const ownerTrust = validateBootstrappedOwnerTrust(command.ownerTrust, config);
        return ownerTrust === undefined ? state : { ...state, ownerTrust };
    }
    if (isRecord(command) && command.type === 'owner-trust') {
        const ownerCommand = command.command;
        if (!isRecord(ownerCommand))
            return state;
        try {
            const ownerTrust = await applyOwnerTrustCommand(state.ownerTrust, ownerCommand, config, verifier);
            return { ...state, ownerTrust };
        }
        catch {
            return state;
        }
    }
    if (isRecord(command) && command.type === 'node.revoke') {
        const nodeId = command.nodeId;
        const proof = command.proof;
        if (!isValidNodeId(nodeId) || !isOwnerProof(proof))
            return state;
        if (state.revokedNodes.some((item) => item.nodeId === nodeId))
            return state;
        const binding = nodeRevokeProofBinding(config.clusterId, nodeId);
        try {
            await verifyOwnerProofAtApply(proof, binding, state.ownerTrust, config, verifier);
            const ownerTrust = consumeOwnerProof(state.ownerTrust, proof.proofId);
            return {
                ...state,
                ownerTrust,
                revokedNodes: [
                    ...state.revokedNodes,
                    { nodeId, revokedAt: proof.issuedAt, proofId: proof.proofId },
                ],
            };
        }
        catch {
            return state;
        }
    }
    if (isMembershipChange(command)) {
        const proof = proofFromAuthorization(command.authorization);
        if (proof === undefined)
            return state;
        const removal = command.kind === 'voter.remove' || command.kind === 'worker.remove';
        if (proof.action === 'node.revoke') {
            if (!removal || command.nodeId !== proof.targetNode)
                return state;
            if (state.revokedNodes.some((item) => item.nodeId === command.nodeId))
                return state;
            const binding = nodeRevokeProofBinding(config.clusterId, command.nodeId);
            try {
                await verifyOwnerProofAtApply(proof, binding, state.ownerTrust, config, verifier);
                const ownerTrust = consumeOwnerProof(state.ownerTrust, proof.proofId);
                return {
                    ...state,
                    ownerTrust,
                    revokedNodes: [
                        ...state.revokedNodes,
                        { nodeId: command.nodeId, revokedAt: proof.issuedAt, proofId: proof.proofId },
                    ],
                };
            }
            catch {
                return state;
            }
        }
        if (proof.action !== command.kind)
            return state;
        const binding = membershipProofBinding(config.clusterId, command);
        try {
            await verifyOwnerProofAtApply(proof, binding, state.ownerTrust, config, verifier);
            const ownerTrust = consumeOwnerProof(state.ownerTrust, proof.proofId);
            const revokedNodes = command.kind === 'voter.add' || command.kind === 'worker.add'
                ? state.revokedNodes.filter((item) => item.nodeId !== command.nodeId)
                : state.revokedNodes;
            return { ...state, ownerTrust, revokedNodes };
        }
        catch {
            return state;
        }
    }
    return state;
}
function sortTrusted(values) {
    return [...values]
        .map((item) => ({ ...item }))
        .sort((left, right) => left.nodeId.localeCompare(right.nodeId));
}
function sortRevoked(values) {
    return [...values]
        .map((item) => ({ ...item }))
        .sort((left, right) => left.nodeId.localeCompare(right.nodeId));
}
export class RemoteAgentsCluster {
    phase = 'disabled';
    running = false;
    options;
    stateDir;
    verifier;
    registrationVerifier;
    rpId;
    origin;
    hasOwnerUi;
    now;
    wallClock;
    invitationTtlMs;
    runtime;
    raftOptions;
    managedNetwork;
    managedDiscoveryPort;
    clusterConfig;
    identity;
    localTrust;
    networkFile;
    raft;
    handles = [];
    invitations = new Map();
    usedInvitations = new Set();
    pendingJoins = new Map();
    completedPairings = new Map();
    candidates = new Map();
    /**
     * The one Raft node serving this cluster, including extended reducers when
     * configured. Undefined while disabled, unconfigured or stopped.
     */
    get replicationHost() {
        const raft = this.raft;
        if (raft === undefined)
            return undefined;
        return {
            status: () => raft.status(),
            get state() {
                return raft.state;
            },
            propose: (command) => raft.propose(command),
            quorumConfirmedAt: (maxStalenessMs) => raft.quorumConfirmedAt(maxStalenessMs),
            leaderObservation: (maxStalenessMs = 10_000) => {
                const status = raft.status();
                const lease = raft.activeLease();
                if (lease !== null) {
                    return { nodeId: status.id, term: lease.term, epoch: lease.epoch };
                }
                if (status.leaderId === null)
                    return null;
                if (raft.quorumConfirmedAt(maxStalenessMs) === null)
                    return null;
                return { nodeId: status.leaderId, term: status.term, epoch: 0 };
            },
        };
    }
    constructor(options) {
        if (!isRecord(options)) {
            throw new ClusterError('invalid-config', 'cluster options are required');
        }
        if (typeof options.stateDir !== 'string' || options.stateDir.trim() === '') {
            throw new ClusterError('invalid-config', 'cluster stateDir is required');
        }
        if (!isRecord(options.verifier) || typeof options.verifier.verify !== 'function') {
            throw new ClusterError('invalid-config', 'owner proof verifier is required');
        }
        if (options.registrationVerifier !== undefined &&
            (typeof options.registrationVerifier !== 'object' ||
                options.registrationVerifier === null ||
                typeof options.registrationVerifier.verify !== 'function')) {
            throw new ClusterError('invalid-config', 'owner registration verifier is invalid');
        }
        if (typeof options.rpId !== 'string' || options.rpId.trim() === '') {
            throw new ClusterError('invalid-config', 'owner authority rpId is required');
        }
        if (typeof options.origin !== 'string' || options.origin.trim() === '') {
            throw new ClusterError('invalid-config', 'owner authority origin is required');
        }
        if (typeof options.hasOwnerUi !== 'boolean') {
            throw new ClusterError('invalid-config', 'hasOwnerUi must be a boolean');
        }
        const now = options.now ?? Date.now;
        const wallClock = options.wallClock ?? options.raft?.wallClock ?? now;
        const invitationTtlMs = options.invitationTtlMs ?? DEFAULT_INVITATION_TTL_MS;
        if (typeof invitationTtlMs !== 'number' ||
            !Number.isFinite(invitationTtlMs) ||
            invitationTtlMs <= 0) {
            throw new ClusterError('invalid-config', 'invitation ttl must be positive');
        }
        if (typeof now !== 'function' || typeof wallClock !== 'function') {
            throw new ClusterError('invalid-config', 'cluster clocks must be functions');
        }
        if (options.raft !== undefined && !isRecord(options.raft)) {
            throw new ClusterError('invalid-config', 'cluster raft options are invalid');
        }
        this.options = options;
        this.stateDir = options.stateDir;
        this.verifier = options.verifier;
        this.registrationVerifier = options.registrationVerifier;
        this.rpId = options.rpId;
        this.origin = options.origin;
        this.hasOwnerUi = options.hasOwnerUi;
        this.now = now;
        this.wallClock = wallClock;
        this.invitationTtlMs = invitationTtlMs;
        this.runtime = options.runtime;
        this.raftOptions = options.raft ?? {};
        this.managedNetwork = options.managedNetwork === true;
        this.managedDiscoveryPort =
            typeof options.managedDiscoveryPort === 'number' &&
                Number.isSafeInteger(options.managedDiscoveryPort) &&
                options.managedDiscoveryPort > 0 &&
                options.managedDiscoveryPort <= 65535
                ? options.managedDiscoveryPort
                : 47824;
    }
    get activationState() {
        return this.phase;
    }
    get state() {
        return this.phase;
    }
    get identityPath() {
        return join(this.stateDir, 'identity.json');
    }
    get configPath() {
        return join(this.stateDir, 'cluster.json');
    }
    get trustPath() {
        return join(this.stateDir, 'trust.json');
    }
    get networkPath() {
        return join(this.stateDir, 'network.json');
    }
    get raftStatePath() {
        return join(this.stateDir, 'raft-state.json');
    }
    readManagedNetworkFile() {
        if (!existsSync(this.networkPath))
            return undefined;
        let parsed;
        try {
            parsed = JSON.parse(readFileSync(this.networkPath, 'utf8'));
        }
        catch {
            throw new ClusterError('invalid-state', 'managed network state is corrupt');
        }
        if (!isRecord(parsed) ||
            parsed.schema !== SCHEMA ||
            typeof parsed.clusterId !== 'string' ||
            !CLUSTER_ID_PATTERN.test(parsed.clusterId) ||
            typeof parsed.psk !== 'string' ||
            !isValidPsk(parsed.psk) ||
            typeof parsed.host !== 'string' ||
            parsed.host.trim() === '' ||
            !isNetworkPort(parsed.port, true) ||
            !isNetworkPort(parsed.joinPort, true) ||
            !isNetworkPort(parsed.discoveryPort, false) ||
            !Array.isArray(parsed.peers) ||
            !Array.isArray(parsed.voters) ||
            !Array.isArray(parsed.workers) ||
            !isRecord(parsed.endpoints)) {
            throw new ClusterError('invalid-state', 'managed network state is invalid');
        }
        const peers = [];
        for (const raw of parsed.peers) {
            if (!isRecord(raw) ||
                !isValidNodeId(raw.id) ||
                typeof raw.host !== 'string' ||
                raw.host.trim() === '' ||
                !isNetworkPort(raw.port, false)) {
                throw new ClusterError('invalid-state', 'managed network peer is invalid');
            }
            peers.push({ id: raw.id, host: raw.host, port: raw.port });
        }
        const voters = [];
        for (const raw of parsed.voters) {
            if (!isValidNodeId(raw))
                throw new ClusterError('invalid-state', 'managed voter is invalid');
            voters.push(raw);
        }
        const workers = [];
        for (const raw of parsed.workers) {
            if (!isValidNodeId(raw))
                throw new ClusterError('invalid-state', 'managed worker is invalid');
            workers.push(raw);
        }
        const endpoints = {};
        for (const [id, raw] of Object.entries(parsed.endpoints)) {
            if (!isValidNodeId(id) ||
                !isRecord(raw) ||
                typeof raw.host !== 'string' ||
                raw.host.trim() === '' ||
                !isNetworkPort(raw.port, false)) {
                throw new ClusterError('invalid-state', 'managed network endpoint is invalid');
            }
            endpoints[id] = { host: raw.host, port: raw.port };
        }
        return {
            schema: 1,
            clusterId: parsed.clusterId,
            psk: parsed.psk,
            host: parsed.host,
            port: parsed.port,
            joinPort: parsed.joinPort,
            discoveryPort: parsed.discoveryPort,
            peers,
            voters,
            workers,
            endpoints,
        };
    }
    persistManagedNetwork() {
        if (this.networkFile === undefined)
            return;
        this.writePrivateJson(this.networkPath, this.networkFile);
    }
    createManagedNetworkFile(clusterId, identity, role) {
        const psk = randomBytes(32).toString('base64');
        const voters = this.raftOptions.voters ?? (role === 'worker' ? [] : [identity.nodeId]);
        const workers = this.raftOptions.workers ?? (role === 'worker' || role === 'both' ? [identity.nodeId] : []);
        return {
            schema: 1,
            clusterId,
            psk,
            host: '0.0.0.0',
            port: 0,
            joinPort: 0,
            discoveryPort: this.managedDiscoveryPort,
            peers: [],
            voters: [...voters],
            workers: [...workers],
            endpoints: { ...(this.raftOptions.endpoints ?? {}) },
        };
    }
    /** Public lifecycle and leader status; owner/trust administration is admin-only. */
    status() {
        const raftStatus = this.raft?.status();
        const ownerTrust = this.raft?.state.ownerTrust;
        return {
            state: this.phase,
            adminAvailable: this.phase !== 'disabled',
            configured: this.phase === 'configured',
            running: this.running,
            ...(this.identity === undefined
                ? {}
                : {
                    nodeId: this.identity.nodeId,
                    fingerprint: deriveNodeFingerprint(this.identity.publicKey),
                }),
            ...(this.clusterConfig === undefined
                ? {}
                : {
                    clusterId: this.clusterConfig.clusterId,
                    role: this.clusterConfig.role,
                    ...(this.clusterConfig.label === undefined ? {} : { label: this.clusterConfig.label }),
                }),
            ...(raftStatus === undefined
                ? {}
                : {
                    ...(raftStatus.membershipRole === undefined
                        ? {}
                        : { activeRole: raftStatus.membershipRole }),
                    raftRole: raftStatus.role,
                }),
            voters: raftStatus === undefined ? [] : [...raftStatus.voters],
            workers: raftStatus === undefined ? [] : [...raftStatus.workers],
            quorum: raftStatus?.quorum ?? 0,
            leaderId: raftStatus?.leaderId ?? null,
            activeLeader: raftStatus?.activeLeader ?? false,
            term: raftStatus?.term ?? 0,
            commitIndex: raftStatus?.commitIndex ?? 0,
            ownerConfigured: ownerTrust?.configured ?? false,
            ownerRevision: ownerTrust?.revision ?? 0,
        };
    }
    /** True when the node is paired locally or present in replicated membership and not revoked. */
    isNodeTrusted(nodeId) {
        if (typeof nodeId !== 'string' || !ID_PATTERN.test(nodeId))
            return false;
        this.syncLocalTrustFromReplicated();
        if (this.identity?.nodeId === nodeId)
            return !this.isNodeRevoked(nodeId);
        if (this.isNodeRevoked(nodeId))
            return false;
        if (this.localTrust?.trusted.some((item) => item.nodeId === nodeId) === true)
            return true;
        const status = this.raft?.status();
        return (status !== undefined && (status.voters.includes(nodeId) || status.workers.includes(nodeId)));
    }
    /** True when replicated revocation or this node's trust roster marks the node revoked. */
    isNodeRevoked(nodeId) {
        if (typeof nodeId !== 'string' || !ID_PATTERN.test(nodeId))
            return false;
        this.syncLocalTrustFromReplicated();
        if (this.localTrust?.revoked.some((item) => item.nodeId === nodeId) === true)
            return true;
        return this.raft?.state.revokedNodes.some((item) => item.nodeId === nodeId) === true;
    }
    /** True when the node is currently in the replicated voter or joint-voter set. */
    isClusterVoter(nodeId) {
        if (typeof nodeId !== 'string' || !ID_PATTERN.test(nodeId))
            return false;
        const status = this.raft?.status();
        return (status !== undefined &&
            (status.voters.includes(nodeId) || (status.jointWith?.includes(nodeId) ?? false)));
    }
    /**
     * Gate an authenticated peer RPC on the replicated/local roster. Transport
     * authentication identifies the peer; this check rejects unpaired and
     * revoked peers before any handler runs.
     */
    assertPeerAuthorized(nodeId) {
        if (this.phase !== 'configured' || this.raft === undefined) {
            throw new ClusterError('not-configured', 'cluster service is not configured');
        }
        if (this.isNodeRevoked(nodeId)) {
            throw new ClusterError('node-revoked', `node ${nodeId} has been revoked`);
        }
        if (!this.isNodeTrusted(nodeId)) {
            throw new ClusterError('unknown-node', `node ${nodeId} is not trusted`);
        }
    }
    /**
     * Replicated owner trust plus a quorum-confirmation timestamp for relayed
     * worker decisions. The confirmation is null while unconfigured, behind the
     * committed log, partitioned or stale, so callers fail closed.
     */
    ownerTrustView(maxStalenessMs = 30_000) {
        const raft = this.raft;
        if (raft === undefined) {
            const clusterId = this.clusterConfig?.clusterId ?? this.options.clusterId ?? 'unconfigured';
            return { state: emptyOwnerTrustState(clusterId), confirmation: null };
        }
        const state = raft.state.ownerTrust;
        const confirmedAt = raft.quorumConfirmedAt(maxStalenessMs);
        return {
            state,
            confirmation: confirmedAt === null ? null : { revision: state.revision, confirmedAt },
        };
    }
    assertAdminCaller(caller, options = {}) {
        if (this.phase === 'disabled') {
            throw new ClusterError('admin-unavailable', 'cluster admin is unavailable while the plugin is disabled');
        }
        if (!isRecord(caller)) {
            throw new ClusterError('admin-forbidden', 'admin surface requires the local owner UI or an owner-device proof');
        }
        const kind = caller.kind;
        if (kind !== 'local-owner-ui' && kind !== 'owner-device') {
            throw new ClusterError('admin-forbidden', 'admin surface requires the local owner UI or an owner-device proof');
        }
        if (options.localOnly === true && kind !== 'local-owner-ui') {
            throw new ClusterError('admin-forbidden', 'this action requires the local owner UI');
        }
    }
    assertMutationCaller(caller) {
        this.assertAdminCaller(caller);
        if (isRecord(caller) && caller.kind === 'local-owner-ui' && !this.hasOwnerUi) {
            throw new ClusterError('owner-ui-required', 'headless, unattended and helper-only nodes hold no owner signing authority');
        }
    }
    assertConfigured() {
        if (this.phase !== 'configured' ||
            this.raft === undefined ||
            this.identity === undefined ||
            this.localTrust === undefined ||
            this.clusterConfig === undefined) {
            throw new ClusterError('not-configured', 'cluster setup is not configured');
        }
    }
    assertPairingAvailable(allowUnconfigured = false) {
        if (this.phase === 'disabled') {
            throw new ClusterError('pairing-unavailable', 'pairing is unavailable while disabled');
        }
        if (this.identity === undefined ||
            (this.phase !== 'configured' && !(allowUnconfigured && this.phase === 'enabled-unconfigured'))) {
            throw new ClusterError('not-configured', 'cluster setup is not configured');
        }
    }
    requireRaft() {
        if (this.phase !== 'configured' || this.raft === undefined) {
            throw new ClusterError('not-configured', 'cluster setup is not configured');
        }
        return this.raft;
    }
    ownerConfig(clusterId) {
        const id = clusterId ?? this.clusterConfig?.clusterId;
        if (id === undefined) {
            throw new ClusterError('not-configured', 'cluster setup is not configured');
        }
        return { clusterId: id, rpId: this.rpId, origin: this.origin };
    }
    ensurePrivateDir() {
        mkdirSync(this.stateDir, { recursive: true, mode: 0o700 });
        try {
            chmodSync(this.stateDir, 0o700);
        }
        catch {
            // Windows has no POSIX mode bits; the write modes below still apply.
        }
    }
    writePrivateJson(path, value) {
        this.ensurePrivateDir();
        const temp = `${path}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
        writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, {
            encoding: 'utf8',
            mode: 0o600,
        });
        try {
            renameSync(temp, path);
        }
        catch (error) {
            try {
                unlinkSync(temp);
            }
            catch {
                // Best-effort cleanup of the temporary file.
            }
            throw error;
        }
        try {
            chmodSync(path, 0o600);
        }
        catch {
            // Windows has no POSIX mode bits.
        }
    }
    readClusterConfig() {
        if (!existsSync(this.configPath))
            return undefined;
        let parsed;
        try {
            parsed = JSON.parse(readFileSync(this.configPath, 'utf8'));
        }
        catch {
            throw new ClusterError('invalid-state', 'cluster configuration is corrupt');
        }
        if (!isRecord(parsed) ||
            parsed.schema !== SCHEMA ||
            typeof parsed.setupEnabled !== 'boolean' ||
            typeof parsed.clusterId !== 'string' ||
            !CLUSTER_ID_PATTERN.test(parsed.clusterId) ||
            typeof parsed.nodeId !== 'string' ||
            !isValidNodeId(parsed.nodeId) ||
            typeof parsed.rpId !== 'string' ||
            parsed.rpId.trim() === '' ||
            typeof parsed.origin !== 'string' ||
            parsed.origin.trim() === '' ||
            (parsed.role !== 'voter' && parsed.role !== 'worker' && parsed.role !== 'both') ||
            (parsed.label !== undefined && typeof parsed.label !== 'string')) {
            throw new ClusterError('invalid-state', 'cluster configuration is invalid');
        }
        return {
            schema: 1,
            setupEnabled: parsed.setupEnabled,
            clusterId: parsed.clusterId,
            nodeId: parsed.nodeId,
            rpId: parsed.rpId,
            origin: parsed.origin,
            role: parsed.role,
            ...(parsed.label === undefined ? {} : { label: parsed.label }),
        };
    }
    readIdentityFile() {
        if (!existsSync(this.identityPath))
            return undefined;
        let parsed;
        try {
            parsed = JSON.parse(readFileSync(this.identityPath, 'utf8'));
        }
        catch {
            throw new ClusterError('invalid-state', 'node identity file is corrupt');
        }
        if (!isRecord(parsed) ||
            parsed.schema !== SCHEMA ||
            !isValidNodeId(parsed.nodeId) ||
            typeof parsed.publicKey !== 'string' ||
            parsed.publicKey.trim() === '' ||
            typeof parsed.privateKey !== 'string' ||
            parsed.privateKey === '') {
            throw new ClusterError('invalid-state', 'node identity file is invalid');
        }
        try {
            const privateKey = createPrivateKey(parsed.privateKey);
            const derived = createPublicKey(privateKey).export({ format: 'der', type: 'spki' });
            if (Buffer.from(derived).toString('base64') !== parsed.publicKey) {
                throw new Error('key pair does not match');
            }
            return { nodeId: parsed.nodeId, publicKey: parsed.publicKey, privateKey };
        }
        catch {
            throw new ClusterError('invalid-state', 'node identity key pair is invalid');
        }
    }
    writeIdentityFile(identity) {
        const privateKey = identity.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
        const file = {
            schema: 1,
            nodeId: identity.nodeId,
            publicKey: identity.publicKey,
            privateKey,
        };
        this.writePrivateJson(this.identityPath, file);
    }
    readTrustFile(clusterId) {
        if (!existsSync(this.trustPath))
            return undefined;
        let parsed;
        try {
            parsed = JSON.parse(readFileSync(this.trustPath, 'utf8'));
        }
        catch {
            throw new ClusterError('invalid-state', 'trust roster is corrupt');
        }
        if (!isRecord(parsed) ||
            parsed.schema !== SCHEMA ||
            typeof parsed.clusterId !== 'string' ||
            !Array.isArray(parsed.trusted) ||
            !Array.isArray(parsed.revoked) ||
            (parsed.trustedAfterRevocations !== undefined && !isRecord(parsed.trustedAfterRevocations))) {
            throw new ClusterError('invalid-state', 'trust roster is invalid');
        }
        if (parsed.clusterId !== clusterId) {
            throw new ClusterError('cluster-mismatch', 'trust roster belongs to another cluster');
        }
        const trusted = [];
        for (const raw of parsed.trusted) {
            if (!isRecord(raw) ||
                !isValidNodeId(raw.nodeId) ||
                typeof raw.publicKey !== 'string' ||
                typeof raw.fingerprint !== 'string' ||
                typeof raw.credentialId !== 'string' ||
                typeof raw.invitationId !== 'string' ||
                typeof raw.pairedAt !== 'number') {
                throw new ClusterError('invalid-state', 'trust roster entry is invalid');
            }
            trusted.push({
                nodeId: raw.nodeId,
                publicKey: raw.publicKey,
                fingerprint: raw.fingerprint,
                credentialId: raw.credentialId,
                invitationId: raw.invitationId,
                pairedAt: raw.pairedAt,
            });
        }
        const revoked = [];
        for (const raw of parsed.revoked) {
            if (!isRecord(raw) ||
                !isValidNodeId(raw.nodeId) ||
                typeof raw.publicKey !== 'string' ||
                typeof raw.credentialId !== 'string' ||
                typeof raw.revokedAt !== 'number') {
                throw new ClusterError('invalid-state', 'revoked roster entry is invalid');
            }
            revoked.push({
                nodeId: raw.nodeId,
                publicKey: raw.publicKey,
                credentialId: raw.credentialId,
                revokedAt: raw.revokedAt,
            });
        }
        const trustedAfterRevocations = {};
        for (const [nodeId, proofId] of Object.entries(parsed.trustedAfterRevocations ?? {})) {
            if (typeof proofId !== 'string') {
                throw new ClusterError('invalid-state', 'trust roster takeover entry is invalid');
            }
            trustedAfterRevocations[nodeId] = proofId;
        }
        return {
            schema: 1,
            clusterId,
            trusted: sortTrusted(trusted),
            revoked: sortRevoked(revoked),
            ...(parsed.ownCredential === undefined
                ? {}
                : { ownCredential: parsed.ownCredential }),
            trustedAfterRevocations,
        };
    }
    persistTrust() {
        if (this.localTrust === undefined)
            return;
        this.writePrivateJson(this.trustPath, this.localTrust);
    }
    updateLocalTrust(trust) {
        this.localTrust = {
            ...trust,
            trusted: sortTrusted(trust.trusted),
            revoked: sortRevoked(trust.revoked),
        };
        this.persistTrust();
    }
    dropPendingFor(nodeId) {
        for (const [invitationId, record] of [...this.invitations]) {
            const pending = record.registry.getPendingPairing(invitationId);
            if (pending?.joinerNodeId === nodeId) {
                this.invitations.delete(invitationId);
                this.usedInvitations.add(invitationId);
            }
        }
        for (const [invitationId, record] of [...this.pendingJoins]) {
            if (record.invitation.inviterNodeId === nodeId) {
                this.pendingJoins.delete(invitationId);
            }
        }
    }
    /** Apply replicated revocations to this node's local roster. */
    syncLocalTrustFromReplicated() {
        if (this.localTrust === undefined)
            return;
        const markers = this.raft?.state.revokedNodes ?? [];
        let trusted = [...this.localTrust.trusted];
        let revoked = [...this.localTrust.revoked];
        const trustedAfter = { ...(this.localTrust.trustedAfterRevocations ?? {}) };
        let changed = false;
        for (const marker of markers) {
            const trustedIndex = trusted.findIndex((item) => item.nodeId === marker.nodeId);
            if (trustedIndex >= 0 && trustedAfter[marker.nodeId] === marker.proofId)
                continue;
            if (trustedIndex >= 0) {
                const entry = trusted[trustedIndex];
                if (entry !== undefined) {
                    trusted = trusted.filter((item) => item.nodeId !== marker.nodeId);
                    if (!revoked.some((item) => item.nodeId === marker.nodeId)) {
                        revoked = [
                            ...revoked,
                            {
                                nodeId: marker.nodeId,
                                publicKey: entry.publicKey,
                                credentialId: entry.credentialId,
                                revokedAt: marker.revokedAt,
                            },
                        ];
                    }
                    changed = true;
                    this.dropPendingFor(marker.nodeId);
                }
            }
            else if (!revoked.some((item) => item.nodeId === marker.nodeId)) {
                revoked = [
                    ...revoked,
                    { nodeId: marker.nodeId, publicKey: '', credentialId: '', revokedAt: marker.revokedAt },
                ];
                changed = true;
                this.dropPendingFor(marker.nodeId);
            }
        }
        if (changed) {
            this.updateLocalTrust({
                ...this.localTrust,
                trusted,
                revoked,
                trustedAfterRevocations: trustedAfter,
            });
        }
    }
    isLocallyTrusted(nodeId) {
        this.syncLocalTrustFromReplicated();
        return this.localTrust?.trusted.some((item) => item.nodeId === nodeId) === true;
    }
    buildAdminStatus() {
        const lifecycle = this.status();
        const raft = this.raft;
        const raftStatus = raft?.status();
        const ownerTrust = raft?.state.ownerTrust;
        return {
            ...lifecycle,
            rpId: this.rpId,
            origin: this.origin,
            hasOwnerUi: this.hasOwnerUi,
            lastLogIndex: raftStatus?.lastLogIndex ?? 0,
            snapshotIndex: raftStatus?.snapshotIndex ?? 0,
            owners: (ownerTrust?.ownerDevices ?? []).map((device) => ({ ...device })),
            trustedNodes: (this.localTrust?.trusted ?? []).map((node) => ({ ...node })),
            revokedNodes: (this.localTrust?.revoked ?? []).map((node) => ({ ...node })),
            replicatedRevokedNodeIds: (raft?.state.revokedNodes ?? []).map((marker) => marker.nodeId),
            candidates: [...this.candidates.values()].map((candidate) => ({ ...candidate })),
            pendingPairings: this.collectPendingPairings(),
        };
    }
    adminStatus(caller) {
        this.assertAdminCaller(caller);
        this.syncLocalTrustFromReplicated();
        return this.buildAdminStatus();
    }
    /** Current Raft endpoint for a trusted node, when one is known. */
    peerEndpoint(nodeId) {
        const endpoint = this.raft?.clusterEndpoints[nodeId];
        return endpoint === undefined ? undefined : { host: endpoint.host, port: endpoint.port };
    }
    trustedNodes(caller) {
        this.assertAdminCaller(caller);
        this.syncLocalTrustFromReplicated();
        return (this.localTrust?.trusted ?? []).map((node) => ({ ...node }));
    }
    trustedOwners(caller) {
        this.assertAdminCaller(caller);
        return (this.raft?.state.ownerTrust.ownerDevices ?? []).map((device) => ({ ...device }));
    }
    discoveredCandidates(caller) {
        this.assertAdminCaller(caller);
        return [...this.candidates.values()].map((candidate) => ({ ...candidate }));
    }
    collectPendingPairings() {
        const result = [];
        const at = this.now();
        for (const [invitationId, record] of this.invitations) {
            if (record.invitation.expiresAt <= at)
                continue;
            const pending = record.registry.getPendingPairing(invitationId);
            if (pending !== undefined)
                result.push(pending);
        }
        return result;
    }
    recordCandidate(candidate) {
        if (this.phase !== 'configured')
            return;
        if (!isRecord(candidate) || !isValidNodeId(candidate.nodeId))
            return;
        if (candidate.nodeId === this.identity?.nodeId)
            return;
        if (typeof candidate.publicKey !== 'string' || typeof candidate.host !== 'string')
            return;
        this.candidates.set(candidate.nodeId, { ...candidate });
    }
    async start() {
        if (this.phase !== 'disabled')
            return this.status();
        const storedConfig = this.readClusterConfig();
        const storedIdentity = this.readIdentityFile();
        if (storedConfig !== undefined &&
            (storedConfig.rpId !== this.rpId || storedConfig.origin !== this.origin)) {
            throw new ClusterError('origin-mismatch', 'cluster configuration is bound to another relying-party origin');
        }
        this.clusterConfig = storedConfig;
        this.identity = storedIdentity;
        if (this.managedNetwork) {
            this.networkFile = this.readManagedNetworkFile();
            if (storedConfig !== undefined && storedIdentity !== undefined) {
                if (this.networkFile !== undefined &&
                    this.networkFile.clusterId !== storedConfig.clusterId) {
                    throw new ClusterError('cluster-mismatch', 'managed network belongs to another cluster');
                }
                if (this.networkFile === undefined) {
                    this.networkFile = this.createManagedNetworkFile(storedConfig.clusterId, storedIdentity, storedConfig.role);
                    this.persistManagedNetwork();
                }
            }
        }
        if (storedConfig?.setupEnabled === true && storedIdentity !== undefined) {
            const trust = this.readTrustFile(storedConfig.clusterId) ?? {
                schema: 1,
                clusterId: storedConfig.clusterId,
                trusted: [],
                revoked: [],
                trustedAfterRevocations: {},
            };
            this.localTrust = trust;
            try {
                await this.startConfiguredServices();
            }
            catch (error) {
                await this.stopServices();
                this.phase = 'enabled-unconfigured';
                throw toClusterError(error, 'runtime-failed');
            }
            this.phase = 'configured';
            this.syncLocalTrustFromReplicated();
        }
        else {
            this.phase = 'enabled-unconfigured';
        }
        return this.status();
    }
    async stop() {
        await this.stopServices();
        this.phase = 'disabled';
        this.identity = undefined;
        this.localTrust = undefined;
        this.clusterConfig = undefined;
        this.networkFile = undefined;
        this.invitations.clear();
        this.pendingJoins.clear();
        this.usedInvitations.clear();
        this.completedPairings.clear();
        this.candidates.clear();
    }
    /** Disable cluster setup: stop the service and return to the unconfigured admin state. */
    async disable() {
        await this.stopServices();
        if (this.phase === 'disabled')
            return;
        const activeConfig = this.clusterConfig;
        if (activeConfig?.setupEnabled === true) {
            this.clusterConfig = { ...activeConfig, setupEnabled: false };
            this.writePrivateJson(this.configPath, this.clusterConfig);
            writeClusterSetupStatus(this.stateDir, {
                status: 'unconfigured',
                previouslyConfigured: true,
                clusterId: activeConfig.clusterId,
                removalId: randomUUID(),
            });
        }
        this.invitations.clear();
        this.pendingJoins.clear();
        this.completedPairings.clear();
        this.candidates.clear();
        this.phase = 'enabled-unconfigured';
    }
    /** Local-only trust reset used to re-bootstrap after all owner devices are lost. */
    async resetLocalCluster(caller) {
        this.assertAdminCaller(caller, { localOnly: true });
        const priorStatus = readClusterSetupStatus(this.stateDir);
        let priorClusterId = this.clusterConfig?.clusterId ?? priorStatus.clusterId;
        if (priorClusterId === undefined) {
            try {
                priorClusterId = this.readClusterConfig()?.clusterId;
            }
            catch {
                // A corrupt cluster configuration must not block the local reset.
            }
        }
        const previouslyConfigured = this.phase === 'configured' ||
            this.clusterConfig !== undefined ||
            priorStatus.previouslyConfigured ||
            priorStatus.status === 'configured' ||
            existsSync(this.configPath);
        if (priorClusterId === undefined && previouslyConfigured)
            priorClusterId = this.options.clusterId;
        await this.stopServices();
        const stamp = `${this.now()}-${randomBytes(4).toString('hex')}`;
        for (const file of [
            'identity.json',
            'cluster.json',
            'trust.json',
            'network.json',
            'raft-state.json',
        ]) {
            const path = join(this.stateDir, file);
            if (!existsSync(path))
                continue;
            let backup = `${path}.bak-${stamp}`;
            let suffix = 1;
            while (existsSync(backup)) {
                backup = `${path}.bak-${stamp}-${suffix}`;
                suffix += 1;
            }
            renameSync(path, backup);
        }
        this.identity = undefined;
        this.localTrust = undefined;
        this.clusterConfig = undefined;
        this.networkFile = undefined;
        this.raft = undefined;
        this.invitations.clear();
        this.pendingJoins.clear();
        this.usedInvitations.clear();
        this.completedPairings.clear();
        this.candidates.clear();
        this.phase = 'enabled-unconfigured';
        writeClusterSetupStatus(this.stateDir, {
            status: 'unconfigured',
            previouslyConfigured,
            ...(priorClusterId === undefined ? {} : { clusterId: priorClusterId }),
            ...(previouslyConfigured ? { removalId: randomUUID() } : {}),
        });
    }
    async configureCluster(caller, input = {}) {
        this.assertAdminCaller(caller, { localOnly: true });
        if (this.phase === 'configured') {
            throw new ClusterError('already-configured', 'cluster setup is already configured');
        }
        if (this.phase !== 'enabled-unconfigured') {
            throw new ClusterError('not-configured', 'cluster service is not started');
        }
        const existingConfig = this.readClusterConfig();
        const existingIdentity = this.readIdentityFile();
        const role = input.role ?? existingConfig?.role ?? this.options.role ?? 'voter';
        if (role !== 'voter' && role !== 'worker' && role !== 'both') {
            throw new ClusterError('invalid-config', 'node role is invalid');
        }
        if (existingConfig !== undefined &&
            input.role !== undefined &&
            input.role !== existingConfig.role) {
            throw new ClusterError('invalid-config', 'existing cluster configuration has another role');
        }
        if (this.options.clusterId !== undefined && input.clusterId !== undefined) {
            if (this.options.clusterId !== input.clusterId) {
                throw new ClusterError('invalid-config', 'cluster id options disagree');
            }
        }
        const requestedClusterId = input.clusterId ?? this.options.clusterId;
        let clusterId;
        if (existingConfig !== undefined) {
            if (requestedClusterId !== undefined && requestedClusterId !== existingConfig.clusterId) {
                throw new ClusterError('cluster-mismatch', 'cluster id does not match the configured cluster');
            }
            if (existingConfig.rpId !== this.rpId || existingConfig.origin !== this.origin) {
                throw new ClusterError('origin-mismatch', 'cluster configuration is bound to another relying-party origin');
            }
            clusterId = existingConfig.clusterId;
        }
        else {
            clusterId = requestedClusterId ?? `cluster-${randomBytes(8).toString('hex')}`;
            if (!CLUSTER_ID_PATTERN.test(clusterId)) {
                throw new ClusterError('invalid-config', 'cluster id is invalid');
            }
        }
        let identity = existingIdentity ?? this.identity;
        const requestedNodeId = this.options.nodeId;
        if (identity !== undefined) {
            if (requestedNodeId !== undefined && requestedNodeId !== identity.nodeId) {
                throw new ClusterError('invalid-identity', 'node identity does not match the requested id');
            }
            if (existingConfig !== undefined && existingConfig.nodeId !== identity.nodeId) {
                throw new ClusterError('invalid-state', 'node identity does not match cluster state');
            }
        }
        else {
            try {
                identity = generateNodeIdentity(requestedNodeId);
            }
            catch (error) {
                throw toClusterError(error, 'invalid-identity');
            }
        }
        const existingTrust = this.readTrustFile(clusterId);
        const config = this.ownerConfig(clusterId);
        let bootstrapped;
        if (input.bootstrapOwner !== undefined) {
            if (!this.hasOwnerUi) {
                throw new ClusterError('owner-ui-required', 'headless, unattended and helper-only nodes hold no owner signing authority');
            }
            const { registration, localConfirmation } = input.bootstrapOwner;
            if (localConfirmation !== true) {
                throw new ClusterError('local-confirmation-required', 'first owner enrollment requires explicit local confirmation');
            }
            await this.validateRegistration(registration, config);
            try {
                bootstrapped = bootstrapOwnerTrust(emptyOwnerTrustState(clusterId), config, registration, { hasOwnerUi: this.hasOwnerUi, nodeRole: role }, { localConfirmation: true, now: this.now() });
            }
            catch (error) {
                throw toClusterError(error, 'owner-bootstrap-failed');
            }
        }
        const storage = this.raftOptions.storage ??
            new FileRaftStorage({ path: this.raftStatePath });
        let loaded;
        try {
            loaded = await storage.load();
        }
        catch (error) {
            throw toClusterError(error, 'invalid-state');
        }
        if (bootstrapped !== undefined) {
            if (loaded !== null) {
                throw new ClusterError('already-configured', 'owner trust is already configured');
            }
            const genesis = {
                type: 'cluster.genesis',
                id: 'genesis',
                clusterId,
                nodeId: identity.nodeId,
                ownerTrust: bootstrapped,
                localConfirmation: true,
            };
            const persisted = {
                format: RAFT_STATE_FORMAT,
                version: RAFT_STATE_VERSION,
                currentTerm: 1,
                votedFor: null,
                commitIndex: 1,
                snapshot: null,
                entries: [{ index: 1, term: 1, command: genesis }],
            };
            try {
                await storage.save(persisted);
            }
            catch (error) {
                throw toClusterError(error, 'invalid-state');
            }
        }
        const label = existingConfig?.label ?? input.label ?? this.options.label;
        const configFile = {
            schema: 1,
            setupEnabled: true,
            clusterId,
            nodeId: identity.nodeId,
            rpId: this.rpId,
            origin: this.origin,
            role,
            ...(label === undefined ? {} : { label }),
        };
        const trustFile = existingTrust ?? {
            schema: 1,
            clusterId,
            trusted: [],
            revoked: [],
            trustedAfterRevocations: {},
        };
        let networkFile = this.networkFile;
        if (this.managedNetwork) {
            if (networkFile === undefined) {
                networkFile = this.createManagedNetworkFile(clusterId, identity, role);
            }
            else if (networkFile.clusterId !== clusterId) {
                throw new ClusterError('cluster-mismatch', 'managed network belongs to another cluster');
            }
        }
        this.ensurePrivateDir();
        if (existingIdentity === undefined)
            this.writeIdentityFile(identity);
        this.writePrivateJson(this.trustPath, trustFile);
        if (networkFile !== undefined)
            this.writePrivateJson(this.networkPath, networkFile);
        this.writePrivateJson(this.configPath, configFile);
        this.identity = identity;
        this.localTrust = trustFile;
        this.clusterConfig = configFile;
        this.networkFile = networkFile;
        try {
            await this.startConfiguredServices();
        }
        catch (error) {
            await this.stopServices();
            this.phase = 'enabled-unconfigured';
            throw toClusterError(error, 'runtime-failed');
        }
        this.phase = 'configured';
        this.syncLocalTrustFromReplicated();
        writeClusterSetupStatus(this.stateDir, {
            status: 'configured',
            previouslyConfigured: true,
            clusterId: configFile.clusterId,
        });
        return this.buildAdminStatus();
    }
    clockNow() {
        return this.now();
    }
    /** Create the persistent node identity for an explicit unconfigured LAN join flow. */
    ensureLocalIdentity(caller) {
        this.assertAdminCaller(caller, { localOnly: true });
        const stored = this.identity ?? this.readIdentityFile();
        let identity = stored;
        if (identity === undefined) {
            try {
                identity = generateNodeIdentity(this.options.nodeId);
            }
            catch (error) {
                throw toClusterError(error, 'invalid-identity');
            }
            this.writeIdentityFile(identity);
        }
        this.identity = identity;
        return {
            nodeId: identity.nodeId,
            publicKey: identity.publicKey,
            fingerprint: deriveNodeFingerprint(identity.publicKey),
        };
    }
    nodeSigningInfo() {
        const identity = this.identity;
        if (identity === undefined) {
            throw new ClusterError('not-configured', 'node identity is not available');
        }
        return {
            nodeId: identity.nodeId,
            publicKey: identity.publicKey,
            fingerprint: deriveNodeFingerprint(identity.publicKey),
            label: this.clusterConfig?.label ?? this.options.label ?? identity.nodeId,
        };
    }
    signNodeMessage(text) {
        if (typeof text !== 'string') {
            throw new ClusterError('invalid-config', 'node signature input is invalid');
        }
        const identity = this.identity;
        if (identity === undefined) {
            throw new ClusterError('not-configured', 'node identity is not available');
        }
        return sign(null, Buffer.from(text, 'utf8'), identity.privateKey).toString('base64');
    }
    /** Managed network material for the runtime only; never exposed in status/admin JSON. */
    managedNetworkView() {
        if (!this.managedNetwork || this.networkFile === undefined)
            return undefined;
        return {
            host: this.networkFile.host,
            port: this.networkFile.port,
            joinPort: this.networkFile.joinPort,
            discoveryPort: this.networkFile.discoveryPort,
            pskKey: Buffer.from(this.networkFile.psk, 'base64'),
            peers: this.networkFile.peers.map((peer) => ({ ...peer })),
        };
    }
    updateManagedNetworkPorts(port, joinPort) {
        if (!this.managedNetwork || this.networkFile === undefined)
            return;
        if (!isNetworkPort(port, true) || !isNetworkPort(joinPort, true)) {
            throw new ClusterError('invalid-config', 'managed network port is invalid');
        }
        if (this.networkFile.port === port && this.networkFile.joinPort === joinPort)
            return;
        this.networkFile = { ...this.networkFile, port, joinPort };
        this.persistManagedNetwork();
    }
    upsertManagedPeer(peer) {
        if (!this.managedNetwork || this.networkFile === undefined)
            return;
        if (!isRecord(peer) ||
            !isValidNodeId(peer.id) ||
            typeof peer.host !== 'string' ||
            peer.host.trim() === '' ||
            !isNetworkPort(peer.port, false)) {
            throw new ClusterError('invalid-config', 'managed network peer is invalid');
        }
        const peers = this.networkFile.peers.filter((item) => item.id !== peer.id);
        const changed = peers.length !== this.networkFile.peers.length ||
            !this.networkFile.peers.some((item) => item.id === peer.id && item.host === peer.host && item.port === peer.port);
        if (!changed)
            return;
        this.networkFile = {
            ...this.networkFile,
            peers: [...peers, { id: peer.id, host: peer.host, port: peer.port }],
        };
        this.persistManagedNetwork();
    }
    managedProvisioningSnapshot() {
        if (!this.managedNetwork || this.networkFile === undefined)
            return undefined;
        const raft = this.raft;
        const voters = [...this.networkFile.voters];
        const workers = [...this.networkFile.workers];
        const endpoints = { ...this.networkFile.endpoints };
        const peerMap = new Map();
        for (const peer of this.networkFile.peers)
            peerMap.set(peer.id, { ...peer });
        for (const [id, endpoint] of Object.entries(raft?.clusterEndpoints ?? {})) {
            peerMap.set(id, { id, host: endpoint.host, port: endpoint.port });
        }
        return {
            clusterId: this.clusterConfig?.clusterId ?? this.networkFile.clusterId,
            psk: this.networkFile.psk,
            peers: [...peerMap.values()],
            voters: [...voters],
            workers: [...workers],
            endpoints: { ...endpoints },
        };
    }
    /**
     * Preflight and atomically admit a paired joiner as a worker with the owner's
     * proof-carrying membership command. Pairing trust is rolled back if admission fails.
     */
    async approveJoinAdmission(caller, input, hooks) {
        this.assertMutationCaller(caller);
        this.assertConfigured();
        if (!isRecord(input) || typeof input.invitationId !== 'string') {
            throw new ClusterError('invalid-request', 'join approval input is invalid');
        }
        if (!isRecord(input.endpoint) ||
            typeof input.endpoint.host !== 'string' ||
            input.endpoint.host.trim() === '' ||
            !isNetworkPort(input.endpoint.port, false)) {
            throw new ClusterError('invalid-config', 'join endpoint is invalid');
        }
        const pending = this.collectPendingPairings().find((item) => item.invitationId === input.invitationId);
        if (pending === undefined) {
            throw new ClusterError('unknown-pairing', 'pairing session not found');
        }
        if (!pending.joinerConfirmed) {
            throw new ClusterError('confirmation-required', 'the joining PC must confirm the matching code first');
        }
        this.confirmPairingOnTrusted(caller, input.invitationId, input.code);
        const joinerNodeId = pending.joinerNodeId;
        const endpoint = { host: input.endpoint.host, port: input.endpoint.port };
        const raft = this.requireRaft();
        const committedRole = raft.committedRoleOf(joinerNodeId);
        const alreadyWorker = committedRole === 'worker' || committedRole === 'both';
        if (!alreadyWorker) {
            this.assertProofPresent(input.proof);
            const change = {
                kind: 'worker.add',
                nodeId: joinerNodeId,
                endpoint,
                authorization: input.proof,
            };
            const policy = createRemoteAgentsMembershipPolicy(this.ownerConfig(), this.verifier);
            const ingress = await policy.authorizeIngress(change, raft.state, this.wallClock());
            if (!ingress.ok)
                throw new ClusterError(ingress.code, ingress.message);
        }
        const trustBefore = this.localTrust === undefined
            ? undefined
            : {
                ...this.localTrust,
                trusted: this.localTrust.trusted.map((item) => ({ ...item })),
                revoked: this.localTrust.revoked.map((item) => ({ ...item })),
                trustedAfterRevocations: {
                    ...(this.localTrust.trustedAfterRevocations ?? {}),
                },
                ...(this.localTrust.ownCredential === undefined
                    ? {}
                    : { ownCredential: { ...this.localTrust.ownCredential } }),
            };
        this.upsertManagedPeer({
            id: joinerNodeId,
            host: endpoint.host,
            port: endpoint.port,
        });
        let result;
        try {
            result = this.completePairingInvitation(caller, input.invitationId);
            await hooks?.afterPairing?.(result);
            if (!alreadyWorker) {
                await this.addNodeWorker(caller, joinerNodeId, endpoint, input.proof);
            }
            return result;
        }
        catch (error) {
            if (result !== undefined) {
                if (this.raft?.committedRoleOf(joinerNodeId) !== undefined) {
                    this.upsertManagedPeer({
                        id: joinerNodeId,
                        host: endpoint.host,
                        port: endpoint.port,
                    });
                    return result;
                }
                // Uncertain admission outcomes keep pairing trust and the completed
                // pairing result until reconciliation proves non-commit.
                if (isDefiniteAdmissionFailure(error)) {
                    if (trustBefore !== undefined) {
                        this.localTrust = trustBefore;
                        this.persistTrust();
                    }
                    this.completedPairings.delete(input.invitationId);
                    throw error;
                }
                throw error;
            }
            if (trustBefore !== undefined) {
                this.localTrust = trustBefore;
                this.persistTrust();
            }
            this.completedPairings.delete(input.invitationId);
            throw error;
        }
    }
    hasCommittedMembership(nodeId) {
        if (!isValidNodeId(nodeId))
            return false;
        this.syncLocalTrustFromReplicated();
        return this.raft?.committedRoleOf(nodeId) !== undefined;
    }
    membershipOperationState(nodeId, proofId) {
        if (this.raft === undefined)
            return 'pending';
        return this.raft.membershipOperationState(nodeId, proofId);
    }
    /** Remove an uncommitted pairing trust entry after an uncertain admission is reconciled. */
    discardJoinTrust(nodeId, publicKey) {
        if (this.localTrust === undefined)
            return;
        if (this.hasCommittedMembership(nodeId))
            return;
        const trusted = this.localTrust.trusted;
        const next = trusted.filter((item) => !(item.nodeId === nodeId && item.publicKey === publicKey));
        if (next.length === trusted.length)
            return;
        this.updateLocalTrust({ ...this.localTrust, trusted: next });
    }
    restorePendingJoin(invitation, request) {
        if (!isRecord(invitation) ||
            !isRecord(request) ||
            typeof invitation.id !== 'string' ||
            invitation.id === '' ||
            typeof invitation.inviterNodeId !== 'string' ||
            !isValidNodeId(invitation.inviterNodeId) ||
            typeof invitation.inviterPublicKey !== 'string' ||
            typeof invitation.createdAt !== 'number' ||
            typeof invitation.expiresAt !== 'number' ||
            typeof request.invitationId !== 'string' ||
            request.invitationId !== invitation.id ||
            typeof request.joinerNodeId !== 'string' ||
            request.joinerNodeId !== this.identity?.nodeId ||
            typeof request.joinerPublicKey !== 'string' ||
            request.joinerPublicKey !== this.identity.publicKey ||
            typeof request.proof !== 'string') {
            throw new ClusterError('invalid-invitation', 'pending join session is invalid');
        }
        if (this.pendingJoins.has(invitation.id))
            return;
        this.pendingJoins.set(invitation.id, {
            invitation: {
                id: invitation.id,
                inviterNodeId: invitation.inviterNodeId,
                inviterPublicKey: invitation.inviterPublicKey,
                createdAt: invitation.createdAt,
                expiresAt: invitation.expiresAt,
            },
            request: { ...request },
        });
    }
    /** Atomically adopt encrypted join provisioning on a fresh PC. */
    async adoptManagedJoin(caller, input) {
        this.assertAdminCaller(caller, { localOnly: true });
        if (this.phase === 'configured') {
            if (this.clusterConfig?.clusterId === input.clusterId &&
                this.identity?.nodeId === input.credential?.nodeId) {
                return this.buildAdminStatus();
            }
            throw new ClusterError('already-configured', 'cluster setup is already configured');
        }
        if (this.phase !== 'enabled-unconfigured') {
            throw new ClusterError('not-configured', 'cluster service is not started');
        }
        if (!isRecord(input) ||
            typeof input.clusterId !== 'string' ||
            !CLUSTER_ID_PATTERN.test(input.clusterId) ||
            (input.role !== 'voter' && input.role !== 'worker' && input.role !== 'both') ||
            typeof input.invitationId !== 'string' ||
            !isValidPsk(input.psk) ||
            !isNetworkPort(input.meshPort, false) ||
            !Array.isArray(input.peers) ||
            !Array.isArray(input.voters) ||
            !Array.isArray(input.workers) ||
            !isRecord(input.endpoints) ||
            !isRecord(input.credential)) {
            throw new ClusterError('invalid-config', 'join provisioning is invalid');
        }
        const identity = this.identity ?? this.readIdentityFile();
        if (identity === undefined) {
            throw new ClusterError('invalid-identity', 'joining PC identity is required');
        }
        const pending = this.pendingJoins.get(input.invitationId);
        if (pending === undefined) {
            throw new ClusterError('invalid-invitation', 'joining pairing session is not known');
        }
        const credential = input.credential;
        if (credential.nodeId !== identity.nodeId ||
            credential.publicKey !== identity.publicKey ||
            credential.invitationId !== input.invitationId ||
            credential.issuerNodeId !== pending.invitation.inviterNodeId ||
            credential.issuerPublicKey !== pending.invitation.inviterPublicKey ||
            !verifyNodeCredential(credential, pending.invitation.inviterPublicKey)) {
            throw new ClusterError('invalid-credential', 'node credential is invalid');
        }
        const voters = uniqueIds(input.voters, 'voter');
        if (voters.length === 0) {
            throw new ClusterError('invalid-config', 'joined cluster requires a voter');
        }
        const workers = uniqueIds(input.workers, 'worker');
        const endpoints = {};
        for (const [id, raw] of Object.entries(input.endpoints)) {
            if (!isValidNodeId(id) ||
                !isRecord(raw) ||
                typeof raw.host !== 'string' ||
                raw.host.trim() === '' ||
                !isNetworkPort(raw.port, false)) {
                throw new ClusterError('invalid-config', 'join roster endpoint is invalid');
            }
            endpoints[id] = { host: raw.host, port: raw.port };
        }
        const peers = input.peers.map((raw) => {
            if (!isRecord(raw) ||
                !isValidNodeId(raw.id) ||
                typeof raw.host !== 'string' ||
                raw.host.trim() === '' ||
                !isNetworkPort(raw.port, false)) {
                throw new ClusterError('invalid-config', 'join peer endpoint is invalid');
            }
            return { id: raw.id, host: raw.host, port: raw.port };
        });
        const existingConfig = this.readClusterConfig();
        if (existingConfig !== undefined &&
            (existingConfig.clusterId !== input.clusterId || existingConfig.nodeId !== identity.nodeId)) {
            throw new ClusterError('cluster-mismatch', 'existing configuration belongs to another cluster');
        }
        if (existingConfig !== undefined &&
            (existingConfig.rpId !== this.rpId || existingConfig.origin !== this.origin)) {
            throw new ClusterError('origin-mismatch', 'cluster configuration is bound to another origin');
        }
        const inviterNodeId = pending.invitation.inviterNodeId;
        const inviterPublicKey = pending.invitation.inviterPublicKey;
        const existingTrust = this.readTrustFile(input.clusterId);
        const trust = existingTrust ?? {
            schema: 1,
            clusterId: input.clusterId,
            trusted: [],
            revoked: [],
            trustedAfterRevocations: {},
        };
        const trustedInviter = trust.trusted.find((item) => item.nodeId === inviterNodeId && item.publicKey === inviterPublicKey) ?? {
            nodeId: inviterNodeId,
            publicKey: inviterPublicKey,
            fingerprint: deriveNodeFingerprint(inviterPublicKey),
            credentialId: randomBytes(16).toString('hex'),
            invitationId: input.invitationId,
            pairedAt: this.now(),
        };
        const nextTrust = {
            ...trust,
            trusted: sortTrusted([
                ...trust.trusted.filter((item) => item.nodeId !== inviterNodeId),
                trustedInviter,
            ]),
            revoked: trust.revoked.filter((item) => item.nodeId !== inviterNodeId),
            ownCredential: { ...credential },
            trustedAfterRevocations: { ...(trust.trustedAfterRevocations ?? {}) },
        };
        const label = existingConfig?.label ?? this.options.label;
        const configFile = {
            schema: 1,
            setupEnabled: true,
            clusterId: input.clusterId,
            nodeId: identity.nodeId,
            rpId: this.rpId,
            origin: this.origin,
            role: input.role,
            ...(label === undefined ? {} : { label }),
        };
        const networkFile = {
            schema: 1,
            clusterId: input.clusterId,
            psk: input.psk,
            host: '0.0.0.0',
            port: input.meshPort,
            joinPort: this.networkFile?.joinPort ?? 0,
            discoveryPort: this.networkFile?.discoveryPort ?? this.managedDiscoveryPort,
            peers,
            voters,
            workers,
            endpoints,
        };
        const previous = this.managedNetwork ? this.readManagedNetworkFile() : undefined;
        const previousConfig = existingConfig;
        this.ensurePrivateDir();
        this.writePrivateJson(this.trustPath, nextTrust);
        if (this.managedNetwork)
            this.writePrivateJson(this.networkPath, networkFile);
        this.writePrivateJson(this.configPath, configFile);
        this.identity = identity;
        this.localTrust = nextTrust;
        this.clusterConfig = configFile;
        if (this.managedNetwork)
            this.networkFile = networkFile;
        this.pendingJoins.delete(input.invitationId);
        try {
            await this.startConfiguredServices();
        }
        catch (error) {
            await this.stopServices();
            this.phase = 'enabled-unconfigured';
            try {
                if (existingTrust === undefined)
                    unlinkSync(this.trustPath);
                else
                    this.writePrivateJson(this.trustPath, existingTrust);
                if (this.managedNetwork) {
                    if (previous === undefined)
                        unlinkSync(this.networkPath);
                    else
                        this.writePrivateJson(this.networkPath, previous);
                }
                if (previousConfig === undefined)
                    unlinkSync(this.configPath);
                else
                    this.writePrivateJson(this.configPath, previousConfig);
            }
            catch {
                // Best-effort rollback of files written before startup failed.
            }
            this.localTrust = existingTrust;
            this.clusterConfig = previousConfig;
            if (this.managedNetwork)
                this.networkFile = previous;
            throw toClusterError(error, 'runtime-failed');
        }
        this.phase = 'configured';
        this.syncLocalTrustFromReplicated();
        writeClusterSetupStatus(this.stateDir, {
            status: 'configured',
            previouslyConfigured: true,
            clusterId: configFile.clusterId,
        });
        return this.buildAdminStatus();
    }
    createTransport() {
        return {
            requestVote: () => Promise.reject(new Error('peer transport is not configured')),
            appendEntries: () => Promise.reject(new Error('peer transport is not configured')),
        };
    }
    createRaft(identity, configFile) {
        const options = this.raftOptions;
        const managed = this.managedNetwork ? this.networkFile : undefined;
        const voters = options.voters ?? managed?.voters ?? (configFile.role === 'worker' ? [] : [identity.nodeId]);
        const workers = options.workers ??
            managed?.workers ??
            (configFile.role === 'worker' || configFile.role === 'both' ? [identity.nodeId] : []);
        if (voters.length === 0) {
            throw new ClusterError('invalid-config', 'a worker-only node requires the cluster voter list');
        }
        const learner = options.learner ?? !voters.includes(identity.nodeId);
        const storage = options.storage ?? new FileRaftStorage({ path: this.raftStatePath });
        const ownerConfig = this.ownerConfig(configFile.clusterId);
        const stateMachine = options.stateMachine;
        const endpoints = options.endpoints ?? managed?.endpoints;
        return new RaftNode({
            id: identity.nodeId,
            voters,
            workers,
            ...(endpoints === undefined ? {} : { initialEndpoints: endpoints }),
            learner,
            transport: options.transport ?? this.createTransport(),
            storage,
            initialState: () => stateMachine?.initialState(configFile.clusterId) ??
                initialClusterState(configFile.clusterId),
            onApply: (state, entry) => stateMachine === undefined
                ? applyClusterCommand(state, entry, ownerConfig, this.verifier)
                : stateMachine.apply(state, entry, ownerConfig, this.verifier),
            membershipPolicy: createRemoteAgentsMembershipPolicy(ownerConfig, this.verifier),
            wallClock: options.wallClock ?? this.wallClock,
            ...(options.clock === undefined ? {} : { clock: options.clock }),
            ...(options.random === undefined ? {} : { random: options.random }),
            ...(options.heartbeatIntervalMs === undefined
                ? {}
                : { heartbeatIntervalMs: options.heartbeatIntervalMs }),
            ...(options.electionTimeoutMs === undefined
                ? {}
                : { electionTimeoutMs: options.electionTimeoutMs }),
            ...(options.leaseDurationMs === undefined
                ? {}
                : { leaseDurationMs: options.leaseDurationMs }),
            ...(options.handoffDelayMs === undefined ? {} : { handoffDelayMs: options.handoffDelayMs }),
            ...(options.rpcTimeoutMs === undefined ? {} : { rpcTimeoutMs: options.rpcTimeoutMs }),
            ...(options.maxEntriesPerAppend === undefined
                ? {}
                : { maxEntriesPerAppend: options.maxEntriesPerAppend }),
            ...(options.snapshotThreshold === undefined
                ? {}
                : { snapshotThreshold: options.snapshotThreshold }),
            ...(options.onError === undefined ? {} : { onError: options.onError }),
        });
    }
    async startConfiguredServices() {
        const identity = this.identity;
        const configFile = this.clusterConfig;
        if (identity === undefined || configFile === undefined) {
            throw new ClusterError('not-configured', 'cluster setup is not configured');
        }
        const raft = this.createRaft(identity, configFile);
        await raft.start();
        this.raft = raft;
        const handles = [];
        const context = {
            nodeId: identity.nodeId,
            fingerprint: deriveNodeFingerprint(identity.publicKey),
            publicKey: identity.publicKey,
            label: configFile.label ?? identity.nodeId,
            clusterId: configFile.clusterId,
            role: configFile.role,
            onCandidate: (candidate) => this.recordCandidate(candidate),
            onMember: () => undefined,
        };
        try {
            if (this.runtime?.createListener !== undefined) {
                const handle = this.runtime.createListener(context);
                handles.push(handle);
                await handle.start();
            }
            if (this.runtime?.createDiscovery !== undefined) {
                const handle = this.runtime.createDiscovery(context);
                handles.push(handle);
                await handle.start();
            }
        }
        catch (error) {
            for (const handle of [...handles].reverse()) {
                try {
                    await handle.stop();
                }
                catch {
                    // Best-effort cleanup while failing startup.
                }
            }
            try {
                await raft.stop();
            }
            catch {
                // Best-effort cleanup while failing startup.
            }
            this.raft = undefined;
            throw error;
        }
        this.handles = handles;
        this.running = true;
    }
    async stopServices() {
        const handles = this.handles;
        this.handles = [];
        for (const handle of [...handles].reverse()) {
            try {
                await handle.stop();
            }
            catch {
                // Shutdown continues so no service or timer is left running.
            }
        }
        const raft = this.raft;
        this.raft = undefined;
        if (raft !== undefined) {
            try {
                await raft.stop();
            }
            catch {
                // Shutdown continues so no timer is left running.
            }
        }
        this.running = false;
    }
    async validateRegistration(registration, config) {
        if (!isRecord(registration) ||
            typeof registration.credentialId !== 'string' ||
            registration.credentialId.trim() === '' ||
            typeof registration.publicKey !== 'string' ||
            registration.publicKey.trim() === '' ||
            typeof registration.rpId !== 'string' ||
            registration.rpId.trim() === '' ||
            typeof registration.origin !== 'string' ||
            registration.origin.trim() === '' ||
            (registration.label !== undefined && typeof registration.label !== 'string')) {
            throw new ClusterError('invalid-registration', 'owner device registration is invalid');
        }
        if (registration.userVerified !== true) {
            throw new ClusterError('user-verification-required', 'owner-device enrollment requires human user verification');
        }
        if (registration.rpId !== config.rpId || registration.origin !== config.origin) {
            throw new ClusterError('origin-mismatch', 'owner device is bound to another relying-party origin');
        }
        if (this.registrationVerifier !== undefined) {
            let valid = false;
            try {
                valid = (await this.registrationVerifier.verify(registration, config)) === true;
            }
            catch {
                valid = false;
            }
            if (!valid) {
                throw new ClusterError('invalid-registration', 'owner device registration could not be verified');
            }
        }
    }
    assertProofPresent(proof) {
        if (proof === undefined || proof === null) {
            throw new ClusterError('owner-proof-required', 'owner-device proof is required');
        }
        if (!isOwnerProof(proof)) {
            throw new ClusterError('invalid-proof', 'owner proof is invalid');
        }
    }
    async assertOwnerProofIngress(proof, binding) {
        const raft = this.requireRaft();
        try {
            await verifyOwnerProofAtIngress(proof, binding, raft.state.ownerTrust, this.ownerConfig(), this.verifier, this.wallClock());
        }
        catch (error) {
            throw toClusterError(error, 'owner-proof-invalid');
        }
    }
    async propose(command) {
        const raft = this.requireRaft();
        try {
            await raft.propose(command);
        }
        catch (error) {
            throw toClusterError(error, 'proposal-failed');
        }
    }
    // ---- Pairing -----------------------------------------------------------
    invitationRecord(invitationId) {
        const record = this.invitations.get(invitationId);
        if (record === undefined) {
            if (this.usedInvitations.has(invitationId)) {
                throw new ClusterError('invitation-used', 'pairing invitation was already used');
            }
            throw new ClusterError('invalid-invitation', 'pairing invitation is not known');
        }
        return record;
    }
    createPairingInvitation(caller, options = {}) {
        this.assertPairingAvailable();
        this.assertAdminCaller(caller);
        const identity = this.identity;
        if (identity === undefined) {
            throw new ClusterError('not-configured', 'cluster setup is not configured');
        }
        try {
            const registry = new TrustRegistry(identity, {
                now: this.now,
                invitationTtlMs: this.invitationTtlMs,
            });
            const invitation = registry.createInvitation(options);
            this.invitations.set(invitation.id, { registry, invitation });
            return invitation;
        }
        catch (error) {
            throw toClusterError(error, 'pairing-failed');
        }
    }
    pendingPairings(caller) {
        this.assertPairingAvailable();
        this.assertAdminCaller(caller);
        return this.collectPendingPairings();
    }
    registerJoinRequest(request) {
        this.assertPairingAvailable();
        this.syncLocalTrustFromReplicated();
        if (!isRecord(request) || typeof request.invitationId !== 'string') {
            throw new ClusterError('invalid-request', 'join request is invalid');
        }
        const record = this.invitations.get(request.invitationId);
        if (record === undefined) {
            if (this.usedInvitations.has(request.invitationId)) {
                throw new ClusterError('invitation-used', 'pairing invitation was already used');
            }
            throw new ClusterError('invalid-invitation', 'pairing invitation is not known');
        }
        if (typeof request.joinerNodeId === 'string' && this.isLocallyTrusted(request.joinerNodeId)) {
            throw new ClusterError('already-trusted', 'node is already trusted');
        }
        try {
            return record.registry.registerJoinRequest(request);
        }
        catch (error) {
            throw toClusterError(error, 'pairing-failed');
        }
    }
    confirmPairingOnTrusted(caller, invitationId, enteredCode) {
        this.assertPairingAvailable();
        this.assertAdminCaller(caller);
        const record = this.invitationRecord(invitationId);
        try {
            record.registry.confirmTrusted(invitationId, enteredCode);
            const pending = record.registry.getPendingPairing(invitationId);
            if (pending === undefined) {
                throw new ClusterError('unknown-pairing', 'pairing session not found');
            }
            return pending;
        }
        catch (error) {
            throw toClusterError(error, 'pairing-failed');
        }
    }
    /** Deny a pending pairing without changing trust; the invitation cannot be reused. */
    denyPairingInvitation(caller, invitationId) {
        this.assertPairingAvailable();
        this.assertAdminCaller(caller);
        this.invitationRecord(invitationId);
        this.invitations.delete(invitationId);
        this.usedInvitations.add(invitationId);
        this.pendingJoins.delete(invitationId);
    }
    acceptJoinerConfirmation(invitationId, confirmation) {
        this.assertPairingAvailable();
        const record = this.invitationRecord(invitationId);
        try {
            record.registry.acceptJoinerConfirmation(invitationId, confirmation);
        }
        catch (error) {
            throw toClusterError(error, 'pairing-failed');
        }
    }
    completePairingInvitation(caller, invitationId) {
        this.assertPairingAvailable();
        this.assertAdminCaller(caller);
        this.syncLocalTrustFromReplicated();
        const record = this.invitationRecord(invitationId);
        const pending = record.registry.getPendingPairing(invitationId);
        if (pending !== undefined && this.isLocallyTrusted(pending.joinerNodeId)) {
            throw new ClusterError('already-trusted', 'node is already trusted');
        }
        let result;
        try {
            result = record.registry.completePairing(invitationId);
        }
        catch (error) {
            throw toClusterError(error, 'pairing-failed');
        }
        const trusted = this.localTrust;
        if (trusted === undefined) {
            throw new ClusterError('not-configured', 'cluster setup is not configured');
        }
        const trustedAfter = { ...(trusted.trustedAfterRevocations ?? {}) };
        const marker = this.raft?.state.revokedNodes.find((item) => item.nodeId === result.trustedNode.nodeId);
        if (marker === undefined) {
            delete trustedAfter[result.trustedNode.nodeId];
        }
        else {
            trustedAfter[result.trustedNode.nodeId] = marker.proofId;
        }
        this.usedInvitations.add(invitationId);
        this.invitations.delete(invitationId);
        this.updateLocalTrust({
            ...trusted,
            trusted: [
                ...trusted.trusted.filter((item) => item.nodeId !== result.trustedNode.nodeId),
                result.trustedNode,
            ],
            revoked: trusted.revoked.filter((item) => item.nodeId !== result.trustedNode.nodeId),
            trustedAfterRevocations: trustedAfter,
        });
        if (this.completedPairings.size >= 64) {
            const oldest = this.completedPairings.keys().next().value;
            if (oldest !== undefined)
                this.completedPairings.delete(oldest);
        }
        this.completedPairings.set(invitationId, result);
        return result;
    }
    /** Return a completed pairing result to its joining node only. */
    completedPairingFor(invitationId, joinerNodeId) {
        if (typeof invitationId !== 'string' || invitationId.trim() === '') {
            throw new ClusterError('invalid-request', 'pairing invitation id is required');
        }
        const result = this.completedPairings.get(invitationId);
        if (result === undefined) {
            throw new ClusterError('unknown-pairing', 'pairing completion is not available');
        }
        if (result.trustedNode.nodeId !== joinerNodeId) {
            throw new ClusterError('admin-forbidden', 'pairing completion belongs to another node');
        }
        return result;
    }
    beginJoin(caller, invitation) {
        this.assertPairingAvailable(true);
        this.assertAdminCaller(caller);
        const identity = this.identity;
        if (identity === undefined) {
            throw new ClusterError('not-configured', 'cluster setup is not configured');
        }
        if (!isRecord(invitation)) {
            throw new ClusterError('invalid-invitation', 'pairing invitation is invalid');
        }
        try {
            const request = createJoinRequest(identity, invitation, this.now());
            this.pendingJoins.set(invitation.id, {
                invitation: {
                    id: invitation.id,
                    inviterNodeId: invitation.inviterNodeId,
                    inviterPublicKey: invitation.inviterPublicKey,
                    createdAt: invitation.createdAt,
                    expiresAt: invitation.expiresAt,
                },
                request,
            });
            return request;
        }
        catch (error) {
            throw toClusterError(error, 'pairing-failed');
        }
    }
    hasPendingJoin(invitationId) {
        return this.pendingJoins.has(invitationId);
    }
    pendingJoinRequest(invitationId) {
        return this.pendingJoins.get(invitationId)?.request;
    }
    pendingJoinCode(invitationId) {
        const pending = this.pendingJoins.get(invitationId);
        if (pending === undefined) {
            throw new ClusterError('invalid-invitation', 'pairing invitation is not known');
        }
        return derivePairingCode({
            invitationId,
            inviterPublicKey: pending.invitation.inviterPublicKey,
            joinerPublicKey: pending.request.joinerPublicKey,
        });
    }
    confirmJoin(caller, invitationId, enteredCode) {
        this.assertPairingAvailable(true);
        this.assertAdminCaller(caller);
        const identity = this.identity;
        const pending = this.pendingJoins.get(invitationId);
        if (identity === undefined) {
            throw new ClusterError('not-configured', 'cluster setup is not configured');
        }
        if (pending === undefined) {
            throw new ClusterError('invalid-invitation', 'pairing invitation is not known');
        }
        try {
            return confirmJoiner(identity, pending.request, enteredCode, this.now());
        }
        catch (error) {
            throw toClusterError(error, 'pairing-failed');
        }
    }
    acceptPairingCompletion(invitationId, credential) {
        this.assertPairingAvailable();
        this.syncLocalTrustFromReplicated();
        const identity = this.identity;
        const trust = this.localTrust;
        const pending = this.pendingJoins.get(invitationId);
        if (identity === undefined || trust === undefined) {
            throw new ClusterError('not-configured', 'cluster setup is not configured');
        }
        if (pending === undefined) {
            throw new ClusterError('invalid-invitation', 'pairing session is not known');
        }
        if (!isRecord(credential) ||
            credential.invitationId !== invitationId ||
            credential.nodeId !== identity.nodeId ||
            credential.publicKey !== identity.publicKey ||
            credential.issuerNodeId !== pending.invitation.inviterNodeId ||
            credential.issuerPublicKey !== pending.invitation.inviterPublicKey ||
            !verifyNodeCredential(credential, pending.invitation.inviterPublicKey)) {
            throw new ClusterError('invalid-credential', 'node credential is invalid');
        }
        const inviterNodeId = pending.invitation.inviterNodeId;
        const existing = trust.trusted.find((item) => item.nodeId === inviterNodeId && item.publicKey === pending.invitation.inviterPublicKey);
        const trustedNode = existing ?? {
            nodeId: inviterNodeId,
            publicKey: pending.invitation.inviterPublicKey,
            fingerprint: deriveNodeFingerprint(pending.invitation.inviterPublicKey),
            credentialId: randomBytes(16).toString('hex'),
            invitationId,
            pairedAt: this.now(),
        };
        const trustedAfter = { ...(trust.trustedAfterRevocations ?? {}) };
        const marker = this.raft?.state.revokedNodes.find((item) => item.nodeId === inviterNodeId);
        if (marker === undefined) {
            delete trustedAfter[inviterNodeId];
        }
        else {
            trustedAfter[inviterNodeId] = marker.proofId;
        }
        this.pendingJoins.delete(invitationId);
        this.updateLocalTrust({
            ...trust,
            trusted: [...trust.trusted.filter((item) => item.nodeId !== inviterNodeId), trustedNode],
            revoked: trust.revoked.filter((item) => item.nodeId !== inviterNodeId),
            ownCredential: { ...credential },
            trustedAfterRevocations: trustedAfter,
        });
        return { ...trustedNode };
    }
    // ---- Owner-device administration and trust updates ---------------------
    async addOwnerDevice(caller, registration, proof) {
        this.assertMutationCaller(caller);
        this.assertConfigured();
        const config = this.ownerConfig();
        this.assertProofPresent(proof);
        await this.validateRegistration(registration, config);
        const command = {
            clusterId: config.clusterId,
            kind: 'owner.add',
            targetNode: config.clusterId,
            device: registration,
            proof,
        };
        await this.assertOwnerProofIngress(proof, ownerTrustCommandBinding(command));
        const raft = this.requireRaft();
        if (raft.state.ownerTrust.ownerDevices.some((device) => device.credentialId === registration.credentialId)) {
            throw new ClusterError('owner-device-exists', 'owner device is already trusted');
        }
        await this.propose({ type: 'owner-trust', id: randomId(), command });
        this.syncLocalTrustFromReplicated();
        return this.buildAdminStatus();
    }
    async removeOwnerDevice(caller, credentialId, proof) {
        this.assertMutationCaller(caller);
        this.assertConfigured();
        if (typeof credentialId !== 'string' || credentialId.trim() === '') {
            throw new ClusterError('invalid-config', 'owner credential id is required');
        }
        const config = this.ownerConfig();
        this.assertProofPresent(proof);
        const command = {
            clusterId: config.clusterId,
            kind: 'owner.remove',
            targetNode: config.clusterId,
            credentialId,
            proof,
        };
        await this.assertOwnerProofIngress(proof, ownerTrustCommandBinding(command));
        const raft = this.requireRaft();
        if (!raft.state.ownerTrust.ownerDevices.some((device) => device.credentialId === credentialId)) {
            throw new ClusterError('unknown-owner-device', 'owner device is not trusted');
        }
        await this.propose({ type: 'owner-trust', id: randomId(), command });
        this.syncLocalTrustFromReplicated();
        return this.buildAdminStatus();
    }
    // ---- Membership and roles ---------------------------------------------
    async applyMembershipStep(change) {
        const raft = this.requireRaft();
        const policy = createRemoteAgentsMembershipPolicy(this.ownerConfig(), this.verifier);
        const ingress = await policy.authorizeIngress(change, raft.state, this.wallClock());
        if (!ingress.ok) {
            throw new ClusterError(ingress.code, ingress.message);
        }
        try {
            switch (change.kind) {
                case 'voter.add': {
                    if (change.endpoint === undefined) {
                        throw new ClusterError('invalid-config', 'voter addition requires an endpoint');
                    }
                    await raft.addVoter(change.nodeId, change.endpoint, {
                        authorization: change.authorization,
                    });
                    break;
                }
                case 'voter.remove': {
                    await raft.removeVoter(change.nodeId, { authorization: change.authorization });
                    break;
                }
                case 'worker.add': {
                    await raft.addWorker(change.nodeId, change.endpoint, {
                        authorization: change.authorization,
                    });
                    break;
                }
                case 'worker.remove': {
                    await raft.removeWorker(change.nodeId, { authorization: change.authorization });
                    break;
                }
            }
        }
        catch (error) {
            if (error instanceof ClusterError)
                throw error;
            throw toClusterError(error, 'membership-failed');
        }
    }
    assertMembershipNode(caller, nodeId, proof, options) {
        this.assertMutationCaller(caller);
        this.assertConfigured();
        if (!isValidNodeId(nodeId)) {
            throw new ClusterError('invalid-config', 'node id is invalid');
        }
        this.assertProofPresent(proof);
        this.syncLocalTrustFromReplicated();
        if (options.adding &&
            !this.isLocallyTrusted(nodeId) &&
            this.requireRaft().roleOf(nodeId) === undefined) {
            throw new ClusterError('not-trusted', `node ${nodeId} is not paired or a cluster member`);
        }
    }
    async addNodeVoter(caller, nodeId, endpoint, proof) {
        this.assertMembershipNode(caller, nodeId, proof, { adding: true });
        const change = {
            kind: 'voter.add',
            nodeId,
            endpoint: { host: endpoint.host, port: endpoint.port },
            authorization: proof,
        };
        await this.applyMembershipStep(change);
        this.syncLocalTrustFromReplicated();
        return this.buildAdminStatus();
    }
    async removeNodeVoter(caller, nodeId, proof) {
        this.assertMembershipNode(caller, nodeId, proof, { adding: false });
        const raft = this.requireRaft();
        if (!raft.voters.includes(nodeId)) {
            throw new ClusterError('not-a-member', `node ${nodeId} is not a voter`);
        }
        const change = {
            kind: 'voter.remove',
            nodeId,
            authorization: proof,
        };
        await this.applyMembershipStep(change);
        this.syncLocalTrustFromReplicated();
        return this.buildAdminStatus();
    }
    async addNodeWorker(caller, nodeId, endpoint, proof) {
        this.assertMembershipNode(caller, nodeId, proof, { adding: true });
        const change = {
            kind: 'worker.add',
            nodeId,
            ...(endpoint === undefined ? {} : { endpoint: { host: endpoint.host, port: endpoint.port } }),
            authorization: proof,
        };
        await this.applyMembershipStep(change);
        this.syncLocalTrustFromReplicated();
        return this.buildAdminStatus();
    }
    async removeNodeWorker(caller, nodeId, proof) {
        this.assertMembershipNode(caller, nodeId, proof, { adding: false });
        const raft = this.requireRaft();
        if (!raft.workers.includes(nodeId)) {
            throw new ClusterError('not-a-member', `node ${nodeId} is not a worker`);
        }
        const change = {
            kind: 'worker.remove',
            nodeId,
            authorization: proof,
        };
        await this.applyMembershipStep(change);
        this.syncLocalTrustFromReplicated();
        return this.buildAdminStatus();
    }
    async changeNodeRole(caller, nodeId, role, proofs, endpoint) {
        this.assertMutationCaller(caller);
        this.assertConfigured();
        if (role !== 'voter' && role !== 'worker' && role !== 'both') {
            throw new ClusterError('invalid-config', 'node role is invalid');
        }
        if (!isValidNodeId(nodeId)) {
            throw new ClusterError('invalid-config', 'node id is invalid');
        }
        if (!isRecord(proofs)) {
            throw new ClusterError('owner-proof-required', 'owner-device proofs are required');
        }
        this.syncLocalTrustFromReplicated();
        const raft = this.requireRaft();
        if (!this.isLocallyTrusted(nodeId) && raft.roleOf(nodeId) === undefined) {
            throw new ClusterError('not-trusted', `node ${nodeId} is not paired or a cluster member`);
        }
        const currentVoter = raft.voters.includes(nodeId);
        const currentWorker = raft.workers.includes(nodeId);
        const wantVoter = role !== 'worker';
        const wantWorker = role !== 'voter';
        const steps = [];
        if (currentVoter && !wantVoter) {
            const proof = proofs['voter.remove'];
            this.assertProofPresent(proof);
            steps.push({ kind: 'voter.remove', nodeId, authorization: proof });
        }
        if (currentWorker && !wantWorker) {
            const proof = proofs['worker.remove'];
            this.assertProofPresent(proof);
            steps.push({ kind: 'worker.remove', nodeId, authorization: proof });
        }
        if (!currentVoter && wantVoter) {
            const proof = proofs['voter.add'];
            this.assertProofPresent(proof);
            if (endpoint === undefined) {
                throw new ClusterError('invalid-config', 'voter addition requires an endpoint');
            }
            steps.push({
                kind: 'voter.add',
                nodeId,
                endpoint: { host: endpoint.host, port: endpoint.port },
                authorization: proof,
            });
        }
        if (!currentWorker && wantWorker) {
            const proof = proofs['worker.add'];
            this.assertProofPresent(proof);
            steps.push({
                kind: 'worker.add',
                nodeId,
                ...(endpoint === undefined
                    ? {}
                    : { endpoint: { host: endpoint.host, port: endpoint.port } }),
                authorization: proof,
            });
        }
        for (const step of steps) {
            await this.applyMembershipStep(step);
        }
        this.syncLocalTrustFromReplicated();
        return this.buildAdminStatus();
    }
    async revokeNode(caller, nodeId, proof) {
        this.assertMutationCaller(caller);
        this.assertConfigured();
        if (!isValidNodeId(nodeId)) {
            throw new ClusterError('invalid-config', 'node id is invalid');
        }
        this.assertProofPresent(proof);
        this.syncLocalTrustFromReplicated();
        const raft = this.requireRaft();
        const role = raft.roleOf(nodeId);
        const trusted = this.localTrust?.trusted.some((item) => item.nodeId === nodeId) === true;
        if (role === undefined && !trusted) {
            if (raft.state.revokedNodes.some((item) => item.nodeId === nodeId)) {
                throw new ClusterError('already-revoked', `node ${nodeId} is already revoked`);
            }
            throw new ClusterError('unknown-node', `node ${nodeId} is not a trusted node or member`);
        }
        const binding = nodeRevokeProofBinding(this.ownerConfig().clusterId, nodeId);
        await this.assertOwnerProofIngress(proof, binding);
        if (role === 'voter' || role === 'both') {
            await this.applyMembershipStep({
                kind: 'voter.remove',
                nodeId,
                authorization: proof,
            });
            if (role === 'both') {
                await this.applyMembershipStep({
                    kind: 'worker.remove',
                    nodeId,
                    authorization: proof,
                });
            }
        }
        else if (role === 'worker') {
            await this.applyMembershipStep({
                kind: 'worker.remove',
                nodeId,
                authorization: proof,
            });
        }
        else {
            await this.propose({ type: 'node.revoke', id: randomId(), nodeId, proof });
        }
        this.syncLocalTrustFromReplicated();
        return this.buildAdminStatus();
    }
    // ---- Peer/transport authorization -------------------------------------
    assertNodeAuthorized(nodeId, publicKey) {
        this.syncLocalTrustFromReplicated();
        const trust = this.localTrust;
        if (trust !== undefined) {
            const trusted = trust.trusted.find((item) => item.nodeId === nodeId);
            if (trusted !== undefined && trusted.publicKey === publicKey)
                return;
            if (trust.revoked.some((item) => item.nodeId === nodeId)) {
                throw new ClusterError('node-revoked', `node ${nodeId} has been revoked`);
            }
        }
        if (this.raft?.state.revokedNodes.some((item) => item.nodeId === nodeId) === true) {
            throw new ClusterError('node-revoked', `node ${nodeId} has been revoked`);
        }
        throw new ClusterError('unknown-node', `node ${nodeId} is not trusted`);
    }
    authorizeNode(nodeId, publicKey) {
        try {
            this.assertNodeAuthorized(nodeId, publicKey);
            return true;
        }
        catch {
            return false;
        }
    }
    authorizeCredential(credential) {
        try {
            this.syncLocalTrustFromReplicated();
            const identity = this.identity;
            const trust = this.localTrust;
            if (identity === undefined || trust === undefined)
                return false;
            if (!isRecord(credential) ||
                credential.issuerNodeId !== identity.nodeId ||
                credential.issuerPublicKey !== identity.publicKey) {
                return false;
            }
            if (!verifyNodeCredential(credential, identity.publicKey))
                return false;
            const trusted = trust.trusted.find((item) => item.nodeId === credential.nodeId);
            if (trusted === undefined)
                return false;
            return (trusted.publicKey === credential.publicKey &&
                trusted.credentialId === credential.credentialId &&
                trusted.invitationId === credential.invitationId &&
                trusted.pairedAt === credential.issuedAt);
        }
        catch {
            return false;
        }
    }
    async handleRequestVote(request) {
        const raft = this.requireRaft();
        try {
            return await raft.handleRequestVote(request);
        }
        catch (error) {
            throw toClusterError(error, 'raft-failed');
        }
    }
    async handleAppendEntries(request) {
        const raft = this.requireRaft();
        try {
            return await raft.handleAppendEntries(request);
        }
        catch (error) {
            throw toClusterError(error, 'raft-failed');
        }
    }
}
