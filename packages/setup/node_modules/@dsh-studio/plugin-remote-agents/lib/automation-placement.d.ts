export type PlacementErrorCode = 'schedule-unavailable' | 'task-not-found' | 'session-target-unsupported' | 'invalid-request' | 'registry-failed';
export declare class AutomationPlacementError extends Error {
    readonly code: PlacementErrorCode;
    constructor(code: PlacementErrorCode, message: string, options?: ErrorOptions);
}
export interface ScheduleTargetLike {
    readonly kind: string;
    readonly [key: string]: unknown;
}
export interface ScheduleCreateRequestLike {
    readonly title: string;
    readonly prompt: string;
    readonly timing: unknown;
    readonly target?: ScheduleTargetLike;
}
export interface ScheduleTaskLike {
    readonly id: string;
    readonly [key: string]: unknown;
}
export interface ScheduleApiLike {
    create(request: ScheduleCreateRequestLike): Promise<ScheduleTaskLike>;
    edit(request: unknown): Promise<unknown>;
    view(request: {
        readonly id: string;
    }): Promise<unknown>;
    catalog(): Promise<readonly ScheduleTaskLike[]>;
}
export interface MessageContentBlockLike {
    readonly type: string;
    readonly text?: string;
}
export interface MessageLike {
    readonly id: string;
    readonly source: {
        readonly kind: string;
    };
    readonly content: readonly MessageContentBlockLike[];
}
export interface ScheduleBatchReminder {
    readonly schedule_id: string;
    readonly [key: string]: unknown;
}
export type ParsedScheduleMessage = {
    readonly kind: 'one-shot';
    readonly taskId: string;
    readonly occurrenceAt?: string;
} | {
    readonly kind: 'batch';
    readonly reminders: readonly ScheduleBatchReminder[];
};
export interface SuppressedScheduleReminder {
    readonly messageId: string;
    readonly taskId: string;
    readonly occurrenceAt?: string;
}
export interface FilteredScheduleMessages<M extends MessageLike> {
    readonly messages: M[];
    readonly droppedIds: ReadonlySet<string>;
    readonly rewritten: ReadonlyMap<string, M>;
    readonly suppressed: boolean;
    readonly suppressedReminders: readonly SuppressedScheduleReminder[];
}
export type PreStepDecisionLike = {
    readonly kind: 'reject';
} | {
    readonly kind: 'enter';
    readonly messages: readonly MessageLike[];
    readonly startsRequestSeries?: true;
};
export interface PreStepPayloadLike {
    readonly agent?: AgentLike;
    readonly messages: readonly MessageLike[];
}
export interface AgentLike {
    readonly id?: string;
    readonly inbox: {
        readonly nextTurn: readonly unknown[];
        readonly nextStep: readonly unknown[];
    };
    wake(): void;
}
export interface AgentStatusPayloadLike {
    readonly agent?: AgentLike;
    readonly status: string;
}
export interface PlacementLeadershipSnapshot {
    readonly activeLeader: boolean;
    readonly quorum?: boolean;
    readonly leaderNodeId?: string | null;
    readonly term?: number;
    readonly epoch?: number | null;
}
export type SuppressionCause = 'non-leader-active-leader' | 'no-active-leader' | 'no-quorum' | 'unknown';
export interface PlacementSuppressionObservation {
    readonly id: string;
    readonly taskId: string;
    readonly messageId?: string;
    readonly occurrenceAt?: string;
    readonly cause: SuppressionCause;
    readonly leadership: PlacementLeadershipSnapshot;
    readonly recordedAt: string;
}
export interface AutomationPlacementService {
    readonly stateDir: string;
    createLeaderTask(request: ScheduleCreateRequestLike): Promise<ScheduleTaskLike>;
    setLeaderOnly(taskId: string): Promise<void>;
    clear(taskId: string): Promise<void>;
    isLeaderOnly(taskId: string): boolean;
    list(): readonly string[];
    leadershipSnapshot(): PlacementLeadershipSnapshot;
    suppressionObservations(): readonly PlacementSuppressionObservation[];
    acknowledgeSuppressions(ids: readonly string[]): Promise<void>;
}
export interface AutomationPlacementRuntime {
    readonly service: AutomationPlacementService;
    readonly onPreStep: (payload: PreStepPayloadLike, next: () => Promise<PreStepDecisionLike>) => Promise<PreStepDecisionLike>;
    readonly onAgentStatus: (payload: AgentStatusPayloadLike) => void;
    readonly dispose: () => void;
}
export interface CreateAutomationPlacementOptions {
    readonly stateDir: string;
    readonly getSchedule: () => ScheduleApiLike | undefined;
    readonly isActiveLeader: () => boolean;
    readonly getLeadershipSnapshot?: () => PlacementLeadershipSnapshot;
    readonly warn: (message: string) => void;
}
export interface PlacementHost {
    get(name: string): unknown;
    on?(event: string, listener: (...args: never[]) => unknown, options?: {
        readonly prepend?: boolean;
    }): (() => boolean) | undefined;
    effect?(callback: () => () => void, label?: string): unknown;
    provide?(name: string, value: unknown): unknown;
}
export interface InstallAutomationPlacementOptions {
    readonly stateDir: string;
    readonly isActiveLeader: () => boolean;
    readonly getLeadershipSnapshot?: () => PlacementLeadershipSnapshot;
    readonly warn: (message: string) => void;
}
export declare function parseScheduleMessage(message: MessageLike): ParsedScheduleMessage | undefined;
export declare function filterScheduleMessages<M extends MessageLike>(messages: readonly M[], isLeaderOnly: (taskId: string) => boolean, warn: (message: string) => void): FilteredScheduleMessages<M>;
export declare function createAutomationPlacement(options: CreateAutomationPlacementOptions): AutomationPlacementRuntime;
export declare function installAutomationPlacement(ctx: PlacementHost, options: InstallAutomationPlacementOptions): AutomationPlacementRuntime;
