/** Versioned Hindsight settings schema, strict remote/branch validation and local/cluster store. */
export declare const HINDSIGHT_SETTINGS_NAMESPACE = "hindsight-memory";
export declare const HINDSIGHT_SETTINGS_SCHEMA_VERSION = 1;
export declare const HINDSIGHT_SCHEDULE_MINUTES: readonly [5, 15, 60];
export type HindsightScheduleMinutes = (typeof HINDSIGHT_SCHEDULE_MINUTES)[number];
export interface HindsightSettingsV1 {
    readonly schemaVersion: 1;
    readonly enabled: boolean;
    readonly remote: {
        readonly url: string | null;
        readonly branch: string | null;
    };
    readonly backup: {
        readonly scheduleMinutes: HindsightScheduleMinutes;
    };
    readonly llm: {
        readonly provider: string;
        readonly model: string;
    };
    readonly failover: {
        readonly absenceTimeoutMs: number;
    };
    readonly outage: {
        readonly escalationThresholdMs: number;
    };
}
export declare const DEFAULT_HINDSIGHT_SETTINGS: HindsightSettingsV1;
export type RemoteUrlParseResult = {
    readonly ok: true;
    readonly value: string;
} | {
    readonly ok: false;
    readonly reason: string;
};
/**
 * Strict remote parser shared by Client and Host. Only credential-free HTTPS,
 * literal ssh://git@host/path and scp-like git@host:path forms are accepted.
 */
export declare function parseHindsightRemoteUrl(value: unknown): RemoteUrlParseResult;
export declare function isValidHindsightRemoteUrl(value: unknown): value is string;
/** Git ref rules for a branch name (no command execution, no control/ref syntax). */
export declare function isValidHindsightBranch(value: unknown): value is string;
export declare function isHindsightScheduleMinutes(value: unknown): value is HindsightScheduleMinutes;
export type SettingsValidationResult = {
    readonly ok: true;
    readonly settings: HindsightSettingsV1;
} | {
    readonly ok: false;
    readonly field: string;
    readonly reason: string;
};
export declare function validateHindsightSettings(input: unknown): SettingsValidationResult;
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
