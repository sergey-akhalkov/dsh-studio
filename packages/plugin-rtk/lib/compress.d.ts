import type { ToolExecution, ToolExecutionResult } from '@deepseek-ai/dsh-tools';
import { type ProcessOptions, type ProcessResult } from './process.js';
/**
 * Choose a known RTK pipe filter from the command's leading tokens. This only
 * selects an output filter; the command has already run natively. Compound
 * commands fall back to RTK's content-based auto-detection.
 */
export declare function filterForCommand(command: string): string | undefined;
type PipeRunner = (executable: string, args: readonly string[], options: ProcessOptions) => Promise<ProcessResult>;
export interface RtkCompressorOptions {
    executable: () => string | undefined;
    spillDir: string;
    run?: PipeRunner;
}
/**
 * Compresses only clean, successful foreground shell output. The command has
 * already run unchanged; failures, truncated streams, stderr and another
 * post-execute listener's content are left untouched. Every failure falls back
 * to the original text.
 */
export declare class RtkOutputCompressor {
    private readonly executable;
    private readonly spillDir;
    private readonly run;
    constructor(options: RtkCompressorOptions);
    compress(exec: Pick<ToolExecution, 'name' | 'arguments' | 'signal'>, result: Readonly<ToolExecutionResult>, text: string, signal: AbortSignal): Promise<string | undefined>;
}
export {};
