export declare const ROOT_SESSION_OPERATIONS: readonly ['spawn', 'prompt', 'wait', 'stop'];
export type RootSessionOperation = (typeof ROOT_SESSION_OPERATIONS)[number];
export declare const MAX_DELEGATION_DEPTH = 8;
export declare const OWNER_CONSENT_QUESTION_ID = "root-session-spawn-consent";
export declare const OWNER_CONSENT_APPROVE_LABEL = "Allow access";
export declare const OWNER_CONSENT_REJECT_LABEL = "Deny";
export declare const OWNER_ACCESS_PATH = "/api/plugins/dsh-studio-session-tools/owner-access";
export declare const OWNER_ACCESS_REVOKE_PATH = "/api/plugins/dsh-studio-session-tools/owner-access/revoke";
export declare const OWNER_CONSENT_CAMPAIGN = "owner-consent";
export declare const OWNER_CONSENT_TTL_MS: number;
export declare const OWNER_CONSENT_MAX_ACTIVE_CHILDREN = 2;
export declare const OWNER_CONSENT_MAX_TOTAL_SPAWNS = 3;
export declare const OWNER_CONSENT_MAX_SPAWNS_PER_MINUTE = 3;
export interface OwnerAccessSpawnedSession {
    readonly sessionId: string;
    readonly nodeId: string;
    readonly workspaceId: string;
    readonly createdAt: number;
}
export interface OwnerAccessView {
    readonly sessionId: string;
    readonly expiresAt: number;
    readonly remainingMs: number;
    readonly totalSpawns: number;
    readonly reservedSpawns: number;
    readonly maxTotalSpawns: number;
    readonly maxActiveChildren: number;
    readonly allowedNodeIds: readonly string[];
    readonly allowedWorkspaceIds: readonly string[];
    readonly remainingDepth: number;
    readonly nodeLabel?: string;
    readonly workspaceTitle?: string;
    readonly spawnedSessions: readonly OwnerAccessSpawnedSession[];
}
export interface OwnerAccessResponse {
    readonly ok: true;
    readonly grant: OwnerAccessView | null;
}
export interface OwnerAccessRevokeResponse {
    readonly ok: true;
    readonly revoked: boolean;
}
export interface SpawnLimits {
    readonly operations: readonly RootSessionOperation[];
    readonly allowedNodeIds: readonly string[];
    readonly allowedWorkspaceIds: readonly string[];
    readonly maxActiveChildren: number;
    readonly maxTotalSpawns: number;
    readonly maxSpawnsPerMinute: number;
    readonly remainingDepth: number;
    readonly expiresAt: number;
}
export interface ChildSpawnPolicy extends SpawnLimits {
    readonly childPolicy?: ChildSpawnPolicy;
}
export interface OwnerGrantRequest extends SpawnLimits {
    readonly sessionId: string;
    readonly profileId?: string;
    readonly instanceId?: string;
    readonly campaign?: string;
    readonly foreignSessionIds?: readonly string[];
    readonly childPolicy?: ChildSpawnPolicy;
}
export interface GrantView extends SpawnLimits {
    readonly sessionId: string;
    readonly profileId: string;
    readonly instanceId: string;
    readonly campaign?: string;
    readonly taskId?: string;
    readonly foreignSessionIds: readonly string[];
    readonly childPolicy?: ChildSpawnPolicy;
    readonly source: 'owner' | 'automation' | 'child';
    readonly occurrenceKey?: string;
    readonly parentSessionId?: string;
    readonly revoked: boolean;
    readonly totalSpawns: number;
    readonly reservedSpawns: number;
    readonly createdAt: number;
}
export type ScheduleTargetPin = {
    readonly kind: 'new';
    readonly workspaceId: string;
    readonly agentPreset?: string;
} | {
    readonly kind: 'new_once';
    readonly workspaceId: string;
    readonly agentPreset?: string;
    readonly sessionId: string;
};
export interface OwnerAutomationPolicyRequest extends SpawnLimits {
    readonly taskId: string;
    readonly targetPin: ScheduleTargetPin;
    readonly grantTtlMs: number;
    readonly childPolicy?: ChildSpawnPolicy;
}
export interface AutomationPolicyView extends SpawnLimits {
    readonly taskId: string;
    readonly targetPin: ScheduleTargetPin;
    readonly grantTtlMs: number;
    readonly childPolicy?: ChildSpawnPolicy;
    readonly suspended: boolean;
    readonly suspendedReason?: string;
    readonly approvedAt: number;
    readonly createdAt: number;
}
export interface SpawnRecordFingerprint {
    readonly callerSessionId: string;
    readonly nodeId: string;
    readonly workspaceId: string;
    readonly agentPreset?: string;
}
export interface ReserveSpawnRequest extends SpawnRecordFingerprint {
    readonly requestId: string;
    readonly activeChildren: number;
}
export interface SpawnLineageRecord {
    readonly sessionId: string;
    readonly parentSessionId: string;
    readonly nodeId: string;
    readonly workspaceId: string;
    readonly campaign?: string;
    readonly taskId?: string;
    readonly requestId: string;
    readonly createdAt: number;
}
export interface SpawnOutcome {
    readonly requestId: string;
    readonly sessionId: string;
    readonly outcome: 'accepted' | 'refused' | 'unknown';
    readonly code?: string;
    readonly message?: string;
    readonly agentPreset?: string;
    readonly lineage?: SpawnLineageRecord;
    readonly childCanSpawn?: boolean;
}
export interface SpawnReservation {
    readonly requestId: string;
    readonly callerSessionId: string;
    readonly sessionId: string;
    readonly nodeId: string;
    readonly workspaceId: string;
    readonly agentPreset?: string;
    readonly activeChildren: number;
}
export type SpawnReservationResult = {
    readonly kind: 'replay';
    readonly outcome: SpawnOutcome;
} | {
    readonly kind: 'reserved';
    readonly reservation: SpawnReservation;
};
export interface CompleteSpawnRequest {
    readonly outcome: 'accepted' | 'refused' | 'unknown';
    readonly sessionId?: string;
    readonly agentPreset?: string;
    readonly code?: string;
    readonly message?: string;
}
export interface AttachAutomationGrantRequest {
    readonly taskId: string;
    readonly sessionId: string;
    readonly occurrenceKey: string;
}
export type RemoteSessionTarget = {
    readonly nodeId: string;
    readonly label?: string;
    readonly reachable: boolean;
    readonly workspaces: readonly {
        readonly id: string;
        readonly title?: string;
        readonly path?: string;
    }[];
    readonly error?: {
        readonly code: string;
        readonly message: string;
    };
};
export interface RemoteRootSessionTransport {
    listTargets(): Promise<readonly RemoteSessionTarget[]>;
    spawn(request: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>>;
    prompt(request: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>>;
    wait(request: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>>;
    stop(request: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>>;
}
export interface PromptOutcome {
    readonly requestId: string;
    readonly sessionId: string;
    readonly outcome: 'accepted' | 'refused' | 'unknown';
    readonly code?: string;
    readonly message?: string;
    readonly cursorBeforePrompt: number;
}
export interface WaitResult {
    readonly requestId?: string;
    readonly sessionId: string;
    readonly reason: 'completed' | 'queued' | 'input-required' | 'timeout';
    readonly state: {
        readonly active: boolean;
        readonly running: boolean;
        readonly cursor: number;
        readonly queuedPrompt: boolean;
        readonly pendingInput: readonly ('approval' | 'question' | 'other')[];
    };
    readonly answer: string;
    readonly events: readonly unknown[];
    readonly cursor: number;
    readonly truncated: boolean;
}
export interface StopOutcome {
    readonly requestId?: string;
    readonly sessionId: string;
    readonly outcome: 'accepted' | 'refused' | 'unknown';
    readonly code?: string;
    readonly message?: string;
}
export interface RootSessionToolsService {
    list(callerSessionId: string, input?: {
        readonly nodeId?: string;
    }): Promise<unknown>;
    spawn(callerSessionId: string, input: {
        readonly nodeId?: string;
        readonly workspaceId: string;
        readonly agentPreset?: string;
        readonly requestId?: string;
    }, signal?: AbortSignal): Promise<SpawnOutcome>;
    prompt(callerSessionId: string, input: {
        readonly nodeId?: string;
        readonly sessionId: string;
        readonly text: string;
        readonly requestId?: string;
    }, signal?: AbortSignal): Promise<PromptOutcome>;
    wait(callerSessionId: string, input: {
        readonly nodeId?: string;
        readonly sessionId: string;
        readonly promptRequestId: string;
        readonly afterSeq?: number;
        readonly timeoutMs?: number;
        readonly maxMessages?: number;
        readonly limit?: number;
    }, signal?: AbortSignal): Promise<WaitResult>;
    stop(callerSessionId: string, input: {
        readonly nodeId?: string;
        readonly sessionId: string;
        readonly requestId?: string;
    }, signal?: AbortSignal): Promise<StopOutcome>;
}
