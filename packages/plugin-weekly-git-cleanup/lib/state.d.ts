export type BindingState = 'bound' | 'paused-by-plugin' | 'removing' | 'deleting' | 'absent';
/** Durable ownership record for the one task this plugin installation manages. */
export interface Binding {
    readonly version: 1;
    readonly taskId: string;
    readonly templateVersion: number;
    readonly lastAppliedPrompt: string;
    /** True only when the plugin created or previously updated this exact prompt. */
    readonly promptOwned: boolean;
    readonly state: BindingState;
    /** Present while `removing`: the plugin paused an active task and should resume it on reattach. */
    readonly removalPaused?: boolean;
}
/** Read the binding; a missing file means this installation has no binding yet. */
export declare function readBinding(file: string): Binding | undefined;
/** Atomically replace the binding so a crash never leaves partial JSON. */
export declare function writeBinding(file: string, binding: Binding): void;
/** Remove a binding after its task was deleted or found already gone. */
export declare function clearBinding(file: string): void;
/** Machine-local root for bindings; tests and throwaway runs can override it. */
export declare function defaultStateRoot(env?: NodeJS.ProcessEnv, home?: string): string;
/** Stable identity of the Host Schedule store this binding belongs to. */
export declare function scopeIdFor(input?: {
    readonly profileDir?: string;
    readonly env?: NodeJS.ProcessEnv;
    readonly home?: string;
    readonly platform?: NodeJS.Platform;
}): string;
/** Absolute binding file for one Host scope under the machine-local state root. */
export declare function bindingFilePath(root: string, scopeId: string): string;
/**
 * Serialize reconciliation and lifecycle changes for one binding file inside
 * this Host process. The registry is process-global so HMR module eviction
 * cannot create a second lock table for the same scope.
 */
export declare function withScopeLock<T>(key: string, task: () => Promise<T>): Promise<T>;
