import type { Frequency } from './config.js';
import type { LeadershipSnapshot } from './placement.js';
export type OccurrenceState = 'started' | 'completed' | 'failed' | 'blocked' | 'skipped' | 'unknown';
export type OccurrenceScope = 'local' | 'proven';
export interface Binding {
    readonly repoId: string;
    readonly taskId: string;
    readonly title: string;
    readonly workspaceId: string;
    readonly frequency: Frequency;
    readonly timeZone: string;
    readonly anchorAt: string;
    readonly scheduleRevision: string;
    readonly promptHash: string;
    readonly createdAt: string;
    readonly pausedByPlugin?: boolean;
}
export interface Occurrence {
    readonly occurrenceKey: string;
    readonly repoId: string;
    readonly repository: string;
    readonly scheduledAt: string;
    readonly scheduleRevision?: string;
    readonly state: OccurrenceState;
    readonly scope?: OccurrenceScope;
    readonly localEvidence?: true;
    readonly reason?: string;
    readonly cause?: string;
    readonly leadership?: LeadershipSnapshot;
    readonly startedAt?: string;
    readonly finishedAt?: string;
    readonly updatedAt: string;
    readonly sessionId?: string;
    readonly messageId?: string;
    readonly summary?: string;
    readonly links?: readonly string[];
    readonly blocker?: string;
    readonly provenMiss?: boolean;
    readonly confirmedByOwner?: boolean;
    readonly escalationKey?: string;
    readonly processId?: string;
    readonly trigger?: 'manual';
}
export type EscalationStatus = 'pending' | 'published' | 'blocked' | 'dismissed';
export interface EscalationRecord {
    readonly key: string;
    readonly occurrenceKey: string;
    readonly occurrenceAt: string;
    readonly repository: string;
    readonly repoId: string;
    readonly cause: string;
    readonly status: EscalationStatus;
    readonly url: string | null;
    readonly note?: string;
    readonly scheduleRevision?: string;
    readonly confirmedByOwner?: boolean;
    readonly createdAt: string;
    readonly updatedAt: string;
}
export interface JournalState {
    readonly version: 1;
    readonly hostStartedAt?: string;
    readonly hostIntervals?: readonly HostInterval[];
    readonly occurrences: Readonly<Record<string, Occurrence>>;
    readonly escalations: Readonly<Record<string, EscalationRecord>>;
}
/** One Host process availability interval; `stoppedAt` is present only after a clean stop. */
export interface HostInterval {
    readonly id: string;
    readonly startedAt: string;
    readonly stoppedAt?: string;
    readonly lastConfirmedAt?: string;
}
/** Durable intent recorded before creating one owned Schedule task. */
export interface CreationIntent {
    readonly repoId: string;
    readonly title: string;
    readonly taskTitle: string;
    readonly workspaceId: string;
    readonly frequency: Frequency;
    readonly timeZone: string;
    readonly anchorAt: string;
    readonly scheduleRevision: string;
    readonly promptHash: string;
    readonly createdAt: string;
}
export declare function bindingsPath(stateDir: string): string;
export declare function journalPath(stateDir: string): string;
export declare function intentsPath(stateDir: string): string;
export declare function readBindings(stateDir: string): Binding[];
export declare function writeBindings(stateDir: string, bindings: readonly Binding[]): void;
export declare function emptyJournal(): JournalState;
export declare function readJournal(stateDir: string): JournalState;
export declare function writeJournal(stateDir: string, journal: JournalState): void;
export declare function readIntents(stateDir: string): CreationIntent[];
export declare function writeIntents(stateDir: string, intents: readonly CreationIntent[]): void;
/** Incident and occurrence key: logical repository id plus scheduled UTC instant. */
export declare function occurrenceKey(repoId: string, scheduledAt: string | number | Date): string;
/** Manual occurrence key, kept distinct from scheduled occurrences at the same instant. */
export declare function manualOccurrenceKey(repoId: string, deliveredAt: string | number | Date): string;
/** Serialize state mutations for one state directory inside this Host process. */
export declare function withStateLock<T>(key: string, task: () => Promise<T>): Promise<T>;
