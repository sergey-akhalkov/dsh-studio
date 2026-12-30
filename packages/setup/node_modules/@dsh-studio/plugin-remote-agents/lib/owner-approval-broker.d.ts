import { type OwnerDeviceRecord, type OwnerProof, type OwnerProofBinding } from '@dsh-studio/mesh-core';
import type { OwnerVerificationService } from './owner-verification.js';
export declare const DEFAULT_OWNER_APPROVAL_ACTIONS: readonly ["hindsight.initialize", "hindsight.settings.update", "hindsight.credential.write"];
export declare const DEFAULT_OWNER_APPROVAL_CREDENTIAL_ACTIONS: readonly ["hindsight.credential.write"];
export interface OwnerApprovalContextInput {
    readonly title: string;
    readonly detail?: string;
}
export interface OwnerApprovalRequestInput {
    readonly action: string;
    readonly targetNode: string;
    /** Canonical non-secret payload hash for non-credential actions. */
    readonly payloadHash?: string;
    readonly revision?: number;
    readonly nonce?: string;
    readonly credentialKind?: string;
    readonly credentialMode?: 'set' | 'replace';
    readonly credentialId?: string;
    readonly context: OwnerApprovalContextInput;
}
export type OwnerApprovalState = 'pending' | 'approved' | 'denied' | 'cancelled' | 'expired' | 'failed';
export interface OwnerApprovalHandle {
    readonly requestId: string;
    readonly url: string;
    readonly expiresAt: number;
    readonly label: string;
    readonly action: string;
    readonly targetNode: string;
}
export interface OwnerApprovalStatus {
    readonly requestId: string;
    readonly action: string;
    readonly targetNode: string;
    readonly state: OwnerApprovalState;
    readonly expiresAt: number;
    readonly label: string;
    readonly consumed: boolean;
    readonly error?: {
        readonly code: string;
        readonly message: string;
    };
}
export interface OwnerApprovalBrokerOptions {
    readonly verification: Pick<OwnerVerificationService, 'beginAssertion' | 'getRequest' | 'failRequest' | 'verify'>;
    readonly owners: () => {
        readonly clusterId?: string;
        readonly owners: readonly OwnerDeviceRecord[];
    };
    readonly allowedActions?: readonly string[];
    readonly credentialActions?: readonly string[];
    readonly ttlMs?: number;
    readonly now?: () => number;
    readonly statePath?: string;
    readonly openBrowser?: (url: string, requestId: string) => void;
}
export declare class OwnerApprovalBroker {
    private readonly verification;
    private readonly owners;
    private readonly allowedActions;
    private readonly credentialActions;
    private readonly ttlMs;
    private readonly now;
    private readonly statePath;
    private readonly openBrowser;
    private readonly approvals;
    private readonly consumed;
    private readonly inFlight;
    constructor(options: OwnerApprovalBrokerOptions);
    beginApproval(input: OwnerApprovalRequestInput): OwnerApprovalHandle;
    getApproval(requestId: string): OwnerApprovalStatus;
    cancelApproval(requestId: string): OwnerApprovalStatus;
    browserUnavailable(requestId: string, message?: string): OwnerApprovalStatus;
    authorize<T>(requestId: string, expectedInput: OwnerApprovalRequestInput, operation: (proof: OwnerProof) => T | Promise<T>): Promise<T>;
    /** Registers a direct replicated settings application with the shared in-flight set. */
    beginSettingsProof(proof: OwnerProof): void;
    /**
     * Settles a replicated settings application. A committed or indeterminate
     * proposal consumes the proof so cancellation can never report success for
     * a command that Raft may still commit.
     */
    finishSettingsProof(proof: OwnerProof, committed: boolean): void;
    private markSettingsCommitted;
    private approvalForProof;
    private retainInFlight;
    private releaseInFlight;
    authorizeProof<T>(proof: OwnerProof, expectedInput: OwnerApprovalRequestInput, operation: (proof: OwnerProof) => T | Promise<T>): Promise<T>;
    private refresh;
    private requireApproved;
    private verifyProof;
    private consumeProof;
    private validateInput;
    private requireRecord;
    private statusOf;
    private loadConsumed;
    isProofRevoked(proofId: string): boolean;
    private saveConsumed;
}
export declare function ownerApprovalBinding(clusterId: string, input: OwnerApprovalRequestInput): OwnerProofBinding;
