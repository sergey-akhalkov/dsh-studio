export interface ClusterNodeTemplate {
    readonly id: string;
    readonly host: string;
    readonly port?: number;
    readonly label?: string;
    readonly computerName?: string;
    /** Optional IP SAN when `host` is a DNS name. */
    readonly ip?: string;
}
export interface ClusterTemplate {
    readonly schema?: 1;
    readonly clusterId?: string;
    readonly telegram: {
        readonly token: string;
        readonly ownerId: number;
        readonly chatId: number;
    };
    readonly defaults?: {
        readonly listenHost?: string;
        readonly listenPort?: number;
        readonly pollTimeoutSec?: number;
        readonly questionTtlMs?: number;
        readonly approvalWaitMs?: number;
        readonly heartbeatIntervalMs?: number;
        readonly electionTimeoutMs?: number;
        readonly leaseDurationMs?: number;
        readonly handoffDelayMs?: number;
        readonly rpcTimeoutMs?: number;
    };
    readonly nodes: readonly ClusterNodeTemplate[];
}
export interface ProvisionedClusterNode {
    readonly id: string;
    readonly host: string;
    readonly port: number;
    readonly label: string;
    readonly computerName?: string;
    readonly ip?: string;
}
export interface ProvisionedCluster {
    readonly schema: 1;
    readonly clusterId: string;
    readonly telegram: {
        readonly token: string;
        readonly ownerId: number;
        readonly chatId: number;
    };
    readonly defaults: {
        readonly listenHost: string;
        readonly listenPort: number;
        readonly pollTimeoutSec?: number;
        readonly questionTtlMs?: number;
        readonly approvalWaitMs?: number;
        readonly heartbeatIntervalMs?: number;
        readonly electionTimeoutMs?: number;
        readonly leaseDurationMs?: number;
        readonly handoffDelayMs?: number;
        readonly rpcTimeoutMs?: number;
    };
    readonly nodes: readonly ProvisionedClusterNode[];
    readonly tls: {
        readonly ca: 'ca.crt';
    };
}
export interface NormalizedClusterTemplate {
    readonly schema: 1;
    readonly clusterId: string;
    readonly telegram: {
        readonly token: string;
        readonly ownerId: number;
        readonly chatId: number;
    };
    readonly defaults: ProvisionedCluster['defaults'];
    readonly nodes: readonly ProvisionedClusterNode[];
}
/** Validate the one-time cluster template before generating any files. */
export declare function normalizeClusterTemplate(value: unknown): NormalizedClusterTemplate;
/** Generate a fresh offline CA and one mTLS identity per node. CA private key is never written to `outDir`. */
export declare function provisionCluster(rawTemplate: unknown, outDir: string): ProvisionedCluster;
export interface ClusterVerification {
    readonly clusterId: string;
    readonly nodes: readonly string[];
}
/** Verify the generated tree without using the CA private key (which is intentionally absent). */
export declare function verifyClusterBundle(outDir: string): ClusterVerification;
/** Select the node belonging to this computer from a cluster bundle. */
export declare function selectLocalNode(cluster: ProvisionedCluster, computerName: string, requestedId?: string): ProvisionedClusterNode;
