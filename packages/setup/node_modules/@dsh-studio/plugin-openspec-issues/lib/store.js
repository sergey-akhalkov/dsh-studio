import { randomUUID } from 'node:crypto';
import { mkdirSync, renameSync as nodeRenameSync, readFileSync, unlinkSync, writeFileSync, } from 'node:fs';
import { dirname } from 'node:path';
export function emptyState() {
    return { version: 1, bindings: {}, items: {} };
}
const FORBIDDEN_KEYS = /^(?:body|commentbody|text|content|token|accesstoken|secret|password|authorization|privatekey|apikey)$/iu;
function findForbidden(value, path = []) {
    if (Array.isArray(value)) {
        for (const [index, entry] of value.entries()) {
            const hit = findForbidden(entry, [...path, String(index)]);
            if (hit !== undefined)
                return hit;
        }
        return undefined;
    }
    if (typeof value !== 'object' || value === null)
        return undefined;
    for (const [key, entry] of Object.entries(value)) {
        if (FORBIDDEN_KEYS.test(key))
            return [...path, key].join('.');
        const hit = findForbidden(entry, [...path, key]);
        if (hit !== undefined)
            return hit;
    }
    return undefined;
}
function invalid(reason) {
    throw new Error(`openspec-issues: invalid state (${reason})`);
}
function object(value, label) {
    if (typeof value !== 'object' || value === null || Array.isArray(value))
        invalid(`${label} is not an object`);
    return value;
}
function onlyKeys(value, allowed, label) {
    const known = new Set(allowed);
    if (Object.keys(value).some((key) => !known.has(key)))
        invalid(`${label} has an unknown field`);
}
function requiredString(value, key, label) {
    const field = value[key];
    if (typeof field !== 'string' || field === '')
        invalid(`${label}.${key} is not a non-empty string`);
    return field;
}
function optionalString(value, key, label) {
    if (value[key] !== undefined && typeof value[key] !== 'string')
        invalid(`${label}.${key} is not a string`);
}
function nonNegativeInteger(value, key, label) {
    const field = value[key];
    if (typeof field !== 'number' || !Number.isInteger(field) || field < 0) {
        invalid(`${label}.${key} is not a non-negative integer`);
    }
    return field;
}
function optionalInteger(value, key, label) {
    if (value[key] !== undefined)
        nonNegativeInteger(value, key, label);
}
const PHASES = new Set(['explore', 'propose', 'apply', 'archive']);
const ITEM_STATES = new Set(['idle', 'working', 'waiting-owner', 'review', 'done', 'attention']);
const PR_STATES = new Set(['open', 'closed', 'merged']);
const OUTBOX_KINDS = new Set(['comment', 'artifact', 'pr', 'label', 'question']);
const OUTBOX_STATES = new Set(['pending', 'sent', 'done', 'unknown', 'parked']);
const JOB_STATES = new Set([
    'pending',
    'dispatching',
    'queued',
    'unknown',
    'completed',
    'cancelled',
]);
const OBSERVATION_REASONS = new Set([
    'intent',
    'comments',
    'question-answer',
    'phase-start',
    'reconcile',
]);
function phaseOf(value, label) {
    if (typeof value !== 'string' || !PHASES.has(value))
        invalid(`${label} is not a phase`);
}
function oneOf(value, allowed, label) {
    if (typeof value !== 'string' || !allowed.has(value))
        invalid(label);
}
function validateOutbox(value, label) {
    const record = object(value, label);
    onlyKeys(record, [
        'id',
        'kind',
        'state',
        'marker',
        'generation',
        'phase',
        'target',
        'name',
        'mediaType',
        'remoteId',
        'url',
        'payloadDigest',
        'publishedAt',
        'attempts',
        'reason',
    ], label);
    requiredString(record, 'id', label);
    requiredString(record, 'marker', label);
    oneOf(record.kind, OUTBOX_KINDS, `${label}.kind`);
    oneOf(record.state, OUTBOX_STATES, `${label}.state`);
    optionalInteger(record, 'generation', label);
    optionalInteger(record, 'attempts', label);
    if (record.phase !== undefined)
        phaseOf(record.phase, `${label}.phase`);
    for (const key of [
        'target',
        'name',
        'mediaType',
        'remoteId',
        'url',
        'payloadDigest',
        'publishedAt',
        'reason',
    ])
        optionalString(record, key, label);
}
function validatePr(value, label) {
    const record = object(value, label);
    onlyKeys(record, [
        'phase',
        'iteration',
        'number',
        'url',
        'headBranch',
        'targetBranch',
        'state',
        'mergeCommit',
        'mergeConfirmed',
    ], label);
    phaseOf(record.phase, `${label}.phase`);
    nonNegativeInteger(record, 'iteration', label);
    nonNegativeInteger(record, 'number', label);
    requiredString(record, 'url', label);
    requiredString(record, 'headBranch', label);
    requiredString(record, 'targetBranch', label);
    oneOf(record.state, PR_STATES, `${label}.state`);
    optionalString(record, 'mergeCommit', label);
    if (record.mergeConfirmed !== undefined && typeof record.mergeConfirmed !== 'boolean') {
        invalid(`${label}.mergeConfirmed`);
    }
}
function validateQuestion(value, label) {
    const record = object(value, label);
    onlyKeys(record, ['id', 'phase', 'generation', 'target', 'commentId', 'publishedAt', 'consumedAnswers'], label);
    requiredString(record, 'id', label);
    phaseOf(record.phase, `${label}.phase`);
    nonNegativeInteger(record, 'generation', label);
    requiredString(record, 'target', label);
    requiredString(record, 'publishedAt', label);
    optionalString(record, 'commentId', label);
    if (!Array.isArray(record.consumedAnswers) ||
        record.consumedAnswers.some((entry) => typeof entry !== 'string')) {
        invalid(`${label}.consumedAnswers`);
    }
}
function validatePublicationEvidence(value, label) {
    const record = object(value, label);
    onlyKeys(record, ['jobId', 'generation', 'phase', 'summaryDigest', 'prNumber'], label);
    requiredString(record, 'jobId', label);
    nonNegativeInteger(record, 'generation', label);
    phaseOf(record.phase, `${label}.phase`);
    optionalString(record, 'summaryDigest', label);
    if (record.prNumber !== undefined) {
        nonNegativeInteger(record, 'prNumber', label);
        if (record.prNumber < 1)
            invalid(`${label}.prNumber must be positive`);
    }
}
function validateJob(value, label) {
    const record = object(value, label);
    onlyKeys(record, [
        'id',
        'requestId',
        'generation',
        'phase',
        'promptDigest',
        'state',
        'cursor',
        'prompt',
        'createdAt',
    ], label);
    requiredString(record, 'id', label);
    requiredString(record, 'requestId', label);
    nonNegativeInteger(record, 'generation', label);
    phaseOf(record.phase, `${label}.phase`);
    requiredString(record, 'promptDigest', label);
    requiredString(record, 'createdAt', label);
    oneOf(record.state, JOB_STATES, `${label}.state`);
    optionalInteger(record, 'cursor', label);
    optionalString(record, 'prompt', label);
}
function validatePending(value, label) {
    const record = object(value, label);
    onlyKeys(record, ['key', 'phase', 'generation', 'reason'], label);
    requiredString(record, 'key', label);
    phaseOf(record.phase, `${label}.phase`);
    nonNegativeInteger(record, 'generation', label);
    oneOf(record.reason, OBSERVATION_REASONS, `${label}.reason`);
}
function validateBindingState(value, label) {
    const record = object(value, label);
    onlyKeys(record, [
        'cursor',
        'lastScanAt',
        'lastFullSweepAt',
        'backoffUntil',
        'backoffMs',
        'lastError',
        'identity',
        'actor',
    ], label);
    for (const key of ['cursor', 'lastScanAt', 'lastFullSweepAt', 'backoffUntil', 'lastError']) {
        optionalString(record, key, label);
    }
    optionalInteger(record, 'backoffMs', label);
    if (record.actor !== undefined &&
        (typeof record.actor !== 'string' || record.actor.trim() === '')) {
        invalid(`${label}.actor`);
    }
    if (record.identity !== undefined) {
        const identity = object(record.identity, `${label}.identity`);
        onlyKeys(identity, ['id', 'provider', 'server', 'scope', 'nodeId', 'workspaceId', 'targetBranch', 'agentPreset'], `${label}.identity`);
        requiredString(identity, 'id', `${label}.identity`);
        const provider = requiredString(identity, 'provider', `${label}.identity`);
        if (provider !== 'github' && provider !== 'onedev') {
            invalid(`${label}.identity.provider`);
        }
        for (const key of ['server', 'scope', 'nodeId', 'workspaceId', 'targetBranch', 'agentPreset']) {
            requiredString(identity, key, `${label}.identity`);
        }
    }
}
function validateItem(value, label) {
    const record = object(value, label);
    onlyKeys(record, [
        'workItemId',
        'bindingId',
        'issueNumber',
        'issueUrl',
        'sessionId',
        'sessionConfirmed',
        'workspaceId',
        'assignedNodeId',
        'assignedWorkspaceId',
        'agentPreset',
        'phase',
        'state',
        'generation',
        'planIteration',
        'changeName',
        'intent',
        'managedLabels',
        'processedRevisions',
        'consumedAnswers',
        'prs',
        'outbox',
        'pendingQuestion',
        'answeredQuestionIds',
        'reviewed',
        'publicationEvidence',
        'job',
        'pending',
        'lastCompletedJob',
        'attentionReason',
        'sessionHistory',
    ], label);
    requiredString(record, 'workItemId', label);
    requiredString(record, 'bindingId', label);
    requiredString(record, 'issueUrl', label);
    requiredString(record, 'sessionId', label);
    if (record.sessionConfirmed !== undefined && typeof record.sessionConfirmed !== 'boolean') {
        invalid(`${label}.sessionConfirmed`);
    }
    requiredString(record, 'workspaceId', label);
    requiredString(record, 'agentPreset', label);
    nonNegativeInteger(record, 'issueNumber', label);
    if (record.issueNumber < 1)
        invalid(`${label}.issueNumber must be positive`);
    nonNegativeInteger(record, 'generation', label);
    nonNegativeInteger(record, 'planIteration', label);
    if (record.phase !== undefined)
        phaseOf(record.phase, `${label}.phase`);
    if (record.intent !== undefined)
        phaseOf(record.intent, `${label}.intent`);
    oneOf(record.state, ITEM_STATES, `${label}.state`);
    for (const key of [
        'changeName',
        'lastCompletedJob',
        'attentionReason',
        'assignedNodeId',
        'assignedWorkspaceId',
    ])
        optionalString(record, key, label);
    if (record.answeredQuestionIds !== undefined) {
        if (!Array.isArray(record.answeredQuestionIds) ||
            record.answeredQuestionIds.some((entry) => typeof entry !== 'string')) {
            invalid(`${label}.answeredQuestionIds`);
        }
    }
    if (record.managedLabels !== undefined) {
        if (!Array.isArray(record.managedLabels) ||
            record.managedLabels.some((entry) => typeof entry !== 'string')) {
            invalid(`${label}.managedLabels`);
        }
    }
    if (record.sessionHistory !== undefined) {
        if (!Array.isArray(record.sessionHistory) ||
            record.sessionHistory.some((entry) => typeof entry !== 'string')) {
            invalid(`${label}.sessionHistory`);
        }
    }
    const processed = object(record.processedRevisions, `${label}.processedRevisions`);
    if (Object.values(processed).some((entry) => typeof entry !== 'string')) {
        invalid(`${label}.processedRevisions`);
    }
    if (!Array.isArray(record.consumedAnswers) ||
        record.consumedAnswers.some((entry) => typeof entry !== 'string')) {
        invalid(`${label}.consumedAnswers`);
    }
    if (!Array.isArray(record.prs))
        invalid(`${label}.prs`);
    for (const [index, entry] of record.prs.entries()) {
        validatePr(entry, `${label}.prs[${String(index)}]`);
    }
    if (!Array.isArray(record.outbox))
        invalid(`${label}.outbox`);
    for (const [index, entry] of record.outbox.entries()) {
        validateOutbox(entry, `${label}.outbox[${String(index)}]`);
    }
    if (record.pendingQuestion !== undefined)
        validateQuestion(record.pendingQuestion, `${label}.pendingQuestion`);
    if (record.reviewed !== undefined && typeof record.reviewed !== 'boolean') {
        invalid(`${label}.reviewed`);
    }
    if (record.publicationEvidence !== undefined) {
        validatePublicationEvidence(record.publicationEvidence, `${label}.publicationEvidence`);
    }
    if (record.job !== undefined)
        validateJob(record.job, `${label}.job`);
    if (record.pending !== undefined)
        validatePending(record.pending, `${label}.pending`);
}
function assertState(value) {
    const record = object(value, 'root');
    onlyKeys(record, ['version', 'bindings', 'items'], 'root');
    if (record.version !== 1) {
        throw new Error('openspec-issues: unsupported state version');
    }
    const bindings = object(record.bindings, 'bindings');
    const items = object(record.items, 'items');
    if (findForbidden(record) !== undefined) {
        throw new Error('openspec-issues: state contains a forbidden raw-content or secret field');
    }
    for (const [key, entry] of Object.entries(bindings)) {
        if (key === '')
            invalid('binding key is empty');
        validateBindingState(entry, 'bindings entry');
        const identity = entry.identity;
        if (identity !== undefined && identity.id !== key) {
            invalid('binding identity id does not match its key');
        }
    }
    for (const [key, entry] of Object.entries(items)) {
        if (key === '')
            invalid('item key is empty');
        validateItem(entry, 'items entry');
    }
}
const LOCKS_KEY = Symbol.for('dsh-studio.openspec-issues.store-locks.v1');
function lockTable() {
    const host = globalThis;
    let locks = host[LOCKS_KEY];
    if (locks === undefined) {
        locks = new Map();
        host[LOCKS_KEY] = locks;
    }
    return locks;
}
export class StateStore {
    #file;
    #hooks;
    constructor(file, hooks = {}) {
        this.#file = file;
        this.#hooks = hooks;
    }
    get file() {
        return this.#file;
    }
    read() {
        let text;
        try {
            text = readFileSync(this.#file, 'utf8');
        }
        catch (error) {
            if (error.code === 'ENOENT')
                return emptyState();
            throw new Error('openspec-issues: state file cannot be read');
        }
        let parsed;
        try {
            parsed = JSON.parse(text);
        }
        catch {
            throw new Error('openspec-issues: state file is not valid JSON');
        }
        assertState(parsed);
        return parsed;
    }
    update(mutate) {
        const state = structuredClone(this.read());
        const result = mutate(state);
        assertState(state);
        this.#write(state);
        return result;
    }
    async withItemLock(itemKey, run) {
        const key = `${this.#file}\0${itemKey}`;
        const lock = lockTable();
        const previous = lock.get(key) ?? Promise.resolve();
        let release;
        const current = new Promise((resolve) => {
            release = resolve;
        });
        const tail = previous.catch(() => undefined).then(() => current);
        lock.set(key, tail);
        await previous.catch(() => undefined);
        try {
            return await run();
        }
        finally {
            release();
            if (lock.get(key) === tail) {
                void tail.finally(() => {
                    if (lock.get(key) === tail)
                        lock.delete(key);
                });
            }
        }
    }
    #write(state) {
        mkdirSync(dirname(this.#file), { recursive: true });
        const text = `${JSON.stringify(state, null, 2)}\n`;
        const temporary = `${this.#file}.${process.pid}.${randomUUID()}.tmp`;
        const write = this.#hooks.writeFileSync ?? ((file, data) => writeFileSync(file, data, 'utf8'));
        const rename = this.#hooks.renameSync ?? nodeRenameSync;
        try {
            write(temporary, text);
            rename(temporary, this.#file);
        }
        catch (error) {
            try {
                unlinkSync(temporary);
            }
            catch {
                // The previous durable file is still authoritative.
            }
            throw error;
        }
    }
}
