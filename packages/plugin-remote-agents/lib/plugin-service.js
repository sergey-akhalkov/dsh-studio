/** Narrow cluster service exposed to other Host plugins. */
import { randomUUID } from 'node:crypto';
import { CapabilityFailoverController, } from '@dsh-studio/mesh-core';
import { ClusterError } from './cluster.js';
import { isPluginSettingsNamespace, pluginSettingsProofBinding, validatePluginSettingsUpdate, } from './plugin-settings.js';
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
        return new CapabilityFailoverController({
            ...options,
            localNodeId: base.nodeId,
            voters: base.voters,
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
    getPluginSettings(namespace) {
        if (!isPluginSettingsNamespace(namespace)) {
            throw new ClusterError('invalid-request', 'plugin settings namespace is invalid');
        }
        const entry = this.host.pluginSettingsState?.()?.entries[namespace];
        return entry === undefined ? undefined : JSON.parse(JSON.stringify(entry));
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
        const binding = pluginSettingsProofBinding(base.clusterId, subject, base.nodeId);
        const proof = input.proof;
        if (typeof proof !== 'object' ||
            proof === null ||
            proof.action !== binding.action ||
            proof.targetNode !== binding.targetNode ||
            proof.payloadHash !== binding.payloadHash) {
            throw new ClusterError('binding-mismatch', 'owner proof does not match this settings update');
        }
        await this.host.propose({
            type: 'plugin.settings.update',
            id: `settings-${randomUUID()}`,
            clusterId: base.clusterId,
            actorNodeId: base.nodeId,
            ...subject,
            at: this.host.now(),
            proof,
        });
        const next = this.host.pluginSettingsState?.()?.entries[input.namespace];
        if (next === undefined || next.revision <= currentRevision) {
            throw new ClusterError('proposal-rejected', 'plugin settings update was rejected');
        }
        return JSON.parse(JSON.stringify(next));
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
