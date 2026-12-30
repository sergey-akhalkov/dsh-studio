export interface GitResult {
    readonly code: number;
    readonly stdout: string;
    readonly stderr: string;
}
export type GitRunner = (cwd: string, args: readonly string[], timeoutMs?: number) => Promise<GitResult>;
export interface WorkspaceLike {
    readonly id: string;
    readonly title?: string;
    readonly path?: string;
    readonly defaultEnvironmentId?: string;
    readonly remote?: unknown;
    readonly nodeId?: unknown;
}
export interface WorkspaceRegistryLike {
    list?(): readonly WorkspaceLike[];
    readonly environments?: {
        mainDirectory?(id: string): string;
    };
}
export interface RepositoryInfo {
    readonly id: string;
    readonly workspaceId: string;
    readonly title: string;
    readonly path: string;
    readonly isGit: boolean;
    readonly selected: boolean;
}
/** Default git probe: `git -C <path> <args>` with a three-second timeout. */
export declare const defaultGitRunner: GitRunner;
/** Normalize a git remote URL (HTTPS, SSH, scp-like, or host/path) for stable identity. */
export declare function normalizeRemoteUrl(input: string): string;
/** Normalize an absolute workspace path for a stable local repository identity. */
export declare function normalizeRepositoryPath(input: string): string;
/** Canonical logical repository id from a remote URL or absolute path. */
export declare function canonicalRepositoryId(source: string): string;
/**
 * Resolve local Workspaces into deduplicated repository entries. Remote
 * Workspaces are excluded; non-Git entries stay listed but disabled.
 */
export declare function resolveRepositories(registry: WorkspaceRegistryLike | undefined, repositories: readonly string[] | undefined, git?: GitRunner, log?: (message: string) => void): Promise<RepositoryInfo[]>;
