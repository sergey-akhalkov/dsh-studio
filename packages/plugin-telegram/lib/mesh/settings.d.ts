import type { MeshPeerEndpoint, MeshTlsConfig } from '@dsh-studio/mesh-core';
/** One static peer endpoint on the trusted LAN. */
export interface MeshPeerConfig {
    readonly id: string;
    readonly host: string;
    readonly port: number;
}
/** Validated machine-local mesh configuration embedded under the telegram row's `mesh` key. */
export interface MeshConfig {
    readonly label?: string;
    readonly listenHost: string;
    readonly listenPort: number;
    readonly peers: readonly MeshPeerConfig[];
    readonly caFile: string;
    readonly certFile: string;
    readonly keyFile: string;
    readonly stateDir?: string;
    readonly heartbeatIntervalMs?: number;
    readonly electionTimeoutMs?: number;
    readonly leaseDurationMs?: number;
    readonly handoffDelayMs?: number;
    readonly rpcTimeoutMs?: number;
    readonly pollTimeoutSec?: number;
    readonly questionTtlMs?: number;
    readonly approvalWaitMs?: number;
    /** Timeout without an active quorum leader before emergency Hub ownership (default 300000 ms). */
    readonly failoverTimeoutMs?: number;
}
export type MeshConfigResult = {
    readonly kind: 'valid';
    readonly config: MeshConfig;
} | {
    readonly kind: 'invalid';
    readonly reason: string;
};
/** Validate the machine-local config without touching the network or filesystem. */
export declare function resolveMeshConfig(value: unknown, nodeId: string): MeshConfigResult;
/** Load PEM files only when this is a voting Hub candidate; files are machine-local. */
export declare function loadMeshTls(config: MeshConfig): MeshTlsConfig;
/** Every configured node is both a Connector and a Hub voter. */
export declare function meshPeers(config: Pick<MeshConfig, 'peers'>): readonly MeshPeerEndpoint[];
/** Stable voter set: local node plus every configured peer. */
export declare function meshVoters(nodeId: string, config: Pick<MeshConfig, 'peers'>): readonly string[];
/** Quorum for the fixed voter set. */
export declare function meshQuorum(voters: readonly string[]): number;
