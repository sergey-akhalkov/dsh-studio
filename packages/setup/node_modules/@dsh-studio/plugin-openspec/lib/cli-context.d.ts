import type { RuntimeSelection } from './runtime.js';
/** A Host operation attempted to continue after its runtime selection changed. */
export declare class OpenSpecRuntimeStaleError extends Error {
    constructor();
}
/** The immutable runtime selection bound to the current Host operation. */
export declare function currentOpenSpecCli(): RuntimeSelection | undefined;
/** Bind one Host operation to one immutable runtime selection. */
export declare function withOpenSpecCli<T>(selection: RuntimeSelection, run: () => Promise<T> | T): Promise<T>;
/** Invalidate every in-flight operation after a successful runtime selection change. */
export declare function invalidateOpenSpecCli(): void;
