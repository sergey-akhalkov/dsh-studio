import { describe, expect, it, vi } from 'vitest'
import { MeshDiscovery } from '../src/discovery.js'
import {
  confirmJoiner,
  createJoinRequest,
  deriveNodeFingerprint,
  derivePairingCode,
  generateNodeIdentity,
  type JoinRequest,
  type NodeCredential,
  PairingError,
  TrustRegistry,
  verifyNodeCredential,
} from '../src/pairing.js'

function expectPairingError(action: () => unknown, code: string): void {
  try {
    action()
  } catch (error) {
    expect(error).toBeInstanceOf(PairingError)
    expect((error as PairingError).code).toBe(code)
    return
  }
  throw new Error(`expected PairingError ${code}`)
}

function setup(ttlMs = 60_000): {
  now: () => number
  setNow: (value: number) => void
  trustedIdentity: ReturnType<typeof generateNodeIdentity>
  registry: TrustRegistry
} {
  let current = 1_000_000
  const trustedIdentity = generateNodeIdentity('trusted-pc')
  const registry = new TrustRegistry(trustedIdentity, {
    now: () => current,
    invitationTtlMs: ttlMs,
  })
  return {
    now: () => current,
    setNow: (value) => {
      current = value
    },
    trustedIdentity,
    registry,
  }
}

function pairNode(
  registry: TrustRegistry,
  inviterPublicKey: string,
  joiner: ReturnType<typeof generateNodeIdentity>,
  now: number,
  ttlMs = 60_000,
): {
  invitation: ReturnType<TrustRegistry['createInvitation']>
  request: JoinRequest
  credential: NodeCredential
} {
  const invitation = registry.createInvitation({ ttlMs })
  const request = createJoinRequest(joiner, invitation, now)
  const pending = registry.registerJoinRequest(request)
  const code = derivePairingCode({
    invitationId: invitation.id,
    inviterPublicKey,
    joinerPublicKey: joiner.publicKey,
  })
  expect(pending.code).toBe(code)
  const confirmation = confirmJoiner(joiner, request, code, now)
  registry.confirmTrusted(invitation.id, code)
  registry.acceptJoinerConfirmation(invitation.id, confirmation)
  const result = registry.completePairing(invitation.id)
  return { invitation, request, credential: result.credential }
}

describe('pairing and trust', () => {
  it('creates independent per-PC Ed25519 identities and matching fingerprints and codes', () => {
    const desk = generateNodeIdentity('desk')
    const laptop = generateNodeIdentity('laptop')
    expect(desk.nodeId).toBe('desk')
    expect(laptop.nodeId).toBe('laptop')
    expect(desk.publicKey).not.toBe(laptop.publicKey)
    expect(desk.privateKey.type).toBe('private')
    expect(desk.privateKey.asymmetricKeyType).toBe('ed25519')
    const fingerprint = deriveNodeFingerprint(desk.publicKey)
    expect(fingerprint).toMatch(/^[0-9A-F]{4}(-[0-9A-F]{4}){7}$/)
    expect(deriveNodeFingerprint(desk.publicKey)).toBe(fingerprint)
    expect(deriveNodeFingerprint(laptop.publicKey)).not.toBe(fingerprint)
    expect(generateNodeIdentity().nodeId).toMatch(/^node-[0-9a-f]{16}$/)
    expectPairingError(() => generateNodeIdentity('bad id'), 'invalid-identity')
    expectPairingError(() => deriveNodeFingerprint('not-a-key'), 'invalid-key')

    const inviter = desk.publicKey
    const base = {
      invitationId: 'invite-1',
      inviterPublicKey: inviter,
      joinerPublicKey: laptop.publicKey,
    }
    const code = derivePairingCode(base)
    expect(code).toMatch(/^[0-9A-F]{4}(-[0-9A-F]{4}){3}$/)
    expect(derivePairingCode({ ...base })).toBe(code)
    expect(derivePairingCode({ ...base, invitationId: 'invite-2' })).not.toBe(code)
    expect(derivePairingCode({ ...base, inviterPublicKey: laptop.publicKey })).not.toBe(code)
  })

  it('requires explicit confirmation on both sides before committing trust', () => {
    const { registry, trustedIdentity, now } = setup()
    const joiner = generateNodeIdentity('laptop')
    const invitation = registry.createInvitation()
    expect(registry.snapshot()).toEqual({ trusted: [], revoked: [] })
    const request = createJoinRequest(joiner, invitation, now())
    const pending = registry.registerJoinRequest(request)
    expect(registry.snapshot().trusted).toEqual([])
    expect(registry.authorizeNode(joiner.nodeId, joiner.publicKey)).toBe(false)
    expect(registry.getTrustedNode(joiner.nodeId)).toBeUndefined()

    const codeOnJoiner = derivePairingCode({
      invitationId: invitation.id,
      inviterPublicKey: trustedIdentity.publicKey,
      joinerPublicKey: joiner.publicKey,
    })
    const codeOnTrusted = derivePairingCode({
      invitationId: pending.invitationId,
      inviterPublicKey: pending.inviterPublicKey,
      joinerPublicKey: pending.joinerPublicKey,
    })
    expect(pending.code).toBe(codeOnJoiner)
    expect(codeOnTrusted).toBe(codeOnJoiner)
    expect(pending.inviterFingerprint).toBe(deriveNodeFingerprint(trustedIdentity.publicKey))
    expect(pending.joinerFingerprint).toBe(deriveNodeFingerprint(joiner.publicKey))
    expect(registry.getTrustedNode(trustedIdentity.nodeId)).toBeUndefined()

    const joinerConfirmation = confirmJoiner(joiner, request, codeOnJoiner, now())
    expect(registry.snapshot().trusted).toEqual([])
    registry.confirmTrusted(invitation.id, codeOnTrusted)
    expect(registry.snapshot().trusted).toEqual([])
    expect(registry.getPendingPairing(invitation.id)).toMatchObject({
      trustedConfirmed: true,
      joinerConfirmed: false,
    })
    expectPairingError(() => registry.completePairing(invitation.id), 'confirmation-required')
    expect(registry.snapshot().trusted).toEqual([])

    registry.acceptJoinerConfirmation(invitation.id, joinerConfirmation)
    expect(registry.snapshot().trusted).toEqual([])
    expect(registry.authorizeNode(joiner.nodeId, joiner.publicKey)).toBe(false)
    expect(registry.getPendingPairing(invitation.id)).toMatchObject({
      trustedConfirmed: true,
      joinerConfirmed: true,
    })

    const result = registry.completePairing(invitation.id)
    expect(result.trustedNode.nodeId).toBe('laptop')
    expect(result.trustedNode.publicKey).toBe(joiner.publicKey)
    expect(result.trustedNode.fingerprint).toBe(deriveNodeFingerprint(joiner.publicKey))
    expect(result.credential.nodeId).toBe('laptop')
    expect(result.credential.publicKey).toBe(joiner.publicKey)
    expect(registry.authorizeNode('laptop', joiner.publicKey)).toBe(true)
    expect(registry.authorizeNode('laptop', trustedIdentity.publicKey)).toBe(false)
    expect(registry.authorizeNode('unknown', joiner.publicKey)).toBe(false)
    expect(registry.authorizeCredential(result.credential)).toBe(true)
    expect(verifyNodeCredential(result.credential, trustedIdentity.publicKey)).toBe(true)
    expect(verifyNodeCredential(result.credential, joiner.publicKey)).toBe(false)
    expect(registry.getPendingPairing(invitation.id)).toBeUndefined()
    expect(registry.getTrustedNode('laptop')).toEqual(result.trustedNode)
    expect(registry.snapshot()).toEqual({
      trusted: [result.trustedNode],
      revoked: [],
    })
  })

  it('rejects mismatched codes and forged or mismatched confirmations without trust', () => {
    const { registry, trustedIdentity, now } = setup()
    const joiner = generateNodeIdentity('laptop')
    const invitation = registry.createInvitation()
    const request = createJoinRequest(joiner, invitation, now())
    const pending = registry.registerJoinRequest(request)
    const wrongCode = '0000-0000-0000-0000'
    expectPairingError(
      () => confirmJoiner(joiner, request, wrongCode, now()),
      'confirmation-mismatch',
    )
    expectPairingError(
      () => registry.confirmTrusted(invitation.id, wrongCode),
      'confirmation-mismatch',
    )
    expect(registry.getPendingPairing(invitation.id)).toMatchObject({
      trustedConfirmed: false,
      joinerConfirmed: false,
    })

    const confirmation = confirmJoiner(joiner, request, pending.code, now())
    expectPairingError(
      () =>
        registry.acceptJoinerConfirmation(invitation.id, {
          ...confirmation,
          code: wrongCode,
        }),
      'confirmation-mismatch',
    )
    expectPairingError(
      () =>
        registry.acceptJoinerConfirmation(invitation.id, {
          ...confirmation,
          signature: Buffer.from('forged').toString('base64'),
        }),
      'confirmation-invalid',
    )
    expect(registry.getPendingPairing(invitation.id)).toMatchObject({ joinerConfirmed: false })

    // A tampered join request and an invitation from another node are rejected.
    const other = generateNodeIdentity('other-trusted')
    const otherRegistry = new TrustRegistry(other, { now })
    const otherInvitation = otherRegistry.createInvitation()
    const otherRequest = createJoinRequest(joiner, otherInvitation, now())
    expectPairingError(() => registry.registerJoinRequest(otherRequest), 'invitation-mismatch')
    expectPairingError(
      () => registry.registerJoinRequest({ ...request, proof: otherRequest.proof }),
      'invalid-request',
    )
    expect(registry.snapshot().trusted).toEqual([])

    // The failed attempts committed nothing; matching confirmations still work.
    registry.confirmTrusted(invitation.id, pending.code)
    registry.acceptJoinerConfirmation(invitation.id, confirmation)
    const result = registry.completePairing(invitation.id)
    expect(registry.authorizeNode('laptop', joiner.publicKey)).toBe(true)
    expect(registry.authorizeCredential(result.credential)).toBe(true)
    expect(trustedIdentity.nodeId).toBe('trusted-pc')
  })

  it('rejects expired invitations and requires a fresh invitation', () => {
    const { registry, setNow } = setup(1000)
    const now = 10_000
    setNow(now)
    const joiner = generateNodeIdentity('laptop')
    const invitation = registry.createInvitation({ ttlMs: 1000 })
    const request = createJoinRequest(joiner, invitation, now)
    const pending = registry.registerJoinRequest(request)
    const confirmation = confirmJoiner(joiner, request, pending.code, now)
    registry.confirmTrusted(invitation.id, pending.code)
    registry.acceptJoinerConfirmation(invitation.id, confirmation)

    const expiredAt = invitation.expiresAt
    setNow(expiredAt)
    expectPairingError(() => registry.completePairing(invitation.id), 'invitation-expired')
    expect(registry.snapshot().trusted).toEqual([])
    expect(registry.authorizeNode('laptop', joiner.publicKey)).toBe(false)
    expectPairingError(() => createJoinRequest(joiner, invitation, expiredAt), 'invitation-expired')
    const lateInvitation = registry.createInvitation({ ttlMs: 1000 })
    setNow(expiredAt + 1)
    const lateRequest = createJoinRequest(joiner, lateInvitation, expiredAt + 1)
    setNow(lateInvitation.expiresAt)
    expectPairingError(() => registry.registerJoinRequest(lateRequest), 'invitation-expired')
    expectPairingError(
      () => confirmJoiner(joiner, lateRequest, pending.code, lateInvitation.expiresAt),
      'invitation-expired',
    )

    setNow(expiredAt + 2)
    const freshInvitation = registry.createInvitation({ ttlMs: 1000 })
    const freshRequest = createJoinRequest(joiner, freshInvitation, expiredAt + 2)
    const freshPending = registry.registerJoinRequest(freshRequest)
    const freshConfirmation = confirmJoiner(joiner, freshRequest, freshPending.code, expiredAt + 2)
    registry.confirmTrusted(freshInvitation.id, freshPending.code)
    registry.acceptJoinerConfirmation(freshInvitation.id, freshConfirmation)
    const result = registry.completePairing(freshInvitation.id)
    expect(registry.authorizeNode('laptop', joiner.publicKey)).toBe(true)
    expect(registry.authorizeCredential(result.credential)).toBe(true)
  })

  it('rejects reused invitations and commit attempts for a second node', () => {
    const { registry, trustedIdentity, now } = setup()
    const first = generateNodeIdentity('laptop')
    const second = generateNodeIdentity('tablet')
    const { invitation, request } = pairNode(registry, trustedIdentity.publicKey, first, now())
    expectPairingError(() => registry.completePairing(invitation.id), 'invitation-used')
    expectPairingError(() => registry.registerJoinRequest(request), 'invitation-used')
    const secondRequest = createJoinRequest(second, invitation, now())
    expectPairingError(() => registry.registerJoinRequest(secondRequest), 'invitation-used')
    expect(registry.authorizeNode('laptop', first.publicKey)).toBe(true)
    expect(registry.authorizeNode('tablet', second.publicKey)).toBe(false)
    expect(registry.snapshot().trusted).toHaveLength(1)

    // A second distinct join on an unused invitation is also a single-use conflict.
    const invitation2 = registry.createInvitation()
    const alpha = generateNodeIdentity('alpha')
    const beta = generateNodeIdentity('beta')
    registry.registerJoinRequest(createJoinRequest(alpha, invitation2, now()))
    expectPairingError(
      () => registry.registerJoinRequest(createJoinRequest(beta, invitation2, now())),
      'invitation-used',
    )
  })

  it('leaves no trust after a failed join and allows a fresh invitation to retry', () => {
    const { registry, trustedIdentity, now } = setup()
    const joiner = generateNodeIdentity('laptop')
    const invitation = registry.createInvitation()
    const request = createJoinRequest(joiner, invitation, now())
    const pending = registry.registerJoinRequest(request)
    const confirmation = confirmJoiner(joiner, request, pending.code, now())
    registry.confirmTrusted(invitation.id, pending.code)
    expectPairingError(() => registry.completePairing(invitation.id), 'confirmation-required')
    expect(registry.snapshot()).toEqual({ trusted: [], revoked: [] })
    expect(registry.authorizeNode('laptop', joiner.publicKey)).toBe(false)
    expect(registry.getPendingPairing(invitation.id)).toMatchObject({
      invitationId: pending.invitationId,
      joinerConfirmed: false,
      trustedConfirmed: true,
    })
    registry.acceptJoinerConfirmation(invitation.id, confirmation)
    expect(registry.snapshot().trusted).toEqual([])
    const fresh = pairNode(registry, trustedIdentity.publicKey, joiner, now())
    expect(registry.authorizeNode('laptop', joiner.publicKey)).toBe(true)
    expect(registry.authorizeCredential(fresh.credential)).toBe(true)
    expect(registry.snapshot().trusted).toHaveLength(1)
  })

  it('revokes a node and its old credential until a fresh human-confirmed pairing', () => {
    const { registry, trustedIdentity, now } = setup()
    const joiner = generateNodeIdentity('laptop')
    const { invitation, request, credential } = pairNode(
      registry,
      trustedIdentity.publicKey,
      joiner,
      now(),
    )
    expect(registry.revokeNode('unknown')).toBe(false)
    expect(registry.revokeNode('laptop')).toBe(true)
    expect(registry.revokeNode('laptop')).toBe(false)
    expect(registry.authorizeNode('laptop', joiner.publicKey)).toBe(false)
    expect(registry.authorizeCredential(credential)).toBe(false)
    expect(registry.snapshot().trusted).toEqual([])
    expect(registry.snapshot().revoked).toEqual([
      {
        nodeId: 'laptop',
        publicKey: joiner.publicKey,
        credentialId: credential.credentialId,
        revokedAt: now(),
      },
    ])
    // Old invitation, old request and an old confirmation cannot re-pair.
    expectPairingError(() => registry.completePairing(invitation.id), 'invitation-used')
    expectPairingError(() => registry.registerJoinRequest(request), 'invitation-used')
    const oldCode = derivePairingCode({
      invitationId: invitation.id,
      inviterPublicKey: trustedIdentity.publicKey,
      joinerPublicKey: joiner.publicKey,
    })
    const oldConfirmation = confirmJoiner(joiner, request, oldCode, now())
    expectPairingError(
      () => registry.acceptJoinerConfirmation(invitation.id, oldConfirmation),
      'invitation-used',
    )
  })

  it('rejects old credentials after re-pairing and issues a new credential', () => {
    const { registry, trustedIdentity, now } = setup()
    const joiner = generateNodeIdentity('laptop')
    const first = pairNode(registry, trustedIdentity.publicKey, joiner, now())
    expect(registry.revokeNode('laptop')).toBe(true)
    const second = pairNode(registry, trustedIdentity.publicKey, joiner, now())
    expect(second.credential.credentialId).not.toBe(first.credential.credentialId)
    expectPairingError(() => registry.completePairing(first.invitation.id), 'invitation-used')
    expect(registry.authorizeNode('laptop', joiner.publicKey)).toBe(true)
    expect(registry.authorizeCredential(second.credential)).toBe(true)
    expect(registry.authorizeCredential(first.credential)).toBe(false)
    expect(registry.snapshot().trusted).toEqual([
      expect.objectContaining({
        nodeId: 'laptop',
        credentialId: second.credential.credentialId,
      }),
    ])
    expect(registry.snapshot().revoked).toEqual([])
  })

  it('does not pair from discovery announcements', () => {
    const { registry, now } = setup()
    const joiner = generateNodeIdentity('laptop')
    const candidates: string[] = []
    const discovery = new MeshDiscovery({
      role: 'member',
      protocol: 'test-pairing-discovery',
      nodeId: 'trusted-pc',
      port: 43170,
      discoveryPort: 43171,
      authenticator: {
        clusterId: 'cluster-a',
        sign: (input) => input,
        verify: () => true,
      },
      now,
      targets: ['127.0.0.1'],
      targetPorts: [43171],
      onCandidate: (candidate) => candidates.push(candidate.nodeId),
    })
    discovery.handlePacket(
      Buffer.from(
        JSON.stringify({
          t: 'test-pairing-discovery',
          v: 1,
          kind: 'available',
          nodeId: joiner.nodeId,
          label: 'Laptop',
          port: 43170,
          joinPort: 43172,
          publicKey: joiner.publicKey,
          ts: now(),
        }),
      ),
      { address: '192.168.1.20' },
    )
    expect(candidates).toEqual(['laptop'])
    expect(registry.snapshot()).toEqual({ trusted: [], revoked: [] })
    expect(registry.authorizeNode('laptop', joiner.publicKey)).toBe(false)
    expectPairingError(() => registry.completePairing('laptop'), 'invalid-invitation')
  })

  it('rejects Telegram-derived secrets, never stores them and never logs them', () => {
    const { registry, trustedIdentity, now } = setup()
    const token = '123456789:AAFakeTelegramBotTokenForTests'
    const psk = 'deadbeefdeadbeefdeadbeefdeadbeef'
    const spies = [
      vi.spyOn(console, 'log'),
      vi.spyOn(console, 'info'),
      vi.spyOn(console, 'warn'),
      vi.spyOn(console, 'error'),
    ]
    try {
      expect(registry.authorizeNode('telegram-node', token)).toBe(false)
      expect(registry.authorizeCredential(token as unknown as NodeCredential)).toBe(false)
      expect(
        registry.authorizeCredential({
          nodeId: 'telegram-node',
          publicKey: token,
          credentialId: psk,
          invitationId: psk,
          issuerNodeId: trustedIdentity.nodeId,
          issuerPublicKey: trustedIdentity.publicKey,
          issuedAt: now(),
          signature: psk,
        }),
      ).toBe(false)
      expectPairingError(() => deriveNodeFingerprint(token), 'invalid-key')

      const joiner = generateNodeIdentity('laptop')
      const invitation = registry.createInvitation()
      const request = createJoinRequest(joiner, invitation, now())
      const forgedRequest: JoinRequest = {
        ...request,
        joinerNodeId: 'telegram-node',
        joinerPublicKey: psk,
        proof: token,
      }
      expectPairingError(() => registry.registerJoinRequest(forgedRequest), 'invalid-request')
      expect(registry.snapshot()).toEqual({ trusted: [], revoked: [] })
      expect(registry.getPendingPairing(invitation.id)).toBeUndefined()
      expect(JSON.stringify(registry.snapshot())).not.toContain(token)
      expect(JSON.stringify(registry.snapshot())).not.toContain(psk)

      const paired = pairNode(registry, trustedIdentity.publicKey, joiner, now())
      const serialized = JSON.stringify(registry.snapshot())
      expect(serialized).toContain(joiner.publicKey)
      expect(serialized).not.toContain(token)
      expect(serialized).not.toContain(psk)
      expect(JSON.stringify(paired.credential)).not.toContain(token)
      expect(JSON.stringify(paired.credential)).not.toContain(psk)
      for (const spy of spies) {
        for (const call of spy.mock.calls) {
          expect(JSON.stringify(call)).not.toContain(token)
          expect(JSON.stringify(call)).not.toContain(psk)
        }
      }
    } finally {
      for (const spy of spies) spy.mockRestore()
    }
  })

  it('keeps trust state public-only and protects it from snapshot mutation', () => {
    const { registry, trustedIdentity, now } = setup()
    const joiner = generateNodeIdentity('laptop')
    const { credential } = pairNode(registry, trustedIdentity.publicKey, joiner, now())
    const snapshot = registry.snapshot()
    const serialized = JSON.stringify(snapshot)
    const privateKey = Buffer.from(
      trustedIdentity.privateKey.export({ format: 'der', type: 'pkcs8' }),
    ).toString('base64')
    expect(serialized).not.toContain(privateKey)
    expect(serialized).not.toContain('privateKey')
    expect(serialized).not.toContain('secret')
    expect(serialized).not.toContain('token')
    expect(Object.keys(snapshot.trusted[0] ?? {}).sort()).toEqual([
      'credentialId',
      'fingerprint',
      'invitationId',
      'nodeId',
      'pairedAt',
      'publicKey',
    ])
    expect(Object.keys(credential).sort()).toEqual([
      'credentialId',
      'invitationId',
      'issuedAt',
      'issuerNodeId',
      'issuerPublicKey',
      'nodeId',
      'publicKey',
      'signature',
    ])
    const first = snapshot.trusted[0]
    if (first !== undefined) {
      ;(first as { nodeId: string }).nodeId = 'tampered'
    }
    const fetched = registry.getTrustedNode('laptop')
    if (fetched !== undefined) {
      ;(fetched as { publicKey: string }).publicKey = 'tampered'
    }
    expect(registry.snapshot().trusted).toHaveLength(1)
    expect(registry.snapshot().trusted[0]?.nodeId).toBe('laptop')
    expect(registry.snapshot().trusted[0]?.publicKey).toBe(joiner.publicKey)
    expect(registry.authorizeNode('laptop', joiner.publicKey)).toBe(true)
    expect(registry.authorizeCredential(credential)).toBe(true)
    expect(registry.getTrustedNode('laptop')?.nodeId).toBe('laptop')
  })
})
