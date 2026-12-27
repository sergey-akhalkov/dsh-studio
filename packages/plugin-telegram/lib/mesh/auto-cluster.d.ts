import { type RaftClusterConfig } from './raft.js';
export declare const DISCOVERY_PACKET_TYPE = "dsh-telegram-mesh";
export declare const DISCOVERY_PROTOCOL_VERSION = 1;
export declare const DEFAULT_MESH_PORT = 43170;
export declare const DEFAULT_DISCOVERY_PORT = 43171;
export declare const DEFAULT_JOIN_PORT = 43172;
export declare const DEFAULT_DISCOVERY_INTERVAL_MS = 1500;
export interface AutoClusterState {
    readonly schema: 1;
    readonly nodeId: string;
    readonly label: string;
    readonly token: string;
    readonly ownerId: number;
    readonly chatId: number;
    readonly meshPort: number;
    /** Cluster configuration seen at enrollment; used only until the first config entry is stored. */
    readonly seed: RaftClusterConfig;
}
export interface EnrollmentPayload {
    readonly schema: 1;
    readonly token: string;
    readonly ownerId: number;
    readonly chatId: number;
    readonly nodeId: string;
    readonly label: string;
    readonly meshPort: number;
    readonly seed: RaftClusterConfig;
}
export interface DiscoveredCandidate {
    readonly nodeId: string;
    readonly label: string;
    readonly host: string;
    readonly port: number;
    readonly joinPort: number;
    readonly publicKey: string;
    readonly seenAt: number;
}
export interface DiscoveredMember {
    readonly nodeId: string;
    readonly label: string;
    readonly host: string;
    readonly port: number;
}
export declare function autoClusterStatePath(dshHome: string): string;
/** TLS-PSK key for the mesh RPC; every holder of the bot token can derive it. */
export declare function deriveMeshPsk(token: string): Buffer;
export declare function clusterIdOf(psk: Buffer): string;
/** Stable default node id derived from the computer name when the profile sets none. */
export declare function defaultNodeId(computerName?: string): string;
export declare function saveAutoClusterState(path: string, state: AutoClusterState): void;
export declare function loadAutoClusterState(path: string): AutoClusterState | null;
/** Latest configuration entry in the durable Raft log, or undefined before the first one. */
export declare function readPersistedClusterConfig(stateDir: string, nodeId: string): RaftClusterConfig | undefined;
/**
 * Prefer a real private LAN interface over VPN, WSL/Hyper-V and point-to-point
 * adapters; an explicit override handles unusual multi-homed machines.
 */
export declare function pickAdvertiseHost(): string;
export interface MeshDiscoveryOptions {
    readonly role: 'member' | 'available';
    readonly nodeId: string;
    readonly label: string;
    readonly port: number;
    readonly discoveryPort: number;
    readonly joinPort?: number;
    readonly publicKey?: string;
    readonly psk?: Buffer;
    readonly targets?: readonly string[];
    readonly targetPorts?: readonly number[];
    readonly announceIntervalMs?: number;
    readonly onCandidate?: (candidate: DiscoveredCandidate) => void;
    readonly onMember?: (member: DiscoveredMember) => void;
}
/** UDP LAN discovery with token-authenticated member announcements and joinable candidates. */
export declare class MeshDiscovery {
    private readonly options;
    private readonly socket;
    private timer;
    private stopped;
    private readonly targets;
    private readonly targetPorts;
    private readonly intervalMs;
    readonly boundPort: number;
    private bound;
    constructor(options: MeshDiscoveryOptions);
    start(): Promise<void>;
    get isListening(): boolean;
    stop(): Promise<void>;
    /** Send an immediate announcement; also used to acknowledge a newly joined roster. */
    announce(): void;
    /** Inject a packet in tests without a network, using the same validation path. */
    handlePacket(raw: Buffer, rinfo: {
        address: string;
    }): void;
    private onMessage;
}
export interface EnrollmentServerOptions {
    readonly nodeId: string;
    readonly joinPort: number;
    readonly host?: string;
    readonly label: string;
    readonly onEnroll: (payload: EnrollmentPayload) => Promise<void> | void;
}
export interface EnrollmentServer {
    readonly port: number;
    readonly publicKey: string;
    stop(): Promise<void>;
}
/** Receive one encrypted enrollment bundle from the Hub selected by the owner. */
export declare function startEnrollmentServer(options: EnrollmentServerOptions): Promise<EnrollmentServer>;
export interface EnrollmentClientOptions {
    readonly host: string;
    readonly joinPort: number;
    readonly candidatePublicKey: string;
    readonly payload: EnrollmentPayload;
    readonly timeoutMs?: number;
}
/** Encrypt and deliver the enrollment bundle to the selected candidate's join endpoint. */
export declare function sendEnrollment(options: EnrollmentClientOptions): Promise<void>;
