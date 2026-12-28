import { generateKeyPairSync, sign, verify } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  InteractionAuthority,
  type InteractionInput,
  interactionDecisionBinding,
} from '../src/interactions.js'
import {
  bootstrapOwnerTrust,
  canonicalOwnerProofMessage,
  emptyOwnerTrustState,
  type OwnerAuthorityConfig,
  type OwnerDeviceRegistration,
  type OwnerProof,
  type OwnerProofBinding,
  type OwnerProofVerifier,
  type OwnerTrustState,
} from '../src/owner.js'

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

let fixtureRoot = ''

beforeEach(() => {
  const base = resolve('.tmp')
  mkdirSync(base, { recursive: true })
  fixtureRoot = mkdtempSync(join(base, 'mesh-core-interactions-'))
})

afterEach(() => {
  const base = resolve('.tmp')
  const target = resolve(fixtureRoot)
  const rel = relative(base, target)
  if (
    rel !== '' &&
    !rel.startsWith('..') &&
    !rel.startsWith(sep) &&
    rel.includes('mesh-core-interactions-')
  ) {
    rmSync(target, { recursive: true, force: true })
  }
})

function makeOwner(): TestOwner {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  return {
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    sign: (message) => sign(null, Buffer.from(message), privateKey).toString('base64url'),
  }
}

function registration(owner: TestOwner, credentialId = 'cred-1'): OwnerDeviceRegistration {
  return {
    credentialId,
    publicKey: owner.publicKey,
    rpId: config.rpId,
    origin: config.origin,
    userVerified: true,
  }
}

function trustFor(owner: TestOwner): OwnerTrustState {
  return bootstrapOwnerTrust(
    emptyOwnerTrustState(config.clusterId),
    config,
    registration(owner),
    { hasOwnerUi: true, nodeRole: 'worker' },
    { localConfirmation: true, now: 1000 },
  )
}

function makeProof(
  owner: TestOwner,
  credentialId: string,
  binding: OwnerProofBinding,
  proofId: string,
  options: { readonly issuedAt?: number; readonly expiresAt?: number } = {},
): OwnerProof {
  const unsigned: OwnerProof = {
    version: 1,
    proofId,
    nonce: `nonce-${proofId}`,
    credentialId,
    ...binding,
    issuedAt: options.issuedAt ?? 1000,
    expiresAt: options.expiresAt ?? 5000,
    userVerified: true,
    signature: '',
  }
  return { ...unsigned, signature: owner.sign(canonicalOwnerProofMessage(unsigned)) }
}

function createAuthority(name: string): InteractionAuthority {
  return new InteractionAuthority({
    nodeId: 'worker',
    statePath: join(fixtureRoot, `${name}.json`),
    ownerConfig: config,
    ownerVerifier: verifier,
    maxTrustStalenessMs: 1000,
  })
}

function openInteraction(
  authority: InteractionAuthority,
  id: string,
  overrides: Partial<InteractionInput> = {},
) {
  return authority.open({
    id,
    kind: 'approval',
    request: { tool: 'shell', command: 'build' },
    taskId: 'task-1',
    sessionId: 'session-1',
    toolCallId: `tool-${id}`,
    requestId: `request-${id}`,
    createdAt: 1000,
    expiresAt: 5000,
    ...overrides,
  })
}

describe('InteractionAuthority', () => {
  it('lets the first local or remote answer win and rejects the other', async () => {
    const owner = makeOwner()
    const trust = trustFor(owner)
    const authority = createAuthority('first-local')
    const interaction = openInteraction(authority, 'local-first')
    const decided = authority.decideLocally(interaction.id, 'allow', 2000)
    expect(decided.status).toBe('answered')
    expect(decided.decision?.source).toBe('local-owner-ui')

    const proof = makeProof(
      owner,
      'cred-1',
      interactionDecisionBinding(interaction, 'deny', 'worker'),
      'late-remote',
    )
    await expect(
      authority.decideRemote({
        interactionId: interaction.id,
        value: 'deny',
        proof,
        trustState: trust,
        trustConfirmation: { revision: trust.revision, confirmedAt: 1900 },
        now: 2000,
      }),
    ).rejects.toMatchObject({ code: 'already-answered' })
    expect(authority.get(interaction.id)?.decision?.value).toBe('allow')

    const remoteAuthority = createAuthority('first-remote')
    const remoteInteraction = openInteraction(remoteAuthority, 'remote-first')
    const remoteProof = makeProof(
      owner,
      'cred-1',
      interactionDecisionBinding(remoteInteraction, 'allow', 'worker'),
      'remote-answer',
    )
    const remoteDecision = await remoteAuthority.decideRemote({
      interactionId: remoteInteraction.id,
      value: 'allow',
      proof: remoteProof,
      trustState: trust,
      trustConfirmation: { revision: trust.revision, confirmedAt: 1900 },
      now: 2000,
    })
    expect(remoteDecision.decision?.source).toBe('remote-owner')
    expect(() => remoteAuthority.decideLocally(remoteInteraction.id, 'deny', 2001)).toThrowError(
      expect.objectContaining({ code: 'already-answered' }),
    )
  })

  it('accepts a fresh proven decision once, survives restart and rejects replay durably', async () => {
    const owner = makeOwner()
    const trust = trustFor(owner)
    const path = join(fixtureRoot, 'replay.json')
    const authority = new InteractionAuthority({
      nodeId: 'worker',
      statePath: path,
      ownerConfig: config,
      ownerVerifier: verifier,
      maxTrustStalenessMs: 1000,
    })
    const first = openInteraction(authority, 'first')
    const second = openInteraction(authority, 'second')
    const proof = makeProof(
      owner,
      'cred-1',
      interactionDecisionBinding(first, 'allow', 'worker'),
      'one-shot-proof',
    )
    const confirmation = { revision: trust.revision, confirmedAt: 1900 }
    const decided = await authority.decideRemote({
      interactionId: first.id,
      value: 'allow',
      proof,
      trustState: trust,
      trustConfirmation: confirmation,
      now: 2000,
    })
    expect(decided.status).toBe('answered')

    const restarted = new InteractionAuthority({
      nodeId: 'worker',
      statePath: path,
      ownerConfig: config,
      ownerVerifier: verifier,
      maxTrustStalenessMs: 1000,
    })
    expect(restarted.pending().map((record) => record.id)).toEqual([second.id])
    await expect(
      restarted.decideRemote({
        interactionId: second.id,
        value: 'allow',
        proof,
        trustState: trust,
        trustConfirmation: confirmation,
        now: 2000,
      }),
    ).rejects.toMatchObject({ code: 'proof-replayed' })
  })

  it('rejects unproven, expired, wrong-target and stale-trust decisions while local UI still works', async () => {
    const owner = makeOwner()
    const trust = trustFor(owner)
    const authority = createAuthority('rejections')
    const unproven = openInteraction(authority, 'unproven')
    const expired = openInteraction(authority, 'expired')
    const wrongTarget = openInteraction(authority, 'wrong-target')
    const wrongAnswer = openInteraction(authority, 'wrong-answer')
    const stale = openInteraction(authority, 'stale-trust')
    const unconfirmed = openInteraction(authority, 'unconfirmed-trust')
    const confirmation = { revision: trust.revision, confirmedAt: 1900 }

    await expect(
      authority.decideRemote({
        interactionId: unproven.id,
        value: 'allow',
        trustState: trust,
        trustConfirmation: confirmation,
        now: 2000,
      }),
    ).rejects.toMatchObject({ code: 'owner-proof-required' })

    const expiredProof = makeProof(
      owner,
      'cred-1',
      interactionDecisionBinding(expired, 'allow', 'worker'),
      'expired-proof',
      { issuedAt: 1000, expiresAt: 1500 },
    )
    await expect(
      authority.decideRemote({
        interactionId: expired.id,
        value: 'allow',
        proof: expiredProof,
        trustState: trust,
        trustConfirmation: confirmation,
        now: 2000,
      }),
    ).rejects.toMatchObject({ code: 'proof-expired' })

    const wrongTargetProof = makeProof(
      owner,
      'cred-1',
      interactionDecisionBinding(wrongTarget, 'allow', 'other-worker'),
      'wrong-target',
    )
    await expect(
      authority.decideRemote({
        interactionId: wrongTarget.id,
        value: 'allow',
        proof: wrongTargetProof,
        trustState: trust,
        trustConfirmation: confirmation,
        now: 2000,
      }),
    ).rejects.toMatchObject({ code: 'binding-mismatch' })

    const wrongAnswerProof = makeProof(
      owner,
      'cred-1',
      interactionDecisionBinding(wrongAnswer, 'allow', 'worker'),
      'wrong-answer',
    )
    await expect(
      authority.decideRemote({
        interactionId: wrongAnswer.id,
        value: 'deny',
        proof: wrongAnswerProof,
        trustState: trust,
        trustConfirmation: confirmation,
        now: 2000,
      }),
    ).rejects.toMatchObject({ code: 'binding-mismatch' })

    const validProof = makeProof(
      owner,
      'cred-1',
      interactionDecisionBinding(stale, 'allow', 'worker'),
      'stale-trust',
    )
    await expect(
      authority.decideRemote({
        interactionId: stale.id,
        value: 'allow',
        proof: validProof,
        trustState: trust,
        // A newer confirmed revision means this worker has not synced a revocation.
        trustConfirmation: { revision: trust.revision + 1, confirmedAt: 1900 },
        now: 2000,
      }),
    ).rejects.toMatchObject({ code: 'trust-stale' })
    await expect(
      authority.decideRemote({
        interactionId: unconfirmed.id,
        value: 'allow',
        proof: validProof,
        trustState: trust,
        trustConfirmation: null,
        now: 2000,
      }),
    ).rejects.toMatchObject({ code: 'trust-unconfirmed' })
    await expect(
      authority.decideRemote({
        interactionId: stale.id,
        value: 'allow',
        proof: validProof,
        trustState: trust,
        trustConfirmation: { revision: trust.revision, confirmedAt: 500 },
        now: 2000,
      }),
    ).rejects.toMatchObject({ code: 'trust-stale' })

    const local = authority.decideLocally(unproven.id, 'allow', 2100)
    expect(local.decision?.source).toBe('local-owner-ui')
  })

  it('fails closed when a request expires', async () => {
    const owner = makeOwner()
    const trust = trustFor(owner)
    const authority = createAuthority('expiry')
    const interaction = openInteraction(authority, 'expires', { expiresAt: 1500 })
    expect(() => authority.decideLocally(interaction.id, 'allow', 1600)).toThrowError(
      expect.objectContaining({ code: 'expired' }),
    )
    expect(authority.get(interaction.id)?.status).toBe('expired')

    const second = openInteraction(authority, 'expires-remote', { expiresAt: 1500 })
    const proof = makeProof(
      owner,
      'cred-1',
      interactionDecisionBinding(second, 'allow', 'worker'),
      'too-late',
    )
    await expect(
      authority.decideRemote({
        interactionId: second.id,
        value: 'allow',
        proof,
        trustState: trust,
        trustConfirmation: { revision: trust.revision, confirmedAt: 1400 },
        now: 1600,
      }),
    ).rejects.toMatchObject({ code: 'expired' })
    expect(second.status).toBe('pending')
    expect(authority.get(second.id)?.status).toBe('expired')
  })
})
