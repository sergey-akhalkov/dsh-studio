/** Stable private marker at the start of the packaged Automation-task prompt. */
export const TASK_MARKER = '<!-- dsh-studio:weekly-git-cleanup owner=primary template=1 -->';
export const TEMPLATE_VERSION = 4;
export const REGISTRY_PLACEHOLDER = '{{WORKSPACE_REGISTRY_FILE}}';
export const FORCE_WORKTREE_DAYS_PLACEHOLDER = '{{FORCE_WORKTREE_DAYS}}';
/**
 * Render the packaged prompt for this Host. The asset must still carry the
 * private marker and both placeholders; a drifted asset fails closed.
 */
export function renderPrompt(template, workspaceRegistryFile, forceWorktreeDays) {
    if (!template.trimStart().startsWith(TASK_MARKER)) {
        throw new Error('weekly-git-cleanup: packaged prompt is missing its private marker');
    }
    if (!template.includes(REGISTRY_PLACEHOLDER)) {
        throw new Error('weekly-git-cleanup: packaged prompt is missing its registry placeholder');
    }
    if (!template.includes(FORCE_WORKTREE_DAYS_PLACEHOLDER)) {
        throw new Error('weekly-git-cleanup: packaged prompt is missing its force-worktree-days placeholder');
    }
    if (workspaceRegistryFile.trim() === '') {
        throw new Error('weekly-git-cleanup: workspace registry path is empty');
    }
    if (!Number.isInteger(forceWorktreeDays) || forceWorktreeDays < 1) {
        throw new Error('weekly-git-cleanup: force-worktree days must be a positive integer');
    }
    // Schedule stores trimmed prompt text; render the same canonical form so
    // creation can be recognized as plugin-owned on the next activation.
    return template
        .replaceAll(REGISTRY_PLACEHOLDER, workspaceRegistryFile)
        .replaceAll(FORCE_WORKTREE_DAYS_PLACEHOLDER, String(forceWorktreeDays))
        .trim();
}
