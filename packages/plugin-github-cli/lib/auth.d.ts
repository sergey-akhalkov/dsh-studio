import type { ToolExecution } from '@deepseek-ai/dsh-tools';
import type { AuthProjection, ExecutableInfo, GhRunOutput } from './types.js';
export type GhAuthRunner = (exec: ToolExecution, executable: ExecutableInfo, args: string[], options: {
    timeoutMs: number;
    maxOutputBytes: number;
}) => Promise<GhRunOutput>;
/**
 * Fixed read-only authentication diagnostics. Only allowlisted fields cross
 * into the projection; raw gh output and credential values never do.
 */
export declare class GhAuthService {
    #private;
    constructor(run: GhAuthRunner);
    check(exec: ToolExecution, executable: ExecutableInfo, hostname: string): Promise<AuthProjection>;
}
