import type { BridgeLogger, SessionControllerLike, SessionsLike, SessionTitleLike } from '../surfaces.js';
import { Connector } from './connector.js';
import { Hub, type HubTelegram } from './hub.js';
import { type HubState } from './protocol.js';
import { type RaftClusterConfig, RaftNode, type RaftPeerEndpoint } from './raft.js';
import { type MeshPeerEndpoint, type MeshPskConfig, type MeshTlsConfig, MeshTransport } from './raft-transport.js';
import { type MeshConfig } from './settings.js';
/** Windows antivirus and readers can briefly lock the destination during replace. */
export declare function replaceFileWithRetry(replace: (source: string, target: string) => Promise<void>, source: string, target: string): Promise<void>;
/** Services and credentials supplied by the Host plugin entry. */
export interface MeshRuntimeOptions {
    readonly nodeId: string;
    readonly label: string;
    readonly ownerId: number;
    readonly chatId: number;
    readonly token?: string;
    readonly mesh: Omit<MeshConfig, 'caFile' | 'certFile' | 'keyFile'> & Partial<Pick<MeshConfig, 'caFile' | 'certFile' | 'keyFile'>>;
    readonly stateDir: string;
    readonly tls?: MeshTlsConfig;
    readonly psk?: MeshPskConfig;
    readonly peers?: readonly MeshPeerEndpoint[];
    /** Initial voter set; defaults to the static mesh peers. */
    readonly voters?: readonly string[];
    readonly initialEndpoints?: Readonly<Record<string, RaftPeerEndpoint>>;
    /** A fresh node waiting for the Hub to add it as a voter. */
    readonly learner?: boolean;
    readonly onConfigChange?: (config: RaftClusterConfig) => void;
    readonly cluster?: {
        add(nodeId: string): Promise<string>;
    };
    /** Initial replicated Hub state; automatic mode pre-binds the configured owner and chat. */
    readonly initialHubState?: HubState;
    readonly telegram?: HubTelegram;
    readonly controller?: SessionControllerLike | undefined;
    readonly sessions?: SessionsLike | undefined;
    readonly sessionTitle?: SessionTitleLike | undefined;
    readonly sessionQuery?: ConstructorParameters<typeof Connector>[0]['sessionQuery'];
    readonly workspaceRegistry?: ConstructorParameters<typeof Connector>[0]['workspaceRegistry'];
    readonly agentPresets?: ConstructorParameters<typeof Connector>[0]['agentPresets'];
    readonly media?: ConstructorParameters<typeof Connector>[0]['media'];
    readonly fileUploads?: ConstructorParameters<typeof Connector>[0]['fileUploads'];
    readonly speechToText?: ConstructorParameters<typeof Connector>[0]['speechToText'];
    readonly services?: ConstructorParameters<typeof Connector>[0]['services'];
    readonly pollTimeoutSec?: number;
    readonly questionTtlMs?: number;
    readonly approvalWaitMs?: number;
    readonly logger?: BridgeLogger;
}
/** Owns transport, Raft, Connector and Hub for one process. */
export declare class MeshRuntime {
    readonly nodeId: string;
    readonly connector: Connector;
    readonly hub: Hub;
    readonly raft: RaftNode<HubState>;
    readonly transport: MeshTransport;
    private readonly hubMachine;
    private readonly stateDir;
    private readonly onConfigChange;
    private tickTimer;
    private started;
    private stopped;
    constructor(options: MeshRuntimeOptions);
    get voters(): readonly string[];
    private applyClusterConfig;
    private handleConnectorRpc;
    private callConnector;
    private callHub;
    /** Start listening before Raft starts sending; begin connector ticks and the Hub loops. */
    start(): Promise<void>;
    /** Stop all loops, fence Telegram, then close Raft and the TLS listener. */
    stop(): Promise<void>;
}
