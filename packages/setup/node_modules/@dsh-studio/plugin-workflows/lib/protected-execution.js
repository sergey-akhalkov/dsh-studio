import { randomUUID } from 'node:crypto';
const DEFAULT_TTL_MS = 30_000;
const TEXT_FIELDS = [
    'workspace',
    'session',
    'turn',
    'callId',
    'owner',
    'head',
    'inputDigest',
    'operation',
    'operationFingerprint',
];
function bounded(error) {
    const message = error instanceof Error ? error.message : String(error);
    return message.slice(0, 300);
}
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function bindingError(binding) {
    if (!isRecord(binding))
        return 'binding is missing';
    for (const field of TEXT_FIELDS) {
        const value = binding[field];
        if (typeof value !== 'string' || value.trim() === '')
            return `${field} is missing`;
    }
    const generation = binding.generation;
    if (typeof generation !== 'number' || !Number.isSafeInteger(generation) || generation < 0) {
        return 'generation is invalid';
    }
    return undefined;
}
function copyBinding(binding) {
    return {
        workspace: binding.workspace,
        session: binding.session,
        turn: binding.turn,
        generation: binding.generation,
        callId: binding.callId,
        owner: binding.owner,
        head: binding.head,
        inputDigest: binding.inputDigest,
        operation: binding.operation,
        operationFingerprint: binding.operationFingerprint,
    };
}
function bindingMismatch(expected, actual) {
    const invalid = bindingError(actual);
    if (invalid !== undefined)
        return invalid;
    const observed = actual;
    for (const field of TEXT_FIELDS) {
        if (expected[field] !== observed[field])
            return `the protected ${field} changed`;
    }
    if (expected.generation !== observed.generation)
        return 'the protected generation changed';
    return undefined;
}
function matchesRevocation(binding, match) {
    if (match === undefined)
        return true;
    if (!isRecord(match))
        return true;
    for (const field of TEXT_FIELDS) {
        const expected = match[field];
        if (expected !== undefined && binding[field] !== expected)
            return false;
    }
    if (match.generation !== undefined && binding.generation !== match.generation)
        return false;
    return true;
}
function refused(status, reason) {
    return { ok: false, status, reason };
}
function deniedAuthorization(reason) {
    return { ok: false, status: 'DENY', reason };
}
export class ProtectedExecutor {
    entries = new Map();
    now;
    idFactory;
    ttlMs;
    disposed = false;
    disposedReason = 'protected executor disposed';
    constructor(options = {}) {
        this.now = options.now ?? Date.now;
        this.idFactory = options.idFactory ?? (() => `auth_${randomUUID()}`);
        const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
        if (!Number.isFinite(ttlMs) || ttlMs <= 0)
            throw new Error('ttlMs must be positive');
        this.ttlMs = ttlMs;
    }
    time() {
        const value = this.now();
        return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
    }
    pruneExpired(at) {
        for (const [id, record] of this.entries) {
            if (record.state === 'issued' && record.expiresAt <= at)
                this.entries.delete(id);
        }
    }
    invalidate(record, reason) {
        record.state = 'revoked';
        record.revokedReason = reason;
        if (this.entries.get(record.id) === record)
            this.entries.delete(record.id);
    }
    finish(record) {
        if (record.state === 'running')
            record.state = 'done';
        if (this.entries.get(record.id) === record)
            this.entries.delete(record.id);
    }
    authorize(input) {
        if (this.disposed)
            return deniedAuthorization(this.disposedReason);
        if (!isRecord(input))
            return deniedAuthorization('the protected authorization request is missing');
        const invalid = bindingError(input.binding);
        if (invalid !== undefined)
            return deniedAuthorization(`the protected ${invalid}`);
        const at = this.time();
        if (at === undefined) {
            return deniedAuthorization('the protected authorization clock is unavailable');
        }
        let deadline = at + this.ttlMs;
        if (input.expiresAt !== undefined) {
            if (typeof input.expiresAt !== 'number' ||
                !Number.isFinite(input.expiresAt) ||
                input.expiresAt <= at) {
                return deniedAuthorization('the protected authorization deadline is not in the future');
            }
            deadline = Math.min(deadline, input.expiresAt);
        }
        this.pruneExpired(at);
        let id;
        try {
            id = this.idFactory();
        }
        catch (error) {
            return deniedAuthorization(`the protected authorization id is unavailable: ${bounded(error)}`);
        }
        if (typeof id !== 'string' || id.trim() === '') {
            return deniedAuthorization('the protected authorization id is unavailable');
        }
        if (this.entries.has(id)) {
            return deniedAuthorization('the protected authorization id is already in use');
        }
        const binding = Object.freeze(copyBinding(input.binding));
        this.entries.set(id, { id, binding, expiresAt: deadline, state: 'issued' });
        return { ok: true, status: 'queued', authorizationId: id, expiresAt: deadline };
    }
    async execute(input) {
        if (this.disposed)
            return refused('DENY', this.disposedReason);
        if (!isRecord(input))
            return refused('DENY', 'the protected execution request is missing');
        const authorizationId = input.authorizationId;
        if (typeof authorizationId !== 'string' || authorizationId.trim() === '') {
            return refused('DENY', 'the protected authorization id is missing');
        }
        const record = this.entries.get(authorizationId);
        if (record === undefined) {
            return refused('DENY', 'the protected authorization is missing, revoked, or already consumed');
        }
        if (record.state !== 'issued') {
            return refused('DENY', 'the protected authorization is already in progress or consumed');
        }
        const mismatch = bindingMismatch(record.binding, input.binding);
        if (mismatch !== undefined) {
            this.invalidate(record, mismatch);
            return refused('DENY', mismatch);
        }
        const at = this.time();
        if (at === undefined) {
            const reason = 'the protected authorization clock is unavailable';
            this.invalidate(record, reason);
            return refused('DENY', reason);
        }
        if (record.expiresAt <= at) {
            const reason = 'the protected authorization expired';
            this.invalidate(record, reason);
            return refused('DENY', reason);
        }
        if (typeof input.revalidate !== 'function' || typeof input.operation !== 'function') {
            const reason = 'the protected operation is missing revalidation or execution evidence';
            this.invalidate(record, reason);
            return refused('DENY', reason);
        }
        // Consume synchronously before any await: only one contender can proceed.
        record.state = 'running';
        let evidence;
        try {
            evidence = await input.revalidate(record.binding);
        }
        catch (error) {
            const reason = `protected revalidation failed: ${bounded(error)}`;
            this.invalidate(record, reason);
            return refused('DENY', reason);
        }
        if (!isRecord(evidence)) {
            const reason = 'protected revalidation returned no evidence';
            this.invalidate(record, reason);
            return refused('DENY', reason);
        }
        if (evidence.ok !== true) {
            const status = evidence.status === 'PENDING' ? 'PENDING' : 'DENY';
            const reason = typeof evidence.reason === 'string' && evidence.reason.trim() !== ''
                ? evidence.reason
                : 'protected revalidation refused the operation';
            this.invalidate(record, reason);
            return refused(status, reason);
        }
        const evidenceMismatch = bindingMismatch(record.binding, evidence.binding);
        if (evidenceMismatch !== undefined) {
            const reason = evidenceMismatch.startsWith('the protected')
                ? evidenceMismatch
                : `protected revalidation evidence is incomplete: ${evidenceMismatch}`;
            this.invalidate(record, reason);
            return refused('DENY', reason);
        }
        // Final synchronous checks: revocation or expiry during async revalidation must win.
        if (this.disposed || record.state !== 'running') {
            const reason = record.revokedReason ?? 'the protected authorization was revoked before commit';
            this.invalidate(record, reason);
            return refused('DENY', reason);
        }
        const beforeCommit = this.time();
        if (beforeCommit === undefined) {
            const reason = 'the protected authorization clock is unavailable';
            this.invalidate(record, reason);
            return refused('DENY', reason);
        }
        if (record.expiresAt <= beforeCommit) {
            const reason = 'the protected authorization expired before commit';
            this.invalidate(record, reason);
            return refused('DENY', reason);
        }
        // No await between the checks above and starting the protected operation.
        let value;
        try {
            value = await input.operation(record.binding);
        }
        finally {
            this.finish(record);
        }
        return { ok: true, value };
    }
    /** Revokes every pending or in-flight authorization matching the partial binding. */
    revoke(match, reason = 'protected authorization revoked') {
        let revoked = 0;
        for (const [id, record] of this.entries) {
            if (!matchesRevocation(record.binding, match))
                continue;
            record.state = 'revoked';
            record.revokedReason = reason;
            this.entries.delete(id);
            revoked += 1;
        }
        return revoked;
    }
    /** Revokes everything and refuses all future authorizations and executions. */
    dispose(reason = 'protected executor disposed') {
        if (this.disposed)
            return;
        this.disposed = true;
        this.disposedReason = reason;
        this.revoke(undefined, reason);
    }
}
