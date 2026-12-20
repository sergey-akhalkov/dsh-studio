import type { RuntimeErrorCode } from './worker-runtime.js';
export declare class HeavyTaskError extends Error {
    readonly code: RuntimeErrorCode;
    constructor(code: RuntimeErrorCode, message: string);
}
/** Execute one pure serializable heavy task off-thread or on the fallback path. */
export declare function executeHeavyTask(task: string, payload: unknown, signal?: AbortSignal): Promise<unknown>;
