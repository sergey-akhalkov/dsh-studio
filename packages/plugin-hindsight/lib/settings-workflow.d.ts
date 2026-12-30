import type { BootstrapResult } from './bootstrap.js';
import type { HindsightClusterSettings, HindsightWebhookReference } from './cluster-settings.js';
import { type HindsightHealthState, type HindsightWebhookStatus } from './diagnostics.js';
import { type HindsightSettingsStore, type HindsightSettingsV1, type HindsightSettingsView } from './settings-schema.js';
export type HindsightPageState = 'loading' | 'standalone' | 'first-run' | 'ready' | 'outage' | 'restore-blocked' | 'unavailable';
export declare const HINDSIGHT_FULL_BACKUP_CONTENTS: readonly string[];
export declare const HINDSIGHT_FAILOVER_NOTE = "With two voters, a connected surviving voter can take over memory writing after the configured quorum-absence timeout. Memory ownership is expected to move back only after reconciliation.";
export interface HindsightAuthority {
    readonly standalone: boolean;
    isOwner(): boolean | Promise<boolean>;
}
export interface HindsightCredentialView {
    readonly configured: boolean;
    readonly writable: boolean;
    readonly source?: string;
    readonly cause?: string;
}
export interface HindsightCredentialStorePort {
    status(kind: 'llm' | 'git'): Promise<HindsightCredentialView> | HindsightCredentialView;
    write(kind: 'llm' | 'git', value: string): Promise<void>;
}
export interface HindsightOwnerApprovalRequest {
    readonly action: string;
    readonly targetNode: string;
    readonly payloadHash?: string;
    readonly revision?: number;
    readonly nonce?: string;
    readonly credentialKind?: string;
    readonly credentialMode?: 'set' | 'replace';
    readonly context: {
        readonly title: string;
        readonly detail?: string;
    };
}
export interface HindsightOwnerApprovalHandle {
    readonly requestId: string;
    readonly url: string;
    readonly expiresAt: number;
    readonly label: string;
    readonly action: string;
    readonly targetNode: string;
}
export interface HindsightOwnerApprovalStatus {
    readonly requestId: string;
    readonly action: string;
    readonly targetNode: string;
    readonly state: 'pending' | 'approved' | 'denied' | 'cancelled' | 'expired' | 'failed';
    readonly expiresAt: number;
    readonly label: string;
    readonly consumed: boolean;
    readonly error?: {
        readonly code: string;
        readonly message: string;
    };
}
export interface HindsightOwnerApprovalPort {
    beginApproval(input: HindsightOwnerApprovalRequest): HindsightOwnerApprovalHandle;
    getApproval(requestId: string): HindsightOwnerApprovalStatus;
    cancelApproval(requestId: string): HindsightOwnerApprovalStatus;
    browserUnavailable?(requestId: string, message?: string): HindsightOwnerApprovalStatus;
    authorize<T>(requestId: string, expectedInput: HindsightOwnerApprovalRequest, operation: (proof: unknown) => T | Promise<T>): Promise<T>;
}
export interface HindsightStatusSourceSnapshot {
    readonly state?: HindsightPageState;
    readonly ready?: boolean;
    readonly health?: HindsightHealthState;
    readonly runtimeVersion?: string;
    readonly apiVersion?: string;
    readonly writer?: {
        readonly nodeId: string;
        readonly generation: number;
        readonly ownershipMode: 'normal' | 'emergency' | 'none';
    };
    readonly lastCompleteRemoteGeneration?: {
        readonly commit?: string;
        readonly generationId?: string;
        readonly completedAt?: string | number;
        readonly ageMs?: number;
    };
    readonly mirror?: {
        readonly commit?: string | null;
        readonly inSync: boolean;
        readonly lastSyncedAt?: string | number;
    };
    readonly unpushedCount?: number;
    readonly queuedGenerationIds?: readonly string[];
    readonly backupDelayed?: boolean;
    readonly stateReason?: string;
    readonly webhooks?: {
        readonly total?: number;
        readonly ready?: number;
        readonly disabled?: number;
        readonly missingReferences?: readonly string[];
        readonly mismatchedReferences?: readonly string[];
        readonly reattached?: readonly string[];
        readonly redactedCount?: number;
    };
}
export interface HindsightRecoveryResult {
    readonly ok: boolean;
    readonly code?: string;
    readonly message?: string;
    readonly queued?: boolean;
    readonly remoteDurable?: boolean;
}
export interface HindsightStatusSource {
    status(): Promise<HindsightStatusSourceSnapshot> | HindsightStatusSourceSnapshot;
    verifyRepository?(input: {
        readonly url: string;
        readonly branch: string;
    }): Promise<{
        readonly ok: boolean;
        readonly reason?: string;
    }>;
    backupLocal?(): Promise<HindsightRecoveryResult>;
    checkRemote?(): Promise<HindsightRecoveryResult>;
    retryRestore?(): Promise<HindsightRecoveryResult>;
}
export interface HindsightHostStatus {
    readonly state: HindsightPageState;
    readonly ready: boolean;
    readonly readOnly: boolean;
    readonly readOnlyReason?: string;
    readonly policy: 'standalone' | 'cluster';
    readonly health: HindsightHealthState;
    readonly runtimeVersion?: string;
    readonly apiVersion?: string;
    readonly writer?: HindsightStatusSourceSnapshot['writer'];
    readonly lastCompleteRemoteGeneration?: HindsightStatusSourceSnapshot['lastCompleteRemoteGeneration'] & {
        readonly ageMs?: number;
    };
    readonly mirror?: {
        readonly commit?: string | null;
        readonly inSync: boolean;
        readonly lastSyncedAt?: string | number;
    };
    readonly unpushedCount: number;
    readonly queuedGenerationIds: readonly string[];
    readonly backupDelayed: boolean;
    readonly stateReason?: string;
    readonly fullBackupContents: readonly string[];
    readonly failoverNote: string;
    readonly settings: HindsightSettingsV1;
    readonly settingsRevision: number;
    readonly settingsInitialized: boolean;
    readonly credentials: {
        readonly llm: HindsightCredentialView;
        readonly git: HindsightCredentialView;
    };
    readonly webhooks: HindsightWebhookStatus;
    readonly requiredMissing: readonly string[];
}
export interface HindsightOwnerSummary {
    readonly operation: 'settings.save' | 'initialize' | 'credential.write';
    readonly targetNode: string;
    readonly revision: number;
    readonly repository?: string | null;
    readonly branch?: string | null;
    readonly scheduleMinutes?: number;
    readonly credentialKind?: 'llm' | 'git';
    readonly credentialMode?: 'set' | 'replace';
    readonly note: string;
}
export interface HindsightOwnerHandleResponse extends HindsightOwnerApprovalHandle {
    readonly operation: HindsightOwnerSummary['operation'];
    readonly summary: HindsightOwnerSummary;
}
export interface HindsightOwnerStatusResponse extends HindsightOwnerApprovalStatus {
    readonly operation?: HindsightOwnerSummary['operation'];
    readonly summary?: HindsightOwnerSummary;
}
export interface HindsightWorkflowOptions {
    readonly authority: HindsightAuthority;
    readonly targetNodeId: string;
    readonly clusterId: string;
    readonly settingsStore: HindsightSettingsStore;
    readonly clusterSettings?: HindsightClusterSettings;
    readonly credentials: HindsightCredentialStorePort;
    readonly ownerApprovals?: HindsightOwnerApprovalPort;
    readonly statusSource?: HindsightStatusSource;
    readonly initializeMemory?: (input: {
        readonly settings: HindsightSettingsV1;
        readonly expectedRevision: number;
        readonly proof: unknown;
    }) => Promise<BootstrapResult>;
    readonly webhookRefs?: () => Promise<readonly HindsightWebhookReference[]> | readonly HindsightWebhookReference[];
    readonly now?: () => number;
    readonly log?: (line: string) => void;
    readonly onSettingsChanged?: (view: HindsightSettingsView) => void | Promise<void>;
}
export declare class HindsightWorkflowError extends Error {
    readonly code: string;
    readonly status: number;
    readonly details?: Readonly<Record<string, unknown>>;
    constructor(code: string, message: string, status?: number, details?: Readonly<Record<string, unknown>>);
}
/** Canonical owner payload hash matching the replicated settings proof binding. */
export declare function hindsightSettingsProofHash(clusterId: string, settings: HindsightSettingsV1, expectedRevision: number, targetNode: string): string;
export declare function canonicalHash(payload: unknown): string;
/**
 * Host workflow for Hindsight status, validated mutations, owner-confirmation
 * handoff and recovery actions. Client pages never receive credential values.
 */
export declare class HindsightSettingsWorkflow {
    private readonly options;
    private readonly pending;
    private readonly busy;
    private readonly consuming;
    constructor(options: HindsightWorkflowOptions);
    private get standalone();
    get standaloneMode(): boolean;
    private isOwner;
    private assertMutableCluster;
    private ownerApprovals;
    private safeCredentialStatus;
    private credentialStatusFromStore;
    getCredentialStatus(input?: {
        readonly url?: unknown;
        readonly branch?: unknown;
    }): Promise<{
        llm: HindsightCredentialView;
        git: HindsightCredentialView;
    }>;
    private clusterReadiness;
    /** Host-verified status only; Ready is never inferred before verification. */
    getStatus(): Promise<HindsightHostStatus>;
    /** Host-side repository validation and verification; URL values are never echoed. */
    verifyRepository(input: {
        readonly url: unknown;
        readonly branch: unknown;
    }): Promise<{
        readonly ok: boolean;
        readonly reason?: string;
    }>;
    private validateSettingsOrThrow;
    private currentSettingsView;
    /** Save standalone local settings without cluster owner ceremony. */
    saveStandaloneSettings(input: {
        readonly settings: unknown;
        readonly expectedRevision?: number;
    }): Promise<{
        readonly settings: HindsightSettingsV1;
        readonly revision: number;
        readonly initialized: boolean;
    }>;
    /** Write a credential directly for standalone local use without cluster ceremony. */
    writeStandaloneCredential(kind: unknown, value: unknown): Promise<{
        readonly kind: 'llm' | 'git';
        readonly status: HindsightCredentialView;
    }>;
    private buildSummary;
    /** Begin an owner-confirmation ceremony after Host-side draft validation. */
    beginOwnerApproval(input: unknown): Promise<HindsightOwnerHandleResponse>;
    private safeOwnerStatus;
    getOwnerStatus(requestId: unknown): Promise<HindsightOwnerStatusResponse>;
    cancelOwner(requestId: unknown): Promise<HindsightOwnerStatusResponse>;
    browserUnavailableOwner(requestId: unknown, message?: string): Promise<HindsightOwnerStatusResponse>;
    /** Consume the single-use owner proof together with the bound operation. */
    consumeOwnerApproval(requestId: unknown, options?: {
        readonly value?: unknown;
        readonly expectedOperation?: 'settings.save' | 'initialize' | 'credential.write';
        readonly expectedCredentialKind?: 'llm' | 'git';
    }): Promise<Record<string, unknown>>;
    runRecovery(action: 'backup-local' | 'check-remote' | 'retry-restore'): Promise<HindsightRecoveryResult>;
}
