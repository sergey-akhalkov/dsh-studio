import type { BacklogConfig, JobConfig } from './config.js';
/**
 * The Harness schedule boundary. The bootstrap creates exactly one task per
 * enabled job plus exactly one monitor task from the registry, and the sync
 * updates a changed cadence, moves a task to a new checkout, and deletes a
 * disabled or removed job's task. The Host `schedule` service backs this shape
 * in production; tests replace it.
 *
 * Ownership is never decided by the task title alone: every managed task
 * carries a private marker with its registry id, job id, and checkout. The
 * registry id names the main checkout that owns the tasks, so a move to
 * another automation checkout still recognizes them, while a task of another
 * project that happens to share a title is never updated or deleted.
 */
/** One scheduled task as this plugin reads it. */
export interface ScheduleTask {
    readonly id: string;
    readonly title: string;
    readonly prompt?: string;
    readonly rrule?: string;
    readonly status?: string;
    readonly sessionId?: string;
}
/** A fresh-session delivery target that captures the automation checkout. */
export type NewSessionTarget = {
    readonly kind: 'new';
    readonly create: {
        readonly cwd: string;
    };
} | {
    readonly kind: 'new_once';
    readonly create: {
        readonly cwd: string;
    };
};
/** The rrule timing form; the schedule subset requires one DTSTART and one RRULE line. */
export interface RruleTiming {
    readonly kind: 'rrule';
    readonly rrule: string;
}
/** The schedule operations the bootstrap and sync use. */
export interface ScheduleApi {
    create(request: {
        readonly title: string;
        readonly prompt: string;
        readonly timing: RruleTiming;
        readonly target: NewSessionTarget;
    }, actorSessionId?: string, signal?: AbortSignal): Promise<ScheduleTask>;
    list(request: {
        readonly active?: boolean;
        readonly limit?: number;
        readonly offset?: number;
    }): Promise<{
        readonly items: readonly ScheduleTask[];
        readonly total?: number;
    }>;
    edit(request: {
        readonly id: string;
        readonly action: 'delete';
    } | {
        readonly id: string;
        readonly action: 'update';
        readonly patch: {
            readonly title?: string;
            readonly prompt?: string;
            readonly timing?: RruleTiming;
            readonly target?: NewSessionTarget;
        };
    }, actorSessionId?: string, signal?: AbortSignal): Promise<unknown>;
}
/** Stable prefix that identifies a backlog task by its job id. */
export declare const TASK_TITLE_PREFIX = "Backlog: ";
/** The task title of one job. */
export declare function backlogTaskTitle(jobId: string): string;
/**
 * A stable id for the main checkout whose registry owns the tasks. The
 * automation checkout path may change; the main checkout does not.
 */
export declare function registryIdOf(root: string): string;
/** The private prompt marker that binds a task to its registry, job, and checkout. */
export declare function backlogTaskMarker(jobId: string, checkoutPath: string, registry: string): string;
export interface BacklogTaskMarker {
    readonly registry: string;
    readonly job: string;
    readonly checkout: string;
}
/** Parse the private backlog task marker from prompt or message text. */
export declare function parseBacklogTaskMarker(text: string): BacklogTaskMarker | undefined;
/** One fresh-session scheduled instruction delivered by the DSH schedule service. */
export interface ScheduledReminder {
    readonly taskId: string;
    readonly prompt: string;
}
/**
 * Parse the one-shot reminder emitted for a fresh per-delivery Session. The
 * producer source kind is checked separately: prompt text alone never proves
 * that the scheduler delivered the message.
 */
export declare function parseScheduledReminderText(text: string): ScheduledReminder | undefined;
/**
 * Read the opening non-context user message of a fresh Session. Only a
 * schedule-produced message can carry the trusted one-shot task payload.
 */
export declare function scheduledReminderFromEvents(events: readonly unknown[]): ScheduledReminder | undefined;
/**
 * Accept a scheduled delivery only when it names the task bound to the job,
 * that task is active in the schedule service, and its stored prompt matches
 * the delivered reminder and carries the expected registry/job/checkout marker.
 */
export declare function scheduledReminderMatches(input: {
    readonly delivery: ScheduledReminder;
    readonly jobId: string;
    readonly checkoutPath: string;
    readonly mainRoot: string;
    readonly binding: {
        readonly checkout: string;
        readonly jobs: Readonly<Record<string, string>>;
    };
    readonly tasks: readonly ScheduleTask[];
}): boolean;
/**
 * The job prompt: the skill, its registry entry, its owner marker, and the shared
 * boundaries. The retro job also names the owner main checkout, because its
 * evidence and publisher progress stay there while the job runs in the
 * automation checkout.
 */
export declare function jobPrompt(job: JobConfig, checkoutPath: string, registry: string, options?: {
    readonly mainRoot?: string;
}): string;
export interface TaskPlanInput {
    readonly config: BacklogConfig;
    /** The automation checkout the tasks deliver into; its state holds the binding. */
    readonly checkoutPath: string;
    /** The main checkout that owns the registry; it is read, never written. */
    readonly registryRoot: string;
    readonly schedule: ScheduleApi;
    readonly actorSessionId?: string;
    readonly signal?: AbortSignal;
}
export interface TaskPlan {
    readonly created: readonly string[];
    readonly updated: readonly string[];
    readonly removed: readonly string[];
    /** Enabled jobs withheld because the owner's old weekly retro task is active. */
    readonly blocked: readonly string[];
    readonly tasks: readonly ScheduleTask[];
}
/** The one remedy for the retro job's migration gate. */
export declare const OLD_RETRO_REMEDY = "Disable the owner's old weekly session-retro task; the daily retro job starts once that schedule is inactive";
export declare function listAllTasks(schedule: ScheduleApi, signal?: AbortSignal): Promise<ScheduleTask[]>;
/**
 * Apply the registry to the schedule. A task of a job that is disabled or was
 * removed from the registry is deleted on bootstrap and sync alike: the
 * registry marker proves it is ours even after a checkout move, so a disabled
 * or removed job can never leave a task running in the previous checkout.
 */
export declare function applyBacklogTasks(input: TaskPlanInput): Promise<TaskPlan>;
