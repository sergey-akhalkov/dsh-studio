/** Allowlisted owner-device approvals for plugin capability operations. */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { canonicalOwnerProofMessage, ownerPayloadHash, } from '@dsh-studio/mesh-core';
import { ClusterError } from './cluster.js';
export const DEFAULT_OWNER_APPROVAL_ACTIONS = [
    'hindsight.initialize',
    'hindsight.settings.update',
    'hindsight.credential.write',
];
export const DEFAULT_OWNER_APPROVAL_CREDENTIAL_ACTIONS = ['hindsight.credential.write'];
const ALLOWED_INPUT_KEYS = new Set([
    'action',
    'targetNode',
    'payloadHash',
    'revision',
    'nonce',
    'credentialKind',
    'credentialMode',
    'credentialId',
    'context',
]);
const ALLOWED_CONTEXT_KEYS = new Set(['title', 'detail']);
const CREDENTIAL_KIND_PATTERN = /^[a-z][a-z0-9-]{0,32}$/;
const NODE_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
function invalid(message) {
    return new ClusterError('invalid-request', message);
}
function defaultTtl() {
    return 120_000;
}
export class OwnerApprovalBroker {
    verification;
    owners;
    allowedActions;
    credentialActions;
    ttlMs;
    now;
    statePath;
    openBrowser;
    approvals = new Map();
    consumed = new Map();
    inFlight = new Map();
    constructor(options) {
        this.verification = options.verification;
        this.owners = options.owners;
        this.allowedActions = new Set(options.allowedActions ?? DEFAULT_OWNER_APPROVAL_ACTIONS);
        this.credentialActions = new Set(options.credentialActions ?? DEFAULT_OWNER_APPROVAL_CREDENTIAL_ACTIONS);
        this.ttlMs = options.ttlMs ?? defaultTtl();
        this.now = options.now ?? Date.now;
        this.statePath = options.statePath;
        this.openBrowser = options.openBrowser;
        this.loadConsumed();
    }
    beginApproval(input) {
        const normalized = this.validateInput(input);
        const ownerState = this.owners();
        if (ownerState.clusterId === undefined || ownerState.clusterId === '') {
            throw new ClusterError('not-configured', 'cluster is not configured');
        }
        if (ownerState.owners.length === 0) {
            throw new ClusterError('owner-proof-required', 'No enrolled owner device on this PC; enroll one in Remote agents settings.');
        }
        const device = normalized.credentialId === undefined
            ? ownerState.owners[0]
            : ownerState.owners.find((candidate) => candidate.credentialId === normalized.credentialId);
        if (device === undefined) {
            throw new ClusterError('unknown-owner-device', 'owner device is not trusted');
        }
        const binding = ownerApprovalBinding(ownerState.clusterId, normalized);
        const context = {
            title: normalized.context.title,
            ...(normalized.context.detail === undefined ? {} : { detail: normalized.context.detail }),
            action: normalized.action,
            targetNode: normalized.targetNode,
        };
        const assertion = {
            device: {
                credentialId: device.credentialId,
                publicKey: device.publicKey,
                rpId: device.rpId,
                origin: device.origin,
            },
            binding,
            ttlMs: this.ttlMs,
            context,
        };
        let handle;
        try {
            handle = this.verification.beginAssertion(assertion);
        }
        catch (error) {
            const code = typeof error === 'object' && error !== null && 'code' in error
                ? String(error.code)
                : 'owner-verification-unavailable';
            const message = error instanceof Error ? error.message : 'owner verification is unavailable';
            if (code === 'stopped' || code === 'unavailable' || code === 'not-running') {
                throw new ClusterError('owner-verification-unavailable', `Owner verification is unavailable: ${message}`);
            }
            throw new ClusterError(code, message);
        }
        const label = device.label ?? device.credentialId.slice(0, 8);
        const record = {
            requestId: handle.requestId,
            clusterId: ownerState.clusterId,
            input: normalized,
            binding,
            device,
            label,
            expiresAt: handle.expiresAt,
            state: 'pending',
            consumed: false,
        };
        this.approvals.set(handle.requestId, record);
        if (this.openBrowser !== undefined) {
            try {
                this.openBrowser(handle.url, handle.requestId);
            }
            catch (error) {
                const message = error instanceof Error ? error.message : 'system browser is not available';
                this.browserUnavailable(handle.requestId, message);
                throw new ClusterError('missing-browser', `Owner verification could not open: ${message}`);
            }
        }
        return {
            requestId: handle.requestId,
            url: handle.url,
            expiresAt: handle.expiresAt,
            label,
            action: normalized.action,
            targetNode: normalized.targetNode,
        };
    }
    getApproval(requestId) {
        return this.statusOf(this.refresh(requestId));
    }
    cancelApproval(requestId) {
        const record = this.refresh(requestId);
        const linkedProofId = record.proof?.proofId;
        if (record.consumed || (linkedProofId !== undefined && this.consumed.has(linkedProofId))) {
            throw new ClusterError('proof-replayed', 'owner approval was already consumed');
        }
        if (this.inFlight.has(`request:${requestId}`) ||
            (linkedProofId !== undefined && this.inFlight.has(linkedProofId))) {
            throw new ClusterError('owner-approval-pending', 'owner approval is being applied');
        }
        if (record.proof !== undefined) {
            this.consumeProof(record.proof, requestId, this.now());
        }
        try {
            this.verification.failRequest(requestId, 'cancelled', 'Owner approval was cancelled');
        }
        catch {
            // The local state must still refuse authorization even if the browser already closed.
        }
        record.state = 'cancelled';
        record.proof = undefined;
        record.error = { code: 'cancelled', message: 'Owner approval was cancelled' };
        return this.statusOf(record);
    }
    browserUnavailable(requestId, message = 'system browser is not available') {
        const record = this.requireRecord(requestId);
        const linkedProofId = record.proof?.proofId;
        if (record.consumed || (linkedProofId !== undefined && this.consumed.has(linkedProofId))) {
            throw new ClusterError('proof-replayed', 'owner approval was already consumed');
        }
        if (this.inFlight.has(`request:${requestId}`) ||
            (linkedProofId !== undefined && this.inFlight.has(linkedProofId))) {
            throw new ClusterError('owner-approval-pending', 'owner approval is being applied');
        }
        try {
            this.verification.failRequest(requestId, 'missing-browser', message);
        }
        catch {
            // Local fail-closed state is authoritative.
        }
        record.state = 'failed';
        record.proof = undefined;
        record.error = { code: 'missing-browser', message };
        return this.statusOf(record);
    }
    async authorize(requestId, expectedInput, operation) {
        const record = this.refresh(requestId);
        const expected = this.validateInput(expectedInput);
        const ownerState = this.owners();
        if (ownerState.clusterId === undefined || ownerState.clusterId === '') {
            throw new ClusterError('not-configured', 'cluster is not configured');
        }
        if (ownerState.clusterId !== record.clusterId) {
            throw new ClusterError('binding-mismatch', 'owner approval belongs to another cluster');
        }
        const currentBinding = ownerApprovalBinding(ownerState.clusterId, expected);
        if (expected.action !== record.input.action ||
            expected.targetNode !== record.input.targetNode ||
            expected.revision !== record.input.revision ||
            expected.nonce !== record.input.nonce ||
            expected.payloadHash !== record.input.payloadHash ||
            expected.credentialKind !== record.input.credentialKind ||
            expected.credentialMode !== record.input.credentialMode ||
            currentBinding.action !== record.binding.action ||
            currentBinding.targetNode !== record.binding.targetNode ||
            currentBinding.payloadHash !== record.binding.payloadHash) {
            throw new ClusterError('binding-mismatch', 'owner approval is for another operation');
        }
        if (record.consumed) {
            throw new ClusterError('proof-replayed', 'owner approval was already consumed');
        }
        this.requireApproved(record);
        const proof = record.proof;
        if (proof === undefined) {
            throw new ClusterError('invalid-proof', 'owner verification returned no proof');
        }
        const now = this.now();
        if (this.consumed.has(proof.proofId) || this.consumed.has(`request:${requestId}`)) {
            throw new ClusterError('proof-replayed', 'owner proof was already consumed');
        }
        if (this.inFlight.has(proof.proofId) || this.inFlight.has(`request:${requestId}`)) {
            throw new ClusterError('owner-approval-pending', 'owner approval is being applied');
        }
        if (now > record.expiresAt || now > proof.expiresAt) {
            record.state = 'expired';
            record.proof = undefined;
            record.error = { code: 'timed-out', message: 'Owner approval expired' };
            throw new ClusterError('owner-approval-expired', 'owner approval has expired');
        }
        this.verifyProof(proof, currentBinding, now);
        if (proof.credentialId !== record.device.credentialId) {
            throw new ClusterError('unknown-owner-device', 'owner device is not trusted');
        }
        const deferredConsume = record.binding.action === 'hindsight.settings.update' ||
            record.binding.action === 'hindsight.initialize';
        this.retainInFlight(proof.proofId);
        this.retainInFlight(`request:${requestId}`);
        try {
            if (!deferredConsume) {
                this.consumeProof(proof, requestId, now);
                record.consumed = true;
            }
            const result = await operation(proof);
            if (deferredConsume) {
                if (!this.consumed.has(proof.proofId))
                    this.consumeProof(proof, requestId, now);
                record.consumed = true;
            }
            return result;
        }
        catch (error) {
            // Initialization may already have committed the settings transition before a
            // later bootstrap failure; the owner proof must stay single-use regardless.
            if (record.binding.action === 'hindsight.initialize' && !this.consumed.has(proof.proofId)) {
                try {
                    this.consumeProof(proof, requestId, now);
                    record.consumed = true;
                }
                catch {
                    // A concurrent revoke/consume already burned the proof.
                }
            }
            throw error;
        }
        finally {
            this.releaseInFlight(proof.proofId);
            this.releaseInFlight(`request:${requestId}`);
        }
    }
    /** Registers a direct replicated settings application with the shared in-flight set. */
    beginSettingsProof(proof) {
        if (this.consumed.has(proof.proofId)) {
            throw new ClusterError('proof-replayed', 'owner proof was already consumed');
        }
        const approval = this.approvalForProof(proof, true);
        if (approval?.consumed === true) {
            throw new ClusterError('proof-replayed', 'owner proof was already consumed');
        }
        if (approval !== undefined) {
            if (approval.state === 'pending')
                approval.state = 'approved';
            approval.proof = proof;
        }
        this.retainInFlight(proof.proofId);
    }
    /**
     * Settles a replicated settings application. A committed or indeterminate
     * proposal consumes the proof so cancellation can never report success for
     * a command that Raft may still commit.
     */
    finishSettingsProof(proof, committed) {
        try {
            if (committed)
                this.markSettingsCommitted(proof);
        }
        finally {
            this.releaseInFlight(proof.proofId);
        }
    }
    markSettingsCommitted(proof) {
        const approval = this.approvalForProof(proof);
        const requestId = approval?.requestId ??
            (typeof proof.requestId === 'string' && proof.requestId !== ''
                ? proof.requestId
                : `direct:${proof.proofId}`);
        if (approval !== undefined) {
            approval.proof = proof;
            approval.consumed = true;
        }
        if (!this.consumed.has(proof.proofId)) {
            const entry = {
                proofId: proof.proofId,
                requestId,
                consumedAt: this.now(),
            };
            this.consumed.set(proof.proofId, entry);
            if (!this.consumed.has(`request:${requestId}`)) {
                this.consumed.set(`request:${requestId}`, entry);
            }
            try {
                this.saveConsumed();
            }
            catch (error) {
                throw new ClusterError('invalid-state', `owner approval could not be durably consumed: ${error instanceof Error ? error.message : 'storage error'}`);
            }
        }
    }
    approvalForProof(proof, syncVerification = false) {
        const linked = [...this.approvals.values()].find((record) => record.proof?.proofId === proof.proofId);
        if (linked !== undefined)
            return linked;
        if (!syncVerification)
            return undefined;
        for (const record of this.approvals.values()) {
            try {
                const view = this.verification.getRequest(record.requestId);
                if (view?.state === 'completed' && view.proof?.proofId === proof.proofId) {
                    return record;
                }
            }
            catch {
                // An unavailable verification request cannot link this approval.
            }
        }
        return undefined;
    }
    retainInFlight(key) {
        this.inFlight.set(key, (this.inFlight.get(key) ?? 0) + 1);
    }
    releaseInFlight(key) {
        const count = this.inFlight.get(key);
        if (count === undefined)
            return;
        if (count <= 1)
            this.inFlight.delete(key);
        else
            this.inFlight.set(key, count - 1);
    }
    async authorizeProof(proof, expectedInput, operation) {
        const expected = this.validateInput(expectedInput);
        const ownerState = this.owners();
        if (ownerState.clusterId === undefined || ownerState.clusterId === '') {
            throw new ClusterError('not-configured', 'cluster is not configured');
        }
        const binding = ownerApprovalBinding(ownerState.clusterId, expected);
        if (binding.action === 'hindsight.settings.update') {
            throw new ClusterError('invalid-request', 'settings approvals must commit through the replicated settings API');
        }
        const now = this.now();
        this.verifyProof(proof, binding, now);
        this.consumeProof(proof, proof.requestId ?? `direct:${proof.proofId}`, now);
        return await operation(proof);
    }
    refresh(requestId) {
        const record = this.requireRecord(requestId);
        if (record.state !== 'pending' || record.consumed)
            return record;
        const now = this.now();
        if (now >= record.expiresAt) {
            try {
                this.verification.failRequest(requestId, 'timed-out', 'Owner approval expired');
            }
            catch {
                // Expiry is enforced locally regardless of the browser request state.
            }
            record.state = 'expired';
            record.error = { code: 'timed-out', message: 'Owner approval expired' };
            return record;
        }
        const view = this.verification.getRequest(requestId);
        if (view === undefined) {
            record.state = 'failed';
            record.error = { code: 'invalid-request', message: 'owner verification request is unknown' };
            return record;
        }
        if (view.state === 'completed') {
            if (view.proof === undefined) {
                record.state = 'failed';
                record.error = { code: 'invalid-proof', message: 'owner verification returned no proof' };
                return record;
            }
            if (now > view.proof.expiresAt) {
                record.state = 'expired';
                record.error = { code: 'timed-out', message: 'Owner approval expired' };
                return record;
            }
            record.state = 'approved';
            record.proof = view.proof;
            return record;
        }
        if (view.state === 'failed') {
            const code = view.error?.code ?? 'verification-failed';
            const message = view.error?.message ?? 'owner verification failed';
            record.error = { code, message };
            record.state =
                code === 'cancelled'
                    ? 'cancelled'
                    : code === 'timed-out' || code === 'expired'
                        ? 'expired'
                        : code === 'denied' || code === 'rejected' || code === 'user-denied'
                            ? 'denied'
                            : 'failed';
        }
        return record;
    }
    requireApproved(record) {
        switch (record.state) {
            case 'approved':
                return;
            case 'pending':
                throw new ClusterError('owner-approval-pending', 'owner approval is still pending');
            case 'denied':
                throw new ClusterError('owner-denied', 'owner denied this operation');
            case 'cancelled':
                throw new ClusterError('owner-approval-cancelled', 'owner approval was cancelled');
            case 'expired':
                throw new ClusterError('owner-approval-expired', 'owner approval has expired');
            default:
                throw new ClusterError(record.error?.code ?? 'owner-verification-failed', record.error?.message ?? 'owner verification failed');
        }
    }
    verifyProof(proof, binding, now) {
        const ownerState = this.owners();
        if (ownerState.clusterId === undefined || ownerState.clusterId === '') {
            throw new ClusterError('not-configured', 'cluster is not configured');
        }
        if (proof.action !== binding.action ||
            proof.targetNode !== binding.targetNode ||
            proof.payloadHash !== binding.payloadHash) {
            throw new ClusterError('binding-mismatch', 'owner proof is for another operation');
        }
        if (!Number.isFinite(proof.issuedAt) ||
            !Number.isFinite(proof.expiresAt) ||
            proof.expiresAt <= proof.issuedAt) {
            throw new ClusterError('invalid-proof', 'owner proof timestamps are invalid');
        }
        if (now > proof.expiresAt) {
            throw new ClusterError('owner-approval-expired', 'owner approval has expired');
        }
        if (!proof.userVerified) {
            throw new ClusterError('user-verification-required', 'owner verification is required');
        }
        const device = ownerState.owners.find((item) => item.credentialId === proof.credentialId);
        if (device === undefined) {
            throw new ClusterError('unknown-owner-device', 'owner device is not trusted');
        }
        const config = {
            clusterId: ownerState.clusterId,
            rpId: device.rpId,
            origin: device.origin,
        };
        let valid = false;
        try {
            valid = this.verification.verify(proof, canonicalOwnerProofMessage(proof), device, config);
        }
        catch {
            valid = false;
        }
        if (!valid)
            throw new ClusterError('invalid-proof', 'owner proof signature is invalid');
        return device;
    }
    consumeProof(proof, requestId, now) {
        if (this.consumed.has(proof.proofId) || this.consumed.has(`request:${requestId}`)) {
            throw new ClusterError('proof-replayed', 'owner proof was already consumed');
        }
        this.consumed.set(proof.proofId, {
            proofId: proof.proofId,
            requestId,
            consumedAt: now,
        });
        this.consumed.set(`request:${requestId}`, {
            proofId: proof.proofId,
            requestId,
            consumedAt: now,
        });
        try {
            this.saveConsumed();
        }
        catch (error) {
            this.consumed.delete(proof.proofId);
            this.consumed.delete(`request:${requestId}`);
            throw new ClusterError('invalid-state', `owner approval could not be durably consumed: ${error instanceof Error ? error.message : 'storage error'}`);
        }
    }
    validateInput(input) {
        if (typeof input !== 'object' || input === null || Array.isArray(input)) {
            throw invalid('owner approval request is invalid');
        }
        for (const key of Object.keys(input)) {
            if (!ALLOWED_INPUT_KEYS.has(key)) {
                throw invalid(`owner approval field ${key} is not allowed`);
            }
        }
        if (typeof input.action !== 'string' || !this.allowedActions.has(input.action)) {
            throw new ClusterError('owner-action-not-allowed', 'owner approval action is not allowed');
        }
        if (typeof input.targetNode !== 'string' || !NODE_ID_PATTERN.test(input.targetNode)) {
            throw invalid('owner approval target node is invalid');
        }
        if (typeof input.context !== 'object' ||
            input.context === null ||
            Array.isArray(input.context) ||
            Object.keys(input.context).some((key) => !ALLOWED_CONTEXT_KEYS.has(key)) ||
            typeof input.context.title !== 'string' ||
            input.context.title.trim() === '' ||
            input.context.title.length > 160 ||
            (input.context.detail !== undefined &&
                (typeof input.context.detail !== 'string' || input.context.detail.length > 1000))) {
            throw invalid('owner approval context is invalid');
        }
        if (input.revision !== undefined &&
            (!Number.isSafeInteger(input.revision) || input.revision < 0)) {
            throw invalid('owner approval revision is invalid');
        }
        if (input.nonce !== undefined &&
            (typeof input.nonce !== 'string' || input.nonce.length === 0 || input.nonce.length > 128)) {
            throw invalid('owner approval nonce is invalid');
        }
        if (input.credentialId !== undefined) {
            if (typeof input.credentialId !== 'string' || input.credentialId.length === 0) {
                throw invalid('owner credential id is invalid');
            }
        }
        const credential = this.credentialActions.has(input.action);
        if (credential) {
            if (input.payloadHash !== undefined) {
                throw invalid('credential approval must not include a payload hash');
            }
            if (typeof input.credentialKind !== 'string' ||
                !CREDENTIAL_KIND_PATTERN.test(input.credentialKind)) {
                throw invalid('credential approval requires a credential kind');
            }
            if (input.credentialMode !== 'set' && input.credentialMode !== 'replace') {
                throw invalid('credential approval requires set or replace mode');
            }
            if (input.revision === undefined || input.nonce === undefined) {
                throw invalid('credential approval requires revision and nonce');
            }
        }
        else {
            if (typeof input.payloadHash !== 'string' ||
                input.payloadHash.length === 0 ||
                input.payloadHash.length > 256) {
                throw invalid('owner approval requires a canonical payload hash');
            }
            if (input.credentialKind !== undefined || input.credentialMode !== undefined) {
                throw invalid('credential fields are only allowed for credential actions');
            }
            if (input.revision === undefined && input.nonce === undefined) {
                throw invalid('owner approval requires a revision or nonce');
            }
        }
        return {
            action: input.action,
            targetNode: input.targetNode,
            ...(input.payloadHash === undefined ? {} : { payloadHash: input.payloadHash }),
            ...(input.revision === undefined ? {} : { revision: input.revision }),
            ...(input.nonce === undefined ? {} : { nonce: input.nonce }),
            ...(input.credentialKind === undefined ? {} : { credentialKind: input.credentialKind }),
            ...(input.credentialMode === undefined ? {} : { credentialMode: input.credentialMode }),
            ...(input.credentialId === undefined ? {} : { credentialId: input.credentialId }),
            context: {
                title: input.context.title,
                ...(input.context.detail === undefined ? {} : { detail: input.context.detail }),
            },
        };
    }
    requireRecord(requestId) {
        const record = this.approvals.get(requestId);
        if (record === undefined) {
            throw new ClusterError('invalid-request', 'owner approval request is unknown');
        }
        return record;
    }
    statusOf(record) {
        return {
            requestId: record.requestId,
            action: record.input.action,
            targetNode: record.input.targetNode,
            state: record.state,
            expiresAt: record.expiresAt,
            label: record.label,
            consumed: record.consumed,
            ...(record.error === undefined ? {} : { error: { ...record.error } }),
        };
    }
    loadConsumed() {
        if (this.statePath === undefined || !existsSync(this.statePath))
            return;
        try {
            const raw = JSON.parse(readFileSync(this.statePath, 'utf8'));
            if (typeof raw !== 'object' ||
                raw === null ||
                raw.schema !== 1 ||
                !Array.isArray(raw.consumed)) {
                throw new Error('invalid owner approval consumption log');
            }
            for (const entry of raw.consumed) {
                if (typeof entry !== 'object' ||
                    entry === null ||
                    typeof entry.proofId !== 'string' ||
                    typeof entry.requestId !== 'string' ||
                    typeof entry.consumedAt !== 'number') {
                    throw new Error('invalid owner approval consumption entry');
                }
                const record = entry;
                this.consumed.set(record.proofId, record);
                this.consumed.set(`request:${record.requestId}`, record);
            }
        }
        catch {
            throw new ClusterError('invalid-state', 'owner approval durable state is unreadable');
        }
    }
    isProofRevoked(proofId) {
        return this.consumed.has(proofId);
    }
    saveConsumed() {
        if (this.statePath === undefined)
            return;
        mkdirSync(dirname(this.statePath), { recursive: true });
        const entries = [
            ...new Map([...this.consumed.values()].map((entry) => [entry.proofId, entry])).values(),
        ].sort((left, right) => left.proofId.localeCompare(right.proofId));
        const temporary = `${this.statePath}.tmp`;
        writeFileSync(temporary, JSON.stringify({ schema: 1, consumed: entries }, null, 2), 'utf8');
        renameSync(temporary, this.statePath);
    }
}
export function ownerApprovalBinding(clusterId, input) {
    if (input.action === 'hindsight.settings.update' || input.action === 'hindsight.initialize') {
        return {
            action: input.action,
            targetNode: input.targetNode,
            payloadHash: input.payloadHash ?? '',
        };
    }
    const common = {
        clusterId,
        action: input.action,
        targetNode: input.targetNode,
        revision: input.revision ?? null,
        nonce: input.nonce ?? null,
    };
    return {
        action: input.action,
        targetNode: input.targetNode,
        payloadHash: ownerPayloadHash(input.credentialMode !== undefined
            ? {
                ...common,
                credentialKind: input.credentialKind ?? null,
                credentialMode: input.credentialMode,
            }
            : { ...common, payloadHash: input.payloadHash ?? null }),
    };
}
