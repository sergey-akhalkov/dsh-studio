import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ClusterError } from '../src/host/cluster.js'
import {
  ClusterSecretProvisioner,
  type ClusterSecretTransport,
  createDshSecretStore,
  type DshCredentialRecordLike,
  type DshCredentialsServiceLike,
  PLUGIN_SECRET_RPC_METHODS,
  type PluginSecretStore,
} from '../src/host/plugin-secrets.js'
import type { ClusterPluginStatus } from '../src/host/plugin-service.js'

const tempDirs: string[] = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir(prefix = 'dsh-secrets-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

type Handler = (params: unknown, from: string) => unknown | Promise<unknown>

class FakeMesh {
  readonly nodes = new Map<
    string,
    {
      status: ClusterPluginStatus
      rpcs: Map<string, Handler>
      online: boolean
      trusted: boolean
    }
  >()

  add(nodeId: string, voters: readonly string[]): ClusterSecretTransport {
    const node = {
      status: {
        configured: true,
        running: true,
        nodeId,
        clusterId: 'home',
        role: 'voter' as const,
        leaderId: voters[0] ?? nodeId,
        activeLeader: voters[0] === nodeId,
        term: 1,
        commitIndex: 1,
        quorum: Math.floor(voters.length / 2) + 1,
        voters: [...voters],
        workers: [],
        lease: null,
        owners: {},
      },
      rpcs: new Map<string, Handler>(),
      online: true,
      trusted: true,
    }
    this.nodes.set(nodeId, node)
    const self = node
    return {
      status: () => ({ ...self.status, voters: [...self.status.voters], workers: [] }),
      registerPeerRpc: (method, handler) => {
        self.rpcs.set(method, handler)
        return () => {
          if (self.rpcs.get(method) === handler) self.rpcs.delete(method)
        }
      },
      callPeer: async <T>(target: string, method: string, params: unknown): Promise<T> => {
        if (target === nodeId) throw new ClusterError('not-trusted', 'self peer call')
        const peer = this.nodes.get(target)
        if (peer === undefined || !peer.trusted) {
          throw new ClusterError('not-trusted', `node ${target} is not trusted`)
        }
        if (!peer.online) throw new ClusterError('node-offline', `node ${target} is offline`)
        const handler = peer.rpcs.get(method)
        if (handler === undefined) {
          throw new ClusterError('invalid-request', `RPC ${method} is unavailable`)
        }
        return (await handler(params, nodeId)) as T
      },
    } as ClusterSecretTransport
  }

  setOnline(nodeId: string, online: boolean): void {
    const node = this.nodes.get(nodeId)
    if (node !== undefined) node.online = online
  }

  setTrusted(nodeId: string, trusted: boolean): void {
    const node = this.nodes.get(nodeId)
    if (node !== undefined) node.trusted = trusted
  }

  replaceHandler(nodeId: string, method: string, handler: Handler): Handler | undefined {
    const node = this.nodes.get(nodeId)
    if (node === undefined) return undefined
    const previous = node.rpcs.get(method)
    node.rpcs.set(method, handler)
    return previous
  }
}

function memoryStore(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial))
  const store: PluginSecretStore = {
    read: (id) => values.get(id),
    write: (id, value) => {
      values.set(id, value)
    },
    remove: (id) => {
      values.delete(id)
    },
  }
  return { store, values }
}

function dshStore() {
  const records = new Map<string, DshCredentialRecordLike>()
  const service: DshCredentialsServiceLike = {
    async readRecord(key) {
      return records.get(key)
    },
    async modifyRecord(key, mutate) {
      const next = await mutate(records.get(key))
      if (next === undefined) return records.get(key)
      records.set(key, next)
      return next
    },
    async deleteRecord(key) {
      records.delete(key)
    },
  }
  return { store: createDshSecretStore(() => service), records }
}

const LLM_KEY = 'sentinel-llm-key-value-123'
const WEBHOOK_SECRET = 'sentinel-webhook-secret-456'
const LOCAL_SECRET = 'sentinel-local-only-789'
const READINESS = [
  { secretId: 'hindsight/llm-api-key', required: true },
  { secretId: 'hindsight/webhook-delivery', required: false },
] as const

describe('ClusterSecretProvisioner', () => {
  it('delivers required and optional secrets into DSH records with value-free acknowledgements', async () => {
    const mesh = new FakeMesh()
    const dir = tempDir()
    const source = new ClusterSecretProvisioner({
      cluster: mesh.add('pc-1', ['pc-1', 'pc-2']),
      store: memoryStore().store,
      statePath: join(dir, 'source.json'),
      now: () => 1000,
      pollIntervalMs: 0,
    })
    const recipientDsh = dshStore()
    const recipient = new ClusterSecretProvisioner({
      cluster: mesh.add('pc-2', ['pc-1', 'pc-2']),
      store: recipientDsh.store,
      statePath: join(dir, 'recipient.json'),
      now: () => 1000,
      pollIntervalMs: 0,
    })

    const llm = await source.publishSecret({
      secretId: 'hindsight/llm-api-key',
      value: LLM_KEY,
      required: true,
    })
    const webhook = await source.publishSecret({
      secretId: 'hindsight/webhook-delivery',
      value: WEBHOOK_SECRET,
      required: false,
    })
    expect(llm).toMatchObject({ revision: 1, required: true, exportable: true, updatedAt: 1000 })
    expect(webhook.revision).toBe(1)

    expect((await recipient.secretReadiness(READINESS)).coreReady).toBe(false)
    await recipient.syncSecrets(['pc-1'])
    const readiness = await recipient.secretReadiness(READINESS)
    expect(readiness).toEqual(
      expect.objectContaining({
        requiredReady: true,
        coreReady: true,
        allReady: true,
        degraded: false,
      }),
    )
    expect(recipientDsh.records.size).toBe(2)
    expect([...recipientDsh.records.values()].map((record) => record.key).sort()).toEqual(
      [LLM_KEY, WEBHOOK_SECRET].sort(),
    )
    for (const key of recipientDsh.records.keys()) {
      expect(key.startsWith('dsh-studio-remote-agents/secret-')).toBe(true)
      expect(key).toMatch(/^[a-z0-9-]+\/[a-z0-9-]+$/)
      expect(key).not.toContain(LLM_KEY)
      expect(key).not.toContain(WEBHOOK_SECRET)
    }

    const acks = source.receivedAcknowledgements()
    expect(acks).toHaveLength(2)
    expect(
      acks.map((ack) => ({ secretId: ack.secretId, revision: ack.revision, from: ack.from })),
    ).toEqual(
      expect.arrayContaining([
        { secretId: 'hindsight/llm-api-key', revision: 1, from: 'pc-2' },
        { secretId: 'hindsight/webhook-delivery', revision: 1, from: 'pc-2' },
      ]),
    )
    const metadata = [
      JSON.stringify(source.listSecrets()),
      JSON.stringify(acks),
      readFileSync(join(dir, 'source.json'), 'utf8'),
      readFileSync(join(dir, 'recipient.json'), 'utf8'),
    ].join('\n')
    for (const sentinel of [LLM_KEY, WEBHOOK_SECRET]) {
      expect(metadata).not.toContain(sentinel)
    }
  })

  it('catches up after the source becomes reachable and writes no placeholder while offline', async () => {
    const mesh = new FakeMesh()
    const dir = tempDir()
    const sourceStore = memoryStore()
    const source = new ClusterSecretProvisioner({
      cluster: mesh.add('pc-1', ['pc-1', 'pc-2']),
      store: sourceStore.store,
      statePath: join(dir, 'source.json'),
      pollIntervalMs: 0,
    })
    const recipientStore = memoryStore()
    const recipient = new ClusterSecretProvisioner({
      cluster: mesh.add('pc-2', ['pc-1', 'pc-2']),
      store: recipientStore.store,
      statePath: join(dir, 'recipient.json'),
      pollIntervalMs: 0,
    })
    await source.publishSecret({
      secretId: 'hindsight/llm-api-key',
      value: LLM_KEY,
      required: true,
    })
    mesh.setOnline('pc-1', false)
    await recipient.syncSecrets(['pc-1'])
    expect((await recipient.secretReadiness(READINESS)).entries[0]?.state).toBe('missing')
    expect(recipientStore.values.size).toBe(0)
    expect(source.receivedAcknowledgements()).toHaveLength(0)

    mesh.setOnline('pc-1', true)
    await recipient.syncSecrets(['pc-1'])
    expect((await recipient.secretReadiness(READINESS)).entries[0]?.state).toBe('ready')
    expect(recipientStore.values.get('hindsight/llm-api-key')).toBe(LLM_KEY)
  })

  it('degrades only optional webhooks when a required secret is present', async () => {
    const mesh = new FakeMesh()
    const source = new ClusterSecretProvisioner({
      cluster: mesh.add('pc-1', ['pc-1', 'pc-2']),
      store: memoryStore().store,
      pollIntervalMs: 0,
    })
    const recipient = new ClusterSecretProvisioner({
      cluster: mesh.add('pc-2', ['pc-1', 'pc-2']),
      store: memoryStore().store,
      pollIntervalMs: 0,
    })
    await source.publishSecret({
      secretId: 'hindsight/llm-api-key',
      value: LLM_KEY,
      required: true,
    })
    await recipient.syncSecrets(['pc-1'])
    const readiness = await recipient.secretReadiness(READINESS)
    expect(readiness.requiredReady).toBe(true)
    expect(readiness.coreReady).toBe(true)
    expect(readiness.allReady).toBe(false)
    expect(readiness.degraded).toBe(true)
    expect(readiness.entries.find((entry) => !entry.required)).toMatchObject({
      secretId: 'hindsight/webhook-delivery',
      state: 'missing',
    })
  })

  it('refuses non-exportable credentials and leaves the recipient without a value', async () => {
    const mesh = new FakeMesh()
    const sourceStore = memoryStore()
    const source = new ClusterSecretProvisioner({
      cluster: mesh.add('pc-1', ['pc-1', 'pc-2']),
      store: sourceStore.store,
      pollIntervalMs: 0,
    })
    const recipientStore = memoryStore()
    const recipient = new ClusterSecretProvisioner({
      cluster: mesh.add('pc-2', ['pc-1', 'pc-2']),
      store: recipientStore.store,
      pollIntervalMs: 0,
    })
    const descriptor = await source.publishSecret({
      secretId: 'hindsight/llm-api-key',
      value: LOCAL_SECRET,
      required: true,
      exportable: false,
    })
    expect(sourceStore.values.get('hindsight/llm-api-key')).toBe(LOCAL_SECRET)

    await recipient.syncSecrets(['pc-1'])
    const readiness = await recipient.secretReadiness(READINESS)
    expect(readiness.entries[0]).toMatchObject({ state: 'non-exportable', required: true })
    expect(readiness.coreReady).toBe(false)
    expect(recipientStore.values.size).toBe(0)

    await expect(
      mesh.nodes.get('pc-1')?.rpcs.get(PLUGIN_SECRET_RPC_METHODS.fetch)?.(
        { secretId: descriptor.secretId, revision: descriptor.revision, digest: descriptor.digest },
        'pc-2',
      ),
    ).rejects.toMatchObject({ code: 'secret-not-exportable' })
  })

  it('rejects tampered or untrusted delivery without writing a value or acknowledgement', async () => {
    const mesh = new FakeMesh()
    const source = new ClusterSecretProvisioner({
      cluster: mesh.add('pc-1', ['pc-1', 'pc-2']),
      store: memoryStore().store,
      pollIntervalMs: 0,
    })
    const recipientStore = memoryStore({ 'stale/other': 'keep' })
    const recipient = new ClusterSecretProvisioner({
      cluster: mesh.add('pc-2', ['pc-1', 'pc-2']),
      store: recipientStore.store,
      pollIntervalMs: 0,
    })
    await source.publishSecret({
      secretId: 'hindsight/llm-api-key',
      value: LLM_KEY,
      required: true,
    })

    const original = mesh.replaceHandler('pc-1', PLUGIN_SECRET_RPC_METHODS.fetch, async () => ({
      secretId: 'hindsight/llm-api-key',
      revision: 1,
      digest: source.getSecretDescriptor('hindsight/llm-api-key')!.digest,
      value: 'tampered-value',
    }))
    await recipient.syncSecrets(['pc-1'])
    expect(recipientStore.values.has('hindsight/llm-api-key')).toBe(false)
    expect((await recipient.secretReadiness(READINESS)).entries[0]?.state).toBe('missing')
    expect(source.receivedAcknowledgements()).toHaveLength(0)

    mesh.replaceHandler('pc-1', PLUGIN_SECRET_RPC_METHODS.fetch, original!)
    mesh.setTrusted('pc-1', false)
    await recipient.syncSecrets(['pc-1'])
    expect(recipientStore.values.has('hindsight/llm-api-key')).toBe(false)
    expect(source.receivedAcknowledgements()).toHaveLength(0)
  })

  it('does not write secret values to descriptor state files', async () => {
    const dir = tempDir()
    const statePath = join(dir, 'secrets.json')
    const mesh = new FakeMesh()
    const source = new ClusterSecretProvisioner({
      cluster: mesh.add('pc-1', ['pc-1']),
      store: memoryStore().store,
      statePath,
      pollIntervalMs: 0,
    })
    await source.publishSecret({
      secretId: 'hindsight/llm-api-key',
      value: LLM_KEY,
      required: true,
    })
    expect(existsSync(statePath)).toBe(true)
    const persisted = readFileSync(statePath, 'utf8')
    expect(persisted).toContain('hindsight/llm-api-key')
    expect(persisted).not.toContain(LLM_KEY)
  })

  it('rejects peer descriptors with extra fields instead of carrying a value into metadata', async () => {
    const mesh = new FakeMesh()
    const dir = tempDir()
    const source = new ClusterSecretProvisioner({
      cluster: mesh.add('pc-1', ['pc-1', 'pc-2']),
      store: memoryStore().store,
      statePath: join(dir, 'source.json'),
      pollIntervalMs: 0,
    })
    const recipient = new ClusterSecretProvisioner({
      cluster: mesh.add('pc-2', ['pc-1', 'pc-2']),
      store: memoryStore().store,
      statePath: join(dir, 'recipient.json'),
      pollIntervalMs: 0,
    })
    await source.publishSecret({
      secretId: 'hindsight/llm-api-key',
      value: LLM_KEY,
      required: true,
    })
    const valid = source.getSecretDescriptor('hindsight/llm-api-key')!
    mesh.replaceHandler('pc-1', PLUGIN_SECRET_RPC_METHODS.manifest, async () => ({
      descriptors: [{ ...valid, value: LLM_KEY }],
    }))
    await recipient.syncSecrets(['pc-1'])
    expect(recipient.listSecrets()).toEqual([])
    expect(JSON.stringify(recipient.listSecrets())).not.toContain(LLM_KEY)
    expect(existsSync(join(dir, 'recipient.json'))).toBe(false)
    expect((await recipient.secretReadiness(READINESS)).entries[0]?.state).toBe('missing')
  })

  it('converges deterministically after concurrent rotations during a partition', async () => {
    const mesh = new FakeMesh()
    const firstStore = memoryStore()
    const secondStore = memoryStore()
    const first = new ClusterSecretProvisioner({
      cluster: mesh.add('pc-1', ['pc-1', 'pc-2']),
      store: firstStore.store,
      pollIntervalMs: 0,
    })
    const second = new ClusterSecretProvisioner({
      cluster: mesh.add('pc-2', ['pc-1', 'pc-2']),
      store: secondStore.store,
      pollIntervalMs: 0,
    })
    await first.publishSecret({
      secretId: 'hindsight/llm-api-key',
      value: 'initial-value',
      required: true,
    })
    await second.syncSecrets(['pc-1'])
    expect((await second.secretReadiness(READINESS)).coreReady).toBe(true)

    mesh.setOnline('pc-1', false)
    await second.publishSecret({
      secretId: 'hindsight/llm-api-key',
      value: 'partition-value-B',
      required: true,
    })
    mesh.setOnline('pc-2', false)
    mesh.setOnline('pc-1', true)
    await first.publishSecret({
      secretId: 'hindsight/llm-api-key',
      value: 'partition-value-A',
      required: true,
    })
    expect(first.getSecretDescriptor('hindsight/llm-api-key')?.revision).toBe(2)
    expect(second.getSecretDescriptor('hindsight/llm-api-key')?.revision).toBe(2)
    expect(first.getSecretDescriptor('hindsight/llm-api-key')?.digest).not.toBe(
      second.getSecretDescriptor('hindsight/llm-api-key')?.digest,
    )

    mesh.setOnline('pc-2', true)
    await first.syncSecrets(['pc-2'])
    await second.syncSecrets(['pc-1'])
    expect(first.getSecretDescriptor('hindsight/llm-api-key')?.digest).toBe(
      second.getSecretDescriptor('hindsight/llm-api-key')?.digest,
    )
    expect(firstStore.values.get('hindsight/llm-api-key')).toBe(
      secondStore.values.get('hindsight/llm-api-key'),
    )
    expect((await first.secretReadiness(READINESS)).coreReady).toBe(true)
    expect((await second.secretReadiness(READINESS)).coreReady).toBe(true)
  })

  it('does not overwrite a newer local rotation when a delayed fetch resolves', async () => {
    const mesh = new FakeMesh()
    const source = new ClusterSecretProvisioner({
      cluster: mesh.add('pc-1', ['pc-1', 'pc-2']),
      store: memoryStore().store,
      pollIntervalMs: 0,
    })
    const recipientStore = memoryStore()
    const recipient = new ClusterSecretProvisioner({
      cluster: mesh.add('pc-2', ['pc-1', 'pc-2']),
      store: recipientStore.store,
      pollIntervalMs: 0,
    })
    await source.publishSecret({
      secretId: 'hindsight/llm-api-key',
      value: 'old-remote-value',
      required: true,
    })
    const oldDescriptor = source.getSecretDescriptor('hindsight/llm-api-key')!
    let releaseFetch!: () => void
    const fetchGate = new Promise<void>((resolve) => {
      releaseFetch = resolve
    })
    let markFetchStarted!: () => void
    const fetchStarted = new Promise<void>((resolve) => {
      markFetchStarted = resolve
    })
    mesh.replaceHandler('pc-1', PLUGIN_SECRET_RPC_METHODS.fetch, async () => {
      markFetchStarted()
      await fetchGate
      return {
        secretId: oldDescriptor.secretId,
        revision: oldDescriptor.revision,
        digest: oldDescriptor.digest,
        value: 'old-remote-value',
      }
    })
    const syncing = recipient.syncSecrets(['pc-1'])
    await fetchStarted
    const rotated = await recipient.publishSecret({
      secretId: 'hindsight/llm-api-key',
      value: 'new-local-rotation',
      required: true,
    })
    expect(rotated.revision).toBe(2)
    releaseFetch()
    await syncing
    expect(recipient.getSecretDescriptor('hindsight/llm-api-key')).toMatchObject({
      revision: 2,
      digest: rotated.digest,
    })
    expect(recipientStore.values.get('hindsight/llm-api-key')).toBe('new-local-rotation')
    expect((await recipient.secretReadiness(READINESS)).coreReady).toBe(true)
    expect(source.receivedAcknowledgements()).toHaveLength(0)
  })
})
