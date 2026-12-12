import type { BacklogConfig, JobConfig } from './config.ts';
/**
 * The Harness schedule boundary. The bootstrap creates exactly one task per
 * enabled job plus exactly one monitor task from the registry, and the sync
 * updates a changed cadence or deletes a disabled job's task. The Host
 * `schedule` service backs this shape in production; tests replace it.
 */
/** One scheduled task as this plugin reads it. */
export interface ScheduleTask {
    readonly id: string;
    readonly title: string;
    readonly prompt?: string;
    readonly rrule?: string;
    readonly status?: string;
}
/** A fresh-session delivery target that captures the automation checkout. */
export interface NewSessionTarget {
    readonly kind: 'new';
    readonly create: {
        readonly cwd: string;
    };
}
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
/** The task title of one job: the sync's one identity. */
export declare function backlogTaskTitle(jobId: string): string;
/** The job prompt: the skill, its registry entry, and the shared boundaries. */
export declare function jobPrompt(job: JobConfig): string;
export interface TaskPlanInput {
    readonly config: BacklogConfig;
    readonly checkoutPath: string;
    readonly schedule: ScheduleApi;
    readonly actorSessionId?: string;
    readonly signal?: AbortSignal;
}
export interface TaskPlan {
    readonly created: readonly string[];
    readonly updated: readonly string[];
    readonly removed: readonly string[];
    readonly tasks: readonly ScheduleTask[];
}
/**
 * Apply the registry to the schedule. `remove` deletes tasks whose job is no
 * longer enabled (sync); bootstrap leaves them alone so a first run never
 * deletes state it did not create.
 */
export declare function applyBacklogTasks(input: TaskPlanInput & {
    readonly remove: boolean;
}): Promise<TaskPlan>;
