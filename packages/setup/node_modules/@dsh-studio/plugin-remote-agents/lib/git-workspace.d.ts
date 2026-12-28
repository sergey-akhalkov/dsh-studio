import type { WorkerResultReference, WorkerWorkspaceGit, WorkspaceCheckout, WorkspaceCheckoutRequest, WorkspaceResultRequest } from './worker.js';
export interface GitWorkspaceOptions {
    /** Git executable name or path; defaults to `git`. */
    readonly gitPath?: string;
    readonly timeoutMs?: number;
}
/** Git-backed checkout provider accepted by `WorkerSupervisor`. */
export declare class GitWorkspaceCheckout implements WorkerWorkspaceGit {
    private readonly gitPath;
    private readonly timeoutMs;
    private readonly prepared;
    constructor(options?: GitWorkspaceOptions);
    private git;
    private excludeWorktreeDir;
    private refExists;
    prepare(request: WorkspaceCheckoutRequest): Promise<WorkspaceCheckout>;
    collect(request: WorkspaceResultRequest): Promise<readonly WorkerResultReference[]>;
    cleanup(request: {
        readonly taskId: string;
        readonly attemptId: string;
        readonly cwd: string;
    }): Promise<void>;
}
