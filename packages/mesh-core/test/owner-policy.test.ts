import { generateKeyPairSync, sign, verify } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import * as ownerModule from '../src/owner.js'
import {
  applyOwnerTrustCommand,
  bootstrapOwnerTrust,
  canonicalOwnerProofMessage,
  emptyOwnerTrustState,
  type OwnerAuthorityConfig,
  OwnerAuthorityPolicy,
  type OwnerDeviceRegistration,
  type OwnerProof,
  type OwnerProofBinding,
  type OwnerProofVerifier,
  type OwnerTrustCommand,
  type OwnerTrustState,
  ownerTrustCommandBinding,
  verifyOwnerProofAtIngress,
} from '../src/owner.js'
import { allowAllPolicy } from '../src/policy.js'

interface TestOwner {
  readonly publicKey: string
  readonly sign: (message: string) => string
}

const config: OwnerAuthorityConfig = {
  clusterId: 'cluster-1',
  rpId: 'dsh.local',
  origin: 'https://dsh.local',
}

const verifier: OwnerProofVerifier = {
  verify: (proof, message, device) =>
    verify(null, Buffer.from(message), device.publicKey, Buffer.from(proof.signature, 'base64url')),
}

function makeOwner(): TestOwner {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  return {
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    sign: (message) => sign(null, Buffer.from(message), privateKey).toString('base64url'),
  }
}

function registration(
  owner: TestOwner,
  credentialId: string,
  overrides: Partial<OwnerDeviceRegistration> = {},
): OwnerDeviceRegistration {
  return {
    credentialId,
    publicKey: owner.publicKey,
    rpId: config.rpId,
    origin: config.origin,
    userVerified: true,
    ...overrides,
  }
}

function makeProof(
  owner: TestOwner,
  credentialId: string,
  binding: OwnerProofBinding,
  options: {
    readonly proofId: string
    readonly issuedAt?: number
    readonly expiresAt?: number
    readonly userVerified?: boolean
  },
): OwnerProof {
  const unsigned: OwnerProof = {
    version: 1,
    proofId: options.proofId,
    nonce: `nonce-${options.proofId}`,
    credentialId,
    ...binding,
    issuedAt: options.issuedAt ?? 1000,
    expiresAt: options.expiresAt ?? 5000,
    userVerified: options.userVerified ?? true,
    signature: '',
  }
  return { ...unsigned, signature: owner.sign(canonicalOwnerProofMessage(unsigned)) }
}

function addCommand(device: OwnerDeviceRegistration, proof?: OwnerProof): OwnerTrustCommand {
  return {
    clusterId: config.clusterId,
    kind: 'owner.add',
    targetNode: 'cluster-1',
    device,
    ...(proof === undefined ? {} : { proof }),
  }
}

function removeCommand(credentialId: string, proof?: OwnerProof): OwnerTrustCommand {
  return {
    clusterId: config.clusterId,
    kind: 'owner.remove',
    targetNode: 'cluster-1',
    credentialId,
    ...(proof === undefined ? {} : { proof }),
  }
}

function errorCode(run: () => unknown): string | undefined {
  try {
    run()
    return undefined
  } catch (error) {
    return (error as { readonly code?: string }).code
  }
}

function bootstrap(owner: TestOwner, credentialId = 'cred-1'): OwnerTrustState {
  return bootstrapOwnerTrust(
    emptyOwnerTrustState(config.clusterId),
    config,
    registration(owner, credentialId),
    { hasOwnerUi: true, nodeRole: 'worker' },
    { localConfirmation: true, now: 1000 },
  )
}

describe('owner-device trust and proof verification', () => {
  it('bootstraps only by explicit local confirmation on an unconfigured owner UI regardless of role', () => {
    const owner = makeOwner()
    const state = bootstrapOwnerTrust(
      emptyOwnerTrustState(config.clusterId),
      config,
      registration(owner, 'cred-1'),
      { hasOwnerUi: true, nodeRole: 'worker' },
      { localConfirmation: true, now: 1000 },
    )
    expect(state.configured).toBe(true)
    expect(state.ownerDevices).toHaveLength(1)
    expect(state.ownerDevices[0]?.credentialId).toBe('cred-1')

    expect(
      errorCode(() =>
        bootstrapOwnerTrust(
          emptyOwnerTrustState(config.clusterId),
          config,
          registration(owner, 'cred-1'),
          { hasOwnerUi: true, nodeRole: 'worker' },
          { localConfirmation: false, now: 1000 },
        ),
      ),
    ).toBe('local-confirmation-required')

    for (const nodeRole of ['voter', 'worker', 'both'] as const) {
      expect(
        errorCode(() =>
          bootstrapOwnerTrust(
            emptyOwnerTrustState(config.clusterId),
            config,
            registration(owner, 'cred-1'),
            { hasOwnerUi: false, nodeRole },
            { localConfirmation: true, now: 1000 },
          ),
        ),
      ).toBe('owner-ui-required')
    }

    expect(
      errorCode(() =>
        bootstrapOwnerTrust(
          state,
          config,
          registration(makeOwner(), 'cred-2'),
          { hasOwnerUi: true, nodeRole: 'voter' },
          { localConfirmation: true, now: 1000 },
        ),
      ),
    ).toBe('already-configured')
  })

  it('requires proof from an already-trusted owner to add or remove a device', async () => {
    const owner1 = makeOwner()
    const owner2 = makeOwner()
    const initial = bootstrap(owner1)
    const device2 = registration(owner2, 'cred-2')

    const addWithoutProof = addCommand(device2)
    const addBinding = ownerTrustCommandBinding(addWithoutProof)
    const selfSigned = addCommand(
      device2,
      makeProof(owner2, 'cred-2', addBinding, { proofId: 'self-enroll' }),
    )
    await expect(
      applyOwnerTrustCommand(initial, selfSigned, config, verifier),
    ).rejects.toMatchObject({ code: 'unknown-owner-device' })

    const added = await applyOwnerTrustCommand(
      initial,
      addCommand(device2, makeProof(owner1, 'cred-1', addBinding, { proofId: 'add-second-owner' })),
      config,
      verifier,
    )
    expect(added.ownerDevices.map((device) => device.credentialId)).toEqual(['cred-1', 'cred-2'])
    expect(added.revision).toBe(2)

    const removeWithoutProof = removeCommand('cred-1')
    const removeProof = makeProof(owner2, 'cred-2', ownerTrustCommandBinding(removeWithoutProof), {
      proofId: 'remove-first-owner',
    })
    const removed = await applyOwnerTrustCommand(
      added,
      removeCommand('cred-1', removeProof),
      config,
      verifier,
    )
    expect(removed.ownerDevices.map((device) => device.credentialId)).toEqual(['cred-2'])

    const reAdd = addCommand(registration(owner1, 'cred-1'))
    await expect(
      applyOwnerTrustCommand(
        removed,
        addCommand(
          registration(owner1, 'cred-1'),
          makeProof(owner1, 'cred-1', ownerTrustCommandBinding(reAdd), {
            proofId: 'revoked-owner-key',
          }),
        ),
        config,
        verifier,
      ),
    ).rejects.toMatchObject({ code: 'unknown-owner-device' })
  })

  it('checks freshness at ingress but applies deterministically without wall-clock rejection', async () => {
    const owner1 = makeOwner()
    const owner2 = makeOwner()
    const initial = bootstrap(owner1)
    const device2 = registration(owner2, 'cred-2')
    const commandWithoutProof = addCommand(device2)
    const binding = ownerTrustCommandBinding(commandWithoutProof)
    const proof = makeProof(owner1, 'cred-1', binding, {
      proofId: 'fresh-at-ingress',
      issuedAt: 1000,
      expiresAt: 5000,
    })
    const command = addCommand(device2, proof)

    await expect(
      verifyOwnerProofAtIngress(proof, binding, initial, config, verifier, 4000),
    ).resolves.toBeUndefined()
    await expect(
      verifyOwnerProofAtIngress(proof, binding, initial, config, verifier, 5001),
    ).rejects.toMatchObject({ code: 'proof-expired' })
    await expect(
      verifyOwnerProofAtIngress(proof, binding, initial, config, verifier, 999),
    ).rejects.toMatchObject({ code: 'proof-not-yet-valid' })

    // Apply has no wall-clock input: a proof admitted before expiry stays
    // committable after failover, restart or clock skew.
    const added = await applyOwnerTrustCommand(initial, command, config, verifier)
    expect(added.ownerDevices).toHaveLength(2)
    await expect(applyOwnerTrustCommand(added, command, config, verifier)).rejects.toMatchObject({
      code: 'proof-replayed',
    })
  })

  it('rejects wrong binding, missing user verification and mismatched owner-auth origin', async () => {
    const owner1 = makeOwner()
    const owner2 = makeOwner()
    const initial = bootstrap(owner1)
    const device2 = registration(owner2, 'cred-2')
    const binding = ownerTrustCommandBinding(addCommand(device2))

    const wrongTarget = makeProof(owner1, 'cred-1', binding, { proofId: 'wrong-target' })
    await expect(
      applyOwnerTrustCommand(
        initial,
        addCommand(device2, { ...wrongTarget, targetNode: 'cluster-2' }),
        config,
        verifier,
      ),
    ).rejects.toMatchObject({ code: 'binding-mismatch' })

    await expect(
      applyOwnerTrustCommand(
        initial,
        addCommand(
          device2,
          makeProof(owner1, 'cred-1', binding, {
            proofId: 'not-user-verified',
            userVerified: false,
          }),
        ),
        config,
        verifier,
      ),
    ).rejects.toMatchObject({ code: 'user-verification-required' })

    expect(
      errorCode(() =>
        bootstrapOwnerTrust(
          emptyOwnerTrustState(config.clusterId),
          config,
          registration(owner2, 'cred-2', { origin: 'https://other.local' }),
          { hasOwnerUi: true, nodeRole: 'voter' },
          { localConfirmation: true, now: 1000 },
        ),
      ),
    ).toBe('origin-mismatch')
  })

  it('publishes a pluggable policy hook and keeps Telegram enrollment free of owner proofs', async () => {
    const owner = makeOwner()
    const state = bootstrap(owner)
    const device2 = registration(makeOwner(), 'cred-2')
    const command = addCommand(device2)
    const policy = new OwnerAuthorityPolicy<OwnerTrustCommand>({
      config,
      verifier,
      proofOf: (item) => item.proof,
      bindingOf: (item) => ownerTrustCommandBinding(item),
    })

    expect(await policy.authorizeIngress(command, state, 1000)).toMatchObject({
      ok: false,
      code: 'owner-proof-required',
    })
    expect(await policy.authorizeApply(command, state)).toMatchObject({
      ok: false,
      code: 'owner-proof-required',
    })

    const proof = makeProof(owner, 'cred-1', ownerTrustCommandBinding(command), {
      proofId: 'policy-proof',
    })
    const proven = addCommand(device2, proof)
    expect(await policy.authorizeIngress(proven, state, 1000)).toEqual({ ok: true })
    expect(await policy.authorizeApply(proven, state)).toEqual({ ok: true })

    const telegramEnrollment = allowAllPolicy('telegram-enrollment')
    expect(
      await telegramEnrollment.authorizeIngress({ kind: 'telegram.auto-enroll' }, {}, 1000),
    ).toEqual({ ok: true })
  })

  it('holds public keys only and exposes no owner signer', () => {
    const owner = makeOwner()
    const state = bootstrap(owner)
    const serialized = JSON.stringify(state)
    expect(serialized).not.toMatch(/private\s*key/i)
    expect(serialized).not.toContain('BEGIN PRIVATE KEY')
    expect(Object.keys(ownerModule).filter((name) => /sign|keypair|private/i.test(name))).toEqual(
      [],
    )
  })
})
