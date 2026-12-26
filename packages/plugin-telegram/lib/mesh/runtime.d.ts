import type { BridgeLogger, SessionControllerLike, SessionsLike, SessionTitleLike } from '../surfaces.js';
import { Connector } from './connector.js';
import { Hub, type HubTelegram } from './hub.js';
import { type HubState } from './protocol.js';
import { RaftNode } from './raft.js';
import { type MeshTlsConfig, MeshTransport } from './raft-transport.js';
import { type MeshConfig } from './settings.js';
/** Services and credentials supplied by the Host plugin entry. */
export interface MeshRuntimeOptions {
    readonly nodeId: string;
    readonly label: string;
    readonly ownerId: number;
    readonly chatId: number;
    readonly token?: string;
    readonly mesh: MeshConfig;
    readonly stateDir: string;
    readonly tls?: MeshTlsConfig;
    readonly telegram?: HubTelegram;
    readonly controller?: SessionControllerLike | undefined;
    readonly sessions?: SessionsLike | undefined;
    readonly sessionTitle?: SessionTitleLike | undefined;
    readonly sessionQuery?: ConstructorParameters<typeof Connector>[0]['sessionQuery'];
    readonly workspaceRegistry?: ConstructorParameters<typeof Connector>[0]['workspaceRegistry'];
    readonly agentPresets?: ConstructorParameters<typeof Connector>[0]['agentPresets'];
    readonly pollTimeoutSec?: number;
    readonly questionTtlMs?: number;
    readonly approvalWaitMs?: number;
    readonly logger?: BridgeLogger;
}
/** Owns transport, Raft, Connector and Hub for one process. */
export declare class MeshRuntime {
    readonly nodeId: string;
    readonly voters: readonly string[];
    readonly connector: Connector;
    readonly hub: Hub;
    readonly raft: RaftNode<HubState>;
    readonly transport: MeshTransport;
    private readonly hubMachine;
    private readonly stateDir;
    private tickTimer;
    private started;
    private stopped;
    constructor(options: MeshRuntimeOptions);
    private handleConnectorRpc;
    private callConnector;
    private callHub;
    /** Start listening before Raft starts sending; begin connector ticks and the Hub loops. */
    start(): Promise<void>;
    /** Stop all loops, fence Telegram, then close Raft and the TLS listener. */
    stop(): Promise<void>;
}
