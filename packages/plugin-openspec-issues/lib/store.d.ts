import type { BindingIdentity } from './config.js';
import type { Phase } from './workflow-types.js';
export interface BindingState {
    cursor?: string;
    lastScanAt?: string;
    lastFullSweepAt?: string;
    backoffUntil?: string;
    backoffMs?: number;
    lastError?: string;
    identity?: BindingIdentity;
    actor?: string;
}
export interface OutboxRecord {
    id: string;
    kind: 'comment' | 'artifact' | 'pr' | 'label' | 'question';
    state: 'pending' | 'sent' | 'done' | 'unknown' | 'parked';
    marker: string;
    generation?: number;
    phase?: Phase;
    target?: string;
    name?: string;
    mediaType?: string;
    remoteId?: string;
    url?: string;
    payloadDigest?: string;
    publishedAt?: string;
    attempts?: number;
    reason?: string;
}
export interface PhasePr {
    phase: Phase;
    iteration: number;
    number: number;
    url: string;
    headBranch: string;
    targetBranch: string;
    state: 'open' | 'closed' | 'merged';
    mergeCommit?: string;
    mergeConfirmed?: boolean;
}
export interface PendingQuestion {
    id: string;
    phase: Phase;
    generation: number;
    target: string;
    commentId?: string;
    publishedAt: string;
    consumedAnswers: string[];
}
export interface JobRecord {
    id: string;
    requestId: string;
    generation: number;
    phase: Phase;
    promptDigest: string;
    state: 'pending' | 'dispatching' | 'queued' | 'unknown' | 'completed' | 'cancelled';
    cursor?: number;
    prompt?: string;
    createdAt: string;
}
export interface PendingObservation {
    key: string;
    phase: Phase;
    generation: number;
    reason: 'intent' | 'comments' | 'question-answer' | 'phase-start' | 'reconcile';
}
export interface PublicationEvidence {
    jobId: string;
    generation: number;
    phase: Phase;
    summaryDigest?: string;
    prNumber?: number;
}
export interface WorkItemRecord {
    workItemId: string;
    bindingId: string;
    issueNumber: number;
    issueUrl: string;
    sessionId: string;
    sessionConfirmed?: boolean;
    workspaceId: string;
    assignedNodeId?: string;
    assignedWorkspaceId?: string;
    agentPreset: string;
    phase?: Phase;
    state: 'idle' | 'working' | 'waiting-owner' | 'review' | 'done' | 'attention';
    generation: number;
    planIteration: number;
    changeName?: string;
    intent?: Phase;
    managedLabels?: string[];
    processedRevisions: Record<string, string>;
    consumedAnswers: string[];
    prs: PhasePr[];
    outbox: OutboxRecord[];
    pendingQuestion?: PendingQuestion;
    answeredQuestionIds?: string[];
    reviewed?: boolean;
    publicationEvidence?: PublicationEvidence;
    job?: JobRecord;
    pending?: PendingObservation;
    lastCompletedJob?: string;
    attentionReason?: string;
    sessionHistory?: string[];
}
export interface PersistedState {
    version: 1;
    bindings: Record<string, BindingState>;
    items: Record<string, WorkItemRecord>;
}
export declare function emptyState(): PersistedState;
export interface StoreHooks {
    renameSync?: (from: string, to: string) => void;
    writeFileSync?: (file: string, text: string) => void;
    now?: () => string;
}
export declare class StateStore {
    #private;
    constructor(file: string, hooks?: StoreHooks);
    get file(): string;
    read(): PersistedState;
    update<T>(mutate: (state: PersistedState) => T): T;
    withItemLock<T>(itemKey: string, run: () => Promise<T> | T): Promise<T>;
}
