import type { HandlerSpan } from './contracts.js';
export declare const HANDLER_BUDGET_MS: {
    readonly 'agent/pre-step': 10;
    readonly 'tools/pre-execute': 10;
    readonly 'tools/execute': 10;
    readonly 'tools/result': 10;
    readonly 'agent/turn-stopping': 15;
    readonly 'agent/created': 10;
    readonly 'agent/disposed': 10;
    readonly 'subagent/start': 10;
    readonly 'subagent/end': 10;
    readonly 'fs/change': 10;
    readonly 'gate.lookup': 10;
    readonly 'workflows.mutation': 20;
    readonly 'workflows.status': 15;
};
export type MeasuredHandler = keyof typeof HANDLER_BUDGET_MS;
type MaybePromise<T> = T | Promise<T>;
/** Wraps one callback with a synchronous own-work span, preserving its result. */
export declare function measuredCallback<A extends readonly unknown[], R>(recorder: HandlerLatencyRecorder, handler: MeasuredHandler, callback: (...args: A) => R): (...args: A) => R;
/** Bounded in-memory own-work latency recorder; it never performs I/O. */
export declare class HandlerLatencyRecorder {
    private readonly entries;
    private readonly listeners;
    private readonly guardWaitScope;
    private readonly now;
    private readonly capacity;
    constructor(options?: {
        readonly now?: () => number;
        readonly capacity?: number;
    });
    measure<T>(handler: MeasuredHandler, work: () => T): T;
    /** Measures a promise-returning handler's full own work, including rejections. */
    measureAsync<T>(handler: MeasuredHandler, work: () => Promise<T>): Promise<T>;
    /**
     * Measures the handler's full work minus the time spent inside the wrapped
     * `next()`. A synchronous handler keeps its synchronous return or throw.
     */
    measureWithNext<T>(handler: MeasuredHandler, next: () => Promise<T>, run: (next: () => Promise<T>) => Promise<T>): Promise<T>;
    measureWithNext<T>(handler: MeasuredHandler, next: () => MaybePromise<T>, run: (next: () => MaybePromise<T>) => MaybePromise<T>): MaybePromise<T>;
    /** Excludes the explicitly marked guard readiness wait from handler own work. */
    excludeWait<T>(work: () => Promise<T>): Promise<T>;
    /** Measures only the synchronous own-work prefix; next()/tool work is deliberately outside. */
    record(handler: MeasuredHandler, ownWorkMs: number, excludedNextMs?: number, excludedGuardMs?: number): HandlerSpan;
    spans(): readonly HandlerSpan[];
    exceededCount(): number;
    subscribe(listener: (span: HandlerSpan) => void): () => void;
    clear(): void;
}
export {};
