import type { SessionSpawnAuthority } from './grant-authority.js';
import type { SessionToolsHost } from './session-tools.js';
import type { ScheduleTargetPin } from './types.js';
export interface ScheduleMessageLike {
    readonly id?: unknown;
    readonly source?: {
        readonly kind?: unknown;
    };
    readonly content?: readonly {
        readonly type?: unknown;
        readonly text?: unknown;
    }[];
}
export interface SchedulePreStepPayload {
    readonly agent?: {
        readonly id?: unknown;
    };
    readonly messages: readonly ScheduleMessageLike[];
    readonly signal?: AbortSignal;
}
export type SchedulePreStepDecision = {
    readonly kind: 'reject';
} | {
    readonly kind: 'enter';
    readonly messages: readonly ScheduleMessageLike[];
};
export interface AutomationScheduleServiceLike {
    view(request: {
        readonly id: string;
    }): Promise<unknown>;
    history?(request: {
        readonly id: string;
        readonly limit: number;
    }): Promise<unknown>;
    edit?(request: unknown, ...args: unknown[]): Promise<unknown>;
    delete?(id: string, ...args: unknown[]): Promise<unknown>;
}
export interface AutomationHostContextLike {
    on?(event: string, listener: (...args: never[]) => unknown, options?: {
        readonly prepend?: boolean;
    }): (() => boolean) | undefined;
}
export interface AutomationPolicyOptions {
    readonly authority: SessionSpawnAuthority;
    readonly host: SessionToolsHost;
    readonly getSchedule: () => AutomationScheduleServiceLike | undefined;
    readonly receiptTimeoutMs?: number;
    readonly warn?: (message: string) => void;
}
export interface AutomationPolicyRuntime {
    readonly guardInstalled: boolean;
    readonly onPreStep: (payload: SchedulePreStepPayload, next: () => Promise<SchedulePreStepDecision>) => Promise<SchedulePreStepDecision>;
    readonly notifyScheduleChanged: () => void;
    readonly dispose: () => void;
}
/** Parse the DSH 0.4.0-rc.2 Schedule framing baseline without using message text as authority. */
export declare function scheduleMessageTaskIds(message: ScheduleMessageLike): readonly string[];
export declare function derivePolicyPin(view: unknown): ScheduleTargetPin | undefined;
export declare function installAutomationPolicy(ctx: AutomationHostContextLike, options: AutomationPolicyOptions): AutomationPolicyRuntime;
/** Re-throw helper used by owner-facing wrappers to keep stable error codes. */
export declare function ensureGuardInstalled(runtime: AutomationPolicyRuntime): void;
