import { generateKeyPairSync, sign, verify, type KeyObject } from 'node:crypto'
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
import {
  applyPluginSettingsCommand,
  type PluginSettingsReplicatedCommand,
  type PluginSettingsUpdateSubject,
  initialPluginSettingsState,
  pluginSettingsProofBinding,
  validatePluginSettingsUpdate,
} from '../src/host/plugin-settings.js'
import {
  type ClusterPluginHostStatus,
  type ClusterPluginServiceHost,
  ClusterPluginService,
} from '../src/host/plugin-service.js'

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
      value: VALID_SUBJECT.value,
    })

    const joiner = makeState()
    const caughtUp = await apply(joiner, command(VALID_SUBJECT, makeProof(VALID_SUBJECT, 'settings-1')))
    expect(caughtUp.pluginSettings).toEqual(next.pluginSettings)
    expect(caughtUp.ownerTrust.consumedProofIds).toContain('settings-1')
  })

  it('rejects forged, replayed, mismatched and stale revisions without changing state', async () => {
    const initial = makeState()
    const proof = makeProof(VALID_SUBJECT, 'settings-1')
    const accepted = await apply(initial, command(VALID_SUBJECT, proof))
    expect(accepted).not.toBe(initial)

    expect(await apply(accepted, command(VALID_SUBJECT, proof))).toBe(accepted)

    const changed = { ...VALID_SUBJECT, value: { ...VALID_SUBJECT.value, enabled: false } }
    expect(await apply(makeState(), command(changed, makeProof(VALID_SUBJECT, 'settings-2')))).toEqual(
      makeState(),
    )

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
      { ...VALID_SUBJECT, value: { pem: '-----BEGIN PRIVATE KEY-----abc' } },
      { ...VALID_SUBJECT, value: { remote: { url: 'https://user:pass@example.invalid/repo.git' } } },
      { ...VALID_SUBJECT, value: { runtimeRoot: 'C:\\Users\\owner\\runtime' } },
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
    await h.service.setPluginSettings({ ...VALID_SUBJECT, value: VALID_SUBJECT.value, proof: validProof })
    h.propose.mockClear()

    await expect(
      h.service.setPluginSettings({ ...VALID_SUBJECT, expectedRevision: 0, proof: makeProof(VALID_SUBJECT, 'api-2') }),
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
        value: { ...VALID_SUBJECT.value, enabled: false },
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
})
