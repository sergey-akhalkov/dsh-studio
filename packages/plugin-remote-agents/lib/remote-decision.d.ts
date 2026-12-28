/**
 * Quorum-fresh verification gate for owner decisions relayed to a Host.
 *
 * The local owner UI remains the local authority. A relayed decision needs an
 * owner proof and an owner-trust revision confirmed by the active quorum
 * within the configured staleness bound.
 */
import { type OwnerAuthorityConfig, type OwnerProofVerifier, type OwnerTrustState } from '@dsh-studio/mesh-core';
import { type BridgeInteraction, type PendingInteractionBridge } from './interaction-bridge.js';
export interface RemoteDecisionTrustView {
    readonly state: OwnerTrustState;
    readonly confirmation: {
        readonly revision: number;
        readonly confirmedAt: number;
    } | null;
}
export interface RemoteDecisionInput {
    readonly interactionId: string;
    readonly value: unknown;
    readonly proof: unknown;
    readonly requestId?: string;
    readonly trust: RemoteDecisionTrustView;
    readonly config: OwnerAuthorityConfig;
    readonly verifier: OwnerProofVerifier;
    readonly nodeId: string;
    readonly now: number;
    readonly maxStalenessMs: number;
}
export declare class RemoteDecisionError extends Error {
    readonly code: string;
    readonly name = "RemoteDecisionError";
    constructor(code: string, message: string);
}
/** Verify and apply a relayed decision once, reusing a receipt for a retried request id. */
export declare function applyRemoteDecision(bridge: PendingInteractionBridge, input: RemoteDecisionInput): Promise<BridgeInteraction>;
