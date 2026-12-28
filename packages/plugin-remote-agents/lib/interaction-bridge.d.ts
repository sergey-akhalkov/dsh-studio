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
    readonly decision?: BridgeDecision;
}
export interface BridgeQuestionRequest {
    readonly id: string;
    readonly kind: 'question';
    readonly sessionId: string;
    readonly requestId: string;
    readonly questions: readonly unknown[];
    readonly callId?: string;
    readonly timeout?: unknown;
    readonly createdAt: number;
    readonly expiresAt?: number;
    readonly status: 'pending' | 'answered' | 'closed';
    readonly decision?: BridgeDecision;
}
export type BridgeInteraction = BridgeApprovalRequest | BridgeQuestionRequest;
export interface BridgeDecision {
    readonly value: BridgeDecisionValue;
    readonly source: 'local-owner-ui' | 'remote-owner';
    readonly decidedAt: number;
}
/** In-memory pending-interaction store for one Host process. */
export declare class PendingInteractionBridge {
    private readonly records;
    private readonly watches;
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
    /** Deliver the first valid answer to the original waiting DSH request. */
    decide(interactionId: string, value: unknown, source: 'local-owner-ui' | 'remote-owner'): BridgeInteraction;
    /** Close a pending interaction without applying its action. */
    close(interactionId: string, reason: 'cancelled' | 'unavailable' | 'timed-out'): BridgeInteraction;
    dispose(): void;
    private addRecord;
    private detachAbort;
}
