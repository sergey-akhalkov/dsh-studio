/** Stable private marker at the start of the packaged Automation-task prompt. */
export declare const TASK_MARKER = "<!-- dsh-studio:weekly-git-cleanup owner=primary template=1 -->";
export declare const TEMPLATE_VERSION = 4;
export declare const REGISTRY_PLACEHOLDER = "{{WORKSPACE_REGISTRY_FILE}}";
export declare const FORCE_WORKTREE_DAYS_PLACEHOLDER = "{{FORCE_WORKTREE_DAYS}}";
/**
 * Render the packaged prompt for this Host. The asset must still carry the
 * private marker and both placeholders; a drifted asset fails closed.
 */
export declare function renderPrompt(template: string, workspaceRegistryFile: string, forceWorktreeDays: number): string;
