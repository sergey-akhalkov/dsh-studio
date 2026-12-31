import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const officialState = vi.hoisted(() => ({
  calls: 0,
  configPathAtApply: '',
  configAtApply: undefined as Record<string, unknown> | undefined,
}))
const gitRunState = vi.hoisted(() => ({ calls: 0 }))

vi.mock('@vectorize-io/hindsight-coding-agents/dsh', () => ({
  apply: async () => {
    officialState.calls += 1
    officialState.configPathAtApply = process.env.HINDSIGHT_CONFIG ?? ''
    officialState.configAtApply = JSON.parse(
      readFileSync(officialState.configPathAtApply, 'utf8'),
    ) as Record<string, unknown>
  },
}))

vi.mock('../lib/export-git.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/export-git.js')>()
  return {
    ...actual,
    gitOutput: async (...args: Parameters<typeof actual.gitOutput>) => {
      gitRunState.calls += 1
      return await actual.gitOutput(...args)
    },
  }
})

import {
  apply,
  buildGeneration,
  HindsightHostController,
  type HindsightOwnerApprovalPort,
  type HindsightOwnerApprovalRequest,
  HostHindsightActivationRuntime,
  inject,
  name,
  RuntimeError,
  type RuntimeManager,
  sanitizeTransferBackup,
  unpackArchive,
  WebhookDeliverySidecar,
} from '../lib/index.js'
import { createHindsightSettingsStore } from '../src/client/store.ts'
import { FakeOwnerBroker, VALID_SETTINGS } from './settings-harness.js'
import { createWorkflowClientApi } from './workflow-client-api.js'

const tempDirs: string[] = []
const originalConfig = process.env.HINDSIGHT_CONFIG

afterEach(() => {
  vi.useRealTimers()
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
  readonly unreadable = new Set<string>()

  async describe(reference: string) {
    return { configured: this.env.has(reference), writable: true }
  }

  async set(reference: string, value: string) {
    this.env.set(reference, value)
  }

  get(reference: string) {
    if (this.unreadable.has(reference)) throw new Error('unreadable credential')
    return this.env.get(reference)
  }

  async describeRecord(key: string) {
    return { configured: this.records.has(key), writable: true }
  }

  async readRecord(key: string) {
    if (this.unreadable.has(`record:${key}`)) throw new Error('unreadable record')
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
    writerReadiness: 'ready' | 'unavailable' | 'mismatch' | 'throw'
    durableReady: Record<string, boolean>
  } = {
    configured: options.configured ?? true,
    clusterId: 'home',
    nodeId: 'pc-1',
    role: 'voter',
    leaderId: 'pc-1',
    owners: {},
    currentWriter: 'pc-1',
    writerReadiness: 'ready',
    durableReady: {},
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
    setCapabilityDurableReady: (capability: string, ready: boolean) => {
      state.durableReady[capability] = ready
    },
    callCurrentWriter: async (capability: string, method: string, params: unknown) => {
      if (capability === 'memory-writer' && method === 'plugin.hindsight.readiness') {
        if (state.writerReadiness === 'throw') throw new Error('writer unavailable')
        const owner = state.owners['memory-writer']
        if (owner === undefined || owner.ownerNodeId === null) {
          throw new Error('no memory writer')
        }
        if (state.writerReadiness === 'unavailable') {
          return {
            nodeId: owner.ownerNodeId,
            generation: owner.generation,
            ready: false,
            health: 'unavailable',
            state: 'restore-blocked',
            stateReason: 'restore is blocked on the writer',
          }
        }
        void params
        return {
          nodeId: owner.ownerNodeId,
          generation:
            state.writerReadiness === 'mismatch' ? owner.generation + 1 : owner.generation,
          ready: true,
          health: 'healthy',
          state: 'ready',
        }
      }
      return { status: 200, body: new Uint8Array() }
    },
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

  it('retries initialization when the local writer generation advances but stays on this node', async () => {
    const root = tempDir()
    const cluster = fakeCluster({ settings: VALID_SETTINGS })
    cluster.state.owners = {
      'memory-writer': { ownerNodeId: 'pc-1', generation: 1, mode: 'normal' },
    }
    const { ctx, disposers } = fakeContext({ remoteAgentsCluster: cluster.service })
    const controller = new HindsightHostController(ctx, {
      dataDir: root,
      gatewayPort: 0,
      hindsightPort: 46_115,
      autoStartRuntime: false,
    })
    await controller.prepare()
    try {
      const raw = controller as unknown as {
        initializeCluster(
          settings: typeof VALID_SETTINGS,
          expectedRevision: number,
          proof: unknown,
        ): Promise<{ status: string; code?: string; reason?: string }>
        initializeClusterAttempt(): Promise<{
          status: string
          code?: string
          reason?: string
        }>
      }
      const attempts: number[] = []
      raw.initializeClusterAttempt = async () => {
        const current = cluster.state.owners['memory-writer']?.generation ?? 0
        attempts.push(current)
        if (attempts.length === 1) {
          cluster.state.owners = {
            'memory-writer': { ownerNodeId: 'pc-1', generation: current + 1, mode: 'normal' },
          }
          return {
            status: 'blocked',
            code: 'publish-failed',
            reason: 'memory writer ownership generation changed',
          }
        }
        return { status: 'ready' }
      }
      const result = await raw.initializeCluster(VALID_SETTINGS, 0, undefined)
      expect(result.status).toBe('ready')
      expect(attempts).toEqual([1, 2])

      attempts.length = 0
      raw.initializeClusterAttempt = async () => {
        attempts.push(cluster.state.owners['memory-writer']?.generation ?? 0)
        cluster.state.owners = {
          'memory-writer': { ownerNodeId: 'pc-2', generation: 3, mode: 'normal' },
        }
        return { status: 'blocked', code: 'ownership-lost' }
      }
      const moved = await raw.initializeCluster(VALID_SETTINGS, 0, undefined)
      expect(moved).toMatchObject({ status: 'blocked', code: 'ownership-lost' })
      expect(attempts).toHaveLength(1)
    } finally {
      await controller.dispose()
      for (const dispose of disposers) dispose()
    }
  })

  it('resolves the local LLM credential through the DSH resolve() API', async () => {
    const root = tempDir()
    const { ctx, disposers } = fakeContext()
    const resolve = vi.fn(async (reference: string) =>
      reference === 'HINDSIGHT_API_LLM_API_KEY'
        ? { value: 'sentinel-resolved-llm', source: 'stored' }
        : undefined,
    )
    const resolvedContext = {
      ...ctx,
      get(name: string) {
        return name === 'credentials' ? { resolve } : ctx.get(name)
      },
    }
    const controller = new HindsightHostController(resolvedContext, {
      dataDir: root,
      gatewayPort: 0,
      hindsightPort: 46_121,
      autoStartRuntime: false,
    })
    await controller.prepare()
    try {
      const raw = controller as unknown as {
        runtimeEnvironment(settings: typeof VALID_SETTINGS): Promise<Record<string, string>>
      }
      const env = await raw.runtimeEnvironment(VALID_SETTINGS)
      expect(resolve).toHaveBeenCalledWith('HINDSIGHT_API_LLM_API_KEY')
      expect(env).toMatchObject({ HINDSIGHT_API_LLM_API_KEY: 'sentinel-resolved-llm' })
    } finally {
      await controller.dispose()
      for (const dispose of disposers) dispose()
    }
  })

  it('reuses the existing DSH DeepSeek key when Hindsight has no dedicated LLM key', async () => {
    const root = tempDir()
    const { ctx, disposers } = fakeContext()
    const resolve = vi.fn(async (reference: string) =>
      reference === 'DEEPSEEK_API_KEY'
        ? { value: 'sentinel-dsh-deepseek-key', source: 'stored' }
        : undefined,
    )
    const resolvedContext = {
      ...ctx,
      get(name: string) {
        return name === 'credentials'
          ? {
              resolve,
              describe: async (reference: string) => ({
                configured: reference === 'DEEPSEEK_API_KEY',
                writable: true,
              }),
            }
          : ctx.get(name)
      },
    }
    const controller = new HindsightHostController(resolvedContext, {
      dataDir: root,
      gatewayPort: 0,
      hindsightPort: 46_122,
      autoStartRuntime: false,
    })
    await controller.prepare()
    try {
      const raw = controller as unknown as {
        runtimeEnvironment(settings: typeof VALID_SETTINGS): Promise<Record<string, string>>
        credentialStore: {
          status(kind: 'llm' | 'git'): Promise<Record<string, unknown>>
        }
      }
      const env = await raw.runtimeEnvironment(VALID_SETTINGS)
      expect(env).toMatchObject({ HINDSIGHT_API_LLM_API_KEY: 'sentinel-dsh-deepseek-key' })
      expect(await raw.credentialStore.status('llm')).toMatchObject({
        configured: true,
        source: 'dsh-deepseek',
      })
    } finally {
      await controller.dispose()
      for (const dispose of disposers) dispose()
    }
  })

  it('uses one LLM precedence and provider gate across standalone runtime and readiness status', async () => {
    const root = tempDir()
    const { ctx, disposers, credentials } = fakeContext()
    const controller = new HindsightHostController(ctx, {
      dataDir: root,
      gatewayPort: 0,
      hindsightPort: 46_123,
      autoStartRuntime: false,
    })
    await controller.prepare()
    try {
      const raw = controller as unknown as {
        runtimeEnvironment(
          settings?: typeof VALID_SETTINGS,
        ): Promise<Record<string, string | undefined>>
        credentialStore: {
          status(kind: 'llm' | 'git'): Promise<{
            configured: boolean
            source?: string
          }>
        }
        workflowSettingsStore: { saveStandalone(input: unknown): unknown }
      }
      credentials.env.set('HINDSIGHT_API_LLM_API_KEY', 'dedicated-llm')
      credentials.env.set('DEEPSEEK_API_KEY', 'shared-dsh')
      expect(await raw.runtimeEnvironment(VALID_SETTINGS)).toMatchObject({
        HINDSIGHT_API_LLM_API_KEY: 'dedicated-llm',
      })
      expect((await raw.credentialStore.status('llm')).configured).toBe(true)
      expect((await raw.credentialStore.status('llm')).source).not.toBe('dsh-deepseek')

      credentials.env.delete('HINDSIGHT_API_LLM_API_KEY')
      expect(await raw.runtimeEnvironment(VALID_SETTINGS)).toMatchObject({
        HINDSIGHT_API_LLM_API_KEY: 'shared-dsh',
      })
      expect(await raw.credentialStore.status('llm')).toMatchObject({
        configured: true,
        source: 'dsh-deepseek',
      })

      const otherProvider = { ...VALID_SETTINGS, llm: { provider: 'openai', model: 'gpt-test' } }
      raw.workflowSettingsStore.saveStandalone(otherProvider)
      expect(await raw.runtimeEnvironment(otherProvider)).not.toHaveProperty(
        'HINDSIGHT_API_LLM_API_KEY',
      )
      expect((await raw.credentialStore.status('llm')).configured).toBe(false)

      credentials.env.set('HINDSIGHT_API_LLM_API_KEY', 'dedicated-other')
      expect(await raw.runtimeEnvironment(otherProvider)).toMatchObject({
        HINDSIGHT_API_LLM_API_KEY: 'dedicated-other',
      })
      expect((await raw.credentialStore.status('llm')).configured).toBe(true)
      credentials.env.delete('HINDSIGHT_API_LLM_API_KEY')
      const mixedCaseProvider = {
        ...VALID_SETTINGS,
        llm: { provider: 'DeepSeek', model: 'deepseek-chat' },
      }
      raw.workflowSettingsStore.saveStandalone(mixedCaseProvider)
      expect(await raw.runtimeEnvironment(mixedCaseProvider)).toMatchObject({
        HINDSIGHT_API_LLM_API_KEY: 'shared-dsh',
      })
      expect(await raw.credentialStore.status('llm')).toMatchObject({
        configured: true,
        source: 'dsh-deepseek',
      })
    } finally {
      await controller.dispose()
      for (const dispose of disposers) dispose()
    }
  })

  it('fails closed on an unreadable LLM or Git credential without hiding the other field', async () => {
    const root = tempDir()
    const { ctx, disposers, credentials } = fakeContext()
    credentials.env.set('HINDSIGHT_API_LLM_API_KEY', 'unreadable-dedicated')
    credentials.unreadable.add('HINDSIGHT_API_LLM_API_KEY')
    credentials.env.set('DEEPSEEK_API_KEY', 'shared-dsh')
    credentials.records.set('dsh-studio-hindsight/git-access-token', {
      kind: 'api-key',
      key: 'unreadable-git',
    })
    credentials.unreadable.add('record:dsh-studio-hindsight/git-access-token')
    const controller = new HindsightHostController(ctx, {
      dataDir: root,
      gatewayPort: 0,
      hindsightPort: 46_124,
      autoStartRuntime: false,
    })
    await controller.prepare()
    try {
      const raw = controller as unknown as {
        runtimeEnvironment(
          settings?: typeof VALID_SETTINGS,
        ): Promise<Record<string, string | undefined>>
        credentialStore: {
          status(kind: 'llm' | 'git'): Promise<{ configured: boolean; cause?: string }>
        }
        probeLocalGitAccess(settings?: typeof VALID_SETTINGS): Promise<{ configured: boolean }>
      }
      expect(await raw.runtimeEnvironment(VALID_SETTINGS)).not.toHaveProperty(
        'HINDSIGHT_API_LLM_API_KEY',
      )
      expect(await raw.credentialStore.status('llm')).toMatchObject({ configured: false })
      expect(await raw.credentialStore.status('git')).toMatchObject({ configured: false })
      expect((await raw.probeLocalGitAccess(VALID_SETTINGS)).configured).toBe(false)

      credentials.unreadable.delete('HINDSIGHT_API_LLM_API_KEY')
      expect(await raw.runtimeEnvironment(VALID_SETTINGS)).toMatchObject({
        HINDSIGHT_API_LLM_API_KEY: 'unreadable-dedicated',
      })
      credentials.env.delete('HINDSIGHT_API_LLM_API_KEY')
      expect(await raw.runtimeEnvironment(VALID_SETTINGS)).toMatchObject({
        HINDSIGHT_API_LLM_API_KEY: 'shared-dsh',
      })
      expect(await raw.credentialStore.status('llm')).toMatchObject({
        configured: true,
        source: 'dsh-deepseek',
      })
      expect((await raw.credentialStore.status('git')).configured).toBe(false)
    } finally {
      await controller.dispose()
      for (const dispose of disposers) dispose()
    }
  })

  it('treats an empty dedicated LLM key as absent in both resolve() forms and get() for status and runtime', async () => {
    let mode: 'get' | 'resolve' | 'resolve-string' = 'get'
    const root = tempDir()
    const { ctx, disposers } = fakeContext()
    const credentials = {
      describe: async (reference: string) => ({
        configured: reference === 'HINDSIGHT_API_LLM_API_KEY' || reference === 'DEEPSEEK_API_KEY',
        writable: true,
      }),
      get: (reference: string) => {
        if (mode !== 'get') return undefined
        if (reference === 'HINDSIGHT_API_LLM_API_KEY') return ''
        return reference === 'DEEPSEEK_API_KEY' ? 'shared-get' : undefined
      },
      resolve: async (reference: string) => {
        if (mode === 'get') return undefined
        if (mode === 'resolve-string') {
          if (reference === 'HINDSIGHT_API_LLM_API_KEY') return ''
          return reference === 'DEEPSEEK_API_KEY' ? 'shared-string' : undefined
        }
        if (reference === 'HINDSIGHT_API_LLM_API_KEY') return { value: '' }
        return reference === 'DEEPSEEK_API_KEY' ? { value: 'shared-resolve' } : undefined
      },
    }
    const resolvedContext = {
      ...ctx,
      get(name: string) {
        return name === 'credentials' ? credentials : ctx.get(name)
      },
    }
    const controller = new HindsightHostController(resolvedContext, {
      dataDir: root,
      gatewayPort: 0,
      hindsightPort: 46_127,
      autoStartRuntime: false,
    })
    await controller.prepare()
    try {
      const raw = controller as unknown as {
        runtimeEnvironment(
          settings?: typeof VALID_SETTINGS,
        ): Promise<Record<string, string | undefined>>
        credentialStore: {
          status(kind: 'llm' | 'git'): Promise<{ configured: boolean; source?: string }>
        }
      }
      for (const [nextMode, expected] of [
        ['get', 'shared-get'],
        ['resolve', 'shared-resolve'],
        ['resolve-string', 'shared-string'],
      ] as const) {
        mode = nextMode
        expect(await raw.runtimeEnvironment(VALID_SETTINGS)).toMatchObject({
          HINDSIGHT_API_LLM_API_KEY: expected,
        })
        expect(await raw.credentialStore.status('llm')).toMatchObject({
          configured: true,
          source: 'dsh-deepseek',
        })
      }
    } finally {
      await controller.dispose()
      for (const dispose of disposers) dispose()
    }
  })

  it('prefers the delivered cluster LLM secret across runtime and readiness through rotation and provider changes', async () => {
    const root = tempDir()
    const cluster = fakeCluster({ settings: VALID_SETTINGS })
    const secrets = new FakeSecrets()
    secrets.addDescriptor('hindsight-memory/llm-api-key', true)
    secrets.addDescriptor('hindsight-memory/git-access-token', true)
    const { ctx, disposers, credentials } = fakeContext({
      remoteAgentsCluster: cluster.service,
      remoteAgentsSecrets: secrets,
    })
    const llmSecretRecord = secretCredentialKey('hindsight-memory/llm-api-key')
    const gitSecretRecord = secretCredentialKey('hindsight-memory/git-access-token')
    credentials.env.set('HINDSIGHT_API_LLM_API_KEY', 'dedicated-llm')
    credentials.env.set('DEEPSEEK_API_KEY', 'shared-dsh')
    credentials.records.set(llmSecretRecord, { kind: 'api-key', key: 'delivered-llm' })
    credentials.records.set(gitSecretRecord, { kind: 'api-key', key: 'delivered-git' })
    const controller = new HindsightHostController(ctx, {
      dataDir: root,
      gatewayPort: 0,
      hindsightPort: 46_125,
      autoStartRuntime: false,
    })
    await controller.prepare()
    try {
      const raw = controller as unknown as {
        runtimeEnvironment(
          settings?: typeof VALID_SETTINGS,
        ): Promise<Record<string, string | undefined>>
      }
      expect((await controller.workflow.getCredentialStatus()).llm).toMatchObject({
        configured: true,
        source: 'cluster',
      })
      expect(await raw.runtimeEnvironment(VALID_SETTINGS)).toMatchObject({
        HINDSIGHT_API_LLM_API_KEY: 'delivered-llm',
      })

      credentials.records.set(llmSecretRecord, { kind: 'api-key', key: 'delivered-llm-v2' })
      expect(await raw.runtimeEnvironment(VALID_SETTINGS)).toMatchObject({
        HINDSIGHT_API_LLM_API_KEY: 'delivered-llm-v2',
      })

      credentials.records.delete(llmSecretRecord)
      secrets.descriptors.delete('hindsight-memory/llm-api-key')
      expect((await controller.workflow.getCredentialStatus()).llm).toMatchObject({
        configured: true,
        source: 'local',
      })
      expect(await raw.runtimeEnvironment(VALID_SETTINGS)).toMatchObject({
        HINDSIGHT_API_LLM_API_KEY: 'dedicated-llm',
      })

      const otherProvider = { ...VALID_SETTINGS, llm: { provider: 'openai', model: 'gpt-test' } }
      cluster.state.entry = { value: otherProvider, revision: 2 }
      expect(await raw.runtimeEnvironment(otherProvider)).toMatchObject({
        HINDSIGHT_API_LLM_API_KEY: 'dedicated-llm',
      })
      expect((await controller.workflow.getCredentialStatus()).llm.configured).toBe(true)
      credentials.env.delete('HINDSIGHT_API_LLM_API_KEY')
      expect(await raw.runtimeEnvironment(otherProvider)).not.toHaveProperty(
        'HINDSIGHT_API_LLM_API_KEY',
      )
      expect((await controller.workflow.getCredentialStatus()).llm.configured).toBe(false)

      cluster.state.entry = { value: VALID_SETTINGS, revision: 3 }
      expect(await raw.runtimeEnvironment(VALID_SETTINGS)).toMatchObject({
        HINDSIGHT_API_LLM_API_KEY: 'shared-dsh',
      })
      expect((await controller.workflow.getCredentialStatus()).llm).toMatchObject({
        configured: true,
        source: 'dsh-deepseek',
      })
      expect(secrets.published).toEqual([])
    } finally {
      await controller.dispose()
      for (const dispose of disposers) dispose()
    }
  })

  it('resolves the OneDev CLI token from the profile patch for the matching remote origin', async () => {
    const root = tempDir()
    const profile = tempDir()
    writeFileSync(
      join(profile, 'cordis.patch.yml'),
      '- id: dsh-studio-onedev-cli\n  config:\n    serverUrl: https://onedev.example.test/\n',
      'utf8',
    )
    const { ctx, disposers, credentials } = fakeContext({ profileContext: { dir: profile } })
    credentials.records.set('dsh-studio-onedev-cli/access-token', {
      kind: 'api-key',
      key: 'tod-token',
    })
    const controller = new HindsightHostController(ctx, {
      dataDir: root,
      gatewayPort: 0,
      hindsightPort: 46_126,
      autoStartRuntime: false,
    })
    await controller.prepare()
    try {
      const raw = controller as unknown as {
        resolveGitCredential(url?: string): Promise<{ value?: string }>
      }
      expect(
        (await raw.resolveGitCredential('https://onedev.example.test/org/memory.git')).value,
      ).toBe('tod-token')
      expect(
        (await raw.resolveGitCredential('https://unmatched.example.test/org/memory.git')).value,
      ).toBeUndefined()
    } finally {
      await controller.dispose()
      for (const dispose of disposers) dispose()
    }
  })

  it('re-reads OneDev credentials and fails closed for readiness and verify after an unreadable transition', async () => {
    const root = tempDir()
    const profile = tempDir()
    const origin = 'https://127.0.0.1:43111'
    const missingGh = join(profile, 'missing-gh.exe').replaceAll('\\', '\\\\')
    writeFileSync(
      join(profile, 'cordis.patch.yml'),
      `- id: dsh-studio-github-cli\n  config:\n    executable: "${missingGh}"\n- id: dsh-studio-onedev-cli\n  config:\n    serverUrl: "${origin}/"\n`,
      'utf8',
    )
    const { ctx, disposers, credentials } = fakeContext({ profileContext: { dir: profile } })
    credentials.records.set('dsh-studio-onedev-cli/access-token', {
      kind: 'api-key',
      key: 'tod-token',
    })
    const controller = new HindsightHostController(ctx, {
      dataDir: root,
      gatewayPort: 0,
      hindsightPort: 46_130,
      autoStartRuntime: false,
    })
    await controller.prepare()
    try {
      const remoteUrl = `${origin}/remote.git`
      const remoteSettings = {
        ...VALID_SETTINGS,
        remote: { url: remoteUrl, branch: 'main' },
      }
      const raw = controller as unknown as {
        resolveGitCredential(url?: string): Promise<{ value?: string; unreadable?: boolean }>
        probeLocalGitAccess(settings?: typeof VALID_SETTINGS): Promise<{ configured: boolean }>
      }
      expect((await raw.resolveGitCredential(remoteUrl)).value).toBe('tod-token')
      expect((await raw.resolveGitCredential(remoteUrl)).value).toBe('tod-token')
      credentials.unreadable.add('record:dsh-studio-onedev-cli/access-token')
      gitRunState.calls = 0
      expect(await raw.resolveGitCredential(remoteUrl)).toMatchObject({ unreadable: true })
      expect(gitRunState.calls).toBe(0)
      expect((await raw.probeLocalGitAccess(remoteSettings)).configured).toBe(false)
      expect(gitRunState.calls).toBe(0)
      gitRunState.calls = 0
      expect(
        await controller.workflow.verifyRepository({ url: remoteUrl, branch: 'main' }),
      ).toMatchObject({ ok: false })
      expect(gitRunState.calls).toBe(0)
    } finally {
      await controller.dispose()
      for (const dispose of disposers) dispose()
    }
  })

  it('activates the verified current runtime during emergency ownership without consulting the catalog', async () => {
    const root = tempDir()
    const cluster = fakeCluster({ settings: VALID_SETTINGS })
    cluster.state.owners = {
      'memory-writer': { ownerNodeId: 'pc-1', generation: 1, mode: 'emergency' },
    }
    const { ctx, disposers } = fakeContext({ remoteAgentsCluster: cluster.service })
    const controller = new HindsightHostController(ctx, {
      dataDir: root,
      gatewayPort: 0,
      hindsightPort: 46_119,
      autoStartRuntime: false,
    })
    await controller.prepare()
    try {
      const calls: string[] = []
      const raw = controller as unknown as {
        runtimeManager?: unknown
        ensureRuntimeDirectory(
          mode: 'standalone' | 'cluster',
          settings?: typeof VALID_SETTINGS,
        ): Promise<string>
      }
      raw.runtimeManager = {
        currentGeneration: () => 'a',
        stageCandidate: async () => {
          calls.push('stage')
          throw new Error('catalog must not be read during emergency')
        },
        verifyGeneration: async (id: string) => {
          calls.push(`verify:${id}`)
          return { id, directory: join(root, 'runtime', 'runtimes', id), manifest: {} }
        },
        activateGeneration: async (id: string) => {
          calls.push(`activate:${id}`)
          return {
            generation: { id, directory: join(root, 'runtime', 'runtimes', id), manifest: {} },
            previousGeneration: 'a',
          }
        },
      }
      const directory = await raw.ensureRuntimeDirectory('cluster', VALID_SETTINGS)
      expect(directory.endsWith(join('runtimes', 'a'))).toBe(true)
      expect(calls).toEqual(['verify:a', 'activate:a'])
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
        lastActivatedOwnerKey?: string
        gatewayOwnership(): unknown
        runtimeEnvironment(): Promise<Record<string, string | undefined>>
        resolveGitCredential(): Promise<{ value?: string }>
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
      raw.lastActivatedOwnerKey = 'pc-1:2'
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
      expect((await raw.resolveGitCredential()).value).toBe('sentinel-delivered-git')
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

  it('marks the memory-writer capability durable-ready only after a verified mirror sync or activation', async () => {
    const root = tempDir()
    const cluster = fakeCluster({ settings: VALID_SETTINGS })
    cluster.state.owners = {
      'memory-writer': { ownerNodeId: 'pc-2', generation: 1, mode: 'normal' },
    }
    const { ctx, disposers } = fakeContext({ remoteAgentsCluster: cluster.service })
    const controller = new HindsightHostController(ctx, {
      dataDir: root,
      gatewayPort: 0,
      hindsightPort: 46_120,
      autoStartRuntime: false,
    })
    await controller.prepare()
    try {
      const raw = controller as unknown as {
        clusterDeps(settings: unknown): Promise<unknown>
        syncLifecycle(): Promise<void>
      }
      let manifest: unknown
      raw.clusterDeps = async () => ({
        mirror: {
          sync: async () => ({ manifest }),
        },
        publisher: {},
        webhookApi: {},
      })
      await raw.syncLifecycle()
      expect(cluster.state.durableReady['memory-writer']).toBe(false)
      manifest = {
        snapshot: { generationId: 'generation-1', createdAt: new Date().toISOString() },
        banks: [],
      }
      await raw.syncLifecycle()
      expect(cluster.state.durableReady['memory-writer']).toBe(true)
      let releaseSync!: () => void
      let holdSync = true
      const mirror = {
        sync: async () => {
          if (holdSync) {
            await new Promise<void>((resolvePromise) => {
              releaseSync = resolvePromise
            })
          }
          return { manifest }
        },
      }
      raw.clusterDeps = async () => ({ mirror, publisher: {}, webhookApi: {} })
      const slowSync = raw.syncLifecycle()
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 10))
      expect(cluster.state.durableReady['memory-writer']).toBe(true)
      holdSync = false
      releaseSync()
      await slowSync
      expect(cluster.state.durableReady['memory-writer']).toBe(true)
      raw.clusterDeps = async () => ({
        mirror: {
          sync: async () => ({ manifest }),
        },
        publisher: {},
        webhookApi: {},
      })
      manifest = undefined
      await raw.syncLifecycle()
      expect(cluster.state.durableReady['memory-writer']).toBe(false)
      await controller.dispose()
      expect(cluster.state.durableReady['memory-writer']).toBe(false)
    } finally {
      await controller.dispose()
      for (const dispose of disposers) dispose()
    }
  })

  it('keeps one backup schedule across lifecycle ticks and fires each period', async () => {
    const root = tempDir()
    const cluster = fakeCluster()
    const { ctx, disposers } = fakeContext({ remoteAgentsCluster: cluster.service })
    const controller = new HindsightHostController(ctx, {
      dataDir: root,
      gatewayPort: 0,
      hindsightPort: 46_116,
      autoStartRuntime: false,
    })
    await controller.prepare()
    vi.useFakeTimers()
    try {
      const raw = controller as unknown as {
        startBackupTimer(settings: typeof VALID_SETTINGS): void
        runBackup(): Promise<unknown>
        backupTimer?: ReturnType<typeof setInterval>
      }
      const runBackup = vi.fn(async () => ({ ok: true }))
      raw.runBackup = runBackup
      for (let index = 0; index < 10; index += 1) raw.startBackupTimer(VALID_SETTINGS)
      const timer = raw.backupTimer
      expect(timer).toBeDefined()
      await vi.advanceTimersByTimeAsync(15 * 60_000)
      expect(runBackup).toHaveBeenCalledTimes(1)
      expect(raw.backupTimer).toBe(timer)
      await vi.advanceTimersByTimeAsync(15 * 60_000)
      expect(runBackup).toHaveBeenCalledTimes(2)
    } finally {
      await controller.dispose()
      for (const dispose of disposers) dispose()
    }
  })

  it('serializes scheduled backup with runtime transitions and dispose', async () => {
    const root = tempDir()
    const cluster = fakeCluster({ settings: VALID_SETTINGS })
    cluster.state.owners = {
      'memory-writer': { ownerNodeId: 'pc-1', generation: 1, mode: 'normal' },
    }
    const { ctx, disposers } = fakeContext({ remoteAgentsCluster: cluster.service })
    const controller = new HindsightHostController(ctx, {
      dataDir: root,
      gatewayPort: 0,
      hindsightPort: 46_125,
      backupIntervalMs: 1000,
      autoStartRuntime: false,
    })
    await controller.prepare()
    vi.useFakeTimers()
    try {
      const raw = controller as unknown as {
        startBackupTimer(settings: typeof VALID_SETTINGS): void
        runBackup(): Promise<unknown>
        syncLifecycle(): Promise<void>
        activateClusterIfPossible(): Promise<unknown>
        activationAdapter?: unknown
        backupTimer?: unknown
        runtimeReady: boolean
        gatewayAdmitted: boolean
      }
      let releaseBackup!: () => void
      let backupStarted!: () => void
      const started = new Promise<void>((resolvePromise) => {
        backupStarted = resolvePromise
      })
      const release = new Promise<void>((resolvePromise) => {
        releaseBackup = resolvePromise
      })
      let backups = 0
      raw.runBackup = async () => {
        backups += 1
        backupStarted()
        await release
        return { ok: true, remoteDurable: true }
      }
      const activate = vi.fn(async () => ({ status: 'ready' }))
      raw.activateClusterIfPossible = activate
      raw.startBackupTimer(VALID_SETTINGS)
      await vi.advanceTimersByTimeAsync(1000)
      await started
      cluster.setSettings({
        ...VALID_SETTINGS,
        llm: { provider: 'deepseek', model: 'pending-change' },
      })
      const lifecycle = raw.syncLifecycle()
      let disposeFinished = false
      const disposing = controller.dispose().then(() => {
        disposeFinished = true
      })
      await Promise.resolve()
      expect(disposeFinished).toBe(false)
      releaseBackup()
      await Promise.all([lifecycle, disposing])
      expect(backups).toBe(1)
      expect(activate).not.toHaveBeenCalled()
      expect(disposeFinished).toBe(true)
      expect(raw.activationAdapter).toBeUndefined()
      expect(raw.backupTimer).toBeUndefined()
      expect(raw.runtimeReady).toBe(false)
      expect(raw.gatewayAdmitted).toBe(false)
    } finally {
      vi.useRealTimers()
      await controller.dispose()
      for (const dispose of disposers) dispose()
    }
  })

  it('selects and backs up a new runtime candidate, refuses failed activation, and rolls back after standalone start failure', async () => {
    const root = tempDir()
    const calls: string[] = []
    let failActivation = false
    let stagedEnv: NodeJS.ProcessEnv | undefined
    const fakeManager = {
      currentGeneration: () => 'a',
      stageCandidate: async (_requested?: unknown, options?: { env?: NodeJS.ProcessEnv }) => {
        calls.push('stage')
        stagedEnv = options?.env
        return { id: 'b', directory: join(root, 'runtime', 'runtimes', 'b'), manifest: {} }
      },
      verifyGeneration: async (id: string) => {
        calls.push(`verify:${id}`)
        return { id, directory: join(root, 'runtime', 'runtimes', id), manifest: {} }
      },
      activateGeneration: async (
        id: string,
        options: { dataDir: string; mayMigrateSchema?: boolean },
      ) => {
        calls.push(`activate:${id}:${String(options.mayMigrateSchema)}`)
        if (failActivation) throw new RuntimeError('checksum-mismatch', 'candidate checksum')
        return {
          generation: { id, directory: join(root, 'runtime', 'runtimes', id), manifest: {} },
          previousGeneration: 'a',
          backup: {
            schemaVersion: 1,
            backupId: 'backup-1',
            runtimeGeneration: 'a',
            dataDir: options.dataDir,
            createdAt: '2026-12-30T10:00:00.000Z',
            dataChecksum: 'synthetic',
          },
        }
      },
      rollback: async (backupId?: string) => {
        calls.push(`rollback:${backupId}`)
        return { backup: {}, generation: 'a' }
      },
    }
    const { ctx, disposers, credentials } = fakeContext()
    credentials.env.set('HINDSIGHT_API_LLM_API_KEY', 'sentinel-runtime-llm')
    const controller = new HindsightHostController(ctx, {
      dataDir: root,
      gatewayPort: 0,
      hindsightPort: 46_117,
      autoStartRuntime: false,
    })
    await controller.prepare()
    try {
      const raw = controller as unknown as {
        runtimeManager?: RuntimeManager
        ensureRuntimeDirectory(mode: 'standalone' | 'cluster'): Promise<string>
        startStandaloneRuntime(): Promise<void>
        supervisor?: unknown
        runtimeReady: boolean
        lastRuntimeBackupId?: string
      }
      raw.runtimeManager = fakeManager as unknown as RuntimeManager
      const directory = await raw.ensureRuntimeDirectory('standalone')
      expect(directory.endsWith(join('runtimes', 'b'))).toBe(true)
      expect(stagedEnv).toMatchObject({ HINDSIGHT_API_LLM_API_KEY: 'sentinel-runtime-llm' })
      expect(calls).toEqual(['stage', 'activate:b:true'])
      expect(raw.lastRuntimeBackupId).toBe('backup-1')

      failActivation = true
      calls.length = 0
      await expect(raw.ensureRuntimeDirectory('standalone')).rejects.toMatchObject({
        code: 'checksum-mismatch',
      })
      calls.length = 0
      await raw.startStandaloneRuntime()
      expect(calls).not.toContain('rollback:backup-1')
      expect(raw.supervisor).toBeUndefined()
      expect(raw.runtimeReady).toBe(false)

      failActivation = false
      calls.length = 0
      const blocker = createServer((_request, response) => response.end('busy'))
      await new Promise<void>((resolvePromise) => blocker.listen(0, '127.0.0.1', resolvePromise))
      const address = blocker.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      try {
        const occupying = new HindsightHostController(ctx, {
          dataDir: root,
          gatewayPort: 0,
          hindsightPort: port,
          autoStartRuntime: false,
        })
        await occupying.prepare()
        const occupyingRaw = occupying as unknown as typeof raw
        occupyingRaw.runtimeManager = fakeManager as unknown as RuntimeManager
        try {
          await occupyingRaw.startStandaloneRuntime()
          expect(calls).toContain('rollback:backup-1')
          expect(occupyingRaw.supervisor).toBeUndefined()
          expect(occupyingRaw.runtimeReady).toBe(false)
          expect(occupyingRaw.lastRuntimeBackupId).toBeUndefined()
        } finally {
          await occupying.dispose()
        }
      } finally {
        await new Promise<void>((resolvePromise) => blocker.close(() => resolvePromise()))
      }
    } finally {
      await controller.dispose()
      for (const dispose of disposers) dispose()
    }
  })

  it('admits only the activated owner generation and accepts delivered mesh credentials', async () => {
    const root = tempDir()
    const cluster = fakeCluster({ settings: VALID_SETTINGS })
    cluster.state.owners = {
      'memory-writer': { ownerNodeId: 'pc-1', generation: 7, mode: 'normal' },
    }
    const { ctx, disposers, credentials } = fakeContext({
      remoteAgentsCluster: cluster.service,
    })
    const controller = new HindsightHostController(ctx, {
      dataDir: root,
      gatewayPort: 0,
      hindsightPort: 46_118,
      autoStartRuntime: false,
    })
    await controller.prepare()
    try {
      const raw = controller as unknown as {
        gatewayAdmitted: boolean
        lastActivatedOwnerKey?: string
        activationResult?: unknown
        activationAdapter?: { close(): Promise<void> }
        ensureRuntimeDirectory(mode: 'standalone' | 'cluster'): Promise<string>
        gatewayOwnership(): unknown
        activationReadiness(): Promise<{
          llm: boolean
          git: boolean
          repository: boolean
          runtime: boolean
        }>
        activateClusterIfPossible(force?: boolean): Promise<{ status: string; code?: string }>
      }
      raw.gatewayAdmitted = true
      raw.lastActivatedOwnerKey = 'pc-1:6'
      expect(raw.gatewayOwnership()).toBeNull()
      raw.lastActivatedOwnerKey = 'pc-1:7'
      expect(raw.gatewayOwnership()).toEqual({
        writerNodeId: 'pc-1',
        generation: 7,
        localIsWriter: true,
      })

      credentials.records.set(secretCredentialKey('hindsight-memory/llm-api-key'), {
        kind: 'api-key',
        key: 'sentinel-delivered-llm',
      })
      credentials.records.set(secretCredentialKey('hindsight-memory/git-access-token'), {
        kind: 'api-key',
        key: 'sentinel-delivered-git',
      })
      expect(await raw.activationReadiness()).toEqual({
        llm: true,
        git: true,
        repository: true,
        runtime: true,
      })

      const close = vi.fn(async () => undefined)
      raw.activationAdapter = { close }
      raw.activationResult = { status: 'ready' }
      raw.lastActivatedOwnerKey = 'pc-1:6'
      raw.gatewayAdmitted = true
      raw.ensureRuntimeDirectory = async () => {
        throw new RuntimeError('checksum-mismatch', 'fresh generation failed verification')
      }
      const result = await raw.activateClusterIfPossible()
      expect(result).toMatchObject({ status: 'blocked', code: 'runtime-unavailable' })
      expect(close).toHaveBeenCalledTimes(1)
      expect(raw.lastActivatedOwnerKey).toBeUndefined()
      expect(raw.gatewayAdmitted).toBe(false)
      expect(raw.gatewayOwnership()).toBeNull()
    } finally {
      await controller.dispose()
      for (const dispose of disposers) dispose()
    }
  })

  it('reports a healthy remote follower ready and preserves the restored generation timestamp', async () => {
    const root = tempDir()
    const cluster = fakeCluster({ settings: VALID_SETTINGS })
    cluster.state.owners = {
      'memory-writer': { ownerNodeId: 'pc-2', generation: 4, mode: 'normal' },
    }
    const secrets = new FakeSecrets()
    secrets.addDescriptor('hindsight-memory/llm-api-key', true)
    secrets.addDescriptor('hindsight-memory/git-access-token', true)
    const { ctx, disposers, credentials } = fakeContext({
      remoteAgentsCluster: cluster.service,
      remoteAgentsSecrets: secrets,
    })
    credentials.records.set(secretCredentialKey('hindsight-memory/llm-api-key'), {
      kind: 'api-key',
      key: 'sentinel-delivered-llm',
    })
    credentials.records.set(secretCredentialKey('hindsight-memory/git-access-token'), {
      kind: 'api-key',
      key: 'sentinel-delivered-git',
    })
    const controller = new HindsightHostController(ctx, {
      dataDir: root,
      gatewayPort: 0,
      hindsightPort: 46_119,
      autoStartRuntime: false,
    })
    await controller.prepare()
    try {
      const raw = controller as unknown as {
        noteActivatedManifest(manifest: unknown): void
        lastPublished?: { completedAt: string }
      }
      const createdAt = '2020-01-02T03:04:05.000Z'
      raw.noteActivatedManifest({
        snapshot: { generationId: 'old-generation', createdAt },
      })
      expect(raw.lastPublished?.completedAt).toBe(createdAt)
      for (const mode of ['unavailable', 'mismatch', 'throw'] as const) {
        cluster.state.writerReadiness = mode
        const negative = await controller.workflow.getStatus()
        expect(negative.ready).toBe(false)
        expect(negative.state).not.toBe('ready')
      }
      cluster.state.writerReadiness = 'ready'
      const status = await controller.workflow.getStatus()
      expect(status).toMatchObject({
        policy: 'cluster',
        state: 'ready',
        ready: true,
        health: 'healthy',
        writer: { nodeId: 'pc-2', generation: 4 },
        lastCompleteRemoteGeneration: {
          generationId: 'old-generation',
          completedAt: createdAt,
        },
      })
      expect(status.lastCompleteRemoteGeneration?.ageMs).toBeGreaterThan(60_000)
    } finally {
      await controller.dispose()
      for (const dispose of disposers) dispose()
    }
  })

  it('applies replicated settings changes, keeps serving on non-runtime changes, and restores the previous runtime on failed reconfiguration', async () => {
    const root = tempDir()
    const cluster = fakeCluster({ settings: VALID_SETTINGS })
    cluster.state.owners = {
      'memory-writer': { ownerNodeId: 'pc-1', generation: 1, mode: 'normal' },
    }
    const { ctx, disposers } = fakeContext({ remoteAgentsCluster: cluster.service })
    const controller = new HindsightHostController(ctx, {
      dataDir: root,
      gatewayPort: 0,
      hindsightPort: 46_120,
      autoStartRuntime: false,
    })
    await controller.prepare()
    const settingsKey = (settings: typeof VALID_SETTINGS) =>
      JSON.stringify({
        remote: settings.remote,
        llm: settings.llm,
        enabled: settings.enabled,
      })
    try {
      type Raw = {
        runtimeReady: boolean
        gatewayAdmitted: boolean
        activationResult?: { status: string }
        lastActivatedOwnerKey?: string
        activationSettings?: typeof VALID_SETTINGS
        activationSettingsKey?: string
        lastAppliedSettingsKey?: string
        fallbackSettings?: typeof VALID_SETTINGS
        activationAdapter?: { close(): Promise<void> }
        backupTimer?: ReturnType<typeof setInterval>
        syncLifecycle(): Promise<void>
        gatewayOwnership(): unknown
        activateClusterIfPossible(
          force?: boolean,
          settingsOverride?: typeof VALID_SETTINGS,
        ): Promise<{ status: string }>
        runBackup(settingsOverride?: typeof VALID_SETTINGS): Promise<{
          ok: boolean
          message?: string
          remoteDurable?: boolean
        }>
        runtimeEnvironment(
          settingsOverride?: typeof VALID_SETTINGS,
        ): Promise<Record<string, string | undefined>>
        clusterDeps(
          settings: typeof VALID_SETTINGS,
          expectedOwner?: { nodeId: string; generation: number },
        ): Promise<unknown>
      }
      const raw = controller as unknown as Raw
      const close = vi.fn(async () => undefined)
      raw.activationAdapter = { close }
      raw.activationResult = { status: 'ready' }
      raw.lastActivatedOwnerKey = 'pc-1:1'
      raw.activationSettings = VALID_SETTINGS
      raw.activationSettingsKey = settingsKey(VALID_SETTINGS)
      raw.lastAppliedSettingsKey = settingsKey(VALID_SETTINGS)
      raw.runtimeReady = true
      raw.gatewayAdmitted = true
      const finalBackups: Array<typeof VALID_SETTINGS> = []
      raw.runBackup = async (settingsOverride?: typeof VALID_SETTINGS) => {
        finalBackups.push(settingsOverride ?? VALID_SETTINGS)
        return { ok: true, remoteDurable: true }
      }

      cluster.setSettings({
        ...VALID_SETTINGS,
        backup: { scheduleMinutes: 60 },
      })
      await raw.syncLifecycle()
      expect(close).not.toHaveBeenCalled()
      expect(raw.activationResult?.status).toBe('ready')
      expect(raw.gatewayOwnership()).toEqual({
        writerNodeId: 'pc-1',
        generation: 1,
        localIsWriter: true,
      })

      const activated: string[] = []
      let desired = VALID_SETTINGS
      raw.activateClusterIfPossible = async (
        _force?: boolean,
        settingsOverride?: typeof VALID_SETTINGS,
      ) => {
        const settings = settingsOverride ?? desired
        activated.push(settings.llm.model)
        if (settingsOverride === undefined) {
          raw.activationResult = { status: 'blocked' }
          raw.runtimeReady = false
          raw.gatewayAdmitted = false
          return { status: 'blocked' }
        }
        raw.activationResult = { status: 'ready' }
        raw.activationSettings = settings
        raw.activationSettingsKey = settingsKey(settings)
        raw.lastActivatedOwnerKey = 'pc-1:1'
        raw.runtimeReady = true
        raw.gatewayAdmitted = true
        return { status: 'ready' }
      }
      const changed = {
        ...VALID_SETTINGS,
        llm: { provider: 'deepseek', model: 'reconfigured-model' },
      }
      desired = changed
      cluster.setSettings(changed)
      await raw.syncLifecycle()
      expect(close).toHaveBeenCalledTimes(1)
      expect(finalBackups).toEqual([VALID_SETTINGS])
      expect(activated).toEqual(['reconfigured-model', 'deepseek-chat'])
      expect(raw.activationResult?.status).toBe('ready')
      expect(raw.activationSettings).toEqual(VALID_SETTINGS)
      expect(raw.activationSettingsKey).toBe(settingsKey(VALID_SETTINGS))
      expect(raw.lastAppliedSettingsKey).toBe(settingsKey(changed))
      expect(raw.gatewayOwnership()).toEqual({
        writerNodeId: 'pc-1',
        generation: 1,
        localIsWriter: true,
      })
      const environment = await raw.runtimeEnvironment()
      expect(environment.HINDSIGHT_API_LLM_MODEL).toBe('deepseek-chat')
      let backupRemoteUrl: string | null | undefined
      raw.clusterDeps = async (settings: typeof VALID_SETTINGS) => {
        backupRemoteUrl = settings.remote.url
        return undefined
      }
      raw.runBackup = (
        Object.getPrototypeOf(controller) as {
          runBackup(settingsOverride?: typeof VALID_SETTINGS): Promise<{
            ok: boolean
            message?: string
            remoteDurable?: boolean
          }>
        }
      ).runBackup.bind(controller)
      expect(await raw.runBackup()).toMatchObject({ ok: false })
      expect(backupRemoteUrl).toBe(VALID_SETTINGS.remote.url)

      raw.clusterDeps = async () => undefined
      raw.runBackup = async () => ({ ok: false, message: 'final backup failed' })
      const third = {
        ...VALID_SETTINGS,
        llm: { provider: 'deepseek', model: 'third-model' },
      }
      desired = third
      cluster.setSettings(third)
      await raw.syncLifecycle()
      expect(close).toHaveBeenCalledTimes(1)
      expect(raw.activationResult?.status).toBe('ready')
      expect(raw.activationSettings).toEqual(VALID_SETTINGS)
      expect(raw.lastAppliedSettingsKey).toBe(settingsKey(third))
      expect(raw.gatewayOwnership()).toEqual({
        writerNodeId: 'pc-1',
        generation: 1,
        localIsWriter: true,
      })
    } finally {
      await controller.dispose()
      for (const dispose of disposers) dispose()
    }
  })

  it('runs fallback activation through the real Host adapter with the previous settings context', async () => {
    const root = tempDir()
    const cluster = fakeCluster({ settings: VALID_SETTINGS })
    cluster.state.owners = {
      'memory-writer': { ownerNodeId: 'pc-1', generation: 1, mode: 'normal' },
    }
    const { ctx, disposers, credentials } = fakeContext({
      remoteAgentsCluster: cluster.service,
    })
    const controller = new HindsightHostController(ctx, {
      dataDir: root,
      gatewayPort: 0,
      hindsightPort: 46_122,
      autoStartRuntime: false,
    })
    await controller.prepare()
    credentials.records.set(secretCredentialKey('hindsight-memory/llm-api-key'), {
      kind: 'api-key',
      key: 'sentinel-llm',
    })
    credentials.records.set(secretCredentialKey('hindsight-memory/git-access-token'), {
      kind: 'api-key',
      key: 'sentinel-git',
    })
    const mutationEvents: string[] = []
    let holdMutation = false
    let releaseMutation: (() => void) | undefined
    const historyServer = createServer((request, response) => {
      request.resume()
      const url = new URL(request.url ?? '/', 'http://127.0.0.1')
      if (request.method === 'POST' && url.pathname.endsWith('/memories')) {
        if (holdMutation) {
          mutationEvents.push('mutation-start')
          holdMutation = false
          releaseMutation = () => {
            mutationEvents.push('mutation-finish')
            response.writeHead(200, { 'content-type': 'application/json' })
            response.end('{"ok":true}')
          }
          return
        }
        mutationEvents.push('mutation-pass')
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end('{"ok":true}')
        return
      }
      response.writeHead(404, { 'content-type': 'application/json' })
      response.end('{}')
    })
    await new Promise<void>((resolvePromise) =>
      historyServer.listen(46_122, '127.0.0.1', resolvePromise),
    )
    const encoder = new TextEncoder()
    const sidecar = new WebhookDeliverySidecar({
      async readRecord() {
        return undefined
      },
      async modifyRecord(_key, mutate) {
        return await mutate(undefined)
      },
    })
    const buildFor = async (document: string) => {
      const archive = new Map<string, Uint8Array>([
        [
          'manifest.json',
          encoder.encode(
            JSON.stringify({
              schema_version: 1,
              source_bank_id: 'bank-1',
              exported_at: '2026-12-30T10:00:00Z',
              archive_type: 'bank',
              document_count: 1,
              fact_count: 0,
              observation_count: 0,
              mental_model_count: 0,
              knowledge_page_count: 0,
              directive_count: 0,
              webhook_count: 0,
              attachment_count: 0,
              operation_count: 0,
              includes_history: true,
              scope: { data: true, bank_config: true, history: true },
            }),
          ),
        ],
        [
          'documents/000000.json',
          encoder.encode(JSON.stringify({ id: 'doc-1', original_text: document })),
        ],
        ['banks.json', encoder.encode(JSON.stringify([{ bank_id: 'bank-1' }]))],
        ['history/audit_log.json', encoder.encode('[]')],
        ['history/llm_requests.json', encoder.encode('[]')],
        ['data/async_operations.json', encoder.encode('[]')],
      ])
      const sanitized = await sanitizeTransferBackup({
        entries: archive,
        bankId: 'bank-1',
        clusterId: 'home',
        sidecar,
      })
      return buildGeneration({
        banks: [{ bankId: 'bank-1', sanitized }],
        writerNodeId: 'pc-1',
        writerGeneration: 1,
      })
    }
    let built = await buildFor('initial memory')
    const mirror = {
      get commit() {
        return 'remote-commit'
      },
      async sync() {
        return { updated: true, commit: 'remote-commit', manifest: built.manifest }
      },
      async readCurrent() {
        return {
          commit: 'remote-commit',
          files: built.files,
          manifest: built.manifest,
        }
      },
    }
    const publisher = {
      async listPendingGenerations() {
        return []
      },
      async publishStaged() {
        return { status: 'unchanged', attempts: 1 }
      },
      async retryPending() {
        return []
      },
    }
    const prototype = HostHindsightActivationRuntime.prototype as unknown as Record<string, unknown>
    const original = {
      startClosed: prototype.startClosed,
      importBank: prototype.importBank,
      finishRestore: prototype.finishRestore,
      verifyComposition: prototype.verifyComposition,
      openGateway: prototype.openGateway,
      enableExportPush: prototype.enableExportPush,
      close: prototype.close,
    }
    const activatedModels: Array<string | undefined> = []
    const importedDocuments: string[] = []
    const events: string[] = []
    let failNewModel = false
    prototype.startClosed = async function (this: {
      options?: { env?: Record<string, string | undefined> }
    }) {
      const model = this.options?.env?.HINDSIGHT_API_LLM_MODEL
      activatedModels.push(model)
      events.push(`start:${model}`)
      if (failNewModel && model === 'reconfigured-model') {
        throw new Error('new model runtime could not start')
      }
    }
    prototype.importBank = async (input: { archive: Uint8Array }) => {
      const entries = unpackArchive(input.archive)
      const documents = entries.get('documents/000000.json')
      if (documents !== undefined) {
        const parsed = JSON.parse(new TextDecoder().decode(documents)) as { original_text: string }
        importedDocuments.push(parsed.original_text)
        events.push(`import:${parsed.original_text}`)
      }
    }
    prototype.finishRestore = async () => {}
    prototype.verifyComposition = async () => ({ ok: true })
    prototype.openGateway = async function (this: {
      options?: { onGatewayOpened?: () => void }
    }) {
      this.options?.onGatewayOpened?.()
    }
    prototype.enableExportPush = async () => {}
    prototype.close = async function (this: { options?: { onGatewayClosed?: () => void } }) {
      events.push('close')
      this.options?.onGatewayClosed?.()
    }
    try {
      const raw = controller as unknown as {
        runtimeReady: boolean
        gatewayAdmitted: boolean
        activationResult?: { status: string; code?: string }
        lastActivatedOwnerKey?: string
        activationSettings?: typeof VALID_SETTINGS
        activationSettingsKey?: string
        lastAppliedSettingsKey?: string
        fallbackSettings?: typeof VALID_SETTINGS
        activationAdapter?: unknown
        ensureRuntimeDirectory(mode: 'standalone' | 'cluster'): Promise<string>
        activateClusterIfPossible(
          force?: boolean,
          settingsOverride?: typeof VALID_SETTINGS,
        ): Promise<{ status: string; code?: string }>
        handleSettingsChanged(settings: typeof VALID_SETTINGS): Promise<void>
        syncLifecycle(): Promise<void>
        runtimeEnvironment(
          settingsOverride?: typeof VALID_SETTINGS,
        ): Promise<Record<string, string | undefined>>
        clusterDeps(
          settings: typeof VALID_SETTINGS,
          expectedOwner?: { nodeId: string; generation: number },
        ): Promise<unknown>
        gatewayOwnership(): unknown
        runBackup(settingsOverride?: typeof VALID_SETTINGS): Promise<{
          ok: boolean
          remoteDurable?: boolean
        }>
      }
      const remoteCalls: Array<string | null> = []
      raw.ensureRuntimeDirectory = async () => join(root, 'runtime', 'runtimes', 'fake')
      raw.clusterDeps = async (settings: typeof VALID_SETTINGS) => {
        remoteCalls.push(settings.remote.url)
        return { mirror, publisher, webhookApi: {} } as never
      }
      const finalBackups: Array<string | null> = []
      raw.runBackup = async (settingsOverride?: typeof VALID_SETTINGS) => {
        finalBackups.push((settingsOverride ?? VALID_SETTINGS).remote.url)
        events.push('final-backup')
        mutationEvents.push('final-backup')
        const rejected = await fetch(`${controller.gatewayUrl}/v1/default/banks/bank-1/memories`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{}',
        })
        mutationEvents.push(`blocked:${rejected.status}`)
        expect(rejected.status).toBe(503)
        expect(await rejected.json()).toMatchObject({
          ok: false,
          error: { code: 'memory-reconfiguring' },
        })
        built = await buildFor('retained after last backup')
        return { ok: true, remoteDurable: true }
      }
      const initial = await raw.activateClusterIfPossible()
      expect(initial.status, JSON.stringify(initial)).toBe('ready')
      expect(activatedModels).toEqual(['deepseek-chat'])
      expect(importedDocuments).toEqual(['initial memory'])
      expect(raw.activationSettings).toEqual(VALID_SETTINGS)
      expect(raw.gatewayOwnership()).toMatchObject({ writerNodeId: 'pc-1', generation: 1 })

      failNewModel = true
      const changed = {
        ...VALID_SETTINGS,
        llm: { provider: 'deepseek', model: 'reconfigured-model' },
      }
      holdMutation = true
      const pendingWrite = fetch(`${controller.gatewayUrl}/v1/default/banks/bank-1/memories`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      })
      await vi.waitFor(() => expect(mutationEvents).toContain('mutation-start'))
      cluster.setSettings(changed)
      remoteCalls.length = 0
      const lifecycle = raw.syncLifecycle()
      await vi.waitFor(() => expect(releaseMutation).toBeDefined())
      expect(mutationEvents).not.toContain('final-backup')
      releaseMutation?.()
      const pendingResponse = await pendingWrite
      expect(pendingResponse.status).toBe(200)
      await lifecycle
      expect(mutationEvents).toEqual([
        'mutation-start',
        'mutation-finish',
        'final-backup',
        'blocked:503',
      ])
      expect(finalBackups).toEqual([VALID_SETTINGS.remote.url])
      expect(importedDocuments.at(-1)).toBe('retained after last backup')
      expect(events.indexOf('final-backup')).toBeLessThan(events.indexOf('close'))
      expect(activatedModels).toEqual(['deepseek-chat', 'reconfigured-model', 'deepseek-chat'])
      expect(remoteCalls).toEqual([changed.remote.url, VALID_SETTINGS.remote.url])
      expect(raw.activationResult?.status).toBe('ready')
      expect(raw.activationSettings).toEqual(VALID_SETTINGS)
      expect(raw.lastAppliedSettingsKey).toBe(
        JSON.stringify({
          remote: changed.remote,
          llm: changed.llm,
          enabled: changed.enabled,
        }),
      )
      expect(raw.gatewayOwnership()).toMatchObject({ writerNodeId: 'pc-1', generation: 1 })
      expect((await raw.runtimeEnvironment()).HINDSIGHT_API_LLM_MODEL).toBe('deepseek-chat')
      expect(raw.runtimeReady).toBe(true)
      expect(raw.gatewayAdmitted).toBe(true)
      const resumedWrite = await fetch(
        `${controller.gatewayUrl}/v1/default/banks/bank-1/memories`,
        { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' },
      )
      expect(resumedWrite.status).toBe(200)

      raw.runBackup = async () => ({ ok: false, message: 'final backup failed' })
      const disabled = { ...VALID_SETTINGS, enabled: false }
      cluster.setSettings(disabled)
      await raw.syncLifecycle()
      await raw.syncLifecycle()
      expect(raw.activationResult?.status).toBe('ready')
      expect(raw.activationSettings).toEqual(VALID_SETTINGS)
      expect(raw.lastActivatedOwnerKey).toBe('pc-1:1')
      expect(raw.runtimeReady).toBe(true)
      expect(raw.gatewayAdmitted).toBe(true)
      expect(raw.gatewayOwnership()).toMatchObject({ writerNodeId: 'pc-1', generation: 1 })
      const stillServing = await fetch(
        `${controller.gatewayUrl}/v1/default/banks/bank-1/memories`,
        { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' },
      )
      expect(stillServing.status).toBe(200)
      ;(
        controller as unknown as { config: { autoStartRuntime?: boolean } }
      ).config.autoStartRuntime = true
      let releaseBackup!: () => void
      let backupStarted!: () => void
      const started = new Promise<void>((resolvePromise) => {
        backupStarted = resolvePromise
      })
      const release = new Promise<void>((resolvePromise) => {
        releaseBackup = resolvePromise
      })
      let concurrentBackups = 0
      raw.runBackup = async () => {
        concurrentBackups += 1
        if (concurrentBackups === 1) {
          backupStarted()
          await release
        }
        return { ok: true, remoteDurable: true }
      }
      const concurrent = {
        ...VALID_SETTINGS,
        llm: { provider: 'deepseek', model: 'concurrent-model' },
      }
      cluster.setSettings(concurrent)
      const firstTransition = raw.handleSettingsChanged(concurrent)
      await started
      const concurrentLifecycle = raw.syncLifecycle()
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 20))
      expect(concurrentBackups).toBe(1)
      const blockedDuringFirstBackup = await fetch(
        `${controller.gatewayUrl}/v1/default/banks/bank-1/memories`,
        { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' },
      )
      expect(blockedDuringFirstBackup.status).toBe(503)
      releaseBackup()
      await Promise.all([firstTransition, concurrentLifecycle])
      expect(concurrentBackups).toBe(1)
      expect(raw.activationSettings).toEqual(concurrent)
      const resumedAfterTransitions = await fetch(
        `${controller.gatewayUrl}/v1/default/banks/bank-1/memories`,
        { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' },
      )
      expect(resumedAfterTransitions.status).toBe(200)

      raw.runBackup = async () => {
        throw new Error('askpass preparation failed')
      }
      const throwing = {
        ...VALID_SETTINGS,
        llm: { provider: 'deepseek', model: 'throw-model' },
      }
      cluster.setSettings(throwing)
      await raw.syncLifecycle()
      expect(raw.activationResult?.status).toBe('ready')
      expect(raw.activationSettings).toEqual(concurrent)
      const writeAfterThrow = await fetch(
        `${controller.gatewayUrl}/v1/default/banks/bank-1/memories`,
        { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' },
      )
      expect(writeAfterThrow.status).toBe(200)

      let releaseDisposeBackup!: () => void
      let disposeBackupStarted!: () => void
      const disposeStarted = new Promise<void>((resolvePromise) => {
        disposeBackupStarted = resolvePromise
      })
      const disposeRelease = new Promise<void>((resolvePromise) => {
        releaseDisposeBackup = resolvePromise
      })
      let disposeBackups = 0
      raw.runBackup = async () => {
        disposeBackups += 1
        disposeBackupStarted()
        await disposeRelease
        return { ok: true, remoteDurable: true }
      }
      const finalSettings = {
        ...VALID_SETTINGS,
        llm: { provider: 'deepseek', model: 'dispose-model' },
      }
      cluster.setSettings(finalSettings)
      const activatedBeforeDispose = activatedModels.length
      const activeTransition = raw.syncLifecycle()
      await disposeStarted
      const queuedTransition = raw.syncLifecycle()
      const disposing = controller.dispose()
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 10))
      releaseDisposeBackup()
      await Promise.all([activeTransition, queuedTransition, disposing])
      expect(disposeBackups).toBe(1)
      expect(activatedModels.length).toBe(activatedBeforeDispose)
      expect((raw as unknown as { activationAdapter?: unknown }).activationAdapter).toBeUndefined()
      expect((raw as unknown as { backupTimer?: unknown }).backupTimer).toBeUndefined()
      expect(raw.runtimeReady).toBe(false)
      expect(raw.gatewayAdmitted).toBe(false)
    } finally {
      Object.assign(prototype, original)
      await controller.dispose()
      historyServer.closeAllConnections?.()
      await new Promise<void>((resolvePromise) => historyServer.close(() => resolvePromise()))
      for (const dispose of disposers) dispose()
    }
  })

  it('closes stale runtime on demotion and activates a new generation despite deferred settings', async () => {
    const root = tempDir()
    const cluster = fakeCluster({ settings: VALID_SETTINGS })
    cluster.state.owners = {
      'memory-writer': { ownerNodeId: 'pc-1', generation: 1, mode: 'normal' },
    }
    const { ctx, disposers } = fakeContext({ remoteAgentsCluster: cluster.service })
    const controller = new HindsightHostController(ctx, {
      dataDir: root,
      gatewayPort: 0,
      hindsightPort: 46_123,
      autoStartRuntime: false,
    })
    await controller.prepare()
    const settingsKey = (settings: typeof VALID_SETTINGS) =>
      JSON.stringify({
        remote: settings.remote,
        llm: settings.llm,
        enabled: settings.enabled,
      })
    try {
      const close = vi.fn(async () => undefined)
      const raw = controller as unknown as {
        runtimeReady: boolean
        gatewayAdmitted: boolean
        activationResult?: { status: string }
        lastActivatedOwnerKey?: string
        activationSettings?: typeof VALID_SETTINGS
        activationSettingsKey?: string
        lastAppliedSettingsKey?: string
        activationAdapter?: { close(): Promise<void> }
        runBackup(): Promise<{ ok: boolean }>
        syncLifecycle(): Promise<void>
        clusterDeps(): Promise<unknown>
        activateClusterIfPossible(): Promise<{ status: string }>
      }
      raw.activationAdapter = { close }
      raw.activationResult = { status: 'ready' }
      raw.lastActivatedOwnerKey = 'pc-1:1'
      raw.activationSettings = VALID_SETTINGS
      raw.activationSettingsKey = settingsKey(VALID_SETTINGS)
      raw.lastAppliedSettingsKey = settingsKey(VALID_SETTINGS)
      raw.runtimeReady = true
      raw.gatewayAdmitted = true
      raw.runBackup = async () => ({ ok: false, message: 'final backup failed' })
      const changed = {
        ...VALID_SETTINGS,
        llm: { provider: 'deepseek', model: 'pending-model' },
      }
      cluster.setSettings(changed)
      await raw.syncLifecycle()
      await raw.syncLifecycle()
      expect(close).not.toHaveBeenCalled()
      expect(raw.activationResult?.status).toBe('ready')
      expect(raw.activationSettings).toEqual(VALID_SETTINGS)
      expect(raw.lastActivatedOwnerKey).toBe('pc-1:1')

      raw.clusterDeps = async () => ({
        mirror: { sync: async () => ({ updated: true, commit: null }) },
        publisher: {},
        webhookApi: {},
      })
      cluster.state.owners = {
        'memory-writer': { ownerNodeId: 'pc-2', generation: 2, mode: 'normal' },
      }
      await raw.syncLifecycle()
      expect(close).toHaveBeenCalledTimes(1)
      expect(raw.activationResult).toBeUndefined()
      expect(raw.runtimeReady).toBe(false)
      expect(raw.gatewayAdmitted).toBe(false)
      expect(raw.lastActivatedOwnerKey).toBeUndefined()

      cluster.state.owners = {
        'memory-writer': { ownerNodeId: 'pc-1', generation: 3, mode: 'normal' },
      }
      let activations = 0
      raw.activateClusterIfPossible = async () => {
        activations += 1
        raw.activationResult = { status: 'ready' }
        raw.runtimeReady = true
        raw.gatewayAdmitted = true
        raw.lastActivatedOwnerKey = 'pc-1:3'
        raw.activationSettings = changed
        raw.activationSettingsKey = settingsKey(changed)
        return { status: 'ready' }
      }
      await raw.syncLifecycle()
      expect(activations).toBe(1)
      expect(raw.activationResult?.status).toBe('ready')
      expect(raw.lastActivatedOwnerKey).toBe('pc-1:3')
      expect(raw.activationSettings).toEqual(changed)
    } finally {
      await controller.dispose()
      for (const dispose of disposers) dispose()
    }
  })

  it('serializes manual recovery and initialization with dispose and queued lifecycle ticks', async () => {
    for (const kind of ['restore', 'initialize'] as const) {
      const root = tempDir()
      const cluster = fakeCluster({ settings: VALID_SETTINGS })
      cluster.state.owners = {
        'memory-writer': { ownerNodeId: 'pc-1', generation: 1, mode: 'normal' },
      }
      const { ctx, disposers } = fakeContext({ remoteAgentsCluster: cluster.service })
      const controller = new HindsightHostController(ctx, {
        dataDir: root,
        gatewayPort: 0,
        hindsightPort: 46_124,
        autoStartRuntime: false,
      })
      await controller.prepare()
      try {
        let releaseDeps!: () => void
        let depsStarted!: () => void
        const started = new Promise<void>((resolvePromise) => {
          depsStarted = resolvePromise
        })
        const release = new Promise<void>((resolvePromise) => {
          releaseDeps = resolvePromise
        })
        const raw = controller as unknown as {
          clusterDeps(): Promise<unknown>
          syncLifecycle(): Promise<void>
          initializeMemoryLocked(
            settings: typeof VALID_SETTINGS,
            expectedRevision: number,
            proof: unknown,
          ): Promise<{ status: string; reason?: string }>
          statusSource(): { retryRestore(): Promise<{ ok: boolean; message?: string }> }
          runtimeReady: boolean
          gatewayAdmitted: boolean
          activationAdapter?: unknown
          backupTimer?: unknown
        }
        raw.clusterDeps = async () => {
          depsStarted()
          await release
          return undefined
        }
        const active =
          kind === 'restore'
            ? raw.statusSource().retryRestore()
            : raw.initializeMemoryLocked(VALID_SETTINGS, 0, undefined)
        await started
        const queuedManual =
          kind === 'restore'
            ? raw.statusSource().retryRestore()
            : raw.initializeMemoryLocked(VALID_SETTINGS, 0, undefined)
        const queuedLifecycle = raw.syncLifecycle()
        let disposeFinished = false
        const disposing = controller.dispose().then(() => {
          disposeFinished = true
        })
        await new Promise((resolvePromise) => setTimeout(resolvePromise, 10))
        expect(disposeFinished).toBe(false)
        releaseDeps()
        await Promise.all([active, queuedManual, queuedLifecycle, disposing])
        const queuedResult = await queuedManual
        if (kind === 'restore') {
          expect(queuedResult).toMatchObject({ ok: false, message: 'Host is stopping.' })
        } else {
          expect(queuedResult).toMatchObject({
            status: 'blocked',
            reason: 'Host is stopping.',
          })
        }
        expect(raw.activationAdapter).toBeUndefined()
        expect(raw.backupTimer).toBeUndefined()
        expect(raw.runtimeReady).toBe(false)
        expect(raw.gatewayAdmitted).toBe(false)
      } finally {
        await controller.dispose()
        for (const dispose of disposers) dispose()
      }
    }
  })

  it('keeps the bootstrap activation service for late webhook delivery without restarting memory', async () => {
    const root = tempDir()
    const cluster = fakeCluster({ settings: VALID_SETTINGS })
    cluster.state.owners = {
      'memory-writer': { ownerNodeId: 'pc-1', generation: 1, mode: 'normal' },
    }
    const { ctx, disposers, credentials } = fakeContext({
      remoteAgentsCluster: cluster.service,
    })
    const controller = new HindsightHostController(ctx, {
      dataDir: root,
      gatewayPort: 0,
      hindsightPort: 46_126,
      autoStartRuntime: false,
    })
    await controller.prepare()
    credentials.records.set(secretCredentialKey('hindsight-memory/llm-api-key'), {
      kind: 'api-key',
      key: 'sentinel-llm',
    })
    credentials.records.set(secretCredentialKey('hindsight-memory/git-access-token'), {
      kind: 'api-key',
      key: 'sentinel-git',
    })
    const encoder = new TextEncoder()
    const sidecarRecords = new Map<string, unknown>()
    const buildSidecar = new WebhookDeliverySidecar({
      async readRecord(key) {
        return sidecarRecords.get(key) as never
      },
      async modifyRecord(key, mutate) {
        const next = await mutate(sidecarRecords.get(key) as never)
        if (next === undefined) sidecarRecords.delete(key)
        else sidecarRecords.set(key, JSON.parse(JSON.stringify(next)) as unknown)
        return next
      },
    })
    const webhookRow = {
      id: 'wh-1',
      bank_id: 'bank-1',
      url: 'https://hooks.example.test/hook?token=sentinel-webhook-query',
      secret: 'sentinel-webhook-signing',
      event_types: ['retain.completed'],
      enabled: true,
      http_config: {
        method: 'POST',
        timeout_seconds: 30,
        headers: { Authorization: 'Bearer sentinel-webhook-auth' },
        params: {},
      },
      created_at: '2026-12-30T09:00:00Z',
      updated_at: '2026-12-30T09:05:00Z',
    }
    const archive = new Map<string, Uint8Array>([
      [
        'manifest.json',
        encoder.encode(
          JSON.stringify({
            schema_version: 1,
            source_bank_id: 'bank-1',
            exported_at: '2026-12-30T10:00:00Z',
            archive_type: 'bank',
            document_count: 1,
            fact_count: 0,
            observation_count: 0,
            mental_model_count: 0,
            knowledge_page_count: 0,
            directive_count: 0,
            webhook_count: 1,
            attachment_count: 0,
            operation_count: 0,
            includes_history: true,
            scope: { data: true, bank_config: true, history: true },
          }),
        ),
      ],
      [
        'documents/000000.json',
        encoder.encode(JSON.stringify({ id: 'doc-1', original_text: 'memory' })),
      ],
      ['webhooks.json', encoder.encode(JSON.stringify([webhookRow]))],
      ['banks.json', encoder.encode(JSON.stringify([{ bank_id: 'bank-1' }]))],
      ['history/audit_log.json', encoder.encode('[]')],
      ['history/llm_requests.json', encoder.encode('[]')],
      ['data/async_operations.json', encoder.encode('[]')],
    ])
    const sanitized = await sanitizeTransferBackup({
      entries: archive,
      bankId: 'bank-1',
      clusterId: 'home',
      sidecar: buildSidecar,
    })
    const built = buildGeneration({
      banks: [{ bankId: 'bank-1', sanitized }],
      writerNodeId: 'pc-1',
      writerGeneration: 1,
    })
    const webhookMeta = built.manifest.banks[0]?.webhooks[0]
    if (webhookMeta === undefined) throw new Error('missing webhook metadata')
    const createdWebhooks: string[] = []
    const webhookApi = {
      async createWebhook(bankId: string, _input: unknown) {
        createdWebhooks.push(bankId)
        return { id: 'api-wh-1' }
      },
      async updateWebhook() {
        return { id: 'api-wh-1' }
      },
    }
    const mirror = {
      async sync() {
        return { updated: true, commit: 'remote-commit', manifest: built.manifest }
      },
      async readCurrent() {
        return { commit: 'remote-commit', files: built.files, manifest: built.manifest }
      },
    }
    const publisher = {
      async listPendingGenerations() {
        return []
      },
      async publishStaged() {
        return { status: 'unchanged', attempts: 1 }
      },
    }
    const prototype = HostHindsightActivationRuntime.prototype as unknown as Record<string, unknown>
    const original = {
      startClosed: prototype.startClosed,
      importBank: prototype.importBank,
      finishRestore: prototype.finishRestore,
      verifyComposition: prototype.verifyComposition,
      openGateway: prototype.openGateway,
      enableExportPush: prototype.enableExportPush,
      close: prototype.close,
    }
    let importedBanks = 0
    prototype.startClosed = async () => {}
    prototype.importBank = async () => {
      importedBanks += 1
    }
    prototype.finishRestore = async () => {}
    prototype.verifyComposition = async () => ({ ok: true })
    prototype.openGateway = async function (this: {
      options?: { onGatewayOpened?: () => void }
    }) {
      this.options?.onGatewayOpened?.()
    }
    prototype.enableExportPush = async () => {}
    prototype.close = async function (this: { options?: { onGatewayClosed?: () => void } }) {
      this.options?.onGatewayClosed?.()
    }
    try {
      const raw = controller as unknown as {
        ensureRuntimeDirectory(): Promise<string>
        clusterDeps(settings: typeof VALID_SETTINGS): Promise<unknown>
        initializeCluster(
          settings: typeof VALID_SETTINGS,
          expectedRevision: number,
          proof: unknown,
        ): Promise<{ status: string; restored?: boolean }>
        activationServiceLast?: { rehydrateWebhooks(): Promise<Array<{ status: string }>> }
        sidecar: {
          update(
            mutate: (current: {
              version: 1
              deliveries: Record<string, unknown>
              redactionRegistry: string[]
            }) => unknown,
          ): Promise<unknown>
        }
      }
      raw.ensureRuntimeDirectory = async () => join(root, 'runtime', 'runtimes', 'fake')
      raw.clusterDeps = async () => ({ mirror, publisher, webhookApi }) as never
      const stale = { rehydrateWebhooks: async () => [] }
      raw.activationServiceLast = stale
      const result = await raw.initializeCluster(VALID_SETTINGS, 0, undefined)
      expect(result.status, JSON.stringify(result)).toBe('ready')
      expect(result.restored).toBe(true)
      expect(raw.activationServiceLast).toBeDefined()
      expect(raw.activationServiceLast).not.toBe(stale)
      await raw.sidecar.update((current) => ({
        version: 1,
        deliveries: {
          ...current.deliveries,
          [webhookMeta.deliveryRef]: {
            deliveryRef: webhookMeta.deliveryRef,
            clusterId: 'home',
            bankId: 'bank-1',
            webhookId: webhookMeta.id,
            url: webhookRow.url,
            secret: webhookRow.secret,
            httpConfig: webhookRow.http_config,
          },
        },
        redactionRegistry: current.redactionRegistry,
      }))
      const diagnostics = await raw.activationServiceLast?.rehydrateWebhooks()
      expect(diagnostics).toEqual([expect.objectContaining({ status: 'attached' })])
      expect(createdWebhooks).toEqual(['bank-1'])
      expect(importedBanks).toBe(1)
    } finally {
      Object.assign(prototype, original)
      await controller.dispose()
      for (const dispose of disposers) dispose()
    }
  })

  it('allows the first-run wizard with a verified Git helper and no stored token', async () => {
    const root = tempDir()
    const repoRoot = tempDir()
    execFileSync('git', ['init', '--bare', join(repoRoot, 'remote.git')], { stdio: 'ignore' })
    const uri = `file:///${join(repoRoot, 'remote.git').replaceAll('\\', '/')}`
    const configPath = join(repoRoot, 'gitconfig')
    writeFileSync(
      configPath,
      `[url "${uri}"]\n\tinsteadOf = https://github.com/acme/hindsight-memory.git\n`,
      'utf8',
    )
    const previousGlobal = process.env.GIT_CONFIG_GLOBAL
    const previousNoSystem = process.env.GIT_CONFIG_NOSYSTEM
    process.env.GIT_CONFIG_GLOBAL = configPath
    process.env.GIT_CONFIG_NOSYSTEM = '1'
    const cluster = fakeCluster()
    cluster.state.owners = {
      'memory-writer': { ownerNodeId: 'pc-1', generation: 1, mode: 'normal' },
    }
    const broker = new FakeOwnerBroker()
    const secrets = new FakeSecrets()
    const { ctx, disposers } = fakeContext({
      remoteAgentsCluster: cluster.service,
      remoteAgentsSecrets: secrets,
      remoteAgentsOwnerApprovals: broker as unknown as HindsightOwnerApprovalPort,
    })
    const controller = new HindsightHostController(ctx, {
      dataDir: root,
      gatewayPort: 0,
      hindsightPort: 46_128,
      autoStartRuntime: false,
    })
    await controller.prepare()
    const store = createHindsightSettingsStore(createWorkflowClientApi(controller.workflow), {
      pollIntervalMs: 0,
      openPage: () => ({ opened: true }),
    })
    try {
      await store.refresh()
      expect(store.getSnapshot().status?.state).toBe('first-run')
      store.openWizard('setup')
      store.editDraft('repository', 'https://github.com/acme/hindsight-memory.git')
      store.editDraft('branch', 'cluster-memory')
      expect(await store.nextWizardStep()).toBe(true)
      expect(store.getSnapshot().step).toBe('credentials')
      expect(store.getSnapshot().credentials?.git).toMatchObject({
        configured: true,
        source: 'local-helper',
      })
      expect(store.getSnapshot().credentials?.llm.configured).toBe(false)
      store.beginCredentialEdit('llm')
      store.setCredentialValue('sentinel-llm')
      await store.submitCredential()
      const owner = store.getSnapshot().owner
      if (owner === undefined) throw new Error('missing credential owner')
      broker.approve(owner.requestId)
      await store.refreshOwner()
      expect(store.getSnapshot().owner).toBeUndefined()
      expect(store.getSnapshot().notice?.text).toContain('credential was saved')
      expect(store.getSnapshot().credentials?.git).toMatchObject({
        configured: true,
        source: 'local-helper',
      })
      expect(store.getSnapshot().credentials?.llm).toMatchObject({ configured: true })
      await store.closeCredentialDialog()
      expect(await store.nextWizardStep()).toBe(true)
      expect(store.getSnapshot().step).toBe('summary')
    } finally {
      store.stop()
      await controller.dispose()
      for (const dispose of disposers) dispose()
      if (previousGlobal === undefined) delete process.env.GIT_CONFIG_GLOBAL
      else process.env.GIT_CONFIG_GLOBAL = previousGlobal
      if (previousNoSystem === undefined) delete process.env.GIT_CONFIG_NOSYSTEM
      else process.env.GIT_CONFIG_NOSYSTEM = previousNoSystem
    }
  })

  it('reports local Git helper access without a stored token and rejects a new node without access', async () => {
    const root = tempDir()
    const repoRoot = tempDir()
    execFileSync('git', ['init', '--bare', join(repoRoot, 'remote.git')], { stdio: 'ignore' })
    const uri = `file:///${join(repoRoot, 'remote.git').replaceAll('\\', '/')}`
    const configPath = join(repoRoot, 'gitconfig')
    writeFileSync(
      configPath,
      `[url "${uri}"]\n\tinsteadOf = https://github.com/acme/hindsight-memory.git\n`,
      'utf8',
    )
    const previousGlobal = process.env.GIT_CONFIG_GLOBAL
    const previousNoSystem = process.env.GIT_CONFIG_NOSYSTEM
    process.env.GIT_CONFIG_GLOBAL = configPath
    process.env.GIT_CONFIG_NOSYSTEM = '1'
    const setupController = async (settings: typeof VALID_SETTINGS, nodeRoot: string) => {
      const cluster = fakeCluster({ settings })
      cluster.state.owners = {
        'memory-writer': { ownerNodeId: 'pc-1', generation: 1, mode: 'normal' },
      }
      const secrets = new FakeSecrets()
      secrets.addDescriptor('hindsight-memory/llm-api-key', true)
      const { ctx, disposers, credentials } = fakeContext({
        remoteAgentsCluster: cluster.service,
        remoteAgentsSecrets: secrets,
      })
      const controller = new HindsightHostController(ctx, {
        dataDir: nodeRoot,
        gatewayPort: 0,
        hindsightPort: 46_127,
        autoStartRuntime: false,
      })
      await controller.prepare()
      credentials.records.set(secretCredentialKey('hindsight-memory/llm-api-key'), {
        kind: 'api-key',
        key: 'sentinel-llm',
      })
      return { controller, disposers }
    }
    try {
      const local = await setupController(VALID_SETTINGS, root)
      try {
        const raw = local.controller as unknown as {
          activationReadiness(settings: typeof VALID_SETTINGS): Promise<{
            llm: boolean
            git: boolean
            repository: boolean
            runtime: boolean
          }>
        }
        expect(await raw.activationReadiness(VALID_SETTINGS)).toEqual({
          llm: true,
          git: true,
          repository: true,
          runtime: true,
        })
        const status = await local.controller.workflow.getCredentialStatus()
        expect(status.git).toMatchObject({ configured: true, source: 'local-helper' })
      } finally {
        await local.controller.dispose()
        for (const dispose of local.disposers) dispose()
      }

      const missing = await setupController(
        {
          ...VALID_SETTINGS,
          remote: { url: 'https://127.0.0.1:1/memory.git', branch: 'main' },
        },
        tempDir(),
      )
      try {
        const raw = missing.controller as unknown as {
          activationReadiness(settings: typeof VALID_SETTINGS): Promise<{
            llm: boolean
            git: boolean
            repository: boolean
            runtime: boolean
          }>
        }
        expect(
          await raw.activationReadiness({
            ...VALID_SETTINGS,
            remote: { url: 'https://127.0.0.1:1/memory.git', branch: 'main' },
          }),
        ).toMatchObject({ llm: true, git: false })
        const status = await missing.controller.workflow.getCredentialStatus()
        expect(status.git).toMatchObject({ configured: false })
      } finally {
        await missing.controller.dispose()
        for (const dispose of missing.disposers) dispose()
      }
    } finally {
      if (previousGlobal === undefined) delete process.env.GIT_CONFIG_GLOBAL
      else process.env.GIT_CONFIG_GLOBAL = previousGlobal
      if (previousNoSystem === undefined) delete process.env.GIT_CONFIG_NOSYSTEM
      else process.env.GIT_CONFIG_NOSYSTEM = previousNoSystem
    }
  })

  it('verifies a private repository with the stored Git token when no helper is available', async () => {
    const root = tempDir()
    const repoRoot = tempDir()
    const bareRepo = join(repoRoot, 'remote.git')
    execFileSync('git', ['init', '--bare', bareRepo], { stdio: 'ignore' })
    const advertisement = execFileSync(
      'git',
      ['upload-pack', '--stateless-rpc', '--advertise-refs', bareRepo],
      { encoding: 'buffer' },
    )
    let authorized = 0
    const server = createServer((request, response) => {
      request.resume()
      const header = request.headers.authorization
      const expected = `Basic ${Buffer.from('x-access-token:sentinel-verify-token').toString('base64')}`
      if (header !== expected) {
        response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="test"' })
        response.end()
        return
      }
      authorized += 1
      if (request.url?.includes('/info/refs')) {
        response.writeHead(200, {
          'content-type': 'application/x-git-upload-pack-advertisement',
        })
        response.end(
          Buffer.concat([Buffer.from('001e# service=git-upload-pack\n0000'), advertisement]),
        )
        return
      }
      response.writeHead(404)
      response.end()
    })
    await new Promise<void>((resolvePromise) => server.listen(0, '127.0.0.1', resolvePromise))
    const address = server.address()
    const port = typeof address === 'object' && address !== null ? address.port : 0
    const remoteUrl = `https://127.0.0.1:${port}/remote.git`
    const configPath = join(repoRoot, 'gitconfig')
    writeFileSync(
      configPath,
      `[url "http://127.0.0.1:${port}/remote.git"]\n\tinsteadOf = ${remoteUrl}\n`,
      'utf8',
    )
    const previousGlobal = process.env.GIT_CONFIG_GLOBAL
    const previousNoSystem = process.env.GIT_CONFIG_NOSYSTEM
    process.env.GIT_CONFIG_GLOBAL = configPath
    process.env.GIT_CONFIG_NOSYSTEM = '1'
    const cluster = fakeCluster({
      settings: { ...VALID_SETTINGS, remote: { url: remoteUrl, branch: 'main' } },
    })
    cluster.state.owners = {
      'memory-writer': { ownerNodeId: 'pc-1', generation: 1, mode: 'normal' },
    }
    const { ctx, disposers, credentials } = fakeContext({
      remoteAgentsCluster: cluster.service,
    })
    const controller = new HindsightHostController(ctx, {
      dataDir: root,
      gatewayPort: 0,
      hindsightPort: 46_129,
      autoStartRuntime: false,
    })
    await controller.prepare()
    try {
      const raw = controller as unknown as {
        probeLocalGitAccess(
          settings?: typeof VALID_SETTINGS,
          refresh?: boolean,
        ): Promise<{ configured: boolean }>
      }
      const remoteSettings = {
        ...VALID_SETTINGS,
        remote: { url: remoteUrl, branch: 'main' },
      }
      credentials.records.set('dsh-studio-hindsight/git-access-token', {
        kind: 'api-key',
        key: 'sentinel-verify-token',
      })
      expect((await raw.probeLocalGitAccess(remoteSettings)).configured).toBe(true)
      credentials.unreadable.add('record:dsh-studio-hindsight/git-access-token')
      expect((await raw.probeLocalGitAccess(remoteSettings)).configured).toBe(false)
      credentials.unreadable.delete('record:dsh-studio-hindsight/git-access-token')
      expect(
        await controller.workflow.verifyRepository({ url: remoteUrl, branch: 'main' }),
      ).toEqual({ ok: true })
      expect(authorized).toBeGreaterThan(0)
      credentials.records.delete('dsh-studio-hindsight/git-access-token')
      expect(
        await controller.workflow.verifyRepository({ url: remoteUrl, branch: 'main' }),
      ).toMatchObject({ ok: false })
    } finally {
      if (previousGlobal === undefined) delete process.env.GIT_CONFIG_GLOBAL
      else process.env.GIT_CONFIG_GLOBAL = previousGlobal
      if (previousNoSystem === undefined) delete process.env.GIT_CONFIG_NOSYSTEM
      else process.env.GIT_CONFIG_NOSYSTEM = previousNoSystem
      await controller.dispose()
      for (const dispose of disposers) dispose()
      server.closeAllConnections?.()
      await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()))
    }
  })

  it('fences ownership checks and backup publication by the captured writer generation', async () => {
    const root = tempDir()
    const cluster = fakeCluster({ settings: VALID_SETTINGS })
    cluster.state.owners = {
      'memory-writer': { ownerNodeId: 'pc-1', generation: 5, mode: 'normal' },
    }
    const { ctx, disposers } = fakeContext({ remoteAgentsCluster: cluster.service })
    const controller = new HindsightHostController(ctx, {
      dataDir: root,
      gatewayPort: 0,
      hindsightPort: 46_121,
      autoStartRuntime: false,
    })
    await controller.prepare()
    try {
      const raw = controller as unknown as {
        ownershipCheck(expected?: { nodeId: string; generation: number }): void
        runBackup(): Promise<{ ok: boolean; message?: string }>
        runtimeReady: boolean
        gatewayAdmitted: boolean
        lastActivatedOwnerKey?: string
        activationSettings?: typeof VALID_SETTINGS
        activationResult?: { status: string }
        statusSource(): { checkRemote(): Promise<{ ok: boolean; message?: string }> }
        clusterDeps(
          settings: typeof VALID_SETTINGS,
          expectedOwner?: { nodeId: string; generation: number },
        ): Promise<unknown>
      }
      expect(() => raw.ownershipCheck({ nodeId: 'pc-1', generation: 5 })).not.toThrow()
      const deps = (await raw.clusterDeps(VALID_SETTINGS, {
        nodeId: 'pc-1',
        generation: 5,
      })) as {
        publisher: { options?: { assertWriter?: () => void } }
      }
      expect(() => deps.publisher.options?.assertWriter?.()).not.toThrow()
      cluster.state.owners = {
        'memory-writer': { ownerNodeId: 'pc-1', generation: 6, mode: 'normal' },
      }
      expect(() => raw.ownershipCheck({ nodeId: 'pc-1', generation: 5 })).toThrow(
        'ownership generation changed',
      )
      expect(() => deps.publisher.options?.assertWriter?.()).toThrow('ownership generation changed')
      expect(() => raw.ownershipCheck({ nodeId: 'pc-1', generation: 6 })).not.toThrow()
      raw.runtimeReady = true
      raw.gatewayAdmitted = true
      raw.lastActivatedOwnerKey = 'pc-1:5'
      raw.activationSettings = VALID_SETTINGS
      raw.activationResult = { status: 'ready' }
      let depsCalled = false
      raw.clusterDeps = async () => {
        depsCalled = true
        return undefined
      }
      expect(await raw.runBackup()).toMatchObject({ ok: false })
      expect(depsCalled).toBe(false)
      raw.lastActivatedOwnerKey = 'pc-1:6'
      expect(await raw.runBackup()).toMatchObject({ ok: false })
      expect(depsCalled).toBe(true)
      const retryPending = vi.fn(async () => [])
      raw.clusterDeps = async (_settings, expectedOwner) => ({
        mirror: { sync: async () => ({ updated: false, commit: null }) },
        publisher: {
          retryPending,
          options: { assertWriter: () => raw.ownershipCheck(expectedOwner) },
        },
        webhookApi: {},
      })
      raw.activationResult = { status: 'ready' }
      raw.lastActivatedOwnerKey = 'pc-1:5'
      expect(await raw.statusSource().checkRemote()).toMatchObject({ ok: false })
      expect(retryPending).not.toHaveBeenCalled()
      raw.lastActivatedOwnerKey = 'pc-1:6'
      expect(await raw.statusSource().checkRemote()).toMatchObject({ ok: true })
      expect(retryPending).toHaveBeenCalledTimes(1)
    } finally {
      await controller.dispose()
      for (const dispose of disposers) dispose()
    }
  })
})
