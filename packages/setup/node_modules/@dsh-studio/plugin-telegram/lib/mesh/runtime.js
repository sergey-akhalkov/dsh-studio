/** Symmetric runtime: every node runs a Connector, a Raft voter and a hot-standby Hub. */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createMeshRaftTransport, DEFAULT_CAPABILITY_TIMEOUT_MS, FileRaftStorage, MeshRpcError, MeshTransport, RaftNode, registerRaftHandlers, } from '@dsh-studio/mesh-core';
import { TelegramClient } from '../telegram-client.js';
import { HUB_PARTITION_DISCLOSURE, HubCapabilityManager } from './capability.js';
import { Connector } from './connector.js';
import { compareJournalCommands, EmergencyJournal, OverlayHubStateMachine, } from './emergency-journal.js';
import { EventRecoveryReplicator, EventRecoveryStore, } from './event-recovery.js';
import { Hub, } from './hub.js';
import { applyHubCommand } from './model.js';
import { emptyHubState } from './protocol.js';
import { loadMeshTls, meshPeers, meshVoters } from './settings.js';
const REPLACE_ATTEMPTS = 5;
function isRetryableReplaceError(error) {
    const code = error?.code;
    return code === 'EPERM' || code === 'EBUSY' || code === 'EACCES';
}
/** Windows antivirus and readers can briefly lock the destination during replace. */
export async function replaceFileWithRetry(replace, source, target) {
    for (let attempt = 0;; attempt += 1) {
        try {
            await replace(source, target);
            return;
        }
        catch (error) {
            if (attempt >= REPLACE_ATTEMPTS - 1 || !isRetryableReplaceError(error))
                throw error;
            await new Promise((resolve) => setTimeout(resolve, 25 * 2 ** attempt));
        }
    }
}
/** Owns transport, Raft, Connector and Hub for one process. */
export class MeshRuntime {
    nodeId;
    connector;
    hub;
    raft;
    transport;
    journal;
    capability;
    recovery;
    recoveryReplicator;
    stateDir;
    leaseDurationMs;
    logger;
    recoverySyncIntervalMs;
    onConfigChange;
    tickTimer;
    recoveryTimer;
    started = false;
    stopped = false;
    constructor(options) {
        this.nodeId = options.nodeId;
        this.stateDir = options.stateDir;
        this.logger = options.logger;
        this.recoverySyncIntervalMs = options.recoverySyncIntervalMs ?? 250;
        this.onConfigChange = options.onConfigChange;
        mkdirSync(this.stateDir, { recursive: true });
        const tls = options.tls ??
            (options.psk === undefined &&
                options.mesh.caFile !== undefined &&
                options.mesh.certFile !== undefined &&
                options.mesh.keyFile !== undefined
                ? loadMeshTls(options.mesh)
                : undefined);
        this.transport = new MeshTransport({
            nodeId: options.nodeId,
            host: options.mesh.listenHost,
            port: options.mesh.listenPort,
            ...(tls === undefined ? {} : { tls }),
            ...(options.psk === undefined ? {} : { psk: options.psk }),
            peers: options.peers ?? meshPeers(options.mesh),
            requestTimeoutMs: Math.max(5000, options.mesh.rpcTimeoutMs ?? 15_000),
        });
        const voters = [...(options.voters ?? meshVoters(options.nodeId, options.mesh))];
        const pollTimeoutSec = Math.min(10, Math.max(1, options.pollTimeoutSec ?? options.mesh.pollTimeoutSec ?? 5));
        const heartbeatIntervalMs = options.mesh.heartbeatIntervalMs ?? 250;
        const leaseDurationMs = options.mesh.leaseDurationMs ?? 1500;
        this.leaseDurationMs = leaseDurationMs;
        const rpcTimeoutMs = options.mesh.rpcTimeoutMs ?? 1500;
        const electionTimeoutMs = Math.max(options.mesh.electionTimeoutMs ?? 2000, leaseDurationMs);
        const handoffDelayMs = Math.max(options.mesh.handoffDelayMs ?? 0, (pollTimeoutSec + 5) * 1000, leaseDurationMs + rpcTimeoutMs + 1000);
        this.raft = new RaftNode({
            id: options.nodeId,
            voters,
            ...(options.initialEndpoints === undefined
                ? {}
                : { initialEndpoints: options.initialEndpoints }),
            ...(options.learner === undefined ? {} : { learner: options.learner }),
            transport: createMeshRaftTransport(this.transport, {
                timeoutMs: rpcTimeoutMs,
            }),
            storage: new FileRaftStorage({
                path: join(this.stateDir, `raft-${options.nodeId}.json`),
            }),
            initialState: () => options.initialHubState ?? emptyHubState(),
            onApply: (state, entry) => entry.noop === true ? state : applyHubCommand(state, entry.command),
            heartbeatIntervalMs,
            electionTimeoutMs,
            leaseDurationMs,
            handoffDelayMs,
            rpcTimeoutMs,
            onError: (error) => options.logger?.warn(`telegram mesh Raft error: ${messageOf(error)}`),
            onConfigChange: (config) => this.applyClusterConfig(config),
        });
        this.journal = new EmergencyJournal({
            stateDir: this.stateDir,
            nodeId: options.nodeId,
        });
        this.recovery = new EventRecoveryStore({
            nodeId: options.nodeId,
            stateDir: this.stateDir,
            ...(options.recoveryMaxEvents === undefined ? {} : { maxEvents: options.recoveryMaxEvents }),
            onReport: (message) => options.logger?.warn(`telegram mesh recovery: ${message}`),
        });
        const overlay = new OverlayHubStateMachine(this.journal, () => this.raft.state);
        const failoverTimeoutMs = options.failoverTimeoutMs ?? options.mesh.failoverTimeoutMs ?? DEFAULT_CAPABILITY_TIMEOUT_MS;
        const exchangeTimeoutMs = Math.max(150, options.mesh.rpcTimeoutMs ?? 500);
        this.capability = new HubCapabilityManager({
            localNodeId: options.nodeId,
            initialVoters: voters,
            role: options.learner === true ? 'worker' : 'voter',
            timeoutMs: failoverTimeoutMs,
            stateDir: this.stateDir,
            journal: this.journal,
            baseState: () => this.raft.state,
            activeLeader: () => this.observeRaftLeader(),
            proposeRaft: (command) => this.raft.propose(command),
            exchange: {
                exchange: async (peerId, payload) => await this.transport.request(peerId, 'hub.capabilityExchange', payload, {
                    timeoutMs: exchangeTimeoutMs,
                }),
            },
            membership: () => ({
                voters: this.raft.voters,
                role: (this.raft.isLearner ? 'worker' : 'voter'),
            }),
            syncFromOwner: async (ownerNodeId) => await this.syncStateFromOwner(ownerNodeId),
            replayToOwner: async (ownerNodeId, commands, reconciliationId) => await this.replayJournalToOwner(ownerNodeId, commands, reconciliationId),
            refreshIntervalMs: options.capabilityRefreshIntervalMs ?? 200,
            ...(options.logger === undefined ? {} : { logger: options.logger }),
        });
        const leadership = this.capability.leadership();
        const proposer = this.capability.proposer();
        this.recoveryReplicator = new EventRecoveryReplicator({
            nodeId: options.nodeId,
            recovery: this.recovery,
            peers: () => this.transport.peerIds().filter((id) => id !== options.nodeId),
            request: (peerId, method, params) => this.transport.request(peerId, method, params, { timeoutMs: 1500 }),
            intervalMs: options.recoverySyncIntervalMs ?? 250,
            ...(options.logger === undefined ? {} : { logger: options.logger }),
        });
        const hubRpc = {
            call: (method, params, options) => this.callHub(method, params, options),
        };
        this.connector = new Connector({
            nodeId: options.nodeId,
            label: options.label,
            statePath: join(this.stateDir, `connector-${options.nodeId}.json`),
            hub: hubRpc,
            recovery: this.recovery,
            controller: options.controller,
            sessions: options.sessions,
            sessionTitle: options.sessionTitle,
            sessionQuery: options.sessionQuery,
            workspaceRegistry: options.workspaceRegistry,
            agentPresets: options.agentPresets,
            ...(options.media === undefined
                ? options.token === undefined || options.token.trim() === ''
                    ? {}
                    : { media: new TelegramClient({ token: options.token }) }
                : { media: options.media }),
            ...(options.fileUploads === undefined ? {} : { fileUploads: options.fileUploads }),
            ...(options.speechToText === undefined ? {} : { speechToText: options.speechToText }),
            ...(options.services === undefined ? {} : { services: options.services }),
            ...(options.questionTtlMs === undefined ? {} : { questionTtlMs: options.questionTtlMs }),
            ...(options.approvalWaitMs === undefined ? {} : { approvalWaitMs: options.approvalWaitMs }),
            ...(options.logger === undefined ? {} : { logger: options.logger }),
        });
        const peers = {
            localNodeId: options.nodeId,
            nodeIds: () => [...this.raft.voters],
            call: (nodeId, method, params, options) => this.callConnector(nodeId, method, params, options),
        };
        this.hub = new Hub({
            nodeId: options.nodeId,
            ownerId: options.ownerId,
            chatId: options.chatId,
            pollTimeoutSec,
            state: overlay,
            leadership,
            proposer,
            peers,
            recovery: this.recovery,
            telegram: options.telegram ??
                (() => {
                    if (options.token === undefined || options.token.trim() === '') {
                        throw new MeshRpcError('invalid-config', 'mesh mode requires the configured bot token on every candidate');
                    }
                    return new TelegramClient({ token: options.token });
                })(),
            ...(options.logger === undefined ? {} : { logger: options.logger }),
            ...(options.cluster === undefined ? {} : { cluster: options.cluster }),
        });
        registerRaftHandlers(this.transport, this.raft);
        for (const method of [
            'connector.status',
            'connector.title',
            'connector.list',
            'connector.create',
            'connector.prompt',
            'connector.stop',
        ]) {
            this.transport.register(method, (params, from) => this.handleConnectorRpc(from, method, params));
        }
        for (const method of [
            'hub.events',
            'hub.fileShare',
            'hub.typing',
            'hub.interactionReport',
            'hub.interactionPoll',
            'hub.interactionClose',
            'hub.heartbeat',
        ]) {
            this.transport.register(method, (params, from) => this.hub.handleRpc(from, method, params));
        }
        this.transport.register('hub.capabilityExchange', (params, from) => this.capability.handleExchange(from, params));
        this.transport.register('hub.replayJournal', (params, from) => this.handleReplayJournalRpc(from, params));
        this.transport.register('hub.stateSync', (params, from) => this.handleStateSyncRpc(from, params));
        this.transport.register('recovery.exchange', (params, from) => this.handleRecoveryExchange(from, params));
    }
    get voters() {
        return this.raft.voters;
    }
    applyClusterConfig(config) {
        for (const [id, endpoint] of Object.entries(config.endpoints)) {
            if (id === this.nodeId)
                continue;
            this.transport.upsertPeer({ id, host: endpoint.host, port: endpoint.port });
        }
        const known = new Set([
            ...config.voters,
            ...(config.workers ?? []),
            ...(config.jointWith ?? []),
            ...Object.keys(config.endpoints),
        ]);
        for (const id of this.transport.peerIds()) {
            if (id !== this.nodeId && !known.has(id))
                this.transport.removePeer(id);
        }
        this.onConfigChange?.(config);
    }
    async handleConnectorRpc(from, method, params) {
        return await this.connector.handle(method, params, from);
    }
    async callConnector(nodeId, method, params, options) {
        if (nodeId === this.nodeId)
            return (await raceAbort(this.handleConnectorRpc(this.nodeId, method, params), options?.signal));
        return await this.transport.request(nodeId, method, params, options);
    }
    observeRaftLeader() {
        const lease = this.raft.activeLease();
        if (lease !== null) {
            return { nodeId: this.nodeId, term: lease.term, epoch: lease.epoch };
        }
        if (this.raft.role === 'follower' && this.raft.leaderId !== null) {
            const confirmed = this.raft.quorumConfirmedAt(Math.max(this.leaseDurationMs, 250));
            if (confirmed !== null) {
                return { nodeId: this.raft.leaderId, term: this.raft.term, epoch: 0 };
            }
        }
        return null;
    }
    async syncStateFromOwner(ownerNodeId) {
        const response = await this.transport.request(ownerNodeId, 'hub.stateSync', { nodeId: this.nodeId }, { timeoutMs: 3000 });
        if (typeof response !== 'object' || response === null)
            return;
        const value = response;
        if (value.nodeId !== ownerNodeId)
            return;
        const reconciliationId = typeof value.reconciliationId === 'string' && value.reconciliationId.length > 0
            ? value.reconciliationId
            : undefined;
        if (Array.isArray(value.journal) || reconciliationId !== undefined) {
            const records = (Array.isArray(value.journal) ? value.journal : []).filter((entry) => typeof entry === 'object' &&
                entry !== null &&
                typeof entry.id === 'string' &&
                typeof entry.seq === 'number' &&
                typeof entry.recordedAt === 'number' &&
                typeof entry.command === 'object' &&
                entry.command !== null);
            this.journal.merge(records, this.raft.state, reconciliationId);
        }
        if (typeof value.recovery === 'object' && value.recovery !== null) {
            this.recovery.merge(value.recovery);
        }
    }
    async replayJournalToOwner(ownerNodeId, commands, reconciliationId) {
        const recoveryId = reconciliationId ?? this.journal.reconciliationId;
        const response = await this.transport.request(ownerNodeId, 'hub.replayJournal', {
            nodeId: this.nodeId,
            commands,
            ...(recoveryId === undefined ? {} : { reconciliationId: recoveryId }),
        }, { timeoutMs: 3000 });
        if (typeof response !== 'object' || response === null) {
            return { accepted: [], raftApplied: [] };
        }
        const value = response;
        const accepted = Array.isArray(value.accepted)
            ? value.accepted.filter((entry) => typeof entry === 'string')
            : [];
        const raftApplied = Array.isArray(value.raftApplied)
            ? value.raftApplied.filter((entry) => typeof entry === 'string')
            : [];
        return { accepted, raftApplied };
    }
    async handleReplayJournalRpc(from, params) {
        const value = (params ?? {});
        if (value.nodeId !== from) {
            throw new MeshRpcError('forbidden', 'journal replay nodeId does not match authenticated peer');
        }
        if (!Array.isArray(value.commands)) {
            throw new MeshRpcError('bad-request', 'journal replay commands are missing');
        }
        const records = value.commands.filter((entry) => typeof entry === 'object' &&
            entry !== null &&
            typeof entry.id === 'string' &&
            typeof entry.seq === 'number' &&
            typeof entry.recordedAt === 'number' &&
            typeof entry.command === 'object' &&
            entry.command !== null);
        if (value.reconciliationId !== undefined &&
            (typeof value.reconciliationId !== 'string' || value.reconciliationId === '')) {
            throw new MeshRpcError('bad-request', 'journal replay reconciliation id is invalid');
        }
        const reconciliationId = typeof value.reconciliationId === 'string' ? value.reconciliationId : undefined;
        records.sort(compareJournalCommands);
        try {
            return await this.capability.acceptReplay(records, reconciliationId);
        }
        catch (error) {
            const code = typeof error === 'object' &&
                error !== null &&
                typeof error.code === 'string'
                ? error.code
                : 'not-leader';
            throw new MeshRpcError(code, messageOf(error));
        }
    }
    handleStateSyncRpc(from, params) {
        const value = (params ?? {});
        if (value.nodeId !== undefined && value.nodeId !== from) {
            throw new MeshRpcError('forbidden', 'state sync nodeId does not match authenticated peer');
        }
        return {
            nodeId: this.nodeId,
            ownership: this.capability.ownership(),
            ...(this.journal.reconciliationId === undefined
                ? {}
                : { reconciliationId: this.journal.reconciliationId }),
            journal: this.journal.allCommands(),
            recovery: this.recovery.snapshot(),
        };
    }
    handleRecoveryExchange(from, params) {
        const value = (params ?? {});
        if (value.nodeId !== from) {
            throw new MeshRpcError('forbidden', 'recovery exchange nodeId does not match peer');
        }
        if (typeof value.snapshot !== 'object' || value.snapshot === null) {
            throw new MeshRpcError('bad-request', 'recovery snapshot is missing');
        }
        try {
            this.recovery.merge(value.snapshot);
        }
        catch (error) {
            throw new MeshRpcError('recovery-error', messageOf(error));
        }
        return { nodeId: this.nodeId, snapshot: this.recovery.snapshot() };
    }
    /** Copy events/receipts to available peers, then offer durable copies to the active Hub. */
    async syncRecoveryOnce() {
        await this.recoveryReplicator.syncOnce();
        if (this.stopped)
            return;
        const ownership = this.capability.ownership();
        if (!ownership.localIsOwner || !ownership.servingAllowed)
            return;
        const events = this.recovery.deliverableEvents();
        if (events.length === 0)
            return;
        try {
            await this.hub.ingestRecoveredEvents(events);
        }
        catch (error) {
            this.optionsLoggerWarn(`telegram mesh recovery event offer failed: ${messageOf(error)}`);
        }
    }
    async callHub(method, params, options) {
        const owner = this.capability.ownership().ownerNodeId;
        if (owner === null)
            throw new MeshRpcError('no-leader', 'no active Hub owner is known yet');
        if (owner === this.nodeId) {
            return (await raceAbort(this.hub.handleRpc(this.nodeId, method, params), options?.signal));
        }
        return await this.transport.request(owner, method, params, options);
    }
    /** Public RPC entry used by Connector services and tests; routes hub.* to the capability owner. */
    async callHubRpc(method, params, options) {
        return await this.callHub(method, params, options);
    }
    /** Capability ownership, partition disclosure, Telegram conflict and recovery status. */
    emergencyStatus() {
        return {
            capability: this.capability.status(),
            hub: this.hub.status(),
            recovery: {
                ...this.recovery.status(),
                replication: this.recoveryReplicator.status(),
            },
            connector: this.connector.recoveryStatus(),
            disclosure: HUB_PARTITION_DISCLOSURE,
        };
    }
    optionsLoggerWarn(message) {
        this.logger?.warn(message);
    }
    /** Start listening before Raft starts sending; begin connector ticks and the Hub loops. */
    async start() {
        if (this.started)
            return;
        this.started = true;
        await this.transport.start();
        await this.raft.start();
        if (this.raft.voters.length === 1 && !this.raft.isActiveLeader()) {
            const deadline = Date.now() + 500;
            while (!this.raft.isActiveLeader() && !this.stopped && Date.now() < deadline) {
                await new Promise((resolve) => setTimeout(resolve, 10));
            }
        }
        await this.capability.start();
        this.hub.start();
        this.recoveryTimer = setInterval(() => {
            void this.syncRecoveryOnce().catch(() => undefined);
        }, this.recoverySyncIntervalMs);
        this.recoveryTimer.unref?.();
        this.tickTimer = setInterval(() => {
            void this.connector.tick();
        }, 250);
        this.tickTimer.unref?.();
        void this.connector.tick();
        void this.syncRecoveryOnce().catch(() => undefined);
    }
    /** Stop all loops, fence Telegram, then close Raft and the TLS listener. */
    async stop() {
        if (this.stopped)
            return;
        this.stopped = true;
        if (this.tickTimer !== undefined)
            clearInterval(this.tickTimer);
        if (this.recoveryTimer !== undefined)
            clearInterval(this.recoveryTimer);
        this.capability.stop();
        this.recoveryReplicator.stop();
        this.hub.stop();
        this.connector.stop();
        await Promise.allSettled([this.raft.stop(), this.transport.stop()]);
    }
}
function messageOf(error) {
    return error instanceof Error ? error.message : 'unknown error';
}
function raceAbort(promise, signal) {
    if (signal === undefined)
        return promise;
    if (signal.aborted) {
        promise.catch(() => undefined);
        return Promise.reject(new MeshRpcError('aborted', 'RPC was aborted'));
    }
    return new Promise((resolve, reject) => {
        const finish = (settle) => {
            signal.removeEventListener('abort', onAbort);
            settle();
        };
        const onAbort = () => {
            finish(() => reject(new MeshRpcError('aborted', 'RPC was aborted')));
        };
        signal.addEventListener('abort', onAbort, { once: true });
        promise.then((value) => finish(() => resolve(value)), (error) => finish(() => reject(error)));
    });
}
