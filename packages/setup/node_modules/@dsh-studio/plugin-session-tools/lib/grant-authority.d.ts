import { type AttachAutomationGrantRequest, type AutomationPolicyView, type CompleteSpawnRequest, type GrantView, type OwnerAutomationPolicyRequest, type OwnerGrantRequest, type ReserveSpawnRequest, type RootSessionOperation, type SpawnLineageRecord, type SpawnOutcome, type SpawnReservationResult } from './types.js';
export interface SessionSpawnAuthorityOptions {
    readonly statePath?: string;
    readonly now?: () => number;
    readonly profileId?: string;
    readonly instanceId?: string;
}
export declare class SessionSpawnAuthority {
    private readonly now;
    private readonly statePath?;
    private readonly profileId;
    private readonly instanceId;
    private readonly grants;
    private readonly requests;
    private readonly lineages;
    private readonly policies;
    private policyStoreError?;
    private guardActive;
    constructor(options?: SessionSpawnAuthorityOptions);
    private assertPolicyStore;
    private persistPolicies;
    private loadPolicies;
    private normalizedGrant;
    private activeGrant;
    private revokeGrantsForTask;
    private revokeAllAutomationGrants;
    private reservedCount;
    private viewOf;
    grant(input: OwnerGrantRequest): GrantView;
    revoke(sessionId: string): boolean;
    getGrant(sessionId: string): GrantView | undefined;
    listGrants(): readonly GrantView[];
    lineageOf(sessionId: string): SpawnLineageRecord | undefined;
    lineageChildren(sessionId: string): readonly SpawnLineageRecord[];
    private isDescendantOf;
    authorizeSessionOperation(callerSessionId: string, operation: Exclude<RootSessionOperation, 'spawn'>, targetSessionId: string): GrantView;
    reserveSpawn(input: ReserveSpawnRequest): SpawnReservationResult;
    completeSpawn(requestId: string, completion: CompleteSpawnRequest): SpawnOutcome;
    setGuardActive(active: boolean): void;
    isGuardActive(): boolean;
    setPolicy(input: OwnerAutomationPolicyRequest): AutomationPolicyView;
    approvePolicy(taskId: string): AutomationPolicyView;
    suspendPolicy(taskId: string, reason?: string): AutomationPolicyView;
    clearPolicy(taskId: string): boolean;
    getPolicy(taskId: string): AutomationPolicyView | undefined;
    listPolicies(): readonly AutomationPolicyView[];
    attachAutomationGrant(request: AttachAutomationGrantRequest): GrantView | undefined;
    dispose(): void;
}
