/** Narrow cluster service exposed to other Host plugins. */
import { randomUUID } from 'node:crypto';
import { CapabilityFailoverController, } from '@dsh-studio/mesh-core';
import { ClusterError } from './cluster.js';
import { isPluginSettingsNamespace, pluginInitializationSettingsProofBinding, pluginSettingsProofBinding, validatePluginSettingsUpdate, } from './plugin-settings.js';
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
const CAPABILITY_EXCHANGE_RPC = 'plugin.remote-agents.capability.exchange';
const PLUGIN_RPC_METHOD = /^plugin\.[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+$/;
const MAX_PLUGIN_RPC_METHOD_LENGTH = 128;
const DEFAULT_POLL_INTERVAL_MS = 200;
function cloneOwnership(value) {
    return { ...value };
}
function cloneStatus(base, owners) {
    return {
        ...base,
        voters: [...base.voters],
        workers: [...base.workers],
        ...(base.lease === null ? { lease: null } : { lease: { ...base.lease } }),
        owners: Object.fromEntries([...owners.entries()]
            .sort(([left], [right]) => left.localeCompare(right))
            .map(([capability, owner]) => [capability, cloneOwnership(owner)])),
    };
}
/**
 * Public host-plugin seam. It exposes read-only cluster observations, a single
 * owner-addressed RPC path, and explicitly registered `plugin.<id>.<method>`
 * handlers. Peer identity always comes from the authenticated mesh transport.
 */
export class ClusterPluginService {
    host;
    pollIntervalMs;
    listeners = new Set();
    owners = new Map();
    rpcs = new Map();
    timer;
    lastPublished;
    liveCapabilityActive = false;
    liveCapabilityController;
    liveCapabilityTimer;
    liveCapabilityDispose;
    liveCapabilityTimeoutMs = 5 * 60_000;
    pendingDurableReady = new Set();
    capabilitySnapshot;
    ownerProofRevoked;
    settingsProofLifecycle;
    constructor(options) {
        this.host = options.host;
        this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    }
    status() {
        return cloneStatus(this.host.status(), this.owners);
    }
    subscribe(listener) {
        const wrapped = (status) => listener(status);
        this.listeners.add(wrapped);
        const snapshot = this.status();
        this.lastPublished ??= JSON.stringify(snapshot);
        this.notify(wrapped, snapshot);
        return () => {
            this.listeners.delete(wrapped);
        };
    }
    refresh() {
        const snapshot = this.status();
        const serialized = JSON.stringify(snapshot);
        if (serialized === this.lastPublished)
            return;
        this.lastPublished = serialized;
        for (const listener of this.listeners)
            this.notify(listener, snapshot);
    }
    start() {
        if (this.timer !== undefined || this.pollIntervalMs <= 0)
            return;
        this.refresh();
        this.timer = setInterval(() => this.refresh(), this.pollIntervalMs);
        this.timer.unref?.();
    }
    stop() {
        if (this.timer === undefined)
            return;
        clearInterval(this.timer);
        this.timer = undefined;
    }
    dispose() {
        this.stopLiveCapabilityFailover();
        this.stop();
        this.listeners.clear();
        for (const rpc of [...this.rpcs.values()])
            rpc.disposeInbound();
        this.rpcs.clear();
    }
    /** Trusted runtime policy updates the current capability owner; plugins only read it. */
    updateCapabilityOwnership(ownership) {
        if (ownership.capability.trim() === '') {
            throw new ClusterError('invalid-request', 'capability name is required');
        }
        this.owners.set(ownership.capability, cloneOwnership(ownership));
        this.refresh();
    }
    currentWriter(capability = 'memory-writer') {
        const explicit = this.owners.get(capability);
        if (explicit !== undefined)
            return explicit.ownerNodeId;
        const base = this.host.status();
        return base.configured ? base.leaderId : null;
    }
    createCapabilityFailover(options = {}) {
        const base = this.host.status();
        if (base.nodeId === null) {
            throw new ClusterError('not-configured', 'cluster plugin service is not configured');
        }
        const role = options.role ??
            (base.role === 'worker' || base.role === 'both' || base.role === 'voter'
                ? base.role
                : 'voter');
        const voters = [
            ...base.voters,
            ...(base.jointWith ?? []).filter((nodeId) => !base.voters.includes(nodeId)),
        ];
        return new CapabilityFailoverController({
            ...options,
            localNodeId: base.nodeId,
            voters,
            role,
            ...(this.host.now === undefined ? {} : { nowWall: this.host.now }),
        });
    }
    applyCapabilityFailover(snapshot) {
        const updatedAt = this.host.now?.() ?? Date.now();
        for (const [capability, ownership] of Object.entries(snapshot.capabilities)) {
            this.updateCapabilityOwnership({
                capability,
                ownerNodeId: ownership.ownerNodeId,
                generation: ownership.generation,
                mode: ownership.mode === 'emergency'
                    ? 'emergency'
                    : ownership.mode === 'none'
                        ? 'none'
                        : 'normal',
                term: ownership.term,
                epoch: ownership.epoch,
                updatedAt,
            });
        }
    }
    setCapabilityDurableReady(capability, ready) {
        if (ready)
            this.pendingDurableReady.add(capability);
        else
            this.pendingDurableReady.delete(capability);
        this.liveCapabilityController?.setDurableReady(capability, ready);
        this.refresh();
    }
    setOwnerProofRevocationChecker(checker) {
        this.ownerProofRevoked = checker;
    }
    setSettingsProofLifecycle(lifecycle) {
        this.settingsProofLifecycle = lifecycle;
    }
    capabilityFailoverSnapshot() {
        return this.capabilitySnapshot;
    }
    startLiveCapabilityFailover(options = {}) {
        if (this.liveCapabilityActive)
            return;
        this.liveCapabilityActive = true;
        this.liveCapabilityTimeoutMs = options.timeoutMs ?? 5 * 60_000;
        this.liveCapabilityDispose = this.registerPeerRpc(CAPABILITY_EXCHANGE_RPC, async () => ({
            nodeId: this.host.status().nodeId,
            capabilities: this.capabilitySnapshot?.capabilities ?? {},
        }));
        const intervalMs = options.intervalMs ?? 1000;
        if (intervalMs > 0) {
            void this.refreshCapabilityFailover().catch(() => undefined);
            this.liveCapabilityTimer = setInterval(() => {
                void this.refreshCapabilityFailover().catch(() => undefined);
            }, intervalMs);
            this.liveCapabilityTimer.unref?.();
        }
    }
    stopLiveCapabilityFailover() {
        if (!this.liveCapabilityActive)
            return;
        this.liveCapabilityActive = false;
        if (this.liveCapabilityTimer !== undefined) {
            clearInterval(this.liveCapabilityTimer);
            this.liveCapabilityTimer = undefined;
        }
        this.liveCapabilityDispose?.();
        this.liveCapabilityDispose = undefined;
        this.liveCapabilityController = undefined;
        this.capabilitySnapshot = undefined;
    }
    async refreshCapabilityFailover() {
        if (!this.liveCapabilityActive)
            return undefined;
        const base = this.host.status();
        if (!base.configured || base.nodeId === null)
            return undefined;
        const role = base.role === 'worker' || base.role === 'both' || base.role === 'voter' ? base.role : 'voter';
        const roster = [...new Set([...base.voters, ...(base.jointWith ?? [])])];
        let controller = this.liveCapabilityController;
        if (controller === undefined) {
            const lastSeenWall = this.host.capabilityLastSeen?.();
            const wall = this.host.now?.();
            controller = new CapabilityFailoverController({
                localNodeId: base.nodeId,
                voters: roster,
                role,
                timeoutMs: this.liveCapabilityTimeoutMs,
                ...(lastSeenWall === undefined ? {} : { lastSeenWall }),
                ...(wall === undefined ? {} : { startupWall: wall, nowWall: this.host.now }),
            });
            this.liveCapabilityController = controller;
            for (const capability of this.pendingDurableReady) {
                controller.setDurableReady(capability, true);
            }
        }
        controller.updateMembership({ voters: roster, role });
        const activeLeader = this.host.activeLeaderObservation?.() ?? null;
        controller.observeActiveLeader(activeLeader);
        const reachable = [base.nodeId];
        const observedOwners = {};
        const ineligible = {};
        const peers = roster.filter((nodeId) => nodeId !== base.nodeId);
        await Promise.all(peers.map(async (peer) => {
            try {
                const response = await this.host.requestPeer(peer, CAPABILITY_EXCHANGE_RPC, {}, 200);
                if (!isRecord(response) || response.nodeId !== peer)
                    return;
                reachable.push(peer);
                if (!isRecord(response.capabilities))
                    return;
                for (const [capability, ownership] of Object.entries(response.capabilities)) {
                    if (isRecord(ownership) &&
                        typeof ownership.ownerNodeId === 'string' &&
                        ownership.ownerNodeId.length > 0) {
                        observedOwners[capability] = { ownerNodeId: ownership.ownerNodeId };
                    }
                    if (isRecord(ownership) && ownership.emergencyEligible === false) {
                        ineligible[capability] = [...(ineligible[capability] ?? []), peer];
                    }
                }
            }
            catch {
                // An offline or revoked peer is outside the reachable component.
            }
        }));
        controller.observeReachableVoters(reachable);
        controller.observeEmergencyIneligible(ineligible);
        let snapshot = controller.evaluate();
        if (snapshot.returning.required && !snapshot.returning.checked) {
            if (activeLeader !== null && activeLeader.nodeId !== base.nodeId) {
                for (const capability of Object.keys(snapshot.capabilities)) {
                    observedOwners[capability] = { ownerNodeId: activeLeader.nodeId };
                }
            }
            controller.completeReturnCheck({ owners: observedOwners });
            snapshot = controller.evaluate();
        }
        this.capabilitySnapshot = snapshot;
        this.applyCapabilityFailover(snapshot);
        this.host.saveCapabilityLastSeen?.(this.host.now?.() ?? Date.now());
        return snapshot;
    }
    async completeCapabilityReconciliation(capability) {
        this.liveCapabilityController?.completeReconciliation(capability);
        return await this.refreshCapabilityFailover();
    }
    getPluginSettings(namespace) {
        if (!isPluginSettingsNamespace(namespace)) {
            throw new ClusterError('invalid-request', 'plugin settings namespace is invalid');
        }
        const entry = this.host.pluginSettingsState?.()?.entries[namespace];
        return entry === undefined
            ? undefined
            : JSON.parse(JSON.stringify(entry));
    }
    async setPluginSettings(input) {
        const base = this.host.status();
        if (!base.configured ||
            base.clusterId === null ||
            base.nodeId === null ||
            this.host.propose === undefined ||
            this.host.now === undefined) {
            throw new ClusterError('not-configured', 'cluster plugin service is not available');
        }
        validatePluginSettingsUpdate(input.namespace, input.schemaVersion, input.value, input.expectedRevision);
        const subject = {
            namespace: input.namespace,
            schemaVersion: input.schemaVersion,
            value: input.value,
            expectedRevision: input.expectedRevision,
        };
        const currentRevision = this.host.pluginSettingsState?.()?.entries[input.namespace]?.revision ?? 0;
        if (input.expectedRevision !== currentRevision) {
            throw new ClusterError('conflict', 'plugin settings revision is stale');
        }
        const proof = input.proof;
        const initializationProof = typeof proof === 'object' &&
            proof !== null &&
            proof.action === 'hindsight.initialize';
        if (initializationProof &&
            (input.namespace !== 'hindsight-memory' || input.schemaVersion !== 1)) {
            throw new ClusterError('binding-mismatch', 'owner proof does not match this settings update');
        }
        const binding = initializationProof
            ? pluginInitializationSettingsProofBinding(base.clusterId, subject, base.nodeId)
            : pluginSettingsProofBinding(base.clusterId, subject, base.nodeId);
        if (typeof proof !== 'object' ||
            proof === null ||
            proof.action !== binding.action ||
            proof.targetNode !== binding.targetNode ||
            proof.payloadHash !== binding.payloadHash) {
            throw new ClusterError('binding-mismatch', 'owner proof does not match this settings update');
        }
        const now = this.host.now();
        if (!Number.isFinite(proof.issuedAt) ||
            !Number.isFinite(proof.expiresAt) ||
            proof.expiresAt <= proof.issuedAt) {
            throw new ClusterError('invalid-proof', 'owner proof timestamps are invalid');
        }
        if (now < proof.issuedAt) {
            throw new ClusterError('proof-not-yet-valid', 'owner proof is not valid yet');
        }
        if (now > proof.expiresAt) {
            throw new ClusterError('proof-expired', 'owner proof has expired');
        }
        if (this.host.verifyOwnerProofIngress !== undefined) {
            try {
                await this.host.verifyOwnerProofIngress(proof, binding);
            }
            catch (error) {
                const code = typeof error === 'object' && error !== null && 'code' in error
                    ? String(error.code)
                    : 'invalid-proof';
                throw new ClusterError(code, error instanceof Error ? error.message : 'owner proof verification failed');
            }
        }
        if (this.ownerProofRevoked?.(proof.proofId) === true) {
            throw new ClusterError('proof-replayed', 'owner proof was revoked');
        }
        this.settingsProofLifecycle?.begin(proof);
        let committed = false;
        let uncertain = false;
        try {
            try {
                await this.host.propose({
                    type: 'plugin.settings.update',
                    id: `settings-${randomUUID()}`,
                    clusterId: base.clusterId,
                    actorNodeId: base.nodeId,
                    ...subject,
                    at: now,
                    proof,
                });
            }
            catch (error) {
                // Raft may have appended the command before rejecting; burn the proof.
                uncertain = true;
                throw error;
            }
            const next = this.host.pluginSettingsState?.()?.entries[input.namespace];
            if (next === undefined || next.revision <= currentRevision) {
                throw new ClusterError('proposal-rejected', 'plugin settings update was rejected');
            }
            if (next.revision !== currentRevision + 1 || next.proofId !== proof.proofId) {
                throw new ClusterError('conflict', 'plugin settings revision changed concurrently');
            }
            committed = true;
            return JSON.parse(JSON.stringify(next));
        }
        finally {
            this.settingsProofLifecycle?.finish(proof, committed || uncertain);
        }
    }
    registerPeerRpc(method, handler) {
        if (typeof method !== 'string' ||
            method.length > MAX_PLUGIN_RPC_METHOD_LENGTH ||
            !PLUGIN_RPC_METHOD.test(method)) {
            throw new ClusterError('invalid-request', 'plugin RPC method must match plugin.<pluginId>.<method>');
        }
        if (typeof handler !== 'function') {
            throw new ClusterError('invalid-request', 'plugin RPC handler must be a function');
        }
        if (this.rpcs.has(method)) {
            throw new ClusterError('invalid-request', `plugin RPC ${method} is already registered`);
        }
        let registered;
        const inbound = async (params, from) => {
            if (registered === undefined || this.rpcs.get(method) !== registered) {
                throw new ClusterError('invalid-request', `plugin RPC ${method} is not registered`);
            }
            this.host.authorizePeer(from);
            return await handler(params, from);
        };
        const disposeInbound = this.host.registerInbound(method, inbound);
        registered = { handler, disposeInbound };
        this.rpcs.set(method, registered);
        let disposed = false;
        return () => {
            if (disposed)
                return;
            disposed = true;
            if (this.rpcs.get(method) !== registered)
                return;
            this.rpcs.delete(method);
            disposeInbound();
        };
    }
    async callCurrentWriter(capability, method, params, options = {}) {
        const owner = this.currentWriter(capability);
        if (owner === null) {
            throw new ClusterError('leader-unavailable', `no current owner for ${capability}`);
        }
        const rpc = this.rpcs.get(method);
        if (rpc === undefined) {
            throw new ClusterError('invalid-request', `plugin RPC ${method} is not registered`);
        }
        const status = this.host.status();
        if (owner === status.nodeId) {
            this.host.authorizePeer(owner);
            return (await rpc.handler(params, owner));
        }
        return await this.host.requestPeer(owner, method, params, options.timeoutMs);
    }
    async callPeer(nodeId, method, params, options = {}) {
        if (!this.rpcs.has(method)) {
            throw new ClusterError('invalid-request', `plugin RPC ${method} is not registered`);
        }
        return await this.host.requestPeer(nodeId, method, params, options.timeoutMs);
    }
    notify(listener, snapshot) {
        try {
            listener(snapshot);
        }
        catch {
            // A broken observer must not prevent other plugins from receiving leadership changes.
        }
    }
}
