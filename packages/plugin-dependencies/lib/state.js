import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
const BINDINGS_FILE = 'bindings.json';
const JOURNAL_FILE = 'journal.json';
const INTENTS_FILE = 'intents.json';
export function bindingsPath(stateDir) {
    return join(stateDir, BINDINGS_FILE);
}
export function journalPath(stateDir) {
    return join(stateDir, JOURNAL_FILE);
}
export function intentsPath(stateDir) {
    return join(stateDir, INTENTS_FILE);
}
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function writeJsonAtomic(file, value) {
    mkdirSync(dirname(file), { recursive: true });
    const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
    try {
        writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
        renameSync(temporary, file);
    }
    catch (error) {
        rmSync(temporary, { force: true });
        throw error;
    }
}
function readJsonFile(file) {
    let text;
    try {
        text = readFileSync(file, 'utf8');
    }
    catch (error) {
        if (error.code === 'ENOENT')
            return undefined;
        throw error;
    }
    if (text.trim() === '')
        return undefined;
    try {
        return JSON.parse(text);
    }
    catch {
        throw new Error(`dependencies: invalid JSON in ${file}`);
    }
}
const FREQUENCIES = new Set(['weekly', 'biweekly', 'monthly']);
function parseBinding(value, file) {
    if (!isRecord(value))
        throw new Error(`dependencies: invalid binding in ${file}`);
    const textFields = [
        'repoId',
        'taskId',
        'title',
        'workspaceId',
        'timeZone',
        'anchorAt',
        'scheduleRevision',
        'promptHash',
        'createdAt',
    ];
    for (const field of textFields) {
        if (typeof value[field] !== 'string' || value[field].trim() === '') {
            throw new Error(`dependencies: invalid binding in ${file}`);
        }
    }
    if (typeof value.frequency !== 'string' || !FREQUENCIES.has(value.frequency)) {
        throw new Error(`dependencies: invalid binding in ${file}`);
    }
    if (value.pausedByPlugin !== undefined && typeof value.pausedByPlugin !== 'boolean') {
        throw new Error(`dependencies: invalid binding in ${file}`);
    }
    return {
        repoId: value.repoId,
        taskId: value.taskId,
        title: value.title,
        workspaceId: value.workspaceId,
        frequency: value.frequency,
        timeZone: value.timeZone,
        anchorAt: value.anchorAt,
        scheduleRevision: value.scheduleRevision,
        promptHash: value.promptHash,
        createdAt: value.createdAt,
        ...(value.pausedByPlugin === undefined ? {} : { pausedByPlugin: value.pausedByPlugin }),
    };
}
export function readBindings(stateDir) {
    const file = bindingsPath(stateDir);
    const parsed = readJsonFile(file);
    if (parsed === undefined)
        return [];
    const list = isRecord(parsed) ? parsed.bindings : parsed;
    if (!Array.isArray(list))
        throw new Error(`dependencies: invalid bindings in ${file}`);
    return list.map((entry) => parseBinding(entry, file));
}
export function writeBindings(stateDir, bindings) {
    writeJsonAtomic(bindingsPath(stateDir), { version: 1, bindings });
}
export function emptyJournal() {
    return { version: 1, occurrences: {}, escalations: {} };
}
function parseJournal(value, file) {
    if (!isRecord(value) || value.version !== 1) {
        throw new Error(`dependencies: invalid journal in ${file}`);
    }
    const occurrences = value.occurrences ?? {};
    const escalations = value.escalations ?? {};
    if (!isRecord(occurrences) || !isRecord(escalations)) {
        throw new Error(`dependencies: invalid journal in ${file}`);
    }
    if (value.hostStartedAt !== undefined && typeof value.hostStartedAt !== 'string') {
        throw new Error(`dependencies: invalid journal in ${file}`);
    }
    const hostIntervals = parseHostIntervals(value.hostIntervals, file);
    return {
        version: 1,
        ...(value.hostStartedAt === undefined ? {} : { hostStartedAt: value.hostStartedAt }),
        hostIntervals,
        occurrences: occurrences,
        escalations: escalations,
    };
}
function parseHostIntervals(value, file) {
    if (value === undefined)
        return [];
    if (!Array.isArray(value))
        throw new Error(`dependencies: invalid host intervals in ${file}`);
    return value.map((entry) => {
        if (!isRecord(entry) ||
            typeof entry.id !== 'string' ||
            entry.id.trim() === '' ||
            typeof entry.startedAt !== 'string' ||
            Number.isNaN(Date.parse(entry.startedAt)) ||
            (entry.stoppedAt !== undefined &&
                (typeof entry.stoppedAt !== 'string' || Number.isNaN(Date.parse(entry.stoppedAt)))) ||
            (entry.lastConfirmedAt !== undefined &&
                (typeof entry.lastConfirmedAt !== 'string' ||
                    Number.isNaN(Date.parse(entry.lastConfirmedAt))))) {
            throw new Error(`dependencies: invalid host intervals in ${file}`);
        }
        return {
            id: entry.id,
            startedAt: entry.startedAt,
            ...(entry.stoppedAt === undefined ? {} : { stoppedAt: entry.stoppedAt }),
            ...(entry.lastConfirmedAt === undefined ? {} : { lastConfirmedAt: entry.lastConfirmedAt }),
        };
    });
}
export function readJournal(stateDir) {
    const file = journalPath(stateDir);
    const parsed = readJsonFile(file);
    if (parsed === undefined)
        return emptyJournal();
    return parseJournal(parsed, file);
}
export function writeJournal(stateDir, journal) {
    writeJsonAtomic(journalPath(stateDir), {
        version: 1,
        ...(journal.hostStartedAt === undefined ? {} : { hostStartedAt: journal.hostStartedAt }),
        hostIntervals: journal.hostIntervals ?? [],
        occurrences: journal.occurrences,
        escalations: journal.escalations,
    });
}
function parseIntent(value, file) {
    if (!isRecord(value))
        throw new Error(`dependencies: invalid creation intent in ${file}`);
    const textFields = [
        'repoId',
        'title',
        'taskTitle',
        'workspaceId',
        'timeZone',
        'anchorAt',
        'scheduleRevision',
        'promptHash',
        'createdAt',
    ];
    for (const field of textFields) {
        if (typeof value[field] !== 'string' || value[field].trim() === '') {
            throw new Error(`dependencies: invalid creation intent in ${file}`);
        }
    }
    if (typeof value.frequency !== 'string' || !FREQUENCIES.has(value.frequency)) {
        throw new Error(`dependencies: invalid creation intent in ${file}`);
    }
    return {
        repoId: value.repoId,
        title: value.title,
        taskTitle: value.taskTitle,
        workspaceId: value.workspaceId,
        frequency: value.frequency,
        timeZone: value.timeZone,
        anchorAt: value.anchorAt,
        scheduleRevision: value.scheduleRevision,
        promptHash: value.promptHash,
        createdAt: value.createdAt,
    };
}
export function readIntents(stateDir) {
    const file = intentsPath(stateDir);
    const parsed = readJsonFile(file);
    if (parsed === undefined)
        return [];
    const list = isRecord(parsed) ? parsed.intents : parsed;
    if (!Array.isArray(list))
        throw new Error(`dependencies: invalid creation intents in ${file}`);
    return list.map((entry) => parseIntent(entry, file));
}
export function writeIntents(stateDir, intents) {
    writeJsonAtomic(intentsPath(stateDir), { version: 1, intents });
}
function occurrenceInstant(scheduledAt) {
    let iso;
    if (scheduledAt instanceof Date) {
        iso = scheduledAt.toISOString();
    }
    else if (typeof scheduledAt === 'number') {
        iso = new Date(scheduledAt).toISOString();
    }
    else {
        const parsed = Date.parse(scheduledAt);
        iso = Number.isNaN(parsed) ? scheduledAt : new Date(parsed).toISOString();
    }
    return iso;
}
/** Incident and occurrence key: logical repository id plus scheduled UTC instant. */
export function occurrenceKey(repoId, scheduledAt) {
    return `${repoId}|${occurrenceInstant(scheduledAt)}`;
}
/** Manual occurrence key, kept distinct from scheduled occurrences at the same instant. */
export function manualOccurrenceKey(repoId, deliveredAt) {
    return `${repoId}|manual|${occurrenceInstant(deliveredAt)}`;
}
const LOCKS_KEY = Symbol.for('dsh-studio.dependencies.locks.v1');
function stateLocks() {
    const store = globalThis;
    let locks = store[LOCKS_KEY];
    if (locks === undefined) {
        locks = new Map();
        store[LOCKS_KEY] = locks;
    }
    return locks;
}
/** Serialize state mutations for one state directory inside this Host process. */
export async function withStateLock(key, task) {
    const locks = stateLocks();
    const previous = locks.get(key) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(task);
    const settled = run.then(() => undefined, () => undefined);
    locks.set(key, settled);
    try {
        return await run;
    }
    finally {
        if (locks.get(key) === settled)
            locks.delete(key);
    }
}
