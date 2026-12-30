import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  type ActivationRuntime,
  buildGeneration,
  type ExpectedComposition,
  FollowerMirror,
  type FollowerMirror as FollowerMirrorType,
  type GenerationBuild,
  GenerationError,
  type GenerationManifest,
  GenerationPublisher,
  type HindsightActivationOptions,
  HindsightActivationService,
  type HindsightWebhookApi,
  type HindsightWebhookInput,
  type OperationHistoryArtifact,
  OperationHistoryStore,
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
  const directory = mkdtempSync(join(tmpdir(), 'dsh-hindsight-activation-'))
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

const SECRET = 'sentinel-activation-secret'
const URL =
  'https://owner:sentinel-activation-password@hooks.example.test/hook?token=sentinel-activation-query'
const AUTH = 'Bearer sentinel-activation-header'

function webhookRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'wh-1',
    bank_id: 'bank-1',
    url: URL,
    secret: SECRET,
    event_types: ['retain.completed', 'consolidation.completed'],
    enabled: true,
    http_config: {
      method: 'POST',
      timeout_seconds: 30,
      headers: { Authorization: AUTH },
      params: {},
    },
    created_at: '2026-12-30T09:00:00Z',
    updated_at: '2026-12-30T09:05:00Z',
    ...overrides,
  }
}

function opRow(status: string, id: string) {
  return {
    operation_id: id,
    bank_id: 'bank-1',
    operation_type: 'webhook_delivery',
    status,
    created_at: '2026-12-30T09:10:00Z',
    updated_at: '2026-12-30T09:11:00Z',
    completed_at: status === 'pending' || status === 'processing' ? null : '2026-12-30T09:12:00Z',
    error_message: `retrying ${SECRET}`,
    result_metadata: { last_response_body: 'kept' },
    worker_id: null,
    claimed_at: null,
    retry_count: 2,
    task_payload: {
      type: 'webhook_delivery',
      operation_id: id,
      event_id: 'evt-1',
      bank_id: 'bank-1',
      url: URL,
      secret: SECRET,
      event_type: 'retain.completed',
      payload: '{}',
      webhook_id: 'wh-1',
      http_config: {
        method: 'POST',
        timeout_seconds: 30,
        headers: { Authorization: AUTH },
        params: {},
      },
    },
    next_retry_at: null,
    serialization_key: null,
  }
}

function archiveEntries(
  options: {
    document?: string
    documents?: Array<{ id: string; original_text: string }>
    webhook?: Record<string, unknown>
    operations?: Record<string, unknown>[]
    bankRow?: Record<string, unknown>
  } = {},
): Map<string, Uint8Array> {
  const documents = options.documents ?? [
    { id: 'doc-1', original_text: options.document ?? 'memory' },
  ]
  const manifest = {
    schema_version: 1,
    source_bank_id: 'bank-1',
    exported_at: '2026-12-30T10:00:00Z',
    archive_type: 'bank',
    document_count: documents.length,
    fact_count: 1,
    observation_count: 0,
    mental_model_count: 1,
    knowledge_page_count: 1,
    directive_count: 1,
    webhook_count: options.webhook === undefined ? 0 : 1,
    attachment_count: 1,
    operation_count: options.operations?.length ?? 0,
    includes_history: true,
    scope: { data: true, bank_config: true, history: true },
  }
  const documentFiles = documents.map(
    (document, index) =>
      [
        `documents/${String(index).padStart(6, '0')}.json`,
        encoder.encode(JSON.stringify(document)),
      ] as [string, Uint8Array],
  )
  return new Map<string, Uint8Array>([
    ['manifest.json', encoder.encode(JSON.stringify(manifest))],
    ...documentFiles,
    ['observations.json', encoder.encode('[]')],
    ['banks.json', encoder.encode(JSON.stringify([options.bankRow ?? { bank_id: 'bank-1' }]))],
    ['directives.json', encoder.encode(JSON.stringify([{ id: 'dir-1' }]))],
    ['mental_models.json', encoder.encode(JSON.stringify([{ id: 'mm-1' }]))],
    ['mental_model_history.json', encoder.encode('[]')],
    ['knowledge_pages.json', encoder.encode(JSON.stringify([{ id: 'page-1' }]))],
    ['attachments.json', encoder.encode(JSON.stringify([{ entry: 'blobs/000000.bin' }]))],
    ['blobs/000000.bin', new Uint8Array([1, 2, 3])],
    ['history/audit_log.json', encoder.encode('[]')],
    ['history/llm_requests.json', encoder.encode('[]')],
    ...(options.webhook === undefined
      ? []
      : [
          ['webhooks.json', encoder.encode(JSON.stringify([options.webhook]))] as [
            string,
            Uint8Array,
          ],
        ]),
    ['data/async_operations.json', encoder.encode(JSON.stringify(options.operations ?? []))],
  ])
}

async function makeGeneration(
  options: {
    store?: MemoryCredentialStore
    sidecar?: WebhookDeliverySidecar
    document?: string
    documents?: Array<{ id: string; original_text: string }>
    webhook?: Record<string, unknown>
    operations?: Record<string, unknown>[]
    bankRow?: Record<string, unknown>
    parent?: GenerationBuild['snapshot']
    mutationCount?: number
    writer?: string
    existingHistory?: OperationHistoryArtifact
    createdAt?: string
  } = {},
): Promise<{
  build: GenerationBuild
  store: MemoryCredentialStore
  sidecar: WebhookDeliverySidecar
}> {
  const store = options.store ?? new MemoryCredentialStore()
  const sidecar = options.sidecar ?? new WebhookDeliverySidecar(store)
  const sanitized = await sanitizeTransferBackup({
    entries: archiveEntries(options),
    bankId: 'bank-1',
    clusterId: 'home',
    sidecar,
    ...(options.existingHistory === undefined
      ? {}
      : { existingOperationHistory: options.existingHistory }),
  })
  const build = buildGeneration({
    banks: [{ bankId: 'bank-1', sanitized }],
    writerNodeId: options.writer ?? 'pc-1',
    writerGeneration: 1,
    ...(options.parent === undefined ? {} : { parent: options.parent }),
    ...(options.mutationCount === undefined ? {} : { mutationCount: options.mutationCount }),
    ...(options.existingHistory === undefined
      ? {}
      : { existingOperationHistory: options.existingHistory }),
    ...(options.createdAt === undefined ? {} : { createdAt: options.createdAt }),
  })
  return { build, store, sidecar }
}

function fakeMirror(
  generation?: { files: ReadonlyMap<string, Uint8Array>; manifest: GenerationManifest },
  options: { failSync?: boolean; failRead?: GenerationError } = {},
) {
  let reads = 0
  const mirror = {
    async sync() {
      if (options.failSync) throw new Error('remote unreachable')
      return {
        updated: true,
        commit: generation === undefined ? null : 'remote-commit',
        ...(generation === undefined ? {} : { manifest: generation.manifest }),
      }
    },
    async readCurrent() {
      reads += 1
      if (options.failRead !== undefined) throw options.failRead
      if (generation === undefined) return undefined
      return { commit: 'remote-commit', files: generation.files, manifest: generation.manifest }
    },
    get reads() {
      return reads
    },
  }
  return mirror
}

class FakeRuntime implements ActivationRuntime {
  readonly events: string[] = []
  readonly instanceIds: string[] = []
  readonly imports: Array<{ bankId: string; entries: ReadonlyMap<string, Uint8Array> }> = []
  readonly hindsightRows: Record<string, unknown>[] = []
  readonly queueRows: Record<string, unknown>[] = []
  readonly workerDeliveries: Record<string, unknown>[] = []
  expected: ExpectedComposition | undefined
  gatewayOpen = false
  exportEnabled = false
  closed = false
  failImport = false
  failVerify = false
  failStart = false

  async startClosed(input: { instanceId: string }): Promise<void> {
    this.events.push('startClosed')
    if (this.failStart) throw new Error('runtime failed to start')
    this.instanceIds.push(input.instanceId)
    this.closed = false
  }

  async importBank(input: { bankId: string; archive: Uint8Array }): Promise<void> {
    this.events.push(`import:${input.bankId}`)
    if (this.failImport) throw new Error('restore failed')
    const entries = unpackArchive(input.archive)
    this.imports.push({ bankId: input.bankId, entries })
    const ops = entries.get('data/async_operations.json')
    if (ops !== undefined) {
      const parsed = JSON.parse(new TextDecoder().decode(ops)) as Record<string, unknown>[]
      this.hindsightRows.push(...parsed)
    }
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
    this.closed = true
    this.gatewayOpen = false
  }
}

class FakeWebhookApi implements HindsightWebhookApi {
  readonly created: Array<{ bankId: string; input: HindsightWebhookInput; id: string }> = []
  readonly updated: Array<{ bankId: string; id: string; input: HindsightWebhookInput }> = []
  readonly deliveries: string[] = []
  private sequence = 0

  async createWebhook(bankId: string, input: HindsightWebhookInput): Promise<{ id: string }> {
    const id = `api-wh-${++this.sequence}`
    this.created.push({ bankId, input, id })
    if (input.enabled) this.deliveries.push(id)
    return { id }
  }

  async updateWebhook(
    bankId: string,
    webhookId: string,
    input: HindsightWebhookInput,
  ): Promise<{ id: string }> {
    this.updated.push({ bankId, id: webhookId, input })
    if (input.enabled) this.deliveries.push(webhookId)
    return { id: webhookId }
  }
}

function makeService(
  root: string,
  generation: { files: ReadonlyMap<string, Uint8Array>; manifest: GenerationManifest } | undefined,
  options: {
    mirror?: ReturnType<typeof fakeMirror>
    runtime?: FakeRuntime
    sidecar?: WebhookDeliverySidecar
    webhookApi?: FakeWebhookApi
    requiredReadiness?: () => Promise<{
      llm: boolean
      git: boolean
      repository: boolean
      runtime: boolean
    }>
    ownership?: () => void
    localCandidates?: () => Promise<
      Array<{
        files: ReadonlyMap<string, Uint8Array>
        manifest: GenerationManifest
        queuePath: string
      }>
    >
    historyStore?: OperationHistoryStore
    publisher?: GenerationPublisher
    mergeApi?: HindsightActivationOptions['mergeApi']
    resolveCommonAncestor?: HindsightActivationOptions['resolveCommonAncestor']
  } = {},
) {
  const runtime = options.runtime ?? new FakeRuntime()
  const webhookApi = options.webhookApi ?? new FakeWebhookApi()
  const service = new HindsightActivationService({
    clusterId: 'home',
    nodeId: 'pc-1',
    writerGeneration: 1,
    stateDir: join(root, 'state'),
    mirror: (options.mirror ?? fakeMirror(generation)) as unknown as FollowerMirrorType,
    runtime,
    sidecar: options.sidecar ?? new WebhookDeliverySidecar(new MemoryCredentialStore()),
    webhookApi,
    ...(options.requiredReadiness === undefined
      ? {}
      : { requiredReadiness: options.requiredReadiness }),
    ...(options.ownership === undefined ? {} : { ownership: options.ownership }),
    ...(options.localCandidates === undefined ? {} : { localCandidates: options.localCandidates }),
    ...(options.historyStore === undefined ? {} : { historyStore: options.historyStore }),
    ...(options.publisher === undefined ? {} : { publisher: options.publisher }),
    ...(options.mergeApi === undefined ? {} : { mergeApi: options.mergeApi }),
    ...(options.resolveCommonAncestor === undefined
      ? {}
      : { resolveCommonAncestor: options.resolveCommonAncestor }),
  })
  return { service, runtime, webhookApi }
}

function git(args: string[], cwd?: string, env?: NodeJS.ProcessEnv) {
  const result = spawnSync('git', args, { cwd, env: { ...process.env, ...env }, encoding: 'utf8' })
  return { code: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

function gitOk(args: string[], cwd?: string): string {
  const result = git(args, cwd)
  if (result.code !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`)
  return result.stdout.trim()
}

function initRemote(path: string): void {
  const result = spawnSync('git', ['init', '--bare', path], { encoding: 'utf8' })
  if (result.status !== 0) throw new Error(String(result.stderr))
}

describe('Hindsight activation and restore', () => {
  it('follows activation order, restores sanitized archives, loads inert history and keeps Hindsight history inert', async () => {
    const root = tempDir()
    const fixture = await makeGeneration({
      webhook: webhookRow(),
      operations: [
        opRow('pending', 'op-pending'),
        opRow('processing', 'op-processing'),
        opRow('completed', 'op-finished'),
      ],
      mutationCount: 1,
    })
    const h = makeService(root, fixture.build, { sidecar: fixture.sidecar })
    const result = await h.service.activate()
    expect(result.status).toBe('ready')
    expect(result.source).toBe('remote')
    expect(result.historyEntries).toBe(2)
    expect(h.runtime.events).toEqual([
      'startClosed',
      'import:bank-1',
      'verifyComposition',
      'openGateway',
      'enableExportPush',
    ])
    expect(h.runtime.gatewayOpen).toBe(true)
    expect(h.runtime.exportEnabled).toBe(true)
    expect(h.runtime.expected).toMatchObject({
      inertOperations: 2,
      banks: [
        {
          bankId: 'bank-1',
          documents: 1,
          facts: 1,
          mentalModels: 1,
          knowledgePages: 1,
          directives: 1,
          attachments: 1,
          finishedOperations: 1,
          includesHistory: true,
        },
      ],
    })
    const imported = h.runtime.imports[0]
    expect(imported?.entries.has('webhooks.json')).toBe(false)
    expect(imported?.entries.has('blobs/000000.bin')).toBe(true)
    const importedOps = JSON.parse(
      new TextDecoder().decode(imported?.entries.get('data/async_operations.json')),
    ) as Array<Record<string, unknown>>
    expect(importedOps.map((row) => row.operation_id)).toEqual(['op-finished'])
    expect(h.runtime.hindsightRows.some((row) => row.status === 'pending')).toBe(false)
    expect(h.runtime.queueRows).toHaveLength(0)
    expect(h.runtime.workerDeliveries).toHaveLength(0)

    const stored = new OperationHistoryStore(join(root, 'state')).load()
    expect(stored.entries.map((entry) => [entry.operationId, entry.status])).toEqual([
      ['op-pending', 'pending'],
      ['op-processing', 'processing'],
    ])
    expect(JSON.stringify(stored)).not.toContain(SECRET)
    expect(JSON.stringify(stored)).not.toContain(URL)
    expect(JSON.stringify(stored)).toContain('[REDACTED:webhook]')
    expect(result.webhooks).toEqual([
      expect.objectContaining({ bankId: 'bank-1', webhookId: 'wh-1', status: 'attached' }),
    ])
    expect(h.webhookApi.created).toHaveLength(1)
    expect(h.webhookApi.created[0]?.input).toMatchObject({
      url: URL,
      secret: SECRET,
      enabled: true,
      eventTypes: ['retain.completed', 'consolidation.completed'],
      httpConfig: {
        method: 'POST',
        timeout_seconds: 30,
        headers: { Authorization: AUTH },
        params: {},
      },
    })

    // A new activation opens a fresh database and registers the saved webhook there.
    const second = await h.service.activate()
    expect(second.status).toBe('ready')
    expect(second.historyEntries).toBe(2)
    expect(new OperationHistoryStore(join(root, 'state')).load().entries).toHaveLength(2)
    expect(h.webhookApi.created).toHaveLength(2)
    expect(h.webhookApi.updated).toHaveLength(0)
    expect(h.runtime.queueRows).toHaveLength(0)
    expect(h.runtime.instanceIds[0]).not.toBe(h.runtime.instanceIds[1])
  })

  it('extracts serialized bank profile and config overrides from exported bank rows', async () => {
    const root = tempDir()
    const fixture = await makeGeneration({
      bankRow: {
        bank_id: 'bank-1',
        name: 'Coding agent memory',
        disposition: JSON.stringify({ skepticism: 3, literalism: 3, empathy: 3 }),
        mission: '',
        created_at: '2026-12-30T09:00:00Z',
        updated_at: '2026-12-30T09:05:00Z',
        config: JSON.stringify({ reflect_mission: 'Durable cluster memory' }),
        internal_id: 'bank-internal-id',
        kind: 'memory',
      },
    })
    const h = makeService(root, fixture.build)
    const result = await h.service.activate()
    expect(result.status).toBe('ready')
    expect(h.runtime.expected?.banks[0]).toMatchObject({
      configuration: { reflect_mission: 'Durable cluster memory' },
      profile: {
        name: 'Coding agent memory',
        disposition: { skepticism: 3, literalism: 3, empathy: 3 },
        mission: 'Durable cluster memory',
      },
    })
    expect(h.runtime.expected?.banks[0]?.configuration).not.toHaveProperty('name')
    expect(h.runtime.expected?.banks[0]?.profile).not.toHaveProperty('internal_id')
  })

  it('recreates webhooks after a fresh database activation and stays idempotent within that database', async () => {
    const root = tempDir()
    const fixture = await makeGeneration({ webhook: webhookRow(), mutationCount: 1 })
    const runtime = new FakeRuntime()
    const api = new FakeWebhookApi()
    const live = new Set<string>()
    const create = api.createWebhook.bind(api)
    const update = api.updateWebhook.bind(api)
    api.createWebhook = async (bankId, input) => {
      const created = await create(bankId, input)
      live.add(created.id)
      return created
    }
    api.updateWebhook = async (bankId, webhookId, input) => {
      if (!live.has(webhookId)) throw new Error('webhook not found in this database')
      return await update(bankId, webhookId, input)
    }
    const startClosed = runtime.startClosed.bind(runtime)
    runtime.startClosed = async (input) => {
      live.clear()
      await startClosed(input)
    }
    const h = makeService(root, fixture.build, {
      runtime,
      sidecar: fixture.sidecar,
      webhookApi: api,
    })
    const first = await h.service.activate()
    expect(first.status).toBe('ready')
    expect(first.webhooks).toEqual([
      expect.objectContaining({ bankId: 'bank-1', webhookId: 'wh-1', status: 'attached' }),
    ])
    expect(api.created).toHaveLength(1)

    const second = await h.service.activate()
    expect(second.status).toBe('ready')
    expect(second.webhooks).toEqual([
      expect.objectContaining({ bankId: 'bank-1', webhookId: 'wh-1', status: 'attached' }),
    ])
    expect(api.created).toHaveLength(2)
    expect(api.updated).toHaveLength(0)

    const rehydrated = await h.service.rehydrateWebhooks()
    expect(rehydrated).toEqual([
      expect.objectContaining({ bankId: 'bank-1', webhookId: 'wh-1', status: 'updated' }),
    ])
    expect(api.created).toHaveLength(2)
    expect(api.updated).toHaveLength(1)
  })

  it('merges unique losing documents after readiness and keeps activation ready when the merge fails', async () => {
    const root = tempDir()
    const ancestor = await makeGeneration({ document: 'shared memory' })
    const remote = await makeGeneration({ document: 'remote winner', mutationCount: 2 })
    const local = await makeGeneration({
      documents: [
        { id: 'doc-1', original_text: 'shared memory' },
        { id: 'doc-extra', original_text: 'only on the losing PC' },
      ],
      mutationCount: 1,
    })
    const imported: Array<{
      bankId: string
      documentConflict: string
      documents: string[]
    }> = []
    const mergeApi = {
      async importDocuments(input: {
        readonly bankId: string
        readonly archive: Uint8Array
        readonly documentConflict: 'skip'
      }) {
        const entries = unpackArchive(input.archive)
        const documents = [...entries.keys()]
          .filter((path) => path.startsWith('documents/'))
          .map(
            (path) =>
              (JSON.parse(new TextDecoder().decode(entries.get(path))) as { id: string }).id,
          )
        imported.push({
          bankId: input.bankId,
          documentConflict: input.documentConflict,
          documents,
        })
        return { documentsImported: documents.length }
      },
    }
    const localCandidate = {
      files: local.build.files,
      manifest: local.build.manifest,
      queuePath: join(root, 'local-queue'),
    }
    const h = makeService(root, remote.build, {
      mergeApi,
      resolveCommonAncestor: async () => ancestor.build,
      localCandidates: async () => [localCandidate],
    })
    const result = await h.service.activate()
    expect(result.status).toBe('ready')
    expect(result.source).toBe('remote')
    expect(result.quarantinedLocalGenerations).toHaveLength(1)
    expect(result.mergeOutcomes).toEqual([
      expect.objectContaining({
        status: 'merged',
        documentIds: ['doc-extra'],
        importedDocuments: 1,
      }),
    ])
    expect(imported).toEqual([
      { bankId: 'bank-1', documentConflict: 'skip', documents: ['doc-extra'] },
    ])

    const failing = makeService(tempDir(), remote.build, {
      mergeApi: {
        async importDocuments() {
          throw new Error('merge endpoint down')
        },
      },
      resolveCommonAncestor: async () => ancestor.build,
      localCandidates: async () => [localCandidate],
    })
    const failedMerge = await failing.service.activate()
    expect(failedMerge.status).toBe('ready')
    expect(failing.runtime.gatewayOpen).toBe(true)
    expect(failedMerge.mergeOutcomes).toEqual([
      expect.objectContaining({ status: 'failed', error: 'merge endpoint down' }),
    ])
  })

  it('rehydrates a later sidecar delivery and owner re-entry without rewriting memory', async () => {
    const root = tempDir()
    const fixture = await makeGeneration({ webhook: webhookRow(), mutationCount: 1 })
    const emptySidecar = new WebhookDeliverySidecar(new MemoryCredentialStore())
    const h = makeService(root, fixture.build, { sidecar: emptySidecar })
    const first = await h.service.activate()
    expect(first.status).toBe('ready')
    expect(first.webhooks[0]?.status).toBe('missing-reference')
    expect(h.webhookApi.created).toHaveLength(0)
    expect(h.runtime.imports).toHaveLength(1)

    // Later matching delivery arrives through the protected sidecar channel.
    const matchingSidecar = fixture.sidecar
    await matchingSidecar.update((current) => ({ ...current }))
    const payload = await matchingSidecar.readPayload()
    await emptySidecar.update(() => payload)
    const later = await h.service.rehydrateWebhooks()
    expect(later[0]?.status).toBe('attached')
    expect(h.webhookApi.created).toHaveLength(1)
    expect(h.webhookApi.created[0]?.input.enabled).toBe(true)
    expect(h.runtime.imports).toHaveLength(1)

    // Owner re-entry attaches a missing reference without rewriting memory.
    const root2 = tempDir()
    const missingStore = new MemoryCredentialStore()
    const missingSidecar = new WebhookDeliverySidecar(missingStore)
    const fixture2 = await makeGeneration({ webhook: webhookRow(), sidecar: fixture.sidecar })
    const h2 = makeService(root2, fixture2.build, { sidecar: missingSidecar })
    const ready = await h2.service.activate()
    expect(ready.status).toBe('ready')
    expect(h2.webhookApi.created).toHaveLength(0)
    const reentered = await h2.service.ownerReenterWebhook({
      bankId: 'bank-1',
      webhookId: 'wh-1',
      url: 'https://hooks.example.test/new?token=sentinel-owner-token',
      secret: 'sentinel-owner-secret',
      httpConfig: { method: 'POST', timeout_seconds: 10, headers: {}, params: {} },
    })
    expect(reentered[0]?.status).toBe('attached')
    expect(h2.webhookApi.created).toHaveLength(1)
    expect(h2.webhookApi.created[0]?.input).toMatchObject({
      url: 'https://hooks.example.test/new?token=sentinel-owner-token',
      secret: 'sentinel-owner-secret',
      httpConfig: { timeout_seconds: 10 },
    })
    expect(h2.runtime.imports).toHaveLength(1)
  })

  it('leaves missing or mismatched sidecar references disabled with no delivery and keeps originally-disabled webhooks disabled', async () => {
    const root = tempDir()
    const fixture = await makeGeneration({ webhook: webhookRow(), mutationCount: 1 })
    const mismatchedStore = new MemoryCredentialStore()
    const payload = await fixture.sidecar.readPayload()
    const ref = fixture.build.manifest.banks[0]?.webhooks[0]?.deliveryRef ?? ''
    const entry = payload.deliveries[ref]
    if (entry === undefined) throw new Error('missing delivery')
    await mismatchedStore.modifyRecord('dsh-studio-hindsight/webhook-delivery', async () => ({
      kind: 'grant',
      payload: {
        version: 1,
        deliveries: { [ref]: { ...entry, bankId: 'other-bank' } },
        redactionRegistry: payload.redactionRegistry,
      },
    }))
    const mismatched = makeService(root, fixture.build, {
      sidecar: new WebhookDeliverySidecar(mismatchedStore),
    })
    const result = await mismatched.service.activate()
    expect(result.status).toBe('ready')
    expect(result.webhooks[0]).toMatchObject({ status: 'mismatched-reference' })
    expect(mismatched.webhookApi.created).toHaveLength(0)

    const disabledRoot = tempDir()
    const disabledFixture = await makeGeneration({
      webhook: webhookRow({ enabled: false }),
      mutationCount: 1,
    })
    const disabled = makeService(disabledRoot, disabledFixture.build, {
      sidecar: disabledFixture.sidecar,
    })
    const disabledResult = await disabled.service.activate()
    expect(disabledResult.status).toBe('ready')
    expect(disabledResult.webhooks[0]?.status).toBe('attached')
    expect(disabled.webhookApi.created[0]?.input.enabled).toBe(false)
    expect(disabled.webhookApi.deliveries).toHaveLength(0)
  })

  it('blocks unavailable remotes, missing snapshots, corrupt/missing history and runtime/restore/verification/readiness failures without opening the gateway', async () => {
    const root = tempDir()
    const fixture = await makeGeneration({ operations: [opRow('pending', 'op-pending')] })

    const remoteDown = makeService(root, fixture.build, {
      mirror: fakeMirror(fixture.build, { failSync: true }),
    })
    expect((await remoteDown.service.activate()).code).toBe('remote-unavailable')
    expect(remoteDown.runtime.events).toEqual([])

    const missing = makeService(root, undefined)
    expect((await missing.service.activate()).code).toBe('snapshot-missing')
    expect(missing.runtime.events).toEqual([])

    const corruptMirror = fakeMirror(fixture.build, {
      failRead: new GenerationError(
        'missing-history-artifact',
        'operation-history.json is missing',
      ),
    })
    const corrupt = makeService(root, fixture.build, { mirror: corruptMirror })
    expect((await corrupt.service.activate()).code).toBe('history-artifact-failed')
    expect(corrupt.runtime.events).toEqual([])

    const badStore = new OperationHistoryStore(join(root, 'store'))
    badStore.replaceFromArtifact = () => {
      throw new Error('disk full')
    }
    const historyFailure = makeService(root, fixture.build, {
      sidecar: fixture.sidecar,
      historyStore: badStore,
    })
    const historyResult = await historyFailure.service.activate()
    expect(historyResult.code).toBe('history-artifact-failed')
    expect(historyFailure.runtime.events).toContain('startClosed')
    expect(historyFailure.runtime.events).toContain('close')
    expect(historyFailure.runtime.events).not.toContain('import:bank-1')
    expect(historyFailure.runtime.gatewayOpen).toBe(false)

    const importFailure = makeService(root, fixture.build, { sidecar: fixture.sidecar })
    importFailure.runtime.failImport = true
    expect((await importFailure.service.activate()).code).toBe('restore-failed')
    expect(importFailure.runtime.events).not.toContain('openGateway')
    expect(importFailure.runtime.closed).toBe(true)

    const verifyFailure = makeService(root, fixture.build, { sidecar: fixture.sidecar })
    verifyFailure.runtime.failVerify = true
    expect((await verifyFailure.service.activate()).code).toBe('verification-failed')
    expect(verifyFailure.runtime.events).not.toContain('openGateway')
    expect(verifyFailure.runtime.closed).toBe(true)

    const readinessFailure = makeService(root, fixture.build, {
      sidecar: fixture.sidecar,
      requiredReadiness: async () => ({ llm: false, git: true, repository: true, runtime: true }),
    })
    const readinessResult = await readinessFailure.service.activate()
    expect(readinessResult.code).toBe('required-unmet')
    expect(readinessResult.reason).toContain('LLM credential')
    expect(readinessFailure.runtime.events).not.toContain('openGateway')
    expect(readinessFailure.runtime.closed).toBe(true)

    const ownershipFailure = makeService(root, fixture.build, {
      sidecar: fixture.sidecar,
      ownership: () => {
        throw new Error('not owner')
      },
    })
    expect((await ownershipFailure.service.activate()).code).toBe('ownership-lost')
    expect(ownershipFailure.runtime.events).toEqual([])
  })

  it('reconciles a returning writer with unpublished work against an advanced remote and publishes a descendant after readiness', async () => {
    const root = tempDir()
    const remote = join(root, 'remote.git')
    initRemote(remote)
    const rootStore = new MemoryCredentialStore()
    const rootSidecar = new WebhookDeliverySidecar(rootStore)
    const base = await makeGeneration({
      store: rootStore,
      sidecar: rootSidecar,
      document: 'base memory',
      mutationCount: 1,
    })
    const remotePublisher = new GenerationPublisher({
      repoDir: join(root, 'remote-writer.git'),
      stateDir: join(root, 'remote-state'),
      remote,
      branch: 'main',
    })
    const basePublished = await remotePublisher.publish(base.build)
    expect(basePublished.status).toBe('published')

    const localStore = new MemoryCredentialStore()
    const localSidecar = new WebhookDeliverySidecar(localStore)
    const local = await makeGeneration({
      store: localStore,
      sidecar: localSidecar,
      document: 'local unpublished winner',
      webhook: webhookRow(),
      operations: [opRow('pending', 'op-local')],
      parent: base.build.snapshot,
      mutationCount: 6,
    })
    const localPublisher = new GenerationPublisher({
      repoDir: join(root, 'local-writer.git'),
      stateDir: join(root, 'local-state'),
      remote,
      branch: 'main',
      readSentinels: async () => {
        const record = localStore.records.get('dsh-studio-hindsight/webhook-delivery')
        return (
          (record?.payload as { redactionRegistry?: string[] } | undefined)?.redactionRegistry ?? []
        )
      },
    })
    await localPublisher.stage(local.build)

    const advanced = await makeGeneration({
      document: 'advanced remote',
      parent: base.build.snapshot,
      mutationCount: 3,
      writer: 'pc-remote',
    })
    const advancedPublisher = new GenerationPublisher({
      repoDir: join(root, 'advanced-writer.git'),
      stateDir: join(root, 'advanced-state'),
      remote,
      branch: 'main',
    })
    const advancedPublished = await advancedPublisher.publish(advanced.build)
    expect(advancedPublished.status).toBe('published')
    expect(gitOk(['--git-dir', remote, 'rev-parse', 'refs/heads/main'])).toBe(
      advancedPublished.commit,
    )

    const runtime = new FakeRuntime()
    const mirror = new FollowerMirror({
      repoDir: join(root, 'returning-mirror.git'),
      remote,
      branch: 'main',
    })
    const service = new HindsightActivationService({
      clusterId: 'home',
      nodeId: 'pc-1',
      writerGeneration: 1,
      stateDir: join(root, 'returning-state'),
      mirror,
      runtime,
      sidecar: localSidecar,
      webhookApi: new FakeWebhookApi(),
      publisher: localPublisher,
      ownership: () => undefined,
    })
    const result = await service.activate()
    expect(result.status).toBe('ready')
    expect(result.source).toBe('local')
    expect(result.comparison).toMatchObject({ winner: 'left', reason: 'data-version' })
    expect(result.postPublish?.status).toBe('published')
    expect(gitOk(['--git-dir', remote, 'rev-parse', `${result.postPublish?.commit}^`])).toBe(
      advancedPublished.commit,
    )
    expect(runtime.events).toEqual([
      'startClosed',
      'import:bank-1',
      'verifyComposition',
      'openGateway',
      'enableExportPush',
    ])
    expect(await localPublisher.listPendingGenerations()).toHaveLength(0)
    expect(
      new OperationHistoryStore(join(root, 'returning-state')).load().entries[0],
    ).toMatchObject({
      operationId: 'op-local',
      status: 'pending',
    })
  })
})
