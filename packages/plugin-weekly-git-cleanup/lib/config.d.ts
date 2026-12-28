import z from '@deepseek-ai/schemastery';
/** Row configuration accepted by the weekly cleanup plugin. */
export interface Config {
    /** ISO weekday 1-7 of the weekly rule; defaults to Monday. */
    weekday?: number;
    /** Local wall-clock time (`HH:MM` or `HH:MM:SS`); defaults to `04:00:00`. */
    time?: string;
    /** IANA time zone of the weekly rule; defaults to `Europe/Moscow`. */
    timeZone?: string;
    /** Directory of the first created Session; omission uses the Host project directory. */
    cwd?: string;
    /** Agent preset of the first created Session; omission uses the Host default preset. */
    agentPreset?: string;
    /** Absolute path of the effective DSH JSON Workspace registry. */
    workspaceRegistryFile?: string;
    /** Force-remove linked worktrees idle for at least this many days; defaults to 28 (4 weeks). */
    forceWorktreeDays?: number;
}
/** Resolved configuration used to create the task and render its prompt. */
export interface Options {
    readonly weekday: number;
    readonly time: string;
    readonly timeZone: string;
    readonly cwd?: string;
    readonly agentPreset?: string;
    readonly workspaceRegistryFile: string;
    readonly forceWorktreeDays: number;
}
export declare const DEFAULT_WEEKDAY = 1;
export declare const DEFAULT_TIME = "04:00:00";
export declare const DEFAULT_TIME_ZONE = "Europe/Moscow";
export declare const DEFAULT_FORCE_WORKTREE_DAYS = 28;
export declare const MIN_FORCE_WORKTREE_DAYS = 1;
export declare const MAX_FORCE_WORKTREE_DAYS = 365;
/**
 * Resolve config with explicit defaults and reject malformed values before
 * any task is created. Machine-local paths come from the config or environment,
 * never from tracked defaults.
 */
export declare function resolveConfig(raw?: unknown, env?: NodeJS.ProcessEnv, home?: string): Options;
export declare const Config: ReturnType<typeof z.object>;
