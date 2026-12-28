/** Durable question/approval authority for a worker node. */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { isRecord } from './guards.js';
import { OwnerAuthorityError, ownerPayloadHash, verifyOwnerProofAtIngress, } from './owner.js';
export class InteractionError extends Error {
    code;
    name = 'InteractionError';
    constructor(code, message, options) {
        super(message, options);
        this.code = code;
    }
}
const DEFAULT_MAX_TRUST_STALENESS_MS = 30_000;
function emptyState() {
    return { schema: 1, interactions: {}, consumedProofIds: [] };
}
function loadState(path) {
    if (path === undefined || !existsSync(path))
        return emptyState();
    let value;
    try {
        value = JSON.parse(readFileSync(path, 'utf8'));
    }
    catch {
        throw new Error('Interaction authority state is corrupt');
    }
    if (!isRecord(value) ||
        value.schema !== 1 ||
        !isRecord(value.interactions) ||
        !Array.isArray(value.consumedProofIds) ||
        !value.consumedProofIds.every((id) => typeof id === 'string')) {
        throw new Error('Interaction authority state is corrupt');
    }
    return {
        schema: 1,
        interactions: { ...value.interactions },
        consumedProofIds: [...value.consumedProofIds],
    };
}
function saveState(path, state) {
    if (path === undefined)
        return;
    mkdirSync(dirname(path), { recursive: true });
    const temp = `${path}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
    renameSync(temp, path);
}
function copyInteraction(record) {
    return {
        ...record,
        ...(record.decision === undefined ? {} : { decision: { ...record.decision } }),
    };
}
export function interactionDecisionBinding(interaction, value, nodeId) {
    return {
        action: interaction.kind === 'approval' ? 'approval.answer' : 'question.answer',
        targetNode: nodeId,
        payloadHash: ownerPayloadHash({ interactionId: interaction.id, value }),
        requestId: interaction.requestId ?? interaction.id,
        ...(interaction.taskId === undefined ? {} : { taskId: interaction.taskId }),
        ...(interaction.sessionId === undefined ? {} : { sessionId: interaction.sessionId }),
        ...(interaction.toolCallId === undefined ? {} : { toolCallId: interaction.toolCallId }),
        ...(interaction.leaderTerm === undefined ? {} : { leaderTerm: interaction.leaderTerm }),
        ...(interaction.leaderEpoch === undefined ? {} : { leaderEpoch: interaction.leaderEpoch }),
    };
}
export class InteractionAuthority {
    state;
    nodeId;
    statePath;
    ownerConfig;
    ownerVerifier;
    maxTrustStalenessMs;
    constructor(options) {
        if (typeof options.nodeId !== 'string' || options.nodeId.trim() === '') {
            throw new Error('InteractionAuthority nodeId is required');
        }
        if ((options.ownerConfig === undefined) !== (options.ownerVerifier === undefined)) {
            throw new Error('InteractionAuthority requires both ownerConfig and ownerVerifier');
        }
        const maxTrustStalenessMs = options.maxTrustStalenessMs ?? DEFAULT_MAX_TRUST_STALENESS_MS;
        if (!Number.isSafeInteger(maxTrustStalenessMs) || maxTrustStalenessMs < 1) {
            throw new Error('InteractionAuthority maxTrustStalenessMs must be positive');
        }
        this.nodeId = options.nodeId;
        this.statePath = options.statePath;
        this.ownerConfig = options.ownerConfig;
        this.ownerVerifier = options.ownerVerifier;
        this.maxTrustStalenessMs = maxTrustStalenessMs;
        this.state = loadState(options.statePath);
    }
    open(input) {
        if (!isRecord(input) ||
            typeof input.id !== 'string' ||
            input.id.trim() === '' ||
            (input.kind !== 'question' && input.kind !== 'approval') ||
            !Number.isFinite(input.createdAt) ||
            !Number.isFinite(input.expiresAt) ||
            input.expiresAt <= input.createdAt) {
            throw new InteractionError('invalid-interaction', 'interaction input is invalid');
        }
        if (this.state.interactions[input.id] !== undefined) {
            throw new InteractionError('invalid-interaction', 'interaction id already exists');
        }
        const record = {
            ...input,
            status: 'pending',
        };
        const nextState = {
            ...this.state,
            interactions: { ...this.state.interactions, [input.id]: record },
        };
        this.commit(nextState);
        return copyInteraction(record);
    }
    get(interactionId) {
        const record = this.state.interactions[interactionId];
        return record === undefined ? undefined : copyInteraction(record);
    }
    pending() {
        return Object.values(this.state.interactions)
            .filter((record) => record.status === 'pending')
            .map(copyInteraction);
    }
    /** Mark every overdue request expired; expiry never allows the action. */
    expireDue(now) {
        if (!Number.isFinite(now))
            throw new InteractionError('invalid-input', 'time is invalid');
        let changed = false;
        const expired = [];
        const interactions = {};
        for (const [id, record] of Object.entries(this.state.interactions)) {
            if (record.status === 'pending' && now >= record.expiresAt) {
                interactions[id] = { ...record, status: 'expired' };
                expired.push(id);
                changed = true;
            }
            else {
                interactions[id] = record;
            }
        }
        if (changed)
            this.commit({ ...this.state, interactions });
        return expired;
    }
    /** Local owner UI authority never requires a remote owner-device proof. */
    decideLocally(interactionId, value, now) {
        return this.decide(interactionId, value, now, {
            source: 'local-owner-ui',
        });
    }
    async decideRemote(input) {
        const record = this.requirePending(input.interactionId, input.now);
        if (input.value === undefined) {
            throw new InteractionError('invalid-answer', 'interaction answer is required');
        }
        if (input.proof === undefined) {
            throw new InteractionError('owner-proof-required', 'relayed decision requires owner proof');
        }
        if (this.state.consumedProofIds.includes(input.proof.proofId)) {
            throw new InteractionError('proof-replayed', 'owner proof was already consumed');
        }
        if (this.ownerConfig === undefined || this.ownerVerifier === undefined) {
            throw new InteractionError('trust-unconfigured', 'owner authority is not configured');
        }
        this.assertTrustFresh(input.trustState, input.trustConfirmation, input.now);
        try {
            await verifyOwnerProofAtIngress(input.proof, interactionDecisionBinding(record, input.value, this.nodeId), input.trustState, this.ownerConfig, this.ownerVerifier, input.now);
        }
        catch (error) {
            if (error instanceof OwnerAuthorityError) {
                throw new InteractionError(error.code, error.message, { cause: error });
            }
            throw error;
        }
        return this.decide(input.interactionId, input.value, input.now, {
            source: 'remote-owner',
            consumeProofId: input.proof.proofId,
        });
    }
    assertTrustFresh(trustState, confirmation, now) {
        if (!Number.isFinite(now))
            throw new InteractionError('invalid-input', 'time is invalid');
        if (!trustState.configured) {
            throw new InteractionError('trust-unconfigured', 'owner trust is not configured');
        }
        if (confirmation === undefined || confirmation === null) {
            throw new InteractionError('trust-unconfirmed', 'owner trust was not confirmed current');
        }
        if (!Number.isFinite(confirmation.confirmedAt) ||
            !Number.isSafeInteger(confirmation.revision) ||
            confirmation.confirmedAt > now ||
            confirmation.revision !== trustState.revision) {
            throw new InteractionError('trust-stale', 'worker owner-trust state is not current');
        }
        if (now - confirmation.confirmedAt > this.maxTrustStalenessMs) {
            throw new InteractionError('trust-stale', 'worker owner-trust confirmation is stale');
        }
    }
    requirePending(interactionId, now) {
        if (!Number.isFinite(now))
            throw new InteractionError('invalid-input', 'time is invalid');
        const record = this.state.interactions[interactionId];
        if (record === undefined) {
            throw new InteractionError('not-found', 'interaction was not found');
        }
        if (record.status === 'answered') {
            throw new InteractionError('already-answered', 'interaction was already answered');
        }
        if (record.status === 'closed') {
            throw new InteractionError('closed', 'interaction is closed');
        }
        if (record.status === 'expired' || now >= record.expiresAt) {
            if (record.status === 'pending') {
                this.commit({
                    ...this.state,
                    interactions: {
                        ...this.state.interactions,
                        [interactionId]: { ...record, status: 'expired' },
                    },
                });
            }
            throw new InteractionError('expired', 'interaction has expired');
        }
        return record;
    }
    decide(interactionId, value, now, options) {
        const record = this.requirePending(interactionId, now);
        if (value === undefined) {
            throw new InteractionError('invalid-answer', 'interaction answer is required');
        }
        const decided = {
            ...record,
            status: 'answered',
            decision: { value, source: options.source, decidedAt: now },
        };
        const consumedProofIds = options.consumeProofId === undefined
            ? this.state.consumedProofIds
            : [...this.state.consumedProofIds, options.consumeProofId];
        this.commit({
            ...this.state,
            interactions: { ...this.state.interactions, [interactionId]: decided },
            consumedProofIds,
        });
        return copyInteraction(decided);
    }
    commit(nextState) {
        saveState(this.statePath, nextState);
        this.state = nextState;
    }
}
