export declare const DEFAULT_REFRESH_HOURS = 6;
export declare const DEFAULT_TIMEOUT_MS = 120000;
export declare const MAX_TIMEOUT_MS = 900000;
export declare const DEFAULT_MAX_OUTPUT_BYTES = 32768;
export declare const HARD_CAPTURE_BYTES = 262144;
export type WritePolicy = 'allow' | 'ask' | 'deny';
export type PathMode = 'process' | 'none';
export interface GhPluginConfig {
    autoInstall?: boolean;
    autoUpdate?: boolean;
    refreshHours?: number;
    executable?: string;
    cacheDir?: string;
    pathMode?: PathMode;
    writePolicy?: WritePolicy;
    timeoutMs?: number;
    maxOutputBytes?: number;
}
export interface ResolvedGhConfig {
    autoInstall: boolean;
    autoUpdate: boolean;
    refreshHours: number;
    executable?: string;
    cacheDir?: string;
    pathMode: PathMode;
    writePolicy: WritePolicy;
    timeoutMs: number;
    maxOutputBytes: number;
}
/** Validate the row configuration and fill the documented defaults. */
export declare function resolveGhConfig(input?: unknown): ResolvedGhConfig;
