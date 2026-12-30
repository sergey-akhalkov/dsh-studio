/** Versioned Hindsight settings rules shared by Host and Client (pure, no Node imports). */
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
