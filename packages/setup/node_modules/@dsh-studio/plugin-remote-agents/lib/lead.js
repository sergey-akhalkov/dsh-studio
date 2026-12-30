/**
 * Remote-agents lead-session authority and remote owner access.
 *
 * The remote-agents Raft state carries the cluster trust slice (owner trust,
 * revocations, membership proofs) plus the orchestration board. Lead-session
 * binding and every board mutation are replicated commands: the bound lead
 * session, its leader term/lease epoch and the owner-device proof are verified
 * deterministically by every voter before apply. Owner-proof verification and
 * Raft come from `@dsh-studio/mesh-core`; cluster trust/membership reduction
 * comes from `cluster.ts`; board transitions come from `board.ts`.
 *
 * The human-only admin channel is exposed only through `AdminCaller` guards.
 * Model-facing orchestration tools can only resolve a `LeadCaller` and apply
 * board commands, never bind/replace/seed/administer.
 */
import { randomBytes } from 'node:crypto';
import { consumeOwnerProof, isRecord, MeshRpcError, OwnerAuthorityError, OwnerAuthorityPolicy, ownerPayloadHash, RaftError, RaftNode, } from '@dsh-studio/mesh-core';
import { applyBoardCommand, emptyBoardState, unsatisfiedTaskDependencies, } from './board.js';
import { applyClusterCommand, ClusterError, createRemoteAgentsMembershipPolicy, initialClusterState, } from './cluster.js';
import { applyPluginSettingsCommand, initialPluginSettingsState, } from './plugin-settings.js';
const ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
function randomId() {
    return randomBytes(12).toString('hex');
}
function isNonEmptyString(value) {
    return typeof value === 'string' && value.trim() !== '';
}
function isPositiveInteger(value) {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}
function isNodeId(value) {
    return typeof value === 'string' && ID_PATTERN.test(value);
}
export function initialLeadReplicatedState(clusterId) {
    return {
        ...initialClusterState(clusterId),
        board: emptyBoardState(),
        pluginSettings: initialPluginSettingsState(),
    };
}
/** Canonical owner-proof binding for binding or replacing the lead session. */
export function leadBindProofBinding(clusterId, intent) {
    const replaces = intent.replaces;
    return {
        action: replaces === undefined ? 'lead.bind' : 'lead.replace',
        targetNode: intent.nodeId,
        payloadHash: ownerPayloadHash({
            clusterId,
            kind: 'lead.bind',
            nodeId: intent.nodeId,
            sessionId: intent.sessionId,
            term: intent.term,
            epoch: intent.epoch,
            replaces: replaces === undefined ? null : { nodeId: replaces.nodeId, sessionId: replaces.sessionId },
        }),
        sessionId: intent.sessionId,
        leaderTerm: intent.term,
        leaderEpoch: intent.epoch,
    };
}
export function createRemoteAgentsLeadBindingPolicy(config, verifier) {
    return new OwnerAuthorityPolicy({
        config,
        verifier,
        proofOf: (command) => asOwnerProof(command.proof),
        bindingOf: (command) => leadBindProofBinding(config.clusterId, command),
    });
}
function asOwnerProof(value) {
    if (!isRecord(value))
        return undefined;
    if (value.version !== 1 ||
        !isNonEmptyString(value.proofId) ||
        !isNonEmptyString(value.nonce) ||
        !isNonEmptyString(value.credentialId) ||
        !isNonEmptyString(value.action) ||
        !isNonEmptyString(value.targetNode) ||
        !isNonEmptyString(value.payloadHash) ||
        typeof value.issuedAt !== 'number' ||
        !Number.isFinite(value.issuedAt) ||
        typeof value.expiresAt !== 'number' ||
        !Number.isFinite(value.expiresAt) ||
        value.expiresAt <= value.issuedAt ||
        typeof value.userVerified !== 'boolean' ||
        !isNonEmptyString(value.signature)) {
        return undefined;
    }
    return value;
}
function normalizeBindingIntent(value) {
    if (!isRecord(value))
        return undefined;
    if (!isNonEmptyString(value.nodeId) ||
        !isNonEmptyString(value.sessionId) ||
        !isPositiveInteger(value.term) ||
        !isPositiveInteger(value.epoch)) {
        return undefined;
    }
    let replaces;
    if (value.replaces !== undefined) {
        if (!isRecord(value.replaces) ||
            !isNonEmptyString(value.replaces.nodeId) ||
            !isNonEmptyString(value.replaces.sessionId)) {
            return undefined;
        }
        replaces = {
            nodeId: value.replaces.nodeId,
            sessionId: value.replaces.sessionId,
        };
    }
    return {
        nodeId: value.nodeId,
        sessionId: value.sessionId,
        term: value.term,
        epoch: value.epoch,
        ...(replaces === undefined ? {} : { replaces }),
    };
}
export function isLeadCaller(value) {
    return (isRecord(value) &&
        isNodeId(value.nodeId) &&
        isNonEmptyString(value.sessionId) &&
        isPositiveInteger(value.term) &&
        isPositiveInteger(value.epoch));
}
function confirmationMatches(confirmation, binding) {
    return confirmation.nodeId === binding.nodeId && confirmation.sessionId === binding.sessionId;
}
/**
 * Deterministic reducer for the remote-agents state. An invalid, tampered or
 * unauthorized command leaves the state untouched; it never throws, so every
 * voter reduces the same committed log identically without wall-clock input.
 */
export async function applyLeadReplicatedCommand(state, entry, config, verifier) {
    const command = entry.command;
    if (isRecord(command) && command.type === 'lead.bind') {
        return await applyLeadBind(state, entry, command, config, verifier);
    }
    if (isRecord(command) && command.type === 'board') {
        return applyReplicatedBoard(state, entry, command);
    }
    if (isRecord(command) && command.type === 'plugin.settings.update') {
        return await applyPluginSettingsCommand(state, entry, command, config, verifier);
    }
    const next = await applyClusterCommand(state, entry, config, verifier);
    if (next === state)
        return state;
    return {
        ...next,
        board: state.board,
        pluginSettings: state.pluginSettings,
    };
}
function applyReplicatedBoard(state, entry, command) {
    const id = command.id;
    const actor = command.actor;
    const inner = command.command;
    if (!isNonEmptyString(id) || !isLeadCaller(actor) || !isRecord(inner))
        return state;
    if (inner.id !== id || !isNonEmptyString(inner.kind) || inner.kind === 'lead.bind') {
        return state;
    }
    if (actor.term !== entry.term)
        return state;
    const binding = state.board.leadBinding;
    if (binding === undefined)
        return state;
    if (binding.nodeId !== actor.nodeId ||
        binding.sessionId !== actor.sessionId ||
        binding.term !== actor.term ||
        binding.epoch !== actor.epoch) {
        return state;
    }
    const result = applyBoardCommand(state.board, inner);
    if (result.state === state.board)
        return state;
    return { ...state, board: result.state };
}
async function applyLeadBind(state, entry, command, config, verifier) {
    if (!isNonEmptyString(command.id) ||
        command.clusterId !== config.clusterId ||
        typeof command.at !== 'number' ||
        !Number.isFinite(command.at)) {
        return state;
    }
    const at = command.at;
    const intent = normalizeBindingIntent(command);
    if (intent === undefined)
        return state;
    const replaced = intent.replaces;
    const expectedAction = replaced === undefined ? 'lead.bind' : 'lead.replace';
    if (command.action !== expectedAction)
        return state;
    if (intent.term !== entry.term)
        return state;
    const proof = asOwnerProof(command.proof);
    if (proof === undefined)
        return state;
    const current = state.board.leadBinding;
    if (current !== undefined) {
        if (intent.term < current.term)
            return state;
        if (intent.term === current.term) {
            if (intent.epoch < current.epoch)
                return state;
            if (intent.epoch === current.epoch) {
                if (intent.nodeId !== current.nodeId)
                    return state;
                const sameBinding = intent.nodeId === current.nodeId && intent.sessionId === current.sessionId;
                if (!sameBinding) {
                    if (replaced === undefined)
                        return state;
                    if (!confirmationMatches(replaced, current))
                        return state;
                }
            }
        }
    }
    if (replaced !== undefined) {
        if (current === undefined || !confirmationMatches(replaced, current))
            return state;
    }
    if (state.revokedNodes.some((item) => item.nodeId === intent.nodeId))
        return state;
    const policy = createRemoteAgentsLeadBindingPolicy(config, verifier);
    const verdict = await policy.authorizeApply({
        type: 'lead.bind',
        id: command.id,
        clusterId: command.clusterId,
        action: expectedAction,
        at,
        ...intent,
        proof,
    }, state.ownerTrust);
    if (!verdict.ok)
        return state;
    let ownerTrust;
    try {
        ownerTrust = consumeOwnerProof(state.ownerTrust, proof.proofId);
    }
    catch {
        return state;
    }
    const result = applyBoardCommand(state.board, {
        id: command.id,
        kind: 'lead.bind',
        nodeId: intent.nodeId,
        sessionId: intent.sessionId,
        term: intent.term,
        epoch: intent.epoch,
        at,
    });
    if (!result.result.ok)
        return state;
    return { ...state, ownerTrust, board: result.state };
}
// Longer than the default Raft election (2s) and lease (1.5s) windows so a
// healthy follower's recent active-leader contact is accepted, but short enough
// that a stale leaderId/contact after lost quorum fails closed.
const LEADER_QUORUM_STALENESS_MS = 5_000;
export function leadershipSnapshotFromReplication(status, nodeId, replication) {
    if (status.stopped)
        return { activeLeader: false };
    if (status.role === 'leader') {
        const lease = status.lease;
        if (status.activeLeader && lease !== null && lease.leaderId === nodeId) {
            return {
                activeLeader: true,
                quorum: true,
                leaderNodeId: nodeId,
                term: status.term,
                epoch: lease.epoch,
            };
        }
        return {
            activeLeader: false,
            quorum: false,
            leaderNodeId: null,
            term: status.term,
            epoch: null,
        };
    }
    if (status.role === 'follower' && status.leaderId !== null) {
        let confirmedAt = null;
        try {
            confirmedAt = replication?.quorumConfirmedAt?.(LEADER_QUORUM_STALENESS_MS) ?? null;
        }
        catch {
            confirmedAt = null;
        }
        if (confirmedAt !== null) {
            return {
                activeLeader: false,
                quorum: true,
                leaderNodeId: status.leaderId,
                term: status.term,
                epoch: null,
            };
        }
    }
    return { activeLeader: false, quorum: false, leaderNodeId: null, term: status.term, epoch: null };
}
/**
 * Builds the real core Raft node for the combined cluster-trust + board state.
 * Membership proofs reuse `cluster.ts`'s policy and reducer. Host wiring should
 * share this Raft (or expose the cluster's Raft with this combined reducer) so
 * owner-trust, membership, revocation and lead-binding commands share one log.
 */
export function createRemoteAgentsLeadRaft(options) {
    const config = {
        clusterId: options.clusterId,
        rpId: options.rpId,
        origin: options.origin,
    };
    const membershipPolicy = createRemoteAgentsMembershipPolicy(config, options.verifier);
    return new RaftNode({
        id: options.id,
        voters: options.voters,
        ...(options.workers === undefined ? {} : { workers: options.workers }),
        ...(options.initialEndpoints === undefined
            ? {}
            : { initialEndpoints: options.initialEndpoints }),
        ...(options.learner === undefined ? {} : { learner: options.learner }),
        transport: options.transport,
        storage: options.storage,
        initialState: () => options.initialState ?? initialLeadReplicatedState(options.clusterId),
        onApply: (state, entry) => applyLeadReplicatedCommand(state, entry, config, options.verifier),
        membershipPolicy,
        ...(options.clock === undefined ? {} : { clock: options.clock }),
        ...(options.random === undefined ? {} : { random: options.random }),
        ...(options.wallClock === undefined ? {} : { wallClock: options.wallClock }),
        ...(options.heartbeatIntervalMs === undefined
            ? {}
            : { heartbeatIntervalMs: options.heartbeatIntervalMs }),
        ...(options.electionTimeoutMs === undefined
            ? {}
            : { electionTimeoutMs: options.electionTimeoutMs }),
        ...(options.leaseDurationMs === undefined ? {} : { leaseDurationMs: options.leaseDurationMs }),
        ...(options.handoffDelayMs === undefined ? {} : { handoffDelayMs: options.handoffDelayMs }),
        ...(options.rpcTimeoutMs === undefined ? {} : { rpcTimeoutMs: options.rpcTimeoutMs }),
        ...(options.snapshotThreshold === undefined
            ? {}
            : { snapshotThreshold: options.snapshotThreshold }),
        ...(options.onError === undefined ? {} : { onError: options.onError }),
    });
}
/**
 * Guard for the human-only admin channel (status/list/bind/replace/seed and
 * lead-session creation). Model sessions, helper sessions, peers/relays and
 * anonymous callers are always refused.
 */
export function assertLeadAdminCaller(caller, options) {
    if (!isRecord(caller)) {
        throw new ClusterError('admin-forbidden', 'admin surface requires the local owner UI or an enrolled owner device');
    }
    const kind = caller.kind;
    if (kind !== 'local-owner-ui' && kind !== 'owner-device') {
        throw new ClusterError('admin-forbidden', 'admin surface requires the local owner UI or an enrolled owner device');
    }
    if (kind === 'owner-device' && caller.nodeId !== undefined && !isNodeId(caller.nodeId)) {
        throw new ClusterError('admin-forbidden', 'owner-device caller node id is invalid');
    }
    if (kind === 'local-owner-ui' && options.requireOwnerUi === true && !options.hasOwnerUi) {
        throw new ClusterError('owner-ui-required', 'headless, unattended and helper-only nodes hold no owner signing authority');
    }
}
export function summarizeBoard(board) {
    const counts = {
        blocked: 0,
        accepted: 0,
        assigned: 0,
        running: 0,
        'waiting-human': 0,
        done: 0,
        stopped: 0,
        unknown: 0,
    };
    const tasks = [];
    const blocked = [];
    const running = [];
    const waitingHuman = [];
    const unresolvedAttention = [];
    for (const id of Object.keys(board.tasks).sort()) {
        const task = board.tasks[id];
        if (task === undefined)
            continue;
        counts[task.status] += 1;
        if (task.status === 'blocked')
            blocked.push(id);
        if (task.status === 'running')
            running.push(id);
        if (task.status === 'waiting-human')
            waitingHuman.push(id);
        const unsatisfiedDependencies = unsatisfiedTaskDependencies(board, id);
        tasks.push({
            id: task.id,
            title: task.title,
            status: task.status,
            dependencies: [...task.dependencies],
            unsatisfiedDependencies: [...unsatisfiedDependencies],
            ...(task.assignment === undefined ? {} : { workerId: task.assignment.workerId }),
            ...(task.assignment === undefined ? {} : { attemptId: task.assignment.attemptId }),
            ...(task.attention === undefined ? {} : { attention: { ...task.attention } }),
            updatedAt: task.updatedAt,
        });
        if (task.attention !== undefined) {
            unresolvedAttention.push({
                taskId: task.id,
                title: task.title,
                interactionId: task.attention.id,
                openedAt: task.attention.openedAt,
                status: task.status,
            });
        }
    }
    return {
        revision: board.revision,
        leadBinding: board.leadBinding === undefined ? null : { ...board.leadBinding },
        total: tasks.length,
        counts,
        blocked,
        running,
        waitingHuman,
        unresolvedAttention,
        tasks,
    };
}
function toLeadError(error, fallback) {
    if (error instanceof ClusterError)
        return error;
    if (error instanceof MeshRpcError) {
        return new ClusterError(error.code, error.message, { cause: error });
    }
    if (error instanceof OwnerAuthorityError) {
        return new ClusterError(error.code, error.message, { cause: error });
    }
    if (error instanceof RaftError) {
        return new ClusterError(error.code, error.message, { cause: error });
    }
    return new ClusterError(fallback, error instanceof Error ? error.message : 'lead operation failed', { cause: error });
}
export class RemoteAgentsLeadService {
    replication;
    nodeId;
    clusterId;
    rpId;
    origin;
    hasOwnerUi;
    verifier;
    wallClock;
    now;
    sessionHost;
    isTrustedNodeHook;
    isRevokedNodeHook;
    remoteRelay;
    constructor(options) {
        if (!isRecord(options)) {
            throw new ClusterError('invalid-config', 'lead service options are required');
        }
        if (!isRecord(options.replication) ||
            typeof options.replication.status !== 'function' ||
            typeof options.replication.propose !== 'function') {
            throw new ClusterError('invalid-config', 'lead replication host is required');
        }
        if (!isNodeId(options.nodeId)) {
            throw new ClusterError('invalid-config', 'lead service nodeId is required');
        }
        if (!isNonEmptyString(options.clusterId)) {
            throw new ClusterError('invalid-config', 'lead service clusterId is required');
        }
        if (!isNonEmptyString(options.rpId) || !isNonEmptyString(options.origin)) {
            throw new ClusterError('invalid-config', 'lead service relying-party origin is required');
        }
        if (typeof options.hasOwnerUi !== 'boolean') {
            throw new ClusterError('invalid-config', 'lead service hasOwnerUi must be a boolean');
        }
        if (!isRecord(options.verifier) || typeof options.verifier.verify !== 'function') {
            throw new ClusterError('invalid-config', 'owner proof verifier is required');
        }
        if (options.sessionHost !== undefined &&
            (typeof options.sessionHost !== 'object' ||
                options.sessionHost === null ||
                typeof options.sessionHost.open !== 'function' ||
                typeof options.sessionHost.stream !== 'function' ||
                typeof options.sessionHost.prompt !== 'function')) {
            throw new ClusterError('invalid-config', 'lead session host is invalid');
        }
        if (options.remoteRelay !== undefined &&
            (typeof options.remoteRelay !== 'object' ||
                options.remoteRelay === null ||
                typeof options.remoteRelay.open !== 'function' ||
                typeof options.remoteRelay.stream !== 'function' ||
                typeof options.remoteRelay.prompt !== 'function')) {
            throw new ClusterError('invalid-config', 'lead remote relay is invalid');
        }
        this.replication = options.replication;
        this.nodeId = options.nodeId;
        this.clusterId = options.clusterId;
        this.rpId = options.rpId;
        this.origin = options.origin;
        this.hasOwnerUi = options.hasOwnerUi;
        this.verifier = options.verifier;
        this.wallClock = options.wallClock ?? Date.now;
        this.now = options.now ?? this.wallClock;
        this.sessionHost = options.sessionHost;
        this.isTrustedNodeHook = options.isTrustedNode;
        this.isRevokedNodeHook = options.isRevokedNode;
        this.remoteRelay = options.remoteRelay;
    }
    shouldRelaySessionCall() {
        const relay = this.remoteRelay;
        if (relay === undefined)
            return false;
        const status = this.replication.status();
        if (status.stopped || status.role === 'leader')
            return false;
        return status.leaderId !== null;
    }
    get state() {
        return this.replication.state;
    }
    ownerConfig() {
        return { clusterId: this.clusterId, rpId: this.rpId, origin: this.origin };
    }
    isRevoked(nodeId) {
        if (this.isRevokedNodeHook?.(nodeId) === true)
            return true;
        return this.state.revokedNodes.some((item) => item.nodeId === nodeId);
    }
    isTrusted(nodeId) {
        if (nodeId === this.nodeId)
            return true;
        if (this.isTrustedNodeHook !== undefined)
            return this.isTrustedNodeHook(nodeId);
        const status = this.replication.status();
        return status.voters.includes(nodeId) || status.workers.includes(nodeId);
    }
    assertPeerNodeAccess(nodeId) {
        if (this.isRevoked(nodeId)) {
            throw new ClusterError('node-revoked', `node ${nodeId} has been revoked`);
        }
        if (!this.isTrusted(nodeId)) {
            throw new ClusterError('not-trusted', `node ${nodeId} is not a trusted node`);
        }
    }
    assertAdminCaller(caller, options = {}) {
        assertLeadAdminCaller(caller, {
            hasOwnerUi: this.hasOwnerUi,
            ...(options.requireOwnerUi === undefined ? {} : { requireOwnerUi: options.requireOwnerUi }),
        });
        if (caller.kind === 'owner-device' && caller.nodeId !== undefined) {
            this.assertPeerNodeAccess(caller.nodeId);
        }
    }
    assertConfigured() {
        if (!this.state.ownerTrust.configured) {
            throw new ClusterError('unconfigured', 'owner trust is not configured');
        }
    }
    requireActiveLease() {
        const status = this.replication.status();
        const lease = status.lease;
        if (status.stopped) {
            throw new ClusterError('leader-unavailable', 'leader is unavailable');
        }
        if (!status.activeLeader || lease === null) {
            if (status.role === 'leader') {
                throw new ClusterError('no-active-lease', 'leader lease is not active');
            }
            throw new ClusterError('not-leader', 'this node is not the active leader');
        }
        if (lease.leaderId !== this.nodeId) {
            throw new ClusterError('not-leader', 'this node is not the active leader');
        }
        return { status, lease };
    }
    requireActiveBinding() {
        const active = this.requireActiveLease();
        const binding = this.state.board.leadBinding;
        if (binding === undefined) {
            throw new ClusterError('lead-not-bound', 'no lead session is bound');
        }
        if (binding.nodeId !== this.nodeId ||
            binding.term !== active.lease.term ||
            binding.epoch !== active.lease.epoch) {
            if (binding.term < active.lease.term ||
                (binding.term === active.lease.term && binding.epoch < active.lease.epoch)) {
                throw new ClusterError('stale-leadership', 'the lead binding belongs to an earlier term or lease epoch');
            }
            throw new ClusterError('not-bound-lead', 'the lead binding does not match the active leader lease');
        }
        return { ...active, binding };
    }
    activeLeaderId(status, active) {
        if (active)
            return this.nodeId;
        if (!status.stopped && status.role === 'follower' && status.leaderId !== null) {
            return status.leaderId;
        }
        return null;
    }
    bindingView(binding, status, active) {
        if (binding === undefined)
            return null;
        const leaderId = this.activeLeaderId(status, active);
        const bindingActive = leaderId !== null &&
            binding.nodeId === leaderId &&
            binding.term === status.term &&
            (!active || binding.epoch === status.lease?.epoch);
        return { ...binding, active: bindingActive };
    }
    buildStatus() {
        const status = this.replication.status();
        const active = !status.stopped &&
            status.activeLeader &&
            status.lease !== null &&
            status.lease.leaderId === this.nodeId;
        const binding = this.state.board.leadBinding;
        return {
            configured: this.state.ownerTrust.configured,
            nodeId: this.nodeId,
            activeLeader: active,
            leaderNodeId: this.activeLeaderId(status, active),
            term: status.term,
            epoch: active && status.lease !== null ? status.lease.epoch : null,
            quorum: active,
            binding: this.bindingView(binding, status, active),
            boardRevision: this.state.board.revision,
            hasOwnerUi: this.hasOwnerUi,
        };
    }
    buildListing() {
        const status = this.replication.status();
        const active = !status.stopped &&
            status.activeLeader &&
            status.lease !== null &&
            status.lease.leaderId === this.nodeId;
        return {
            leaderNodeId: this.activeLeaderId(status, active),
            term: status.term,
            epoch: active && status.lease !== null ? status.lease.epoch : null,
            binding: this.bindingView(this.state.board.leadBinding, status, active),
            board: summarizeBoard(this.state.board),
        };
    }
    // ---- Human-only admin channel ------------------------------------------
    status(caller) {
        this.assertAdminCaller(caller);
        return this.buildStatus();
    }
    list(caller) {
        this.assertAdminCaller(caller);
        return this.buildListing();
    }
    async bindLead(caller, input) {
        this.assertAdminCaller(caller, { requireOwnerUi: true });
        this.assertConfigured();
        return await this.submitBinding(input, false);
    }
    async replaceLead(caller, input) {
        this.assertAdminCaller(caller, { requireOwnerUi: true });
        this.assertConfigured();
        return await this.submitBinding(input, true);
    }
    async submitBinding(input, replace) {
        if (!isRecord(input) || !isNonEmptyString(input.sessionId)) {
            throw new ClusterError('invalid-request', 'session id is required');
        }
        const { lease } = this.requireActiveLease();
        if (input.term !== undefined && (!isPositiveInteger(input.term) || input.term !== lease.term)) {
            throw new ClusterError('stale-leadership', 'binding request names a stale leader term');
        }
        if (input.epoch !== undefined &&
            (!isPositiveInteger(input.epoch) || input.epoch !== lease.epoch)) {
            throw new ClusterError('stale-leadership', 'binding request names a stale lease epoch');
        }
        const current = this.state.board.leadBinding;
        const activeCurrent = current !== undefined &&
            current.nodeId === lease.leaderId &&
            current.term === lease.term &&
            current.epoch === lease.epoch
            ? current
            : undefined;
        let confirmation;
        if (replace) {
            if (!('confirm' in input) ||
                !isRecord(input.confirm) ||
                !isNonEmptyString(input.confirm.nodeId) ||
                !isNonEmptyString(input.confirm.sessionId)) {
                throw new ClusterError('confirmation-required', 'replacing the lead session requires explicit confirmation naming the current leader and session');
            }
            if (activeCurrent === undefined) {
                throw new ClusterError('lead-not-bound', 'there is no active lead binding to replace');
            }
            if (input.confirm.nodeId !== activeCurrent.nodeId ||
                input.confirm.sessionId !== activeCurrent.sessionId) {
                throw new ClusterError('confirmation-mismatch', 'replacement confirmation does not name the current leader and session');
            }
            confirmation = {
                nodeId: activeCurrent.nodeId,
                sessionId: activeCurrent.sessionId,
            };
        }
        else if (activeCurrent !== undefined && activeCurrent.sessionId !== input.sessionId) {
            throw new ClusterError('confirmation-required', 'replacing the active lead session requires explicit confirmation naming the current leader and session');
        }
        const intent = {
            nodeId: lease.leaderId,
            sessionId: input.sessionId,
            term: lease.term,
            epoch: lease.epoch,
            ...(confirmation === undefined ? {} : { replaces: confirmation }),
        };
        const proof = asOwnerProof(input.proof);
        if (input.proof === undefined || input.proof === null) {
            throw new ClusterError('owner-proof-required', 'owner-device proof is required');
        }
        if (proof === undefined) {
            throw new ClusterError('invalid-proof', 'owner proof is invalid');
        }
        const command = {
            type: 'lead.bind',
            id: randomId(),
            clusterId: this.clusterId,
            action: confirmation === undefined ? 'lead.bind' : 'lead.replace',
            at: this.now(),
            ...intent,
            proof,
        };
        const policy = createRemoteAgentsLeadBindingPolicy(this.ownerConfig(), this.verifier);
        const ingress = await policy.authorizeIngress(command, this.state.ownerTrust, this.wallClock());
        if (!ingress.ok) {
            throw new ClusterError(ingress.code, ingress.message);
        }
        try {
            await this.replication.propose(command);
        }
        catch (error) {
            throw toLeadError(error, 'proposal-failed');
        }
        const result = this.state.board.commandResults[command.id];
        if (result === undefined) {
            throw new ClusterError('proposal-rejected', 'the replicated state rejected the lead binding command');
        }
        if (!result.ok) {
            throw new ClusterError(result.code, result.message ?? 'lead binding was rejected');
        }
        const binding = this.state.board.leadBinding;
        if (binding === undefined ||
            binding.nodeId !== intent.nodeId ||
            binding.sessionId !== intent.sessionId ||
            binding.term !== intent.term ||
            binding.epoch !== intent.epoch) {
            throw new ClusterError('proposal-rejected', 'the lead binding did not apply');
        }
        return this.buildStatus();
    }
    seedLeadSession(caller, sessionId) {
        this.assertAdminCaller(caller);
        this.assertConfigured();
        const { binding } = this.requireActiveBinding();
        if (sessionId !== undefined && sessionId !== binding.sessionId) {
            throw new ClusterError('not-bound-lead', 'session is not the bound lead session');
        }
        const board = summarizeBoard(this.state.board);
        return {
            leaderNodeId: binding.nodeId,
            sessionId: binding.sessionId,
            term: binding.term,
            epoch: binding.epoch,
            board,
            blockedTasks: board.tasks.filter((task) => task.status === 'blocked'),
            unresolvedAttention: board.unresolvedAttention,
            transcriptIncluded: false,
        };
    }
    // ---- Remote owner access -----------------------------------------------
    remoteStatus(caller) {
        this.assertAdminCaller(caller);
        const status = this.replication.status();
        const lease = status.lease;
        const active = !status.stopped && status.activeLeader && lease !== null && lease.leaderId === this.nodeId;
        const leaderNodeId = active
            ? this.nodeId
            : !status.stopped && status.role === 'follower' && status.leaderId !== null
                ? status.leaderId
                : null;
        const configured = this.state.ownerTrust.configured;
        const reason = !configured
            ? 'unconfigured'
            : status.stopped
                ? 'offline'
                : leaderNodeId === null
                    ? 'no-quorum'
                    : 'available';
        const binding = this.state.board.leadBinding;
        const bindingView = this.bindingView(binding, status, active);
        const leaderSessionId = leaderNodeId !== null &&
            binding !== undefined &&
            binding.nodeId === leaderNodeId &&
            bindingView?.active === true
            ? binding.sessionId
            : null;
        return {
            available: reason === 'available',
            reason,
            leaderNodeId,
            leaderSessionId,
            term: status.term,
            epoch: active && lease !== null ? lease.epoch : null,
            binding: bindingView,
            board: summarizeBoard(this.state.board),
            localNodeId: this.nodeId,
            localActiveLeader: active,
            localLeaderCreationAllowed: active && this.hasOwnerUi,
            localProxySessionCreated: false,
        };
    }
    requireSessionHost() {
        if (this.sessionHost === undefined) {
            throw new ClusterError('session-unavailable', 'lead session access is unavailable');
        }
        return this.sessionHost;
    }
    async open(caller) {
        this.assertAdminCaller(caller, { requireOwnerUi: true });
        if (this.shouldRelaySessionCall() && this.remoteRelay !== undefined) {
            try {
                return await this.remoteRelay.open();
            }
            catch (error) {
                throw toLeadError(error, 'leader-unavailable');
            }
        }
        const { binding } = this.requireActiveBinding();
        const host = this.requireSessionHost();
        let opened;
        try {
            opened = await host.open(binding.sessionId);
        }
        catch (error) {
            throw toLeadError(error, 'session-unavailable');
        }
        return {
            leaderNodeId: binding.nodeId,
            sessionId: binding.sessionId,
            term: binding.term,
            epoch: binding.epoch,
            board: summarizeBoard(this.state.board),
            history: [...opened.history],
            pendingQuestions: [...(opened.pendingQuestions ?? [])],
            pendingApprovals: [...(opened.pendingApprovals ?? [])],
            navigation: {
                remote: true,
                returnToLeader: true,
                localSessionCreated: false,
            },
        };
    }
    async stream(caller, cursor) {
        this.assertAdminCaller(caller, { requireOwnerUi: true });
        if (cursor !== undefined && (!Number.isFinite(cursor) || cursor < 0)) {
            throw new ClusterError('invalid-request', 'stream cursor is invalid');
        }
        if (this.shouldRelaySessionCall() && this.remoteRelay !== undefined) {
            try {
                return await this.remoteRelay.stream(cursor);
            }
            catch (error) {
                throw toLeadError(error, 'leader-unavailable');
            }
        }
        const { binding } = this.requireActiveBinding();
        const host = this.requireSessionHost();
        let streamed;
        try {
            streamed = await host.stream(binding.sessionId, cursor);
        }
        catch (error) {
            throw toLeadError(error, 'session-unavailable');
        }
        return {
            leaderNodeId: binding.nodeId,
            sessionId: binding.sessionId,
            term: binding.term,
            epoch: binding.epoch,
            events: [...streamed.events],
            cursor: streamed.cursor,
            board: summarizeBoard(this.state.board),
        };
    }
    async prompt(caller, text, requestId) {
        this.assertAdminCaller(caller, { requireOwnerUi: true });
        if (!isNonEmptyString(text)) {
            throw new ClusterError('invalid-request', 'prompt text is required');
        }
        if (this.shouldRelaySessionCall() && this.remoteRelay !== undefined) {
            const id = requestId ?? randomId();
            try {
                return await this.remoteRelay.prompt(text, id);
            }
            catch (error) {
                throw toLeadError(error, 'leader-unavailable');
            }
        }
        const { binding } = this.requireActiveBinding();
        const host = this.requireSessionHost();
        const id = requestId ?? randomId();
        let result;
        try {
            result = await host.prompt(binding.sessionId, text, id);
        }
        catch (error) {
            throw toLeadError(error, 'prompt-rejected');
        }
        if (!result.delivered) {
            throw new ClusterError('prompt-rejected', result.outcome ?? 'prompt was not delivered to the lead session');
        }
        return {
            leaderNodeId: binding.nodeId,
            sessionId: binding.sessionId,
            term: binding.term,
            epoch: binding.epoch,
            requestId: result.requestId ?? id,
            delivered: true,
            board: summarizeBoard(this.state.board),
        };
    }
    // ---- Model-facing orchestration authority ------------------------------
    leaseStatus() {
        const status = this.replication.status();
        const active = !status.stopped &&
            status.activeLeader &&
            status.lease !== null &&
            status.lease.leaderId === this.nodeId;
        return {
            active,
            quorum: active,
            term: status.term,
            epoch: active && status.lease !== null ? status.lease.epoch : null,
            leaderNodeId: this.activeLeaderId(status, active),
        };
    }
    leadershipSnapshot() {
        return leadershipSnapshotFromReplication(this.replication.status(), this.nodeId, this.replication);
    }
    boardState() {
        return this.state.board;
    }
    resolveLeadCaller(input) {
        if (!isRecord(input) || !isNonEmptyString(input.sessionId)) {
            throw new ClusterError('invalid-request', 'session id is required');
        }
        if (input.nodeId !== undefined) {
            if (!isNodeId(input.nodeId)) {
                throw new ClusterError('invalid-request', 'caller node id is invalid');
            }
            if (this.isRevoked(input.nodeId)) {
                throw new ClusterError('node-revoked', `node ${input.nodeId} has been revoked`);
            }
        }
        const { lease } = this.requireActiveLease();
        if (input.nodeId !== undefined && input.nodeId !== this.nodeId) {
            throw new ClusterError('not-leader', 'caller is not on the active leader');
        }
        const binding = this.state.board.leadBinding;
        if (binding === undefined) {
            throw new ClusterError('lead-not-bound', 'no lead session is bound');
        }
        if (binding.nodeId !== this.nodeId || binding.sessionId !== input.sessionId) {
            throw new ClusterError('not-bound-lead', 'session is not the bound lead session');
        }
        if (binding.term !== lease.term || binding.epoch !== lease.epoch) {
            throw new ClusterError('stale-leadership', 'the lead binding is not for the active leader lease');
        }
        return {
            nodeId: binding.nodeId,
            sessionId: binding.sessionId,
            term: binding.term,
            epoch: binding.epoch,
        };
    }
    assertLeadAuthority(caller) {
        if (!isLeadCaller(caller)) {
            throw new ClusterError('not-bound-lead', 'lead session authority is required');
        }
        if (this.isRevoked(caller.nodeId)) {
            throw new ClusterError('node-revoked', `node ${caller.nodeId} has been revoked`);
        }
        const { lease } = this.requireActiveLease();
        if (caller.nodeId !== this.nodeId) {
            throw new ClusterError('not-leader', 'caller is not the active leader');
        }
        if (caller.term !== lease.term || caller.epoch !== lease.epoch) {
            throw new ClusterError('stale-leadership', 'caller term or lease epoch is stale');
        }
        const binding = this.state.board.leadBinding;
        if (binding === undefined) {
            throw new ClusterError('lead-not-bound', 'no lead session is bound');
        }
        if (binding.nodeId !== caller.nodeId || binding.sessionId !== caller.sessionId) {
            throw new ClusterError('not-bound-lead', 'session is not the bound lead session');
        }
        if (binding.term !== caller.term || binding.epoch !== caller.epoch) {
            throw new ClusterError('stale-leadership', 'the lead binding is not for the active leader lease');
        }
        return caller;
    }
    async applyBoardCommand(caller, command) {
        if (!isRecord(command) || !isNonEmptyString(command.id) || !isNonEmptyString(command.kind)) {
            throw new ClusterError('invalid-command', 'board command id and kind are required');
        }
        if (command.kind === 'lead.bind') {
            throw new ClusterError('admin-forbidden', 'lead binding is a human-only admin action');
        }
        const authority = this.assertLeadAuthority(caller);
        const existing = this.state.board.commandResults[command.id];
        if (existing !== undefined)
            return existing;
        const { lease } = this.requireActiveLease();
        const actor = {
            nodeId: authority.nodeId,
            sessionId: authority.sessionId,
            term: lease.term,
            epoch: lease.epoch,
        };
        const replicated = {
            type: 'board',
            id: command.id,
            actor,
            command,
        };
        try {
            await this.replication.propose(replicated);
        }
        catch (error) {
            throw toLeadError(error, 'proposal-failed');
        }
        const after = this.replication.status();
        const afterLease = after.lease;
        if (after.stopped ||
            !after.activeLeader ||
            afterLease === null ||
            afterLease.leaderId !== actor.nodeId ||
            afterLease.term !== actor.term ||
            afterLease.epoch !== actor.epoch) {
            throw new ClusterError('stale-leadership', 'the leader lease changed while the board command was in flight');
        }
        const result = this.state.board.commandResults[command.id];
        if (result === undefined) {
            throw new ClusterError('proposal-rejected', 'the board command was not applied');
        }
        return result;
    }
}
