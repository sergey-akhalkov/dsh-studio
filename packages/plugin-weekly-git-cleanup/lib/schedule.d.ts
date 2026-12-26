import type { Options } from './config.js';
/** Stable title of the one Automation task owned by the plugin. */
export declare const TASK_TITLE = "\u0415\u0436\u0435\u043D\u0435\u0434\u0435\u043B\u044C\u043D\u0430\u044F \u043E\u0447\u0438\u0441\u0442\u043A\u0430 Git worktrees \u0438 \u0432\u0435\u0442\u043E\u043A";
export interface WeeklyTiming {
    readonly kind: 'weekly';
    readonly weekly: {
        readonly weekdays: readonly number[];
        readonly time: string;
        readonly time_zone: string;
    };
}
export interface ScheduleSessionCreateSpec {
    readonly cwd?: string;
    readonly agentPreset?: string;
}
export type ScheduleTargetRequest = {
    readonly kind: 'new_once';
    readonly create?: ScheduleSessionCreateSpec;
} | {
    readonly kind: 'new';
    readonly create?: ScheduleSessionCreateSpec;
} | {
    readonly kind: 'session';
    readonly sessionId: string;
};
export interface ScheduleCreateRequest {
    readonly title: string;
    readonly prompt: string;
    readonly timing: WeeklyTiming;
    readonly target: ScheduleTargetRequest;
}
export interface ScheduleTask {
    readonly id: string;
    readonly title: string;
    readonly prompt: string;
    readonly status: 'active' | 'paused' | 'ended';
    readonly updatedAt?: string;
    readonly target?: {
        readonly kind: string;
        readonly sessionId?: string;
    };
}
export interface ScheduleUpdatePatch {
    readonly title?: string;
    readonly prompt?: string;
    readonly timing?: WeeklyTiming;
    readonly target?: ScheduleTargetRequest;
    readonly active?: boolean;
}
export type ScheduleEditRequest = {
    readonly id: string;
    readonly action: 'update';
    readonly patch: ScheduleUpdatePatch;
    readonly expectedUpdatedAt?: string | null;
} | {
    readonly id: string;
    readonly action: 'delete';
    readonly expectedUpdatedAt?: string | null;
};
/** Minimal Host Schedule surface used by this plugin. */
export interface ScheduleApi {
    create(request: ScheduleCreateRequest): Promise<ScheduleTask>;
    catalog(): Promise<readonly ScheduleTask[]>;
    edit(request: ScheduleEditRequest): Promise<unknown>;
}
export type Logger = (message: string) => void;
export declare function isOwnedTask(task: Pick<ScheduleTask, 'prompt'>): boolean;
export declare function createRequest(options: Options, prompt: string): ScheduleCreateRequest;
export interface ReconcileInput {
    readonly schedule: ScheduleApi;
    readonly bindingFile: string;
    readonly prompt: string;
    readonly options: Options;
    readonly log?: Logger;
}
export interface ReconcileResult {
    readonly actions: readonly string[];
    readonly taskId?: string;
}
/**
 * Ensure the one marked task matches this installation's binding and template.
 * A missing owner-deleted task is recorded absent and never recreated. A
 * `deleting` binding first retries removal; only a confirmed delete clears the
 * binding for a fresh task. Concurrent calls for one scope serialize.
 */
export declare function reconcile(input: ReconcileInput): Promise<ReconcileResult>;
/** How a live Loader entry looked during the plugin finalizer. */
export type DisposalKind = 'shutdown' | 'replacement' | 'row-disabled' | 'bundle-removed' | 'unknown';
/** The subset of Cordis Loader Entry/Fiber state read during disposal. */
export interface LoaderEntryLike {
    readonly options?: {
        readonly id?: unknown;
        readonly disabled?: unknown;
    };
    readonly disabled?: unknown;
    readonly parent?: {
        readonly tree?: {
            readonly store?: Readonly<Record<string, unknown>>;
            readonly ctx?: {
                readonly fiber?: {
                    readonly uid?: unknown;
                };
            };
        };
        readonly ctx?: {
            readonly fiber?: {
                readonly uid?: unknown;
            };
        };
    };
}
/**
 * Distinguish a live row disable and bundle removal from Host shutdown or HMR
 * replacement using the DSH 0.3.0-rc.5 Loader entry/tree shape.
 */
export declare function classifyDisposal(entry: LoaderEntryLike | undefined): DisposalKind;
export interface TeardownInput {
    readonly kind: 'row-disabled' | 'bundle-removed';
    readonly schedule: ScheduleApi;
    readonly bindingFile: string;
    readonly log?: Logger;
}
export interface RemovalScope {
    readonly schedule: ScheduleApi;
    readonly bindingFile: string;
    readonly log: Logger;
}
/** Grace before a removed bundle's task is deleted; lets a Plugin Manager update reattach. */
export declare function removalGraceMs(env?: NodeJS.ProcessEnv): number;
/** Complete every pending removal immediately; used by tests and Host shutdown. */
export declare function flushPendingRemovals(): Promise<void>;
/**
 * Begin a graceful bundle removal: pause an active task immediately, record
 * `removing`, and delete it after the grace window unless the plugin
 * reactivates first. A Plugin Manager update is remove+install, so the fresh
 * activation cancels this pending deletion and keeps the same task and Session.
 */
export declare function beginRemoval(input: RemovalScope & {
    readonly graceMs?: number;
}): Promise<'scheduled' | 'already' | 'none'>;
/**
 * A live row disable pauses immediately. Bundle removal starts the graceful
 * removal path; Host shutdown and HMR replacement never call this.
 */
export declare function teardown(input: TeardownInput): Promise<void>;
/** Root Cordis context surface needed for the independent removal observer. */
export interface RootLifecycleContext {
    on(event: string, listener: (...args: any[]) => void, options?: unknown): unknown;
    effect(execute: () => (() => unknown) | void): unknown;
}
/** Row id of the opt-in bootstrap that creates and maintains the task. */
export declare const WORKER_ROW_ID = "dsh-studio-weekly-git-cleanup";
/** Loader service shape used by the always-active lifecycle companion. */
export interface LoaderEntriesLike {
    entries(): Iterable<unknown>;
}
/**
 * Install one root-scoped lifecycle owner for this Host from the always-active
 * companion row. It survives worker disable, Host restart with a disabled
 * worker, and bundle updates, so removing a disabled bundle still schedules
 * deletion and a disabled replacement cancels that deletion.
 */
export declare function attachLifecycle(root: RootLifecycleContext | undefined, scope: RemovalScope, loader: LoaderEntriesLike | undefined): void;
