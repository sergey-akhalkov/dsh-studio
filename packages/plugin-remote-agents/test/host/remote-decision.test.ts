import type {
  OwnerAuthorityConfig,
  OwnerProof,
  OwnerProofVerifier,
  OwnerTrustState,
} from '@dsh-studio/mesh-core'
import { describe, expect, it } from 'vitest'
import { PendingInteractionBridge } from '../../src/host/interaction-bridge.js'
import { remoteInteractionProofBinding } from '../../src/host/read-model.js'
import { applyRemoteDecision, RemoteDecisionError } from '../../src/host/remote-decision.js'

const config: OwnerAuthorityConfig = {
  clusterId: 'cluster-1',
  rpId: 'localhost',
  origin: 'http://localhost:47823',
}

function trust(devices: OwnerTrustState['ownerDevices'], revision = 1): OwnerTrustState {
  return {
    clusterId: 'cluster-1',
    configured: true,
    revision,
    ownerDevices: devices,
    consumedProofIds: [],
  }
}

const device = {
  credentialId: 'cred-1',
  publicKey: '{"version":1,"algorithm":-7,"jwk":{"kty":"EC"}}',
  rpId: 'localhost',
  origin: 'http://localhost:47823',
  addedAt: 1,
}

const verifier: OwnerProofVerifier = { verify: () => true }

async function pendingApproval() {
  const bridge = new PendingInteractionBridge({ now: () => 1_000 })
  bridge.watch('session-1')
  const pending = bridge.handleApproval(
    { agent: { id: 'session-1' }, toolName: 'shell', reason: 'Run tests' },
    async () => 'unavailable',
  )
  const interaction = bridge.pending('session-1')[0]
  if (interaction === undefined) throw new Error('expected pending approval')
  const binding = remoteInteractionProofBinding(interaction, 'allowed-once', 'pc-b')
  const proof: OwnerProof = {
    version: 1,
    proofId: 'proof-1',
    nonce: 'nonce-1',
    credentialId: 'cred-1',
    ...binding,
    issuedAt: 900,
    expiresAt: 2_000,
    userVerified: true,
    signature: 'signature',
  }
  return { bridge, pending, interaction, proof }
}

function input(
  interaction: { readonly id: string },
  proof: unknown,
  overrides: Partial<Parameters<typeof applyRemoteDecision>[1]> = {},
): Parameters<typeof applyRemoteDecision>[1] {
  return {
    interactionId: interaction.id,
    value: 'allowed-once',
    proof,
    trust: { state: trust([device]), confirmation: { revision: 1, confirmedAt: 1_000 } },
    config,
    verifier,
    nodeId: 'pc-b',
    now: 1_000,
    maxStalenessMs: 30_000,
    ...overrides,
  }
}

describe('remote decision trust gate', () => {
  it('accepts a fresh proof against quorum-confirmed trust exactly once', async () => {
    const h = await pendingApproval()
    const decided = await applyRemoteDecision(
      h.bridge,
      input(h.interaction, h.proof, { requestId: 'decision-1' }),
    )
    expect(decided).toMatchObject({
      status: 'answered',
      decision: { value: 'allowed-once', source: 'remote-owner' },
    })
    await expect(h.pending).resolves.toBe('allowed-once')
  })

  it('fails closed when the host is partitioned or its trust confirmation is stale', async () => {
    for (const confirmation of [
      null,
      { revision: 1, confirmedAt: 1_000 - 60_000 },
      { revision: 0, confirmedAt: 1_000 },
    ]) {
      const h = await pendingApproval()
      await expect(
        applyRemoteDecision(
          h.bridge,
          input(h.interaction, h.proof, {
            trust: { state: trust([device]), confirmation },
          }),
        ),
      ).rejects.toMatchObject({ code: 'trust-unconfirmed' })
      expect(h.bridge.get(h.interaction.id)).toMatchObject({ status: 'pending' })
      h.bridge.close(h.interaction.id, 'cancelled')
      await expect(h.pending).resolves.toBe('cancelled')
    }
  })

  it('refuses a proof from an owner key revoked before the worker trust sync', async () => {
    const h = await pendingApproval()
    await expect(
      applyRemoteDecision(
        h.bridge,
        input(h.interaction, h.proof, {
          trust: {
            state: trust([], 2),
            confirmation: { revision: 2, confirmedAt: 1_000 },
          },
        }),
      ),
    ).rejects.toMatchObject({ code: 'unknown-owner-device' })
    expect(h.bridge.get(h.interaction.id)).toMatchObject({ status: 'pending' })
  })

  it('returns the earlier receipt for an idempotent retry and rejects a conflicting value', async () => {
    const h = await pendingApproval()
    const first = await applyRemoteDecision(
      h.bridge,
      input(h.interaction, h.proof, { requestId: 'decision-1' }),
    )
    const retried = await applyRemoteDecision(
      h.bridge,
      input(h.interaction, undefined, { requestId: 'decision-1' }),
    )
    expect(retried).toEqual(first)
    await expect(
      applyRemoteDecision(
        h.bridge,
        input(h.interaction, h.proof, { requestId: 'decision-1', value: 'rejected' }),
      ),
    ).rejects.toMatchObject({ code: 'request-id-conflict' })
  })

  it('requires owner proof for a new remote decision', async () => {
    const h = await pendingApproval()
    await expect(
      applyRemoteDecision(h.bridge, input(h.interaction, undefined)),
    ).rejects.toBeInstanceOf(RemoteDecisionError)
  })
})
