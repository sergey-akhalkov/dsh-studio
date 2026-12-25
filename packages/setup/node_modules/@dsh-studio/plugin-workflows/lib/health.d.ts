/**
 * Workspace listener health, written beside the journal. The view needs three
 * states that otherwise look like silence: no event yet, a trigger that did not
 * match, and a listener that is down; a read-only journal is a fourth.
 */
/** The periodic journal-writability self-check interval. */
export declare const SELF_CHECK_MS = 60000;
/** A heartbeat older than this while a session is running means the listener is down. */
export declare const HEALTH_STALE_MS: number;
/** The main event observers plus the per-workspace change source. */
export declare const REQUIRED_LISTENERS = 5;
/** The oldest incomplete significant record ticket holding a pending close. */
export interface CloseBlockingTicket {
    readonly ticket: number;
    readonly kind: string;
    readonly ageMs: number;
    readonly identity?: string;
}
/** The bounded close-preparation warning for one session's unresolved close. */
export interface ClosePreparationWarning {
    readonly session: string;
    readonly turn: number;
    readonly phase: string;
    readonly elapsedMs: number;
    readonly processedChanges: number;
    readonly totalChanges: number;
    readonly queueWaitMs: number;
    readonly timeoutMs: number;
    readonly blockingTicket?: CloseBlockingTicket | null;
    readonly reason: string;
}
/** The bounded health file shape. */
export interface HealthFile {
    readonly listenerCount: number;
    readonly lastEventAt?: number;
    readonly lastCheckAt?: number;
    readonly journalWritable: boolean;
    readonly triggerCount: number;
    readonly lastErrorAt?: number;
    readonly lastError?: string;
    /** The newest active warning, kept for health-file readers. */
    readonly closeWarning?: ClosePreparationWarning;
    /** Every active session's warning; absent when none is active. */
    readonly closeWarnings?: readonly ClosePreparationWarning[];
}
export type HealthState = 'listener-down' | 'journal-readonly' | 'waiting' | 'healthy';
/** Everything one workspace's health writer needs. */
export interface HealthOptions {
    /** The workspace's `.dsh/workflows` directory. */
    readonly root: string;
    readonly triggerCount: number;
    readonly now?: () => number;
    readonly intervalMs?: number;
    readonly schedule?: (callback: () => void, intervalMs: number) => {
        dispose(): void;
    };
    /** Test seam: prove the journal directory is writable. */
    readonly probe?: () => Promise<boolean>;
    /** Test seam: publish the health text. */
    readonly write?: (file: string, text: string) => Promise<void>;
}
/** The health file path for one workspace. */
export declare function healthPath(root: string): string;
/** Bound and redact the warning fields before they reach disk or the API. */
export declare function sanitizeCloseWarning(warning: ClosePreparationWarning): ClosePreparationWarning;
/**
 * One workspace's health writer. Writes are serialized; a failed write never
 * throws into an event listener, and the self-check never rejects.
 */
export declare class WorkflowHealth {
    private state;
    private readonly closeWarnings;
    private readonly path;
    private readonly now;
    private readonly intervalMs;
    private readonly schedule;
    private readonly probe;
    private readonly write;
    private timer;
    private chain;
    private disposed;
    constructor(options: HealthOptions);
    /** Write the initial state and arm the 60-second self-check. */
    start(): Promise<void>;
    /** Record one observed event and publish the new last-event time. */
    markEvent(at: number): void;
    /** Publish the number of successfully registered listeners. */
    setListenerCount(count: number): void;
    /** Record a contained listener failure. */
    recordError(error: unknown): void;
    /** Publish the current bounded close-preparation warning. */
    setCloseWarning(warning: ClosePreparationWarning): void;
    /** The active close-preparation warning for one session, if any. */
    closeWarningFor(session: string): ClosePreparationWarning | undefined;
    /** Clear one session's warning, or every warning when no session is named. */
    clearCloseWarning(session?: string): void;
    /** Flip journal writability without throwing. */
    setJournalWritable(writable: boolean): void;
    /** Probe the journal directory and publish the result. Never rejects. */
    selfCheck(): Promise<void>;
    /** The state the view renders; a missing listener or stale heartbeat is down. */
    stateFor(hasMatchedEvent: boolean, sessionRunning: boolean): HealthState;
    /** A copy of the published fields, optionally scoped to one session. */
    snapshot(session?: string): HealthFile;
    /** Await every queued write; tests use this before reading the file. */
    flush(): Promise<void>;
    /** Stop the self-check. A pending write still settles. */
    dispose(): void;
    private persist;
}
