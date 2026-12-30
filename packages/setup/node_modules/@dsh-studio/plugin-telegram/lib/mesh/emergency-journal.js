/** Durable emergency Hub journal: staged Hub commands over locally applied Raft state. */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { applyHubCommand } from './model.js';
import { emptyHubState } from './protocol.js';
export class EmergencyJournalError extends Error {
    code;
    constructor(code, message, options) {
        super(message, options);
        this.name = 'EmergencyJournalError';
        this.code = code;
    }
}
const defaultFs = {
    exists: existsSync,
    readFile: (path) => readFileSync(path, 'utf8'),
    writeFile: (path, data) => writeFileSync(path, data, 'utf8'),
    rename: renameSync,
};
export function compareJournalCommands(left, right) {
    return left.id.localeCompare(right.id) || left.seq - right.seq;
}
function documentFrom(nodeId, nextSeq, commands, state, reconciliationId) {
    return {
        schema: 1,
        nodeId,
        nextSeq,
        ...(reconciliationId === undefined ? {} : { reconciliationId }),
        confirmedOffset: state.telegramFetchOffset ?? 0,
        state,
        updates: state.pendingUpdates,
        events: state.pendingEvents,
        outbox: state.outbox,
        completedOutboxIds: state.completedOutboxIds,
        topics: state.topics,
        supersededTopics: state.supersededTopics,
        interactions: state.interactions,
        actions: state.actions,
        drafts: state.drafts,
        attention: state.attention,
        commands,
    };
}
function validCommandRecord(value) {
    if (typeof value !== 'object' || value === null)
        return false;
    const record = value;
    if (typeof record.id !== 'string' || record.id === '')
        return false;
    if (typeof record.seq !== 'number' || !Number.isSafeInteger(record.seq) || record.seq < 1)
        return false;
    if (typeof record.recordedAt !== 'number')
        return false;
    if (record.status !== 'staged' && record.status !== 'forwarded' && record.status !== 'confirmed')
        return false;
    if (record.reconciliationId !== undefined &&
        (typeof record.reconciliationId !== 'string' || record.reconciliationId === ''))
        return false;
    const command = record.command;
    if (typeof command !== 'object' || command === null)
        return false;
    return typeof command.type === 'string';
}
export function emergencyJournalPath(stateDir, nodeId) {
    return join(stateDir, `hub-emergency-${nodeId}.json`);
}
/** Atomic local command journal with a deterministic reducer overlay over Raft state. */
export class EmergencyJournal {
    nodeId;
    path;
    now;
    fs;
    topicPriority;
    records = [];
    nextSeq = 1;
    revision = 0;
    cachedBase;
    cachedRevision = -1;
    cachedState;
    healthy = true;
    loadError;
    lastWriteError;
    writeFailures = 0;
    tempCounter = 0;
    materialized;
    activeReconciliationId;
    constructor(options) {
        this.nodeId = options.nodeId;
        this.now = options.now ?? Date.now;
        this.fs = options.fs ?? defaultFs;
        this.topicPriority = options.topicPriority;
        this.path = options.filename ?? emergencyJournalPath(options.stateDir, options.nodeId);
        this.load();
    }
    load() {
        try {
            if (!this.fs.exists(this.path))
                return;
            const parsed = JSON.parse(this.fs.readFile(this.path));
            if (typeof parsed !== 'object' || parsed === null)
                throw new Error('emergency journal must be an object');
            const doc = parsed;
            if (doc.schema !== 1)
                throw new Error('emergency journal schema is unsupported');
            if (doc.nodeId !== this.nodeId)
                throw new Error('emergency journal node id does not match');
            if (typeof doc.nextSeq !== 'number' || !Number.isSafeInteger(doc.nextSeq) || doc.nextSeq < 1)
                throw new Error('emergency journal nextSeq is invalid');
            if (!Array.isArray(doc.commands))
                throw new Error('emergency journal commands are missing');
            if (!doc.commands.every(validCommandRecord))
                throw new Error('emergency journal contains an invalid command record');
            if (doc.reconciliationId !== undefined &&
                (typeof doc.reconciliationId !== 'string' || doc.reconciliationId === ''))
                throw new Error('emergency journal reconciliation id is invalid');
            this.records = [...doc.commands];
            const highestSeq = this.records.reduce((max, record) => Math.max(max, record.seq), 0);
            this.nextSeq = Math.max(doc.nextSeq, highestSeq + 1);
            if (typeof doc.state === 'object' && doc.state !== null)
                this.materialized = doc.state;
            // Completion clears the persisted id atomically, so its presence means unfinished even at zero pending.
            if (typeof doc.reconciliationId === 'string')
                this.activeReconciliationId = doc.reconciliationId;
            this.revision += 1;
        }
        catch (error) {
            this.healthy = false;
            this.loadError = error instanceof Error ? error.message : 'invalid emergency journal';
        }
    }
    setTopicPriority(priority) {
        this.topicPriority = priority;
    }
    get isHealthy() {
        return this.healthy;
    }
    get pendingCount() {
        return this.records.reduce((count, record) => count + (record.status === 'confirmed' ? 0 : 1), 0);
    }
    get totalCount() {
        return this.records.length;
    }
    get reconciliationId() {
        return this.activeReconciliationId;
    }
    /** Persists one recovery identity before any candidate is committed to Raft. */
    ensureReconciliationId(baseState) {
        if (!this.healthy)
            throw new EmergencyJournalError('durable-state-unavailable', `emergency journal is unavailable: ${this.loadError ?? 'load failed'}`);
        if (this.activeReconciliationId !== undefined)
            return this.activeReconciliationId;
        const id = `${this.nodeId}:${randomUUID()}`;
        const state = this.materialize(this.records, baseState);
        const document = documentFrom(this.nodeId, this.nextSeq, this.records, state, id);
        try {
            this.atomicPersist(document);
        }
        catch (error) {
            this.writeFailures += 1;
            this.lastWriteError = error instanceof Error ? error.message : 'unknown write error';
            throw new EmergencyJournalError('durable-write-failed', `emergency journal write failed: ${this.lastWriteError}`, { cause: error });
        }
        this.activeReconciliationId = id;
        this.materialized = state;
        return id;
    }
    /** Adopts an unfinished recovery identity received with a transferred journal. */
    adoptReconciliationId(reconciliationId, baseState) {
        if (reconciliationId === undefined || reconciliationId === '')
            return false;
        if (!this.healthy)
            throw new EmergencyJournalError('durable-state-unavailable', `emergency journal is unavailable: ${this.loadError ?? 'load failed'}`);
        if (this.activeReconciliationId === reconciliationId)
            return false;
        // Keep the local batch as the fallback; merged commands retain their own origin batch.
        if (this.activeReconciliationId !== undefined)
            return false;
        const state = this.materialize(this.records, baseState);
        const document = documentFrom(this.nodeId, this.nextSeq, this.records, state, reconciliationId);
        try {
            this.atomicPersist(document);
        }
        catch (error) {
            this.writeFailures += 1;
            this.lastWriteError = error instanceof Error ? error.message : 'unknown write error';
            throw new EmergencyJournalError('durable-write-failed', `emergency journal write failed: ${this.lastWriteError}`, { cause: error });
        }
        this.activeReconciliationId = reconciliationId;
        this.materialized = state;
        return true;
    }
    /** Clears the recovery identity only after the whole accumulated reconciliation is done. */
    completeReconciliation(baseState) {
        if (!this.healthy)
            throw new EmergencyJournalError('durable-state-unavailable', `emergency journal is unavailable: ${this.loadError ?? 'load failed'}`);
        if (this.activeReconciliationId === undefined)
            return false;
        const state = this.materialize(this.records, baseState);
        const document = documentFrom(this.nodeId, this.nextSeq, this.records, state);
        try {
            this.atomicPersist(document);
        }
        catch (error) {
            this.writeFailures += 1;
            this.lastWriteError = error instanceof Error ? error.message : 'unknown write error';
            throw new EmergencyJournalError('durable-write-failed', `emergency journal write failed: ${this.lastWriteError}`, { cause: error });
        }
        this.activeReconciliationId = undefined;
        this.materialized = state;
        return true;
    }
    pendingCommands() {
        return this.records
            .filter((record) => record.status !== 'confirmed')
            .sort(compareJournalCommands);
    }
    allCommands() {
        return [...this.records].sort(compareJournalCommands);
    }
    enrich(command, id, seq) {
        if (command.type !== 'topic.bind')
            return command;
        if (command.topic.originNodeId !== undefined)
            return command;
        const priority = this.topicPriority?.(this.nodeId);
        return {
            ...command,
            topic: {
                ...command.topic,
                originNodeId: this.nodeId,
                ...(priority === undefined ? {} : { originPriority: priority }),
                originSeq: command.topic.originSeq ?? seq,
                originCommandId: command.topic.originCommandId ?? id,
            },
        };
    }
    stateFor(baseState) {
        if (this.cachedBase === baseState && this.cachedRevision === this.revision && this.cachedState)
            return this.cachedState;
        let state = baseState.supersededTopics === undefined ? { ...baseState, supersededTopics: [] } : baseState;
        for (const record of this.pendingCommands()) {
            state = applyHubCommand(state, record.command, { provisional: true });
        }
        this.cachedBase = baseState;
        this.cachedRevision = this.revision;
        this.cachedState = state;
        return state;
    }
    atomicPersist(document) {
        const directory = dirname(this.path);
        mkdirSync(directory, { recursive: true });
        this.tempCounter += 1;
        const temporary = `${this.path}.${process.pid}.${this.tempCounter}.tmp`;
        const data = `${JSON.stringify(document, null, 2)}\n`;
        this.fs.writeFile(temporary, data);
        this.fs.rename(temporary, this.path);
    }
    /** Stages one command only after its overlay state is durable. */
    stage(command, baseState, options = {}) {
        if (!this.healthy)
            throw new EmergencyJournalError('durable-state-unavailable', `emergency journal is unavailable: ${this.loadError ?? 'load failed'}`);
        const existingIds = new Set(this.records.map((record) => record.id));
        if (options.id !== undefined && existingIds.has(options.id)) {
            const existing = this.records.find((record) => record.id === options.id);
            if (existing !== undefined) {
                if (existing.status !== 'confirmed' &&
                    existing.reconciliationId === undefined &&
                    options.reconciliationId !== undefined &&
                    options.reconciliationId !== '') {
                    const updated = {
                        ...existing,
                        reconciliationId: options.reconciliationId,
                    };
                    const candidateRecords = this.records.map((record) => record.id === existing.id ? updated : record);
                    const candidateState = this.materialize(candidateRecords, baseState);
                    const document = documentFrom(this.nodeId, this.nextSeq, candidateRecords, candidateState, this.activeReconciliationId);
                    try {
                        this.atomicPersist(document);
                    }
                    catch (error) {
                        this.writeFailures += 1;
                        this.lastWriteError = error instanceof Error ? error.message : 'unknown write error';
                        throw new EmergencyJournalError('durable-write-failed', `emergency journal write failed: ${this.lastWriteError}`, { cause: error });
                    }
                    this.records = candidateRecords;
                    this.revision += 1;
                    this.materialized = candidateState;
                    return updated;
                }
                return existing;
            }
        }
        const seq = options.seq ?? this.nextSeq;
        const id = options.id ?? `${this.nodeId}:${String(seq).padStart(12, '0')}`;
        const record = {
            id,
            seq,
            recordedAt: options.recordedAt ?? this.now(),
            status: 'staged',
            ...(options.reconciliationId === undefined
                ? {}
                : { reconciliationId: options.reconciliationId }),
            command: this.enrich(command, id, seq),
        };
        const candidateRecords = [...this.records, record];
        const candidateNextSeq = Math.max(this.nextSeq, seq + 1);
        const candidateState = this.materialize(candidateRecords, baseState);
        const document = documentFrom(this.nodeId, candidateNextSeq, candidateRecords, candidateState, this.activeReconciliationId);
        try {
            this.atomicPersist(document);
        }
        catch (error) {
            this.writeFailures += 1;
            this.lastWriteError = error instanceof Error ? error.message : 'unknown write error';
            throw new EmergencyJournalError('durable-write-failed', `emergency journal write failed: ${this.lastWriteError}`, { cause: error });
        }
        this.records = candidateRecords;
        this.nextSeq = candidateNextSeq;
        this.revision += 1;
        this.materialized = candidateState;
        return record;
    }
    /** Adds remote journal records without overwriting local staged commands. */
    merge(incoming, baseState, reconciliationId) {
        if (!this.healthy)
            throw new EmergencyJournalError('durable-state-unavailable', `emergency journal is unavailable: ${this.loadError ?? 'load failed'}`);
        const incomingId = reconciliationId === undefined || reconciliationId === '' ? undefined : reconciliationId;
        const known = new Set(this.records.map((record) => record.id));
        const incomingById = new Map(incoming.map((record) => [record.id, record]));
        const additions = [];
        for (const raw of incoming) {
            if (!validCommandRecord(raw) || known.has(raw.id))
                continue;
            known.add(raw.id);
            const originId = raw.reconciliationId ?? (raw.status === 'confirmed' ? undefined : incomingId);
            additions.push({
                ...raw,
                command: raw.command,
                ...(originId === undefined ? {} : { reconciliationId: originId }),
            });
        }
        let changed = additions.length > 0;
        const existingRecords = this.records.map((record) => {
            const remote = incomingById.get(record.id);
            if (remote === undefined)
                return record;
            let next = record;
            const originId = remote.reconciliationId ?? (remote.status === 'confirmed' ? undefined : incomingId);
            if (next.reconciliationId === undefined &&
                originId !== undefined &&
                next.status !== 'confirmed' &&
                remote.status !== 'confirmed') {
                next = { ...next, reconciliationId: originId };
            }
            if (remote.status === 'confirmed' && next.status !== 'confirmed') {
                next = { ...next, status: 'confirmed', forwardedTo: undefined };
            }
            else if (next.status === 'staged' &&
                remote.status === 'forwarded' &&
                remote.forwardedTo !== undefined) {
                next = { ...next, status: 'forwarded', forwardedTo: remote.forwardedTo };
            }
            if (next !== record)
                changed = true;
            return next;
        });
        if (incomingId !== undefined && this.activeReconciliationId === undefined) {
            changed = true;
        }
        if (!changed)
            return 0;
        const nextReconciliationId = this.activeReconciliationId ?? incomingId;
        const candidateRecords = [...existingRecords, ...additions];
        const candidateNextSeq = Math.max(this.nextSeq, ...additions.map((record) => record.seq + 1));
        const candidateState = this.materialize(candidateRecords, baseState);
        const document = documentFrom(this.nodeId, candidateNextSeq, candidateRecords, candidateState, nextReconciliationId);
        try {
            this.atomicPersist(document);
        }
        catch (error) {
            this.writeFailures += 1;
            this.lastWriteError = error instanceof Error ? error.message : 'unknown write error';
            throw new EmergencyJournalError('durable-write-failed', `emergency journal write failed: ${this.lastWriteError}`, { cause: error });
        }
        this.records = candidateRecords;
        this.nextSeq = candidateNextSeq;
        this.activeReconciliationId = nextReconciliationId;
        this.revision += 1;
        this.materialized = candidateState;
        return additions.length;
    }
    markConfirmed(ids, baseState) {
        if (!this.healthy)
            throw new EmergencyJournalError('durable-state-unavailable', `emergency journal is unavailable: ${this.loadError ?? 'load failed'}`);
        const targets = new Set(ids);
        let changed = false;
        const candidateRecords = this.records.map((record) => {
            if (record.status === 'confirmed' || !targets.has(record.id))
                return record;
            changed = true;
            return { ...record, status: 'confirmed', forwardedTo: undefined };
        });
        if (!changed)
            return 0;
        const candidateState = this.materialize(candidateRecords, baseState);
        const document = documentFrom(this.nodeId, this.nextSeq, candidateRecords, candidateState, this.activeReconciliationId);
        try {
            this.atomicPersist(document);
        }
        catch (error) {
            this.writeFailures += 1;
            this.lastWriteError = error instanceof Error ? error.message : 'unknown write error';
            throw new EmergencyJournalError('durable-write-failed', `emergency journal write failed: ${this.lastWriteError}`, { cause: error });
        }
        this.records = candidateRecords;
        this.revision += 1;
        this.materialized = candidateState;
        return 1;
    }
    /** Records that another owner durably accepted this branch without re-confirming it in Raft. */
    markForwarded(ids, ownerNodeId, baseState) {
        if (!this.healthy)
            throw new EmergencyJournalError('durable-state-unavailable', `emergency journal is unavailable: ${this.loadError ?? 'load failed'}`);
        const targets = new Set(ids);
        let changed = false;
        const candidateRecords = this.records.map((record) => {
            if (record.status === 'confirmed' || !targets.has(record.id))
                return record;
            if (record.forwardedTo === ownerNodeId)
                return record;
            changed = true;
            return { ...record, status: 'forwarded', forwardedTo: ownerNodeId };
        });
        if (!changed)
            return 0;
        const candidateState = this.materialize(candidateRecords, baseState);
        const document = documentFrom(this.nodeId, this.nextSeq, candidateRecords, candidateState, this.activeReconciliationId);
        try {
            this.atomicPersist(document);
        }
        catch (error) {
            this.writeFailures += 1;
            this.lastWriteError = error instanceof Error ? error.message : 'unknown write error';
            throw new EmergencyJournalError('durable-write-failed', `emergency journal write failed: ${this.lastWriteError}`, { cause: error });
        }
        this.records = candidateRecords;
        this.revision += 1;
        this.materialized = candidateState;
        return 1;
    }
    materialize(records, baseState) {
        let state = baseState.supersededTopics === undefined ? { ...baseState, supersededTopics: [] } : baseState;
        for (const record of [...records]
            .filter((entry) => entry.status !== 'confirmed')
            .sort(compareJournalCommands)) {
            state = applyHubCommand(state, record.command, { provisional: true });
        }
        return state;
    }
    snapshot(baseState) {
        const state = baseState === undefined
            ? (this.materialized ?? this.stateFor(emptyHubState()))
            : this.stateFor(baseState);
        return {
            ...this.status(state),
            state,
            commands: this.allCommands(),
        };
    }
    status(state) {
        const effective = state === undefined ? this.materialized : this.stateFor(state);
        return {
            nodeId: this.nodeId,
            path: this.path,
            healthy: this.healthy,
            ...(this.loadError === undefined ? {} : { loadError: this.loadError }),
            ...(this.lastWriteError === undefined ? {} : { lastWriteError: this.lastWriteError }),
            writeFailures: this.writeFailures,
            pendingCommands: this.pendingCount,
            totalCommands: this.records.length,
            confirmedOffset: effective?.telegramFetchOffset ?? 0,
        };
    }
}
/** Hub state view combining locally applied Raft state with staged journal commands. */
export class OverlayHubStateMachine {
    journal;
    baseState;
    constructor(journal, baseState) {
        this.journal = journal;
        this.baseState = baseState;
    }
    get state() {
        return this.journal.stateFor(this.baseState());
    }
}
