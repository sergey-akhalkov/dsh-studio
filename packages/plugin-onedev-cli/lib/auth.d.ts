import type { ToolExecution } from '@deepseek-ai/dsh-tools';
import { type TodCredentialSettings } from './config.js';
import type { AuthProjection, ExecutableInfo, TodRunOutput } from './types.js';
export type TodAuthRunner = (exec: ToolExecution, executable: ExecutableInfo, args: string[], options: {
    timeoutMs: number;
    maxOutputBytes: number;
}) => Promise<TodRunOutput>;
export interface TodAuthServiceOptions {
    /** Read the current owner-saved connection settings. */
    settings?: () => TodCredentialSettings;
}
/**
 * Fixed read-only configuration diagnostics. Only allowlisted fields cross
 * into the projection; raw tod output, the access token, and its masked form
 * never do. Saved plugin settings are combined with fallback config diagnostics
 * without assuming the installed CLI reports environment overrides.
 */
export declare class TodAuthService {
    #private;
    constructor(run: TodAuthRunner, options?: TodAuthServiceOptions);
    check(exec: ToolExecution, executable: ExecutableInfo): Promise<AuthProjection>;
}
