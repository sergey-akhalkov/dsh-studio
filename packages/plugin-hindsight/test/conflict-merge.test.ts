import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createHttpDocumentMergeApi,
  type HindsightDocumentMergeApi,
  reconcileConflictMerge,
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
  const directory = mkdtempSync(join(tmpdir(), 'dsh-hindsight-conflict-'))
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

function documentsArchive(
  bankId: string,
  documents: Record<string, unknown>[],
): Map<string, Uint8Array> {
  const entries = new Map<string, Uint8Array>()
  const manifest = {
    schema_version: 1,
    source_bank_id: bankId,
    exported_at: '2026-12-30T10:00:00Z',
    archive_type: 'bank',
    document_count: documents.length,
    fact_count: 0,
    observation_count: 0,
    mental_model_count: 0,
    knowledge_page_count: 0,
    directive_count: 0,
    webhook_count: 0,
    attachment_count: 0,
    includes_history: false,
    scope: { data: true, bank_config: true, history: false },
  }
  entries.set('manifest.json', encoder.encode(JSON.stringify(manifest)))
  documents.forEach((document, index) => {
    entries.set(
      `documents/${String(index).padStart(6, '0')}.json`,
      encoder.encode(JSON.stringify(document)),
    )
  })
  return entries
}

const SECRET = 'sentinel-conflict-secret'
const HOOK_URL =
  'https://owner:sentinel-conflict-password@hooks.example.test/hook?token=sentinel-conflict-query'

describe('automatic unique-document conflict merge', () => {
  it('imports only provably new unique documents, skips conflicts/deletions and keeps loser pages/config/webhooks out', async () => {
    const root = tempDir()
    const winner = documentsArchive('bank-1', [
      { id: 'doc-shared', original_text: 'winner version' },
      { id: 'doc-winner', original_text: 'only winner' },
    ])
    const commonAncestor = documentsArchive('bank-1', [
      { id: 'doc-shared', original_text: 'ancestor version' },
      { id: 'doc-deleted-by-winner', original_text: 'was in ancestor' },
    ])
    const rawLoser = documentsArchive('bank-1', [
      { id: 'doc-new', original_text: 'new unique document' },
      { id: 'doc-shared', original_text: 'loser conflicting edit' },
      { id: 'doc-deleted-by-winner', original_text: 'loser unchanged ancestor' },
      { id: 'doc-loser-deleted', deleted: true, original_text: 'deleted in loser' },
      { id: 'doc-winner', original_text: 'loser conflicting copy' },
    ])
    rawLoser.set(
      'banks.json',
      encoder.encode(JSON.stringify([{ bank_id: 'bank-1', config: 'loser' }])),
    )
    rawLoser.set('knowledge_pages.json', encoder.encode(JSON.stringify([{ id: 'loser-page' }])))
    rawLoser.set('mental_models.json', encoder.encode(JSON.stringify([{ id: 'loser-model' }])))
    rawLoser.set(
      'webhooks.json',
      encoder.encode(
        JSON.stringify([
          {
            id: 'wh-loser',
            bank_id: 'bank-1',
            url: HOOK_URL,
            secret: SECRET,
            event_types: ['retain.completed'],
            enabled: true,
            http_config: { method: 'POST', timeout_seconds: 30, headers: {}, params: {} },
            created_at: '2026-12-30T09:00:00Z',
            updated_at: '2026-12-30T09:00:00Z',
          },
        ]),
      ),
    )
    rawLoser.set('data/async_operations.json', encoder.encode('[]'))
    const sanitized = await sanitizeTransferBackup({
      entries: rawLoser,
      bankId: 'bank-1',
      clusterId: 'home',
      sidecar: new WebhookDeliverySidecar(new MemoryCredentialStore()),
    })

    const calls: Array<{ bankId: string; archive: Uint8Array; documentConflict: string }> = []
    const api: HindsightDocumentMergeApi = {
      async importDocuments(input) {
        calls.push(input)
        return { documentsImported: 1 }
      },
    }
    const result = await reconcileConflictMerge({
      bankId: 'bank-1',
      loser: sanitized.entries,
      winner,
      commonAncestor,
      api,
      quarantineDir: join(root, 'quarantine'),
      generationId: 'gen-loser',
      log: () => undefined,
    })
    expect(result.status).toBe('merged')
    expect(result.documentIds).toEqual(['doc-new'])
    expect(result.importedDocuments).toBe(1)
    expect(result.manualQueueRequired).toBe(false)
    expect(result.skipped).toEqual({
      inCommonAncestor: 2,
      inWinner: 1,
      deleted: 1,
      invalid: 0,
    })
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ bankId: 'bank-1', documentConflict: 'skip' })
    const importedEntries = unpackArchive(calls[0]?.archive ?? new Uint8Array())
    expect([...importedEntries.keys()].sort()).toEqual(['documents/000000.json', 'manifest.json'])
    expect(
      JSON.parse(new TextDecoder().decode(importedEntries.get('manifest.json'))),
    ).toMatchObject({
      source_bank_id: 'bank-1',
      archive_type: 'bank',
      document_count: 1,
      webhook_count: 0,
      scope: { data: true, bank_config: false, history: false },
    })
    const importedDoc = JSON.parse(
      new TextDecoder().decode(importedEntries.get('documents/000000.json')),
    ) as Record<string, unknown>
    expect(importedDoc).toMatchObject({ id: 'doc-new', original_text: 'new unique document' })
    const importedText = [...importedEntries.values()]
      .map((bytes) => new TextDecoder().decode(bytes))
      .join('\n')
    expect(importedText).not.toContain('doc-shared')
    expect(importedText).not.toContain('doc-deleted-by-winner')
    expect(importedText).not.toContain('loser-page')
    expect(importedText).not.toContain('loser-model')
    expect(importedText).not.toContain(SECRET)
    // The retained sanitized loser archive stays secret-free and does not enter shared state.
    const retained = readFileSync(result.retainedLoserArchive ?? '')
    const retainedEntries = unpackArchive(new Uint8Array(retained))
    expect(retainedEntries.has('webhooks.json')).toBe(false)
    const retainedText = [...retainedEntries.values()]
      .map((bytes) => new TextDecoder().decode(bytes))
      .join('\n')
    expect(retainedText).not.toContain(SECRET)
    expect(retainedText).not.toContain(HOOK_URL)
    expect(retainedText).not.toContain('redactionRegistry')
    // Winner memory is not mutated by reconciliation.
    expect(new TextDecoder().decode(winner.get('documents/000000.json'))).toContain(
      'winner version',
    )
  })

  it('isolates merge failure and reports no manual conflict queue while preserving the loser archive', async () => {
    const loser = documentsArchive('bank-1', [{ id: 'doc-new', original_text: 'unique' }])
    const winner = documentsArchive('bank-1', [{ id: 'doc-winner', original_text: 'winner' }])
    const result = await reconcileConflictMerge({
      bankId: 'bank-1',
      loser,
      winner,
      api: {
        async importDocuments() {
          throw new Error('Hindsight merge import failed')
        },
      },
      quarantineDir: tempDir(),
    })
    expect(result.status).toBe('failed')
    expect(result.error).toContain('merge import failed')
    expect(result.importedDocuments).toBe(0)
    expect(result.manualQueueRequired).toBe(false)
    expect(result.retainedLoserArchive).toBeDefined()
    expect('manualQueue' in result).toBe(false)
  })

  it('does not call import when no unique documents exist', async () => {
    const importDocuments = vi.fn()
    const winner = documentsArchive('bank-1', [{ id: 'doc-1', original_text: 'winner' }])
    const loser = documentsArchive('bank-1', [{ id: 'doc-1', original_text: 'loser' }])
    const result = await reconcileConflictMerge({
      bankId: 'bank-1',
      loser,
      winner,
      api: { importDocuments },
    })
    expect(result.status).toBe('nothing-to-merge')
    expect(importDocuments).not.toHaveBeenCalled()
  })

  it('uses the Hindsight document-only merge endpoint with document_conflict=skip', async () => {
    const fetchMock = vi.fn(
      async (_url: string | URL | Request, _init?: RequestInit) =>
        new Response(JSON.stringify({ result_metadata: { documents_imported: 2 } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    )
    const api = createHttpDocumentMergeApi(
      'http://127.0.0.1:8888',
      fetchMock as unknown as typeof fetch,
    )
    const response = await api.importDocuments({
      bankId: 'bank-1',
      archive: encoder.encode('zip-bytes'),
      documentConflict: 'skip',
    })
    expect(response.documentsImported).toBe(2)
    const [calledUrl, init] = fetchMock.mock.calls[0] ?? []
    const url = new URL(String(calledUrl))
    expect(url.pathname).toBe('/v1/default/banks/bank-1/transfer/import')
    expect(url.searchParams.get('mode')).toBe('merge')
    expect(url.searchParams.get('document_conflict')).toBe('skip')
    expect(url.searchParams.has('include_data')).toBe(false)
    expect(url.searchParams.has('include_bank_config')).toBe(false)
    expect(url.searchParams.has('include_history')).toBe(false)
    expect(url.searchParams.has('target_bank_id')).toBe(false)
    expect(init?.method).toBe('POST')
    const form = init?.body
    expect(form).toBeInstanceOf(FormData)
    expect((form as FormData).get('file')).toBeInstanceOf(Blob)
  })

  it('waits for an accepted merge operation to complete and propagates a failed operation', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request, _init?: RequestInit) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/transfer/import')) {
        return new Response(JSON.stringify({ operation_id: 'op-merge-1' }), {
          status: 202,
          headers: { 'content-type': 'application/json' },
        })
      }
      if (url.pathname.endsWith('/operations/op-merge-1')) {
        return new Response(
          JSON.stringify({
            status: 'completed',
            result_metadata: { documents_imported: 1 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      return new Response('{}', { status: 404 })
    })
    const api = createHttpDocumentMergeApi(
      'http://127.0.0.1:8888',
      fetchMock as unknown as typeof fetch,
    )
    const completed = await api.importDocuments({
      bankId: 'bank-1',
      archive: encoder.encode('zip-bytes'),
      documentConflict: 'skip',
    })
    expect(completed.documentsImported).toBe(1)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(new URL(String(fetchMock.mock.calls[1]?.[0])).pathname).toBe(
      '/v1/default/banks/bank-1/operations/op-merge-1',
    )

    const failedFetch = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/transfer/import')) {
        return new Response(JSON.stringify({ operation_id: 'op-merge-2' }), {
          status: 202,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response(JSON.stringify({ status: 'failed', error: 'boom' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    })
    const failedApi = createHttpDocumentMergeApi(
      'http://127.0.0.1:8888',
      failedFetch as unknown as typeof fetch,
    )
    await expect(
      failedApi.importDocuments({
        bankId: 'bank-1',
        archive: encoder.encode('zip-bytes'),
        documentConflict: 'skip',
      }),
    ).rejects.toThrow('Hindsight document merge operation failed')

    const winner = documentsArchive('bank-1', [{ id: 'doc-1', original_text: 'winner' }])
    const loser = documentsArchive('bank-1', [
      { id: 'doc-1', original_text: 'winner' },
      { id: 'doc-2', original_text: 'unique' },
    ])
    const result = await reconcileConflictMerge({
      bankId: 'bank-1',
      loser,
      winner,
      api: failedApi,
    })
    expect(result.status).toBe('failed')
    expect(result.importedDocuments).toBe(0)
  })
})
