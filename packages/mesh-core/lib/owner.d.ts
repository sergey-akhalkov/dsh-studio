import { type MeshAuthorizationPolicy, type PolicyResult } from './policy.js';
export declare class OwnerAuthorityError extends Error {
    readonly code: string;
    readonly name = "OwnerAuthorityError";
    constructor(code: string, message: string, options?: {
        cause?: unknown;
    });
}
export type NodeRole = 'voter' | 'worker' | 'both';
export interface OwnerEnrollmentContext {
    readonly hasOwnerUi: boolean;
    readonly nodeRole: NodeRole;
}
export interface OwnerAuthorityConfig {
    readonly clusterId: string;
    readonly rpId: string;
    readonly origin: string;
}
export interface OwnerDeviceRegistration {
    readonly credentialId: string;
    readonly publicKey: string;
    readonly rpId: string;
    readonly origin: string;
    readonly userVerified: boolean;
    readonly label?: string;
}
export interface OwnerDeviceRecord {
    readonly credentialId: string;
    readonly publicKey: string;
    readonly rpId: string;
    readonly origin: string;
    readonly label?: string;
    readonly addedAt: number;
}
export interface OwnerTrustState {
    readonly clusterId: string;
    readonly configured: boolean;
    readonly revision: number;
    readonly ownerDevices: readonly OwnerDeviceRecord[];
    readonly consumedProofIds: readonly string[];
}
export interface OwnerProofBinding {
    readonly action: string;
    readonly targetNode: string;
    readonly payloadHash: string;
    readonly requestId?: string;
    readonly taskId?: string;
    readonly sessionId?: string;
    readonly toolCallId?: string;
    readonly leaderTerm?: number;
    readonly leaderEpoch?: number;
}
export interface OwnerProof extends OwnerProofBinding {
    readonly version: 1;
    readonly proofId: string;
    readonly nonce: string;
    readonly credentialId: string;
    readonly issuedAt: number;
    readonly expiresAt: number;
    readonly userVerified: boolean;
    readonly signature: string;
}
export interface OwnerProofVerifier {
    verify(proof: OwnerProof, message: string, device: OwnerDeviceRecord, config: OwnerAuthorityConfig): boolean | Promise<boolean>;
}
export interface OwnerTrustCommand {
    readonly clusterId: string;
    readonly kind: 'owner.add' | 'owner.remove';
    readonly targetNode: string;
    readonly device?: OwnerDeviceRegistration;
    readonly credentialId?: string;
    readonly proof?: OwnerProof;
}
export interface OwnerPolicyOptions<TCommand> {
    readonly config: OwnerAuthorityConfig;
    readonly verifier: OwnerProofVerifier;
    readonly proofOf: (command: TCommand) => OwnerProof | undefined;
    readonly bindingOf: (command: TCommand, state: OwnerTrustState) => OwnerProofBinding;
}
export declare function emptyOwnerTrustState(clusterId: string): OwnerTrustState;
/**
 * Establish the first trusted owner device. This is the only local bootstrap
 * path and requires both an unconfigured node and explicit local confirmation.
 */
export declare function bootstrapOwnerTrust(state: OwnerTrustState, config: OwnerAuthorityConfig, registration: OwnerDeviceRegistration, context: OwnerEnrollmentContext, options: {
    readonly localConfirmation: boolean;
    readonly now: number;
}): OwnerTrustState;
export declare function ownerPayloadHash(payload: unknown): string;
export declare function ownerTrustCommandBinding(command: Pick<OwnerTrustCommand, 'clusterId' | 'kind' | 'targetNode' | 'device' | 'credentialId'>): OwnerProofBinding;
export declare function canonicalOwnerProofMessage(proof: OwnerProof): string;
export declare function verifyOwnerProofAtIngress(proof: OwnerProof, binding: OwnerProofBinding, state: OwnerTrustState, config: OwnerAuthorityConfig, verifier: OwnerProofVerifier, now: number): Promise<void>;
/** Deterministic apply-time verification; intentionally has no wall-clock input. */
export declare function verifyOwnerProofAtApply(proof: OwnerProof, binding: OwnerProofBinding, stateAtLog: OwnerTrustState, config: OwnerAuthorityConfig, verifier: OwnerProofVerifier): Promise<void>;
export declare function consumeOwnerProof(state: OwnerTrustState, proofId: string): OwnerTrustState;
export declare function applyOwnerTrustCommand(state: OwnerTrustState, command: OwnerTrustCommand, config: OwnerAuthorityConfig, verifier: OwnerProofVerifier): Promise<OwnerTrustState>;
export declare class OwnerAuthorityPolicy<TCommand> implements MeshAuthorizationPolicy<TCommand, OwnerTrustState> {
    private readonly options;
    readonly name = "remote-agents-owner";
    constructor(options: OwnerPolicyOptions<TCommand>);
    authorizeIngress(command: TCommand, state: OwnerTrustState, now: number): Promise<PolicyResult>;
    authorizeApply(command: TCommand, state: OwnerTrustState): Promise<PolicyResult>;
}
