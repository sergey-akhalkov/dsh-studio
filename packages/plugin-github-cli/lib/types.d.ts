/** One probed GitHub CLI executable. */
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
export type CredentialSource = 'keyring' | 'plaintext' | 'environment' | 'other';
export type AuthVerification = 'valid' | 'invalid' | 'network-error' | 'unknown';
export type AuthenticationState = 'authenticated' | 'unauthenticated' | 'invalid' | 'network-error' | 'unknown' | 'unavailable';
export interface AuthAccount {
    host: string;
    login: string;
    active: boolean;
    valid: boolean;
    verification: AuthVerification;
    credentialSource: CredentialSource;
}
export interface AuthProjection {
    host: string;
    state: AuthenticationState;
    accounts: AuthAccount[];
    activeAccount?: string;
    plaintextFallback: boolean;
    message?: string;
}
export interface GhStatusOutput {
    host: string;
    executable: ExecutableInfo | null;
    runtime: RuntimeComparison;
    authentication: AuthProjection;
    loginRequired: boolean;
    loginCommand?: string;
}
export interface GhHelpOutput {
    executable: ExecutableInfo;
    command: string[];
    text: string;
    offsetBytes: number;
    limitBytes: number;
    totalBytes: number;
    nextOffset: number;
    truncated: boolean;
}
export interface GhRunSandbox {
    mode: string;
    enforcement?: string;
    applied: boolean;
}
export interface GhRunOutput {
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
    sandbox: GhRunSandbox;
}
export type GhErrorCode = 'GH_INVALID_CONFIG' | 'GH_INVALID_ARGUMENT' | 'GH_UNAVAILABLE' | 'GH_BLOCKED' | 'GH_CONFINEMENT_UNAVAILABLE' | 'GH_LOCK_TIMEOUT' | 'GH_RUNTIME';
export declare class GhError extends Error {
    readonly code: GhErrorCode;
    constructor(message: string, code: GhErrorCode);
}
