/** Symmetric runtime: every node runs a Connector, a Raft voter and a hot-standby Hub. */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { TelegramClient } from '../telegram-client.js';
import { Connector } from './connector.js';
import { Hub, } from './hub.js';
import { applyHubCommand, HubStateMachine } from './model.js';
import { emptyHubState } from './protocol.js';
import { RaftNode } from './raft.js';
import { createMeshRaftTransport, MeshRpcError, MeshTransport, registerRaftHandlers, } from './raft-transport.js';
import { loadMeshTls, meshPeers, meshVoters } from './settings.js';
/** Durable Raft term/vote/log file. Corrupt state fails closed; it is never silently reset. */
class FileRaftStorage {
    options;
    constructor(options) {
        this.options = options;
    }
    load() {
        if (!existsSync(this.options.path))
            return null;
        const raw = JSON.parse(readFileSync(this.options.path, 'utf8'));
        return raw;
    }
    save(state) {
        mkdirSync(dirname(this.options.path), { recursive: true });
        const temp = `${this.options.path}.${process.pid}.tmp`;
        writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
        renameSync(temp, this.options.path);
    }
}
/** Owns transport, Raft, Connector and Hub for one process. */
export class MeshRuntime {
    nodeId;
    voters;
    connector;
    hub;
    raft;
    transport;
    hubMachine;
    stateDir;
    tickTimer;
    started = false;
    stopped = false;
    constructor(options) {
        this.nodeId = options.nodeId;
        this.voters = meshVoters(options.nodeId, options.mesh);
        this.stateDir = options.stateDir;
        mkdirSync(this.stateDir, { recursive: true });
        this.transport = new MeshTransport({
            nodeId: options.nodeId,
            host: options.mesh.listenHost,
            port: options.mesh.listenPort,
            tls: options.tls ?? loadMeshTls(options.mesh),
            peers: meshPeers(options.mesh),
            requestTimeoutMs: Math.max(5000, options.mesh.rpcTimeoutMs ?? 15_000),
        });
        this.hubMachine = new HubStateMachine();
        const voters = [...this.voters];
        const pollTimeoutSec = Math.min(10, Math.max(1, options.pollTimeoutSec ?? options.mesh.pollTimeoutSec ?? 5));
        const heartbeatIntervalMs = options.mesh.heartbeatIntervalMs ?? 250;
        const leaseDurationMs = options.mesh.leaseDurationMs ?? 1500;
        const rpcTimeoutMs = options.mesh.rpcTimeoutMs ?? 1500;
        const electionTimeoutMs = Math.max(options.mesh.electionTimeoutMs ?? 2000, leaseDurationMs);
        const handoffDelayMs = Math.max(options.mesh.handoffDelayMs ?? 0, (pollTimeoutSec + 5) * 1000, leaseDurationMs + rpcTimeoutMs + 1000);
        this.raft = new RaftNode({
            id: options.nodeId,
            voters,
            transport: createMeshRaftTransport(this.transport, {
                timeoutMs: rpcTimeoutMs,
            }),
            storage: new FileRaftStorage({ path: join(this.stateDir, `raft-${options.nodeId}.json`) }),
            initialState: () => emptyHubState(),
            onApply: (state, entry) => {
                if (entry.noop === true)
                    return state;
                const next = applyHubCommand(state, entry.command);
                this.hubMachine.reset(next);
                return next;
            },
            heartbeatIntervalMs,
            electionTimeoutMs,
            leaseDurationMs,
            handoffDelayMs,
            rpcTimeoutMs,
            onError: (error) => options.logger?.warn(`telegram mesh Raft error: ${messageOf(error)}`),
        });
        const hubRpc = {
            call: (method, params) => this.callHub(method, params),
        };
        this.connector = new Connector({
            nodeId: options.nodeId,
            label: options.label,
            statePath: join(this.stateDir, `connector-${options.nodeId}.json`),
            hub: hubRpc,
            controller: options.controller,
            sessions: options.sessions,
            sessionTitle: options.sessionTitle,
            sessionQuery: options.sessionQuery,
            workspaceRegistry: options.workspaceRegistry,
            agentPresets: options.agentPresets,
            ...(options.questionTtlMs === undefined ? {} : { questionTtlMs: options.questionTtlMs }),
            ...(options.approvalWaitMs === undefined ? {} : { approvalWaitMs: options.approvalWaitMs }),
            ...(options.logger === undefined ? {} : { logger: options.logger }),
        });
        const leadership = {
            isActiveLeader: () => this.raft.isActiveLeader(),
            activeLease: () => {
                const lease = this.raft.activeLease();
                return lease === null ? undefined : { term: lease.term, epoch: lease.epoch };
            },
            term: () => this.raft.term,
        };
        const proposer = {
            propose: (command) => this.raft.propose(command),
        };
        const peers = {
            localNodeId: options.nodeId,
            nodeIds: () => [...this.voters],
            call: (nodeId, method, params) => this.callConnector(nodeId, method, params),
        };
        this.hub = new Hub({
            nodeId: options.nodeId,
            ownerId: options.ownerId,
            chatId: options.chatId,
            pollTimeoutSec,
            state: this.hubMachine,
            leadership,
            proposer,
            peers,
            telegram: options.telegram ??
                (() => {
                    if (options.token === undefined || options.token.trim() === '') {
                        throw new MeshRpcError('invalid-config', 'mesh mode requires the configured bot token on every candidate');
                    }
                    return new TelegramClient({ token: options.token });
                })(),
            ...(options.logger === undefined ? {} : { logger: options.logger }),
        });
        registerRaftHandlers(this.transport, this.raft);
        for (const method of [
            'connector.status',
            'connector.list',
            'connector.create',
            'connector.prompt',
            'connector.stop',
        ]) {
            this.transport.register(method, (params, from) => this.handleConnectorRpc(from, method, params));
        }
        for (const method of [
            'hub.events',
            'hub.interactionReport',
            'hub.interactionPoll',
            'hub.interactionClose',
            'hub.heartbeat',
        ]) {
            this.transport.register(method, (params, from) => this.hub.handleRpc(from, method, params));
        }
    }
    async handleConnectorRpc(from, method, params) {
        void from;
        return await this.connector.handle(method, params);
    }
    async callConnector(nodeId, method, params) {
        if (nodeId === this.nodeId)
            return (await this.handleConnectorRpc(this.nodeId, method, params));
        return await this.transport.request(nodeId, method, params);
    }
    async callHub(method, params) {
        const leader = this.raft.leaderId;
        if (leader === null)
            throw new MeshRpcError('no-leader', 'no active Hub leader is known yet');
        if (leader === this.nodeId)
            return (await this.hub.handleRpc(this.nodeId, method, params));
        return await this.transport.request(leader, method, params);
    }
    /** Start listening before Raft starts sending; begin connector ticks and the Hub loops. */
    async start() {
        if (this.started)
            return;
        this.started = true;
        await this.transport.start();
        await this.raft.start();
        this.hub.start();
        this.tickTimer = setInterval(() => {
            void this.connector.tick();
        }, 250);
        this.tickTimer.unref?.();
        void this.connector.tick();
    }
    /** Stop all loops, fence Telegram, then close Raft and the TLS listener. */
    async stop() {
        if (this.stopped)
            return;
        this.stopped = true;
        if (this.tickTimer !== undefined)
            clearInterval(this.tickTimer);
        this.hub.stop();
        this.connector.stop();
        await Promise.allSettled([this.raft.stop(), this.transport.stop()]);
    }
}
function messageOf(error) {
    return error instanceof Error ? error.message : 'unknown error';
}
