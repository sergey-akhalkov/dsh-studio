/** A Git invocation whose stdout exceeded the bounded buffer. */
export declare class GitOutputError extends Error {
    constructor(message: string);
}
/** A Git invocation exited non-zero, timed out, or could not start. */
export declare class GitCommandError extends Error {
    readonly exitCode: number | null;
    readonly stdout: string;
    readonly stderr: string;
    constructor(message: string, exitCode: number | null, stdout: string, stderr: string);
}
interface GitOptions {
    readonly input?: string;
    readonly env?: NodeJS.ProcessEnv;
    readonly signal?: AbortSignal;
    readonly timeoutMs?: number;
}
/**
 * Run one Git command without a shell. Stdout and stderr are each capped;
 * credentials or a stalled remote cannot make the Desktop Host wait forever.
 */
export declare function runGit(args: readonly string[], cwd: string, options?: GitOptions): Promise<string>;
/** Validate and normalize the repository-relative path of the tracked snapshot. */
export declare function normalizeStateFile(input: string | undefined, profileName: string): string;
/** Target and content of one selection publication. */
export interface PublishOptions {
    readonly repository: string;
    readonly remote: string;
    readonly branch: string;
    readonly stateFile: string;
    readonly profile: string;
    readonly content: string;
    readonly signal?: AbortSignal;
    readonly attempts?: number;
    readonly timeoutMs?: number;
}
/** Outcome of one publication attempt series. */
export interface PublishResult {
    readonly status: 'unchanged' | 'pushed';
    readonly commit: string;
}
/**
 * Commit the snapshot on the latest remote branch tip through Git plumbing
 * and push it without touching any working tree or local branch. A rejected
 * push is retried from the newly fetched tip, so concurrent pushes to main
 * are preserved rather than overwritten.
 * @param options - repository, remote target, snapshot content, and cancellation.
 * @returns whether the remote already held the snapshot or a new commit was pushed.
 */
export declare function publishSelection(options: PublishOptions): Promise<PublishResult>;
export {};
