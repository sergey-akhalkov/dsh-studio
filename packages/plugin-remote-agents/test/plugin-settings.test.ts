import { generateKeyPairSync, type KeyObject, sign, verify } from 'node:crypto'
import {
  canonicalOwnerProofMessage,
  emptyOwnerTrustState,
  type OwnerAuthorityConfig,
  type OwnerProof,
  type OwnerProofVerifier,
} from '@dsh-studio/mesh-core'
import { describe, expect, it, vi } from 'vitest'
import { ClusterError } from '../src/host/cluster.js'
import { initialLeadReplicatedState, type LeadReplicatedState } from '../src/host/lead.js'
import { OwnerApprovalBroker } from '../src/host/owner-approval-broker.js'
import type {
  OwnerAssertionRequest,
  OwnerVerificationHandle,
  OwnerVerificationRequestView,
  OwnerVerificationService,
} from '../src/host/owner-verification.js'
import {
  type ClusterPluginHostStatus,
  ClusterPluginService,
  type ClusterPluginServiceHost,
} from '../src/host/plugin-service.js'
import {
  applyPluginSettingsCommand,
  initialPluginSettingsState,
  type PluginSettingsReplicatedCommand,
  type PluginSettingsUpdateSubject,
  pluginInitializationSettingsProofBinding,
  pluginSettingsProofBinding,
  validatePluginSettingsUpdate,
} from '../src/host/plugin-settings.js'

const CLUSTER = 'home'
const RP_ID = 'dsh.local'
const ORIGIN = 'https://dsh.local'
const CONFIG: OwnerAuthorityConfig = { clusterId: CLUSTER, rpId: RP_ID, origin: ORIGIN }
const OWNER_CREDENTIAL = 'owner-1'

interface TestOwner {
  readonly publicKey: string
  readonly privateKey: KeyObject
  readonly sign: (message: string) => string
}

function makeOwner(): TestOwner {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  return {
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    privateKey,
    sign: (message) => sign(null, Buffer.from(message, 'utf8'), privateKey).toString('base64url'),
  }
}

const owner = makeOwner()

const verifier: OwnerProofVerifier = {
  verify: (proof, message, device) => {
    try {
      return verify(
        null,
        Buffer.from(message, 'utf8'),
        device.publicKey,
        Buffer.from(proof.signature, 'base64url'),
      )
    } catch {
      return false
    }
  },
}

function makeState(): LeadReplicatedState {
  return {
    ...initialLeadReplicatedState(CLUSTER),
    pluginSettings: initialPluginSettingsState(),
    ownerTrust: {
      ...emptyOwnerTrustState(CLUSTER),
      configured: true,
      revision: 1,
      ownerDevices: [
        {
          credentialId: OWNER_CREDENTIAL,
          publicKey: owner.publicKey,
          rpId: RP_ID,
          origin: ORIGIN,
          label: 'Owner laptop',
          addedAt: 1000,
        },
      ],
    },
  }
}

function bindingFor(subject: PluginSettingsUpdateSubject, actorNodeId = 'pc-1') {
  return pluginSettingsProofBinding(CLUSTER, subject, actorNodeId)
}

function makeProof(
  subject: PluginSettingsUpdateSubject,
  proofId: string,
  actorNodeId = 'pc-1',
  mutate: Partial<OwnerProof> = {},
): OwnerProof {
  const unsigned: OwnerProof = {
    version: 1,
    proofId,
    nonce: `nonce-${proofId}`,
    credentialId: OWNER_CREDENTIAL,
    ...bindingFor(subject, actorNodeId),
    issuedAt: 1000,
    expiresAt: 2000,
    userVerified: true,
    signature: 'pending',
  }
  return { ...unsigned, signature: owner.sign(canonicalOwnerProofMessage(unsigned)), ...mutate }
}

function makeInitializeProof(
  subject: PluginSettingsUpdateSubject,
  proofId: string,
  actorNodeId = 'pc-1',
): OwnerProof {
  const unsigned: OwnerProof = {
    version: 1,
    proofId,
    nonce: `nonce-${proofId}`,
    credentialId: OWNER_CREDENTIAL,
    ...pluginInitializationSettingsProofBinding(CLUSTER, subject, actorNodeId),
    issuedAt: 1000,
    expiresAt: 2000,
    userVerified: true,
    signature: 'pending',
  }
  return { ...unsigned, signature: owner.sign(canonicalOwnerProofMessage(unsigned)) }
}

function command(
  subject: PluginSettingsUpdateSubject,
  proof: OwnerProof,
  overrides: Record<string, unknown> = {},
): PluginSettingsReplicatedCommand {
  return {
    type: 'plugin.settings.update',
    id: `cmd-${proof.proofId}`,
    clusterId: CLUSTER,
    ...subject,
    actorNodeId: 'pc-1',
    at: 1500,
    proof,
    ...overrides,
  } as PluginSettingsReplicatedCommand
}

const VALID_SUBJECT: PluginSettingsUpdateSubject = {
  namespace: 'hindsight-memory',
  schemaVersion: 1,
  value: {
    enabled: true,
    remote: { url: 'https://github.com/acme/hindsight-memory.git', branch: 'cluster-memory' },
    backup: { scheduleMinutes: 5 },
    llm: { provider: 'deepseek', model: 'deepseek-chat' },
  },
  expectedRevision: 0,
}

async function apply(state: LeadReplicatedState, entry: PluginSettingsReplicatedCommand) {
  return await applyPluginSettingsCommand(
    state,
    { index: 2, term: 1, command: entry },
    entry,
    CONFIG,
    verifier,
  )
}

describe('replicated plugin settings', () => {
  it('replicates a complete object once and catches up a new node from the same log', async () => {
    const first = makeState()
    const proof = makeProof(VALID_SUBJECT, 'settings-1')
    const next = await apply(first, command(VALID_SUBJECT, proof))

    expect(next).not.toBe(first)
    expect(next.ownerTrust.consumedProofIds).toContain('settings-1')
    expect(next.pluginSettings.entries['hindsight-memory']).toMatchObject({
      namespace: 'hindsight-memory',
      schemaVersion: 1,
      revision: 1,
      updatedAt: 1500,
      updatedBy: 'pc-1',
      proofId: 'settings-1',
      value: VALID_SUBJECT.value,
    })

    const joiner = makeState()
    const caughtUp = await apply(
      joiner,
      command(VALID_SUBJECT, makeProof(VALID_SUBJECT, 'settings-1')),
    )
    expect(caughtUp.pluginSettings).toEqual(next.pluginSettings)
    expect(caughtUp.ownerTrust.consumedProofIds).toContain('settings-1')
  })

  it('rejects forged, replayed, mismatched and stale revisions without changing state', async () => {
    const initial = makeState()
    const proof = makeProof(VALID_SUBJECT, 'settings-1')
    const accepted = await apply(initial, command(VALID_SUBJECT, proof))
    expect(accepted).not.toBe(initial)

    expect(await apply(accepted, command(VALID_SUBJECT, proof))).toBe(accepted)

    const changed = {
      ...VALID_SUBJECT,
      value: { ...(VALID_SUBJECT.value as Record<string, unknown>), enabled: false },
    }
    expect(
      await apply(makeState(), command(changed, makeProof(VALID_SUBJECT, 'settings-2'))),
    ).toEqual(makeState())

    const badSignature = makeProof(VALID_SUBJECT, 'settings-3', 'pc-1', { signature: 'bad' })
    expect(await apply(makeState(), command(VALID_SUBJECT, badSignature))).toEqual(makeState())

    const staleSubject = { ...VALID_SUBJECT, expectedRevision: 0 }
    const staleProof = makeProof(staleSubject, 'settings-4')
    expect(await apply(accepted, command(staleSubject, staleProof))).toBe(accepted)
  })

  it('validates the complete object and rejects secrets and machine-local values', async () => {
    const invalidSubjects: PluginSettingsUpdateSubject[] = [
      { ...VALID_SUBJECT, namespace: 'Bad Namespace' },
      { ...VALID_SUBJECT, namespace: '' },
      { ...VALID_SUBJECT, schemaVersion: 0 },
      { ...VALID_SUBJECT, expectedRevision: -1 },
      { ...VALID_SUBJECT, value: [] },
      { ...VALID_SUBJECT, value: null },
      { ...VALID_SUBJECT, value: { nested: undefined } },
      { ...VALID_SUBJECT, value: { score: Number.NaN } },
      { ...VALID_SUBJECT, value: { apiKey: 'sk-synthetic-secret-value' } },
      { ...VALID_SUBJECT, value: { nested: { access_token: 'token-value' } } },
      { ...VALID_SUBJECT, value: { webhooks: [{ secret: 'signing-secret' }] } },
      { ...VALID_SUBJECT, value: { note: 'Bearer synthetic-token' } },
      { ...VALID_SUBJECT, value: { pem: ['-----BEGIN', 'PRIVATE KEY-----abc'].join(' ') } },
      {
        ...VALID_SUBJECT,
        value: { remote: { url: 'https://user:pass@example.invalid/repo.git' } },
      },
      {
        ...VALID_SUBJECT,
        value: { runtimeRoot: ['C', ':', '\\', 'Users', '\\', 'owner', '\\', 'runtime'].join('') },
      },
      { ...VALID_SUBJECT, value: { note: '/tmp/hindsight' } },
      { ...VALID_SUBJECT, value: { mirrorPath: 'mirror' } },
      { ...VALID_SUBJECT, value: { port: 8888 } },
    ]

    for (const [index, subject] of invalidSubjects.entries()) {
      expect(() =>
        validatePluginSettingsUpdate(
          subject.namespace,
          subject.schemaVersion,
          subject.value,
          subject.expectedRevision,
        ),
      ).toThrow(ClusterError)
      const state = makeState()
      const proof = makeProof(subject, `invalid-${index}`)
      const next = await apply(state, command(subject, proof))
      expect(next).toBe(state)
      expect(next.ownerTrust.consumedProofIds).toEqual([])
    }
  })

  it('exposes typed validation errors without echoing the rejected secret', () => {
    try {
      validatePluginSettingsUpdate('hindsight-memory', 1, {
        nested: { apiKey: 'sk-synthetic-secret-value' },
      })
      throw new Error('expected validation failure')
    } catch (error) {
      expect(error).toBeInstanceOf(ClusterError)
      expect((error as Error).message).toContain('nested.apiKey')
      expect((error as Error).message).not.toContain('sk-synthetic-secret-value')
      expect((error as ClusterError).code).toBe('invalid-request')
    }
  })
})

describe('ClusterPluginService settings API', () => {
  function settingsHarness() {
    let state = makeState()
    let now = 1500
    const status: ClusterPluginHostStatus = {
      configured: true,
      running: true,
      nodeId: 'pc-1',
      clusterId: CLUSTER,
      role: 'voter',
      leaderId: 'pc-1',
      activeLeader: true,
      term: 1,
      commitIndex: 1,
      quorum: 1,
      voters: ['pc-1'],
      workers: [],
      lease: null,
    }
    const propose = vi.fn(async (raw: unknown) => {
      const entry = raw as PluginSettingsReplicatedCommand
      state = await applyPluginSettingsCommand(
        state,
        { index: state.ownerTrust.revision + 1, term: 1, command: entry },
        entry,
        CONFIG,
        verifier,
      )
    })
    const host: ClusterPluginServiceHost = {
      status: () => status,
      authorizePeer: () => undefined,
      requestPeer: async () => {
        throw new Error('unexpected peer call')
      },
      registerInbound: () => () => undefined,
      pluginSettingsState: () => state.pluginSettings,
      propose,
      now: () => now,
    }
    return {
      service: new ClusterPluginService({ host, pollIntervalMs: 0 }),
      propose,
      state: () => state,
      setNow(value: number) {
        now = value
      },
    }
  }

  it('reads published objects and writes revisioned updates through the owner proof', async () => {
    const h = settingsHarness()
    expect(h.service.getPluginSettings('hindsight-memory')).toBeUndefined()

    const proof = makeProof(VALID_SUBJECT, 'api-1')
    const entry = await h.service.setPluginSettings({
      namespace: VALID_SUBJECT.namespace,
      schemaVersion: VALID_SUBJECT.schemaVersion,
      value: VALID_SUBJECT.value,
      expectedRevision: 0,
      proof,
    })
    expect(entry.revision).toBe(1)
    expect(entry.updatedAt).toBe(1500)
    expect(h.propose).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'plugin.settings.update',
        clusterId: CLUSTER,
        actorNodeId: 'pc-1',
        namespace: 'hindsight-memory',
        expectedRevision: 0,
      }),
    )
    const read = h.service.getPluginSettings<typeof VALID_SUBJECT.value>('hindsight-memory')
    expect(read?.value).toEqual(VALID_SUBJECT.value)
    ;(read!.value as { enabled: boolean }).enabled = false
    expect(h.service.getPluginSettings('hindsight-memory')?.value).toMatchObject({ enabled: true })
  })

  it('rejects conflicts, invalid objects, wrong bindings, and silently refused proofs before publishing', async () => {
    const h = settingsHarness()
    const validProof = makeProof(VALID_SUBJECT, 'api-1')
    await h.service.setPluginSettings({
      ...VALID_SUBJECT,
      value: VALID_SUBJECT.value,
      proof: validProof,
    })
    h.propose.mockClear()

    await expect(
      h.service.setPluginSettings({
        ...VALID_SUBJECT,
        expectedRevision: 0,
        proof: makeProof(VALID_SUBJECT, 'api-2'),
      }),
    ).rejects.toMatchObject({ code: 'conflict' })
    expect(h.propose).not.toHaveBeenCalled()

    await expect(
      h.service.setPluginSettings({
        ...VALID_SUBJECT,
        expectedRevision: 1,
        value: { token: 'secret-value' },
        proof: makeProof({ ...VALID_SUBJECT, value: { token: 'secret-value' } }, 'api-3'),
      }),
    ).rejects.toMatchObject({ code: 'invalid-request' })
    expect(h.propose).not.toHaveBeenCalled()

    const wrongBinding = makeProof(VALID_SUBJECT, 'api-4')
    await expect(
      h.service.setPluginSettings({
        ...VALID_SUBJECT,
        expectedRevision: 1,
        value: { ...(VALID_SUBJECT.value as Record<string, unknown>), enabled: false },
        proof: wrongBinding,
      }),
    ).rejects.toMatchObject({ code: 'binding-mismatch' })
    expect(h.propose).not.toHaveBeenCalled()

    const forged = makeProof({ ...VALID_SUBJECT, expectedRevision: 1 }, 'api-5', 'pc-1', {
      signature: 'bad',
    })
    await expect(
      h.service.setPluginSettings({ ...VALID_SUBJECT, expectedRevision: 1, proof: forged }),
    ).rejects.toMatchObject({ code: 'proposal-rejected' })
    expect(h.state().pluginSettings.entries['hindsight-memory']?.revision).toBe(1)
  })

  it('rejects expired and not-yet-valid owner proofs before proposing settings', async () => {
    const expired = settingsHarness()
    expired.setNow(2500)
    await expect(
      expired.service.setPluginSettings({
        ...VALID_SUBJECT,
        proof: makeProof(VALID_SUBJECT, 'expired-proof'),
      }),
    ).rejects.toMatchObject({ code: 'proof-expired' })
    expect(expired.propose).not.toHaveBeenCalled()

    const early = settingsHarness()
    early.setNow(500)
    await expect(
      early.service.setPluginSettings({
        ...VALID_SUBJECT,
        proof: makeProof(VALID_SUBJECT, 'early-proof'),
      }),
    ).rejects.toMatchObject({ code: 'proof-not-yet-valid' })
    expect(early.propose).not.toHaveBeenCalled()
  })

  it('reports a conflict to the losing concurrent proposal instead of returning the winner entry', async () => {
    let state = makeState()
    const pending: Array<{ command: PluginSettingsReplicatedCommand; resolve: () => void }> = []
    const propose = vi.fn(
      (command: unknown) =>
        new Promise<void>((resolve) => {
          pending.push({ command: command as PluginSettingsReplicatedCommand, resolve })
        }),
    )
    const host: ClusterPluginServiceHost = {
      status: () => ({
        configured: true,
        running: true,
        nodeId: 'pc-1',
        clusterId: CLUSTER,
        role: 'voter',
        leaderId: 'pc-1',
        activeLeader: true,
        term: 1,
        commitIndex: 1,
        quorum: 1,
        voters: ['pc-1'],
        workers: [],
        lease: null,
      }),
      authorizePeer: () => undefined,
      requestPeer: async () => {
        throw new Error('unexpected peer call')
      },
      registerInbound: () => () => undefined,
      pluginSettingsState: () => state.pluginSettings,
      propose,
      now: () => 1500,
    }
    const service = new ClusterPluginService({ host, pollIntervalMs: 0 })
    const first = service.setPluginSettings({
      ...VALID_SUBJECT,
      proof: makeProof(VALID_SUBJECT, 'concurrent-1'),
    })
    const second = service.setPluginSettings({
      ...VALID_SUBJECT,
      proof: makeProof(VALID_SUBJECT, 'concurrent-2'),
    })
    await Promise.resolve()
    expect(pending).toHaveLength(2)

    state = await applyPluginSettingsCommand(
      state,
      { index: 2, term: 1, command: pending[0]!.command },
      pending[0]!.command,
      CONFIG,
      verifier,
    )
    pending[0]!.resolve()
    await expect(first).resolves.toMatchObject({ revision: 1, proofId: 'concurrent-1' })

    state = await applyPluginSettingsCommand(
      state,
      { index: 3, term: 1, command: pending[1]!.command },
      pending[1]!.command,
      CONFIG,
      verifier,
    )
    pending[1]!.resolve()
    await expect(second).rejects.toMatchObject({ code: 'conflict' })
    expect(state.pluginSettings.entries['hindsight-memory']?.proofId).toBe('concurrent-1')
  })

  it('accepts an OwnerApprovalBroker proof through the replicated settings API exactly once', async () => {
    const now = 1000
    let state = makeState()
    const requests = new Map<
      string,
      { request: OwnerAssertionRequest; expiresAt: number; view: OwnerVerificationRequestView }
    >()
    let sequence = 0
    const ceremony = {
      beginAssertion(input: OwnerAssertionRequest): OwnerVerificationHandle {
        const requestId = `settings-request-${++sequence}`
        const expiresAt = now + (input.ttlMs ?? 120000)
        requests.set(requestId, {
          request: input,
          expiresAt,
          view: { requestId, kind: 'assertion', state: 'pending', expiresAt },
        })
        return { requestId, url: `https://dsh.local/owner?request=${requestId}`, expiresAt }
      },
      getRequest(requestId: string): OwnerVerificationRequestView | undefined {
        return requests.get(requestId)?.view
      },
      failRequest(requestId: string, code: string, message?: string): OwnerVerificationRequestView {
        const entry = requests.get(requestId)
        if (entry === undefined) throw new Error('unknown request')
        entry.view = {
          ...entry.view,
          state: 'failed',
          error: { code, message: message ?? code },
        }
        return entry.view
      },
      verify: verifier.verify,
    }
    const approve = (requestId: string) => {
      const entry = requests.get(requestId)
      if (entry === undefined) throw new Error('unknown request')
      const unsigned: OwnerProof = {
        version: 1,
        proofId: `broker-proof-${requestId}`,
        nonce: `broker-nonce-${requestId}`,
        credentialId: entry.request.device.credentialId,
        ...entry.request.binding,
        issuedAt: now,
        expiresAt: entry.expiresAt,
        userVerified: true,
        signature: 'pending',
      }
      entry.view = {
        ...entry.view,
        state: 'completed',
        proof: {
          ...unsigned,
          signature: owner.sign(canonicalOwnerProofMessage(unsigned)),
        },
      }
    }
    const propose = vi.fn(async (raw: unknown) => {
      const command = raw as PluginSettingsReplicatedCommand
      state = await applyPluginSettingsCommand(
        state,
        { index: state.ownerTrust.revision + 1, term: 1, command },
        command,
        CONFIG,
        verifier,
      )
    })
    const host: ClusterPluginServiceHost = {
      status: () => ({
        configured: true,
        running: true,
        nodeId: 'pc-1',
        clusterId: CLUSTER,
        role: 'voter',
        leaderId: 'pc-1',
        activeLeader: true,
        term: 1,
        commitIndex: 1,
        quorum: 1,
        voters: ['pc-1'],
        workers: [],
        lease: null,
      }),
      authorizePeer: () => undefined,
      requestPeer: async () => {
        throw new Error('unexpected peer call')
      },
      registerInbound: () => () => undefined,
      pluginSettingsState: () => state.pluginSettings,
      propose,
      now: () => now,
    }
    const service = new ClusterPluginService({ host, pollIntervalMs: 0 })
    const broker = new OwnerApprovalBroker({
      verification: ceremony as unknown as Pick<
        OwnerVerificationService,
        'beginAssertion' | 'getRequest' | 'failRequest' | 'verify'
      >,
      owners: () => ({ clusterId: CLUSTER, owners: state.ownerTrust.ownerDevices }),
      now: () => now,
    })
    service.setSettingsProofLifecycle({
      begin: (proof) => broker.beginSettingsProof(proof),
      finish: (proof, committed) => broker.finishSettingsProof(proof, committed),
    })
    const subject = VALID_SUBJECT
    const approvalInput = {
      action: 'hindsight.settings.update',
      targetNode: 'pc-1',
      payloadHash: pluginSettingsProofBinding(CLUSTER, subject, 'pc-1').payloadHash,
      revision: 0,
      nonce: 'settings-approval-1',
      context: { title: 'Save Hindsight memory settings' },
    }
    const handle = broker.beginApproval(approvalInput)
    approve(handle.requestId)
    const committed = await broker.authorize(handle.requestId, approvalInput, async (proof) => {
      return await service.setPluginSettings({
        namespace: subject.namespace,
        schemaVersion: subject.schemaVersion,
        value: subject.value,
        expectedRevision: 0,
        proof,
      })
    })
    expect(committed).toMatchObject({
      revision: 1,
      proofId: `broker-proof-${handle.requestId}`,
      value: subject.value,
    })
    expect(state.ownerTrust.consumedProofIds).toContain(`broker-proof-${handle.requestId}`)
    expect(broker.getApproval(handle.requestId)).toMatchObject({
      state: 'approved',
      consumed: true,
    })
    const replay = vi.fn()
    await expect(broker.authorize(handle.requestId, approvalInput, replay)).rejects.toMatchObject({
      code: 'proof-replayed',
    })
    expect(replay).not.toHaveBeenCalled()
  })

  it('accepts an initialization approval proof through the real broker, settings service and reducer', async () => {
    const now = 1000
    let state = makeState()
    const requests = new Map<
      string,
      { request: OwnerAssertionRequest; expiresAt: number; view: OwnerVerificationRequestView }
    >()
    let sequence = 0
    const ceremony = {
      beginAssertion(input: OwnerAssertionRequest): OwnerVerificationHandle {
        const requestId = `initialize-request-${++sequence}`
        const expiresAt = now + (input.ttlMs ?? 120000)
        requests.set(requestId, {
          request: input,
          expiresAt,
          view: { requestId, kind: 'assertion', state: 'pending', expiresAt },
        })
        return { requestId, url: `https://dsh.local/owner?request=${requestId}`, expiresAt }
      },
      getRequest(requestId: string): OwnerVerificationRequestView | undefined {
        return requests.get(requestId)?.view
      },
      failRequest(requestId: string, code: string, message?: string): OwnerVerificationRequestView {
        const entry = requests.get(requestId)
        if (entry === undefined) throw new Error('unknown request')
        entry.view = {
          ...entry.view,
          state: 'failed',
          error: { code, message: message ?? code },
        }
        return entry.view
      },
      verify: verifier.verify,
    }
    const approve = (requestId: string) => {
      const entry = requests.get(requestId)
      if (entry === undefined) throw new Error('unknown request')
      const unsigned: OwnerProof = {
        version: 1,
        proofId: `initialize-proof-${requestId}`,
        nonce: `verification-nonce-${requestId}`,
        credentialId: entry.request.device.credentialId,
        ...entry.request.binding,
        issuedAt: now,
        expiresAt: entry.expiresAt,
        userVerified: true,
        signature: 'pending',
      }
      entry.view = {
        ...entry.view,
        state: 'completed',
        proof: {
          ...unsigned,
          signature: owner.sign(canonicalOwnerProofMessage(unsigned)),
        },
      }
    }
    const propose = vi.fn(async (raw: unknown) => {
      const command = raw as PluginSettingsReplicatedCommand
      state = await applyPluginSettingsCommand(
        state,
        { index: state.ownerTrust.revision + 1, term: 1, command },
        command,
        CONFIG,
        verifier,
      )
    })
    const host: ClusterPluginServiceHost = {
      status: () => ({
        configured: true,
        running: true,
        nodeId: 'pc-1',
        clusterId: CLUSTER,
        role: 'voter',
        leaderId: 'pc-1',
        activeLeader: true,
        term: 1,
        commitIndex: 1,
        quorum: 1,
        voters: ['pc-1'],
        workers: [],
        lease: null,
      }),
      authorizePeer: () => undefined,
      requestPeer: async () => {
        throw new Error('unexpected peer call')
      },
      registerInbound: () => () => undefined,
      pluginSettingsState: () => state.pluginSettings,
      propose,
      now: () => now,
    }
    const service = new ClusterPluginService({ host, pollIntervalMs: 0 })
    const broker = new OwnerApprovalBroker({
      verification: ceremony as unknown as Pick<
        OwnerVerificationService,
        'beginAssertion' | 'getRequest' | 'failRequest' | 'verify'
      >,
      owners: () => ({ clusterId: CLUSTER, owners: state.ownerTrust.ownerDevices }),
      now: () => now,
    })
    service.setSettingsProofLifecycle({
      begin: (proof) => broker.beginSettingsProof(proof),
      finish: (proof, committed) => broker.finishSettingsProof(proof, committed),
    })
    const subject = VALID_SUBJECT
    const binding = pluginInitializationSettingsProofBinding(CLUSTER, subject, 'pc-1')
    const approvalInput = {
      action: 'hindsight.initialize',
      targetNode: 'pc-1',
      payloadHash: binding.payloadHash,
      revision: 0,
      nonce: 'workflow-initialize-nonce',
      context: { title: 'Initialize Hindsight cluster memory' },
    }
    const handle = broker.beginApproval(approvalInput)
    approve(handle.requestId)
    const committed = await broker.authorize(handle.requestId, approvalInput, async (proof) => {
      return await service.setPluginSettings({
        namespace: subject.namespace,
        schemaVersion: subject.schemaVersion,
        value: subject.value,
        expectedRevision: 0,
        proof,
      })
    })
    expect(committed).toMatchObject({
      revision: 1,
      proofId: `initialize-proof-${handle.requestId}`,
      value: subject.value,
    })
    expect(propose).toHaveBeenCalledTimes(1)
    expect(state.ownerTrust.consumedProofIds).toContain(`initialize-proof-${handle.requestId}`)
  })

  it('rejects initialization proofs for another namespace or schema version at service and reducer', async () => {
    const h = settingsHarness()
    for (const subject of [
      { ...VALID_SUBJECT, namespace: 'other-plugin' },
      { ...VALID_SUBJECT, schemaVersion: 2 },
    ]) {
      const proof = makeInitializeProof(
        subject,
        `bad-init-${subject.namespace}-${subject.schemaVersion}`,
      )
      await expect(
        h.service.setPluginSettings({
          namespace: subject.namespace,
          schemaVersion: subject.schemaVersion,
          value: subject.value,
          expectedRevision: 0,
          proof,
        }),
      ).rejects.toMatchObject({ code: 'binding-mismatch' })
      const before = makeState()
      const after = await applyPluginSettingsCommand(
        before,
        { index: 1, term: 1, command: command(subject, proof) },
        command(subject, proof),
        CONFIG,
        verifier,
      )
      expect(after).toBe(before)
    }
    expect(h.propose).not.toHaveBeenCalled()
  })

  it('refuses a settings proof revoked by the shared approval revocation checker', async () => {
    const h = settingsHarness()
    const revoked = new Set<string>()
    h.service.setOwnerProofRevocationChecker((proofId) => revoked.has(proofId))
    const proof = makeProof(VALID_SUBJECT, 'revoked-settings-proof')
    revoked.add(proof.proofId)
    await expect(h.service.setPluginSettings({ ...VALID_SUBJECT, proof })).rejects.toMatchObject({
      code: 'proof-replayed',
    })
    expect(h.propose).not.toHaveBeenCalled()
  })

  it('blocks cancellation during a direct settings proposal and after its commit', async () => {
    let now = 1000
    let state = makeState()
    const requests = new Map<
      string,
      { request: OwnerAssertionRequest; expiresAt: number; view: OwnerVerificationRequestView }
    >()
    let sequence = 0
    const ceremony = {
      beginAssertion(input: OwnerAssertionRequest): OwnerVerificationHandle {
        const requestId = `direct-settings-request-${++sequence}`
        const expiresAt = now + (input.ttlMs ?? 120000)
        requests.set(requestId, {
          request: input,
          expiresAt,
          view: { requestId, kind: 'assertion', state: 'pending', expiresAt },
        })
        return { requestId, url: `https://dsh.local/owner?request=${requestId}`, expiresAt }
      },
      getRequest(requestId: string): OwnerVerificationRequestView | undefined {
        return requests.get(requestId)?.view
      },
      failRequest(requestId: string, code: string, message?: string): OwnerVerificationRequestView {
        const entry = requests.get(requestId)
        if (entry === undefined) throw new Error('unknown request')
        entry.view = {
          ...entry.view,
          state: 'failed',
          error: { code, message: message ?? code },
        }
        return entry.view
      },
      verify: verifier.verify,
    }
    const pending: Array<{ command: PluginSettingsReplicatedCommand; resolve: () => void }> = []
    const propose = vi.fn(
      (raw: unknown) =>
        new Promise<void>((resolve) => {
          pending.push({ command: raw as PluginSettingsReplicatedCommand, resolve })
        }),
    )
    const host: ClusterPluginServiceHost = {
      status: () => ({
        configured: true,
        running: true,
        nodeId: 'pc-1',
        clusterId: CLUSTER,
        role: 'voter',
        leaderId: 'pc-1',
        activeLeader: true,
        term: 1,
        commitIndex: 1,
        quorum: 1,
        voters: ['pc-1'],
        workers: [],
        lease: null,
      }),
      authorizePeer: () => undefined,
      requestPeer: async () => {
        throw new Error('unexpected peer call')
      },
      registerInbound: () => () => undefined,
      pluginSettingsState: () => state.pluginSettings,
      propose,
      now: () => now,
    }
    const service = new ClusterPluginService({ host, pollIntervalMs: 0 })
    const broker = new OwnerApprovalBroker({
      verification: ceremony as unknown as Pick<
        OwnerVerificationService,
        'beginAssertion' | 'getRequest' | 'failRequest' | 'verify'
      >,
      owners: () => ({ clusterId: CLUSTER, owners: state.ownerTrust.ownerDevices }),
      now: () => now,
    })
    service.setSettingsProofLifecycle({
      begin: (proof) => broker.beginSettingsProof(proof),
      finish: (proof, committed) => broker.finishSettingsProof(proof, committed),
    })
    const approvalInput = {
      action: 'hindsight.settings.update',
      targetNode: 'pc-1',
      payloadHash: pluginSettingsProofBinding(CLUSTER, VALID_SUBJECT, 'pc-1').payloadHash,
      revision: 0,
      nonce: 'direct-settings-approval-1',
      context: { title: 'Save Hindsight memory settings' },
    }
    const handle = broker.beginApproval(approvalInput)
    const entry = requests.get(handle.requestId)
    if (entry === undefined) throw new Error('missing settings owner request')
    const unsigned: OwnerProof = {
      version: 1,
      proofId: `direct-broker-proof-${handle.requestId}`,
      nonce: `direct-broker-nonce-${handle.requestId}`,
      credentialId: entry.request.device.credentialId,
      ...entry.request.binding,
      issuedAt: now,
      expiresAt: entry.expiresAt,
      userVerified: true,
      signature: 'pending',
    }
    const proof: OwnerProof = {
      ...unsigned,
      signature: owner.sign(canonicalOwnerProofMessage(unsigned)),
    }
    entry.view = { ...entry.view, state: 'completed', proof }

    const direct = service.setPluginSettings({
      namespace: VALID_SUBJECT.namespace,
      schemaVersion: VALID_SUBJECT.schemaVersion,
      value: VALID_SUBJECT.value,
      expectedRevision: 0,
      proof,
    })
    await Promise.resolve()
    expect(pending).toHaveLength(1)
    now = entry.expiresAt + 1000
    const reauthorize = vi.fn()
    await expect(
      broker.authorize(handle.requestId, approvalInput, reauthorize),
    ).rejects.toMatchObject({ code: 'owner-approval-pending' })
    expect(reauthorize).not.toHaveBeenCalled()
    expect(() => broker.browserUnavailable(handle.requestId)).toThrow(
      expect.objectContaining({ code: 'owner-approval-pending' }),
    )
    expect(() => broker.cancelApproval(handle.requestId)).toThrow(
      expect.objectContaining({ code: 'owner-approval-pending' }),
    )

    state = await applyPluginSettingsCommand(
      state,
      { index: 2, term: 1, command: pending[0]!.command },
      pending[0]!.command,
      CONFIG,
      verifier,
    )
    pending[0]!.resolve()
    await expect(direct).resolves.toMatchObject({
      revision: 1,
      proofId: proof.proofId,
      value: VALID_SUBJECT.value,
    })
    expect(() => broker.cancelApproval(handle.requestId)).toThrow(
      expect.objectContaining({ code: 'proof-replayed' }),
    )
    expect(broker.getApproval(handle.requestId)).toMatchObject({
      state: 'approved',
      consumed: true,
    })
  })
})
