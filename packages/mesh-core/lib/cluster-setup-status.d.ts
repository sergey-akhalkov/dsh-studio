export type ClusterSetupStatusValue = 'configured' | 'unconfigured' | 'unknown';
export interface ClusterSetupStatus {
    readonly status: ClusterSetupStatusValue;
    readonly previouslyConfigured: boolean;
    readonly clusterId?: string;
    readonly removalId?: string;
    readonly reason?: string;
}
export interface ClusterSetupStatusWrite {
    readonly status: 'configured' | 'unconfigured';
    readonly previouslyConfigured?: boolean;
    readonly clusterId?: string;
    readonly removalId?: string;
    readonly updatedAt?: string;
}
export declare function clusterSetupStatusPath(stateDir: string): string;
export declare function readClusterSetupStatus(stateDir: string): ClusterSetupStatus;
export declare function writeClusterSetupStatus(stateDir: string, value: ClusterSetupStatusWrite): void;
