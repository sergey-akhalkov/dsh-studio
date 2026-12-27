import z from '@deepseek-ai/schemastery';
export declare const DEFAULT_REFRESH_HOURS = 6;
export declare const DEFAULT_TIMEOUT_MS = 120000;
export declare const MAX_TIMEOUT_MS = 900000;
export declare const DEFAULT_MAX_OUTPUT_BYTES = 32768;
export declare const HARD_CAPTURE_BYTES = 262144;
export type WritePolicy = 'allow' | 'ask' | 'deny';
export type PathMode = 'process' | 'none';
export interface TodPluginConfig {
    autoInstall?: boolean;
    autoUpdate?: boolean;
    refreshHours?: number;
    executable?: string;
    cacheDir?: string;
    pathMode?: PathMode;
    writePolicy?: WritePolicy;
    timeoutMs?: number;
    maxOutputBytes?: number;
    /** Owner-saved OneDev server URL; volatile native setting. */
    serverUrl?: string;
    /** Legacy owner-saved token; migrated to DSH credentials and hidden from the form. */
    accessToken?: string;
    /** Optional trust-certs PEM file path; volatile native setting. */
    trustCertsFile?: string;
}
export interface ResolvedTodConfig {
    autoInstall: boolean;
    autoUpdate: boolean;
    refreshHours: number;
    executable?: string;
    cacheDir?: string;
    pathMode: PathMode;
    writePolicy: WritePolicy;
    timeoutMs: number;
    maxOutputBytes: number;
    serverUrl?: string;
    accessToken?: string;
    trustCertsFile?: string;
}
/** The live owner-saved OneDev connection overrides applied to tod children. */
export interface TodCredentialSettings {
    readonly serverUrl?: string;
    readonly accessToken?: string;
    /** Where the effective token came from; omitted sources read as legacy plugin settings. */
    readonly accessTokenSource?: 'dsh-credentials' | 'plugin-settings';
    readonly trustCertsFile?: string;
}
/** Settings are read per child; legacy callers may return a direct object. */
export type TodCredentialsProvider = () => TodCredentialSettings | Promise<TodCredentialSettings>;
/** Normalize an http(s) origin; userinfo, paths, queries, and fragments are rejected. */
export declare function normalizeServerOrigin(value: string): string | undefined;
/** Validate the row configuration and fill the documented defaults. */
export declare function resolveTodConfig(input?: unknown): ResolvedTodConfig;
/**
 * Unwrap the live references produced for volatile schema fields. Plain values
 * used by tests and direct apply callers pass through unchanged.
 */
export declare function unwrapTodConfig(config?: unknown): TodPluginConfig;
/** Extract the currently saved nonblank connection overrides for child calls. */
export declare function credentialSettingsOf(config: Partial<TodPluginConfig>): TodCredentialSettings;
/** Compare two saved-credential snapshots without exposing their values. */
export declare function sameCredentialSettings(left: TodCredentialSettings, right: TodCredentialSettings): boolean;
/** Cordis schema hook consumed by the Plugins page configuration form. */
export declare const Config: ReturnType<typeof z.object>;
