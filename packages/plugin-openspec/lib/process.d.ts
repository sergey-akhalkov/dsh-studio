/** Result of one bounded, non-interactive child-process run. */
export interface ProcessResult {
    exitCode: number | null;
    stdout: Buffer;
    stderr: Buffer;
    timedOut: boolean;
    overflowed: boolean;
    error?: Error;
}
export interface ProcessOptions {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    timeoutMs: number;
    maxOutputBytes?: number;
    signal?: AbortSignal;
}
/**
 * Run a native executable directly with fixed argv, no shell, bounded output,
 * and bounded lifetime. A timeout, abort, or output overflow terminates the
 * child's process tree before settling.
 */
export declare function runProcess(executable: string, args: readonly string[], options: ProcessOptions): Promise<ProcessResult>;
