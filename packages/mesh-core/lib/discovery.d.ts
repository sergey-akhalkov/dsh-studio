export declare const DISCOVERY_PROTOCOL_VERSION = 1;
export declare const MAX_DISCOVERY_PACKET_BYTES = 2048;
export declare const DEFAULT_DISCOVERY_INTERVAL_MS = 1500;
export declare const DEFAULT_DISCOVERY_STALE_AFTER_MS = 120000;
export interface DiscoveredCandidate {
    readonly nodeId: string;
    readonly label: string;
    readonly host: string;
    readonly port: number;
    readonly joinPort: number;
    readonly publicKey: string;
    readonly seenAt: number;
}
export interface DiscoveredJoinTarget {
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
/** Canonical input signed and verified for a member announcement. */
export interface DiscoveryMemberProofFields {
    readonly protocol: string;
    readonly clusterId: string;
    readonly nodeId: string;
    readonly label: string;
    readonly port: number;
    readonly ts: number;
}
export declare function discoveryMemberProofInput(fields: DiscoveryMemberProofFields): string;
/** Pluggable member proof signer/verifier owned by the cluster policy. */
export interface DiscoveryMemberAuthenticator {
    readonly clusterId: string;
    sign(input: string): string;
    verify(input: string, proof: string): boolean;
}
export interface MeshDiscoveryOptions {
    readonly role: 'member' | 'available' | 'join-target' | 'scan';
    readonly protocol: string;
    readonly nodeId: string;
    readonly label?: string;
    readonly port: number;
    readonly discoveryPort: number;
    readonly joinPort?: number;
    readonly publicKey?: string;
    readonly authenticator?: DiscoveryMemberAuthenticator;
    readonly targets?: readonly string[];
    readonly targetPorts?: readonly number[];
    readonly announceIntervalMs?: number;
    readonly staleAfterMs?: number;
    readonly now?: () => number;
    readonly onCandidate?: (candidate: DiscoveredCandidate) => void;
    readonly onJoinTarget?: (target: DiscoveredJoinTarget) => void;
    readonly onMember?: (member: DiscoveredMember) => void;
}
export declare class MeshDiscovery {
    private socket;
    private timer;
    private startPromise;
    private lifecycle;
    private readonly protocol;
    private readonly nodeId;
    private readonly label;
    private readonly targets;
    private readonly targetPorts;
    private readonly intervalMs;
    private readonly staleAfterMs;
    private readonly now;
    private readonly options;
    constructor(options: MeshDiscoveryOptions);
    start(): Promise<void>;
    get isListening(): boolean;
    stop(): Promise<void>;
    /** Send an immediate announcement; safe to call while stopped. */
    announce(): void;
    /** Inject a packet without a network; it uses the same validation path. */
    handlePacket(raw: Buffer, rinfo: {
        address: string;
    }): void;
    private onMessage;
}
