import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { ProtectedExecutionHost, signProtectedStore, } from '../protected-execution-host.js';
import { LeaseManager } from './leases.js';
import { ProjectionStore } from './projections.js';
const MAX_REASON = 300;
function bounded(reason) {
    return reason.length <= MAX_REASON ? reason : reason.slice(0, MAX_REASON);
}
function refusal(status, code, retryable, reason) {
    return Object.freeze({ ok: false, status, code, retryable, reason: bounded(reason) });
}
function pending(code, reason) {
    return refusal('PENDING', code, true, reason);
}
function errorText(error) {
    return bounded(error instanceof Error ? error.message : String(error));
}
function normalizeAuxiliaryWorkspaces(workspace, auxiliary) {
    if (auxiliary === undefined)
        return [];
    return [...new Set(auxiliary.filter((entry) => entry !== '' && entry !== workspace))].sort();
}
function coordinatorContextKey(workspace, auxiliary) {
    return [workspace, ...auxiliary].join('\u0000');
}
/**
 * Live two-phase guard for protected Workflows side effects.
 *
 * Phase 1 (`prepareProtected`) evaluates the existing gate, takes a real
 * per-workspace lease, seeds one exact ALLOW decision in a ProjectionStore and
 * asks ProtectedExecutionHost for a one-time authorization. Phase 2
 * (`executeProtected`) re-reads and verifies freshly signed store evidence under
 * the same lease lock before invoking the side effect at most once.
 */
export class ProtectedActionCoordinator {
    options;
    contexts = new Map();
    managers = new Map();
    ownerId;
    now;
    disposed = false;
    constructor(options) {
        if (typeof options.observe !== 'function') {
            throw new TypeError('protected coordinator needs an observe callback');
        }
        this.options = options;
        this.ownerId = options.ownerId ?? `workflows-host:${String(process.pid)}:${randomUUID()}`;
        this.now = options.now ?? Date.now;
    }
    dispose(reason = 'protected action coordinator disposed') {
        if (this.disposed)
            return;
        this.disposed = true;
        for (const context of this.contexts.values())
            context.host.dispose(reason);
        this.contexts.clear();
        this.managers.clear();
    }
    async prepareProtected(request) {
        if (this.disposed)
            return refusal('DENY', 'disposed', false, 'protected coordinator is disposed');
        const decision = await this.evaluateGate(request);
        if (!decision.ok)
            return decision;
        if (this.disposed)
            return refusal('DENY', 'disposed', false, 'protected coordinator is disposed');
        return await this.prepareAllowed(request);
    }
    async executeProtected(prepared, run, refTransition) {
        const context = this.contexts.get(prepared.contextKey);
        if (context === undefined || this.disposed) {
            return refusal('DENY', 'disposed', false, 'protected coordinator is disposed');
        }
        try {
            const outcome = await context.host.execute({
                authorizationId: prepared.authorizationId,
                binding: prepared.binding,
                lease: prepared.lease,
                ...(prepared.refUpdates.length === 0 ? {} : { refUpdates: prepared.refUpdates }),
                ...(refTransition === undefined ? {} : { refTransition }),
                operation: run,
            });
            if (outcome.ok) {
                await context.leases.release(prepared.lease).catch(() => false);
                return { ok: true, value: outcome.value };
            }
            if (outcome.code === 'authorization-invalid') {
                // Another contender consumed this authorization; keep the lease the
                // winning execution is still holding.
                return outcome;
            }
            await context.leases.release(prepared.lease).catch(() => false);
            return outcome;
        }
        catch (error) {
            await context.leases.release(prepared.lease).catch(() => false);
            throw error;
        }
    }
    async runProtected(request) {
        const prepared = await this.prepareProtected(request);
        if (!prepared.ok)
            return prepared;
        return await this.executeProtected(prepared.prepared, request.run, request.refTransition);
    }
    /** Revoke an unexecuted authorization and release its lease. */
    async abandonPrepared(prepared, reason = 'protected authorization abandoned') {
        const context = this.contexts.get(prepared.contextKey);
        if (context === undefined)
            return;
        context.host.revoke({
            workspace: prepared.binding.workspace,
            session: prepared.binding.session,
            callId: prepared.binding.callId,
            operation: prepared.binding.operation,
            operationFingerprint: prepared.binding.operationFingerprint,
        }, reason);
        await context.leases.release(prepared.lease).catch(() => false);
    }
    async evaluateGate(request) {
        if (this.disposed) {
            return refusal('DENY', 'disposed', false, 'protected coordinator is disposed');
        }
        let decision;
        try {
            decision = await request.gate();
        }
        catch (error) {
            return refusal('DENY', 'decision-unavailable', false, `the protected gate failed: ${errorText(error)}`);
        }
        if (this.disposed) {
            return refusal('DENY', 'disposed', false, 'protected coordinator is disposed');
        }
        if (typeof decision !== 'object' || decision === null || typeof decision.allow !== 'boolean') {
            return refusal('DENY', 'decision-unavailable', false, 'the protected gate returned no decision');
        }
        if (decision.allow === true)
            return { ok: true };
        return refusal(decision.status ?? 'DENY', decision.code ?? 'decision-denied', decision.retryable ?? false, decision.reason.trim() === ''
            ? 'the protected decision denied the operation'
            : decision.reason);
    }
    async prepareAllowed(request) {
        const workspace = request.workspace;
        if (this.disposed)
            return refusal('DENY', 'disposed', false, 'protected coordinator is disposed');
        if (request.unresolved === true) {
            return pending('unresolved-authority', 'unresolved workflow events block protected authority');
        }
        if (this.workerReady() === false) {
            return pending('worker-degraded', 'the workflows worker is degraded; retry after recovery');
        }
        const definitions = normalizeDefinitions(request.definitions);
        if (definitions.state !== 'ready' && definitions.state !== 'empty') {
            if (request.recovery !== undefined) {
                try {
                    void Promise.resolve(request.recovery()).catch(() => undefined);
                }
                catch {
                    // Recovery is retried by the next protected request.
                }
            }
            return definitions.state === 'failed'
                ? pending('definitions-failed', `workflows definitions failed to load${definitions.error === undefined ? '' : `: ${bounded(definitions.error)}`}`)
                : pending('definitions-pending', 'workflows definitions are not ready');
        }
        let auth;
        try {
            auth = await this.options.auth();
        }
        catch {
            auth = undefined;
        }
        if (auth === undefined) {
            return pending('store-unreadable', 'the workflows host key is unavailable; retry later');
        }
        if (this.disposed)
            return refusal('DENY', 'disposed', false, 'protected coordinator is disposed');
        const auxiliaryWorkspaces = normalizeAuxiliaryWorkspaces(workspace, request.auxiliaryWorkspaces);
        const contextKey = coordinatorContextKey(workspace, auxiliaryWorkspaces);
        const context = this.contextFor(workspace, auth, auxiliaryWorkspaces);
        if (context === undefined) {
            return refusal('DENY', 'disposed', false, 'protected coordinator is disposed');
        }
        let acquiredLease;
        let observedState;
        for (let attempt = 0; attempt < 3; attempt += 1) {
            let candidate;
            try {
                candidate = await context.leases.acquire();
            }
            catch {
                candidate = undefined;
            }
            if (this.disposed) {
                if (candidate !== undefined)
                    await context.leases.release(candidate).catch(() => false);
                return refusal('DENY', 'disposed', false, 'protected coordinator is disposed');
            }
            if (candidate === undefined) {
                const probe = await this.observeSafe(workspace, auxiliaryWorkspaces);
                return probe === undefined
                    ? pending('store-unreadable', 'the protected store could not be read; retry later')
                    : pending('lease-busy', 'the protected lease lock is busy; retry later');
            }
            const observed = await this.observeSafe(workspace, auxiliaryWorkspaces);
            if (this.disposed) {
                await context.leases.release(candidate).catch(() => false);
                return refusal('DENY', 'disposed', false, 'protected coordinator is disposed');
            }
            if (observed === undefined) {
                await context.leases.release(candidate).catch(() => false);
                return pending('store-unreadable', 'the protected store could not be read; retry later');
            }
            if (observed.storeRevision !== candidate.storeRevision) {
                await context.leases.release(candidate).catch(() => false);
                if (attempt === 2) {
                    return pending('lease-fenced', 'the protected lease became stale; retry later');
                }
                continue;
            }
            acquiredLease = candidate;
            observedState = observed;
            break;
        }
        if (acquiredLease === undefined || observedState === undefined) {
            return pending('lease-fenced', 'the protected lease became stale; retry later');
        }
        const lease = acquiredLease;
        const observation = observedState;
        if (this.disposed) {
            await context.leases.release(lease).catch(() => false);
            return refusal('DENY', 'disposed', false, 'protected coordinator is disposed');
        }
        const release = async () => {
            await context.leases.release(lease).catch(() => false);
        };
        if (request.expectedInputDigest !== undefined &&
            observation.inputDigest !== request.expectedInputDigest) {
            await release();
            return pending('input-changed', 'the protected inputs changed before authorization; retry the call');
        }
        const now = this.now();
        if (!Number.isFinite(now)) {
            await release();
            return refusal('DENY', 'revalidation-failed', false, 'the protected clock is unavailable');
        }
        const ttlMs = request.ttlMs ?? this.options.ttlMs ?? 30_000;
        if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
            await release();
            return refusal('DENY', 'invalid-request', false, 'the protected authorization deadline is invalid');
        }
        let expiresAt = now + ttlMs;
        if (request.expiresAt !== undefined) {
            if (!Number.isFinite(request.expiresAt) || request.expiresAt <= now) {
                await release();
                return refusal('DENY', 'invalid-request', false, 'the protected authorization deadline is not in the future');
            }
            expiresAt = Math.min(expiresAt, request.expiresAt);
        }
        const scopeId = request.scopeId ?? `${request.operation}:${request.session}`;
        const generation = context.projections.snapshot(workspace).generation + 1;
        const boundaries = {
            runtimeEpoch: 1,
            workspaceGeneration: generation,
            definitionsRevision: definitions.revision,
            storeRevision: observation.storeRevision,
            changeRevision: observation.changeRevision,
            evidenceRevision: observation.evidenceRevision,
            ownerFrontier: observation.ownerFrontier,
            evaluatedThrough: observation.evaluatedThrough,
        };
        const decision = {
            scopeId,
            operation: request.operation,
            verdict: 'ALLOW',
            reason: 'the existing workflow gate allowed the protected operation',
            boundaries,
            operationFingerprint: request.operationFingerprint,
            expiresAt,
            authorizationId: `decision:${randomUUID()}`,
        };
        const applied = context.projections.applyDelta({
            workspaceId: workspace,
            runtimeEpoch: 1,
            generation,
            evaluatedThrough: observation.evaluatedThrough,
            definitionsRevision: definitions.revision,
            storeRevision: observation.storeRevision,
            definitionsState: definitions,
            decisions: [decision],
            leases: [lease],
        });
        if (!applied) {
            await release();
            return pending('decision-stale', 'the protected projection changed; retry later');
        }
        const binding = {
            workspace,
            session: request.session,
            turn: request.turn,
            generation: request.generation ?? 0,
            callId: request.callId,
            owner: context.leases.ownerId,
            head: observation.head,
            inputDigest: observation.inputDigest,
            operation: request.operation,
            operationFingerprint: request.operationFingerprint,
        };
        const authority = {
            scopeId,
            boundaries,
            ...(request.approvedRefs === undefined ? {} : { approvedRefs: request.approvedRefs }),
        };
        const result = context.host.prepare({
            binding,
            lease,
            authority,
            ...(request.refUpdates === undefined ? {} : { refUpdates: request.refUpdates }),
            ...(request.canDefer === undefined ? {} : { canDefer: request.canDefer }),
            expiresAt,
        });
        if (!result.ok) {
            await release();
            return result;
        }
        return {
            ok: true,
            prepared: {
                workspace,
                contextKey,
                authorizationId: result.authorizationId,
                binding,
                authority,
                refUpdates: request.refUpdates ?? [],
                lease,
                expiresAt: result.expiresAt,
            },
        };
    }
    managerFor(workspace) {
        const existing = this.managers.get(workspace);
        if (existing !== undefined)
            return existing;
        const leaseDirectory = this.options.leaseDirectory
            ? this.options.leaseDirectory(workspace)
            : join(workspace, '.dsh', 'workflows', 'runtime', 'lease');
        const leases = new LeaseManager(leaseDirectory, this.ownerId, {
            fence: () => this.options.storeRevision(workspace),
        });
        this.managers.set(workspace, leases);
        return leases;
    }
    contextFor(workspace, auth, auxiliaryWorkspaces) {
        if (this.disposed)
            return undefined;
        const contextKey = coordinatorContextKey(workspace, auxiliaryWorkspaces);
        const existing = this.contexts.get(contextKey);
        if (existing !== undefined)
            return existing;
        const projections = new ProjectionStore();
        const leases = this.managerFor(workspace);
        const host = new ProtectedExecutionHost({
            projections,
            leases,
            auth,
            workerHealth: () => (this.workerReady() ? 'ready' : 'degraded'),
            now: this.now,
            readStore: async () => {
                const observation = await this.observeSafe(workspace, auxiliaryWorkspaces);
                if (observation === undefined)
                    return undefined;
                const body = {
                    workspace,
                    storeRevision: observation.storeRevision,
                    changeRevision: observation.changeRevision,
                    evidenceRevision: observation.evidenceRevision,
                    ownerFrontier: observation.ownerFrontier,
                    evaluatedThrough: observation.evaluatedThrough,
                    head: observation.head,
                    inputDigest: observation.inputDigest,
                    frontiers: [
                        {
                            producerId: 'workflows-host',
                            producerEpoch: 1,
                            sequence: observation.evaluatedThrough,
                        },
                    ],
                    ...(observation.refs === undefined ? {} : { refs: observation.refs }),
                };
                return signProtectedStore(body, auth);
            },
        });
        const context = { projections, leases, host };
        this.contexts.set(contextKey, context);
        return context;
    }
    async observeSafe(workspace, auxiliaryWorkspaces = []) {
        try {
            const observation = await this.options.observe(workspace, auxiliaryWorkspaces);
            if (observation === undefined)
                return undefined;
            if (typeof observation.storeRevision !== 'string' ||
                observation.storeRevision === '' ||
                typeof observation.changeRevision !== 'string' ||
                typeof observation.evidenceRevision !== 'string' ||
                typeof observation.head !== 'string' ||
                observation.head === '' ||
                typeof observation.inputDigest !== 'string' ||
                observation.inputDigest === '' ||
                !Number.isSafeInteger(observation.ownerFrontier) ||
                observation.ownerFrontier < 0 ||
                !Number.isSafeInteger(observation.evaluatedThrough) ||
                observation.evaluatedThrough < 0) {
                return undefined;
            }
            return observation;
        }
        catch {
            return undefined;
        }
    }
    workerReady() {
        if (this.options.workerHealth === undefined)
            return true;
        try {
            return this.options.workerHealth() === 'ready';
        }
        catch {
            return false;
        }
    }
}
function normalizeDefinitions(definitions) {
    if (definitions === undefined)
        return { state: 'ready', revision: 'live' };
    if (definitions.revision.length === 0)
        return { ...definitions, revision: 'live' };
    if (definitions.state === 'idle' || definitions.state === 'loading') {
        return { state: 'loading', revision: definitions.revision };
    }
    return definitions;
}
