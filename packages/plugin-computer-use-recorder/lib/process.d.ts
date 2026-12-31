import type { ProcessResult, ProcessRunner, SpawnedProcess } from './contracts.js';
export declare class NodeProcessRunner implements ProcessRunner {
    spawn(file: string, args: string[], options?: {
        cwd?: string;
        stdio?: 'pipe' | 'ignore';
    }): SpawnedProcess;
    run(file: string, args: string[], options?: {
        cwd?: string;
        timeoutMs?: number;
        signal?: AbortSignal;
    }): Promise<ProcessResult>;
}
