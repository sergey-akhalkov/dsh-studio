import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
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
      expect(officialState).toBeDefined()
    } finally {
      await controller.dispose()
      for (const dispose of disposers) dispose()
    }
  })
})
