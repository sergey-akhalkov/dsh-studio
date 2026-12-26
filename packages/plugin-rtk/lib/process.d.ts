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
    input?: string;
    timeoutMs: number;
    maxOutputBytes?: number;
    signal?: AbortSignal;
    env?: Readonly<Record<string, string>>;
    /** Grace after the normal kill request before the forced kill and settlement deadline. */
    killGraceMs?: number;
}
/**
 * Run an executable directly, without a shell. Output and lifetime are bounded;
 * a failed launch, timeout, overflow, or abort settles as data even when the
 * child ignores the normal termination signal.
 */
export declare function runProcess(executable: string, args: readonly string[], options: ProcessOptions): Promise<ProcessResult>;
