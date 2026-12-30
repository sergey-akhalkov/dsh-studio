import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const officialState = vi.hoisted(() => ({
  calls: 0,
  configPathAtApply: '',
  configAtApply: undefined as Record<string, unknown> | undefined,
}))

vi.mock('@vectorize-io/hindsight-coding-agents/dsh', () => ({
  apply: async () => {
    officialState.calls += 1
    officialState.configPathAtApply = process.env.HINDSIGHT_CONFIG ?? ''
    officialState.configAtApply = JSON.parse(
      readFileSync(officialState.configPathAtApply, 'utf8'),
    ) as Record<string, unknown>
  },
}))

import {
  apply,
  HindsightHostController,
  type HindsightOwnerApprovalPort,
  type HindsightOwnerApprovalRequest,
  inject,
  name,
} from '../lib/index.js'
import { FakeOwnerBroker, VALID_SETTINGS } from './settings-harness.js'

const tempDirs: string[] = []
const originalConfig = process.env.HINDSIGHT_CONFIG

afterEach(() => {
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true })
  if (originalConfig === undefined) delete process.env.HINDSIGHT_CONFIG
  else process.env.HINDSIGHT_CONFIG = originalConfig
  officialState.calls = 0
  officialState.configPathAtApply = ''
  officialState.configAtApply = undefined
})

function tempDir(): string {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-hindsight-host-'))
  tempDirs.push(directory)
  return directory
}

class FakeCredentials {
  readonly env = new Map<string, string>()
  readonly records = new Map<string, { kind?: string; key?: string; payload?: unknown }>()

  async describe(reference: string) {
    return { configured: this.env.has(reference), writable: true }
  }

  async set(reference: string, value: string) {
    this.env.set(reference, value)
  }

  get(reference: string) {
    return this.env.get(reference)
  }

  async describeRecord(key: string) {
    return { configured: this.records.has(key), writable: true }
  }

  async readRecord(key: string) {
    return this.records.get(key)
  }

  async modifyRecord(
    key: string,
    mutate: (
      current: { kind?: string; key?: string; payload?: unknown } | undefined,
    ) =>
      | Promise<{ kind?: string; key?: string; payload?: unknown } | undefined>
      | { kind?: string; key?: string; payload?: unknown }
      | undefined,
  ) {
    const next = await mutate(this.records.get(key))
    if (next !== undefined) this.records.set(key, next)
    return next
  }
}

interface FakeSecretDescriptor {
  readonly secretId: string
  readonly revision: number
  readonly digest: string
  readonly required: boolean
  readonly exportable: boolean
  readonly updatedAt: number
  readonly updatedBy: string
}

class FakeSecrets {
  readonly published: Array<{
    readonly secretId: string
    readonly value: string
    readonly required?: boolean
    readonly exportable?: boolean
  }> = []
  readonly descriptors = new Map<string, FakeSecretDescriptor>()
  syncCalls = 0

  addDescriptor(secretId: string, required = false): FakeSecretDescriptor {
    const descriptor = {
      secretId,
      revision: 1,
      digest: 'synthetic-digest',
      required,
      exportable: true,
      updatedAt: 1000,
      updatedBy: 'pc-1',
    }
    this.descriptors.set(secretId, descriptor)
    return descriptor
  }

  async publishSecret(input: {
    readonly secretId: string
    readonly value: string
    readonly required?: boolean
    readonly exportable?: boolean
  }): Promise<FakeSecretDescriptor> {
    this.published.push(input)
    const descriptor = {
      ...this.addDescriptor(input.secretId, input.required ?? false),
      exportable: input.exportable ?? true,
      revision: (this.descriptors.get(input.secretId)?.revision ?? 0) + 1,
    }
    this.descriptors.set(input.secretId, descriptor)
    return descriptor
  }

  async secretReadiness(
    requests: readonly { readonly secretId: string; readonly required: boolean }[],
  ) {
    const entries = requests.map((request) => {
      const descriptor = this.descriptors.get(request.secretId)
      return {
        ...request,
        state: descriptor === undefined ? ('missing' as const) : ('ready' as const),
        ...(descriptor === undefined
          ? {}
          : { revision: descriptor.revision, digest: descriptor.digest }),
      }
    })
    const requiredReady = entries
      .filter((entry) => entry.required)
      .every((entry) => entry.state === 'ready')
    return {
      requiredReady,
      coreReady: requiredReady,
      allReady: entries.every((entry) => entry.state === 'ready'),
      degraded: false,
      entries,
    }
  }

  async syncSecrets(): Promise<void> {
    this.syncCalls += 1
  }

  listSecrets(): FakeSecretDescriptor[] {
    return [...this.descriptors.values()]
  }

  getSecretDescriptor(secretId: string): FakeSecretDescriptor | undefined {
    return this.descriptors.get(secretId)
  }
}

function secretCredentialKey(secretId: string): string {
  return `dsh-studio-remote-agents/secret-${Buffer.from(secretId, 'utf8').toString('base64url')}`
}

function fakeCluster(options: { configured?: boolean; settings?: unknown } = {}) {
  const state: {
    configured: boolean
    clusterId: string
    nodeId: string
    role: string
    leaderId: string
    owners: Record<string, { ownerNodeId: string | null; generation: number; mode?: string }>
    currentWriter: string | null
    entry: { value: unknown; revision: number } | undefined
  } = {
    configured: options.configured ?? true,
    clusterId: 'home',
    nodeId: 'pc-1',
    role: 'voter',
    leaderId: 'pc-1',
    owners: {},
    currentWriter: 'pc-1',
    entry: options.settings === undefined ? undefined : { value: options.settings, revision: 1 },
  }
  const listeners: Array<() => void> = []
  const unsubscribe = vi.fn()
  const service = {
    status: () => ({
      configured: state.configured,
      running: true,
      nodeId: state.nodeId,
      clusterId: state.clusterId,
      role: state.role,
      leaderId: state.leaderId,
      activeLeader: true,
      term: 2,
      commitIndex: 2,
      quorum: 1,
      voters: ['pc-1'],
      workers: [],
      owners: state.owners,
    }),
    getPluginSettings: (namespace: string) =>
      namespace === 'hindsight-memory' && state.entry !== undefined
        ? {
            namespace: 'hindsight-memory',
            schemaVersion: 1,
            value: state.entry.value,
            revision: state.entry.revision,
            updatedAt: 1000,
            updatedBy: 'pc-1',
            proofId: `proof-${state.entry.revision}`,
          }
        : undefined,
    setPluginSettings: async (input: { value: unknown; expectedRevision: number }) => {
      state.entry = {
        value: JSON.parse(JSON.stringify(input.value)) as unknown,
        revision: input.expectedRevision + 1,
      }
      return {
        namespace: 'hindsight-memory',
        schemaVersion: 1,
        value: state.entry.value,
        revision: state.entry.revision,
        updatedAt: 2000,
        updatedBy: 'pc-1',
        proofId: 'proof-new',
      }
    },
    currentWriter: (capability?: string) =>
      capability === 'memory-writer' ? state.currentWriter : null,
    callCurrentWriter: async () => ({ status: 200, body: new Uint8Array() }),
    registerPeerRpc: () => () => undefined,
    subscribe: (listener: () => void) => {
      listeners.push(listener)
      return unsubscribe
    },
  }
  return {
    state,
    service,
    listeners,
    unsubscribe,
    setSettings(value: unknown) {
      state.entry = { value, revision: 1 }
    },
  }
}

function fakeContext(services: Record<string, unknown> = {}) {
  const routes: Array<{ kind: string; path: string; auth: string; handler: unknown }> = []
  const disposers: Array<() => void> = []
  const credentials = new FakeCredentials()
  const ctx = {
    get(name: string) {
      if (name === 'credentials') return credentials
      if (name === 'webServer') {
        return {
          register(route: { kind: string; path: string; auth: string; handler: unknown }) {
            routes.push(route)
            return () => undefined
          },
        }
      }
      return services[name]
    },
    effect(callback: () => (() => void) | undefined) {
      const dispose = callback()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    },
  }
  return { ctx, routes, disposers, credentials }
}

describe('plugin-hindsight Host entry', () => {
  it('writes effective loopback config before dynamically importing the official client and registers routes', async () => {
    const root = tempDir()
    const { ctx, routes, disposers, credentials } = fakeContext()
    await apply(ctx as never, {
      dataDir: root,
      gatewayPort: 0,
      hindsightPort: 46_111,
      autoStartRuntime: false,
    })
    expect(name).toBe('@dsh-studio/plugin-hindsight')
    expect(Array.isArray(inject)).toBe(true)
    expect(officialState.calls).toBe(1)
    expect(officialState.configPathAtApply.startsWith(root)).toBe(true)
    expect(officialState.configAtApply).toMatchObject({
      serverMode: 'self-hosted',
      apiUrl: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+$/u),
      autoUpdate: false,
    })
    expect(officialState.configAtApply?.apiToken).toBeUndefined()
    expect(routes.some((route) => route.path === '/plugins/dsh-studio-hindsight/status')).toBe(true)
    expect(routes.every((route) => route.kind === 'exact' && route.auth === 'required')).toBe(true)
    expect(credentials.records.size).toBe(0)
    for (const dispose of disposers) dispose()
  })

  it('starts a loopback gateway and keeps status unavailable until the managed runtime verifies', async () => {
    const root = tempDir()
    const { ctx, disposers, credentials } = fakeContext()
    const controller = new HindsightHostController(ctx, {
      dataDir: root,
      gatewayPort: 0,
      hindsightPort: 46_112,
      autoStartRuntime: false,
    })
    await controller.prepare()
    try {
      expect(controller.gatewayUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/u)
      expect(controller.effectiveConfigPath).toContain(root)
      const gateway = await fetch(`${controller.gatewayUrl}/v1/default/banks/demo/config`)
      expect(gateway.status).toBe(503)
      expect(await gateway.json()).toMatchObject({
        ok: false,
        error: { code: 'owner-unavailable' },
      })
      const status = await controller.workflow.getStatus()
      expect(status).toMatchObject({
        policy: 'standalone',
        ready: false,
        state: 'unavailable',
        readOnly: false,
      })
      expect(status.fullBackupContents.length).toBeGreaterThan(0)
      const credentialStatus = await controller.workflow.getCredentialStatus()
      expect(credentialStatus.llm.configured).toBe(false)
      expect(credentialStatus.git.configured).toBe(false)
      const written = await controller.workflow.writeStandaloneCredential(
        'llm',
        'sentinel-host-llm',
      )
      expect(written.status.configured).toBe(true)
      expect(credentials.env.get('HINDSIGHT_API_LLM_API_KEY')).toBe('sentinel-host-llm')
      const saved = await controller.workflow.saveStandaloneSettings({
        settings: {
          ...VALID_SETTINGS,
          remote: { url: null, branch: null },
          backup: { scheduleMinutes: 5 },
        },
        expectedRevision: 0,
      })
      expect(saved).toMatchObject({ revision: 1, initialized: true })
    } finally {
      await controller.dispose()
      for (const dispose of disposers) dispose()
    }
  })

  it('wires cluster settings, secret readiness and owner confirmations through the published services', async () => {
    const root = tempDir()
    const broker = new FakeOwnerBroker()
    const settingsEntry: { value: unknown; revision: number } = { value: undefined, revision: 0 }
    const cluster = {
      status: () => ({
        configured: true,
        running: true,
        nodeId: 'pc-1',
        clusterId: 'home',
        role: 'voter',
        leaderId: 'pc-1',
        activeLeader: true,
        term: 1,
        commitIndex: 1,
        quorum: 1,
        voters: ['pc-1'],
        workers: [],
        owners: {},
      }),
      getPluginSettings: (namespace: string) =>
        namespace === 'hindsight-memory' && settingsEntry.value !== undefined
          ? {
              namespace: 'hindsight-memory',
              schemaVersion: 1,
              value: settingsEntry.value,
              revision: settingsEntry.revision,
              updatedAt: 1000,
              updatedBy: 'pc-1',
              proofId: `proof-${settingsEntry.revision}`,
            }
          : undefined,
      setPluginSettings: async (input: { value: unknown; expectedRevision: number }) => {
        settingsEntry.value = input.value
        settingsEntry.revision = input.expectedRevision + 1
        return {
          namespace: 'hindsight-memory',
          schemaVersion: 1,
          value: input.value,
          revision: settingsEntry.revision,
          updatedAt: 2000,
          updatedBy: 'pc-1',
          proofId: 'proof-new',
        }
      },
      currentWriter: () => 'pc-1',
      callCurrentWriter: async () => ({ status: 200, body: new Uint8Array() }),
      registerPeerRpc: () => () => undefined,
      subscribe: () => () => undefined,
    }
    const { ctx, disposers } = fakeContext({
      remoteAgentsCluster: cluster,
      remoteAgentsOwnerApprovals: broker as unknown as HindsightOwnerApprovalPort,
    })
    const controller = new HindsightHostController(ctx, {
      dataDir: root,
      gatewayPort: 0,
      hindsightPort: 46_113,
      autoStartRuntime: false,
    })
    await controller.prepare()
    try {
      expect(await controller.workflow.getStatus()).toMatchObject({
        policy: 'cluster',
        state: 'first-run',
        ready: false,
        readOnly: false,
      })
      const begin = await controller.workflow.beginOwnerApproval({
        operation: 'settings.save',
        settings: VALID_SETTINGS,
        expectedRevision: 0,
      })
      expect(begin).toMatchObject({
        operation: 'settings.save',
        summary: { repository: VALID_SETTINGS.remote.url, branch: VALID_SETTINGS.remote.branch },
      })
      expect(broker.beginCalls).toHaveLength(1)
      const call = broker.beginCalls[0] as HindsightOwnerApprovalRequest
      expect(call.action).toBe('hindsight.settings.update')
      broker.approve(begin.requestId)
      const saved = await controller.workflow.consumeOwnerApproval(begin.requestId)
      expect(saved).toMatchObject({ status: 'saved', revision: 1 })
      expect(settingsEntry.revision).toBe(1)
      expect(await controller.workflow.getStatus()).toMatchObject({
        settingsInitialized: true,
        settingsRevision: 1,
      })
      const raw = controller as unknown as { backupTimer?: ReturnType<typeof setInterval> }
      expect(raw.backupTimer).toBeDefined()
      const firstTimer = raw.backupTimer
      const second = await controller.workflow.beginOwnerApproval({
        operation: 'settings.save',
        settings: {
          ...VALID_SETTINGS,
          remote: { ...VALID_SETTINGS.remote, branch: 'second-branch' },
        },
        expectedRevision: 1,
      })
      broker.approve(second.requestId)
      await controller.workflow.consumeOwnerApproval(second.requestId)
      expect(raw.backupTimer).toBeDefined()
      expect(raw.backupTimer).not.toBe(firstTimer)
      expect(officialState).toBeDefined()
    } finally {
      await controller.dispose()
      for (const dispose of disposers) dispose()
    }
  })

  it('keeps cluster gateway ownership explicit, publishes credentials and consumes delivered sidecar secrets', async () => {
    const root = tempDir()
    const cluster = fakeCluster()
    const broker = new FakeOwnerBroker()
    const secrets = new FakeSecrets()
    const { ctx, disposers, credentials } = fakeContext({
      remoteAgentsCluster: cluster.service,
      remoteAgentsSecrets: secrets,
      remoteAgentsOwnerApprovals: broker as unknown as HindsightOwnerApprovalPort,
    })
    const controller = new HindsightHostController(ctx, {
      dataDir: root,
      gatewayPort: 0,
      hindsightPort: 46_114,
      autoStartRuntime: false,
    })
    await controller.prepare()
    try {
      const raw = controller as unknown as {
        gatewayAdmitted: boolean
        gatewayOwnership(): unknown
        runtimeEnvironment(): Promise<Record<string, string | undefined>>
        credentialValue(kind: 'llm' | 'git'): Promise<string | undefined>
        clusterDeps(settings: typeof VALID_SETTINGS): Promise<
          | {
              publisher: { options?: { gitEnv?: Record<string, string | undefined> } }
              mirror: { options?: { gitEnv?: Record<string, string | undefined> } }
            }
          | undefined
        >
        refreshDeliveredSidecars(): Promise<boolean>
        publishManifestWebhookSidecars(manifest: unknown): Promise<void>
        sidecar: {
          readPayload(): Promise<{
            deliveries: Record<string, unknown>
            redactionRegistry: string[]
          }>
        }
      }
      cluster.state.owners = {
        'memory-writer': { ownerNodeId: null, generation: 2, mode: 'normal' },
      }
      expect(raw.gatewayOwnership()).toBeNull()

      cluster.state.owners = {
        'memory-writer': { ownerNodeId: 'pc-1', generation: 2, mode: 'normal' },
      }
      expect(raw.gatewayOwnership()).toBeNull()
      const denied = await fetch(`${controller.gatewayUrl}/v1/default/banks/demo/config`)
      expect(denied.status).toBe(503)
      expect(await denied.json()).toMatchObject({
        ok: false,
        error: { code: 'owner-unavailable' },
      })
      raw.gatewayAdmitted = true
      expect(raw.gatewayOwnership()).toEqual({
        writerNodeId: 'pc-1',
        generation: 2,
        localIsWriter: true,
      })

      const begin = await controller.workflow.beginOwnerApproval({
        operation: 'credential.write',
        credentialKind: 'llm',
        credentialMode: 'set',
        revision: 0,
      })
      broker.approve(begin.requestId)
      await controller.workflow.consumeOwnerApproval(begin.requestId, {
        value: 'sentinel-cluster-llm',
        expectedOperation: 'credential.write',
        expectedCredentialKind: 'llm',
      })
      expect(credentials.env.get('HINDSIGHT_API_LLM_API_KEY')).toBe('sentinel-cluster-llm')
      expect(secrets.published).toContainEqual(
        expect.objectContaining({
          secretId: 'hindsight-memory/llm-api-key',
          value: 'sentinel-cluster-llm',
          required: true,
          exportable: true,
        }),
      )
      expect(await raw.runtimeEnvironment()).toEqual({
        HINDSIGHT_API_LLM_PROVIDER: 'deepseek',
        HINDSIGHT_API_LLM_MODEL: 'deepseek-chat',
        HINDSIGHT_API_LLM_API_KEY: 'sentinel-cluster-llm',
      })

      const gitSecretId = 'hindsight-memory/git-access-token'
      credentials.records.set(secretCredentialKey(gitSecretId), {
        kind: 'api-key',
        key: 'sentinel-delivered-git',
      })
      expect(await raw.credentialValue('git')).toBe('sentinel-delivered-git')
      const deps = await raw.clusterDeps(VALID_SETTINGS)
      expect(deps).toBeDefined()
      expect(deps?.publisher.options?.gitEnv).toMatchObject({
        HINDSIGHT_GIT_TOKEN: 'sentinel-delivered-git',
      })
      expect(deps?.mirror.options?.gitEnv?.HINDSIGHT_GIT_TOKEN).toBe('sentinel-delivered-git')
      expect(existsSync(deps?.publisher.options?.gitEnv?.GIT_ASKPASS ?? '')).toBe(true)

      const webhookSecretId = 'hindsight-memory/webhook-wh-ref-1'
      secrets.addDescriptor(webhookSecretId)
      const delivery = {
        version: 1,
        deliveryRef: 'wh-ref-1',
        clusterId: 'home',
        bankId: 'bank-1',
        webhookId: 'wh-1',
        url: 'https://hooks.example.test/hook?token=sidecar-query',
        secret: 'sidecar-secret',
        httpConfig: {
          method: 'POST',
          timeout_seconds: 30,
          headers: { Authorization: 'Bearer sidecar-auth' },
          params: {},
        },
      }
      credentials.records.set(secretCredentialKey(webhookSecretId), {
        kind: 'api-key',
        key: JSON.stringify(delivery),
      })
      expect(await raw.refreshDeliveredSidecars()).toBe(true)
      expect(secrets.syncCalls).toBeGreaterThan(0)
      const payload = await raw.sidecar.readPayload()
      expect(payload.deliveries['wh-ref-1']).toMatchObject({
        deliveryRef: 'wh-ref-1',
        clusterId: 'home',
        bankId: 'bank-1',
        webhookId: 'wh-1',
        url: delivery.url,
        secret: delivery.secret,
      })
      for (const sensitive of [
        delivery.url,
        delivery.secret,
        delivery.httpConfig.headers.Authorization,
      ]) {
        expect(payload.redactionRegistry).toContain(sensitive)
      }
      expect(await raw.refreshDeliveredSidecars()).toBe(false)

      await raw.publishManifestWebhookSidecars({
        banks: [{ bankId: 'bank-1', webhooks: [{ id: 'wh-1', deliveryRef: 'wh-ref-1' }] }],
      })
      const webhookPublished = secrets.published.find((entry) => entry.secretId === webhookSecretId)
      expect(webhookPublished).toBeDefined()
      expect(JSON.parse(webhookPublished?.value ?? '{}')).toMatchObject(delivery)
    } finally {
      await controller.dispose()
      for (const dispose of disposers) dispose()
    }
  })

  it('persists cluster policy, detaches standalone data, reacts to cluster subscriptions and stops activation on ownership loss', async () => {
    const root = tempDir()
    const cluster = fakeCluster({ configured: false })
    const { ctx, disposers } = fakeContext({ remoteAgentsCluster: cluster.service })
    const controller = new HindsightHostController(ctx, {
      dataDir: root,
      gatewayPort: 0,
      hindsightPort: 46_115,
      autoStartRuntime: false,
    })
    await controller.prepare()
    try {
      expect(cluster.listeners).toHaveLength(1)
      mkdirSync(join(root, 'standalone'), { recursive: true })
      cluster.state.configured = true
      cluster.listeners[0]?.()
      await vi.waitFor(() => {
        expect(existsSync(join(root, 'cluster-configured.json'))).toBe(true)
        expect(existsSync(join(root, 'standalone', '.dsh-hindsight-cluster-configured'))).toBe(true)
      })

      cluster.setSettings({
        ...VALID_SETTINGS,
        remote: { url: 'https://127.0.0.1:1/memory.git', branch: 'main' },
      })
      cluster.state.owners = {
        'memory-writer': { ownerNodeId: 'pc-2', generation: 3, mode: 'normal' },
      }
      const close = vi.fn(async () => undefined)
      const raw = controller as unknown as {
        activationAdapter?: unknown
        activationResult?: unknown
        runtimeReady: boolean
        gatewayAdmitted: boolean
        backupTimer?: ReturnType<typeof setInterval>
        syncLifecycle(): Promise<void>
      }
      raw.activationAdapter = { close }
      raw.activationResult = { status: 'ready' }
      raw.runtimeReady = true
      raw.gatewayAdmitted = true
      raw.backupTimer = setInterval(() => undefined, 100_000)
      await raw.syncLifecycle()
      expect(close).toHaveBeenCalledTimes(1)
      expect(raw.activationAdapter).toBeUndefined()
      expect(raw.runtimeReady).toBe(false)
      expect(raw.gatewayAdmitted).toBe(false)
      expect(raw.backupTimer).toBeUndefined()

      cluster.state.configured = false
      expect((await controller.workflow.getStatus()).policy).toBe('cluster')
      expect(existsSync(join(root, 'cluster-configured.json'))).toBe(true)
    } finally {
      await controller.dispose()
      for (const dispose of disposers) dispose()
      expect(cluster.unsubscribe).toHaveBeenCalled()
    }
  })
})
