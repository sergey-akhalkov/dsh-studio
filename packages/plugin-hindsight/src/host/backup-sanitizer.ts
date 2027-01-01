/** Fail-closed full-backup sanitizer: webhook split, history split and sentinel checks. */
import { createHash } from 'node:crypto'
import type { ArchiveEntries } from './export-zip.js'
import {
  canonicalJson,
  deliverySensitiveValues,
  normalizeHttpConfig,
  type WebhookDeliverySidecar,
  type WebhookHttpConfig,
  type WebhookSidecarError,
} from './webhook-delivery-sidecar.js'

export const OPERATION_HISTORY_ARTIFACT_FILE = 'operation-history.json'
export const OPERATION_HISTORY_SCHEMA_VERSION = 1
export const REDACTION_MARKER = '[REDACTED:webhook]'

export const FULL_TRANSFER_SCOPE = Object.freeze({
  includeData: true,
  includeBankConfig: true,
  includeHistory: true,
  includeAttachments: true,
})

const WEBHOOK_ROW_KEYS = new Set([
  'id',
  'bank_id',
  'url',
  'secret',
  'event_types',
  'enabled',
  'http_config',
  'created_at',
  'updated_at',
])

const WEBHOOK_TASK_PAYLOAD_KEYS = new Set([
  'type',
  'operation_id',
  'event_id',
  'bank_id',
  'url',
  'secret',
  'event_type',
  'payload',
  'webhook_id',
  'http_config',
])

const ASYNC_OPERATION_KEYS = new Set([
  'operation_id',
  'bank_id',
  'operation_type',
  'status',
  'created_at',
  'updated_at',
  'completed_at',
  'error_message',
  'result_metadata',
  'worker_id',
  'claimed_at',
  'retry_count',
  'task_payload',
  'next_retry_at',
  'serialization_key',
])

export const KNOWN_OPERATION_TYPES = new Set([
  'webhook_delivery',
  'export_bank',
  'export_documents',
  'import_bank',
  'import_documents',
  'clone_bank',
  'delete_documents',
  'consolidation',
  'mental_model_refresh',
  'refresh_mental_model',
  'observation_recompute',
  'recompute_observations',
  'graph_maintenance',
  'vector_index_maintenance',
  'retain',
  'batch_retain',
  'file_convert_retain',
  'reflect',
  'document_import',
  'bank_config_update',
  'knowledge_ingest',
  'knowledge_page_refresh',
  'refresh_mental_models',
  'run_consolidation',
])

const OPERATION_STATUSES = new Set(['pending', 'processing', 'completed', 'failed', 'cancelled'])
const LIVE_STATUSES = new Set(['pending', 'processing'])
export const WEBHOOK_RESULT_KEYS = new Set([
  'last_status_code',
  'last_response_body',
  'last_attempt_at',
  'last_retry_error',
])
export const OPERATION_RESULT_KEYS = new Set([
  'documents_imported',
  'facts_imported',
  'observations_imported',
  'mental_models_imported',
  'knowledge_pages_imported',
  'directives_imported',
  'attachments_imported',
  'operations_imported',
  'history_rows_imported',
  'processed',
  'imported',
  'skipped',
  'failed',
  'errors',
  'warnings',
  'message',
  'detail',
  'reason',
  'code',
  'status',
  'success',
  'count',
  'counts',
  'total',
  'result',
  'bank_id',
  'operation_id',
  'duration_ms',
  'progress',
  'at',
  'stage',
  'facts_committed',
  'document_events',
  'kind',
  'fact_id',
  'created_at',
  'document_id',
  'document_ids',
  'facts_added',
  'facts_removed',
  'observations_created',
  'observations_removed',
  'observations_updated',
  'ids',
  'unit_ids_count',
  'original_filename',
  'extraction_errors_count',
  'name',
  'outcome',
  'content_len',
  'failure_reason',
  'based_on_counts',
  'world',
  'opinion',
  'directives',
  'experience',
  'observation',
  'mental-models',
  'mental_model_id',
  'delta_ops_applied',
  'delta_ops_skipped',
  'populated_content',
])
export const ERROR_JSON_KEYS = new Set([
  'message',
  'error',
  'detail',
  'reason',
  'code',
  'status',
  'ok',
  'last_response_body',
])

const ALLOWLISTED_REDACTION_FILES = new Set([
  'data/async_operations.json',
  'history/audit_log.json',
  'history/llm_requests.json',
  'mental_model_history.json',
])

const SENSITIVE_KEY_PATTERN =
  /(?:secret|token|password|passwd|authorization|api[_-]?key|credential|cookie)/iu

function isSensitiveKey(key: string): boolean {
  return key === 'url' || key === 'secret' || SENSITIVE_KEY_PATTERN.test(key)
}

export type SanitizerErrorCode =
  | 'invalid-backup'
  | 'unknown-webhook-field'
  | 'invalid-webhook-field'
  | 'unknown-http-config-field'
  | 'unknown-operation-field'
  | 'unknown-operation-type'
  | 'unknown-operation-status'
  | 'invalid-operation-field'
  | 'unclassified-sentinel-hit'
  | 'binary-sentinel-hit'
  | 'sidecar-unavailable'

export class SanitizerError extends Error {
  readonly code: SanitizerErrorCode
  readonly path?: string
  readonly opaqueRef?: string

  constructor(
    code: SanitizerErrorCode,
    message: string,
    options: { path?: string; opaqueRef?: string; cause?: unknown } = {},
  ) {
    super(message, { cause: options.cause })
    this.name = 'SanitizerError'
    this.code = code
    this.path = options.path
    this.opaqueRef = options.opaqueRef
  }
}

export interface GenerationWebhookMetadata {
  readonly id: string
  readonly bankId: string | null
  readonly eventTypes: readonly string[]
  readonly enabled: boolean
  readonly createdAt: string
  readonly updatedAt: string
  readonly deliveryRef: string
}

export interface InertOperationRecord {
  readonly operationId: string
  readonly bankId: string | null
  readonly taskType: string
  readonly status: 'pending' | 'processing'
  readonly createdAt: string | null
  readonly updatedAt: string | null
  readonly completedAt: string | null
  readonly attempts: number
  readonly webhookId: string | null
  readonly eventId: string | null
  readonly summary: Readonly<Record<string, unknown>>
}

export interface OperationHistoryArtifact {
  readonly schemaVersion: 1
  readonly entries: readonly InertOperationRecord[]
}

export interface SanitizedBankManifest {
  readonly schemaVersion: 1
  readonly bankId: string
  readonly webhooks: readonly GenerationWebhookMetadata[]
  readonly checksums: Readonly<Record<string, string>>
  readonly operationHistory: {
    readonly schemaVersion: 1
    readonly file: string
    readonly checksum: string
    readonly count: number
  }
}

export interface SanitizeTransferBackupOptions {
  readonly entries: ArchiveEntries
  readonly bankId: string
  readonly clusterId: string
  readonly sidecar: WebhookDeliverySidecar
  readonly existingOperationHistory?: OperationHistoryArtifact
  readonly log?: (line: string) => void
  readonly now?: () => Date
}

export interface SanitizedTransferBackup {
  readonly entries: ArchiveEntries
  readonly manifest: SanitizedBankManifest
  readonly operationHistory: OperationHistoryArtifact
  readonly operationHistoryBytes: Uint8Array
  readonly checksums: Readonly<Record<string, string>>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function sha256(bytes: Uint8Array | string): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function encodeJson(value: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(value, null, 2))
}

function parseJsonBytes(entries: ArchiveEntries, path: string): unknown {
  const bytes = entries.get(path)
  if (bytes === undefined) throw new SanitizerError('invalid-backup', `archive is missing ${path}`)
  try {
    return JSON.parse(new TextDecoder().decode(bytes)) as unknown
  } catch (error) {
    throw new SanitizerError('invalid-backup', `${path} is not valid JSON`, {
      path,
      cause: error,
    })
  }
}

function addValue(target: Set<string>, value: unknown): void {
  if (typeof value === 'string' && value.trim().length >= 4) target.add(value)
}

function addUrlSensitive(target: Set<string>, url: string): void {
  for (const value of deliverySensitiveValues(url, null, {
    method: 'POST',
    timeout_seconds: 30,
    headers: {},
    params: {},
  })) {
    addValue(target, value)
  }
}

function extractUrlsFromText(text: string, target: Set<string>): void {
  for (const match of text.matchAll(/https?:\/\/[^\s"'<>]+/giu)) {
    const url = match[0]?.replace(/[),.;]+$/u, '')
    if (url !== undefined) addUrlSensitive(target, url)
  }
}

function parseMaybeJson(value: unknown): unknown {
  if (typeof value !== 'string') return value
  const trimmed = value.trim()
  if (
    trimmed === '' ||
    !(
      (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
      (trimmed.startsWith('[') && trimmed.endsWith(']'))
    )
  ) {
    return value
  }
  try {
    return JSON.parse(trimmed) as unknown
  } catch {
    return value
  }
}

function extractHttpConfig(
  raw: unknown,
  path: string,
  sensitive: Set<string>,
  opaqueRef?: string,
): WebhookHttpConfig {
  let config: WebhookHttpConfig
  try {
    config = normalizeHttpConfig(raw)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'webhook HTTP config is invalid'
    const code = /not classified/u.test(message)
      ? 'unknown-http-config-field'
      : 'invalid-webhook-field'
    throw new SanitizerError(code, `${path}: ${message}`, {
      path,
      ...(opaqueRef === undefined ? {} : { opaqueRef }),
    })
  }
  for (const value of Object.values(config.headers)) addValue(sensitive, value)
  for (const value of Object.values(config.params)) addValue(sensitive, value)
  return config
}

function collectWebhookTaskPayload(
  raw: unknown,
  path: string,
  sensitive: Set<string>,
  operationId: string,
): { webhookId: string | null; eventId: string | null } {
  const parsed = parseMaybeJson(raw)
  if (parsed === undefined || parsed === null) return { webhookId: null, eventId: null }
  if (!isRecord(parsed)) {
    throw new SanitizerError('invalid-operation-field', `${path} is not an object`, {
      path,
      opaqueRef: operationId,
    })
  }
  for (const key of Object.keys(parsed)) {
    if (!WEBHOOK_TASK_PAYLOAD_KEYS.has(key)) {
      throw new SanitizerError(
        'unknown-operation-field',
        `${path}.${key} is not a classified webhook operation field`,
        { path: `${path}.${key}`, opaqueRef: operationId },
      )
    }
  }
  if (parsed.type !== undefined && parsed.type !== 'webhook_delivery') {
    throw new SanitizerError('unknown-operation-type', `${path} names an unknown task type`, {
      path,
      opaqueRef: operationId,
    })
  }
  const url = parsed.url
  if (typeof url === 'string') {
    addValue(sensitive, url)
    for (const value of deliverySensitiveValues(
      url,
      typeof parsed.secret === 'string' ? parsed.secret : null,
      { method: 'POST', timeout_seconds: 30, headers: {}, params: {} },
    )) {
      addValue(sensitive, value)
    }
  }
  if (typeof parsed.secret === 'string') addValue(sensitive, parsed.secret)
  if (parsed.http_config !== undefined) {
    extractHttpConfig(parsed.http_config, `${path}.http_config`, sensitive, operationId)
  }
  // Nested and JSON-encoded copies can carry retired credentials as well.
  walkSensitive(parsed, path, sensitive, operationId, false)
  return {
    webhookId: typeof parsed.webhook_id === 'string' ? parsed.webhook_id : null,
    eventId: typeof parsed.event_id === 'string' ? parsed.event_id : null,
  }
}

function walkSensitive(
  value: unknown,
  path: string,
  sensitive: Set<string>,
  opaqueRef: string,
  strip: boolean,
): unknown {
  if (typeof value === 'string') {
    const parsed = parseMaybeJson(value)
    if (parsed !== value && (isRecord(parsed) || Array.isArray(parsed))) {
      const cleaned = walkSensitive(parsed, path, sensitive, opaqueRef, strip)
      return strip ? JSON.stringify(cleaned) : value
    }
    extractUrlsFromText(value, sensitive)
    return value
  }
  if (Array.isArray(value)) {
    return value.map((entry, index) =>
      walkSensitive(entry, `${path}[${index}]`, sensitive, opaqueRef, strip),
    )
  }
  if (!isRecord(value)) return value
  const output: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value)) {
    const childPath = `${path}.${key}`
    if (isSensitiveKey(key)) {
      addValue(sensitive, entry)
      if (key.toLowerCase() === 'url' && typeof entry === 'string') {
        addUrlSensitive(sensitive, entry)
      }
      if (strip) continue
    }
    if (key === 'http_config') {
      const config = extractHttpConfig(entry, childPath, sensitive, opaqueRef)
      for (const value of deliverySensitiveValues('', null, config)) addValue(sensitive, value)
      if (strip) continue
    }
    if (key === 'headers' || key === 'params') {
      if (isRecord(entry)) {
        for (const raw of Object.values(entry)) addValue(sensitive, raw)
      }
      if (strip) continue
    }
    output[key] = walkSensitive(entry, childPath, sensitive, opaqueRef, strip)
  }
  return output
}

function sanitizeStrictJson(
  raw: unknown,
  path: string,
  sensitive: Set<string>,
  opaqueRef: string,
  allowedKeys: ReadonlySet<string> | undefined,
  what: string,
): unknown {
  const parsed = parseMaybeJson(raw)
  if (!isRecord(parsed) && !Array.isArray(parsed)) {
    throw new SanitizerError('invalid-operation-field', `${path} is not classified ${what} JSON`, {
      path,
      opaqueRef,
    })
  }
  const walk = (value: unknown, childPath: string): unknown => {
    if (typeof value === 'string') {
      const nested = parseMaybeJson(value)
      if (nested !== value && (isRecord(nested) || Array.isArray(nested))) {
        const cleaned = walk(nested, childPath)
        return JSON.stringify(cleaned)
      }
      extractUrlsFromText(value, sensitive)
      return value
    }
    if (Array.isArray(value)) {
      return value.map((entry, index) => walk(entry, `${childPath}[${index}]`))
    }
    if (!isRecord(value)) return value
    const output: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value)) {
      const fieldPath = `${childPath}.${key}`
      if (key === 'url') {
        addValue(sensitive, entry)
        if (typeof entry === 'string') addUrlSensitive(sensitive, entry)
        continue
      }
      if (key === 'secret') {
        addValue(sensitive, entry)
        continue
      }
      if (key === 'http_config') {
        extractHttpConfig(entry, fieldPath, sensitive, opaqueRef)
        continue
      }
      if (key === 'headers' || key === 'params') {
        if (isRecord(entry)) {
          for (const item of Object.values(entry)) addValue(sensitive, item)
        }
        continue
      }
      if (allowedKeys !== undefined && !allowedKeys.has(key)) {
        throw new SanitizerError(
          'unknown-operation-field',
          `${fieldPath} is not a classified ${what} field`,
          { path: fieldPath, opaqueRef },
        )
      }
      if (key === 'last_status_code') {
        if (entry !== null && (typeof entry !== 'number' || !Number.isFinite(entry))) {
          throw new SanitizerError('invalid-operation-field', `${fieldPath} is invalid`, {
            path: fieldPath,
            opaqueRef,
          })
        }
        output[key] = entry
        continue
      }
      if (key === 'last_attempt_at' || key === 'status' || key === 'code') {
        if (typeof entry !== 'string' && typeof entry !== 'number') {
          throw new SanitizerError('invalid-operation-field', `${fieldPath} is invalid`, {
            path: fieldPath,
            opaqueRef,
          })
        }
        output[key] = entry
        continue
      }
      if (key === 'last_response_body') {
        if (typeof entry !== 'string') {
          throw new SanitizerError('invalid-operation-field', `${fieldPath} is invalid`, {
            path: fieldPath,
            opaqueRef,
          })
        }
        const nested = parseMaybeJson(entry)
        if (nested !== entry && (isRecord(nested) || Array.isArray(nested))) {
          output[key] = JSON.stringify(
            sanitizeStrictJson(
              nested,
              fieldPath,
              sensitive,
              opaqueRef,
              ERROR_JSON_KEYS,
              'operation error',
            ),
          )
        } else {
          extractUrlsFromText(entry, sensitive)
          output[key] = entry
        }
        continue
      }
      if (key === 'last_retry_error') {
        if (typeof entry !== 'string') {
          throw new SanitizerError('invalid-operation-field', `${fieldPath} is invalid`, {
            path: fieldPath,
            opaqueRef,
          })
        }
        const nested = parseMaybeJson(entry)
        if (nested !== entry && (isRecord(nested) || Array.isArray(nested))) {
          output[key] = JSON.stringify(
            sanitizeStrictJson(
              nested,
              fieldPath,
              sensitive,
              opaqueRef,
              ERROR_JSON_KEYS,
              'operation error',
            ),
          )
        } else {
          extractUrlsFromText(entry, sensitive)
          output[key] = entry
        }
        continue
      }
      if (entry === null || typeof entry === 'number' || typeof entry === 'boolean') {
        output[key] = entry
        continue
      }
      if (typeof entry === 'string') {
        output[key] = walk(entry, fieldPath)
        continue
      }
      output[key] = walk(entry, fieldPath)
    }
    return output
  }
  const cleaned = walk(parsed, path)
  return typeof raw === 'string' ? JSON.stringify(cleaned) : cleaned
}

function sanitizeOperationError(
  raw: unknown,
  path: string,
  sensitive: Set<string>,
  opaqueRef: string,
): string {
  if (typeof raw !== 'string') {
    throw new SanitizerError('invalid-operation-field', `${path} is not a string`, {
      path,
      opaqueRef,
    })
  }
  const parsed = parseMaybeJson(raw)
  if (parsed !== raw && (isRecord(parsed) || Array.isArray(parsed))) {
    return JSON.stringify(
      sanitizeStrictJson(parsed, path, sensitive, opaqueRef, ERROR_JSON_KEYS, 'operation error'),
    )
  }
  extractUrlsFromText(raw, sensitive)
  return raw
}

function sanitizeGenericOperationResult(
  raw: unknown,
  path: string,
  sensitive: Set<string>,
  opaqueRef: string,
): unknown {
  return sanitizeStrictJson(raw, path, sensitive, opaqueRef, undefined, 'operation result metadata')
}

function sanitizeGenericOperationError(
  raw: unknown,
  path: string,
  sensitive: Set<string>,
  opaqueRef: string,
): string {
  if (typeof raw !== 'string') {
    throw new SanitizerError('invalid-operation-field', `${path} is not a string`, {
      path,
      opaqueRef,
    })
  }
  const parsed = parseMaybeJson(raw)
  if (isRecord(parsed) || Array.isArray(parsed)) {
    return JSON.stringify(
      sanitizeStrictJson(parsed, path, sensitive, opaqueRef, undefined, 'operation error'),
    )
  }
  extractUrlsFromText(raw, sensitive)
  return raw
}

function stringifySafe(value: unknown): string {
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

function redactString(text: string, registry: readonly string[]): string {
  let result = text
  const sorted = [...registry].sort((left, right) => right.length - left.length)
  for (const value of sorted) {
    if (value === '') continue
    if (result.includes(value)) result = result.split(value).join(REDACTION_MARKER)
  }
  return result
}

function redactValue(value: unknown, registry: readonly string[]): unknown {
  if (typeof value === 'string') return redactString(value, registry)
  if (Array.isArray(value)) return value.map((entry) => redactValue(entry, registry))
  if (isRecord(value)) {
    const output: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value)) {
      output[redactString(key, registry)] = redactValue(entry, registry)
    }
    return output
  }
  return value
}

function findSentinelHit(
  value: unknown,
  registry: readonly string[],
  path: string,
): string | undefined {
  for (const sentinel of registry) {
    if (sentinel === '') continue
    if (typeof value === 'string' && value.includes(sentinel)) return path
    if (Array.isArray(value)) {
      for (let index = 0; index < value.length; index += 1) {
        const hit = findSentinelHit(value[index], registry, `${path}[${index}]`)
        if (hit !== undefined) return hit
      }
    } else if (isRecord(value)) {
      for (const [key, entry] of Object.entries(value)) {
        if (key.includes(sentinel)) return `${path}.${key}`
        const hit = findSentinelHit(entry, registry, `${path}.${key}`)
        if (hit !== undefined) return hit
      }
    }
  }
  return undefined
}

interface ParsedWebhook {
  readonly metadata: Omit<GenerationWebhookMetadata, 'deliveryRef'>
  readonly config: WebhookHttpConfig
  readonly secret: string | null
  readonly url: string
}

function parseWebhooks(value: unknown, sensitive: Set<string>): ParsedWebhook[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) {
    throw new SanitizerError('invalid-backup', 'webhooks.json is not an array')
  }
  return value.map((raw, index) => {
    const path = `webhooks.json[${index}]`
    if (!isRecord(raw)) {
      throw new SanitizerError('invalid-webhook-field', `${path} is not an object`, { path })
    }
    const id = typeof raw.id === 'string' && raw.id !== '' ? raw.id : undefined
    const opaqueRef = id ?? `webhook-index-${index}`
    for (const key of Object.keys(raw)) {
      if (!WEBHOOK_ROW_KEYS.has(key)) {
        throw new SanitizerError(
          'unknown-webhook-field',
          `${path}.${key} is not an allowlisted webhook field (webhook ${opaqueRef})`,
          { path: `${path}.${key}`, opaqueRef },
        )
      }
    }
    if (
      id === undefined ||
      typeof raw.url !== 'string' ||
      raw.url === '' ||
      (raw.secret !== undefined && raw.secret !== null && typeof raw.secret !== 'string') ||
      !Array.isArray(raw.event_types) ||
      !raw.event_types.every((entry) => typeof entry === 'string') ||
      typeof raw.enabled !== 'boolean' ||
      typeof raw.created_at !== 'string' ||
      typeof raw.updated_at !== 'string' ||
      (raw.bank_id !== null && raw.bank_id !== undefined && typeof raw.bank_id !== 'string')
    ) {
      throw new SanitizerError('invalid-webhook-field', `${path} has invalid typed fields`, {
        path,
        opaqueRef,
      })
    }
    const config = extractHttpConfig(raw.http_config, `${path}.http_config`, sensitive, opaqueRef)
    const secret = typeof raw.secret === 'string' ? raw.secret : null
    const sensitiveValues = deliverySensitiveValues(raw.url, secret, config)
    for (const value of sensitiveValues) addValue(sensitive, value)
    return {
      metadata: {
        id,
        bankId: typeof raw.bank_id === 'string' ? raw.bank_id : null,
        eventTypes: [...raw.event_types],
        enabled: raw.enabled,
        createdAt: raw.created_at,
        updatedAt: raw.updated_at,
      },
      config,
      secret,
      url: raw.url,
    }
  })
}

interface RawLiveRecord {
  readonly base: Omit<InertOperationRecord, 'summary'>
  readonly rawErrorMessage: string | undefined
  readonly rawResultMetadata: unknown
}

function parseAsyncOperations(
  value: unknown,
  sensitive: Set<string>,
): {
  finished: Record<string, unknown>[]
  live: RawLiveRecord[]
  finishedIds: Set<string>
} {
  if (value === undefined) return { finished: [], live: [], finishedIds: new Set() }
  if (!Array.isArray(value)) {
    throw new SanitizerError('invalid-backup', 'data/async_operations.json is not an array')
  }
  const finished: Record<string, unknown>[] = []
  const live: RawLiveRecord[] = []
  const finishedIds = new Set<string>()
  value.forEach((raw, index) => {
    const path = `data/async_operations.json[${index}]`
    if (!isRecord(raw)) {
      throw new SanitizerError('invalid-operation-field', `${path} is not an object`, { path })
    }
    const operationId =
      typeof raw.operation_id === 'string' && raw.operation_id !== ''
        ? raw.operation_id
        : `operation-index-${index}`
    for (const key of Object.keys(raw)) {
      if (!ASYNC_OPERATION_KEYS.has(key)) {
        throw new SanitizerError(
          'unknown-operation-field',
          `${path}.${key} is not a classified async_operations field (operation ${operationId})`,
          { path: `${path}.${key}`, opaqueRef: operationId },
        )
      }
    }
    if (typeof raw.operation_id !== 'string' || raw.operation_id === '') {
      throw new SanitizerError('invalid-operation-field', `${path}.operation_id is invalid`, {
        path: `${path}.operation_id`,
        opaqueRef: operationId,
      })
    }
    if (typeof raw.operation_type !== 'string' || !KNOWN_OPERATION_TYPES.has(raw.operation_type)) {
      throw new SanitizerError(
        'unknown-operation-type',
        `${path} has an unclassified operation type (operation ${operationId})`,
        { path, opaqueRef: operationId },
      )
    }
    if (typeof raw.status !== 'string' || !OPERATION_STATUSES.has(raw.status)) {
      throw new SanitizerError(
        'unknown-operation-status',
        `${path} has an unclassified operation status (operation ${operationId})`,
        { path: `${path}.status`, opaqueRef: operationId },
      )
    }
    const retryCount =
      raw.retry_count === undefined || raw.retry_count === null ? 0 : raw.retry_count
    if (typeof retryCount !== 'number' || !Number.isInteger(retryCount) || retryCount < 0) {
      throw new SanitizerError('invalid-operation-field', `${path}.retry_count is invalid`, {
        path: `${path}.retry_count`,
        opaqueRef: operationId,
      })
    }
    const taskPayload =
      raw.operation_type === 'webhook_delivery'
        ? collectWebhookTaskPayload(
            raw.task_payload,
            `${path}.task_payload`,
            sensitive,
            operationId,
          )
        : (() => {
            const parsed = parseMaybeJson(raw.task_payload)
            if (parsed !== undefined && parsed !== null) {
              walkSensitive(parsed, `${path}.task_payload`, sensitive, operationId, false)
            }
            return { webhookId: null, eventId: null }
          })()
    const errorMessage =
      raw.error_message === undefined || raw.error_message === null
        ? undefined
        : raw.operation_type === 'webhook_delivery'
          ? sanitizeOperationError(
              raw.error_message,
              `${path}.error_message`,
              sensitive,
              operationId,
            )
          : sanitizeGenericOperationError(
              raw.error_message,
              `${path}.error_message`,
              sensitive,
              operationId,
            )
    const cleanResult =
      raw.result_metadata === undefined || raw.result_metadata === null
        ? undefined
        : raw.operation_type === 'webhook_delivery'
          ? sanitizeStrictJson(
              raw.result_metadata,
              `${path}.result_metadata`,
              sensitive,
              operationId,
              WEBHOOK_RESULT_KEYS,
              'webhook result metadata',
            )
          : sanitizeGenericOperationResult(
              raw.result_metadata,
              `${path}.result_metadata`,
              sensitive,
              operationId,
            )
    if (errorMessage !== undefined) {
      // Text errors are redacted later against the complete active+retired registry.
      extractUrlsFromText(JSON.stringify(cleanResult ?? ''), sensitive)
    }
    const status = raw.status as
      | InertOperationRecord['status']
      | 'completed'
      | 'failed'
      | 'cancelled'
    if (LIVE_STATUSES.has(status)) {
      live.push({
        base: {
          operationId: raw.operation_id,
          bankId: typeof raw.bank_id === 'string' ? raw.bank_id : null,
          taskType: raw.operation_type,
          status: status as 'pending' | 'processing',
          createdAt: typeof raw.created_at === 'string' ? raw.created_at : null,
          updatedAt: typeof raw.updated_at === 'string' ? raw.updated_at : null,
          completedAt: typeof raw.completed_at === 'string' ? raw.completed_at : null,
          attempts: retryCount + 1,
          webhookId: taskPayload.webhookId,
          eventId: taskPayload.eventId,
        },
        rawErrorMessage: errorMessage,
        rawResultMetadata: cleanResult,
      })
      return
    }
    const sanitized: Record<string, unknown> = { ...raw }
    delete sanitized.task_payload
    if (cleanResult !== undefined) sanitized.result_metadata = cleanResult
    else delete sanitized.result_metadata
    if (errorMessage !== undefined) sanitized.error_message = errorMessage
    finished.push(sanitized)
    finishedIds.add(raw.operation_id)
  })
  return { finished, live, finishedIds }
}

function buildSafeSummary(
  record: RawLiveRecord,
  registry: readonly string[],
): Record<string, unknown> {
  const summary: Record<string, unknown> = {}
  if (record.rawErrorMessage !== undefined) {
    summary.errorMessage = redactString(record.rawErrorMessage, registry)
  }
  if (record.rawResultMetadata !== undefined) {
    summary.resultMetadata = redactValue(record.rawResultMetadata, registry)
  }
  return summary
}

/**
 * Sanitize one complete bank transfer archive before it enters a generation.
 * Current webhook deliveries are stored only in the protected sidecar; the
 * returned archive contains no webhook rows and no live operation rows.
 */
export async function sanitizeTransferBackup(
  options: SanitizeTransferBackupOptions,
): Promise<SanitizedTransferBackup> {
  const sourceEntries = options.entries
  const manifestRaw = parseJsonBytes(sourceEntries, 'manifest.json')
  if (!isRecord(manifestRaw)) {
    throw new SanitizerError('invalid-backup', 'manifest.json is not an object', {
      path: 'manifest.json',
    })
  }
  const sensitive = new Set<string>()
  const webhooksRaw = sourceEntries.has('webhooks.json')
    ? parseJsonBytes(sourceEntries, 'webhooks.json')
    : undefined
  const webhooks = parseWebhooks(webhooksRaw, sensitive)
  const asyncRaw = sourceEntries.has('data/async_operations.json')
    ? parseJsonBytes(sourceEntries, 'data/async_operations.json')
    : undefined
  const operations = parseAsyncOperations(asyncRaw, sensitive)

  let registry: readonly string[] = [...sensitive].sort()
  const manifestWebhooks: GenerationWebhookMetadata[] = []
  try {
    if (webhooks.length === 0) {
      if (sensitive.size > 0) {
        const payload = await options.sidecar.update((current) => ({
          version: 1,
          deliveries: { ...current.deliveries },
          redactionRegistry: [...new Set([...current.redactionRegistry, ...sensitive])].sort(),
        }))
        registry = payload.redactionRegistry
      } else {
        registry = (await options.sidecar.readPayload()).redactionRegistry
      }
    } else {
      for (const webhook of webhooks) {
        const stored = await options.sidecar.storeCurrentDeliveries({
          clusterId: options.clusterId,
          bankId: options.bankId,
          webhookId: webhook.metadata.id,
          url: webhook.url,
          secret: webhook.secret,
          httpConfig: webhook.config,
          retiredValues: [...sensitive],
        })
        manifestWebhooks.push({ ...webhook.metadata, deliveryRef: stored.deliveryRef })
        registry = (await options.sidecar.readPayload()).redactionRegistry
      }
    }
  } catch (error) {
    if (error instanceof SanitizerError) throw error
    const sidecarError = error as WebhookSidecarError
    throw new SanitizerError(
      'sidecar-unavailable',
      `protected webhook sidecar failed: ${sidecarError.message ?? 'unavailable'}`,
      { cause: error },
    )
  }

  const entries = new Map<string, Uint8Array>(sourceEntries)
  entries.delete('webhooks.json')
  const manifest: Record<string, unknown> = { ...manifestRaw, webhook_count: 0 }
  if (typeof manifest.operation_count === 'number')
    manifest.operation_count = operations.finished.length
  entries.set('manifest.json', encodeJson(manifest))
  if (sourceEntries.has('data/async_operations.json')) {
    entries.set('data/async_operations.json', encodeJson(operations.finished))
  }

  for (const [path, bytes] of [...entries.entries()]) {
    if (path.endsWith('.json')) {
      let parsed: unknown
      try {
        parsed = JSON.parse(new TextDecoder().decode(bytes)) as unknown
      } catch (error) {
        throw new SanitizerError('invalid-backup', `${path} is not valid JSON`, {
          path,
          cause: error,
        })
      }
      if (ALLOWLISTED_REDACTION_FILES.has(path)) {
        const redacted = redactValue(parsed, registry)
        if (JSON.stringify(redacted) !== JSON.stringify(parsed)) {
          entries.set(path, encodeJson(redacted))
        }
      } else {
        const hit = findSentinelHit(parsed, registry, path)
        if (hit !== undefined) {
          throw new SanitizerError(
            'unclassified-sentinel-hit',
            `webhook sentinel found in unclassified data at ${hit}`,
            { path: hit },
          )
        }
      }
    } else {
      for (const sentinel of registry) {
        if (sentinel === '') continue
        if (Buffer.from(bytes).includes(Buffer.from(sentinel, 'utf8'))) {
          throw new SanitizerError(
            'binary-sentinel-hit',
            `webhook sentinel found in binary data at ${path}`,
            { path },
          )
        }
      }
    }
  }

  const merged = new Map<string, InertOperationRecord>()
  for (const existing of options.existingOperationHistory?.entries ?? []) {
    if (!operations.finishedIds.has(existing.operationId))
      merged.set(existing.operationId, existing)
  }
  for (const live of operations.live) {
    merged.set(live.base.operationId, {
      ...live.base,
      summary: buildSafeSummary(live, registry),
    })
  }
  const artifact: OperationHistoryArtifact = {
    schemaVersion: OPERATION_HISTORY_SCHEMA_VERSION,
    entries: [...merged.values()].sort((left, right) =>
      left.operationId.localeCompare(right.operationId),
    ),
  }
  const operationHistoryBytes = encodeJson(artifact)
  const checksums: Record<string, string> = {}
  for (const path of [...entries.keys()].sort()) {
    const bytes = entries.get(path)
    if (bytes !== undefined) checksums[path] = sha256(bytes)
  }
  const result: SanitizedTransferBackup = {
    entries,
    checksums,
    operationHistory: artifact,
    operationHistoryBytes,
    manifest: {
      schemaVersion: 1,
      bankId: options.bankId,
      webhooks: manifestWebhooks,
      checksums,
      operationHistory: {
        schemaVersion: 1,
        file: OPERATION_HISTORY_ARTIFACT_FILE,
        checksum: sha256(operationHistoryBytes),
        count: artifact.entries.length,
      },
    },
  }
  options.log?.(
    `sanitized bank ${options.bankId}: ${manifestWebhooks.length} webhook(s), ${operations.finished.length} finished operation(s), ${artifact.entries.length} inert operation(s)`,
  )
  return result
}

/** Parse and validate the inert operation-history artifact before import. */
export function parseOperationHistoryArtifact(
  bytes: Uint8Array | string,
): OperationHistoryArtifact {
  const text = typeof bytes === 'string' ? bytes : new TextDecoder().decode(bytes)
  let parsed: unknown
  try {
    parsed = JSON.parse(text) as unknown
  } catch (error) {
    throw new SanitizerError('invalid-backup', 'operation-history.json is not valid JSON', {
      path: OPERATION_HISTORY_ARTIFACT_FILE,
      cause: error,
    })
  }
  if (
    !isRecord(parsed) ||
    parsed.schemaVersion !== OPERATION_HISTORY_SCHEMA_VERSION ||
    !Array.isArray(parsed.entries)
  ) {
    throw new SanitizerError('invalid-backup', 'operation-history.json has an unsupported schema', {
      path: OPERATION_HISTORY_ARTIFACT_FILE,
    })
  }
  const entries: InertOperationRecord[] = []
  for (const raw of parsed.entries) {
    if (
      !isRecord(raw) ||
      typeof raw.operationId !== 'string' ||
      (raw.bankId !== null && typeof raw.bankId !== 'string') ||
      typeof raw.taskType !== 'string' ||
      (raw.status !== 'pending' && raw.status !== 'processing') ||
      (raw.createdAt !== null && typeof raw.createdAt !== 'string') ||
      (raw.updatedAt !== null && typeof raw.updatedAt !== 'string') ||
      (raw.completedAt !== null && typeof raw.completedAt !== 'string') ||
      typeof raw.attempts !== 'number' ||
      !Number.isInteger(raw.attempts) ||
      raw.attempts < 1 ||
      (raw.webhookId !== null && typeof raw.webhookId !== 'string') ||
      (raw.eventId !== null && typeof raw.eventId !== 'string') ||
      !isRecord(raw.summary)
    ) {
      throw new SanitizerError(
        'invalid-backup',
        'operation-history.json contains an invalid inert entry',
        { path: OPERATION_HISTORY_ARTIFACT_FILE },
      )
    }
    entries.push(raw as unknown as InertOperationRecord)
  }
  return { schemaVersion: OPERATION_HISTORY_SCHEMA_VERSION, entries }
}

/** Deterministic serialization used when writing the generation artifact. */
export function serializeOperationHistory(artifact: OperationHistoryArtifact): Uint8Array {
  return encodeJson(artifact)
}

/** Compare two delivery configurations without exposing their values. */
export function sameDeliveryConfig(left: WebhookHttpConfig, right: WebhookHttpConfig): boolean {
  return canonicalJson(left) === canonicalJson(right)
}

export function safeSummaryText(summary: Readonly<Record<string, unknown>>): string {
  return stringifySafe(summary)
}
