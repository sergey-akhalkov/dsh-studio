import type { Context } from '@deepseek-ai/cordis';
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent';
import type { GoalRef, GoalView } from '@deepseek-ai/dsh-goal';
import type { UserMessage } from '@deepseek-ai/dsh-llm';
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session';
import type { PreToolDecision, ToolExecution, ToolExecutionResult } from '@deepseek-ai/dsh-tools';
import z from '@deepseek-ai/schemastery';
import { type AdmissionEvidence, type BlockerCheck, type CompletionEvidence, type ControllerEvent, type DependencyReference, type ExecutionRecord, type GoalLike, type GoalStatusProjection, type VerificationResult } from './core.js';
import { type OwnerDependencyProbe, type ResolvedEvaluatorConfig } from './services.js';
export * from './core.js';
export declare const name = "@dsh-studio/plugin-goal-controller";
export declare const inject: string[];
export interface Config {
    enabled?: boolean;
    retryDelaysMs?: number[];
    leaseMs?: number;
    reconcileIntervalMs?: number;
    roundCeilingIncrement?: number;
    verificationTimeoutMs?: number;
    mountProviders?: boolean;
    evaluator?: {
        provider?: string;
        model?: string;
        reasoningEffort?: string;
        preset?: string;
    };
    ownerDependencyProbes?: ReadonlyArray<{
        category?: string;
        command?: string;
        args?: readonly string[];
        timeoutMs?: number;
    }>;
}
export interface ResolvedConfig {
    readonly enabled: boolean;
    readonly retryDelaysMs: readonly number[];
    readonly leaseMs: number;
    readonly reconcileIntervalMs: number;
    readonly roundCeilingIncrement: number;
    readonly verificationTimeoutMs: number;
    readonly mountProviders: boolean;
    readonly evaluator: ResolvedEvaluatorConfig;
    readonly ownerDependencyProbes: readonly OwnerDependencyProbe[];
}
export declare const DEFAULT_CONFIG: ResolvedConfig;
export declare const Config: z<Config>;
export declare function resolveConfig(config?: Config): ResolvedConfig;
export interface RecordStore {
    get(sessionId: string): ExecutionRecord | undefined;
    put(record: ExecutionRecord): Promise<void>;
    delete(sessionId: string): Promise<void>;
    close?(): Promise<void>;
}
export interface KvTableLike {
    get(key: string): unknown;
    put(key: string, value: unknown): Promise<void>;
    delete(key: string): Promise<boolean>;
}
export interface DomainLike {
    table(name: string): KvTableLike;
    close(): Promise<void>;
}
export interface DomainFacilityLike {
    open(spec: unknown): Promise<DomainLike>;
}
export declare class MemoryRecordStore implements RecordStore {
    private readonly records;
    get(sessionId: string): ExecutionRecord | undefined;
    put(record: ExecutionRecord): Promise<void>;
    delete(sessionId: string): Promise<void>;
}
export interface GoalServiceLike {
    get(agent: Agent): GoalView | undefined;
    edit(agent: Agent, ref: GoalRef, request: {
        objective?: string;
        maxGoalRounds?: number;
    }): GoalView;
    pause(agent: Agent, ref: GoalRef): GoalView;
    resume(agent: Agent, ref: GoalRef): GoalView;
    block(agent: Agent, ref: GoalRef, reason: {
        code: string;
        message: string;
    }): GoalView;
    complete(agent: Agent, ref: GoalRef): GoalView;
}
export interface AgentsLike {
    list(): Agent[];
    get(id: string): Agent | undefined;
    withoutInitiator?<T>(task: () => T | Promise<T>): T | Promise<T>;
}
export interface SessionsLike {
    flush(session: Session): Promise<boolean | undefined> | boolean | undefined;
}
export interface LoggerLike {
    warn?(message: string, ...args: unknown[]): void;
    info?(message: string, ...args: unknown[]): void;
}
export interface RuntimeHost {
    readonly agents: AgentsLike;
    readonly goals: GoalServiceLike;
    readonly sessions: SessionsLike;
    readonly logger?: LoggerLike;
}
export interface RuntimeDeps {
    readonly store?: RecordStore;
    readonly storePromise?: Promise<RecordStore | undefined>;
    readonly storeFactory?: () => Promise<RecordStore | undefined>;
    readonly completionGuard?: (input: {
        readonly agent: Agent;
        readonly goal: GoalView;
        readonly record: ExecutionRecord;
    }) => Promise<string | undefined> | string | undefined;
    readonly externalVerifier?: () => {
        verify?: (input: {
            readonly goal: GoalView;
            readonly record: ExecutionRecord;
            readonly criteria: readonly string[];
            readonly evidence: readonly CompletionEvidence[];
            readonly source: 'model' | 'checkpoint' | 'semantic';
        }) => Promise<VerificationResult> | VerificationResult;
    } | undefined;
    readonly verify?: (input: {
        readonly goal: GoalView;
        readonly record: ExecutionRecord;
        readonly criteria: readonly string[];
        readonly evidence: readonly CompletionEvidence[];
        readonly source: 'model' | 'checkpoint' | 'semantic';
    }) => Promise<VerificationResult> | VerificationResult;
    readonly resolveBlocker?: (input: {
        readonly agent: Agent;
        readonly blocker: NonNullable<ExecutionRecord['blocker']>;
        readonly event: ControllerEvent;
    }) => Promise<boolean | 'resolved' | 'unresolved' | 'unknown'> | boolean | 'resolved' | 'unresolved' | 'unknown';
    readonly blockerCheck?: (input: {
        readonly agent: Agent;
        readonly proposal: Record<string, unknown>;
        readonly goal: GoalView;
    }) => Promise<BlockerCheck | undefined> | BlockerCheck | undefined;
    readonly independentWorkCheck?: (input: {
        readonly agent: Agent;
        readonly goal: GoalView;
        readonly blocker: NonNullable<ExecutionRecord['blocker']>;
        readonly event: ControllerEvent;
    }) => Promise<{
        readonly independentWork: true;
        readonly nextAction: string;
    } | {
        readonly independentWork: false;
        readonly reason: string;
    } | undefined>;
    readonly now?: () => number;
    readonly random?: () => number;
    readonly nextId?: () => string;
    readonly setTimer?: (callback: () => void, ms: number) => unknown;
    readonly clearTimer?: (handle: unknown) => void;
    readonly discoverSessions?: boolean;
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
export interface RoundDiagnostics {
    readonly progress: readonly string[];
    readonly verifiedResources: readonly string[];
    readonly failedApproach?: string;
    readonly failureDetail?: string;
}
export declare function inspectAttempt(agent: Agent, record: ExecutionRecord): AdmissionEvidence | undefined;
export declare function inspectProgress(agent: Agent, goalMessageIndex: number): string[];
/** Detect an explicit owner-requested round limit from goal tool calls in the log. */
export declare function detectExplicitRoundLimit(events: readonly SessionEvent[]): number | undefined;
/** Whether the latest goal round ended with an explicit owner Stop not lifted by resume. */
export declare function detectOwnerStop(events: readonly SessionEvent[]): boolean;
/** Whether a cold persisted session has a current unfinished goal. */
export declare function coldSessionHasUnfinishedGoal(events: readonly SessionEvent[]): boolean;
export interface GoalControllerService {
    notify(sessionId: string, event: {
        readonly kind: string;
        readonly detail?: string;
        readonly evidence?: readonly string[];
        readonly blockerResolved?: boolean;
        readonly technicalWaitUntil?: number;
        readonly goalId?: string;
        readonly revision?: number;
        readonly attemptId?: string;
        readonly independentWork?: boolean;
        readonly dependency?: DependencyReference;
    }): Promise<void>;
    status(sessionId: string): GoalStatusProjection;
    record(sessionId: string): ExecutionRecord | undefined;
}
/** Mechanical verification of current workspace artifact and Workflows PASS-record evidence. */
export declare function verifyMechanicalEvidence(input: {
    readonly workspace: string;
    readonly goal: GoalLike;
    readonly criteria: readonly string[];
    readonly evidence: readonly CompletionEvidence[];
}): Promise<VerificationResult>;
export declare class GoalControllerRuntime {
    private readonly host;
    private readonly deps;
    readonly config: ResolvedConfig;
    private readonly states;
    private readonly storePromise?;
    private storeOpening?;
    private store;
    private readonly verifyingProposals;
    private stopped;
    private readonly now;
    private readonly random;
    private readonly nextId;
    private readonly setTimer;
    private readonly clearTimer;
    private discoveryServices?;
    private discoveryInFlight;
    private discoveryComplete;
    private discoveryFailures;
    private discoveryTimer?;
    constructor(host: RuntimeHost, config?: Config, deps?: RuntimeDeps);
    attachStore(store: RecordStore | undefined): Promise<void>;
    private ensureStore;
    /** Attach one live agent and evaluate its durable obligation. */
    attach(agent: Agent): Promise<void>;
    detach(agentId: string): void;
    /** Remove goal messages restored from a previous process before claiming a fresh intent. */
    private purgeStaleGoalInbox;
    dispose(): void;
    private readGoal;
    private ensureRecord;
    private enqueue;
    private enqueueWait;
    private pump;
    private scheduleTimer;
    private nextWakeAt;
    private runEvaluation;
    private applyDecision;
    private removeInboxMessage;
    private cancelAgent;
    private applyGoalAction;
    private runVerification;
    private withVerificationTimeout;
    /** Handle `agent/pre-step` for goal-round admission fencing. */
    preStep(payload: {
        agent: Agent;
        messages: UserMessage[];
    }, next: () => Promise<PreStepDecision>): Promise<PreStepDecision>;
    /** Mediate model-originated terminal goal transitions before the tool body runs. */
    preTool(exec: ToolExecution, next: () => Promise<PreToolDecision>): Promise<PreToolDecision>;
    /** Route successful work checkpoint `done` proposals to verification; never let it decide completion. */
    onToolResult(exec: ToolExecution, result: ToolExecutionResult): void;
    /** Observe one session event and route work-relevant transitions to serialized evaluation. */
    onSessionEvent(session: Session, event: SessionEvent): void;
    /** Keep parent settlement notices from bypassing a managed goal's serialized controller. */
    onInboxInserted(agent: Agent, message: UserMessage): void;
    onGoalChanged(agent: Agent, change: {
        operation?: string;
        ref?: GoalRef;
        goal?: GoalView;
    }): void;
    onAgentStatus(agent: Agent, status: string): void;
    onAgentError(agent: Agent): void;
    /** Public service notify path for Workflows, workers, Loop Guard, and checkpoints. */
    notify(sessionId: string, event: {
        readonly kind: string;
        readonly detail?: string;
        readonly evidence?: readonly string[];
        readonly blockerResolved?: boolean;
        readonly technicalWaitUntil?: number;
        readonly goalId?: string;
        readonly revision?: number;
        readonly attemptId?: string;
        readonly independentWork?: boolean;
        readonly dependency?: DependencyReference;
    }): Promise<void>;
    status(sessionId: string): GoalStatusProjection;
    record(sessionId: string): ExecutionRecord | undefined;
    submitCompletionProposal(agent: Agent, evidence: readonly CompletionEvidence[]): Promise<void>;
    /** Cold-session discovery and automatic restoration for Hosts exposing the Session controller. */
    discoverUnfinishedSessions(services: ColdDiscoveryServices): Promise<number>;
}
/**
 * Decorate the existing `/goal` result with controller execution state.
 * The command stays owned by the native command-goal plugin; only its
 * rendered success text gains read-only projection lines.
 *
 * shortcut: wraps the public command service's execute method until DSH
 * exposes a native command-status extension; upgrade when that hook exists.
 */
export declare const EVALUATOR_TOOLS: readonly string[];
/** Restrict every evaluator child to read-only tools before its first step. */
export declare function installEvaluatorScope(ctx: Context, preset: string): void;
export declare function installGoalStatusExtension(ctx: Context, runtime: GoalControllerRuntime): void;
export declare function apply(ctx: Context, config?: Config): void;
