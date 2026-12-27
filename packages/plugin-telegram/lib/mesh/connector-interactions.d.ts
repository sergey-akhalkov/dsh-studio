import { type ApprovalOutcomeLike, type ApprovalRequestLike, type AskUserQuestionAnswerLike, type AskUserQuestionRequestLike, type BridgeLogger } from '../surfaces.js';
import { type InteractionDecision } from './protocol.js';
/** Minimal RPC surface needed by a Connector: calls always target the active Hub. */
export interface HubRpc {
    call<T>(method: string, params: unknown, options?: {
        readonly timeoutMs?: number;
        readonly signal?: AbortSignal;
    }): Promise<T>;
}
export interface ConnectorInteractionsOptions {
    readonly hub: HubRpc;
    readonly nodeId: string;
    readonly questionTtlMs: number;
    readonly approvalWaitMs: number;
    readonly now?: () => number;
    readonly randomHex?: (length: number) => string;
    readonly titleFor?: (sessionId: string) => string | undefined;
    readonly logger?: BridgeLogger;
}
/** Owns the local waiter; the Hub only proposes a decision and never executes on the node. */
export declare class ConnectorInteractions {
    private readonly options;
    private readonly pending;
    private readonly closing;
    private readonly now;
    private readonly randomHex;
    private stopped;
    constructor(options: ConnectorInteractionsOptions);
    /** Relay one user question while racing Telegram against the local GUI answerer. */
    onQuestion(request: AskUserQuestionRequestLike, downstream: () => Promise<AskUserQuestionAnswerLike>): Promise<AskUserQuestionAnswerLike>;
    /** Relay one approval; an answer first in the GUI or Telegram wins. */
    onApproval(request: ApprovalRequestLike, downstream: () => Promise<ApprovalOutcomeLike>): Promise<ApprovalOutcomeLike>;
    private offer;
    private retire;
    private close;
    private timeout;
    private cancel;
    private raceQuestion;
    private raceApproval;
    /** Drive report, decision polling and card-closing RPCs. Called by the Connector loop. */
    sync(): Promise<void>;
    /** Stop all local waiters. Pending cards are closed best-effort by the runtime loop. */
    stop(): void;
}
/** Outcome text stored with a Hub decision. */
export declare function interactionOutcomeText(decision: InteractionDecision): string;
