import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  type ArchiveEntries,
  buildGeneration,
  OPERATION_HISTORY_ARTIFACT_FILE,
  type OperationHistoryArtifact,
  parseOperationHistoryArtifact,
  REDACTION_MARKER,
  SanitizerError,
  sanitizeTransferBackup,
  TransferClient,
  validateGenerationForPublication,
  WEBHOOK_DELIVERY_RECORD_KEY,
  type WebhookCredentialRecord,
  type WebhookCredentialStoreLike,
  WebhookDeliverySidecar,
} from '../lib/index.js'
import { startFakeHindsight } from './fake-hindsight.js'

const encoder = new TextEncoder()
const tempDirs: string[] = []

afterEach(() => {
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function tempDir(): string {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-hindsight-full-'))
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

const URL_OLD =
  'https://owner:sentinel-url-password@hooks.example.test/bank?token=sentinel-query-token#fragment-sentinel'
const URL_NEW = 'https://hooks.example.test/bank?token=sentinel-rotated-query'
const OLD_SECRET = 'sentinel-old-signing-secret'
const NEW_SECRET = 'sentinel-new-signing-secret'
const AUTH_HEADER = 'Bearer sentinel-authorization-header'
const PARAM_TOKEN = 'sentinel-http-param-token'

function webhookRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'wh-1',
    bank_id: 'bank-1',
    url: URL_OLD,
    secret: OLD_SECRET,
    event_types: ['retain.completed', 'consolidation.completed'],
    enabled: true,
    http_config: {
      method: 'POST',
      timeout_seconds: 20,
      headers: { Authorization: 'Bearer sentinel-authorization-header' },
      params: { api_token: PARAM_TOKEN },
    },
    created_at: '2026-12-30T09:00:00Z',
    updated_at: '2026-12-30T09:05:00Z',
    ...overrides,
  }
}

function operationRow(
  status: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const base: Record<string, unknown> = {
    operation_id: 'op-1',
    bank_id: 'bank-1',
    operation_type: 'webhook_delivery',
    status,
    created_at: '2026-12-30T09:10:00Z',
    updated_at: '2026-12-30T09:11:00Z',
    completed_at: status === 'pending' || status === 'processing' ? null : '2026-12-30T09:12:00Z',
    error_message: null,
    result_metadata: {},
    worker_id: null,
    claimed_at: null,
    retry_count: 2,
    task_payload: {
      type: 'webhook_delivery',
      operation_id: 'op-1',
      event_id: 'evt-1',
      bank_id: 'bank-1',
      url: URL_OLD,
      secret: OLD_SECRET,
      event_type: 'retain.completed',
      payload: JSON.stringify({ event: 'retain.completed', safe: 'kept' }),
      webhook_id: 'wh-1',
      http_config: {
        method: 'POST',
        timeout_seconds: 20,
        headers: { Authorization: AUTH_HEADER },
        params: { api_token: PARAM_TOKEN },
      },
    },
    next_retry_at: null,
    serialization_key: null,
  }
  return { ...base, ...overrides }
}

function fullArchive(
  options: { webhooks?: Record<string, unknown>[]; operations?: Record<string, unknown>[] } = {},
): ArchiveEntries {
  const manifest = {
    schema_version: 1,
    source_bank_id: 'bank-1',
    exported_at: '2026-12-30T10:00:00Z',
    archive_type: 'bank',
    document_count: 1,
    fact_count: 1,
    observation_count: 0,
    mental_model_count: 1,
    knowledge_page_count: 1,
    directive_count: 1,
    webhook_count: options.webhooks?.length ?? 0,
    attachment_count: 1,
    operation_count: options.operations?.length ?? 0,
    includes_history: true,
    scope: { data: true, bank_config: true, history: true },
  }
  return new Map<string, Uint8Array>([
    ['manifest.json', encoder.encode(JSON.stringify(manifest))],
    [
      'documents/000000.json',
      encoder.encode(JSON.stringify({ id: 'doc-1', original_text: 'kept document' })),
    ],
    ['observations.json', encoder.encode('[]')],
    ['banks.json', encoder.encode(JSON.stringify([{ bank_id: 'bank-1', name: 'Memory' }]))],
    [
      'directives.json',
      encoder.encode(JSON.stringify([{ id: 'dir-1', content: 'keep directive' }])),
    ],
    ['mental_models.json', encoder.encode(JSON.stringify([{ id: 'mm-1' }]))],
    ['mental_model_history.json', encoder.encode(JSON.stringify([{ id: 'mmh-1' }]))],
    ['knowledge_pages.json', encoder.encode(JSON.stringify([{ id: 'page-1', name: 'Kept page' }]))],
    [
      'attachments.json',
      encoder.encode(JSON.stringify([{ bank_id: 'bank-1', entry: 'blobs/000000.bin' }])),
    ],
    ['blobs/000000.bin', new Uint8Array([0, 1, 2, 3, 255])],
    [
      'history/audit_log.json',
      encoder.encode(JSON.stringify([{ action: 'retain', safe: 'audit' }])),
    ],
    ['history/llm_requests.json', encoder.encode(JSON.stringify([{ prompt: 'safe llm history' }]))],
    ['data/sessions.json', encoder.encode(JSON.stringify([{ id: 'session-1' }]))],
    ...(options.webhooks === undefined
      ? []
      : [
          ['webhooks.json', encoder.encode(JSON.stringify(options.webhooks))] as [
            string,
            Uint8Array,
          ],
        ]),
    ['data/async_operations.json', encoder.encode(JSON.stringify(options.operations ?? []))],
  ])
}

function sidecar(): { store: MemoryCredentialStore; sidecar: WebhookDeliverySidecar } {
  const store = new MemoryCredentialStore()
  let sequence = 0
  return {
    store,
    sidecar: new WebhookDeliverySidecar(store, {
      newRef: () => `wd_test_${++sequence}`,
    }),
  }
}

function allText(value: unknown): string {
  return value instanceof Uint8Array ? new TextDecoder().decode(value) : JSON.stringify(value)
}

describe('complete transfer backup and fail-closed sanitizer', () => {
  it('requests full data/config/history scope including attachments and preserves every section', async () => {
    const server = await startFakeHindsight({ banks: ['bank-1'] })
    try {
      const client = new TransferClient({
        apiUrl: server.url,
        pollIntervalMs: 5,
        requestTimeoutMs: 2000,
        operationTimeoutMs: 5000,
      })
      const transfer = await client.exportFullBank('bank-1')
      expect(transfer.operationId).toBe('op-1')
      const submit = server.requests.find((request) => request.path.endsWith('/transfer/export'))
      expect(submit?.query.get('include_data')).toBe('true')
      expect(submit?.query.get('include_bank_config')).toBe('true')
      expect(submit?.query.get('include_history')).toBe('true')
    } finally {
      await server.close()
    }

    const h = sidecar()
    const archive = fullArchive({
      webhooks: [webhookRow()],
      operations: [operationRow('completed')],
    })
    const result = await sanitizeTransferBackup({
      entries: archive,
      bankId: 'bank-1',
      clusterId: 'home',
      sidecar: h.sidecar,
    })
    expect(result.entries.has('webhooks.json')).toBe(false)
    expect(result.entries.get('blobs/000000.bin')).toEqual(new Uint8Array([0, 1, 2, 3, 255]))
    for (const path of [
      'banks.json',
      'directives.json',
      'knowledge_pages.json',
      'mental_models.json',
      'mental_model_history.json',
      'attachments.json',
      'history/audit_log.json',
      'history/llm_requests.json',
      'data/sessions.json',
      'documents/000000.json',
    ]) {
      expect(result.entries.get(path)).toEqual(archive.get(path))
    }
    expect(JSON.parse(new TextDecoder().decode(result.entries.get('manifest.json')))).toMatchObject(
      {
        webhook_count: 0,
        operation_count: 1,
      },
    )
  })

  it('splits webhook rows into allowlisted manifest metadata and a protected grant sidecar', async () => {
    const h = sidecar()
    const log = vi.fn()
    const archive = fullArchive({ webhooks: [webhookRow()] })
    const result = await sanitizeTransferBackup({
      entries: archive,
      bankId: 'bank-1',
      clusterId: 'home',
      sidecar: h.sidecar,
      log,
    })
    expect(result.entries.has('webhooks.json')).toBe(false)
    expect(result.manifest.webhooks).toHaveLength(1)
    expect(result.manifest.webhooks[0]).toMatchObject({
      id: 'wh-1',
      bankId: 'bank-1',
      eventTypes: ['retain.completed', 'consolidation.completed'],
      enabled: true,
      createdAt: '2026-12-30T09:00:00Z',
      updatedAt: '2026-12-30T09:05:00Z',
    })
    expect(result.manifest.webhooks[0]?.deliveryRef).toMatch(/^wd_test_/u)
    expect(JSON.stringify(result.manifest)).not.toContain(URL_OLD)
    expect(JSON.stringify(result.manifest)).not.toContain(OLD_SECRET)
    expect(JSON.stringify(result.manifest)).not.toContain('Authorization')
    const allSanitized =
      [...result.entries.values()].map(allText).join('\n') + JSON.stringify(result.manifest)
    for (const sentinel of [
      OLD_SECRET,
      URL_OLD,
      URL_OLD.split('@')[0] ?? '',
      'sentinel-url-password',
      'sentinel-query-token',
      'fragment-sentinel',
      'sentinel-authorization-header',
      PARAM_TOKEN,
    ]) {
      expect(allSanitized).not.toContain(sentinel)
      expect(JSON.stringify(result.operationHistory)).not.toContain(sentinel)
      expect(log.mock.calls.flat().join('\n')).not.toContain(sentinel)
    }
    const record = h.store.records.get(WEBHOOK_DELIVERY_RECORD_KEY)
    expect(record).toMatchObject({ kind: 'grant', payload: { version: 1 } })
    const payload = record?.payload as {
      version: number
      deliveries: Record<string, Record<string, unknown>>
      redactionRegistry: string[]
    }
    const stored = payload.deliveries[result.manifest.webhooks[0]?.deliveryRef ?? '']
    expect(stored).toMatchObject({
      url: URL_OLD,
      secret: OLD_SECRET,
      clusterId: 'home',
      bankId: 'bank-1',
      webhookId: 'wh-1',
      httpConfig: {
        method: 'POST',
        timeout_seconds: 20,
        headers: { Authorization: AUTH_HEADER },
        params: { api_token: PARAM_TOKEN },
      },
    })
    expect(payload.redactionRegistry).toEqual(
      expect.arrayContaining([
        OLD_SECRET,
        URL_OLD,
        AUTH_HEADER,
        PARAM_TOKEN,
        'sentinel-url-password',
      ]),
    )
    expect(JSON.stringify(result.entries)).not.toContain('redactionRegistry')
    // Staging files written from sanitized entries contain no sentinel.
    const staging = tempDir()
    for (const [path, bytes] of result.entries) {
      const target = join(staging, ...path.split('/'))
      mkdirSync(join(target, '..'), { recursive: true })
      writeFileSync(target, bytes)
    }
    for (const path of ['manifest.json', 'data/async_operations.json']) {
      expect(readFileSync(join(staging, ...path.split('/')), 'utf8')).not.toContain(OLD_SECRET)
    }
  })

  it('survives delivery, rotation and deletion while old and new sentinels stay absent and refs change only on changed config', async () => {
    const h = sidecar()
    const first = await sanitizeTransferBackup({
      entries: fullArchive({
        webhooks: [webhookRow()],
        operations: [
          operationRow('completed', {
            operation_id: 'op-old',
            result_metadata: {
              last_status_code: 500,
              last_response_body: JSON.stringify({
                secret: OLD_SECRET,
                message: `nested copy ${URL_OLD}`,
                last_response_body: JSON.stringify({
                  http_config: { headers: { Authorization: AUTH_HEADER } },
                }),
              }),
            },
            error_message: `could not deliver to ${URL_OLD} with ${OLD_SECRET}`,
          }),
        ],
      }),
      bankId: 'bank-1',
      clusterId: 'home',
      sidecar: h.sidecar,
    })
    const oldRef = first.manifest.webhooks[0]?.deliveryRef
    expect(oldRef).toBeDefined()
    expect(JSON.stringify(first.entries)).not.toContain(OLD_SECRET)

    const rotated = await sanitizeTransferBackup({
      entries: fullArchive({
        webhooks: [
          webhookRow({
            secret: NEW_SECRET,
            url: URL_NEW,
            http_config: { method: 'POST', timeout_seconds: 20, headers: {}, params: {} },
          }),
        ],
        operations: [
          operationRow('pending', {
            operation_id: 'op-new',
            task_payload: JSON.stringify({
              type: 'webhook_delivery',
              operation_id: 'op-new',
              event_id: 'evt-new',
              bank_id: 'bank-1',
              url: URL_NEW,
              secret: NEW_SECRET,
              event_type: 'retain.completed',
              payload: JSON.stringify({ nested: [{ authorization: AUTH_HEADER }] }),
              webhook_id: 'wh-1',
              http_config: { headers: { Authorization: AUTH_HEADER }, params: {} },
            }),
          }),
          operationRow('completed', {
            operation_id: 'op-old-2',
            error_message: `retired ${OLD_SECRET} and new ${NEW_SECRET}`,
          }),
        ],
      }),
      bankId: 'bank-1',
      clusterId: 'home',
      sidecar: h.sidecar,
    })
    const newRef = rotated.manifest.webhooks[0]?.deliveryRef
    expect(newRef).not.toBe(oldRef)
    const unchanged = await sanitizeTransferBackup({
      entries: fullArchive({
        webhooks: [
          webhookRow({
            secret: NEW_SECRET,
            url: URL_NEW,
            http_config: { method: 'POST', timeout_seconds: 20, headers: {}, params: {} },
          }),
        ],
      }),
      bankId: 'bank-1',
      clusterId: 'home',
      sidecar: h.sidecar,
    })
    expect(unchanged.manifest.webhooks[0]?.deliveryRef).toBe(newRef)

    const deleted = await sanitizeTransferBackup({
      entries: fullArchive({
        webhooks: [],
        operations: [
          operationRow('processing', {
            operation_id: 'op-retired',
            task_payload: {
              type: 'webhook_delivery',
              operation_id: 'op-retired',
              event_id: 'evt-retired',
              bank_id: 'bank-1',
              url: URL_OLD,
              secret: OLD_SECRET,
              event_type: 'retain.completed',
              payload: JSON.stringify({ copy: NEW_SECRET }),
              webhook_id: 'wh-1',
              http_config: { method: 'POST', timeout_seconds: 20, headers: {}, params: {} },
            },
          }),
        ],
      }),
      bankId: 'bank-1',
      clusterId: 'home',
      sidecar: h.sidecar,
    })
    expect(deleted.manifest.webhooks).toEqual([])
    const payload = h.store.records.get(WEBHOOK_DELIVERY_RECORD_KEY)?.payload as {
      deliveries: Record<string, unknown>
      redactionRegistry: string[]
    }
    expect(payload.deliveries[oldRef ?? '']).toBeDefined()
    expect(payload.deliveries[newRef ?? '']).toBeDefined()
    expect(payload.redactionRegistry).toEqual(
      expect.arrayContaining([OLD_SECRET, NEW_SECRET, URL_OLD, URL_NEW, AUTH_HEADER]),
    )
    for (const result of [first, rotated, deleted]) {
      const output =
        [...result.entries.values()].map(allText).join('\n') +
        JSON.stringify(result.manifest) +
        allText(result.operationHistoryBytes)
      for (const sentinel of [
        OLD_SECRET,
        NEW_SECRET,
        URL_OLD,
        URL_NEW,
        AUTH_HEADER,
        PARAM_TOKEN,
        'sentinel-url-password',
        'sentinel-query-token',
        'sentinel-rotated-query',
        'fragment-sentinel',
      ]) {
        expect(output).not.toContain(sentinel)
      }
    }
    expect(allText(deleted.operationHistoryBytes)).toContain('evt-retired')
  })

  it('moves pending and processing rows into the checksummed inert artifact while finished rows stay redacted history', async () => {
    const h = sidecar()
    const existing: OperationHistoryArtifact = {
      schemaVersion: 1,
      entries: [
        {
          operationId: 'op-existing',
          bankId: 'bank-1',
          taskType: 'webhook_delivery',
          status: 'processing',
          createdAt: '2026-12-29T00:00:00Z',
          updatedAt: '2026-12-29T00:01:00Z',
          completedAt: null,
          attempts: 2,
          webhookId: 'wh-1',
          eventId: 'evt-existing',
          summary: { errorMessage: 'previous safe summary' },
        },
      ],
    }
    const result = await sanitizeTransferBackup({
      entries: fullArchive({
        webhooks: [webhookRow()],
        operations: [
          operationRow('pending', {
            operation_id: 'op-pending',
            retry_count: 0,
            error_message: `waiting on ${OLD_SECRET}`,
            result_metadata: {
              last_response_body: JSON.stringify({
                message: 'pending-safe',
                secret: OLD_SECRET,
              }),
            },
          }),
          operationRow('processing', { operation_id: 'op-processing', retry_count: 4 }),
          operationRow('completed', {
            operation_id: 'op-finished',
            error_message: `done ${OLD_SECRET}`,
            result_metadata: { last_response_body: URL_OLD },
          }),
          operationRow('failed', { operation_id: 'op-failed' }),
        ],
      }),
      bankId: 'bank-1',
      clusterId: 'home',
      sidecar: h.sidecar,
      existingOperationHistory: existing,
    })
    const finished = JSON.parse(
      new TextDecoder().decode(result.entries.get('data/async_operations.json')),
    ) as Array<Record<string, unknown>>
    expect(finished.map((row) => row.operation_id)).toEqual(['op-finished', 'op-failed'])
    expect(finished.every((row) => !('task_payload' in row))).toBe(true)
    expect(finished[0]?.status).toBe('completed')
    expect(JSON.stringify(finished)).not.toContain(OLD_SECRET)
    expect(JSON.stringify(finished)).not.toContain(URL_OLD)
    expect(JSON.stringify(finished)).toContain(REDACTION_MARKER)

    const artifact = parseOperationHistoryArtifact(result.operationHistoryBytes)
    expect(artifact.schemaVersion).toBe(1)
    expect(artifact.entries.map((entry) => entry.operationId)).toEqual([
      'op-existing',
      'op-pending',
      'op-processing',
    ])
    expect(artifact.entries.find((entry) => entry.operationId === 'op-pending')).toMatchObject({
      status: 'pending',
      taskType: 'webhook_delivery',
      attempts: 1,
      webhookId: 'wh-1',
      eventId: 'evt-1',
      createdAt: '2026-12-30T09:10:00Z',
      updatedAt: '2026-12-30T09:11:00Z',
      completedAt: null,
      summary: {
        errorMessage: `waiting on ${REDACTION_MARKER}`,
        resultMetadata: { last_response_body: '{"message":"pending-safe"}' },
      },
    })
    expect(artifact.entries.find((entry) => entry.operationId === 'op-processing')).toMatchObject({
      status: 'processing',
      attempts: 5,
    })
    expect(JSON.stringify(artifact)).not.toContain(OLD_SECRET)
    expect(JSON.stringify(artifact)).not.toContain(URL_OLD)
    expect(JSON.stringify(artifact)).not.toContain('task_payload')
    expect(result.manifest.operationHistory).toMatchObject({
      schemaVersion: 1,
      file: OPERATION_HISTORY_ARTIFACT_FILE,
      count: 3,
    })
    expect(result.manifest.operationHistory.checksum).toMatch(/^[a-f0-9]{64}$/u)
    expect(result.checksums['data/async_operations.json']).toMatch(/^[a-f0-9]{64}$/u)

    // Re-exporting the restored profile carries converted entries once, without duplicates.
    const reexported = await sanitizeTransferBackup({
      entries: fullArchive({
        webhooks: [],
        operations: [operationRow('completed', { operation_id: 'op-finished' })],
      }),
      bankId: 'bank-1',
      clusterId: 'home',
      sidecar: h.sidecar,
      existingOperationHistory: result.operationHistory,
    })
    expect(reexported.operationHistory.entries.map((entry) => entry.operationId)).toEqual([
      'op-existing',
      'op-pending',
      'op-processing',
    ])
  })

  it('fails closed on unknown webhook/operation fields, unknown task types, and unclassified or binary hits without echoing secrets', async () => {
    const h = sidecar()
    const base = { bankId: 'bank-1', clusterId: 'home', sidecar: h.sidecar }
    await expect(
      sanitizeTransferBackup({
        ...base,
        entries: fullArchive({ webhooks: [webhookRow({ unknown_field: OLD_SECRET })] }),
      }),
    ).rejects.toMatchObject({
      code: 'unknown-webhook-field',
      path: 'webhooks.json[0].unknown_field',
      opaqueRef: 'wh-1',
    })
    try {
      await sanitizeTransferBackup({
        ...base,
        entries: fullArchive({ webhooks: [webhookRow({ unknown_field: OLD_SECRET })] }),
      })
    } catch (error) {
      expect(String((error as Error).message)).not.toContain(OLD_SECRET)
    }
    await expect(
      sanitizeTransferBackup({
        ...base,
        entries: fullArchive({
          operations: [operationRow('completed', { unknown_row_field: 'x' })],
        }),
      }),
    ).rejects.toMatchObject({ code: 'unknown-operation-field' })
    await expect(
      sanitizeTransferBackup({
        ...base,
        entries: fullArchive({
          operations: [operationRow('completed', { operation_type: 'mystery_task' })],
        }),
      }),
    ).rejects.toMatchObject({ code: 'unknown-operation-type' })
    await expect(
      sanitizeTransferBackup({
        ...base,
        entries: fullArchive({
          webhooks: [webhookRow({ http_config: { headers: {}, unknown_http: true } })],
        }),
      }),
    ).rejects.toMatchObject({ code: 'unknown-http-config-field' })

    const unclassified = new Map(fullArchive({ webhooks: [webhookRow()] }))
    unclassified.set(
      'documents/000000.json',
      encoder.encode(JSON.stringify({ id: 'doc-1', text: `leaked ${OLD_SECRET}` })),
    )
    await expect(sanitizeTransferBackup({ ...base, entries: unclassified })).rejects.toMatchObject({
      code: 'unclassified-sentinel-hit',
    })

    const binary = new Map(fullArchive({ webhooks: [webhookRow()] }))
    binary.set('blobs/000000.bin', encoder.encode(`prefix ${OLD_SECRET} suffix`))
    await expect(sanitizeTransferBackup({ ...base, entries: binary })).rejects.toMatchObject({
      code: 'binary-sentinel-hit',
    })
    try {
      await sanitizeTransferBackup({ ...base, entries: binary })
    } catch (error) {
      expect(String((error as Error).message)).not.toContain(OLD_SECRET)
    }
    expect(SanitizerError).toBeTypeOf('function')
  })

  it('recursively classifies JSON-encoded operation errors and result bodies on a first export without current webhooks', async () => {
    const h = sidecar()
    const retired = 'synthetic-history-secret'
    const retiredBody = 'synthetic-history-body-secret'
    const result = await sanitizeTransferBackup({
      entries: fullArchive({
        webhooks: [],
        operations: [
          operationRow('completed', {
            operation_id: 'op-json-error',
            error_message: JSON.stringify({ secret: retired, message: 'provider failed' }),
            result_metadata: {
              last_status_code: 502,
              last_response_body: JSON.stringify({
                ok: true,
                secret: retiredBody,
                message: 'upstream failed',
              }),
            },
          }),
        ],
      }),
      bankId: 'bank-1',
      clusterId: 'home',
      sidecar: h.sidecar,
    })
    const output = [...result.entries.values()].map(allText).join('\n')
    expect(output).not.toContain(retired)
    expect(output).not.toContain(retiredBody)
    expect(result.entries.has('webhooks.json')).toBe(false)
    const payload = h.store.records.get(WEBHOOK_DELIVERY_RECORD_KEY)?.payload as {
      redactionRegistry: string[]
    }
    expect(payload.redactionRegistry).toEqual(expect.arrayContaining([retired, retiredBody]))
    const ops = JSON.parse(
      new TextDecoder().decode(result.entries.get('data/async_operations.json')),
    ) as Array<Record<string, unknown>>
    expect(JSON.parse(String(ops[0]?.error_message))).toEqual({ message: 'provider failed' })
    expect(ops[0]?.result_metadata).toEqual({
      last_status_code: 502,
      last_response_body: JSON.stringify({ ok: true, message: 'upstream failed' }),
    })

    await expect(
      sanitizeTransferBackup({
        entries: fullArchive({
          webhooks: [],
          operations: [
            operationRow('completed', {
              operation_id: 'op-unknown-error',
              error_message: JSON.stringify({ unknown_nested: { secret: retired } }),
            }),
          ],
        }),
        bankId: 'bank-1',
        clusterId: 'home',
        sidecar: sidecar().sidecar,
      }),
    ).rejects.toMatchObject({ code: 'unknown-operation-field' })
    await expect(
      sanitizeTransferBackup({
        entries: fullArchive({
          webhooks: [],
          operations: [
            operationRow('completed', {
              operation_id: 'op-unknown-result',
              result_metadata: { last_response_body: JSON.stringify({ unknown_key: 'x' }) },
            }),
          ],
        }),
        bankId: 'bank-1',
        clusterId: 'home',
        sidecar: sidecar().sidecar,
      }),
    ).rejects.toMatchObject({ code: 'unknown-operation-field' })
  })

  it('classifies current Hindsight operation types and their safe result metadata', async () => {
    const h = sidecar()
    const result = await sanitizeTransferBackup({
      entries: fullArchive({
        webhooks: [],
        operations: [
          operationRow('completed', {
            operation_id: 'op-refresh',
            operation_type: 'refresh_mental_model',
            task_payload: { type: 'refresh_mental_model', bank_id: 'bank-1' },
            result_metadata: {
              name: 'Page',
              outcome: 'content_written',
              content_len: 10,
              based_on_counts: { world: 0, 'mental-models': 0 },
              delta_ops_applied: 1,
              delta_ops_skipped: 0,
              populated_content: 'safe page content',
              filename: 'page.md',
              detail: { custom_runtime_field: { nested: true } },
            },
          }),
          operationRow('completed', {
            operation_id: 'op-retain',
            operation_type: 'retain',
            task_payload: { type: 'retain', bank_id: 'bank-1', contents: [] },
            result_metadata: {
              progress: { stage: 'storing', processed: 1, detail: { facts_committed: 2 } },
              document_events: [
                {
                  kind: 'consolidation',
                  observations_created: { ids: ['obs-1'], count: 1 },
                },
              ],
              original_filename: 'note.md',
            },
          }),
          operationRow('completed', {
            operation_id: 'op-file',
            operation_type: 'file_convert_retain',
            task_payload: { type: 'file_convert_retain', bank_id: 'bank-1' },
            result_metadata: { document_id: 'doc-1', original_filename: 'note.md' },
          }),
          operationRow('completed', {
            operation_id: 'op-webhook-retry',
            operation_type: 'webhook_delivery',
            result_metadata: {
              last_status_code: null,
              last_response_body: '',
              last_attempt_at: '2026-12-30T09:10:00Z',
              last_retry_error: 'request timed out',
            },
          }),
        ],
      }),
      bankId: 'bank-1',
      clusterId: 'home',
      sidecar: h.sidecar,
    })
    const ops = JSON.parse(
      new TextDecoder().decode(result.entries.get('data/async_operations.json')),
    ) as Array<Record<string, unknown>>
    expect(ops.map((row) => row.operation_id)).toEqual([
      'op-refresh',
      'op-retain',
      'op-file',
      'op-webhook-retry',
    ])
    expect(ops.every((row) => row.task_payload === undefined)).toBe(true)
    expect(ops[1]?.result_metadata).toMatchObject({
      progress: { stage: 'storing', detail: { facts_committed: 2 } },
      original_filename: 'note.md',
    })
    expect(ops[0]?.result_metadata).toMatchObject({
      filename: 'page.md',
      detail: { custom_runtime_field: { nested: true } },
    })
    expect(ops[3]?.result_metadata).toMatchObject({
      last_retry_error: 'request timed out',
      last_attempt_at: '2026-12-30T09:10:00Z',
    })
    const built = buildGeneration({
      banks: [{ bankId: 'bank-1', sanitized: result }],
      writerNodeId: 'pc-1',
      writerGeneration: 1,
    })
    expect(() => validateGenerationForPublication(built.files, { sentinels: [] })).not.toThrow()
  })

  it('collects secrets from non-webhook operation payloads and keeps them out of the generation guard path', async () => {
    const h = sidecar()
    const payloadSecret = 'sentinel-retain-task-secret'
    const payloadUrl =
      'https://owner:sentinel-retain-password@hooks.example.test/hook?token=sentinel-retain-query'
    const payloadToken = 'sentinel-retain-api-token'
    const result = await sanitizeTransferBackup({
      entries: fullArchive({
        webhooks: [],
        operations: [
          operationRow('completed', {
            operation_id: 'op-retain',
            operation_type: 'retain',
            task_payload: {
              type: 'retain',
              content: 'ordinary memory content',
              secret: payloadSecret,
              nested: JSON.stringify({
                url: payloadUrl,
                api_token: payloadToken,
              }),
            },
            error_message: `retain failed with ${payloadSecret} and ${payloadUrl}`,
            result_metadata: { message: `result copy ${payloadSecret}` },
          }),
        ],
      }),
      bankId: 'bank-1',
      clusterId: 'home',
      sidecar: h.sidecar,
    })
    const output = [...result.entries.values()].map((bytes) => allText(bytes)).join('\n')
    for (const secret of [payloadSecret, payloadUrl, payloadToken, 'sentinel-retain-password']) {
      expect(output).not.toContain(secret)
    }
    expect(output).toContain(REDACTION_MARKER)
    const registry = (await h.sidecar.readPayload()).redactionRegistry
    expect(registry).toEqual(
      expect.arrayContaining([
        payloadSecret,
        payloadUrl,
        payloadToken,
        'sentinel-retain-password',
        'sentinel-retain-query',
      ]),
    )
    const built = buildGeneration({
      banks: [{ bankId: 'bank-1', sanitized: result }],
      writerNodeId: 'pc-1',
      writerGeneration: 1,
    })
    expect(() =>
      validateGenerationForPublication(built.files, { sentinels: registry }),
    ).not.toThrow()
    const tampered = new Map(built.files)
    const operationsPath = [...tampered.keys()].find((path) =>
      path.endsWith('/data/async_operations.json'),
    )
    if (operationsPath === undefined) throw new Error('missing sanitized operations path')
    const rows = JSON.parse(new TextDecoder().decode(tampered.get(operationsPath))) as Array<
      Record<string, unknown>
    >
    rows[0] = { ...rows[0], result_metadata: { message: payloadSecret } }
    tampered.set(operationsPath, encoder.encode(JSON.stringify(rows)))
    expect(() => validateGenerationForPublication(tampered, { sentinels: registry })).toThrowError(
      expect.objectContaining({ code: 'sentinel-hit' }),
    )
  })

  it('strips URL userinfo/query components from operation result and error JSON without webhook or task payload', async () => {
    const h = sidecar()
    const token = 'sentinel-result-url-token'
    const secretUrl = `https://owner:sentinel-result-url-password@hooks.example.test/path?token=${token}`
    const result = await sanitizeTransferBackup({
      entries: fullArchive({
        webhooks: [],
        operations: [
          operationRow('completed', {
            operation_id: 'op-result-url',
            operation_type: 'retain',
            task_payload: undefined,
            result_metadata: { url: secretUrl, message: `copy ${token}` },
            error_message: JSON.stringify({ url: secretUrl, message: `error ${token}` }),
          }),
        ],
      }),
      bankId: 'bank-1',
      clusterId: 'home',
      sidecar: h.sidecar,
    })
    const output = [...result.entries.values()].map((bytes) => allText(bytes)).join('\n')
    for (const value of [secretUrl, token, 'sentinel-result-url-password']) {
      expect(output).not.toContain(value)
    }
    const registry = (await h.sidecar.readPayload()).redactionRegistry
    expect(registry).toEqual(
      expect.arrayContaining([secretUrl, token, 'sentinel-result-url-password']),
    )
    const built = buildGeneration({
      banks: [{ bankId: 'bank-1', sanitized: result }],
      writerNodeId: 'pc-1',
      writerGeneration: 1,
    })
    expect(() =>
      validateGenerationForPublication(built.files, { sentinels: registry }),
    ).not.toThrow()
  })
})
