import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  type BootstrapRuntime,
  buildGeneration,
  clearStandaloneStoreDetachment,
  detachStandaloneStore,
  type ExpectedComposition,
  type FollowerMirror,
  type GenerationBuild,
  type GenerationManifest,
  type GenerationPublisher,
  HindsightBootstrapService,
  HindsightSupervisor,
  isStandaloneStoreDetached,
  type ManagedChildProcess,
  OperationHistoryStore,
  type PublishGenerationResult,
  sanitizeTransferBackup,
  unpackArchive,
  type WebhookCredentialRecord,
  type WebhookCredentialStoreLike,
  WebhookDeliverySidecar,
} from '../lib/index.js'

const encoder = new TextEncoder()
const tempDirs: string[] = []

afterEach(() => {
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function tempDir(): string {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-hindsight-bootstrap-'))
  tempDirs.push(directory)
  return directory
}

class MemoryCredentialStore implements WebhookCredentialStoreLike {
  readonly records = new Map<string, WebhookCredentialRecord>()

  async readRecord(key: string): Promise<WebhookCredentialRecord | undefined> {
    const record = this.records.get(key)
    return record === undefined
      ? undefined
      : (JSON.parse(JSON.stringify(record)) as WebhookCredentialRecord)
  }

  async modifyRecord(
    key: string,
    mutate: (
      current: WebhookCredentialRecord | undefined,
    ) => Promise<WebhookCredentialRecord | undefined>,
  ): Promise<WebhookCredentialRecord | undefined> {
    const current = await this.readRecord(key)
    const next = await mutate(current)
    if (next === undefined) {
      this.records.delete(key)
      return undefined
    }
    const stored = JSON.parse(JSON.stringify(next)) as WebhookCredentialRecord
    this.records.set(key, stored)
    return JSON.parse(JSON.stringify(stored)) as WebhookCredentialRecord
  }
}

function initialArchive(bankId: string): Map<string, Uint8Array> {
  const manifest = {
    schema_version: 1,
    source_bank_id: bankId,
    exported_at: '2026-12-30T10:00:00Z',
    archive_type: 'bank',
    document_count: 0,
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
  }
  return new Map<string, Uint8Array>([
    ['manifest.json', encoder.encode(JSON.stringify(manifest))],
    ['banks.json', encoder.encode(JSON.stringify([{ bank_id: bankId }]))],
    ['observations.json', encoder.encode('[]')],
    ['mental_models.json', encoder.encode('[]')],
    ['knowledge_pages.json', encoder.encode('[]')],
    ['directives.json', encoder.encode('[]')],
    ['data/async_operations.json', encoder.encode('[]')],
  ])
}

function documentArchive(bankId: string, document: string): Map<string, Uint8Array> {
  const entries = initialArchive(bankId)
  const manifest = JSON.parse(new TextDecoder().decode(entries.get('manifest.json'))) as Record<
    string,
    unknown
  >
  manifest.document_count = 1
  entries.set('manifest.json', encoder.encode(JSON.stringify(manifest)))
  entries.set(
    'documents/000000.json',
    encoder.encode(JSON.stringify({ id: 'doc-1', original_text: document })),
  )
  return entries
}

async function makeExistingGeneration(): Promise<GenerationBuild> {
  const store = new MemoryCredentialStore()
  const sidecar = new WebhookDeliverySidecar(store)
  const sanitized = await sanitizeTransferBackup({
    entries: documentArchive('bank-1', 'existing remote memory'),
    bankId: 'bank-1',
    clusterId: 'home',
    sidecar,
  })
  return buildGeneration({
    banks: [{ bankId: 'bank-1', sanitized }],
    writerNodeId: 'pc-remote',
    writerGeneration: 1,
    mutationCount: 1,
    createdAt: '2026-12-30T10:00:00Z',
  })
}

class FakeRemote {
  commit: string | null = null
  generation: { files: ReadonlyMap<string, Uint8Array>; manifest: GenerationManifest } | undefined
  failSync = false
  syncCalls = 0
  private sequence = 0

  publish(generation: {
    files: ReadonlyMap<string, Uint8Array>
    manifest: GenerationManifest
  }): string {
    this.sequence += 1
    this.commit = `fake-commit-${this.sequence}`
    this.generation = generation
    return this.commit
  }

  mirror(): FollowerMirror {
    return {
      sync: async () => {
        this.syncCalls += 1
        if (this.failSync) throw new Error('remote is unreachable')
        return {
          updated: true,
          commit: this.commit,
          ...(this.generation === undefined ? {} : { manifest: this.generation.manifest }),
        }
      },
      readCurrent: async () => {
        if (this.generation === undefined) return undefined
        return {
          commit: this.commit ?? 'fake-commit',
          files: this.generation.files,
          manifest: this.generation.manifest,
        }
      },
    } as unknown as FollowerMirror
  }
}

function fakePublisher(
  remote: FakeRemote,
  events: string[],
  failPublish = false,
): GenerationPublisher {
  return {
    async publish(generation: GenerationBuild): Promise<PublishGenerationResult> {
      events.push('publish')
      if (failPublish) {
        return { status: 'deferred', reason: 'push failed', attempts: 1 }
      }
      const commit = remote.publish({ files: generation.files, manifest: generation.manifest })
      return {
        status: 'published',
        commit,
        generationId: generation.snapshot.generationId,
        manifest: generation.manifest,
        attempts: 1,
      }
    },
    async listPendingGenerations() {
      return []
    },
    async publishStaged(
      staged: { files: ReadonlyMap<string, Uint8Array>; manifest: GenerationManifest },
      queuePath: string,
    ): Promise<PublishGenerationResult> {
      events.push('publish')
      const commit = remote.publish(staged)
      return {
        status: 'published',
        commit,
        generationId: staged.manifest.snapshot.generationId,
        manifest: staged.manifest,
        queuePath,
        attempts: 1,
      }
    },
  } as unknown as GenerationPublisher
}

class FakeBootstrapRuntime implements BootstrapRuntime {
  readonly events: string[]
  readonly instanceIds: string[] = []
  readonly imports: Array<{ bankId: string; entries: ReadonlyMap<string, Uint8Array> }> = []
  readonly queueRows: unknown[] = []
  readonly workerDeliveries: unknown[] = []
  expected: ExpectedComposition | undefined
  gatewayOpen = false
  exportEnabled = false
  failCreate = false
  failImport = false
  failVerify = false

  constructor(events: string[]) {
    this.events = events
  }

  async startClosed(input: { instanceId: string }): Promise<void> {
    this.events.push('startClosed')
    this.instanceIds.push(input.instanceId)
  }

  async createInitialBankExport(): Promise<{
    bankId: string
    entries: ReadonlyMap<string, Uint8Array>
  }> {
    this.events.push('createInitialBankExport')
    if (this.failCreate) throw new Error('initial bank creation failed')
    return { bankId: 'bank-1', entries: initialArchive('bank-1') }
  }

  async importBank(input: { bankId: string; archive: Uint8Array }): Promise<void> {
    this.events.push(`import:${input.bankId}`)
    if (this.failImport) throw new Error('restore failed')
    this.imports.push({ bankId: input.bankId, entries: unpackArchive(input.archive) })
  }

  async verifyComposition(
    expected: ExpectedComposition,
  ): Promise<{ ok: boolean; errors?: string[] }> {
    this.events.push('verifyComposition')
    this.expected = expected
    if (this.failVerify) return { ok: false, errors: ['counts mismatch'] }
    return { ok: true }
  }

  async openGateway(): Promise<void> {
    this.events.push('openGateway')
    this.gatewayOpen = true
  }

  async enableExportPush(): Promise<void> {
    this.events.push('enableExportPush')
    this.exportEnabled = true
  }

  async close(): Promise<void> {
    this.events.push('close')
    this.gatewayOpen = false
  }
}

function makeService(
  root: string,
  options: {
    remote?: FakeRemote
    runtime?: FakeBootstrapRuntime
    events?: string[]
    authorized?: boolean
    trigger?: ConstructorParameters<typeof HindsightBootstrapService>[0]['trigger']
    failPublish?: boolean
  } = {},
) {
  const events = options.events ?? []
  const remote = options.remote ?? new FakeRemote()
  const runtime = options.runtime ?? new FakeBootstrapRuntime(events)
  const store = new MemoryCredentialStore()
  const service = new HindsightBootstrapService({
    clusterId: 'home',
    nodeId: 'pc-1',
    writerGeneration: 1,
    stateDir: join(root, 'state'),
    mirror: remote.mirror(),
    runtime,
    sidecar: new WebhookDeliverySidecar(store),
    publisher: fakePublisher(remote, events, options.failPublish ?? false),
    authorized: () => options.authorized ?? true,
    trigger: options.trigger ?? 'owner-explicit',
    ownership: () => undefined,
  })
  return { service, remote, runtime, events }
}

describe('first cluster initialization and standalone isolation', () => {
  it('creates, validates and publishes the first complete generation before opening memory on an empty repository', async () => {
    const root = tempDir()
    const h = makeService(root)
    expect(h.remote.commit).toBeNull()
    const result = await h.service.bootstrap()
    expect(result.status).toBe('ready')
    expect(result.created).toBe(true)
    expect(result.restored).toBe(false)
    expect(result.generationId).toBeDefined()
    expect(h.remote.commit).not.toBeNull()
    expect(h.remote.generation?.manifest.snapshot.generationId).toBe(result.generationId)
    const publishIndex = h.events.indexOf('publish')
    const openIndex = h.events.indexOf('openGateway')
    expect(publishIndex).toBeGreaterThanOrEqual(0)
    expect(openIndex).toBeGreaterThan(publishIndex)
    expect(h.runtime.gatewayOpen).toBe(true)
    expect(h.runtime.exportEnabled).toBe(true)
    expect(h.runtime.instanceIds).toHaveLength(2)
    expect(h.runtime.instanceIds[0]).not.toBe(h.runtime.instanceIds[1])
    expect(h.runtime.imports).toHaveLength(1)
    expect(h.runtime.expected?.banks[0]).toMatchObject({ bankId: 'bank-1', documents: 0 })
    expect(h.runtime.queueRows).toHaveLength(0)
    expect(h.runtime.workerDeliveries).toHaveLength(0)
    expect(new OperationHistoryStore(join(root, 'state')).load().entries).toEqual([])
  })

  it('restores an existing valid remote generation instead of creating empty memory', async () => {
    const root = tempDir()
    const existing = await makeExistingGeneration()
    const remote = new FakeRemote()
    remote.publish({ files: existing.files, manifest: existing.manifest })
    const h = makeService(root, { remote })
    const result = await h.service.bootstrap()
    expect(result.status).toBe('ready')
    expect(result.created).toBe(false)
    expect(result.restored).toBe(true)
    expect(result.generationId).toBe(existing.snapshot.generationId)
    expect(h.events).not.toContain('createInitialBankExport')
    expect(h.runtime.imports).toHaveLength(1)
    expect(h.runtime.expected?.banks[0]?.documents).toBe(1)
    expect(h.runtime.gatewayOpen).toBe(true)
  })

  it('refuses unauthorized, automatic, failover and emergency bootstrap without creating an instance or generation', async () => {
    for (const scenario of [
      { authorized: false, trigger: 'owner-explicit' as const, code: 'unauthorized' },
      { authorized: true, trigger: 'emergency' as const, code: 'bootstrap-forbidden' },
      { authorized: true, trigger: 'failover' as const, code: 'bootstrap-forbidden' },
      { authorized: true, trigger: 'activation' as const, code: 'bootstrap-forbidden' },
      { authorized: true, trigger: 'automatic' as const, code: 'bootstrap-forbidden' },
    ]) {
      const root = tempDir()
      const h = makeService(root, scenario)
      const result = await h.service.bootstrap()
      expect(result).toMatchObject({ status: 'blocked', code: scenario.code })
      expect(h.runtime.events).toEqual([])
      expect(h.events).toEqual([])
      expect(h.remote.commit).toBeNull()
      expect(h.remote.syncCalls).toBe(0)
      expect(existsSync(join(root, 'state'))).toBe(false)
    }
  })

  it('fails an unreachable remote and a failed first publication without opening memory', async () => {
    const unreachableRoot = tempDir()
    const unreachableRemote = new FakeRemote()
    unreachableRemote.failSync = true
    const unreachable = makeService(unreachableRoot, { remote: unreachableRemote })
    expect((await unreachable.service.bootstrap()).code).toBe('remote-unavailable')
    expect(unreachable.runtime.events).toEqual([])
    expect(unreachable.events).toEqual([])

    const failedRoot = tempDir()
    const failed = makeService(failedRoot, {
      failPublish: true,
      runtime: new FakeBootstrapRuntime([]),
    })
    const failedEvents = failed.runtime.events
    const result = await failed.service.bootstrap()
    expect(result).toMatchObject({ status: 'blocked', code: 'publish-failed' })
    expect(failedEvents).toContain('createInitialBankExport')
    expect(failedEvents).not.toContain('openGateway')
    expect(failed.remote.commit).toBeNull()
    expect(failed.remote.generation).toBeUndefined()
  })

  it('serves standalone memory without a remote, reopens it after restart and detaches it from cluster mode', async () => {
    const root = tempDir()
    let recalled: string | undefined
    const launched: Array<{ env: NodeJS.ProcessEnv; kill: boolean }> = []
    const launcher = {
      launch(spec: { env: NodeJS.ProcessEnv }) {
        const entry = { env: spec.env, kill: false }
        launched.push(entry)
        const memoryPath = join(spec.env.HINDSIGHT_DATA_DIR ?? '', 'memory.json')
        if (!existsSync(memoryPath))
          writeFileSync(memoryPath, JSON.stringify({ fact: 'standalone-fact' }))
        else recalled = (JSON.parse(readFileSync(memoryPath, 'utf8')) as { fact: string }).fact
        const child: ManagedChildProcess = {
          pid: 5000 + launched.length,
          kill: () => {
            entry.kill = true
          },
          onceExit: () => undefined,
        }
        return child
      },
    }
    const options = {
      rootDir: root,
      port: 45_601,
      launcher,
      healthCheck: async () => ({ healthy: true, version: '1.2.0', databaseConnected: true }),
      portOccupied: async () => false,
      healthIntervalMs: 0,
    }
    const standalone = new HindsightSupervisor({ ...options, mode: 'standalone' })
    const first = await standalone.start()
    expect(first.state).toBe('ready')
    const layout = standalone.storeLayout
    if (layout === undefined) throw new Error('missing standalone layout')
    expect(first.mode).toBe('standalone')
    expect(launched[0]?.env.HINDSIGHT_DATA_DIR).toBe(layout.dataDir)
    expect(launched[0]?.env.HINDSIGHT_API_DATABASE_URL).toContain('data_dir=')
    expect(readFileSync(join(layout.dataDir, 'memory.json'), 'utf8')).toContain('standalone-fact')
    await standalone.stop()

    const restarted = new HindsightSupervisor({ ...options, mode: 'standalone' })
    expect((await restarted.start()).state).toBe('ready')
    expect(restarted.storeLayout?.dataDir).toBe(layout.dataDir)
    expect(recalled).toBe('standalone-fact')
    await restarted.stop()

    // Configuring a cluster detaches and preserves the standalone store untouched.
    detachStandaloneStore(root, () => new Date('2026-12-30T10:00:00Z'))
    expect(isStandaloneStoreDetached(root)).toBe(true)
    const detached = new HindsightSupervisor({ ...options, mode: 'standalone' })
    const detachedStatus = await detached.start()
    expect(detachedStatus.state).toBe('unavailable')
    expect(detachedStatus.reason).toContain('detached')
    expect(existsSync(join(layout.dataDir, 'memory.json'))).toBe(true)

    const cluster = new HindsightSupervisor({ ...options, mode: 'cluster' })
    const clusterStatus = await cluster.start()
    expect(clusterStatus.state).toBe('ready')
    expect(clusterStatus.layout?.mode).toBe('cluster')
    expect(clusterStatus.layout?.dataDir).not.toBe(layout.dataDir)
    expect(readFileSync(join(layout.dataDir, 'memory.json'), 'utf8')).toContain('standalone-fact')
    expect(launched.at(-1)?.env.HINDSIGHT_DATA_DIR).toBe(clusterStatus.layout?.dataDir)
    expect(launched.at(-1)?.env.HINDSIGHT_DATA_DIR).not.toBe(layout.dataDir)
    await cluster.stop()

    expect(clearStandaloneStoreDetachment(root)).toBe(true)
    expect(isStandaloneStoreDetached(root)).toBe(false)
    const reopened = new HindsightSupervisor({ ...options, mode: 'standalone' })
    expect((await reopened.start()).state).toBe('ready')
    expect(reopened.storeLayout?.dataDir).toBe(layout.dataDir)
    expect(readFileSync(join(layout.dataDir, 'memory.json'), 'utf8')).toContain('standalone-fact')
    await reopened.stop()
  })
})
