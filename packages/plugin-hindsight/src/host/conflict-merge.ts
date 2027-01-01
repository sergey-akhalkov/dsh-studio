/** Automatic unique-document conflict merge over filtered document-only archives. */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { type ArchiveEntries, packArchive } from './export-zip.js'

export type ConflictMergeStatus = 'merged' | 'nothing-to-merge' | 'failed'

export interface ConflictMergeSkipCounts {
  readonly inCommonAncestor: number
  readonly inWinner: number
  readonly deleted: number
  readonly invalid: number
}

export interface ConflictMergeResult {
  readonly status: ConflictMergeStatus
  readonly documentIds: readonly string[]
  readonly skipped: ConflictMergeSkipCounts
  readonly importedDocuments: number
  readonly archiveBytes?: Uint8Array
  readonly retainedLoserArchive?: string
  readonly error?: string
  readonly manualQueueRequired: false
}

export interface HindsightDocumentMergeApi {
  importDocuments(input: {
    readonly bankId: string
    readonly archive: Uint8Array
    readonly documentConflict: 'skip'
  }): Promise<{ readonly documentsImported?: number } & Record<string, unknown>>
}

export interface ConflictMergeOptions {
  readonly bankId: string
  readonly loser: ArchiveEntries
  readonly winner: ArchiveEntries
  readonly commonAncestor?: ArchiveEntries
  readonly api?: HindsightDocumentMergeApi
  readonly quarantineDir?: string
  readonly generationId?: string | number
  readonly now?: () => Date
  readonly log?: (line: string) => void
}

interface ParsedDocument {
  readonly id: string
  readonly document: Record<string, unknown>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function documentIsDeleted(document: Record<string, unknown>): boolean {
  return (
    document.deleted === true ||
    document.is_deleted === true ||
    document.deleted_at === true ||
    (typeof document.deleted_at === 'string' && document.deleted_at.trim() !== '') ||
    document.status === 'deleted' ||
    document.deleted === 'true'
  )
}

function parseDocuments(entries: ArchiveEntries, what: string): ParsedDocument[] {
  const documents: ParsedDocument[] = []
  for (const path of [...entries.keys()].sort()) {
    if (!path.startsWith('documents/') || !path.endsWith('.json')) continue
    const bytes = entries.get(path)
    if (bytes === undefined) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(new TextDecoder().decode(bytes)) as unknown
    } catch (error) {
      throw new Error(`${what} document ${path} is not valid JSON`, { cause: error })
    }
    const items = Array.isArray(parsed) ? parsed : [parsed]
    for (const item of items) {
      if (!isRecord(item) || typeof item.id !== 'string' || item.id === '') {
        throw new Error(`${what} document ${path} has no stable document id`)
      }
      documents.push({ id: item.id, document: item })
    }
  }
  return documents
}

function documentIndex(
  entries: ArchiveEntries,
  what: string,
): Map<string, Record<string, unknown>> {
  return new Map(parseDocuments(entries, what).map((entry) => [entry.id, entry.document]))
}

function encodeJson(value: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(value, null, 2))
}

function filterUniqueDocuments(options: {
  readonly bankId: string
  readonly loser: ArchiveEntries
  readonly winner: ArchiveEntries
  readonly commonAncestor?: ArchiveEntries
  readonly now: () => Date
}): {
  readonly entries: Map<string, Uint8Array>
  readonly documentIds: string[]
  readonly skipped: ConflictMergeSkipCounts
} {
  const loserDocs = parseDocuments(options.loser, 'loser')
  const winnerIds = new Set(documentIndex(options.winner, 'winner').keys())
  const ancestorIds = new Set(
    options.commonAncestor === undefined
      ? []
      : documentIndex(options.commonAncestor, 'common ancestor').keys(),
  )
  const skipped = {
    inCommonAncestor: 0,
    inWinner: 0,
    deleted: 0,
    invalid: 0,
  }
  const selected: ParsedDocument[] = []
  const selectedIds = new Set<string>()
  for (const entry of loserDocs) {
    if (documentIsDeleted(entry.document)) {
      skipped.deleted += 1
      continue
    }
    if (ancestorIds.has(entry.id)) {
      skipped.inCommonAncestor += 1
      continue
    }
    if (winnerIds.has(entry.id)) {
      skipped.inWinner += 1
      continue
    }
    if (selectedIds.has(entry.id)) {
      skipped.invalid += 1
      continue
    }
    selectedIds.add(entry.id)
    selected.push(entry)
  }
  const entries = new Map<string, Uint8Array>()
  const manifest = {
    schema_version: 1,
    source_bank_id: options.bankId,
    exported_at: options.now().toISOString(),
    archive_type: 'bank',
    document_count: selected.length,
    fact_count: 0,
    observation_count: 0,
    mental_model_count: 0,
    knowledge_page_count: 0,
    directive_count: 0,
    webhook_count: 0,
    attachment_count: 0,
    operation_count: 0,
    includes_history: false,
    scope: { data: true, bank_config: false, history: false },
  }
  entries.set('manifest.json', encodeJson(manifest))
  selected.forEach((entry, index) => {
    entries.set(`documents/${String(index).padStart(6, '0')}.json`, encodeJson(entry.document))
  })
  return { entries, documentIds: selected.map((entry) => entry.id), skipped }
}

/** Retain only an already-sanitized losing archive in quarantine. */
export function retainSanitizedLosingArchive(
  quarantineDir: string,
  bankId: string,
  sanitizedLoserEntries: ArchiveEntries,
  generationId?: string | number,
): string {
  const directory = resolve(quarantineDir)
  mkdirSync(directory, { recursive: true })
  const suffix =
    generationId === undefined ? '' : `-${String(generationId).replace(/[^A-Za-z0-9._-]/gu, '_')}`
  const path = join(directory, `${bankId.replace(/[^A-Za-z0-9._-]/gu, '_')}-loser${suffix}.zip`)
  writeFileSync(path, packArchive(sanitizedLoserEntries))
  return path
}

/**
 * Import only provably new, non-deleted documents from a sanitized loser
 * archive with `document_conflict=skip`. Serving is never blocked by a merge
 * failure and no manual resolution queue is created.
 */
export async function reconcileConflictMerge(
  options: ConflictMergeOptions,
): Promise<ConflictMergeResult> {
  let retainedLoserArchive: string | undefined
  try {
    if (options.quarantineDir !== undefined) {
      const retainedEntries = new Map<string, Uint8Array>()
      for (const [path, bytes] of options.loser) {
        if (path === 'manifest.json' || (path.startsWith('documents/') && path.endsWith('.json'))) {
          retainedEntries.set(path, bytes)
        }
      }
      retainedLoserArchive = retainSanitizedLosingArchive(
        options.quarantineDir,
        options.bankId,
        retainedEntries,
        options.generationId,
      )
    }
    const filtered = filterUniqueDocuments({
      bankId: options.bankId,
      loser: options.loser,
      winner: options.winner,
      ...(options.commonAncestor === undefined ? {} : { commonAncestor: options.commonAncestor }),
      now: options.now ?? (() => new Date()),
    })
    if (filtered.documentIds.length === 0) {
      return {
        status: 'nothing-to-merge',
        documentIds: [],
        skipped: filtered.skipped,
        importedDocuments: 0,
        manualQueueRequired: false,
        ...(retainedLoserArchive === undefined ? {} : { retainedLoserArchive }),
      }
    }
    if (options.api === undefined) {
      throw new Error('Hindsight document merge API is unavailable')
    }
    const archiveBytes = packArchive(filtered.entries)
    const response = await options.api.importDocuments({
      bankId: options.bankId,
      archive: archiveBytes,
      documentConflict: 'skip',
    })
    if (
      typeof response.documentsImported !== 'number' ||
      !Number.isFinite(response.documentsImported) ||
      response.documentsImported < 0
    ) {
      throw new Error('Hindsight merge operation did not report the imported document count')
    }
    const imported = response.documentsImported
    options.log?.(
      `automatic conflict merge for bank ${options.bankId}: ${imported} unique document(s)`,
    )
    return {
      status: 'merged',
      documentIds: filtered.documentIds,
      skipped: filtered.skipped,
      importedDocuments: imported,
      archiveBytes,
      manualQueueRequired: false,
      ...(retainedLoserArchive === undefined ? {} : { retainedLoserArchive }),
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'automatic merge failed'
    options.log?.(`automatic conflict merge failed for bank ${options.bankId}: ${message}`)
    return {
      status: 'failed',
      documentIds: [],
      skipped: { inCommonAncestor: 0, inWinner: 0, deleted: 0, invalid: 0 },
      importedDocuments: 0,
      error: message,
      manualQueueRequired: false,
      ...(retainedLoserArchive === undefined ? {} : { retainedLoserArchive }),
    }
  }
}

/** HTTP adapter for document-only merge import with `document_conflict=skip`. */
export function createHttpDocumentMergeApi(
  apiUrl: string,
  fetchImpl: typeof fetch = fetch,
): HindsightDocumentMergeApi {
  const base = apiUrl.replace(/\/+$/u, '')
  return {
    async importDocuments(input) {
      const form = new FormData()
      form.append(
        'file',
        new Blob([input.archive as unknown as BlobPart], { type: 'application/zip' }),
        'conflict-merge.zip',
      )
      const query = new URLSearchParams({
        mode: 'merge',
        document_conflict: input.documentConflict,
      })
      const response = await fetchImpl(
        `${base}/v1/default/banks/${encodeURIComponent(input.bankId)}/transfer/import?${query.toString()}`,
        {
          method: 'POST',
          body: form,
          signal: AbortSignal.timeout(120_000),
        },
      )
      if (!response.ok) {
        throw new Error(`Hindsight document merge import answered HTTP ${response.status}`)
      }
      let parsed: unknown = {}
      try {
        parsed = await response.json()
      } catch {
        // A successful import with no JSON body still imports the unique documents.
      }
      const record = isRecord(parsed) ? parsed : {}
      const operationId =
        typeof record.operation_id === 'string' && record.operation_id !== ''
          ? record.operation_id
          : undefined
      if (operationId === undefined) {
        const result = isRecord(record.result_metadata) ? record.result_metadata : record
        const imported = result.documents_imported
        return {
          ...record,
          ...(typeof imported === 'number' ? { documentsImported: imported } : {}),
        }
      }
      const deadline = Date.now() + 120_000
      for (;;) {
        const statusResponse = await fetchImpl(
          `${base}/v1/default/banks/${encodeURIComponent(input.bankId)}/operations/${encodeURIComponent(operationId)}`,
          {
            headers: { accept: 'application/json' },
            signal: AbortSignal.timeout(15_000),
          },
        )
        if (!statusResponse.ok) {
          throw new Error(
            `Hindsight document merge operation status answered HTTP ${statusResponse.status}`,
          )
        }
        const parsedStatus: unknown = await statusResponse.json().catch(() => ({}))
        const statusRecord = isRecord(parsedStatus) ? parsedStatus : {}
        if (statusRecord.status === 'completed') {
          const result = isRecord(statusRecord.result_metadata)
            ? statusRecord.result_metadata
            : statusRecord
          const imported = result.documents_imported
          return {
            ...record,
            ...(typeof imported === 'number' ? { documentsImported: imported } : {}),
          }
        }
        if (statusRecord.status === 'failed' || statusRecord.status === 'cancelled') {
          throw new Error(`Hindsight document merge operation ${String(statusRecord.status)}`)
        }
        if (Date.now() >= deadline) {
          throw new Error('Hindsight document merge operation timed out')
        }
        await new Promise<void>((resolve) => setTimeout(resolve, 250))
      }
    },
  }
}
