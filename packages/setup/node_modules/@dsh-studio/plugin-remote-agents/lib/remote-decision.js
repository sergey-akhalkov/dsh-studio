/**
 * Quorum-fresh verification gate for owner decisions relayed to a Host.
 *
 * The local owner UI remains the local authority. A relayed decision needs an
 * owner proof and an owner-trust revision confirmed by the active quorum
 * within the configured staleness bound.
 */
import { verifyOwnerProofAtIngress, } from '@dsh-studio/mesh-core';
import { BridgeError, } from './interaction-bridge.js';
import { remoteInteractionProofBinding } from './read-model.js';
export class RemoteDecisionError extends Error {
    code;
    name = 'RemoteDecisionError';
    constructor(code, message) {
        super(message);
        this.code = code;
    }
}
function asProof(value) {
    if (typeof value !== 'object' || value === null)
        return undefined;
    const record = value;
    if (record.version !== 1 ||
        typeof record.proofId !== 'string' ||
        typeof record.signature !== 'string' ||
        typeof record.credentialId !== 'string') {
        return undefined;
    }
    return value;
}
/** Verify and apply a relayed decision once, reusing a receipt for a retried request id. */
export async function applyRemoteDecision(bridge, input) {
    const receiptRequestId = input.requestId;
    if (receiptRequestId !== undefined) {
        const receipt = bridge.receipt(receiptRequestId);
        if (receipt !== undefined) {
            try {
                return bridge.decide(input.interactionId, input.value, 'remote-owner', receiptRequestId);
            }
            catch (error) {
                if (error instanceof BridgeError)
                    throw new RemoteDecisionError(error.code, error.message);
                throw error;
            }
        }
    }
    const interaction = bridge.get(input.interactionId);
    if (interaction === undefined) {
        throw new RemoteDecisionError('interaction-not-found', 'the pending interaction does not exist');
    }
    if (interaction.status !== 'pending') {
        throw new RemoteDecisionError('interaction-closed', 'the pending interaction is already closed');
    }
    const proof = asProof(input.proof);
    if (proof === undefined) {
        throw new RemoteDecisionError('owner-proof-required', 'owner-device proof is required');
    }
    if (input.trust.confirmation === null ||
        input.trust.confirmation.revision !== input.trust.state.revision ||
        !Number.isFinite(input.trust.confirmation.confirmedAt) ||
        input.now - input.trust.confirmation.confirmedAt > input.maxStalenessMs) {
        throw new RemoteDecisionError('trust-unconfirmed', 'owner trust is not confirmed current by the active quorum');
    }
    try {
        await verifyOwnerProofAtIngress(proof, remoteInteractionProofBinding(interaction, input.value, input.nodeId), input.trust.state, input.config, input.verifier, input.now);
    }
    catch (error) {
        throw new RemoteDecisionError(typeof error === 'object' &&
            error !== null &&
            'code' in error &&
            typeof error.code === 'string'
            ? error.code
            : 'invalid-proof', error instanceof Error ? error.message : 'owner proof is invalid');
    }
    try {
        return bridge.decide(input.interactionId, input.value, 'remote-owner', input.requestId);
    }
    catch (error) {
        if (error instanceof BridgeError)
            throw new RemoteDecisionError(error.code, error.message);
        throw error;
    }
}
