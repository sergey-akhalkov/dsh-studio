import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { SessionToolsError } from './errors.js';
import { MAX_DELEGATION_DEPTH, ROOT_SESSION_OPERATIONS, } from './types.js';
const OPERATION_SET = new Set(ROOT_SESSION_OPERATIONS);
const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;
const LEGACY_SPAWNED_SESSION_ID_PATTERN = /^session-ts-[0-9a-f]{24}$/;
const STATE_VERSION = 1;
const PROVENANCE_STATE_VERSION = 1;
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function nonEmptyString(value) {
    return typeof value === 'string' && value.trim() !== '';
}
function positiveInteger(value) {
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}
function nonNegativeInteger(value) {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
function invalid(message) {
    return new SessionToolsError('invalid-request', message);
}
function normalizePendingIntent(value) {
    if (!isRecord(value))
        throw invalid('stored spawn intent is invalid');
    const requestId = value.requestId;
    const callerSessionId = value.callerSessionId;
    const nodeId = value.nodeId;
    const workspaceId = value.workspaceId;
    const reservationSessionId = value.reservationSessionId;
    if (!nonEmptyString(requestId))
        throw invalid('stored spawn intent requestId is invalid');
    if (!nonEmptyString(callerSessionId))
        throw invalid('stored spawn intent callerSessionId is invalid');
    if (!nonEmptyString(nodeId))
        throw invalid('stored spawn intent nodeId is invalid');
    if (!nonEmptyString(workspaceId))
        throw invalid('stored spawn intent workspaceId is invalid');
    if (!nonEmptyString(reservationSessionId)) {
        throw invalid('stored spawn intent reservationSessionId is invalid');
    }
    if (!nonNegativeInteger(value.createdAt)) {
        throw invalid('stored spawn intent createdAt is invalid');
    }
    return {
        requestId: requestId.trim(),
        callerSessionId: callerSessionId.trim(),
        nodeId: nodeId.trim(),
        workspaceId: workspaceId.trim(),
        reservationSessionId: reservationSessionId.trim(),
        createdAt: value.createdAt,
    };
}
function stringList(value, label) {
    if (value === undefined)
        return undefined;
    if (!Array.isArray(value) || value.length === 0)
        throw invalid(`${label} must be a non-empty array`);
    const result = [];
    const seen = new Set();
    for (const item of value) {
        if (!nonEmptyString(item))
            throw invalid(`${label} must contain non-empty strings`);
        const trimmed = item.trim();
        if (seen.has(trimmed))
            throw invalid(`${label} contains a duplicate`);
        seen.add(trimmed);
        result.push(trimmed);
    }
    return result;
}
function operations(value, label) {
    if (!Array.isArray(value) || value.length === 0)
        throw invalid(`${label} must be a non-empty array`);
    const result = new Set();
    for (const item of value) {
        if (typeof item !== 'string' || !OPERATION_SET.has(item)) {
            throw invalid(`${label} contains an unsupported operation`);
        }
        result.add(item);
    }
    return ROOT_SESSION_OPERATIONS.filter((item) => result.has(item));
}
function normalizeLimits(value, label, requireFutureExpiry, now) {
    const maxActiveChildren = value.maxActiveChildren;
    const maxTotalSpawns = value.maxTotalSpawns;
    const remainingDepth = value.remainingDepth;
    if (!positiveInteger(maxActiveChildren)) {
        throw invalid(`${label}.maxActiveChildren must be a positive integer`);
    }
    if (!positiveInteger(maxTotalSpawns)) {
        throw invalid(`${label}.maxTotalSpawns must be a positive integer`);
    }
    if (!nonNegativeInteger(remainingDepth) || remainingDepth > MAX_DELEGATION_DEPTH) {
        throw invalid(`${label}.remainingDepth must be an integer from 0 to ${String(MAX_DELEGATION_DEPTH)}`);
    }
    const rate = value.maxSpawnsPerMinute;
    if (!positiveInteger(rate)) {
        throw invalid(`${label}.maxSpawnsPerMinute must be a positive integer`);
    }
    const expiresAt = value.expiresAt;
    if (!positiveInteger(expiresAt) || (requireFutureExpiry && expiresAt <= now)) {
        throw invalid(`${label}.expiresAt must be a future epoch millisecond`);
    }
    const allowedNodeIds = stringList(value.allowedNodeIds, `${label}.allowedNodeIds`);
    const allowedWorkspaceIds = stringList(value.allowedWorkspaceIds, `${label}.allowedWorkspaceIds`);
    if (allowedNodeIds === undefined)
        throw invalid(`${label}.allowedNodeIds is required`);
    if (allowedWorkspaceIds === undefined)
        throw invalid(`${label}.allowedWorkspaceIds is required`);
    return {
        operations: operations(value.operations, `${label}.operations`),
        allowedNodeIds,
        allowedWorkspaceIds,
        maxActiveChildren,
        maxTotalSpawns,
        maxSpawnsPerMinute: rate,
        remainingDepth,
        expiresAt,
    };
}
function normalizeChildPolicy(value, label, parent, now) {
    if (!isRecord(value))
        throw invalid(`${label} must be an object`);
    const normalized = normalizeLimits(value, label, false, now);
    const expiry = normalized.expiresAt;
    if (expiry <= now)
        throw invalid(`${label}.expiresAt must be in the future`);
    if (expiry > parent.expiresAt) {
        throw invalid(`${label}.expiresAt must not exceed the parent expiry`);
    }
    if (parent.remainingDepth === 0 || normalized.remainingDepth > parent.remainingDepth - 1) {
        throw invalid(`${label}.remainingDepth must be at most parent remainingDepth minus one`);
    }
    if (normalized.allowedNodeIds.some((item) => !parent.allowedNodeIds.includes(item))) {
        throw invalid(`${label}.allowedNodeIds must be a subset of the parent scope`);
    }
    if (normalized.allowedWorkspaceIds.some((item) => !parent.allowedWorkspaceIds.includes(item))) {
        throw invalid(`${label}.allowedWorkspaceIds must be a subset of the parent scope`);
    }
    if (normalized.operations.some((item) => !parent.operations.includes(item))) {
        throw invalid(`${label}.operations must be a subset of the parent operations`);
    }
    if (normalized.maxActiveChildren > parent.maxActiveChildren) {
        throw invalid(`${label}.maxActiveChildren must not exceed the parent limit`);
    }
    if (normalized.maxTotalSpawns > parent.maxTotalSpawns) {
        throw invalid(`${label}.maxTotalSpawns must not exceed the parent limit`);
    }
    if (normalized.maxSpawnsPerMinute > parent.maxSpawnsPerMinute) {
        throw invalid(`${label}.maxSpawnsPerMinute must not exceed the parent rate limit`);
    }
    const childPolicy = value.childPolicy === undefined
        ? undefined
        : normalizeChildPolicy(value.childPolicy, `${label}.childPolicy`, normalized, now);
    return { ...normalized, ...(childPolicy === undefined ? {} : { childPolicy }) };
}
function normalizeTargetPin(value) {
    if (!isRecord(value))
        throw invalid('targetPin must be an object');
    const kind = value.kind;
    if (kind !== 'new' && kind !== 'new_once') {
        throw invalid('targetPin.kind must be new or new_once');
    }
    if (!nonEmptyString(value.workspaceId))
        throw invalid('targetPin.workspaceId is required');
    if (value.agentPreset !== undefined && !nonEmptyString(value.agentPreset)) {
        throw invalid('targetPin.agentPreset must be a non-empty string');
    }
    const workspaceId = value.workspaceId.trim();
    const agentPreset = value.agentPreset === undefined ? undefined : value.agentPreset.trim();
    if (kind === 'new') {
        return {
            kind: 'new',
            workspaceId,
            ...(agentPreset === undefined ? {} : { agentPreset }),
        };
    }
    if (!nonEmptyString(value.sessionId))
        throw invalid('targetPin.sessionId is required for new_once');
    return {
        kind: 'new_once',
        workspaceId,
        ...(agentPreset === undefined ? {} : { agentPreset }),
        sessionId: value.sessionId.trim(),
    };
}
function cloneChildPolicy(policy) {
    const { childPolicy, ...limits } = policy;
    return {
        ...limits,
        operations: [...limits.operations],
        allowedNodeIds: [...limits.allowedNodeIds],
        allowedWorkspaceIds: [...limits.allowedWorkspaceIds],
        ...(childPolicy === undefined ? {} : { childPolicy: cloneChildPolicy(childPolicy) }),
    };
}
function clampChildPolicy(policy, maxExpiry) {
    const expiresAt = Math.min(policy.expiresAt, maxExpiry);
    return {
        ...cloneChildPolicy(policy),
        expiresAt,
        ...(policy.childPolicy === undefined
            ? {}
            : { childPolicy: clampChildPolicy(policy.childPolicy, expiresAt) }),
    };
}
function grantView(grant, reservedSpawns) {
    const { spawnTimes: _spawnTimes, totalSpawns, childPolicy, ...limits } = grant;
    return {
        ...limits,
        operations: [...limits.operations],
        allowedNodeIds: [...limits.allowedNodeIds],
        allowedWorkspaceIds: [...limits.allowedWorkspaceIds],
        foreignSessionIds: [...grant.foreignSessionIds],
        ...(childPolicy === undefined ? {} : { childPolicy: cloneChildPolicy(childPolicy) }),
        totalSpawns,
        reservedSpawns,
    };
}
function policyView(policy) {
    const { childPolicy, ...rest } = policy;
    return {
        ...rest,
        operations: [...rest.operations],
        allowedNodeIds: [...rest.allowedNodeIds],
        allowedWorkspaceIds: [...rest.allowedWorkspaceIds],
        ...(rest.targetPin.kind === 'new_once'
            ? { targetPin: { ...rest.targetPin } }
            : { targetPin: { ...rest.targetPin } }),
        ...(childPolicy === undefined ? {} : { childPolicy: cloneChildPolicy(childPolicy) }),
    };
}
function normalizePolicy(value, now, requireFutureExpiry) {
    if (!isRecord(value))
        throw invalid('automation policy must be an object');
    if (!nonEmptyString(value.taskId))
        throw invalid('taskId is required');
    const targetPin = normalizeTargetPin(value.targetPin);
    if (!positiveInteger(value.grantTtlMs))
        throw invalid('grantTtlMs must be a positive integer');
    const base = normalizeLimits(value, 'policy', requireFutureExpiry, now);
    const childPolicy = value.childPolicy === undefined
        ? undefined
        : normalizeChildPolicy(value.childPolicy, 'policy.childPolicy', base, now);
    return {
        taskId: value.taskId.trim(),
        targetPin,
        ...base,
        grantTtlMs: value.grantTtlMs,
        ...(childPolicy === undefined ? {} : { childPolicy }),
    };
}
function normalizeStoredPolicy(value) {
    if (!isRecord(value))
        throw invalid('stored policy must be an object');
    if (typeof value.suspended !== 'boolean')
        throw invalid('stored policy suspense is invalid');
    if (!nonNegativeInteger(value.approvedAt) || !nonNegativeInteger(value.createdAt)) {
        throw invalid('stored policy timestamps are invalid');
    }
    if (value.suspendedReason !== undefined && typeof value.suspendedReason !== 'string') {
        throw invalid('stored policy suspension reason is invalid');
    }
    const normalized = normalizePolicy(value, 0, false);
    return {
        ...normalized,
        suspended: value.suspended,
        ...(value.suspendedReason === undefined ? {} : { suspendedReason: value.suspendedReason }),
        approvedAt: value.approvedAt,
        createdAt: value.createdAt,
    };
}
export class SessionSpawnAuthority {
    now;
    statePath;
    managedChildrenPath;
    profileId;
    instanceId;
    grants = new Map();
    requests = new Map();
    lineages = new Map();
    activeChildrenByCaller = new Map();
    childVersions = new Map();
    childVersion = 0;
    policies = new Map();
    policyStoreError;
    guardActive = false;
    guardVerifier;
    managedChildrenError;
    managedChildren = new Set();
    pendingIntents = new Map();
    provenanceStoreCorrupt = false;
    disposed = false;
    constructor(options = {}) {
        this.now = options.now ?? Date.now;
        this.statePath = options.statePath === undefined ? undefined : resolve(options.statePath);
        this.managedChildrenPath =
            options.managedChildrenPath === undefined ? undefined : resolve(options.managedChildrenPath);
        this.profileId = nonEmptyString(options.profileId) ? options.profileId.trim() : 'default';
        this.instanceId = nonEmptyString(options.instanceId) ? options.instanceId.trim() : 'default';
        this.loadPolicies();
        this.loadProvenance();
    }
    assertPolicyStore() {
        if (this.policyStoreError !== undefined) {
            throw new SessionToolsError(this.policyStoreError, 'owner Automation policy state is unavailable');
        }
    }
    persistPolicies() {
        if (this.statePath === undefined)
            return;
        try {
            mkdirSync(dirname(this.statePath), { recursive: true });
            const temp = `${this.statePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
            const stored = {
                version: STATE_VERSION,
                policies: [...this.policies.values()].map((policy) => policyView(policy)),
            };
            writeFileSync(temp, `${JSON.stringify(stored)}\n`, 'utf8');
            renameSync(temp, this.statePath);
        }
        catch (error) {
            throw new SessionToolsError('policy-state-persist-failed', error instanceof Error ? error.message : 'policy state could not be persisted', { cause: error });
        }
    }
    loadPolicies() {
        if (this.statePath === undefined || !existsSync(this.statePath))
            return;
        let loaded;
        try {
            const parsed = JSON.parse(readFileSync(this.statePath, 'utf8'));
            if (!isRecord(parsed) ||
                parsed.version !== STATE_VERSION ||
                !Array.isArray(parsed.policies)) {
                throw invalid('unsupported policy state');
            }
            loaded = parsed.policies.map((entry) => normalizeStoredPolicy(entry));
            const seen = new Set();
            for (const policy of loaded) {
                if (seen.has(policy.taskId))
                    throw invalid('duplicate policy task id');
                seen.add(policy.taskId);
            }
        }
        catch (error) {
            this.policies.clear();
            this.policyStoreError = 'policy-state-corrupt';
            void error;
            return;
        }
        let changed = false;
        for (const policy of loaded) {
            const suspended = policy.suspended
                ? policy
                : { ...policy, suspended: true, suspendedReason: 'host-start' };
            if (!suspended.suspended || suspended.suspendedReason !== policy.suspendedReason)
                changed = true;
            this.policies.set(suspended.taskId, suspended);
        }
        if (changed) {
            try {
                this.persistPolicies();
            }
            catch {
                this.policies.clear();
                this.policyStoreError = 'policy-state-persist-failed';
            }
        }
    }
    persistProvenance() {
        const path = this.managedChildrenPath;
        if (path === undefined)
            return;
        if (this.provenanceStoreCorrupt) {
            this.managedChildrenError = 'managed-child-state-persist-failed';
            throw new SessionToolsError('managed-child-state-persist-failed', 'managed-child provenance state is corrupt; repair it while the Host is stopped');
        }
        try {
            mkdirSync(dirname(path), { recursive: true });
            const temp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
            const stored = {
                version: PROVENANCE_STATE_VERSION,
                children: [...this.managedChildren],
                pending: [...this.pendingIntents.values()],
            };
            writeFileSync(temp, `${JSON.stringify(stored)}\n`, 'utf8');
            renameSync(temp, path);
        }
        catch (error) {
            this.managedChildrenError = 'managed-child-state-persist-failed';
            throw new SessionToolsError('managed-child-state-persist-failed', error instanceof Error
                ? error.message
                : 'managed-child provenance state could not be persisted', { cause: error });
        }
    }
    loadProvenance() {
        const path = this.managedChildrenPath;
        if (path === undefined || !existsSync(path))
            return;
        try {
            const parsed = JSON.parse(readFileSync(path, 'utf8'));
            if (!isRecord(parsed) ||
                parsed.version !== PROVENANCE_STATE_VERSION ||
                !Array.isArray(parsed.children) ||
                !Array.isArray(parsed.pending)) {
                throw invalid('unsupported managed-child provenance state');
            }
            const children = new Set();
            for (const entry of parsed.children) {
                if (!nonEmptyString(entry))
                    throw invalid('stored child session id is invalid');
                const sessionId = entry.trim();
                if (children.has(sessionId))
                    throw invalid('duplicate stored child session id');
                children.add(sessionId);
            }
            const pending = new Map();
            for (const entry of parsed.pending) {
                const intent = normalizePendingIntent(entry);
                if (pending.has(intent.requestId))
                    throw invalid('duplicate stored spawn intent');
                pending.set(intent.requestId, intent);
            }
            this.managedChildren.clear();
            for (const sessionId of children)
                this.managedChildren.add(sessionId);
            this.pendingIntents.clear();
            for (const [requestId, intent] of pending)
                this.pendingIntents.set(requestId, intent);
            if (pending.size > 0)
                this.managedChildrenError = 'managed-child-state-pending';
        }
        catch {
            this.managedChildren.clear();
            this.pendingIntents.clear();
            this.provenanceStoreCorrupt = true;
            this.managedChildrenError = 'managed-child-state-corrupt';
        }
    }
    normalizedGrant(input) {
        if (!isRecord(input))
            throw invalid('grant request must be an object');
        if (!nonEmptyString(input.sessionId))
            throw invalid('sessionId is required');
        for (const field of ['profileId', 'instanceId', 'campaign']) {
            if (input[field] !== undefined && !nonEmptyString(input[field])) {
                throw invalid(`${field} must be a non-empty string`);
            }
        }
        const foreignSessionIds = input.foreignSessionIds === undefined ||
            (Array.isArray(input.foreignSessionIds) && input.foreignSessionIds.length === 0)
            ? []
            : (stringList(input.foreignSessionIds, 'foreignSessionIds') ?? []);
        const base = normalizeLimits(input, 'grant', true, this.now());
        const childPolicy = input.childPolicy === undefined
            ? undefined
            : normalizeChildPolicy(input.childPolicy, 'grant.childPolicy', base, this.now());
        return {
            sessionId: input.sessionId.trim(),
            profileId: this.profileId,
            instanceId: this.instanceId,
            ...(nonEmptyString(input.campaign) ? { campaign: input.campaign.trim() } : {}),
            foreignSessionIds,
            ...(childPolicy === undefined ? {} : { childPolicy }),
            ...base,
            source: 'owner',
        };
    }
    activeGrant(sessionId) {
        const grant = this.grants.get(sessionId);
        if (grant === undefined) {
            throw new SessionToolsError('grant-required', 'the calling session has no root-session grant');
        }
        if (grant.revoked) {
            throw new SessionToolsError('grant-revoked', 'the calling session grant was revoked');
        }
        const now = this.now();
        if (grant.expiresAt <= now) {
            throw new SessionToolsError('grant-expired', 'the calling session grant expired');
        }
        if (grant.taskId !== undefined && (grant.source === 'automation' || grant.source === 'child')) {
            if (!this.isGuardActive()) {
                throw new SessionToolsError('schedule-guard-unavailable', 'the Schedule guard is inactive; Automation grants are unavailable');
            }
            if (this.policyStoreError !== undefined) {
                throw new SessionToolsError(this.policyStoreError, 'owner Automation policy state is unavailable');
            }
            const policy = this.policies.get(grant.taskId);
            if (policy === undefined || policy.suspended) {
                throw new SessionToolsError('policy-suspended', 'the Automation policy for this grant is not active');
            }
            if (policy.expiresAt <= now) {
                throw new SessionToolsError('grant-expired', 'the Automation policy expired');
            }
        }
        return grant;
    }
    revokeGrantsForTask(taskId) {
        const affected = new Set();
        for (const [sessionId, grant] of this.grants) {
            if (grant.taskId === taskId && (grant.source === 'automation' || grant.source === 'child')) {
                affected.add(sessionId);
            }
        }
        let changed = true;
        while (changed) {
            changed = false;
            for (const [sessionId, grant] of this.grants) {
                if (grant.parentSessionId !== undefined &&
                    affected.has(grant.parentSessionId) &&
                    !affected.has(sessionId)) {
                    affected.add(sessionId);
                    changed = true;
                }
            }
        }
        for (const sessionId of affected) {
            const grant = this.grants.get(sessionId);
            if (grant !== undefined && !grant.revoked) {
                this.grants.set(sessionId, { ...grant, revoked: true });
            }
        }
    }
    revokeAllAutomationGrants() {
        const tasks = new Set();
        for (const grant of this.grants.values()) {
            if (grant.taskId !== undefined &&
                (grant.source === 'automation' || grant.source === 'child')) {
                tasks.add(grant.taskId);
            }
        }
        for (const taskId of tasks)
            this.revokeGrantsForTask(taskId);
    }
    reservedCount(callerSessionId) {
        let count = 0;
        for (const request of this.requests.values()) {
            if (request.callerSessionId === callerSessionId &&
                (request.status === 'reserved' || request.status === 'unknown')) {
                count += 1;
            }
        }
        return count;
    }
    viewOf(grant) {
        return grantView(grant, this.reservedCount(grant.sessionId));
    }
    childrenVersion() {
        return this.childVersion;
    }
    syncActiveChildren(callerSessionId, activeSessionIds, baseVersion) {
        const active = new Set(activeSessionIds);
        const current = this.activeChildrenByCaller.get(callerSessionId);
        if (baseVersion !== undefined && current !== undefined) {
            for (const sessionId of current) {
                if ((this.childVersions.get(sessionId) ?? 0) > baseVersion)
                    active.add(sessionId);
            }
        }
        this.activeChildrenByCaller.set(callerSessionId, active);
    }
    grant(input) {
        this.assertNotDisposed();
        const normalized = this.normalizedGrant(input);
        const grant = {
            ...normalized,
            revoked: false,
            createdAt: this.now(),
            totalSpawns: 0,
            spawnTimes: [],
        };
        this.grants.set(grant.sessionId, grant);
        return this.viewOf(grant);
    }
    revoke(sessionId) {
        this.assertNotDisposed();
        const grant = this.grants.get(sessionId);
        if (grant === undefined)
            return false;
        if (grant.revoked)
            return false;
        this.grants.set(sessionId, { ...grant, revoked: true });
        return true;
    }
    getGrant(sessionId) {
        const grant = this.grants.get(sessionId);
        return grant === undefined ? undefined : this.viewOf(grant);
    }
    getActiveGrant(sessionId) {
        const grant = this.grants.get(sessionId);
        if (grant === undefined || grant.revoked || grant.expiresAt <= this.now())
            return undefined;
        return this.viewOf(grant);
    }
    hasActiveGrant(sessionId) {
        return this.getActiveGrant(sessionId) !== undefined;
    }
    nowMs() {
        return this.now();
    }
    isDisposed() {
        return this.disposed;
    }
    isManagedChild(sessionId) {
        return (this.lineages.has(sessionId) ||
            this.managedChildren.has(sessionId) ||
            LEGACY_SPAWNED_SESSION_ID_PATTERN.test(sessionId));
    }
    managedChildStateError() {
        return this.managedChildrenError;
    }
    listGrants() {
        return [...this.grants.values()].map((grant) => this.viewOf(grant));
    }
    lineageOf(sessionId) {
        return this.lineages.get(sessionId);
    }
    lineageChildren(sessionId) {
        return [...this.lineages.values()].filter((record) => record.parentSessionId === sessionId);
    }
    isDescendantOf(sessionId, ancestorId) {
        let current = sessionId;
        for (let depth = 0; depth <= MAX_DELEGATION_DEPTH + 1; depth += 1) {
            const relation = this.lineages.get(current);
            if (relation === undefined)
                return false;
            if (relation.parentSessionId === ancestorId)
                return true;
            current = relation.parentSessionId;
        }
        return false;
    }
    authorizeSessionOperation(callerSessionId, operation, targetSessionId) {
        const grant = this.activeGrant(callerSessionId);
        if (!grant.operations.includes(operation)) {
            throw new SessionToolsError('operation-not-allowed', `grant does not allow ${operation} operations`);
        }
        if (!this.isDescendantOf(targetSessionId, callerSessionId) &&
            !grant.foreignSessionIds.includes(targetSessionId)) {
            throw new SessionToolsError('not-session-owner', 'the target session is outside the caller grant ownership and explicit session scope');
        }
        return this.viewOf(grant);
    }
    reserveSpawn(input) {
        this.assertNotDisposed();
        if (!isRecord(input))
            throw invalid('spawn request must be an object');
        if (!nonEmptyString(input.callerSessionId))
            throw invalid('callerSessionId is required');
        if (!nonEmptyString(input.requestId) || !REQUEST_ID_PATTERN.test(input.requestId)) {
            throw invalid('requestId is invalid');
        }
        if (!nonEmptyString(input.nodeId))
            throw invalid('nodeId is required');
        if (!nonEmptyString(input.workspaceId))
            throw invalid('workspaceId is required');
        if (input.agentPreset !== undefined && !nonEmptyString(input.agentPreset)) {
            throw invalid('agentPreset must be a non-empty string');
        }
        if (!nonNegativeInteger(input.activeChildren)) {
            throw invalid('activeChildren must be a non-negative integer');
        }
        const callerSessionId = input.callerSessionId.trim();
        const nodeId = input.nodeId.trim();
        const workspaceId = input.workspaceId.trim();
        const agentPreset = input.agentPreset === undefined ? undefined : input.agentPreset.trim();
        const fingerprint = JSON.stringify([callerSessionId, nodeId, workspaceId, agentPreset ?? null]);
        const existing = this.requests.get(input.requestId);
        if (existing !== undefined) {
            if (existing.fingerprint !== fingerprint) {
                throw new SessionToolsError('request-id-conflict', 'requestId was already used for another spawn command');
            }
            if (existing.status === 'reserved') {
                return {
                    kind: 'replay',
                    outcome: {
                        requestId: input.requestId,
                        sessionId: existing.sessionId,
                        outcome: 'unknown',
                        code: 'delivery-unknown',
                        message: 'the spawn request is still in flight',
                    },
                };
            }
            return { kind: 'replay', outcome: existing.outcome };
        }
        const grant = this.activeGrant(callerSessionId);
        if (!grant.operations.includes('spawn')) {
            throw new SessionToolsError('operation-not-allowed', 'grant does not allow spawn operations');
        }
        if (!grant.allowedNodeIds.includes(nodeId) ||
            !grant.allowedWorkspaceIds.includes(workspaceId)) {
            throw new SessionToolsError('target-not-allowed', 'target PC or workspace is outside the grant scope');
        }
        const now = this.now();
        grant.spawnTimes.splice(0, grant.spawnTimes.findIndex((time) => time > now - 60_000) === -1
            ? grant.spawnTimes.length
            : grant.spawnTimes.findIndex((time) => time > now - 60_000));
        const tracked = this.activeChildrenByCaller.get(callerSessionId);
        const activeChildren = tracked === undefined ? input.activeChildren : Math.max(input.activeChildren, tracked.size);
        if (activeChildren + this.reservedCount(callerSessionId) >= grant.maxActiveChildren) {
            throw new SessionToolsError('quota-exhausted', 'the active-children limit is exhausted');
        }
        if (grant.totalSpawns >= grant.maxTotalSpawns) {
            throw new SessionToolsError('quota-exhausted', 'the total-spawn limit is exhausted');
        }
        if (grant.spawnTimes.length >= grant.maxSpawnsPerMinute) {
            throw new SessionToolsError('quota-exhausted', 'the spawn rate limit is exhausted');
        }
        const sessionId = `session-ts-${createHash('sha256')
            .update(JSON.stringify([
            'session-tools',
            this.profileId,
            this.instanceId,
            callerSessionId,
            input.requestId,
        ]))
            .digest('hex')
            .slice(0, 24)}`;
        if (this.pendingIntents.has(input.requestId)) {
            throw new SessionToolsError('managed-child-state-pending', 'a previous spawn intent for this request is unresolved');
        }
        this.pendingIntents.set(input.requestId, {
            requestId: input.requestId,
            callerSessionId,
            nodeId,
            workspaceId,
            reservationSessionId: sessionId,
            createdAt: now,
        });
        try {
            this.persistProvenance();
        }
        catch (error) {
            this.pendingIntents.delete(input.requestId);
            throw error;
        }
        const record = {
            requestId: input.requestId,
            fingerprint,
            callerSessionId,
            nodeId,
            workspaceId,
            ...(agentPreset === undefined ? {} : { agentPreset }),
            sessionId,
            reservedAt: now,
            ...(grant.childPolicy === undefined ? {} : { childPolicy: grant.childPolicy }),
            status: 'reserved',
        };
        this.requests.set(input.requestId, record);
        grant.totalSpawns += 1;
        grant.spawnTimes.push(now);
        return {
            kind: 'reserved',
            reservation: {
                requestId: input.requestId,
                callerSessionId,
                sessionId,
                nodeId,
                workspaceId,
                ...(agentPreset === undefined ? {} : { agentPreset }),
                activeChildren: input.activeChildren,
            },
        };
    }
    completeSpawn(requestId, completion) {
        this.assertNotDisposed();
        if (!nonEmptyString(requestId))
            throw invalid('requestId is required');
        if (!isRecord(completion))
            throw invalid('spawn completion must be an object');
        if (completion.outcome !== 'accepted' &&
            completion.outcome !== 'refused' &&
            completion.outcome !== 'unknown') {
            throw invalid('spawn completion outcome is invalid');
        }
        const record = this.requests.get(requestId);
        if (record === undefined) {
            throw new SessionToolsError('invalid-request', 'spawn request was not reserved');
        }
        if (record.status !== 'reserved') {
            if (record.outcome !== undefined)
                return record.outcome;
            throw new SessionToolsError('invalid-request', 'spawn request has no recorded outcome');
        }
        const grant = this.grants.get(record.callerSessionId);
        if (completion.outcome === 'accepted') {
            if (completion.sessionId !== undefined && !nonEmptyString(completion.sessionId)) {
                throw invalid('accepted spawn sessionId must be a non-empty string');
            }
            const sessionId = completion.sessionId === undefined ? record.sessionId : completion.sessionId.trim();
            const now = this.now();
            const lineage = {
                sessionId,
                parentSessionId: record.callerSessionId,
                nodeId: record.nodeId,
                workspaceId: record.workspaceId,
                ...(grant?.campaign === undefined ? {} : { campaign: grant.campaign }),
                ...(grant?.taskId === undefined ? {} : { taskId: grant.taskId }),
                requestId,
                createdAt: now,
            };
            this.lineages.set(sessionId, lineage);
            this.managedChildren.add(sessionId);
            this.pendingIntents.delete(requestId);
            try {
                this.persistProvenance();
            }
            catch {
                // The accepted child remains in memory; fail-closed state and the persisted intent survive restart.
            }
            if (grant !== undefined) {
                let active = this.activeChildrenByCaller.get(record.callerSessionId);
                if (active === undefined) {
                    active = new Set();
                    this.activeChildrenByCaller.set(record.callerSessionId, active);
                }
                active.add(sessionId);
                this.childVersion += 1;
                this.childVersions.set(sessionId, this.childVersion);
            }
            let childCanSpawn = false;
            const childPolicy = record.childPolicy !== undefined && grant !== undefined
                ? clampChildPolicy(record.childPolicy, grant.expiresAt)
                : undefined;
            if (childPolicy !== undefined &&
                grant !== undefined &&
                !grant.revoked &&
                grant.remainingDepth > 0 &&
                grant.expiresAt > now &&
                childPolicy.expiresAt > now &&
                childPolicy.remainingDepth <= grant.remainingDepth - 1) {
                if (record.nodeId === 'local' && !this.grants.has(sessionId)) {
                    const child = childPolicy;
                    const childGrant = {
                        sessionId,
                        profileId: grant.profileId,
                        instanceId: grant.instanceId,
                        ...(grant.campaign === undefined ? {} : { campaign: grant.campaign }),
                        ...(grant.taskId === undefined ? {} : { taskId: grant.taskId }),
                        foreignSessionIds: [],
                        parentSessionId: grant.sessionId,
                        source: 'child',
                        ...(child.childPolicy === undefined ? {} : { childPolicy: child.childPolicy }),
                        ...child,
                        revoked: false,
                        createdAt: now,
                        totalSpawns: 0,
                        spawnTimes: [],
                    };
                    this.grants.set(sessionId, childGrant);
                    childCanSpawn = true;
                }
                else if (record.nodeId !== 'local') {
                    // The owning target Host records the delegated child grant for a remote spawn.
                    childCanSpawn = true;
                }
            }
            const outcome = {
                requestId,
                sessionId,
                outcome: 'accepted',
                ...(completion.agentPreset === undefined ? {} : { agentPreset: completion.agentPreset }),
                lineage,
                childCanSpawn,
            };
            record.status = 'accepted';
            record.outcome = outcome;
            return outcome;
        }
        if (completion.outcome === 'refused') {
            if (grant !== undefined) {
                if (grant.totalSpawns > 0)
                    grant.totalSpawns -= 1;
                const index = grant.spawnTimes.lastIndexOf(record.reservedAt);
                if (index >= 0)
                    grant.spawnTimes.splice(index, 1);
            }
            const outcome = {
                requestId,
                sessionId: record.sessionId,
                outcome: 'refused',
                code: completion.code ?? 'create-refused',
                message: completion.message ?? 'root session creation was refused',
            };
            record.status = 'refused';
            record.outcome = outcome;
            this.pendingIntents.delete(requestId);
            try {
                this.persistProvenance();
            }
            catch {
                // Fail-closed state remains until the stale pending intent is repaired.
            }
            return outcome;
        }
        this.managedChildrenError = 'managed-child-state-uncertain';
        const outcome = {
            requestId,
            sessionId: completion.sessionId === undefined ? record.sessionId : completion.sessionId,
            outcome: 'unknown',
            code: completion.code ?? 'delivery-unknown',
            message: completion.message ?? 'root session creation outcome is unknown',
        };
        record.status = 'unknown';
        record.outcome = outcome;
        return outcome;
    }
    setGuardActive(active) {
        this.assertNotDisposed();
        if (active) {
            this.guardActive = true;
            return;
        }
        this.guardActive = false;
        this.revokeAllAutomationGrants();
        if (this.policyStoreError !== undefined)
            return;
        let changed = false;
        const previous = new Map(this.policies);
        for (const [taskId, policy] of this.policies) {
            if (!policy.suspended) {
                this.policies.set(taskId, {
                    ...policy,
                    suspended: true,
                    suspendedReason: 'guard-unavailable',
                });
                changed = true;
            }
        }
        if (!changed)
            return;
        try {
            this.persistPolicies();
        }
        catch {
            this.policies.clear();
            for (const [taskId, policy] of previous)
                this.policies.set(taskId, policy);
            this.policyStoreError = 'policy-state-persist-failed';
        }
    }
    setGuardVerifier(verifier) {
        this.guardVerifier = verifier;
    }
    isGuardActive() {
        if (!this.guardActive)
            return false;
        if (this.guardVerifier !== undefined && !this.guardVerifier()) {
            this.setGuardActive(false);
            return false;
        }
        return true;
    }
    setPolicy(input) {
        this.assertNotDisposed();
        this.assertPolicyStore();
        if (!this.isGuardActive()) {
            throw new SessionToolsError('schedule-guard-unavailable', 'the Schedule edit guard is not installed; Automation policies are inactive');
        }
        const now = this.now();
        const normalized = normalizePolicy(input, now, true);
        const record = {
            ...normalized,
            suspended: false,
            approvedAt: now,
            createdAt: now,
        };
        const previous = this.policies.get(record.taskId);
        this.policies.set(record.taskId, record);
        try {
            this.persistPolicies();
        }
        catch (error) {
            if (previous === undefined)
                this.policies.delete(record.taskId);
            else
                this.policies.set(record.taskId, previous);
            throw error;
        }
        this.revokeGrantsForTask(record.taskId);
        return policyView(record);
    }
    approvePolicy(taskId) {
        this.assertNotDisposed();
        this.assertPolicyStore();
        if (!this.isGuardActive()) {
            throw new SessionToolsError('schedule-guard-unavailable', 'the Schedule edit guard is not installed; Automation policies are inactive');
        }
        if (!nonEmptyString(taskId))
            throw invalid('taskId is required');
        const policy = this.policies.get(taskId);
        if (policy === undefined) {
            throw new SessionToolsError('policy-not-found', `Automation policy ${taskId} does not exist`);
        }
        const now = this.now();
        if (policy.expiresAt <= now) {
            throw new SessionToolsError('policy-expired', 'the Automation policy already expired');
        }
        const updated = {
            ...policy,
            suspended: false,
            approvedAt: now,
        };
        delete updated.suspendedReason;
        this.policies.set(taskId, updated);
        try {
            this.persistPolicies();
        }
        catch (error) {
            this.policies.set(taskId, policy);
            throw error;
        }
        return policyView(updated);
    }
    suspendPolicy(taskId, reason) {
        this.assertNotDisposed();
        this.assertPolicyStore();
        if (!nonEmptyString(taskId))
            throw invalid('taskId is required');
        const policy = this.policies.get(taskId);
        if (policy === undefined) {
            throw new SessionToolsError('policy-not-found', `Automation policy ${taskId} does not exist`);
        }
        const updated = {
            ...policy,
            suspended: true,
            ...(reason === undefined ? {} : { suspendedReason: reason }),
        };
        this.policies.set(taskId, updated);
        this.revokeGrantsForTask(taskId);
        // Keep the in-memory suspension when a durable write fails: the guard must
        // stay fail-closed until the state is repaired or reloaded.
        this.persistPolicies();
        return policyView(updated);
    }
    clearPolicy(taskId) {
        this.assertNotDisposed();
        this.assertPolicyStore();
        const policy = this.policies.get(taskId);
        if (policy === undefined)
            return false;
        this.policies.delete(taskId);
        try {
            this.persistPolicies();
        }
        catch (error) {
            this.policies.set(taskId, policy);
            throw error;
        }
        this.revokeGrantsForTask(taskId);
        return true;
    }
    getPolicy(taskId) {
        if (this.policyStoreError !== undefined)
            return undefined;
        const policy = this.policies.get(taskId);
        return policy === undefined ? undefined : policyView(policy);
    }
    listPolicies() {
        if (this.policyStoreError !== undefined)
            return [];
        return [...this.policies.values()].map((policy) => policyView(policy));
    }
    attachAutomationGrant(request) {
        this.assertNotDisposed();
        if (this.policyStoreError !== undefined) {
            throw new SessionToolsError(this.policyStoreError, 'owner Automation policy state is unavailable');
        }
        if (!this.isGuardActive())
            return undefined;
        if (!nonEmptyString(request.taskId) ||
            !nonEmptyString(request.sessionId) ||
            !nonEmptyString(request.occurrenceKey)) {
            throw invalid('taskId, sessionId and occurrenceKey are required');
        }
        const policy = this.policies.get(request.taskId);
        if (policy === undefined)
            return undefined;
        if (policy.suspended)
            return undefined;
        const existing = this.grants.get(request.sessionId);
        if (existing !== undefined) {
            if (existing.source === 'automation') {
                if (existing.occurrenceKey === request.occurrenceKey)
                    return this.viewOf(existing);
            }
            else if (!existing.revoked) {
                return this.viewOf(existing);
            }
        }
        const now = this.now();
        if (policy.expiresAt <= now)
            return undefined;
        const ttlExpiry = now + policy.grantTtlMs;
        const expiresAt = Math.min(ttlExpiry, policy.expiresAt);
        if (expiresAt <= now)
            return undefined;
        const childPolicy = policy.childPolicy === undefined ? undefined : clampChildPolicy(policy.childPolicy, expiresAt);
        const grant = {
            sessionId: request.sessionId,
            profileId: this.profileId,
            instanceId: this.instanceId,
            campaign: `schedule:${policy.taskId}`,
            taskId: policy.taskId,
            foreignSessionIds: [],
            source: 'automation',
            occurrenceKey: request.occurrenceKey,
            ...(childPolicy === undefined ? {} : { childPolicy }),
            operations: policy.operations,
            allowedNodeIds: policy.allowedNodeIds,
            allowedWorkspaceIds: policy.allowedWorkspaceIds,
            maxActiveChildren: policy.maxActiveChildren,
            maxTotalSpawns: policy.maxTotalSpawns,
            maxSpawnsPerMinute: policy.maxSpawnsPerMinute,
            remainingDepth: policy.remainingDepth,
            expiresAt,
            revoked: false,
            createdAt: now,
            totalSpawns: 0,
            spawnTimes: [],
        };
        this.grants.set(grant.sessionId, grant);
        return this.viewOf(grant);
    }
    dispose() {
        this.disposed = true;
        this.guardActive = false;
        this.grants.clear();
        this.requests.clear();
        this.lineages.clear();
        this.managedChildren.clear();
        this.pendingIntents.clear();
        this.activeChildrenByCaller.clear();
        this.childVersions.clear();
    }
    assertNotDisposed() {
        if (this.disposed) {
            throw new SessionToolsError('session-service-unavailable', 'the session spawn authority is disposed');
        }
    }
}
