/**
 * Job-neutral observation-window and publication-decision vocabulary shared by
 * independent discovery jobs. Job modules supply their own job id, label,
 * record directory, policy, and rejection recording without duplicating the
 * occurrence grid or frozen-intent rules.
 */
export declare const PUBLICATION_WINDOW_LABELS: readonly ["current", "previous", "recent", "historical"];
export type PublicationWindowLabel = (typeof PUBLICATION_WINDOW_LABELS)[number];
export declare const PUBLICATION_DAY_MS: number;
export interface PublicationWindowBounds {
    readonly from: number;
    readonly to: number;
}
export interface PublicationRecurrence {
    readonly first: number;
    readonly intervalMs: number;
}
export type PublicationTerminalOutcome = 'published' | 'quiet' | 'withheld';
export type PublicationWindowState = 'claimed' | 'pending' | PublicationTerminalOutcome;
export type PublicationIntentKind = 'create' | 'comment' | 'reopen';
export interface PublicationOwner {
    readonly runId: string;
    readonly attempt: string;
    readonly sessionId?: string;
}
export interface PublicationWindowBase {
    readonly instant: number;
    readonly state: PublicationWindowState;
    readonly outcome?: PublicationTerminalOutcome | 'pending';
    readonly report?: string;
    readonly owner?: PublicationOwner;
    readonly leaseExpiresAt?: number;
    readonly frozenAt?: string;
    readonly updatedAt?: string;
    readonly rejection?: string;
    readonly researchSessions?: readonly string[];
    readonly schedule?: PublicationRecurrence;
}
export interface FrozenSelectionBase {
    readonly window: {
        readonly instant: number;
        readonly from: number;
        readonly to: number;
        readonly label: PublicationWindowLabel;
    };
    readonly mode: string;
    readonly type: string;
    readonly candidateId: string;
    readonly title: string;
    readonly fingerprint: string;
    readonly occurrence: string;
    readonly runId: string;
    readonly intent: PublicationIntentKind;
    readonly bodyDigest: string;
    readonly metadataDigest: string;
    readonly body: string;
    readonly labels: readonly string[];
}
/** The filesystem-safe UTC key of one scheduled instant (`20261214T040000Z`). */
export declare function publicationWindowKey(instant: number): string;
/** The half-open fixed bounds for one selector anchored to a UTC instant. */
export declare function publicationWindowBounds(instant: number, label: PublicationWindowLabel): PublicationWindowBounds;
export type PublicationWindowDerivationStatus = 'first' | 'resume' | 'next' | 'replay' | 'ambiguous' | 'not-due';
export interface PublicationWindowDerivation<TRecord extends PublicationWindowBase> {
    readonly status: PublicationWindowDerivationStatus;
    readonly instant: number;
    readonly record?: TRecord;
    readonly remedy?: string;
}
/** Parse one registry rrule into its first instant and supported DAILY step. */
export declare function publicationRecurrenceOf(rrule: string): PublicationRecurrence | undefined;
export declare function isTerminalPublicationState(state: PublicationWindowState): boolean;
/**
 * Resolve the scheduled occurrence in the shared deterministic order: resume
 * an unfinished record, then replay a terminal occurrence, then the first or
 * next recurrence; several missed recurrence periods are ambiguous.
 */
export declare function derivePublicationWindow<TRecord extends PublicationWindowBase>(input: {
    readonly runStart: number;
    readonly recurrence: PublicationRecurrence;
    readonly records: readonly TRecord[];
    readonly jobName: string;
}): PublicationWindowDerivation<TRecord>;
