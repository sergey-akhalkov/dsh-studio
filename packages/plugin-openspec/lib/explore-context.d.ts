/** Marker around the plugin-owned Explore context inside openspec/config.yaml. */
export declare const EXPLORE_CONTEXT_START = "<!-- dsh-studio:openspec-explore:begin -->";
export declare const EXPLORE_CONTEXT_END = "<!-- dsh-studio:openspec-explore:end -->";
export declare const EXPLORE_CONTEXT_POLICY_REVISION = 1;
/** The exact plugin-owned block written into a project's decoded context. */
export declare function managedExploreBlock(guidance: string): string;
export type ExploreContextStatus = 'updated' | 'unchanged' | 'skipped' | 'error';
export interface ExploreContextResult {
    readonly status: ExploreContextStatus;
    readonly configPath?: string;
    readonly backupPath?: string;
    readonly message?: string;
    readonly policyRevision?: number;
    readonly separatorRetained?: boolean;
}
export interface ExploreContextOptions {
    guidance: string;
    cacheDir?: string;
    now?: () => Date;
    lockStaleMs?: number;
    timeoutMs?: number;
    signal?: AbortSignal;
    log?: (message: string) => void;
}
/**
 * Ensure the plugin-owned Explore guidance exists inside the workspace's
 * effective OpenSpec config context. Only the context scalar (or an inserted
 * context entry) is edited in source; backups remain outside the project.
 */
export declare function ensureExploreContext(workspace: string, options: ExploreContextOptions): Promise<ExploreContextResult>;
