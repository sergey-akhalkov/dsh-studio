import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_HINDSIGHT_SETTINGS,
  type HindsightClusterSettingsPort,
  HindsightSettingsError,
  HindsightSettingsStore,
  type HindsightSettingsV1,
  isValidHindsightBranch,
  isValidHindsightRemoteUrl,
  parseHindsightRemoteUrl,
  SettingsConflictError,
  validateHindsightSettings,
} from '../lib/index.js'

const tempDirs: string[] = []

afterEach(() => {
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function tempDir(): string {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-hindsight-settings-'))
  tempDirs.push(directory)
  return directory
}

function validSettings(overrides: Partial<HindsightSettingsV1> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    enabled: true,
    remote: { url: 'https://github.com/acme/hindsight-memory.git', branch: 'cluster-memory' },
    backup: { scheduleMinutes: 15 },
    llm: { provider: 'deepseek', model: 'deepseek-chat' },
    failover: { absenceTimeoutMs: 120_000 },
    outage: { escalationThresholdMs: 3_600_000 },
    ...overrides,
  }
}

class MemoryCluster implements HindsightClusterSettingsPort {
  configured = true
  nodeId = 'pc-1'
  clusterId = 'home'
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
  writes: Array<Record<string, unknown>> = []

  status() {
    return { configured: this.configured, clusterId: this.clusterId, nodeId: this.nodeId }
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
    this.writes.push(input as unknown as Record<string, unknown>)
    this.entry = {
      namespace: input.namespace,
      schemaVersion: input.schemaVersion,
      value: input.value,
      revision: input.expectedRevision + 1,
      updatedAt: 2000,
      updatedBy:
        input.proof && (input.proof as { nodeId?: string }).nodeId
          ? (input.proof as { nodeId: string }).nodeId
          : 'pc-1',
      proofId: `proof-${this.writes.length}`,
    }
    return this.entry
  }
}

describe('Hindsight settings schema and storage', () => {
  it('exposes exact version 1 defaults and round-trips every accepted remote form and schedule', () => {
    expect(DEFAULT_HINDSIGHT_SETTINGS).toEqual({
      schemaVersion: 1,
      enabled: true,
      remote: { url: null, branch: null },
      backup: { scheduleMinutes: 5 },
      llm: { provider: 'deepseek', model: 'deepseek-chat' },
      failover: { absenceTimeoutMs: 300_000 },
      outage: { escalationThresholdMs: 10_800_000 },
    })
    expect(validateHindsightSettings(DEFAULT_HINDSIGHT_SETTINGS).ok).toBe(true)

    for (const url of [
      'https://github.com/acme/hindsight-memory.git',
      'https://git.example.test:8443/team/memory.git',
      'ssh://git@github.com/acme/hindsight-memory.git',
      'ssh://git@git.example.test:2222/team/memory.git',
      'git@github.com:acme/hindsight-memory.git',
    ]) {
      const result = validateHindsightSettings({
        ...validSettings(),
        remote: { url, branch: 'feature/cluster-memory' },
        backup: { scheduleMinutes: 60 },
      })
      expect(result).toMatchObject({ ok: true })
      if (result.ok) {
        expect(result.settings.remote.url).toBe(url)
        expect(result.settings.remote.branch).toBe('feature/cluster-memory')
        expect(result.settings.backup.scheduleMinutes).toBe(60)
      }
    }
    for (const schedule of [5, 15, 60]) {
      expect(
        validateHindsightSettings({ ...validSettings(), backup: { scheduleMinutes: schedule } }),
      ).toMatchObject({ ok: true })
    }
    for (const branch of ['main', 'cluster-memory', 'release/1.2', 'feature_x.y-z']) {
      expect(isValidHindsightBranch(branch)).toBe(true)
    }
    expect(isValidHindsightRemoteUrl('https://github.com/acme/memory.git')).toBe(true)
    expect(parseHindsightRemoteUrl('git@github.com:acme/memory.git')).toEqual({
      ok: true,
      value: 'git@github.com:acme/memory.git',
    })
  })

  it('rejects invalid remote URLs, branches, schedules, timeouts and unknown or secret-bearing fields', () => {
    const invalidUrls = [
      '',
      'http://github.com/acme/memory.git',
      'file:///' + ['C', ':', '/memory/repo.git'].join(''),
      ['C', ':', '\\', 'memory', '\\', 'repo'].join(''),
      '/srv/memory/repo',
      '../memory/repo.git',
      'https://user:password@github.com/acme/memory.git',
      'https://owner@github.com/acme/memory.git',
      'ssh://git:password@github.com/acme/memory.git',
      'ssh://bob@github.com/acme/memory.git',
      'https://github.com/acme/memory.git?token=synthetic-query-token',
      'https://github.com/acme/memory.git#fragment',
      'https://github.com/acme/memory.git ',
      'https://github.com/acme/memory.git\nnext',
      'git@github.com:',
      'git@github.com:/absolute/path',
      'https://github.com/',
    ]
    for (const url of invalidUrls) {
      const result = validateHindsightSettings({
        ...validSettings(),
        remote: { url, branch: 'main' },
      })
      expect(result.ok, url).toBe(false)
      if (!result.ok) expect(result.field).toBe('remote.url')
    }
    for (const branch of [
      '',
      ' ',
      '-main',
      'main.lock',
      'bad..branch',
      'bad branch',
      'a//b',
      'a~b',
      'a^b',
      'a:b',
      'a?b',
      'a*b',
      'a[b',
      'a\\b',
      '@',
      'feature/.hidden',
      'main/',
    ]) {
      expect(isValidHindsightBranch(branch), branch).toBe(false)
      expect(
        validateHindsightSettings({
          ...validSettings(),
          remote: { url: 'git@github.com:acme/memory.git', branch },
        }).ok,
        branch,
      ).toBe(false)
    }
    expect(
      validateHindsightSettings({ ...validSettings(), remote: { url: null, branch: 'main' } }),
    ).toMatchObject({ ok: false, field: 'remote' })
    expect(
      validateHindsightSettings({ ...validSettings(), backup: { scheduleMinutes: 30 } }),
    ).toMatchObject({
      ok: false,
      field: 'backup.scheduleMinutes',
    })
    for (const timeout of [0, -1, 1.5, '300']) {
      expect(
        validateHindsightSettings({ ...validSettings(), failover: { absenceTimeoutMs: timeout } })
          .ok,
      ).toBe(false)
      expect(
        validateHindsightSettings({
          ...validSettings(),
          outage: { escalationThresholdMs: timeout },
        }).ok,
      ).toBe(false)
    }
    expect(validateHindsightSettings({ ...validSettings(), enabled: 'yes' }).ok).toBe(false)
    expect(validateHindsightSettings({ ...validSettings(), schemaVersion: 2 }).ok).toBe(false)
    expect(validateHindsightSettings({ ...validSettings(), unknownField: true }).ok).toBe(false)
    expect(
      validateHindsightSettings({ ...validSettings(), llm: { provider: 'deepseek', model: '' } })
        .ok,
    ).toBe(false)
    expect(
      validateHindsightSettings({
        ...validSettings(),
        llm: { provider: 'deepseek', model: 'm', apiKey: 'secret' },
      }),
    ).toMatchObject({ ok: false, reason: expect.stringContaining('secret') })
    expect(
      validateHindsightSettings({
        ...validSettings(),
        remote: { url: 'https://github.com/acme/memory.git', branch: 'main', token: 'secret' },
      }),
    ).toMatchObject({ ok: false, reason: expect.stringContaining('secret') })
    // Machine-local shape fields copied into the replicated object are rejected as unknown fields.
    expect(
      validateHindsightSettings({
        ...validSettings(),
        runtimeRoot: ['C', ':', '/runtime'].join(''),
        clusterActivationDir: ['C', ':', '/cluster'].join(''),
        standaloneDir: ['C', ':', '/standalone'].join(''),
        mirrorPath: ['C', ':', '/mirror'].join(''),
        port: 43110,
      }).ok,
    ).toBe(false)
  })

  it('stores standalone settings locally without proof and preserves data across writes', () => {
    const directory = tempDir()
    const path = join(directory, 'settings.json')
    const store = new HindsightSettingsStore({ statePath: path })
    expect(store.get()).toMatchObject({
      policy: 'standalone',
      initialized: false,
      revision: 0,
      source: 'default',
      settings: DEFAULT_HINDSIGHT_SETTINGS,
    })
    const saved = store.saveStandalone({
      ...validSettings(),
      remote: { url: null, branch: null },
      backup: { scheduleMinutes: 5 },
    })
    expect(saved).toMatchObject({
      policy: 'standalone',
      revision: 1,
      initialized: true,
      source: 'standalone',
      settings: { remote: { url: null, branch: null }, backup: { scheduleMinutes: 5 } },
    })
    expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({
      schemaVersion: 1,
      revision: 1,
      settings: { schemaVersion: 1 },
    })
    expect(() => store.saveStandalone({ ...validSettings(), unknown: true })).toThrow(
      HindsightSettingsError,
    )
    expect(store.get().revision).toBe(1)
    const second = store.saveStandalone({ ...validSettings(), enabled: false })
    expect(second.revision).toBe(2)
    expect(second.settings.enabled).toBe(false)
  })

  it('requires owner authorization, detects stale revisions and advances cluster revisions', async () => {
    const directory = tempDir()
    const cluster = new MemoryCluster()
    const ownerCheck = vi.fn(() => true)
    const store = new HindsightSettingsStore({
      statePath: join(directory, 'local.json'),
      cluster,
      ownerCheck,
    })
    await expect(
      store.saveCluster({
        settings: validSettings(),
        expectedRevision: 0,
        proof: { proofId: 'proof-1' },
      }),
    ).resolves.toMatchObject({
      policy: 'cluster',
      revision: 1,
      initialized: true,
      source: 'cluster',
    })
    expect(ownerCheck).toHaveBeenCalledWith(
      expect.objectContaining({
        proof: { proofId: 'proof-1' },
        expectedRevision: 0,
        clusterId: 'home',
        nodeId: 'pc-1',
      }),
    )
    expect(cluster.writes).toHaveLength(1)
    expect(cluster.writes[0]).toMatchObject({
      namespace: 'hindsight-memory',
      schemaVersion: 1,
      expectedRevision: 0,
    })

    await expect(
      store.saveCluster({
        settings: { ...validSettings(), enabled: false },
        expectedRevision: 0,
        proof: { proofId: 'stale-proof' },
      }),
    ).rejects.toBeInstanceOf(SettingsConflictError)
    try {
      await store.saveCluster({
        settings: validSettings(),
        expectedRevision: 0,
        proof: { proofId: 'stale-proof' },
      })
    } catch (error) {
      expect((error as SettingsConflictError).latest).toMatchObject({ revision: 1 })
    }
    expect(cluster.writes).toHaveLength(1)

    const deniedCluster = new MemoryCluster()
    const denied = new HindsightSettingsStore({
      statePath: join(directory, 'denied.json'),
      cluster: deniedCluster,
      ownerCheck: () => false,
    })
    await expect(
      denied.saveCluster({
        settings: validSettings(),
        expectedRevision: 0,
        proof: { proofId: 'denied' },
      }),
    ).rejects.toMatchObject({ code: 'owner-proof-required' })
    expect(deniedCluster.writes).toHaveLength(0)
  })

  it('switches to cluster policy with no standalone fallback and refuses standalone writes once configured', async () => {
    const directory = tempDir()
    const path = join(directory, 'local.json')
    const cluster = new MemoryCluster()
    cluster.configured = false
    const store = new HindsightSettingsStore({
      statePath: path,
      cluster,
      ownerCheck: () => true,
    })
    const standalone = store.saveStandalone({
      ...validSettings(),
      remote: { url: null, branch: null },
      backup: { scheduleMinutes: 60 },
    })
    expect(standalone.policy).toBe('standalone')
    expect(store.get().settings.backup.scheduleMinutes).toBe(60)

    cluster.configured = true
    const clusterView = store.get()
    expect(clusterView).toMatchObject({
      policy: 'cluster',
      initialized: false,
      revision: 0,
      source: 'cluster',
      settings: DEFAULT_HINDSIGHT_SETTINGS,
    })
    expect(clusterView.settings.backup.scheduleMinutes).toBe(5)
    expect(() => store.saveStandalone({ ...validSettings(), enabled: false })).toThrow(
      expect.objectContaining({ code: 'cluster-policy-active' }),
    )
    // The preserved local standalone file is untouched and still readable on explicit standalone use.
    expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({
      revision: 1,
      settings: { backup: { scheduleMinutes: 60 } },
    })
    await store.saveCluster({
      settings: validSettings(),
      expectedRevision: 0,
      proof: { proofId: 'cluster-proof' },
    })
    expect(store.get()).toMatchObject({
      policy: 'cluster',
      revision: 1,
      initialized: true,
      source: 'cluster',
      settings: {
        remote: { url: 'https://github.com/acme/hindsight-memory.git', branch: 'cluster-memory' },
      },
    })
  })
})
