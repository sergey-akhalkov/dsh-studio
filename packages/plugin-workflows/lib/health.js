import { mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { CLOSE_PREPARATION_TIMEOUT_MS } from './close-preparation.js';
import { redactText } from './redact.js';
/**
 * Workspace listener health, written beside the journal. The view needs three
 * states that otherwise look like silence: no event yet, a trigger that did not
 * match, and a listener that is down; a read-only journal is a fourth.
 */
/** The periodic journal-writability self-check interval. */
export const SELF_CHECK_MS = 60_000;
/** A heartbeat older than this while a session is running means the listener is down. */
export const HEALTH_STALE_MS = 10 * 60_000;
/** The main event observers plus the per-workspace change source. */
export const REQUIRED_LISTENERS = 5;
/** The health file path for one workspace. */
export function healthPath(root) {
    return join(root, 'health.json');
}
async function defaultProbe(root) {
    try {
        // Probe the journal's actual write destination, not only its parent.
        const events = join(root, 'events');
        await mkdir(events, { recursive: true });
        const probe = join(events, '.health-probe');
        await writeFile(probe, '', 'utf8');
        await unlink(probe);
        return true;
    }
    catch {
        return false;
    }
}
async function writeAtomic(file, text) {
    await mkdir(dirname(file), { recursive: true });
    const temporary = `${file}.${String(process.pid)}.tmp`;
    await writeFile(temporary, text, 'utf8');
    await rename(temporary, file);
}
function boundedError(error) {
    const message = error instanceof Error ? error.message : String(error);
    return redactText(message).slice(0, 300);
}
function boundedWarningText(value) {
    return redactText(String(value)).slice(0, 300);
}
function boundedWarningIdentity(value) {
    return redactText(String(value)).replace(/\s+/gu, ' ').trim().slice(0, 120);
}
function boundedWarningNumber(value, integer = false) {
    if (!Number.isFinite(value))
        return 0;
    const nonNegative = Math.max(0, value);
    return integer ? Math.trunc(nonNegative) : nonNegative;
}
/** Bound and redact the warning fields before they reach disk or the API. */
export function sanitizeCloseWarning(warning) {
    const ticket = warning.blockingTicket;
    const blockingTicket = ticket === undefined || ticket === null
        ? null
        : {
            ticket: boundedWarningNumber(ticket.ticket, true),
            kind: boundedWarningText(ticket.kind),
            ageMs: boundedWarningNumber(ticket.ageMs),
            ...(ticket.identity === undefined
                ? {}
                : { identity: boundedWarningIdentity(ticket.identity) }),
        };
    return {
        session: boundedWarningText(warning.session),
        turn: boundedWarningNumber(warning.turn, true),
        phase: boundedWarningText(warning.phase),
        elapsedMs: boundedWarningNumber(warning.elapsedMs),
        processedChanges: boundedWarningNumber(warning.processedChanges, true),
        totalChanges: boundedWarningNumber(warning.totalChanges, true),
        queueWaitMs: boundedWarningNumber(warning.queueWaitMs),
        timeoutMs: boundedWarningNumber(warning.timeoutMs ?? CLOSE_PREPARATION_TIMEOUT_MS, true),
        blockingTicket,
        reason: boundedWarningText(warning.reason),
    };
}
/**
 * One workspace's health writer. Writes are serialized; a failed write never
 * throws into an event listener, and the self-check never rejects.
 */
export class WorkflowHealth {
    state;
    closeWarnings = new Map();
    path;
    now;
    intervalMs;
    schedule;
    probe;
    write;
    timer;
    chain = Promise.resolve();
    // A dispose during the awaited startup probe must not arm a timer afterwards.
    disposed = false;
    constructor(options) {
        this.path = healthPath(options.root);
        this.now = options.now ?? (() => Date.now());
        this.intervalMs = options.intervalMs ?? SELF_CHECK_MS;
        this.schedule =
            options.schedule ??
                ((callback, intervalMs) => {
                    const handle = setInterval(callback, intervalMs);
                    return { dispose: () => clearInterval(handle) };
                });
        this.probe = options.probe ?? (() => defaultProbe(options.root));
        this.write = options.write ?? writeAtomic;
        this.state = {
            listenerCount: 0,
            journalWritable: true,
            triggerCount: options.triggerCount,
        };
    }
    /** Write the initial state and arm the 60-second self-check. */
    async start() {
        if (this.disposed)
            return;
        await this.selfCheck();
        if (this.disposed)
            return;
        this.timer = this.schedule(() => {
            void this.selfCheck();
        }, this.intervalMs);
    }
    /** Record one observed event and publish the new last-event time. */
    markEvent(at) {
        const last = this.state.lastEventAt;
        this.state = { ...this.state, lastEventAt: last === undefined ? at : Math.max(last, at) };
        void this.persist();
    }
    /** Publish the number of successfully registered listeners. */
    setListenerCount(count) {
        this.state = { ...this.state, listenerCount: count };
        void this.persist();
    }
    /** Record a contained listener failure. */
    recordError(error) {
        this.state = {
            ...this.state,
            lastErrorAt: this.now(),
            lastError: boundedError(error),
        };
        void this.persist();
    }
    /** Publish the current bounded close-preparation warning. */
    setCloseWarning(warning) {
        const sanitized = sanitizeCloseWarning(warning);
        this.closeWarnings.delete(sanitized.session);
        this.closeWarnings.set(sanitized.session, sanitized);
        void this.persist();
    }
    /** The active close-preparation warning for one session, if any. */
    closeWarningFor(session) {
        const warning = this.closeWarnings.get(session);
        return warning === undefined ? undefined : { ...warning };
    }
    /** Clear one session's warning, or every warning when no session is named. */
    clearCloseWarning(session) {
        if (session === undefined) {
            if (this.closeWarnings.size === 0)
                return;
            this.closeWarnings.clear();
        }
        else if (!this.closeWarnings.delete(session)) {
            return;
        }
        void this.persist();
    }
    /** Flip journal writability without throwing. */
    setJournalWritable(writable) {
        this.state = { ...this.state, journalWritable: writable };
        void this.persist();
    }
    /** Probe the journal directory and publish the result. Never rejects. */
    async selfCheck() {
        let writable = false;
        try {
            writable = await this.probe();
        }
        catch {
            writable = false;
        }
        this.state = { ...this.state, journalWritable: writable, lastCheckAt: this.now() };
        await this.persist();
    }
    /** The state the view renders; a missing listener or stale heartbeat is down. */
    stateFor(hasMatchedEvent, sessionRunning) {
        if (this.state.listenerCount < REQUIRED_LISTENERS)
            return 'listener-down';
        if (!this.state.journalWritable)
            return 'journal-readonly';
        if (sessionRunning &&
            this.state.lastCheckAt !== undefined &&
            this.now() - this.state.lastCheckAt > HEALTH_STALE_MS) {
            return 'listener-down';
        }
        return hasMatchedEvent ? 'healthy' : 'waiting';
    }
    /** A copy of the published fields, optionally scoped to one session. */
    snapshot(session) {
        const warnings = session === undefined
            ? [...this.closeWarnings.values()]
            : [
                ...(this.closeWarnings.has(session)
                    ? [this.closeWarnings.get(session)]
                    : []),
            ];
        const newest = warnings.at(-1);
        return {
            ...this.state,
            ...(newest === undefined ? {} : { closeWarning: { ...newest } }),
            ...(session === undefined && warnings.length > 0
                ? { closeWarnings: warnings.map((warning) => ({ ...warning })) }
                : {}),
        };
    }
    /** Await every queued write; tests use this before reading the file. */
    async flush() {
        await this.chain;
    }
    /** Stop the self-check. A pending write still settles. */
    dispose() {
        this.disposed = true;
        this.timer?.dispose();
        this.timer = undefined;
    }
    persist() {
        const text = `${JSON.stringify(this.snapshot())}\n`;
        this.chain = this.chain.then(() => this.write(this.path, text)).catch(() => undefined);
        return this.chain;
    }
}
