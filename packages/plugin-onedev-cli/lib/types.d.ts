/** One probed tod executable. */
export type ExecutableSource = 'configured' | 'managed' | 'system';
export interface ExecutableInfo {
    path: string;
    version: string;
    source: ExecutableSource;
}
export interface RuntimeCopyInfo {
    path: string;
    version: string;
}
export interface RuntimeFreshness {
    lastCheckedAt?: string;
    lastSuccessfulCheckAt?: string;
    stale: boolean;
    refreshHours: number;
    error?: string;
}
export interface RuntimeComparison {
    configured: RuntimeCopyInfo | null;
    managed: RuntimeCopyInfo | null;
    system: RuntimeCopyInfo | null;
    selected: ExecutableInfo | null;
    selectionError?: string;
    freshness: RuntimeFreshness;
}
export type AuthenticationState = 'authenticated' | 'unauthenticated' | 'invalid' | 'network-error' | 'unknown' | 'unavailable';
export interface AuthProjection {
    state: AuthenticationState;
    serverUrl?: string;
    login?: string;
    configPath?: string;
    tokenConfigured: boolean;
    trustCertsConfigured: boolean;
    credentialStorage: 'dsh-credentials' | 'plugin-settings' | 'tod-config' | 'none';
    message?: string;
}
export interface TodStatusOutput {
    executable: ExecutableInfo | null;
    runtime: RuntimeComparison;
    authentication: AuthProjection;
    loginRequired: boolean;
    loginCommand?: string;
}
export interface TodHelpOutput {
    executable: ExecutableInfo;
    command: string[];
    text: string;
    offsetBytes: number;
    limitBytes: number;
    totalBytes: number;
    nextOffset: number;
    truncated: boolean;
}
export interface TodRunSandbox {
    mode: string;
    enforcement?: string;
    applied: boolean;
}
export interface TodRunOutput {
    exitCode: number | null;
    signal: string | null;
    stdout: string;
    stderr: string;
    stdoutBytes: number;
    stderrBytes: number;
    stdoutReturnedBytes: number;
    stderrReturnedBytes: number;
    stdoutTruncated: boolean;
    stderrTruncated: boolean;
    durationMs: number;
    timedOut: boolean;
    cancelled: boolean;
    executable: ExecutableInfo;
    cwd: string;
    sandbox: TodRunSandbox;
}
export type TodErrorCode = 'TOD_INVALID_CONFIG' | 'TOD_INVALID_ARGUMENT' | 'TOD_UNAVAILABLE' | 'TOD_BLOCKED' | 'TOD_CONFINEMENT_UNAVAILABLE' | 'TOD_LOCK_TIMEOUT' | 'TOD_RUNTIME';
export declare class TodError extends Error {
    readonly code: TodErrorCode;
    constructor(message: string, code: TodErrorCode);
}
