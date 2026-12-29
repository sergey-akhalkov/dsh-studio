export type BridgeApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable';
export type BridgeDecisionValue = string | {
    readonly answers: readonly unknown[];
};
export interface BridgeErrorShape {
    readonly code: string;
    readonly message: string;
}
export declare class BridgeError extends Error {
    readonly code: string;
    readonly name = "BridgeError";
    constructor(code: string, message: string);
}
export interface ApprovalEventLike {
    readonly agent?: {
        readonly id?: unknown;
    };
    readonly toolName?: unknown;
    readonly callId?: unknown;
    readonly reason?: unknown;
    readonly displayReason?: unknown;
    readonly signal?: AbortSignal;
}
export interface QuestionEventLike {
    readonly agent?: {
        readonly id?: unknown;
    };
    readonly questions?: unknown;
    readonly signal?: AbortSignal;
    readonly wait?: {
        readonly callId?: unknown;
        readonly timed?: unknown;
    };
    readonly timeout?: unknown;
}
export interface BridgeApprovalRequest {
    readonly id: string;
    readonly kind: 'approval';
    readonly sessionId: string;
    readonly requestId: string;
    readonly toolName: string;
    readonly callId?: string;
    readonly reason?: string;
    readonly displayReason?: unknown;
    readonly createdAt: number;
    readonly expiresAt?: number;
    readonly status: 'pending' | 'answered' | 'closed';
    readonly closedReason?: 'cancelled' | 'timed-out' | 'unavailable';
    readonly decision?: BridgeDecision;
}
export interface BridgeQuestionRequest {
    readonly id: string;
    readonly kind: 'question';
    readonly sessionId: string;
    readonly requestId: string;
    readonly questions: readonly unknown[];
    readonly callId?: string;
    readonly wait?: {
        readonly callId?: string;
        readonly timed?: boolean;
    };
    readonly timeout?: unknown;
    readonly createdAt: number;
    readonly expiresAt?: number;
    readonly status: 'pending' | 'answered' | 'closed';
    readonly closedReason?: 'cancelled' | 'timed-out' | 'unavailable';
    readonly decision?: BridgeDecision;
}
export type BridgeInteraction = BridgeApprovalRequest | BridgeQuestionRequest;
export interface BridgeEvent {
    readonly seq: number;
    readonly type: 'opened' | 'decided' | 'closed';
    readonly interaction: BridgeInteraction;
}
export interface BridgeSnapshot {
    readonly cursor: number;
    readonly incarnation: string;
    readonly interactions: readonly BridgeInteraction[];
}
export interface BridgeEventPage {
    readonly events: readonly BridgeEvent[];
    readonly cursor: number;
    readonly reset: boolean;
    readonly incarnation: string;
    readonly interactions?: readonly BridgeInteraction[];
}
export interface BridgeDecision {
    readonly value: BridgeDecisionValue;
    readonly source: 'local-owner-ui' | 'remote-owner';
    readonly decidedAt: number;
}
/** In-memory pending-interaction store for one Host process. */
export declare class PendingInteractionBridge {
    readonly incarnation: string;
    private readonly records;
    private readonly watches;
    private readonly events;
    private readonly receipts;
    private eventSeq;
    private readonly now;
    private disposed;
    constructor(options?: {
        readonly now?: () => number;
    });
    /** Watch a session for this view; the returned disposer removes one watch. */
    watch(sessionId: string): () => void;
    isWatched(sessionId: string): boolean;
    /** Answer the DSH approval waterfall; delegates when this session is not watched. */
    handleApproval(event: ApprovalEventLike, next: () => Promise<BridgeApprovalOutcome>): Promise<BridgeApprovalOutcome>;
    /** Answer the DSH user-questions waterfall; delegates when this session is not watched. */
    handleQuestion(event: QuestionEventLike, next: () => Promise<{
        readonly answers: readonly unknown[];
    }>): Promise<{
        readonly answers: readonly unknown[];
    }>;
    /** Pending and recently closed interactions, optionally for one session. */
    list(sessionId?: string): readonly BridgeInteraction[];
    /** Pending interactions for one session. */
    pending(sessionId?: string): readonly BridgeInteraction[];
    get(interactionId: string): BridgeInteraction | undefined;
    /** Consistent baseline for a session view: pending snapshot plus a stream cursor. */
    snapshot(sessionId?: string): BridgeSnapshot;
    /** Interaction changes after a cursor, or an explicit reset when the cursor is unusable. */
    eventsSince(cursor: number | undefined, sessionId?: string, incarnation?: string): BridgeEventPage;
    /** Return the recorded answer for an idempotent addressed retry. */
    receipt(requestId: string): BridgeInteraction | undefined;
    /** Deliver the first valid answer to the original waiting DSH request. */
    decide(interactionId: string, value: unknown, source: 'local-owner-ui' | 'remote-owner', requestId?: string): BridgeInteraction;
    /** Close a pending interaction without applying its action. */
    close(interactionId: string, reason: 'cancelled' | 'unavailable' | 'timed-out'): BridgeInteraction;
    dispose(): void;
    private addRecord;
    private detachAbort;
    private emit;
}
