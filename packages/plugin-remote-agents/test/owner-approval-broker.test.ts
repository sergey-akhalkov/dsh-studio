import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  canonicalOwnerProofMessage,
  type OwnerAuthorityConfig,
  type OwnerDeviceRecord,
  type OwnerProof,
} from '@dsh-studio/mesh-core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ClusterError } from '../src/host/cluster.js'
import {
  DEFAULT_OWNER_APPROVAL_ACTIONS,
  OwnerApprovalBroker,
  type OwnerApprovalRequestInput,
  ownerApprovalBinding,
} from '../src/host/owner-approval-broker.js'
import type {
  OwnerAssertionRequest,
  OwnerVerificationContext,
  OwnerVerificationHandle,
  OwnerVerificationRequestView,
  OwnerVerificationService,
} from '../src/host/owner-verification.js'
import { pluginSettingsProofBinding } from '../src/host/plugin-settings.js'

const tempDirs: string[] = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-owner-approval-'))
  tempDirs.push(dir)
  return dir
}

const DEVICE: OwnerDeviceRecord = {
  credentialId: 'owner-key-1',
  publicKey: 'synthetic-public-key',
  rpId: 'dsh.local',
  origin: 'https://dsh.local',
  label: 'Owner laptop',
  addedAt: 1000,
}

class FakeVerification {
  readonly requests = new Map<string, OwnerVerificationRequestView>()
  readonly beginInputs: OwnerAssertionRequest[] = []
  readonly failCalls: Array<{ requestId: string; code: string; message?: string }> = []
  unavailableCode: string | undefined
  private sequence = 0
  private readonly now: () => number

  constructor(now: () => number) {
    this.now = now
  }

  beginAssertion(input: OwnerAssertionRequest): OwnerVerificationHandle {
    if (this.unavailableCode !== undefined) {
      throw Object.assign(new Error('owner verification page is unavailable'), {
        code: this.unavailableCode,
      })
    }
    this.beginInputs.push(input)
    const requestId = `request-${++this.sequence}`
    const expiresAt = this.now() + (input.ttlMs ?? 120000)
    this.requests.set(requestId, {
      requestId,
      kind: 'assertion',
      state: 'pending',
      expiresAt,
    })
    this.inputs.set(requestId, input)
    return { requestId, url: `https://dsh.local/owner?request=${requestId}`, expiresAt }
  }

  approve(requestId: string, signature = 'valid-owner-signature'): void {
    const current = this.requests.get(requestId)
    if (current === undefined) throw new Error('unknown fake request')
    const stored = this.inputs.get(requestId)
    if (stored === undefined) throw new Error('missing assertion input')
    const now = this.now()
    const proof: OwnerProof = {
      version: 1,
      proofId: `proof-${requestId}`,
      nonce: `nonce-${requestId}`,
      credentialId: stored.device.credentialId,
      ...stored.binding,
      issuedAt: now,
      expiresAt: current.expiresAt,
      userVerified: true,
      signature,
    }
    this.requests.set(requestId, {
      ...current,
      state: 'completed',
      proof,
    })
  }

  deny(requestId: string): void {
    this.failRequest(requestId, 'denied', 'The owner denied this request')
  }

  private readonly inputs = new Map<string, OwnerAssertionRequest>()

  getRequest(requestId: string): OwnerVerificationRequestView | undefined {
    const request = this.requests.get(requestId)
    if (request === undefined) return undefined
    if (request.state === 'pending' && this.now() >= request.expiresAt) {
      this.failRequest(requestId, 'timed-out', 'owner verification timed out')
      return this.requests.get(requestId)
    }
    return this.requests.get(requestId)
  }

  failRequest(requestId: string, code: string, message?: string): OwnerVerificationRequestView {
    this.failCalls.push({ requestId, code, ...(message === undefined ? {} : { message }) })
    const request = this.requests.get(requestId)
    if (request === undefined) throw new Error('unknown fake request')
    const failed: OwnerVerificationRequestView = {
      ...request,
      state: 'failed',
      error: { code, message: message ?? code },
    }
    this.requests.set(requestId, failed)
    return failed
  }

  verify(
    proof: OwnerProof,
    message: string,
    device: OwnerDeviceRecord,
    config: OwnerAuthorityConfig,
  ): boolean {
    return (
      proof.signature === 'valid-owner-signature' &&
      proof.credentialId === device.credentialId &&
      device.rpId === config.rpId &&
      device.origin === config.origin &&
      message === canonicalOwnerProofMessage(proof)
    )
  }
}

function makeBroker(options: {
  now?: () => number
  owners?: readonly OwnerDeviceRecord[]
  statePath?: string
  openBrowser?: (url: string, requestId: string) => void
  allowedActions?: readonly string[]
  cluster?: { id: string }
}) {
  let nowValue = 1000
  const now = options.now ?? (() => nowValue)
  const verification = new FakeVerification(now)
  const broker = new OwnerApprovalBroker({
    verification: verification as unknown as Pick<
      OwnerVerificationService,
      'beginAssertion' | 'getRequest' | 'failRequest' | 'verify'
    >,
    owners: () => ({
      clusterId: options.cluster?.id ?? 'home',
      owners: options.owners ?? [DEVICE],
    }),
    now,
    ...(options.statePath === undefined ? {} : { statePath: options.statePath }),
    ...(options.openBrowser === undefined ? {} : { openBrowser: options.openBrowser }),
    ...(options.allowedActions === undefined ? {} : { allowedActions: options.allowedActions }),
  })
  return {
    broker,
    verification,
    advance(ms: number) {
      nowValue += ms
    },
    now: () => nowValue,
    makeBrokerForState(statePath: string) {
      return new OwnerApprovalBroker({
        verification: verification as unknown as Pick<
          OwnerVerificationService,
          'beginAssertion' | 'getRequest' | 'failRequest' | 'verify'
        >,
        owners: () => ({ clusterId: options.cluster?.id ?? 'home', owners: [DEVICE] }),
        now,
        statePath,
      })
    },
  }
}

const INITIALIZE: OwnerApprovalRequestInput = {
  action: 'hindsight.initialize',
  targetNode: 'pc-1',
  payloadHash: 'a'.repeat(64),
  revision: 7,
  nonce: 'op-nonce-1',
  context: { title: 'Initialize Hindsight cluster memory', detail: 'PC-1 repository and schedule' },
}

const CREDENTIAL: OwnerApprovalRequestInput = {
  action: 'hindsight.credential.write',
  targetNode: 'pc-1',
  credentialKind: 'llm',
  credentialMode: 'replace',
  revision: 2,
  nonce: 'credential-nonce',
  context: { title: 'Replace DeepSeek API key' },
}

describe('OwnerApprovalBroker', () => {
  it('returns a handle and context without proof, key or signing material', () => {
    const h = makeBroker({})
    const handle = h.broker.beginApproval(INITIALIZE)
    expect(Object.keys(handle).sort()).toEqual(
      ['action', 'expiresAt', 'label', 'requestId', 'targetNode', 'url'].sort(),
    )
    expect(handle).toMatchObject({
      action: 'hindsight.initialize',
      targetNode: 'pc-1',
      label: 'Owner laptop',
      expiresAt: 121000,
    })
    expect(handle.url).toContain(handle.requestId)
    expect(JSON.stringify(handle)).not.toContain('proof')
    expect(h.verification.beginInputs).toHaveLength(1)
    expect(h.verification.beginInputs[0]!.binding).toEqual({
      ...ownerApprovalBinding('home', INITIALIZE),
    })
    const context: OwnerVerificationContext | undefined = h.verification.beginInputs[0]!.context
    expect(context).toEqual({
      title: 'Initialize Hindsight cluster memory',
      detail: 'PC-1 repository and schedule',
      action: 'hindsight.initialize',
      targetNode: 'pc-1',
    })
    const status = h.broker.getApproval(handle.requestId)
    expect(status).toMatchObject({ state: 'pending', consumed: false })
    expect('proof' in status).toBe(false)
    expect(DEFAULT_OWNER_APPROVAL_ACTIONS).toContain('hindsight.initialize')
  })

  it('refuses actions outside the allowlist and malformed or secret-bearing requests before the ceremony', () => {
    const h = makeBroker({})
    expect(() => h.broker.beginApproval({ ...INITIALIZE, action: 'hindsight.delete' })).toThrow(
      expect.objectContaining({ code: 'owner-action-not-allowed' }),
    )
    expect(() => h.broker.beginApproval({ ...INITIALIZE, payloadHash: undefined })).toThrow(
      expect.objectContaining({ code: 'invalid-request' }),
    )
    expect(() => h.broker.beginApproval({ ...INITIALIZE, targetNode: '../bad node' })).toThrow(
      ClusterError,
    )
    expect(() =>
      h.broker.beginApproval({ ...INITIALIZE, secretValue: 'sentinel-secret-value' } as never),
    ).toThrow(expect.objectContaining({ code: 'invalid-request' }))
    expect(() =>
      h.broker.beginApproval({
        ...CREDENTIAL,
        payloadHash: 'secret-derived-hash',
      }),
    ).toThrow(expect.objectContaining({ code: 'invalid-request' }))
    expect(() => h.broker.beginApproval({ ...CREDENTIAL, nonce: undefined })).toThrow(
      expect.objectContaining({ code: 'invalid-request' }),
    )
    expect(() =>
      h.broker.beginApproval({
        ...CREDENTIAL,
        context: { title: 'Replace key', secret: 'sentinel-secret-value' } as never,
      }),
    ).toThrow(ClusterError)
    expect(h.verification.beginInputs).toHaveLength(0)
    expect(() => h.broker.beginApproval(INITIALIZE)).not.toThrow()
  })

  it('binds credential approvals to kind, mode, revision and nonce without a secret-derived hash', () => {
    const h = makeBroker({})
    const first = h.broker.beginApproval(CREDENTIAL)
    const second = h.broker.beginApproval({ ...CREDENTIAL, nonce: 'credential-nonce-2' })
    const firstBinding = h.verification.beginInputs[0]!.binding
    const secondBinding = h.verification.beginInputs[1]!.binding
    expect(firstBinding.action).toBe('hindsight.credential.write')
    expect(firstBinding.targetNode).toBe('pc-1')
    expect(firstBinding.payloadHash).not.toBe(secondBinding.payloadHash)
    expect(firstBinding.payloadHash).not.toContain('llm')
    expect(h.broker.getApproval(first.requestId).state).toBe('pending')
    expect(h.broker.getApproval(second.requestId).state).toBe('pending')
  })

  it('approves once, consumes the proof durably, and rejects replay after restart', async () => {
    const dir = tempDir()
    const statePath = join(dir, 'consumed.json')
    const h = makeBroker({ statePath })
    const handle = h.broker.beginApproval(INITIALIZE)
    h.verification.approve(handle.requestId)
    expect(h.broker.getApproval(handle.requestId)).toMatchObject({
      state: 'approved',
      consumed: false,
    })

    const operation = vi.fn(async (proof: OwnerProof) => proof.proofId)
    await expect(h.broker.authorize(handle.requestId, INITIALIZE, operation)).resolves.toBe(
      `proof-${handle.requestId}`,
    )
    expect(operation).toHaveBeenCalledTimes(1)
    expect(h.broker.getApproval(handle.requestId)).toMatchObject({ consumed: true })
    const persisted = JSON.parse(readFileSync(statePath, 'utf8')) as {
      schema: number
      consumed: Array<{ proofId: string; requestId: string }>
    }
    expect(persisted.schema).toBe(1)
    expect(persisted.consumed).toEqual([
      expect.objectContaining({
        proofId: `proof-${handle.requestId}`,
        requestId: handle.requestId,
      }),
    ])
    const text = readFileSync(statePath, 'utf8')
    expect(text).not.toContain('sentinel-secret-value')

    const replay = vi.fn()
    await expect(h.broker.authorize(handle.requestId, INITIALIZE, replay)).rejects.toMatchObject({
      code: 'proof-replayed',
    })
    expect(replay).not.toHaveBeenCalled()

    const proof = h.verification.requests.get(handle.requestId)?.proof
    expect(proof).toBeDefined()
    const restarted = h.makeBrokerForState(statePath)
    const afterRestart = vi.fn()
    await expect(restarted.authorizeProof(proof!, INITIALIZE, afterRestart)).rejects.toMatchObject({
      code: 'proof-replayed',
    })
    expect(afterRestart).not.toHaveBeenCalled()
  })

  it('rejects mismatched operations, invalid signatures, and approvals after expiry', async () => {
    const h = makeBroker({})
    const handle = h.broker.beginApproval(INITIALIZE)
    h.verification.approve(handle.requestId, 'bad-signature')
    const operation = vi.fn()
    await expect(h.broker.authorize(handle.requestId, INITIALIZE, operation)).rejects.toMatchObject(
      {
        code: 'invalid-proof',
      },
    )
    expect(operation).not.toHaveBeenCalled()

    const good = h.broker.beginApproval(INITIALIZE)
    h.verification.approve(good.requestId)
    await expect(
      h.broker.authorize(good.requestId, { ...INITIALIZE, revision: 8 }, operation),
    ).rejects.toMatchObject({ code: 'binding-mismatch' })
    expect(operation).not.toHaveBeenCalled()

    const expiring = h.broker.beginApproval(INITIALIZE)
    h.verification.approve(expiring.requestId)
    h.advance(120001)
    expect(h.broker.getApproval(expiring.requestId)).toMatchObject({
      state: 'expired',
      error: { code: 'timed-out' },
    })
    await expect(
      h.broker.authorize(expiring.requestId, INITIALIZE, operation),
    ).rejects.toMatchObject({ code: 'owner-approval-expired' })
    expect(operation).not.toHaveBeenCalled()
  })

  it('handles owner denial, cancellation, and browser unavailability without executing', async () => {
    const h = makeBroker({})
    const deniedHandle = h.broker.beginApproval(INITIALIZE)
    h.verification.deny(deniedHandle.requestId)
    expect(h.broker.getApproval(deniedHandle.requestId)).toMatchObject({
      state: 'denied',
      error: { code: 'denied' },
    })
    await expect(
      h.broker.authorize(deniedHandle.requestId, INITIALIZE, vi.fn()),
    ).rejects.toMatchObject({ code: 'owner-denied' })

    const cancelledHandle = h.broker.beginApproval(INITIALIZE)
    expect(h.broker.cancelApproval(cancelledHandle.requestId)).toMatchObject({
      state: 'cancelled',
      error: { code: 'cancelled' },
    })
    expect(h.verification.failCalls).toContainEqual(
      expect.objectContaining({ requestId: cancelledHandle.requestId, code: 'cancelled' }),
    )
    await expect(
      h.broker.authorize(cancelledHandle.requestId, INITIALIZE, vi.fn()),
    ).rejects.toMatchObject({ code: 'owner-approval-cancelled' })

    const noBrowser = makeBroker({
      openBrowser: () => {
        throw new Error('system browser cannot open')
      },
    })
    expect(() => noBrowser.broker.beginApproval(INITIALIZE)).toThrow(
      expect.objectContaining({ code: 'missing-browser' }),
    )
    expect(noBrowser.verification.failCalls).toContainEqual(
      expect.objectContaining({ code: 'missing-browser' }),
    )
  })

  it('reports unavailable owner enrollment and verification service errors clearly', () => {
    const noOwner = makeBroker({ owners: [] })
    expect(() => noOwner.broker.beginApproval(INITIALIZE)).toThrow(
      expect.objectContaining({ code: 'owner-proof-required' }),
    )
    expect(noOwner.verification.beginInputs).toHaveLength(0)

    const unavailable = makeBroker({})
    unavailable.verification.unavailableCode = 'stopped'
    expect(() => unavailable.broker.beginApproval(INITIALIZE)).toThrow(
      expect.objectContaining({ code: 'owner-verification-unavailable' }),
    )
  })

  it('invalidates a pending approval when the cluster identity changes before authorization', async () => {
    const cluster = { id: 'home' }
    const h = makeBroker({ cluster })
    const handle = h.broker.beginApproval(INITIALIZE)
    h.verification.approve(handle.requestId)
    cluster.id = 'other-cluster'
    const operation = vi.fn()
    await expect(h.broker.authorize(handle.requestId, INITIALIZE, operation)).rejects.toMatchObject(
      {
        code: 'binding-mismatch',
      },
    )
    expect(operation).not.toHaveBeenCalled()
  })

  it('invalidates a settings approval when the cluster identity changes', async () => {
    const cluster = { id: 'home' }
    const h = makeBroker({ cluster })
    const subject = {
      namespace: 'hindsight-memory',
      schemaVersion: 1,
      value: { enabled: true },
      expectedRevision: 0,
    }
    const settingsInput: OwnerApprovalRequestInput = {
      action: 'hindsight.settings.update',
      targetNode: 'pc-1',
      payloadHash: pluginSettingsProofBinding('home', subject, 'pc-1').payloadHash,
      revision: 0,
      nonce: 'settings-cluster-change',
      context: { title: 'Save Hindsight memory settings' },
    }
    const handle = h.broker.beginApproval(settingsInput)
    h.verification.approve(handle.requestId)
    cluster.id = 'other-cluster'
    const operation = vi.fn()
    await expect(
      h.broker.authorize(handle.requestId, settingsInput, operation),
    ).rejects.toMatchObject({
      code: 'binding-mismatch',
    })
    expect(operation).not.toHaveBeenCalled()
  })

  it('durably revokes an approved proof when the approval is cancelled', async () => {
    const dir = tempDir()
    const statePath = join(dir, 'consumed.json')
    const h = makeBroker({ statePath })
    const handle = h.broker.beginApproval(INITIALIZE)
    h.verification.approve(handle.requestId)
    const proof = h.verification.requests.get(handle.requestId)?.proof
    expect(proof).toBeDefined()
    expect(h.broker.getApproval(handle.requestId).state).toBe('approved')
    expect(h.broker.cancelApproval(handle.requestId)).toMatchObject({ state: 'cancelled' })

    const direct = vi.fn()
    await expect(h.broker.authorizeProof(proof!, INITIALIZE, direct)).rejects.toMatchObject({
      code: 'proof-replayed',
    })
    expect(direct).not.toHaveBeenCalled()
    await expect(h.broker.authorize(handle.requestId, INITIALIZE, direct)).rejects.toMatchObject({
      code: 'owner-approval-cancelled',
    })
    expect(direct).not.toHaveBeenCalled()

    const restarted = h.makeBrokerForState(statePath)
    await expect(restarted.authorizeProof(proof!, INITIALIZE, direct)).rejects.toMatchObject({
      code: 'proof-replayed',
    })
    expect(direct).not.toHaveBeenCalled()
  })

  it('revokes an already completed ceremony even when status was never polled', async () => {
    const dir = tempDir()
    const statePath = join(dir, 'consumed.json')
    const h = makeBroker({ statePath })
    const handle = h.broker.beginApproval(INITIALIZE)
    h.verification.approve(handle.requestId)
    const proof = h.verification.requests.get(handle.requestId)?.proof
    expect(proof).toBeDefined()
    expect(h.broker.isProofRevoked(proof!.proofId)).toBe(false)
    expect(h.broker.cancelApproval(handle.requestId)).toMatchObject({ state: 'cancelled' })
    expect(h.broker.isProofRevoked(proof!.proofId)).toBe(true)
    const direct = vi.fn()
    await expect(h.broker.authorizeProof(proof!, INITIALIZE, direct)).rejects.toMatchObject({
      code: 'proof-replayed',
    })
    const restarted = h.makeBrokerForState(statePath)
    await expect(restarted.authorizeProof(proof!, INITIALIZE, direct)).rejects.toMatchObject({
      code: 'proof-replayed',
    })
    expect(direct).not.toHaveBeenCalled()
  })
})
