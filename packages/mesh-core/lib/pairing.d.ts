/**
 * Independent per-PC node identity, pairing and trust state.
 *
 * Trust is committed only after both people confirm a matching short code for
 * an unexpired, single-use invitation. Trust state contains public keys and
 * public pairing metadata only: private keys stay in NodeIdentity and are never
 * serialized, logged or accepted from external credentials.
 */
import { type KeyObject } from 'node:crypto';
export type PairingErrorCode = 'invalid-identity' | 'invalid-key' | 'invalid-invitation' | 'invitation-expired' | 'invitation-used' | 'invitation-mismatch' | 'invalid-request' | 'confirmation-mismatch' | 'confirmation-invalid' | 'confirmation-required' | 'unknown-pairing' | 'already-trusted';
export declare class PairingError extends Error {
    readonly code: PairingErrorCode;
    readonly name = "PairingError";
    constructor(code: PairingErrorCode, message: string);
}
export interface NodeIdentity {
    readonly nodeId: string;
    readonly publicKey: string;
    readonly privateKey: KeyObject;
}
export declare function generateNodeIdentity(nodeId?: string): NodeIdentity;
export declare function deriveNodeFingerprint(publicKey: string): string;
export interface PairingCodeInput {
    readonly invitationId: string;
    readonly inviterPublicKey: string;
    readonly joinerPublicKey: string;
}
export declare function derivePairingCode(input: PairingCodeInput): string;
export interface PairingInvitation {
    readonly id: string;
    readonly inviterNodeId: string;
    readonly inviterPublicKey: string;
    readonly createdAt: number;
    readonly expiresAt: number;
}
export interface JoinRequest {
    readonly invitationId: string;
    readonly inviterNodeId: string;
    readonly inviterPublicKey: string;
    readonly expiresAt: number;
    readonly joinerNodeId: string;
    readonly joinerPublicKey: string;
    readonly requestedAt: number;
    readonly proof: string;
}
export interface JoinerConfirmation {
    readonly invitationId: string;
    readonly inviterNodeId: string;
    readonly inviterPublicKey: string;
    readonly joinerNodeId: string;
    readonly joinerPublicKey: string;
    readonly code: string;
    readonly confirmedAt: number;
    readonly signature: string;
}
export interface TrustedNode {
    readonly nodeId: string;
    readonly publicKey: string;
    readonly fingerprint: string;
    readonly credentialId: string;
    readonly invitationId: string;
    readonly pairedAt: number;
}
export interface RevokedNode {
    readonly nodeId: string;
    readonly publicKey: string;
    readonly credentialId: string;
    readonly revokedAt: number;
}
export interface TrustSnapshot {
    readonly trusted: readonly TrustedNode[];
    readonly revoked: readonly RevokedNode[];
}
export interface NodeCredential {
    readonly nodeId: string;
    readonly publicKey: string;
    readonly credentialId: string;
    readonly invitationId: string;
    readonly issuerNodeId: string;
    readonly issuerPublicKey: string;
    readonly issuedAt: number;
    readonly signature: string;
}
export interface PendingPairing {
    readonly invitationId: string;
    readonly inviterNodeId: string;
    readonly inviterPublicKey: string;
    readonly inviterFingerprint: string;
    readonly joinerNodeId: string;
    readonly joinerPublicKey: string;
    readonly joinerFingerprint: string;
    readonly code: string;
    readonly expiresAt: number;
    readonly trustedConfirmed: boolean;
    readonly joinerConfirmed: boolean;
}
export interface PairingResult {
    readonly trustedNode: TrustedNode;
    readonly credential: NodeCredential;
}
export interface TrustRegistryOptions {
    readonly now?: () => number;
    readonly invitationTtlMs?: number;
}
export declare function createJoinRequest(identity: NodeIdentity, invitation: PairingInvitation, now?: number): JoinRequest;
/**
 * Explicit confirmation on the joining PC. The human must enter the same short
 * code shown on the trusted PC; a wrong code produces no signed confirmation.
 */
export declare function confirmJoiner(identity: NodeIdentity, request: JoinRequest, enteredCode: string, now?: number): JoinerConfirmation;
export declare function verifyNodeCredential(credential: NodeCredential, issuerPublicKey: string): boolean;
export declare class TrustRegistry {
    readonly identity: NodeIdentity;
    private readonly now;
    private readonly invitationTtlMs;
    private readonly invitations;
    private readonly pending;
    private readonly trusted;
    private readonly revoked;
    constructor(identity: NodeIdentity, options?: TrustRegistryOptions);
    createInvitation(options?: {
        readonly ttlMs?: number;
    }): PairingInvitation;
    registerJoinRequest(request: JoinRequest): PendingPairing;
    getPendingPairing(invitationId: string): PendingPairing | undefined;
    /** Explicit confirmation on the already-trusted PC; does not commit trust. */
    confirmTrusted(invitationId: string, enteredCode: string): void;
    /** Record the joining PC's signed human confirmation; does not commit trust. */
    acceptJoinerConfirmation(invitationId: string, confirmation: JoinerConfirmation): void;
    /** Commit trust and issue a credential once both human confirmations exist. */
    completePairing(invitationId: string): PairingResult;
    revokeNode(nodeId: string): boolean;
    authorizeNode(nodeId: string, publicKey: string): boolean;
    authorizeCredential(credential: NodeCredential): boolean;
    getTrustedNode(nodeId: string): TrustedNode | undefined;
    /** Public-only copy of trust state; never includes private keys or pending secrets. */
    snapshot(): TrustSnapshot;
    private requireActiveInvitation;
    private pendingView;
}
