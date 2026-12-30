/** Runtime wiring for zero-configuration Telegram mesh membership and enrollment. */
import type { BridgeLogger } from '../surfaces.js';
import { type AutoClusterState, MeshDiscovery } from './auto-cluster.js';
import type { RaftClusterConfig } from './raft.js';
import { MeshRuntime, type MeshRuntimeOptions } from './runtime.js';
export interface AutoMeshTiming {
    readonly heartbeatIntervalMs?: number;
    readonly electionTimeoutMs?: number;
    readonly leaseDurationMs?: number;
    readonly handoffDelayMs?: number;
    readonly rpcTimeoutMs?: number;
    readonly pollTimeoutSec?: number;
    readonly failoverTimeoutMs?: number;
}
export interface AutoMeshDeps {
    readonly controller?: MeshRuntimeOptions['controller'];
    readonly sessions?: MeshRuntimeOptions['sessions'];
    readonly sessionTitle?: MeshRuntimeOptions['sessionTitle'];
    readonly sessionQuery?: MeshRuntimeOptions['sessionQuery'];
    readonly workspaceRegistry?: MeshRuntimeOptions['workspaceRegistry'];
    readonly agentPresets?: MeshRuntimeOptions['agentPresets'];
    readonly media?: MeshRuntimeOptions['media'];
    readonly fileUploads?: MeshRuntimeOptions['fileUploads'];
    readonly speechToText?: MeshRuntimeOptions['speechToText'];
    readonly services?: MeshRuntimeOptions['services'];
    readonly telegram?: MeshRuntimeOptions['telegram'];
    readonly logger?: BridgeLogger;
}
export interface AutoMeshMemberOptions {
    readonly nodeId: string;
    readonly label: string;
    readonly token: string;
    readonly ownerId: number;
    readonly chatId: number;
    readonly meshPort: number;
    readonly discoveryPort: number;
    readonly psk: Buffer;
    readonly stateDir: string;
    /** Active configuration loaded from the durable Raft log, when present. */
    readonly persistedConfig?: RaftClusterConfig;
    /** Seed configuration from an enrollment bundle, before the first Raft config entry. */
    readonly seed?: RaftClusterConfig;
    readonly advertiseHost?: string;
    readonly targets?: readonly string[];
    readonly targetPorts?: readonly number[];
    readonly timing?: AutoMeshTiming;
    readonly discoveryIntervalMs?: number;
    readonly offerIntervalMs?: number;
    readonly candidateTimeoutMs?: number;
    readonly deps?: AutoMeshDeps;
}
/**
 * One automatic mesh member: Raft voter (or learner while joining), Connector and
 * standby Hub. While it is the active Hub it offers discovered joinable PCs and
 * enrolls the one selected by the owner.
 */
export declare class AutoMeshMember {
    readonly nodeId: string;
    readonly discovery: MeshDiscovery;
    private readonly options;
    private readonly candidates;
    private runtimeValue;
    private endpoints;
    private advertiseHost;
    private offerTimer;
    private healthTimer;
    private recovering;
    private recoveryAttempts;
    private recoveryNotBefore;
    private healthySince;
    private quarantined;
    private started;
    private stopped;
    constructor(options: AutoMeshMemberOptions);
    private buildRuntime;
    get runtime(): MeshRuntime;
    get clusterId(): string;
    get voters(): readonly string[];
    start(): Promise<void>;
    stop(): Promise<void>;
    private checkRuntimeHealth;
    private recoverRuntime;
    /** Active-Hub hook: show joinable PCs to the owner in Telegram. */
    private offer;
    private onCandidate;
    private onMember;
    /** Owner selected a discovered PC: enroll it, catch it up and add it as a voter. */
    addCandidate(nodeId: string): Promise<string>;
}
export interface AutoJoinAgentOptions {
    readonly nodeId: string;
    readonly label: string;
    readonly statePath: string;
    readonly meshPort?: number;
    readonly discoveryPort: number;
    readonly joinPort: number;
    readonly host?: string;
    readonly targets?: readonly string[];
    readonly targetPorts?: readonly number[];
    readonly discoveryIntervalMs?: number;
    /** Called after credentials are persisted; starts the joined member runtime. */
    readonly onEnroll: (state: AutoClusterState) => Promise<void> | void;
    readonly logger?: BridgeLogger;
}
/**
 * Joinable agent for an enabled plugin with no Telegram credentials. It only
 * advertises availability; credentials arrive encrypted after the owner selects
 * the PC in Telegram.
 */
export declare class AutoJoinAgent {
    private readonly options;
    private discovery;
    private server;
    private started;
    private stopped;
    private enrolled;
    constructor(options: AutoJoinAgentOptions);
    start(): Promise<void>;
    stop(): Promise<void>;
}
/** Load persisted enrollment state without crashing plugin startup on a damaged file. */
export declare function tryLoadAutoClusterState(path: string, logger?: BridgeLogger): AutoClusterState | null;
export declare const AUTO_DEFAULT_PORTS: {
    readonly mesh: 43170;
    readonly discovery: 43171;
    readonly join: 43172;
};
