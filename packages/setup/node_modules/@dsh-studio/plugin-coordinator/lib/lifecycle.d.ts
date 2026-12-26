import type { UserMessage } from '@deepseek-ai/dsh-llm';
import { type Board } from './board.js';
import type { CoordinatorConfig } from './config.js';
import { type CoordinatorScope } from './scope.js';
/**
 * Coordinator lifecycle over the durable board: root-only escalation, manager
 * selection and rotation, autonomous decisions, lease updates, and fallback.
 * All agent and storage access is injected so the Host wires the real services
 * while tests drive the same rules with fakes.
 */
/** The Session facts the coordinator reads. */
interface HostNoticeLike {
    readonly id?: unknown;
    readonly source?: {
        readonly kind?: unknown;
        readonly summary?: unknown;
    };
}
export interface HostSessionLike {
    readonly id: string;
    readonly header?: {
        readonly parentSession?: string;
        readonly origin?: string;
    };
    /** The messages the Session already accepted; a real Session exposes `deriveMessages`. */
    deriveMessages?(): readonly HostNoticeLike[];
}
/** The accessible pending inbox queues of a live Agent. */
export interface HostInboxLike {
    readonly nextStep?: readonly HostNoticeLike[];
    readonly nextTurn?: readonly HostNoticeLike[];
}
/** The Agent members the coordinator drives. */
export interface HostAgentLike {
    readonly session: HostSessionLike;
    readonly status: 'idle' | 'running';
    /** The Agent's own scope, when the Host exposes it to a resumed Session. */
    readonly ctx?: CoordinatorScope;
    /** Pending input accepted into the Agent but not yet in its Session log. */
    readonly inbox?: HostInboxLike;
    followup(message: UserMessage): unknown;
    inject(message: UserMessage): unknown;
}
/** The agents service the coordinator needs. */
export interface AgentServiceLike {
    get(sessionId: string): HostAgentLike | undefined;
    list(): readonly HostAgentLike[];
    turnBoundaryOf(session: HostSessionLike): {
        readonly lastTurn: number;
    };
    create(options: {
        readonly sessionId: string;
        readonly meta?: {
            readonly cwd?: string;
        };
        readonly agentOptions?: AgentRouteOptions;
        readonly setup?: (scope: CoordinatorScope) => void;
    }): Promise<{
        readonly agent: HostAgentLike;
    }>;
    resume(options: {
        readonly resumeSessionId: string;
        readonly agentOptions?: AgentRouteOptions;
        readonly setup?: (scope: CoordinatorScope) => void;
    }): Promise<{
        readonly agent: HostAgentLike;
    }>;
}
/** The subagent registry's root resolution. */
export interface SubagentServiceLike {
    rootOf(caller: HostAgentLike): HostAgentLike;
}
/** The working-directory service. */
export interface WorkingDirectoryLike {
    get(session: HostSessionLike): string;
}
/** The durable workspace registry members the coordinator reads. */
export interface WorkspaceRegistryLike {
    readonly archivedSessionIds?: readonly string[];
    pinSession(sessionId: string): Promise<void>;
}
/** The title service's rename. */
export interface SessionTitleLike {
    rename(session: HostSessionLike, title: string): unknown;
}
/** The token meter's context pressure reading. */
export interface TokenMeterLike {
    contextPressure(session: HostSessionLike): {
        readonly pressureTokens: number;
        readonly contextWindow: number;
    };
}
/** The route a new coordinator falls back to until its Session records a choice. */
export interface AgentRouteOptions {
    readonly provider?: string;
    readonly model?: string;
    readonly reasoningEffort?: string;
}
/** The Host's default model selection. */
export interface AgentDefaultModelLike {
    currentSelection(): {
        readonly provider: string;
        readonly model: string;
        readonly reasoningEffort?: string;
    };
}
export interface CoordinatorDeps {
    readonly board: Board;
    readonly config: CoordinatorConfig;
    readonly agents: AgentServiceLike;
    readonly subagents: SubagentServiceLike;
    readonly workingDirectory: WorkingDirectoryLike;
    readonly workspaceRegistry: WorkspaceRegistryLike;
    readonly sessionTitle: SessionTitleLike;
    readonly tokenMeter: TokenMeterLike;
    readonly agentDefaultModel: AgentDefaultModelLike;
    readonly now: () => number;
    readonly log?: (message: string) => void;
}
export interface EscalationInput {
    readonly question: string;
    readonly resource?: string;
}
export interface EscalationOutcome {
    readonly kind: 'declined' | 'no-peers' | 'escalated' | 'unavailable';
    readonly text: string;
    readonly topicId?: string;
    readonly coordinator?: string;
}
export interface DecisionInput {
    readonly topicId: string;
    readonly holder?: string;
    readonly outcome?: string;
}
export interface DecisionOutcome {
    readonly settled: boolean;
    readonly text: string;
}
/** Every published outcome carries the authority boundary with it. */
export declare const AUTHORITY_LINE = "Coordination decisions are advisory and never authorize a destructive action; that approval remains with the acting Session.";
/** The display label of a workspace directory. */
export declare function workspaceLabel(workspace: string): string;
export declare class Coordinator {
    #private;
    constructor(deps: CoordinatorDeps);
    /** Current coordinator Session IDs across this Host. */
    currentManagerIds(): string[];
    /** Whether one Session is a current coordinator. */
    isCoordinator(sessionId: string | undefined): boolean;
    /**
     * Compose the coordinator role on an Agent that appeared outside this
     * plugin's create/resume calls: a saved manager resumed by ordinary chat, or
     * a manager already live when the plugin loads. Any other Session receives a
     * recorded outcome it missed while its Agent was away.
     */
    adopt(agent: HostAgentLike): Promise<void>;
    /**
     * Escalate one coordination question from a live root. A lone root or a
     * subagent never creates a manager or topic.
     */
    escalate(caller: HostAgentLike, input: EscalationInput): Promise<EscalationOutcome>;
    /**
     * Publish one coordinator decision. The whole close runs under the workspace
     * lock, like rotation, so the status, the current manager, the deadline, and
     * any outcome saved by an interrupted close are read inside one critical
     * section.
     */
    decide(caller: HostAgentLike, input: DecisionInput): Promise<DecisionOutcome>;
    /**
     * Evaluate interrupted escalation publication, interrupted closes,
     * deadlines, immediate handover with open work, and pending deliveries.
     * Quiet turnover waits for the next escalation. Called by the Host timer
     * and by tests with a controlled clock.
     */
    evaluate(): Promise<void>;
    /**
     * Record one coordinator turn outcome: a successful turn resets consecutive
     * failures and refreshes activity, a failed turn settles the manager's open
     * topics with the failure fallback and may rotate the manager immediately.
     */
    recordTurnResult(sessionId: string, failed: boolean): Promise<void>;
    /**
     * Mark one manager unavailable: its open topics close with the fallback and
     * the generation retires. The next escalation creates a successor.
     */
    managerUnavailable(sessionId: string): Promise<void>;
}
/** Whether one raw coordinator tool argument names a known action. */
export declare function coordinatorAction(value: unknown): 'escalate' | 'decide' | undefined;
export {};
