import { type OwnerAuthorityConfig, type OwnerProof, type OwnerProofBinding, type OwnerProofVerifier, type OwnerTrustState } from './owner.js';
export declare class InteractionError extends Error {
    readonly code: string;
    readonly name = "InteractionError";
    constructor(code: string, message: string, options?: {
        cause?: unknown;
    });
}
export type InteractionKind = 'question' | 'approval';
export interface InteractionInput {
    readonly id: string;
    readonly kind: InteractionKind;
    readonly request: unknown;
    readonly taskId?: string;
    readonly sessionId?: string;
    readonly toolCallId?: string;
    readonly requestId?: string;
    readonly createdAt: number;
    readonly expiresAt: number;
    readonly leaderTerm?: number;
    readonly leaderEpoch?: number;
}
export interface InteractionDecision {
    readonly value: unknown;
    readonly source: 'local-owner-ui' | 'remote-owner';
    readonly decidedAt: number;
}
export interface InteractionRecord extends InteractionInput {
    readonly status: 'pending' | 'answered' | 'expired' | 'closed';
    readonly decision?: InteractionDecision;
}
export interface TrustConfirmation {
    readonly revision: number;
    readonly confirmedAt: number;
}
export interface RemoteDecisionInput {
    readonly interactionId: string;
    readonly value: unknown;
    readonly proof?: OwnerProof;
    readonly trustState: OwnerTrustState;
    readonly trustConfirmation?: TrustConfirmation | null;
    readonly now: number;
}
export interface InteractionAuthorityOptions {
    readonly nodeId: string;
    readonly statePath?: string;
    readonly ownerConfig?: OwnerAuthorityConfig;
    readonly ownerVerifier?: OwnerProofVerifier;
    /** Maximum age of a quorum-confirmed owner-trust revision. Default 30s. */
    readonly maxTrustStalenessMs?: number;
}
export declare function interactionDecisionBinding(interaction: InteractionInput, value: unknown, nodeId: string): OwnerProofBinding;
export declare class InteractionAuthority {
    private state;
    private readonly nodeId;
    private readonly statePath;
    private readonly ownerConfig;
    private readonly ownerVerifier;
    private readonly maxTrustStalenessMs;
    constructor(options: InteractionAuthorityOptions);
    open(input: InteractionInput): InteractionRecord;
    get(interactionId: string): InteractionRecord | undefined;
    pending(): readonly InteractionRecord[];
    /** Mark every overdue request expired; expiry never allows the action. */
    expireDue(now: number): readonly string[];
    /** Local owner UI authority never requires a remote owner-device proof. */
    decideLocally(interactionId: string, value: unknown, now: number): InteractionRecord;
    decideRemote(input: RemoteDecisionInput): Promise<InteractionRecord>;
    private assertTrustFresh;
    private requirePending;
    private decide;
    private commit;
}
