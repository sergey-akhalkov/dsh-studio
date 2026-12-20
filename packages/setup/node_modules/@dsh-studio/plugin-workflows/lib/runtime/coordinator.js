import { join } from 'node:path';
import { PRIORITY, RUNTIME_CONTRACT_VERSION, } from './contracts.js';
import { EventIntake, eventArea } from './event-intake.js';
import { RuntimeJournal } from './journal.js';
import { LeaseManager } from './leases.js';
import { ProjectionStore, } from './projections.js';
import { RuntimeScheduler } from './scheduler.js';
/**
 * Runtime coordinator: the host submits compact events synchronously and never awaits this class's I/O.
 * Heavy work is bounded by RuntimeScheduler; durable acknowledgement comes only from RuntimeJournal.
 */
export class RuntimeCoordinator {
    workspaceId;
    intake;
    projections;
    scheduler;
    journal;
    leases;
    areaDir;
    startPromise;
    disposed = false;
    drainChain = Promise.resolve();
    drainTail = Promise.resolve();
    drainScheduled = false;
    retryTimer;
    retryAttempt = 0;
    persistedEvents = 0;
    failedEvents = 0;
    unresolvedEvents = new Set();
    applyQueues = new Map();
    applyQueued = new Set();
    appliedEvents = new Set();
    applyActive = new Set();
    retryBlocked = new Set();
    applyJobSequence = 0;
    onEvent;
    startedAt;
    constructor(options) {
        this.workspaceId = options.workspaceId;
        this.areaDir = options.areaDir;
        this.onEvent = typeof options.onEvent === 'function' ? options.onEvent : undefined;
        this.startedAt = options.scheduler?.now?.() ?? options.intake?.now?.() ?? Date.now();
        this.projections = new ProjectionStore(options.projections);
        this.scheduler = new RuntimeScheduler(options.scheduler);
        this.journal = new RuntimeJournal(options.areaDir, options.hmacKey);
        this.intake = new EventIntake({
            producerId: options.intake?.producerId ?? options.ownerId,
            producerEpoch: options.intake?.producerEpoch ?? 1,
            ...(options.intake?.maxItems === undefined ? {} : { maxItems: options.intake.maxItems }),
            ...(options.intake?.maxBytes === undefined ? {} : { maxBytes: options.intake.maxBytes }),
            ...(options.intake?.now === undefined ? {} : { now: options.intake.now }),
            onOverflow: (rejection) => {
                const workspace = this.projections
                    .snapshot()
                    .workspaces.find((entry) => entry.workspaceId === this.workspaceId);
                for (const decision of workspace?.decisions ?? []) {
                    this.projections.invalidateScope(this.workspaceId, decision.scopeId);
                }
                this.projections.poisonEvent(this.workspaceId, rejection.eventId ?? rejection.reason);
                this.failedEvents += 1;
            },
        });
        this.leases = new LeaseManager(join(options.areaDir, 'leases'), options.ownerId, options.lease);
    }
    start() {
        if (this.startPromise !== undefined)
            return this.startPromise;
        this.startPromise = (async () => {
            await this.journal.open();
            const checkpoint = await this.journal.loadCheckpoint();
            if (checkpoint !== undefined) {
                for (const eventId of this.unresolvedEvents) {
                    this.projections.poisonEvent(this.workspaceId, eventId);
                }
            }
            await this.reconcilePersisted();
        })();
        return this.startPromise;
    }
    /** Reconcile durable journal records that are not settled yet, in order per producer/area. */
    async reconcilePersisted() {
        try {
            const records = await this.journal.records();
            const watermarks = this.journal.watermarks();
            const keys = new Set();
            for (const record of records) {
                const event = record.event;
                const area = eventArea(event);
                if (event.sequence <= (watermarks[area]?.settledSequence ?? 0))
                    continue;
                const key = this.enqueueApply({ event, area, queuedAt: record.persistedAt }, false);
                keys.add(key);
            }
            for (const key of keys)
                this.requestApply(key);
            await this.scheduler.drain();
        }
        catch {
            // Corrupt journal requires explicit reconciliation; fail closed for protected operations.
            this.projections.poisonEvent(this.workspaceId, 'journal-unresolved');
        }
    }
    submit(input) {
        if (this.disposed) {
            return {
                ok: false,
                reason: 'invalid_event',
                retryable: true,
                invalidatedMandatory: false,
                message: 'runtime is disposed',
            };
        }
        const result = this.intake.submit(input);
        if (result.ok)
            this.scheduleDrain();
        return result;
    }
    /** Queue arbitrary background work; the caller never awaits it from a handler. */
    enqueue(job) {
        return this.scheduler.submit(job);
    }
    /** Nonblocking persistence kick; background failures stay durable/retryable in the intake. */
    scheduleDrain() {
        if (this.drainScheduled || this.disposed)
            return;
        this.drainScheduled = true;
        this.drainChain = this.drainChain
            .then(async () => {
            this.drainScheduled = false;
            await this.drainIntake();
        })
            .catch(() => {
            this.drainScheduled = false;
            this.failedEvents += 1;
            this.scheduleRetry();
        });
    }
    /** Retry failed persistence independently of future handler activity. */
    scheduleRetry() {
        if (this.disposed || this.retryTimer !== undefined)
            return;
        const delay = Math.min(30_000, 100 * 2 ** Math.min(this.retryAttempt, 8));
        this.retryAttempt += 1;
        this.retryTimer = setTimeout(() => {
            this.retryTimer = undefined;
            if (this.disposed)
                return;
            this.retryBlocked.clear();
            for (const key of this.applyQueues.keys())
                this.requestApply(key);
            this.scheduleDrain();
        }, delay);
        this.retryTimer.unref?.();
    }
    /** Persist queued events in order, then apply/emit deltas. Safe to call in tests. */
    async drainIntake() {
        if (this.disposed)
            return 0;
        await this.start();
        return this.serializeDrain(async () => {
            if (this.disposed)
                return 0;
            let count = 0;
            for (const entry of this.intake.pendingForPersistence()) {
                const event = entry.event;
                let appended;
                try {
                    appended = await this.journal.append(event);
                }
                catch {
                    this.failedEvents += 1;
                    this.unresolvedEvents.add(event.eventId);
                    this.projections.poisonEvent(this.workspaceId, event.eventId);
                    this.scheduleRetry();
                    // Later events must not be accepted past an unpersisted earlier event.
                    break;
                }
                if (appended.status === 'gap') {
                    this.failedEvents += 1;
                    this.unresolvedEvents.add(event.eventId);
                    this.projections.poisonEvent(this.workspaceId, event.eventId);
                    this.scheduleRetry();
                    break;
                }
                this.retryAttempt = 0;
                this.unresolvedEvents.delete(event.eventId);
                this.projections.resolvePoisonEvent(this.workspaceId, event.eventId);
                this.intake.markPersisted(entry.area, event.sequence);
                this.persistedEvents += 1;
                count += 1;
                const key = this.enqueueApply({ event, area: entry.area, queuedAt: entry.receivedAt }, false);
                try {
                    await this.ensurePersistedMarks(entry.area, event.sequence);
                }
                catch {
                    this.failedEvents += 1;
                    this.unresolvedEvents.add(event.eventId);
                    this.projections.poisonEvent(this.workspaceId, event.eventId);
                    this.retryBlocked.add(key);
                    this.scheduleRetry();
                    continue;
                }
                this.requestApply(key);
            }
            await this.scheduler.drain();
            return count;
        });
    }
    serializeDrain(work) {
        const result = this.drainTail.then(work);
        this.drainTail = result.then(() => undefined, () => undefined);
        return result;
    }
    enqueueApply(entry, request) {
        const key = `${entry.event.producerId}\u0000${entry.area}`;
        if (!this.applyQueued.has(entry.event.eventId)) {
            let queue = this.applyQueues.get(key);
            if (queue === undefined) {
                queue = [];
                this.applyQueues.set(key, queue);
            }
            queue.push(entry);
            this.applyQueued.add(entry.event.eventId);
        }
        if (request)
            this.requestApply(key);
        return key;
    }
    requestApply(key) {
        if (this.disposed || this.applyActive.has(key) || this.retryBlocked.has(key))
            return;
        const queue = this.applyQueues.get(key);
        if (queue === undefined || queue.length === 0)
            return;
        this.applyActive.add(key);
        const submitted = this.scheduler.submit({
            id: `apply:${++this.applyJobSequence}`,
            priority: PRIORITY.gateOrCancel,
            workspaceId: this.workspaceId,
            heavy: false,
            run: async () => {
                await this.drainApplyQueue(key);
            },
        });
        if (!submitted.ok) {
            this.applyActive.delete(key);
            const head = queue[0];
            if (head !== undefined) {
                this.failedEvents += 1;
                this.unresolvedEvents.add(head.event.eventId);
                this.projections.poisonEvent(this.workspaceId, head.event.eventId);
                this.retryBlocked.add(key);
                this.scheduleRetry();
            }
            return;
        }
        void submitted.promise.catch(() => {
            this.applyActive.delete(key);
            this.retryBlocked.add(key);
            this.scheduleRetry();
        });
    }
    async drainApplyQueue(key) {
        try {
            while (!this.disposed) {
                const queue = this.applyQueues.get(key);
                const entry = queue?.[0];
                if (queue === undefined || entry === undefined) {
                    this.applyQueues.delete(key);
                    return;
                }
                const ok = await this.applyPersisted(key, entry);
                if (!ok)
                    return;
                queue.shift();
                this.applyQueued.delete(entry.event.eventId);
                if (queue.length === 0)
                    this.applyQueues.delete(key);
            }
        }
        finally {
            this.applyActive.delete(key);
        }
    }
    async ensurePersistedMarks(area, sequence) {
        const marks = this.journal.watermarks()[area];
        if ((marks?.observedSequence ?? 0) < sequence) {
            await this.journal.advanceWatermark(area, 'observed', sequence);
        }
        if ((marks?.persistedSequence ?? 0) < sequence) {
            await this.journal.advanceWatermark(area, 'persisted', sequence);
        }
    }
    async applyPersisted(key, entry) {
        const { event, area, queuedAt } = entry;
        try {
            await this.ensurePersistedMarks(area, event.sequence);
            if (!this.appliedEvents.has(event.eventId)) {
                if (this.onEvent === undefined) {
                    throw new Error('runtime coordinator has no event reducer');
                }
                await this.onEvent(event, queuedAt);
                await this.journal.advanceWatermark(area, 'applied', event.sequence);
                this.intake.markApplied(area, event.sequence);
                this.appliedEvents.add(event.eventId);
            }
            const applied = this.journal.watermarks()[area];
            if (event.sequence > (applied?.settledSequence ?? 0)) {
                await this.journal.advanceWatermark(area, 'settled', event.sequence);
                this.intake.markSettled(area, event.sequence);
            }
            this.unresolvedEvents.delete(event.eventId);
            this.projections.resolvePoisonEvent(this.workspaceId, event.eventId);
            this.retryBlocked.delete(key);
            this.retryAttempt = 0;
            return true;
        }
        catch {
            this.failedEvents += 1;
            this.unresolvedEvents.add(event.eventId);
            this.projections.poisonEvent(this.workspaceId, event.eventId);
            this.retryBlocked.add(key);
            this.scheduleRetry();
            return false;
        }
    }
    publishDelta(delta) {
        return this.projections.applyDelta(delta);
    }
    async acquireLease(expectedEpoch) {
        return this.leases.acquire(expectedEpoch);
    }
    async renewLease(lease) {
        return this.leases.renew(lease);
    }
    async releaseLease(lease) {
        return this.leases.release(lease);
    }
    metrics() {
        const stats = this.scheduler.stats();
        return {
            queued: stats.queued,
            active: stats.active,
            activeHeavy: stats.activeHeavy,
            persistedEvents: this.persistedEvents,
            failedEvents: this.failedEvents,
            pendingOutbox: this.unresolvedEvents.size,
            projection: this.projections.snapshot(),
        };
    }
    async flush() {
        await this.drainChain;
        await this.drainIntake();
        await this.scheduler.drain();
    }
    async dispose() {
        if (this.disposed)
            return;
        await this.flush();
        this.disposed = true;
        if (this.retryTimer !== undefined)
            clearTimeout(this.retryTimer);
        this.retryTimer = undefined;
        await this.scheduler.dispose();
    }
    /** Compact event helper for host handlers; no I/O. */
    submitObservation(kind, payload, context = {}) {
        return this.submit({
            v: RUNTIME_CONTRACT_VERSION,
            workspaceId: this.workspaceId,
            kind,
            payload,
            ...context,
            ...(context.mandatory === undefined ? {} : { mandatory: context.mandatory }),
            observedAt: this.startedAt,
        });
    }
}
