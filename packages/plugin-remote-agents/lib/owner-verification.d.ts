import { type OwnerAuthorityConfig, type OwnerDeviceRecord, type OwnerDeviceRegistration, type OwnerProof, type OwnerProofBinding, type OwnerProofVerifier } from '@dsh-studio/mesh-core';
export declare const DEFAULT_OWNER_ORIGIN = "http://localhost:47823";
export declare const DEFAULT_OWNER_RP_ID = "localhost";
export type OwnerVerificationErrorCode = 'owner-ui-unavailable' | 'busy-port' | 'origin-mismatch' | 'invalid-request' | 'invalid-registration' | 'invalid-assertion' | 'unsupported-authenticator' | 'user-verification-required' | 'cancelled' | 'missing-browser' | 'timed-out' | 'not-started';
export declare class OwnerVerificationError extends Error {
    readonly code: OwnerVerificationErrorCode;
    readonly name = "OwnerVerificationError";
    constructor(code: OwnerVerificationErrorCode, message: string);
}
export interface OwnerVerificationStatus {
    readonly state: 'stopped' | 'running' | 'unavailable';
    readonly origin: string;
    readonly rpId: string;
    readonly url?: string;
    readonly error?: {
        readonly code: string;
        readonly message: string;
    };
}
export interface OwnerVerificationHandle {
    readonly requestId: string;
    readonly url: string;
    readonly expiresAt: number;
}
export interface OwnerVerificationContext {
    readonly title: string;
    readonly detail?: string;
    readonly action?: string;
    readonly targetNode?: string;
    readonly sessionId?: string;
    readonly interactionId?: string;
    readonly requestId?: string;
    readonly question?: string;
    readonly answer?: string;
}
export interface OwnerAssertionRequest {
    readonly device: Pick<OwnerDeviceRecord, 'credentialId' | 'publicKey' | 'rpId' | 'origin'>;
    readonly binding: OwnerProofBinding;
    readonly ttlMs?: number;
    readonly context?: OwnerVerificationContext;
}
export type OwnerVerificationRequestState = 'pending' | 'completed' | 'failed';
export interface OwnerVerificationRequestView {
    readonly requestId: string;
    readonly kind: 'registration' | 'assertion';
    readonly state: OwnerVerificationRequestState;
    readonly expiresAt: number;
    readonly registration?: OwnerDeviceRegistration;
    readonly proof?: OwnerProof;
    readonly error?: {
        readonly code: string;
        readonly message: string;
    };
}
/** Validate the configured fixed loopback origin and RP ID pairing. */
export declare function resolveOwnerOrigin(origin: string | undefined, rpId: string | undefined): {
    readonly origin: string;
    readonly rpId: string;
};
export declare class OwnerVerificationService implements OwnerProofVerifier {
    readonly origin: string;
    readonly rpId: string;
    private readonly listenHost;
    private readonly port;
    private readonly now;
    private readonly defaultTtlMs;
    private readonly pending;
    private server;
    private status;
    private readonly cleanupTimer;
    constructor(options: {
        readonly origin?: string;
        readonly rpId?: string;
        readonly hasOwnerUi?: boolean;
        readonly now?: () => number;
        readonly requestTtlMs?: number;
    });
    /** Current loopback owner service state. */
    currentStatus(): OwnerVerificationStatus;
    start(): Promise<OwnerVerificationStatus>;
    stop(): Promise<void>;
    /** Begin a human-verified WebAuthn registration ceremony. */
    beginRegistration(input?: {
        readonly label?: string;
    }): OwnerVerificationHandle;
    /** Begin a WebAuthn assertion that becomes an OwnerProof for this exact binding. */
    beginAssertion(input: OwnerAssertionRequest): OwnerVerificationHandle;
    /** Poll the public state of one ceremony. */
    getRequest(requestId: string): OwnerVerificationRequestView | undefined;
    /** Report a browser or authenticator failure without waiting for the generic timeout. */
    failRequest(requestId: string, code: string, message?: string): OwnerVerificationRequestView;
    /** Complete a registration with the browser credential response. */
    completeRegistration(requestId: string, credential: unknown): OwnerDeviceRegistration;
    /** Complete an assertion with the browser credential response. */
    completeAssertion(requestId: string, credential: unknown): OwnerProof;
    /** Deterministic OwnerProofVerifier shared by every voter and worker. */
    verify(proof: OwnerProof, message: string, device: OwnerDeviceRecord, config: OwnerAuthorityConfig): boolean;
    /** Verify that a stored registration carries a usable credential and origin. */
    verifyRegistration(registration: OwnerDeviceRegistration, config: OwnerAuthorityConfig): boolean;
    private verifyRegistrationCredential;
    private verifyAssertionCredential;
    private credentialResponse;
    private parseCompositeSignature;
    private assertRunning;
    private requirePending;
    private fail;
    private expireDue;
    private handleHttp;
    private describeForPage;
}
