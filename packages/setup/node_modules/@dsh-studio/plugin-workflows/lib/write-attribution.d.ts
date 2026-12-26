import type { ToolCallObservation } from './evidence.js';
/**
 * Attribute this turn's successful OpenSpec writes before the debounced filesystem
 * watcher delivers its event. Paths are resolved against the workspace and
 * normalized so an absolute or `./` form cannot bypass the change attribution.
 */
/** A workspace-relative slash path for one observed write path, or undefined. */
export declare function normalizedWorkspacePath(workspace: string, raw: string): string | undefined;
/**
 * The latest successful change-artifact write this turn, as a normalized
 * workspace-relative path. A failed, review, or out-of-workspace write is not
 * an attribution.
 */
export declare function attributedSpecWrite(workspace: string, calls: readonly ToolCallObservation[], turn: number | undefined): string | undefined;
/** Whether a directory is the workspace root or one of its descendants. */
export declare function isWorkspaceDirectory(workspace: string, directory: string): boolean;
/**
 * Deterministic write destinations of one shell tool call. A non-write
 * command returns empty paths; a destination escaping the workspace sets
 * `escaped` so a Change Lead write gate can fail closed.
 */
export declare function shellWritePaths(workspace: string, exec: {
    readonly name: string;
    readonly arguments?: unknown;
}): {
    readonly paths: readonly string[];
    readonly escaped: boolean;
};
/**
 * Write destinations a successful foreground shell command actually changed.
 * Dry-run switches and shell comparison expressions do not confirm a write,
 * unlike the conservative potential-write view used by protection gates.
 */
export declare function confirmedShellWritePaths(workspace: string, exec: {
    readonly name: string;
    readonly arguments?: unknown;
}): {
    readonly paths: readonly string[];
    readonly escaped: boolean;
};
/**
 * Every change this turn made, from successful write/edit observations and the
 * documented creation and shell-write commands. A turn may touch more than one.
 */
export declare function attributedChangeNames(workspace: string, calls: readonly ToolCallObservation[], turn: number | undefined): string[];
/** The latest change this turn made, for callers that need one. */
export declare function attributedChangeName(workspace: string, calls: readonly ToolCallObservation[], turn: number | undefined): string | undefined;
