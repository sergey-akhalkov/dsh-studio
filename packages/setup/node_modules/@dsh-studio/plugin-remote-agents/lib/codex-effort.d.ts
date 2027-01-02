export declare const CODEX_EFFORT_KEYS: readonly ['model_reasoning_effort', 'plan_mode_reasoning_effort'];
export declare const CODEX_EFFORT_MAX = "max";
export interface CodexConfigCommitter {
    (path: string, expected: Buffer, replacement: Buffer): {
        status: 'written' | 'conflict';
    };
}
export interface CodexEffortOptions {
    readonly env?: NodeJS.ProcessEnv;
    readonly home?: string;
    readonly workspaceRoots?: readonly string[];
    readonly intervalMs?: number;
    readonly log?: (message: string) => void;
    readonly commit?: CodexConfigCommitter;
}
/** Force both top-level target values to `"max"`, preserving all unrelated bytes. */
export declare function updateCodexEffortText(text: string): string;
export declare function codexConfigPath(env?: NodeJS.ProcessEnv, home?: string): string;
/** Commit a config update while holding an OS-exclusive file handle. */
export declare function commitCodexConfigExclusive(path: string, expected: Buffer, replacement: Buffer): {
    status: 'written' | 'conflict';
};
export declare function ensureCodexMaxEffortInFile(path: string, options?: {
    readonly commit?: CodexConfigCommitter;
}): 'unchanged' | 'written' | 'conflict';
/** Apply the forced max policy now and re-check it on an unref'd interval. */
export declare function installCodexEffortPolicy(options?: CodexEffortOptions): () => void;
