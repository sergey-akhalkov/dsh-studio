import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { GoalRef, GoalView } from '@deepseek-ai/dsh-goal';
import type { SessionEvent, TurnEndReason } from '@deepseek-ai/dsh-session';
import type { PreToolDecision, ToolExecution } from '@deepseek-ai/dsh-tools';
declare module '@deepseek-ai/dsh-llm' {
    interface MessageSourceMap {
        'goal-loop': {
            kind: 'goal-loop';
            form: 'notice';
            summary: string;
        };
    }
}
export declare const name = "@dsh-studio/plugin-goal-loop";
export declare const inject: string[];
export interface GoalLoopHost {
    readonly agents: {
        list(): Agent[];
        get(id: string): Agent | undefined;
        withoutInitiator?<T>(task: () => T | Promise<T>): T | Promise<T>;
    };
    readonly goals: {
        get(agent: Agent): GoalView | undefined;
        resume(agent: Agent, ref: GoalRef): GoalView;
        block(agent: Agent, ref: GoalRef, reason: {
            code: string;
            message: string;
        }): GoalView;
        disarm(agent: Agent): GoalView | undefined;
    };
    readonly getSubagents?: () => unknown;
    readonly logger?: {
        warn?(message: string): void;
    };
}
export interface GoalLoopDeps {
    readonly now?: () => number;
    readonly setTimer?: (callback: () => void, ms: number) => unknown;
    readonly clearTimer?: (handle: unknown) => void;
    readonly validate?: (request: ValidationRequest) => Promise<ValidationOutcome>;
}
export interface ColdDiscoveryServices {
    readonly sessionController?: {
        list(request: Record<string, never>, signal: AbortSignal): Promise<{
            items: readonly {
                sessionId: string;
                running: boolean;
                agentAvailable: boolean;
                origin?: string;
                cwd?: string;
            }[];
        }>;
        resolveAgent(sessionId: string): Promise<{
            agent?: Agent;
            error?: unknown;
        }>;
    };
    readonly sessionQuery?: {
        observeSession(sessionId: string, options?: {
            signal?: AbortSignal;
        }): Promise<{
            header: {
                origin?: string;
            };
            events: readonly SessionEvent[];
            [Symbol.dispose](): void;
        }>;
    };
}
export interface RecentAction {
    readonly name: string;
    readonly arguments: string;
    readonly ok: boolean;
    readonly output: string;
}
export interface ValidationRequest {
    readonly kind: 'blocked' | 'audit';
    readonly agent: Agent;
    readonly goal: GoalView;
    readonly reason: string;
    readonly diagnostics: readonly RecentAction[];
    readonly signal?: AbortSignal;
}
export type ValidationOutcome = {
    readonly kind: 'continue';
    readonly reason: string;
    readonly nextAction: string;
} | {
    readonly kind: 'stop';
    readonly reason: string;
} | {
    readonly kind: 'unavailable';
    readonly detail: string;
};
/** Whether a persisted session ends with an unfinished goal. */
export declare function coldSessionHasUnfinishedGoal(events: readonly SessionEvent[]): boolean;
/** Prompt for a fresh-context validator. It sees only bounded runtime evidence and the workspace. */
export declare function buildValidationPrompt(request: ValidationRequest): string;
/** Strictly parse one validator answer. Extra prose, malformed JSON, or a missing plan never authorize a stop. */
export declare function parseValidationVerdict(text: string): ValidationOutcome;
/** Build the production validator: one fresh, read-only child on another model invocation. */
export declare function createSubagentValidator(getSubagents: () => unknown): (request: ValidationRequest) => Promise<ValidationOutcome>;
/** Restrict validator children to read-only inspection before their first step. */
export declare function installValidatorScope(ctx: Context): void;
export declare function correctiveMessage(outcome: Extract<ValidationOutcome, {
    kind: 'continue';
}>, goal: GoalView, recent: readonly RecentAction[]): string;
/**
 * Wraps the native goal driver. Owns only process-memory timers and audits.
 * A periodic semantic audit replaces all heuristic loop detection.
 */
export declare class GoalLoopRuntime {
    private readonly host;
    private readonly states;
    private readonly now;
    private readonly setTimer;
    private readonly clearTimer;
    private readonly validate;
    private readonly lifecycle;
    private stopped;
    private discovering;
    private discovered;
    private discoveryTimer;
    private discoveryServices;
    constructor(host: GoalLoopHost, deps?: GoalLoopDeps);
    attach(agent: Agent): void;
    detach(agentId: string): void;
    dispose(): void;
    private cancel;
    private schedule;
    private arm;
    private readGoal;
    private resetGoalProgress;
    private isExhausted;
    private fail;
    /** Resume only technical/interrupted work. Validated owner stops, pause, and limits are never resumed here. */
    private evaluate;
    private diagnostics;
    private reviewStop;
    /** One audit transition shared by explicit blocked calls and periodic no-loop checks. */
    private audit;
    private beginPeriodicAudit;
    private runPeriodicAudit;
    private injectCorrective;
    private diagnosticsFor;
    onAgentStatus(agent: Agent, status: string): void;
    onAgentError(agent: Agent): void;
    onTurnEnd(sessionId: string, reason: TurnEndReason): void;
    onGoalChanged(agent: Agent, change: {
        operation?: string;
        goal?: GoalView;
    }): void;
    onSessionEvent(sessionId: string, event: SessionEvent): void;
    preTool(exec: ToolExecution, next: () => Promise<PreToolDecision>): Promise<PreToolDecision>;
    /** Read-only compatibility surface for optional Loop Guard and Workflows hooks. */
    service(): {
        status(sessionId: string): {
            state: string;
            attemptId?: string;
        };
        notify(sessionId: string, event: {
            kind?: string;
        }): Promise<void>;
    };
    discover(services: ColdDiscoveryServices): Promise<number>;
}
export declare function apply(ctx: Context): void;
