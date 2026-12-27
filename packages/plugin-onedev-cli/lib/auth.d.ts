import type { ToolExecution } from '@deepseek-ai/dsh-tools';
import type { AuthProjection, ExecutableInfo, TodRunOutput } from './types.js';
export type TodAuthRunner = (exec: ToolExecution, executable: ExecutableInfo, args: string[], options: {
    timeoutMs: number;
    maxOutputBytes: number;
}) => Promise<TodRunOutput>;
/**
 * Fixed read-only configuration diagnostics. Only allowlisted fields cross
 * into the projection; raw tod output, the access token, and its masked form
 * never do. The runner environment clears ONEDEV_* overrides, so only the tod
 * config file is observed.
 */
export declare class TodAuthService {
    #private;
    constructor(run: TodAuthRunner);
    check(exec: ToolExecution, executable: ExecutableInfo): Promise<AuthProjection>;
}
