import { type HindsightSettingsV1 } from './settings-rules.js';
export * from './settings-rules.js';
export interface HindsightClusterSettingsPort {
    status(): {
        readonly configured?: boolean;
        readonly clusterId?: string | null;
        readonly nodeId?: string | null;
    };
    getPluginSettings<T = unknown>(namespace: string): {
        readonly namespace: string;
        readonly schemaVersion: number;
        readonly value: T;
        readonly revision: number;
        readonly updatedAt: number;
        readonly updatedBy: string;
        readonly proofId: string;
    } | undefined;
    setPluginSettings?(input: {
        readonly namespace: string;
        readonly schemaVersion: number;
        readonly value: unknown;
        readonly expectedRevision: number;
        readonly proof: unknown;
    }): Promise<{
        readonly namespace: string;
        readonly schemaVersion: number;
        readonly value: unknown;
        readonly revision: number;
        readonly updatedAt: number;
        readonly updatedBy: string;
        readonly proofId: string;
    }>;
}
export interface HindsightSettingsView {
    readonly policy: 'cluster' | 'standalone';
    readonly settings: HindsightSettingsV1;
    readonly revision: number;
    readonly initialized: boolean;
    readonly source: 'cluster' | 'standalone' | 'default';
}
export interface LocalStandaloneSettingsRecord {
    readonly schemaVersion: 1;
    readonly revision: number;
    readonly settings: HindsightSettingsV1;
}
export interface HindsightSettingsStoreOptions {
    readonly statePath?: string;
    readonly cluster?: HindsightClusterSettingsPort;
    readonly ownerCheck?: (input: {
        readonly proof: unknown;
        readonly proposed: HindsightSettingsV1;
        readonly expectedRevision: number;
        readonly clusterId: string;
        readonly nodeId: string;
    }) => boolean | Promise<boolean>;
}
export declare class SettingsConflictError extends Error {
    readonly code = "conflict";
    readonly latest: HindsightSettingsView;
    constructor(latest: HindsightSettingsView);
}
export declare class HindsightSettingsError extends Error {
    readonly code: string;
    readonly field?: string;
    constructor(code: string, message: string, field?: string);
}
/** Local file plus replicated cluster adapter; cluster policy never falls back to standalone. */
export declare class HindsightSettingsStore {
    private readonly statePath;
    private readonly cluster;
    private readonly ownerCheck;
    constructor(options?: HindsightSettingsStoreOptions);
    private clusterConfigured;
    private readLocal;
    private writeLocal;
    private readClusterEntry;
    /** Effective settings for the current policy; cluster mode ignores the local standalone copy. */
    get(): HindsightSettingsView;
    /** Standalone local write without cluster owner ceremony; refused once a cluster is configured. */
    saveStandalone(input: unknown): HindsightSettingsView;
    /** Owner-authorized cluster write with expected-revision conflict handling. */
    saveCluster(input: {
        readonly settings: unknown;
        readonly expectedRevision: number;
        readonly proof: unknown;
    }): Promise<HindsightSettingsView>;
}
