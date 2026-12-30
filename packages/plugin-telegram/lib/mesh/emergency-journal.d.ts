import { type HubCommand, type HubState } from './protocol.js';
export type EmergencyJournalErrorCode = 'durable-state-unavailable' | 'durable-write-failed' | 'invalid-journal';
export declare class EmergencyJournalError extends Error {
    readonly code: EmergencyJournalErrorCode;
    constructor(code: EmergencyJournalErrorCode, message: string, options?: {
        cause?: unknown;
    });
}
export interface EmergencyJournalFs {
    exists(path: string): boolean;
    readFile(path: string): string;
    writeFile(path: string, data: string): void;
    rename(source: string, target: string): void;
}
export interface EmergencyJournalCommand {
    readonly id: string;
    readonly seq: number;
    readonly recordedAt: number;
    /** `forwarded` is a durable copy on another owner; only `confirmed` is Raft-applied. */
    readonly status: 'staged' | 'forwarded' | 'confirmed';
    readonly forwardedTo?: string;
    /** Origin reconciliation batch for a command copied from another journal. */
    readonly reconciliationId?: string;
    readonly command: HubCommand;
}
export interface EmergencyJournalDocument {
    readonly schema: 1;
    readonly nodeId: string;
    readonly nextSeq: number;
    /** Stable Raft reconciliation batch identity kept across retries and restarts. */
    readonly reconciliationId?: string;
    readonly confirmedOffset: number;
    readonly state: HubState;
    readonly updates: HubState['pendingUpdates'];
    readonly events: HubState['pendingEvents'];
    readonly outbox: HubState['outbox'];
    readonly completedOutboxIds: HubState['completedOutboxIds'];
    readonly topics: HubState['topics'];
    readonly supersededTopics: HubState['supersededTopics'];
    readonly interactions: HubState['interactions'];
    readonly actions: HubState['actions'];
    readonly drafts: HubState['drafts'];
    readonly attention: HubState['attention'];
    readonly commands: readonly EmergencyJournalCommand[];
}
export interface EmergencyJournalOptions {
    readonly stateDir: string;
    readonly nodeId: string;
    readonly filename?: string;
    readonly now?: () => number;
    readonly fs?: EmergencyJournalFs;
    readonly topicPriority?: (nodeId: string) => number;
}
export interface EmergencyJournalStatus {
    readonly nodeId: string;
    readonly path: string;
    readonly healthy: boolean;
    readonly loadError?: string;
    readonly lastWriteError?: string;
    readonly writeFailures: number;
    readonly pendingCommands: number;
    readonly totalCommands: number;
    readonly confirmedOffset: number;
}
export interface EmergencyJournalSnapshot extends EmergencyJournalStatus {
    readonly state: HubState;
    readonly commands: readonly EmergencyJournalCommand[];
}
export declare function compareJournalCommands(left: EmergencyJournalCommand, right: EmergencyJournalCommand): number;
export declare function emergencyJournalPath(stateDir: string, nodeId: string): string;
/** Atomic local command journal with a deterministic reducer overlay over Raft state. */
export declare class EmergencyJournal {
    readonly nodeId: string;
    readonly path: string;
    private readonly now;
    private readonly fs;
    private topicPriority;
    private records;
    private nextSeq;
    private revision;
    private cachedBase;
    private cachedRevision;
    private cachedState;
    private healthy;
    private loadError;
    private lastWriteError;
    private writeFailures;
    private tempCounter;
    private materialized;
    private activeReconciliationId;
    constructor(options: EmergencyJournalOptions);
    private load;
    setTopicPriority(priority: (nodeId: string) => number): void;
    get isHealthy(): boolean;
    get pendingCount(): number;
    get totalCount(): number;
    get reconciliationId(): string | undefined;
    /** Persists one recovery identity before any candidate is committed to Raft. */
    ensureReconciliationId(baseState: HubState): string;
    /** Adopts an unfinished recovery identity received with a transferred journal. */
    adoptReconciliationId(reconciliationId: string | undefined, baseState: HubState): boolean;
    /** Clears the recovery identity only after the whole accumulated reconciliation is done. */
    completeReconciliation(baseState: HubState): boolean;
    pendingCommands(): readonly EmergencyJournalCommand[];
    allCommands(): readonly EmergencyJournalCommand[];
    private enrich;
    stateFor(baseState: HubState): HubState;
    private atomicPersist;
    /** Stages one command only after its overlay state is durable. */
    stage(command: HubCommand, baseState: HubState, options?: {
        readonly id?: string;
        readonly seq?: number;
        readonly recordedAt?: number;
        readonly reconciliationId?: string;
    }): EmergencyJournalCommand;
    /** Adds remote journal records without overwriting local staged commands. */
    merge(incoming: readonly EmergencyJournalCommand[], baseState: HubState, reconciliationId?: string): number;
    markConfirmed(ids: readonly string[], baseState: HubState): number;
    /** Records that another owner durably accepted this branch without re-confirming it in Raft. */
    markForwarded(ids: readonly string[], ownerNodeId: string, baseState: HubState): number;
    private materialize;
    snapshot(baseState?: HubState): EmergencyJournalSnapshot;
    status(state?: HubState): EmergencyJournalStatus;
}
/** Hub state view combining locally applied Raft state with staged journal commands. */
export declare class OverlayHubStateMachine {
    private readonly journal;
    private readonly baseState;
    constructor(journal: EmergencyJournal, baseState: () => HubState);
    get state(): HubState;
}
