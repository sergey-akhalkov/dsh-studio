import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  HINDSIGHT_SECRET_IDS,
  type HindsightClusterServicePort,
  HindsightClusterSettings,
  type HindsightSecretProvisionerPort,
  type HindsightSecretValueReader,
  type HindsightSettingsV1,
  type HindsightWebhookReference,
  type LocalGitAccess,
  type LocalLlmAccess,
  type PluginSecretDescriptorLike,
  type PluginSecretReadinessLike,
} from '../lib/index.js'

const tempDirs: string[] = []

afterEach(() => {
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function tempDir(): string {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-hindsight-cluster-settings-'))
  tempDirs.push(directory)
  return directory
}

const VALID_SETTINGS = {
  schemaVersion: 1,
  enabled: true,
  remote: { url: 'https://github.com/acme/hindsight-memory.git', branch: 'cluster-memory' },
  backup: { scheduleMinutes: 15 },
  llm: { provider: 'deepseek', model: 'deepseek-chat' },
  failover: { absenceTimeoutMs: 300_000 },
  outage: { escalationThresholdMs: 10_800_000 },
}

class FakeCluster implements HindsightClusterServicePort {
  configured = true
  nodeId = 'pc-1'
  entry:
    | {
        namespace: string
        schemaVersion: number
        value: unknown
        revision: number
        updatedAt: number
        updatedBy: string
        proofId: string
      }
    | undefined
  writes = 0

  constructor(entry: FakeCluster['entry']) {
    this.entry = entry
  }

  status() {
    return { configured: this.configured, clusterId: 'home', nodeId: this.nodeId }
  }

  getPluginSettings<T = unknown>(namespace: string) {
    return this.entry?.namespace === namespace ? (this.entry as T as never) : undefined
  }

  async setPluginSettings(input: {
    namespace: string
    schemaVersion: number
    value: unknown
    expectedRevision: number
    proof: unknown
  }) {
    this.writes += 1
    this.entry = {
      namespace: input.namespace,
      schemaVersion: input.schemaVersion,
      value: input.value,
      revision: (this.entry?.revision ?? 0) + 1,
      updatedAt: Date.now(),
      updatedBy: 'pc-1',
      proofId: `proof-${this.writes}`,
    }
    return this.entry
  }
}

class SecretHub {
  readonly values = new Map<string, string>()
  readonly descriptors = new Map<string, PluginSecretDescriptorLike>()
}

class FakeSecrets implements HindsightSecretProvisionerPort {
  readonly localValues = new Map<string, string>()
  readonly localDescriptors = new Map<string, PluginSecretDescriptorLike>()
  readonly hub: SecretHub
  readonly nodeId: string

  constructor(hub: SecretHub, nodeId: string) {
    this.hub = hub
    this.nodeId = nodeId
  }

  async publishSecret(input: {
    secretId: string
    value: string
    required?: boolean
    exportable?: boolean
  }): Promise<PluginSecretDescriptorLike> {
    const previous = this.hub.descriptors.get(input.secretId)
    const revision = (previous?.revision ?? 0) + 1
    const digest = createHash('sha256').update(`${input.secretId}:${input.value}`).digest('hex')
    const descriptor: PluginSecretDescriptorLike = {
      secretId: input.secretId,
      revision,
      digest,
      required: input.required === true,
      exportable: input.exportable !== false,
      updatedAt: 1000 + revision,
      updatedBy: this.nodeId,
    }
    this.hub.values.set(input.secretId, input.value)
    this.hub.descriptors.set(input.secretId, descriptor)
    this.localValues.set(input.secretId, input.value)
    this.localDescriptors.set(input.secretId, descriptor)
    return descriptor
  }

  async syncSecrets(_peerIds?: readonly string[]): Promise<void> {
    for (const [secretId, descriptor] of this.hub.descriptors) {
      if (!descriptor.exportable) continue
      const value = this.hub.values.get(secretId)
      if (value === undefined) continue
      this.localValues.set(secretId, value)
      this.localDescriptors.set(secretId, descriptor)
    }
  }

  async secretReadiness(
    requests: readonly { secretId: string; required: boolean }[],
  ): Promise<PluginSecretReadinessLike> {
    const entries = requests.map((request) => {
      const descriptor =
        this.localDescriptors.get(request.secretId) ?? this.hub.descriptors.get(request.secretId)
      const value = this.localValues.get(request.secretId)
      return {
        secretId: request.secretId,
        required: request.required,
        state:
          value !== undefined
            ? ('ready' as const)
            : descriptor !== undefined && !descriptor.exportable
              ? ('non-exportable' as const)
              : ('missing' as const),
        ...(descriptor === undefined
          ? {}
          : { revision: descriptor.revision, digest: descriptor.digest }),
      }
    })
    const requiredReady = entries
      .filter((entry) => entry.required)
      .every((entry) => entry.state === 'ready')
    const allReady = entries.every((entry) => entry.state === 'ready')
    return {
      requiredReady,
      coreReady: requiredReady,
      allReady,
      degraded: entries.some((entry) => !entry.required && entry.state !== 'ready'),
      entries,
    }
  }

  listSecrets(): readonly PluginSecretDescriptorLike[] {
    return [...this.localDescriptors.values()]
  }

  getSecretDescriptor(secretId: string): PluginSecretDescriptorLike | undefined {
    return this.localDescriptors.get(secretId)
  }
}

const REF1: HindsightWebhookReference = {
  clusterId: 'home',
  bankId: 'bank-1',
  webhookId: 'wh-1',
  deliveryRef: 'wd_ref1',
}

function webhookDelivery(ref = 'wd_ref1', overrides: Record<string, unknown> = {}) {
  return {
    deliveryRef: ref,
    clusterId: 'home',
    bankId: 'bank-1',
    webhookId: 'wh-1',
    url: `https://hooks.example.test/${ref}?token=sentinel-cluster-query`,
    secret: `sentinel-cluster-secret-${ref}`,
    httpConfig: {
      method: 'POST',
      timeout_seconds: 30,
      headers: { Authorization: 'Bearer sentinel-cluster-header' },
      params: {},
    },
    ...overrides,
  }
}

function makeNode(
  root: string,
  hub: SecretHub,
  cluster: FakeCluster,
  options: {
    nodeId?: string
    isRevoked?: () => boolean
    localGitAccess?: () => LocalGitAccess
    localLlmAccess?: (settings?: HindsightSettingsV1) => LocalLlmAccess
    secretReadError?: boolean | ((secretId: string) => boolean)
    runtimeReady?: () => boolean
    repositoryReady?: () => Promise<{ ok: boolean }>
  } = {},
) {
  const secrets = new FakeSecrets(hub, options.nodeId ?? 'pc-2')
  const reader: HindsightSecretValueReader = {
    async readSecret(secretId) {
      if (
        options.secretReadError === true ||
        (typeof options.secretReadError === 'function' && options.secretReadError(secretId))
      ) {
        throw new Error('unreadable secret record')
      }
      return secrets.localValues.get(secretId)
    },
  }
  const coordinator = new HindsightClusterSettings({
    cluster,
    secrets,
    secretValues: reader,
    runtimeReady: options.runtimeReady ?? (() => true),
    repositoryReady: options.repositoryReady ?? (async () => ({ ok: true })),
    ...(options.isRevoked === undefined ? {} : { isRevoked: options.isRevoked }),
    ...(options.localGitAccess === undefined ? {} : { localGitAccess: options.localGitAccess }),
    ...(options.localLlmAccess === undefined ? {} : { localLlmAccess: options.localLlmAccess }),
    statePath: join(root, options.nodeId ?? 'pc-2', 'settings.json'),
  })
  return { coordinator, secrets }
}

function initialCluster(): FakeCluster {
  return new FakeCluster({
    namespace: 'hindsight-memory',
    schemaVersion: 1,
    value: VALID_SETTINGS,
    revision: 3,
    updatedAt: 1000,
    updatedBy: 'pc-1',
    proofId: 'settings-proof-3',
  })
}

describe('replicated Hindsight settings and secret readiness', () => {
  it('inherits settings, exportable credentials and protected webhook sidecars on join without local path leakage', async () => {
    const root = tempDir()
    const hub = new SecretHub()
    const cluster = initialCluster()
    const owner = makeNode(root, hub, cluster, { nodeId: 'pc-1' })
    await owner.coordinator.publishCredential('llm', 'synthetic-cluster-llm-key')
    await owner.coordinator.publishCredential('git', 'synthetic-cluster-git-token')
    await owner.coordinator.publishWebhookDelivery(webhookDelivery())

    const joiner = makeNode(root, hub, cluster, { nodeId: 'pc-2' })
    const snapshot = await joiner.coordinator.evaluate({ webhookRefs: [REF1] })
    expect(snapshot.required).toMatchObject({
      settings: true,
      llm: true,
      git: true,
      runtime: true,
      repository: true,
      coreReady: true,
      missing: [],
    })
    expect(snapshot).toMatchObject({
      policy: 'cluster',
      settingsRevision: 3,
      settingsInitialized: true,
      nodeRevoked: false,
      settings: VALID_SETTINGS,
      credentials: {
        llm: { configured: true, source: 'cluster', state: 'ready', revision: 1 },
        git: { configured: true, source: 'cluster', state: 'ready', revision: 1 },
      },
    })
    expect(snapshot.webhookDeliveries).toEqual([webhookDelivery()])
    expect(snapshot.webhookDiagnostics).toEqual([
      expect.objectContaining({ deliveryRef: 'wd_ref1', status: 'ready', revision: 1 }),
    ])
    expect(snapshot.retainedWebhookRefs).toEqual(['wd_ref1'])
    expect(snapshot.unreferencedWebhookRefs).toEqual([])
    const settingsJson = JSON.stringify({
      settings: snapshot.settings,
      credentials: snapshot.credentials,
      required: snapshot.required,
    })
    expect(settingsJson).not.toContain('legacyRuntimeRoot')
    expect(settingsJson).not.toContain('statePath')
    expect(settingsJson).not.toContain('hindsight-export')
    expect(settingsJson).not.toContain(join(root, 'pc-1'))
    expect(JSON.stringify(cluster.entry?.value)).not.toContain('synthetic-cluster-llm-key')
    expect(JSON.stringify(cluster.entry?.value)).not.toContain('sentinel-cluster-secret')
    expect(JSON.stringify(cluster.entry?.value)).not.toContain('sentinel-cluster-query')
  })

  it('propagates rotated credentials and webhook sidecars while retaining unreferenced refs for cleanup', async () => {
    const root = tempDir()
    const hub = new SecretHub()
    const cluster = initialCluster()
    const owner = makeNode(root, hub, cluster, { nodeId: 'pc-1' })
    const receiver = makeNode(root, hub, cluster, { nodeId: 'pc-2' })
    await owner.coordinator.publishCredential('llm', 'synthetic-llm-v1')
    await owner.coordinator.publishCredential('git', 'synthetic-git-v1')
    await owner.coordinator.publishWebhookDelivery(webhookDelivery())
    const before = await receiver.coordinator.evaluate({ webhookRefs: [REF1] })
    expect(before.credentials.llm.digest).toBeDefined()

    await owner.coordinator.publishCredential('llm', 'synthetic-llm-v2')
    await owner.coordinator.publishCredential('git', 'synthetic-git-v2')
    await owner.coordinator.publishWebhookDelivery(
      webhookDelivery('wd_ref1', {
        url: 'https://hooks.example.test/rotated?token=sentinel-rotated-query',
        secret: 'sentinel-rotated-secret',
      }),
    )
    await owner.coordinator.publishWebhookDelivery(webhookDelivery('wd_ref2'))
    const after = await receiver.coordinator.evaluate({ webhookRefs: [REF1] })
    expect(after.credentials.llm).toMatchObject({ configured: true, revision: 2 })
    expect(after.credentials.git).toMatchObject({ configured: true, revision: 2 })
    expect(after.credentials.llm.digest).not.toBe(before.credentials.llm.digest)
    expect(after.webhookDeliveries).toEqual([
      webhookDelivery('wd_ref1', {
        url: 'https://hooks.example.test/rotated?token=sentinel-rotated-query',
        secret: 'sentinel-rotated-secret',
      }),
    ])
    expect([...after.retainedWebhookRefs].sort()).toEqual(['wd_ref1', 'wd_ref2'])
    expect(after.unreferencedWebhookRefs).toEqual(['wd_ref2'])
    expect(after.required.coreReady).toBe(true)

    const both = await receiver.coordinator.evaluate({
      webhookRefs: [REF1, { ...REF1, webhookId: 'wh-1', deliveryRef: 'wd_ref2' }],
    })
    expect(both.unreferencedWebhookRefs).toEqual([])
    expect(both.webhookDeliveries).toHaveLength(2)
    expect(both.webhookDiagnostics.every((diagnostic) => diagnostic.status === 'ready')).toBe(true)
  })

  it('keeps core readiness false for missing required secrets or missing settings', async () => {
    const root = tempDir()
    const hub = new SecretHub()
    const cluster = initialCluster()
    const owner = makeNode(root, hub, cluster, { nodeId: 'pc-1' })
    await owner.coordinator.publishCredential('llm', 'synthetic-llm-only')
    const receiver = makeNode(root, hub, cluster, { nodeId: 'pc-2' })
    const missingGit = await receiver.coordinator.evaluate()
    expect(missingGit.required).toMatchObject({
      settings: true,
      llm: true,
      git: false,
      coreReady: false,
      missing: ['git'],
    })
    expect(missingGit.credentials.git).toMatchObject({ configured: false, state: 'missing' })
    expect(missingGit.reason).toContain('git')

    cluster.entry = undefined
    const missingSettings = await receiver.coordinator.evaluate()
    expect(missingSettings.settingsInitialized).toBe(false)
    expect(missingSettings.required).toMatchObject({
      settings: false,
      coreReady: false,
    })
    expect(missingSettings.required.missing).toContain('settings')
  })

  it('keeps core memory ready when optional webhook sidecars are missing or mismatched', async () => {
    const root = tempDir()
    const hub = new SecretHub()
    const cluster = initialCluster()
    const owner = makeNode(root, hub, cluster, { nodeId: 'pc-1' })
    await owner.coordinator.publishCredential('llm', 'synthetic-llm')
    await owner.coordinator.publishCredential('git', 'synthetic-git')
    await owner.coordinator.publishWebhookDelivery(
      webhookDelivery('wd_mismatch', { bankId: 'other-bank' }),
    )
    const receiver = makeNode(root, hub, cluster, { nodeId: 'pc-2' })
    const snapshot = await receiver.coordinator.evaluate({
      webhookRefs: [
        { ...REF1, deliveryRef: 'wd_missing' },
        { ...REF1, deliveryRef: 'wd_mismatch' },
      ],
    })
    expect(snapshot.required).toMatchObject({ coreReady: true, missing: [] })
    expect(snapshot.webhookDeliveries).toEqual([])
    expect(snapshot.webhookDiagnostics).toEqual([
      expect.objectContaining({ deliveryRef: 'wd_missing', status: 'missing-reference' }),
      expect.objectContaining({ deliveryRef: 'wd_mismatch', status: 'mismatched-reference' }),
    ])
    expect(snapshot.unreferencedWebhookRefs).toEqual([])
  })

  it('reports non-exportable node-local Git helper as local and still unready on a fresh node without it', async () => {
    const root = tempDir()
    const hub = new SecretHub()
    const cluster = initialCluster()
    const owner = makeNode(root, hub, cluster, { nodeId: 'pc-1' })
    await owner.coordinator.publishCredential('llm', 'synthetic-llm')
    const localNode = makeNode(root, hub, cluster, {
      nodeId: 'pc-local-git',
      localGitAccess: () => ({ configured: true, source: 'helper' }),
    })
    const localSnapshot = await localNode.coordinator.evaluate()
    expect(localSnapshot.credentials.git).toMatchObject({
      configured: true,
      source: 'local-helper',
      state: 'ready',
    })
    expect(localSnapshot.required.coreReady).toBe(true)
    const freshNode = makeNode(root, hub, cluster, { nodeId: 'pc-fresh' })
    const freshSnapshot = await freshNode.coordinator.evaluate()
    expect(freshSnapshot.credentials.git.configured).toBe(false)
    expect(freshSnapshot.required.missing).toContain('git')
    expect(freshSnapshot.required.coreReady).toBe(false)
  })

  it('accepts the shared DSH DeepSeek key as node-local LLM readiness', async () => {
    const root = tempDir()
    const hub = new SecretHub()
    const cluster = initialCluster()
    const owner = makeNode(root, hub, cluster, { nodeId: 'pc-1' })
    await owner.coordinator.publishCredential('git', 'synthetic-git')
    const localNode = makeNode(root, hub, cluster, {
      nodeId: 'pc-local-llm',
      localLlmAccess: (settings) => ({
        configured: settings?.llm.provider === 'deepseek',
        source: 'dsh-deepseek',
      }),
    })
    const localSnapshot = await localNode.coordinator.evaluate()
    expect(localSnapshot.credentials.llm).toMatchObject({
      configured: true,
      source: 'dsh-deepseek',
      state: 'ready',
    })
    expect(localSnapshot.required).toMatchObject({ coreReady: true, missing: [] })
    const freshNode = makeNode(root, hub, cluster, { nodeId: 'pc-fresh' })
    const freshSnapshot = await freshNode.coordinator.evaluate()
    expect(freshSnapshot.credentials.llm.configured).toBe(false)
    expect(freshSnapshot.required.missing).toContain('llm')
  })

  it('fails closed for the unreadable LLM or Git secret independently instead of using a local source', async () => {
    const root = tempDir()
    const hub = new SecretHub()
    const cluster = initialCluster()
    const owner = makeNode(root, hub, cluster, { nodeId: 'pc-1' })
    await owner.coordinator.publishCredential('llm', 'synthetic-llm')
    await owner.coordinator.publishCredential('git', 'synthetic-git')
    const unreadableLlm = makeNode(root, hub, cluster, {
      nodeId: 'pc-unreadable-llm',
      secretReadError: (secretId) => secretId === HINDSIGHT_SECRET_IDS.llmApiKey,
      localLlmAccess: () => ({ configured: true, source: 'dsh-deepseek' }),
      localGitAccess: () => ({ configured: true, source: 'helper' }),
    })
    const llmSnapshot = await unreadableLlm.coordinator.evaluate()
    expect(llmSnapshot.credentials.llm).toMatchObject({ configured: false, state: 'unreadable' })
    expect(llmSnapshot.credentials.git).toMatchObject({ configured: true, state: 'ready' })
    expect(llmSnapshot.required).toMatchObject({ coreReady: false })
    expect(llmSnapshot.required.missing).toEqual(['llm'])
    const unreadableGit = makeNode(root, hub, cluster, {
      nodeId: 'pc-unreadable-git',
      secretReadError: (secretId) => secretId === HINDSIGHT_SECRET_IDS.gitAccessToken,
      localLlmAccess: () => ({ configured: true, source: 'dsh-deepseek' }),
      localGitAccess: () => ({ configured: true, source: 'helper' }),
    })
    const gitSnapshot = await unreadableGit.coordinator.evaluate()
    expect(gitSnapshot.credentials.llm).toMatchObject({ configured: true, state: 'ready' })
    expect(gitSnapshot.credentials.git).toMatchObject({ configured: false, state: 'unreadable' })
    expect(gitSnapshot.required.missing).toEqual(['git'])
  })

  it('passes effective settings to the local LLM fallback for provider eligibility', async () => {
    const root = tempDir()
    const hub = new SecretHub()
    const cluster = new FakeCluster({
      namespace: 'hindsight-memory',
      schemaVersion: 1,
      value: { ...VALID_SETTINGS, llm: { provider: 'openai', model: 'gpt-test' } },
      revision: 3,
      updatedAt: 1000,
      updatedBy: 'pc-1',
      proofId: 'settings-proof-3',
    })
    const owner = makeNode(root, hub, cluster, { nodeId: 'pc-1' })
    await owner.coordinator.publishCredential('git', 'synthetic-git')
    const localNode = makeNode(root, hub, cluster, {
      nodeId: 'pc-other-provider',
      localLlmAccess: (settings) => ({
        configured: settings?.llm.provider === 'deepseek',
        source: 'dsh-deepseek',
      }),
    })
    const snapshot = await localNode.coordinator.evaluate()
    expect(snapshot.credentials.llm.configured).toBe(false)
    expect(snapshot.required.missing).toContain('llm')
  })

  it('stops new secret revisions and readiness on a revoked node', async () => {
    const root = tempDir()
    const hub = new SecretHub()
    const cluster = initialCluster()
    const owner = makeNode(root, hub, cluster, { nodeId: 'pc-1' })
    await owner.coordinator.publishCredential('llm', 'synthetic-llm-old')
    await owner.coordinator.publishCredential('git', 'synthetic-git-old')
    let revoked = false
    const receiver = makeNode(root, hub, cluster, {
      nodeId: 'pc-2',
      isRevoked: () => revoked,
    })
    const initial = await receiver.coordinator.evaluate()
    expect(initial.credentials.llm).toMatchObject({ configured: true, revision: 1 })
    const oldDigest = initial.credentials.llm.digest

    await owner.coordinator.publishCredential('llm', 'synthetic-llm-new')
    revoked = true
    const afterRevoke = await receiver.coordinator.evaluate()
    expect(afterRevoke.nodeRevoked).toBe(true)
    expect(afterRevoke.required.coreReady).toBe(false)
    expect(afterRevoke.required.missing).toContain('node-revoked')
    expect(afterRevoke.credentials.llm).toMatchObject({ revision: 1 })
    expect(afterRevoke.credentials.llm.digest).toBe(oldDigest)
    expect(receiver.secrets.localValues.get(HINDSIGHT_SECRET_IDS.llmApiKey)).toBe(
      'synthetic-llm-old',
    )
  })
})
