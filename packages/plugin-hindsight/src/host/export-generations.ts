/** Immutable generation build, pre-publish guard, Git mirror and non-force publication. */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  ERROR_JSON_KEYS,
  type GenerationWebhookMetadata,
  OPERATION_HISTORY_ARTIFACT_FILE,
  type OperationHistoryArtifact,
  parseOperationHistoryArtifact,
  type SanitizedTransferBackup,
  WEBHOOK_RESULT_KEYS,
} from './backup-sanitizer.js'
import { bankFolderName } from './export-archive.js'
import { packArchive } from './export-zip.js'
import {
  compareSnapshotFreshness,
  createSnapshotMetadata,
  type LogicalClockState,
  retainLosingSnapshot,
  type SnapshotComparison,
  type SnapshotMetadata,
  snapshotChecksums,
} from './snapshot-version.js'

export const GENERATION_MANIFEST_FILE = 'generation.json'
export const GENERATION_SCHEMA_VERSION = 1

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

const KNOWN_OPERATION_TYPES = new Set([
  'webhook_delivery',
  'export_bank',
  'import_bank',
  'consolidation',
  'mental_model_refresh',
  'observation_recompute',
  'recompute_observations',
  'retain',
  'reflect',
  'document_import',
  'bank_config_update',
  'knowledge_page_refresh',
  'refresh_mental_models',
  'run_consolidation',
])

const WEBHOOK_MANIFEST_KEYS = new Set([
  'id',
  'bankId',
  'eventTypes',
  'enabled',
  'createdAt',
  'updatedAt',
  'deliveryRef',
])

export type GenerationErrorCode =
  | 'invalid-generation'
  | 'manifest-mismatch'
  | 'checksum-mismatch'
  | 'webhook-row-present'
  | 'webhook-delivery-field'
  | 'live-operation-row'
  | 'operation-payload-present'
  | 'unknown-operation-field'
  | 'unknown-operation-type'
  | 'missing-history-artifact'
  | 'history-checksum-mismatch'
  | 'invalid-history-artifact'
  | 'sentinel-hit'
  | 'invalid-remote-generation'
  | 'remote-unavailable'
  | 'push-rejected'

export class GenerationError extends Error {
  readonly code: GenerationErrorCode
  readonly path?: string

  constructor(
    code: GenerationErrorCode,
    message: string,
    options: { path?: string; cause?: unknown } = {},
  ) {
    super(message, { cause: options.cause })
    this.name = 'GenerationError'
    this.code = code
    this.path = options.path
  }
}

export interface GenerationBankManifest {
  readonly bankId: string
  readonly folder: string
  readonly webhooks: readonly GenerationWebhookMetadata[]
}

export interface GenerationManifest {
  readonly schemaVersion: 1
  readonly snapshot: SnapshotMetadata
  readonly banks: readonly GenerationBankManifest[]
  readonly operationHistory: {
    readonly schemaVersion: 1
    readonly file: string
    readonly checksum: string
    readonly count: number
  }
}

export interface GenerationBuild {
  readonly files: ReadonlyMap<string, Uint8Array>
  readonly manifest: GenerationManifest
  readonly snapshot: SnapshotMetadata
  readonly operationHistory: OperationHistoryArtifact
  readonly operationHistoryBytes: Uint8Array
  readonly contentHash: string
}

export interface BuildGenerationOptions {
  readonly banks: readonly {
    readonly bankId: string
    readonly sanitized: SanitizedTransferBackup
  }[]
  readonly writerNodeId: string
  readonly writerGeneration: number
  readonly parent?: SnapshotMetadata | null
  readonly previousClock?: LogicalClockState
  readonly mutationCount?: number
  readonly createdAt?: string
  readonly existingOperationHistory?: OperationHistoryArtifact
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

function decodeJson(bytes: Uint8Array): unknown {
  return JSON.parse(new TextDecoder().decode(bytes)) as unknown
}

function validWebhookMetadata(value: unknown): value is GenerationWebhookMetadata {
  if (!isRecord(value)) return false
  const keys = Object.keys(value)
  if (
    keys.length !== WEBHOOK_MANIFEST_KEYS.size ||
    !keys.every((key) => WEBHOOK_MANIFEST_KEYS.has(key))
  ) {
    return false
  }
  return (
    typeof value.id === 'string' &&
    (value.bankId === null || typeof value.bankId === 'string') &&
    Array.isArray(value.eventTypes) &&
    value.eventTypes.every((entry) => typeof entry === 'string') &&
    typeof value.enabled === 'boolean' &&
    typeof value.createdAt === 'string' &&
    typeof value.updatedAt === 'string' &&
    typeof value.deliveryRef === 'string' &&
    value.deliveryRef !== ''
  )
}

/** Build one complete immutable full-memory generation from sanitized bank archives. */
export function buildGeneration(input: BuildGenerationOptions): GenerationBuild {
  if (!Array.isArray(input.banks) || input.banks.length === 0) {
    throw new GenerationError('invalid-generation', 'a generation requires at least one bank')
  }
  const files = new Map<string, Uint8Array>()
  const banks: GenerationBankManifest[] = []
  const mergedHistory = new Map<string, OperationHistoryArtifact['entries'][number]>()
  for (const existing of input.existingOperationHistory?.entries ?? []) {
    mergedHistory.set(existing.operationId, existing)
  }
  const finishedIds = new Set<string>()
  for (const bank of input.banks) {
    const opsBytes = bank.sanitized.entries.get('data/async_operations.json')
    if (opsBytes === undefined) continue
    try {
      const parsed = JSON.parse(new TextDecoder().decode(opsBytes)) as unknown
      if (Array.isArray(parsed)) {
        for (const row of parsed) {
          if (
            isRecord(row) &&
            typeof row.operation_id === 'string' &&
            row.status !== 'pending' &&
            row.status !== 'processing'
          ) {
            finishedIds.add(row.operation_id)
          }
        }
      }
    } catch {
      // The sanitizer already validated this file; leave it to the publication guard.
    }
  }
  for (const operationId of finishedIds) mergedHistory.delete(operationId)
  const seenFolders = new Set<string>()
  for (const bank of input.banks) {
    const folder = bankFolderName(bank.bankId)
    if (seenFolders.has(folder)) {
      throw new GenerationError('invalid-generation', `duplicate bank folder for ${bank.bankId}`)
    }
    seenFolders.add(folder)
    if (
      !Array.isArray(bank.sanitized.manifest.webhooks) ||
      !bank.sanitized.manifest.webhooks.every(validWebhookMetadata)
    ) {
      throw new GenerationError(
        'webhook-delivery-field',
        'generation webhook metadata is not allowlisted',
      )
    }
    for (const webhook of bank.sanitized.manifest.webhooks) {
      if (!validWebhookMetadata(webhook)) {
        throw new GenerationError(
          'webhook-delivery-field',
          'generation webhook metadata contains a delivery field',
        )
      }
    }
    banks.push({
      bankId: bank.bankId,
      folder,
      webhooks: bank.sanitized.manifest.webhooks.map((webhook: GenerationWebhookMetadata) => ({
        ...webhook,
      })),
    })
    for (const [path, bytes] of bank.sanitized.entries) {
      if (path === GENERATION_MANIFEST_FILE || path === OPERATION_HISTORY_ARTIFACT_FILE) {
        throw new GenerationError('invalid-generation', `bank archive path ${path} is reserved`)
      }
      files.set(`banks/${folder}/${path}`, bytes)
    }
    for (const entry of bank.sanitized.operationHistory.entries) {
      if (!mergedHistory.has(entry.operationId)) mergedHistory.set(entry.operationId, entry)
    }
  }
  const operationHistory: OperationHistoryArtifact = {
    schemaVersion: 1,
    entries: [...mergedHistory.values()].sort((left, right) =>
      left.operationId.localeCompare(right.operationId),
    ),
  }
  const operationHistoryBytes = encodeJson(operationHistory)
  files.set(OPERATION_HISTORY_ARTIFACT_FILE, operationHistoryBytes)
  const checksums = snapshotChecksums(files)
  // Freshness ignores volatile export timestamps; checksums still cover exact archive bytes.
  const memoryDigests: Array<[string, string]> = []
  for (const [path, bytes] of [...files.entries()].sort(([left], [right]) =>
    left.localeCompare(right),
  )) {
    if (path.endsWith('/manifest.json')) {
      try {
        const parsed = JSON.parse(new TextDecoder().decode(bytes)) as unknown
        if (isRecord(parsed)) {
          const normalized: Record<string, unknown> = { ...parsed }
          delete normalized.exported_at
          memoryDigests.push([path, sha256(JSON.stringify(normalized))])
          continue
        }
      } catch {
        // Fall through to bytes hashing for a malformed archive; the guard rejects it later.
      }
    }
    memoryDigests.push([path, sha256(bytes)])
  }
  const contentHash = sha256(JSON.stringify(memoryDigests))
  const previousClock =
    input.previousClock ??
    (input.parent === undefined || input.parent === null
      ? undefined
      : {
          clock: input.parent.logicalClock,
          mutationCount: 0,
          contentHash: input.parent.contentHash,
        })
  const { metadata } = createSnapshotMetadata({
    contentHash,
    checksums,
    banks: input.banks.map((bank) => ({
      bankId: bank.bankId,
      exportedAt: input.createdAt ?? new Date().toISOString(),
    })),
    writerNodeId: input.writerNodeId,
    writerGeneration: input.writerGeneration,
    mutationCount: input.mutationCount ?? 0,
    ...(input.parent === undefined ? {} : { parent: input.parent }),
    ...(previousClock === undefined ? {} : { previousClock }),
    ...(input.createdAt === undefined ? {} : { createdAt: input.createdAt }),
  })
  const manifest: GenerationManifest = {
    schemaVersion: GENERATION_SCHEMA_VERSION,
    snapshot: metadata,
    banks,
    operationHistory: {
      schemaVersion: 1,
      file: OPERATION_HISTORY_ARTIFACT_FILE,
      checksum: sha256(operationHistoryBytes),
      count: operationHistory.entries.length,
    },
  }
  const output = new Map(files)
  output.set(GENERATION_MANIFEST_FILE, encodeJson(manifest))
  return {
    files: output,
    manifest,
    snapshot: metadata,
    operationHistory,
    operationHistoryBytes,
    contentHash,
  }
}

export interface GenerationValidationOptions {
  /** Current and retired webhook sentinel values from the local protected registry. */
  readonly sentinels?: readonly string[]
}

function containsForbiddenDeliveryKeys(value: unknown, path: string): string | undefined {
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const hit = containsForbiddenDeliveryKeys(value[index], `${path}[${index}]`)
      if (hit !== undefined) return hit
    }
    return undefined
  }
  if (!isRecord(value)) return undefined
  for (const [key, entry] of Object.entries(value)) {
    if (key === 'url' || key === 'secret' || key === 'http_config' || key === 'httpConfig') {
      return `${path}.${key}`
    }
    const hit = containsForbiddenDeliveryKeys(entry, `${path}.${key}`)
    if (hit !== undefined) return hit
  }
  return undefined
}

function parseJsonEncoded(value: unknown): unknown {
  if (typeof value !== 'string') return value
  const trimmed = value.trim()
  if (trimmed === '' || !(trimmed.startsWith('{') || trimmed.startsWith('['))) return value
  try {
    return JSON.parse(trimmed) as unknown
  } catch {
    return value
  }
}

function validateClassifiedJson(
  value: unknown,
  path: string,
  allowedKeys: ReadonlySet<string>,
  what: string,
): void {
  if (Array.isArray(value)) {
    for (const [index, entry] of value.entries()) {
      validateClassifiedJson(entry, `${path}[${index}]`, allowedKeys, what)
    }
    return
  }
  if (!isRecord(value)) return
  for (const [key, entry] of Object.entries(value)) {
    const fieldPath = `${path}.${key}`
    if (!allowedKeys.has(key)) {
      throw new GenerationError(
        'unknown-operation-field',
        `${fieldPath} is not a classified ${what} field`,
        { path: fieldPath },
      )
    }
    if (typeof entry === 'string') {
      const nested = parseJsonEncoded(entry)
      if (nested !== entry) {
        if (key === 'last_response_body' || key === 'last_retry_error') {
          validateClassifiedJson(nested, fieldPath, ERROR_JSON_KEYS, 'operation error')
        } else {
          validateClassifiedJson(nested, fieldPath, allowedKeys, what)
        }
      }
      continue
    }
    if (Array.isArray(entry) || isRecord(entry)) {
      validateClassifiedJson(entry, fieldPath, allowedKeys, what)
    }
  }
}

function findSentinelInBytes(bytes: Uint8Array, sentinels: readonly string[]): string | undefined {
  for (const sentinel of sentinels) {
    if (sentinel === '') continue
    if (Buffer.from(bytes).includes(Buffer.from(sentinel, 'utf8'))) return sentinel
  }
  return undefined
}

/**
 * Independent pre-publish guard over the complete generation tree. It rejects
 * webhook rows/delivery fields, live queue rows, missing/corrupt history
 * artifacts, unknown operation structures and current/retired sentinel hits.
 */
export function validateGenerationForPublication(
  files: ReadonlyMap<string, Uint8Array>,
  options: GenerationValidationOptions = {},
): GenerationManifest {
  const manifestBytes = files.get(GENERATION_MANIFEST_FILE)
  if (manifestBytes === undefined) {
    throw new GenerationError('invalid-generation', 'generation.json is missing', {
      path: GENERATION_MANIFEST_FILE,
    })
  }
  let rawManifest: unknown
  try {
    rawManifest = decodeJson(manifestBytes)
  } catch (error) {
    throw new GenerationError('manifest-mismatch', 'generation.json is not valid JSON', {
      path: GENERATION_MANIFEST_FILE,
      cause: error,
    })
  }
  if (!isRecord(rawManifest) || rawManifest.schemaVersion !== GENERATION_SCHEMA_VERSION) {
    throw new GenerationError('manifest-mismatch', 'generation.json has an unsupported schema', {
      path: GENERATION_MANIFEST_FILE,
    })
  }
  const manifest = rawManifest as unknown as GenerationManifest
  if (
    !isRecord(manifest.snapshot) ||
    !Array.isArray(manifest.banks) ||
    !isRecord(manifest.operationHistory)
  ) {
    throw new GenerationError('manifest-mismatch', 'generation.json is incomplete', {
      path: GENERATION_MANIFEST_FILE,
    })
  }
  const snapshot = manifest.snapshot
  if (
    typeof snapshot.generationId !== 'string' ||
    typeof snapshot.contentHash !== 'string' ||
    !isRecord(snapshot.checksums) ||
    !Array.isArray(snapshot.banks) ||
    !isRecord(snapshot.writer) ||
    typeof snapshot.logicalClock !== 'number'
  ) {
    throw new GenerationError('manifest-mismatch', 'generation snapshot metadata is invalid', {
      path: GENERATION_MANIFEST_FILE,
    })
  }
  for (const bank of manifest.banks) {
    if (
      !isRecord(bank) ||
      typeof bank.bankId !== 'string' ||
      typeof bank.folder !== 'string' ||
      !Array.isArray(bank.webhooks) ||
      !bank.webhooks.every(validWebhookMetadata)
    ) {
      throw new GenerationError('webhook-delivery-field', 'generation bank manifest is invalid')
    }
  }
  if (
    manifest.operationHistory.schemaVersion !== 1 ||
    manifest.operationHistory.file !== OPERATION_HISTORY_ARTIFACT_FILE ||
    typeof manifest.operationHistory.checksum !== 'string' ||
    typeof manifest.operationHistory.count !== 'number'
  ) {
    throw new GenerationError('invalid-history-artifact', 'operation history reference is invalid')
  }
  const historyBytes = files.get(OPERATION_HISTORY_ARTIFACT_FILE)
  if (historyBytes === undefined) {
    throw new GenerationError('missing-history-artifact', 'operation-history.json is missing', {
      path: OPERATION_HISTORY_ARTIFACT_FILE,
    })
  }
  if (sha256(historyBytes) !== manifest.operationHistory.checksum) {
    throw new GenerationError(
      'history-checksum-mismatch',
      'operation-history.json checksum does not match',
      {
        path: OPERATION_HISTORY_ARTIFACT_FILE,
      },
    )
  }
  let artifact: OperationHistoryArtifact
  try {
    artifact = parseOperationHistoryArtifact(historyBytes)
  } catch (error) {
    throw new GenerationError('invalid-history-artifact', 'operation-history.json is invalid', {
      path: OPERATION_HISTORY_ARTIFACT_FILE,
      cause: error,
    })
  }
  if (artifact.entries.length !== manifest.operationHistory.count) {
    throw new GenerationError(
      'invalid-history-artifact',
      'operation history count does not match',
      {
        path: OPERATION_HISTORY_ARTIFACT_FILE,
      },
    )
  }
  for (const [path, bytes] of files) {
    const basename = path.split('/').at(-1)?.toLowerCase()
    if (basename === 'webhooks.json') {
      throw new GenerationError('webhook-row-present', `raw webhook rows are present at ${path}`, {
        path,
      })
    }
    if (path.endsWith('.json')) {
      let parsed: unknown
      try {
        parsed = decodeJson(bytes)
      } catch {
        throw new GenerationError('manifest-mismatch', `${path} is not valid JSON`, { path })
      }
      if (path.endsWith('/data/async_operations.json') || path === 'data/async_operations.json') {
        if (!Array.isArray(parsed)) {
          throw new GenerationError('invalid-generation', `${path} is not an array`, { path })
        }
        parsed.forEach((row, index) => {
          const rowPath = `${path}[${index}]`
          if (!isRecord(row)) {
            throw new GenerationError('invalid-generation', `${rowPath} is not an object`, {
              path: rowPath,
            })
          }
          for (const key of Object.keys(row)) {
            if (!ASYNC_OPERATION_KEYS.has(key)) {
              throw new GenerationError(
                'unknown-operation-field',
                `${rowPath}.${key} is not a classified async_operations field`,
                { path: `${rowPath}.${key}` },
              )
            }
          }
          if (
            typeof row.operation_type !== 'string' ||
            !KNOWN_OPERATION_TYPES.has(row.operation_type)
          ) {
            throw new GenerationError(
              'unknown-operation-type',
              `${rowPath} has an unknown operation type`,
              {
                path: rowPath,
              },
            )
          }
          if (row.status === 'pending' || row.status === 'processing') {
            throw new GenerationError(
              'live-operation-row',
              `${rowPath} is still pending/processing`,
              {
                path: rowPath,
              },
            )
          }
          if ('task_payload' in row) {
            throw new GenerationError(
              'operation-payload-present',
              `${rowPath} still carries task_payload`,
              {
                path: `${rowPath}.task_payload`,
              },
            )
          }
          const resultValue = parseJsonEncoded(row.result_metadata)
          if (row.operation_type === 'webhook_delivery') {
            if (isRecord(resultValue)) {
              validateClassifiedJson(
                resultValue,
                `${rowPath}.result_metadata`,
                WEBHOOK_RESULT_KEYS,
                'webhook result',
              )
            } else if (Array.isArray(resultValue)) {
              throw new GenerationError(
                'unknown-operation-field',
                `${rowPath}.result_metadata is an unclassified array`,
                { path: `${rowPath}.result_metadata` },
              )
            }
            const deliveryHit = containsForbiddenDeliveryKeys(
              resultValue,
              `${rowPath}.result_metadata`,
            )
            if (deliveryHit !== undefined) {
              throw new GenerationError(
                'webhook-delivery-field',
                `delivery field is present at ${deliveryHit}`,
                {
                  path: deliveryHit,
                },
              )
            }
          } else if (resultValue !== undefined && resultValue !== null) {
            if (!isRecord(resultValue) && !Array.isArray(resultValue)) {
              throw new GenerationError(
                'unknown-operation-field',
                `${rowPath}.result_metadata is not classified operation result JSON`,
                { path: `${rowPath}.result_metadata` },
              )
            }
            const deliveryHit = containsForbiddenDeliveryKeys(
              resultValue,
              `${rowPath}.result_metadata`,
            )
            if (deliveryHit !== undefined) {
              throw new GenerationError(
                'webhook-delivery-field',
                `delivery field is present at ${deliveryHit}`,
                { path: deliveryHit },
              )
            }
          }
          if (typeof row.error_message === 'string') {
            const parsedError = parseJsonEncoded(row.error_message)
            if (isRecord(parsedError) || Array.isArray(parsedError)) {
              if (row.operation_type === 'webhook_delivery') {
                validateClassifiedJson(
                  parsedError,
                  `${rowPath}.error_message`,
                  ERROR_JSON_KEYS,
                  'operation error',
                )
              }
            }
            const errorDelivery = containsForbiddenDeliveryKeys(
              parsedError,
              `${rowPath}.error_message`,
            )
            if (errorDelivery !== undefined) {
              throw new GenerationError(
                'webhook-delivery-field',
                `delivery field is present at ${errorDelivery}`,
                { path: errorDelivery },
              )
            }
          }
        })
      }
      if (path !== 'operation-history.json') {
        const manifestDelivery = findForwardedDeliveryKey(parsed, path)
        if (manifestDelivery !== undefined) {
          throw new GenerationError(
            'webhook-delivery-field',
            `delivery field is present at ${manifestDelivery}`,
            {
              path: manifestDelivery,
            },
          )
        }
      }
      for (const sentinel of options.sentinels ?? []) {
        if (sentinel === '') continue
        if (new TextDecoder().decode(bytes).includes(sentinel)) {
          throw new GenerationError('sentinel-hit', `webhook sentinel hit at ${path}`, { path })
        }
      }
    } else {
      for (const sentinel of options.sentinels ?? []) {
        if (findSentinelInBytes(bytes, [sentinel]) !== undefined) {
          throw new GenerationError('sentinel-hit', `webhook sentinel hit at ${path}`, { path })
        }
      }
    }
  }
  const actualFiles = new Map<string, Uint8Array>()
  for (const [path, bytes] of files) {
    if (path === GENERATION_MANIFEST_FILE) continue
    actualFiles.set(path, bytes)
  }
  const expectedPaths = Object.keys(snapshot.checksums).sort()
  const actualPaths = [...actualFiles.keys()].sort()
  if (
    expectedPaths.length !== actualPaths.length ||
    expectedPaths.some((path, index) => path !== actualPaths[index])
  ) {
    throw new GenerationError(
      'checksum-mismatch',
      'generation file list does not match its manifest checksums',
    )
  }
  for (const [path, expected] of Object.entries(snapshot.checksums)) {
    const bytes = actualFiles.get(path)
    if (bytes === undefined || sha256(bytes) !== expected) {
      throw new GenerationError('checksum-mismatch', `generation checksum mismatch at ${path}`, {
        path,
      })
    }
  }
  return manifest
}

function findForwardedDeliveryKey(value: unknown, path: string): string | undefined {
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const hit = findForwardedDeliveryKey(value[index], `${path}[${index}]`)
      if (hit !== undefined) return hit
    }
    return undefined
  }
  if (!isRecord(value)) return undefined
  // Generation manifests may carry only opaque deliveryRef metadata, never HTTP config or secrets.
  if (path === GENERATION_MANIFEST_FILE) {
    if ('url' in value || 'secret' in value || 'http_config' in value || 'httpConfig' in value) {
      return path
    }
  }
  for (const [key, entry] of Object.entries(value)) {
    const hit = findForwardedDeliveryKey(entry, `${path}.${key}`)
    if (hit !== undefined) return hit
  }
  return undefined
}

function isGenerationManifest(value: unknown): value is GenerationManifest {
  return (
    isRecord(value) &&
    value.schemaVersion === GENERATION_SCHEMA_VERSION &&
    isRecord(value.snapshot) &&
    typeof value.snapshot.generationId === 'string' &&
    Array.isArray(value.banks) &&
    isRecord(value.operationHistory)
  )
}

interface GitResult {
  readonly code: number
  readonly stdout: Buffer
  readonly stderr: string
}

const GIT_BASE_ENV: NodeJS.ProcessEnv = {
  GIT_TERMINAL_PROMPT: '0',
  GCM_INTERACTIVE: 'never',
  SSH_ASKPASS_REQUIRE: 'never',
}

function git(
  args: readonly string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<GitResult> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn('git', [...args], {
      cwd: options.cwd,
      env: { ...process.env, ...GIT_BASE_ENV, ...options.env },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    const stdout: Buffer[] = []
    let stderr = ''
    child.stdout?.on('data', (chunk: Buffer) => stdout.push(chunk))
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = `${stderr}${String(chunk)}`.slice(-64_000)
    })
    child.on('error', (error) => reject(error))
    child.on('close', (code) => {
      resolvePromise({ code: code ?? 1, stdout: Buffer.concat(stdout), stderr: stderr.trim() })
    })
  })
}

async function gitText(
  args: readonly string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<string> {
  const result = await git(args, options)
  if (result.code !== 0) {
    throw new GenerationError(
      'invalid-generation',
      `git ${args[0] ?? ''} failed: ${result.stderr || result.stdout.toString().trim()}`,
    )
  }
  return result.stdout.toString('utf8').trim()
}

async function ensureBareRepo(
  repoDir: string,
  remote: string,
  extraEnv: NodeJS.ProcessEnv = {},
): Promise<void> {
  if (!existsSync(repoDir)) {
    mkdirSync(dirname(repoDir), { recursive: true })
    const init = await git(['init', '--bare', repoDir], { cwd: dirname(repoDir) })
    if (init.code !== 0) {
      throw new GenerationError(
        'remote-unavailable',
        `cannot create local mirror repository: ${init.stderr}`,
      )
    }
  }
  const env = { GIT_DIR: repoDir, ...extraEnv }
  const current = await git(['remote', 'get-url', 'origin'], { env })
  if (current.code !== 0) {
    const added = await git(['remote', 'add', 'origin', remote], { env })
    if (added.code !== 0) {
      throw new GenerationError(
        'remote-unavailable',
        `cannot configure the memory remote: ${added.stderr}`,
      )
    }
  } else if (current.stdout.toString('utf8').trim() !== remote) {
    const changed = await git(['remote', 'set-url', 'origin', remote], { env })
    if (changed.code !== 0) {
      throw new GenerationError(
        'remote-unavailable',
        `cannot update the memory remote: ${changed.stderr}`,
      )
    }
  }
}

async function fetchRemoteHead(
  repoDir: string,
  remote: string,
  branch: string,
  extraEnv: NodeJS.ProcessEnv = {},
): Promise<string | null> {
  await ensureBareRepo(repoDir, remote, extraEnv)
  const env = { GIT_DIR: repoDir, ...extraEnv }
  const listed = await git(['ls-remote', '--heads', 'origin', `refs/heads/${branch}`], { env })
  if (listed.code !== 0) {
    throw new GenerationError(
      'remote-unavailable',
      `memory remote is unavailable: ${listed.stderr || listed.stdout.toString().trim()}`,
    )
  }
  const line = listed.stdout
    .toString('utf8')
    .split(/\r?\n/u)
    .find((entry) => entry.trim() !== '')
  if (line === undefined) {
    await git(['update-ref', '-d', `refs/remotes/origin/${branch}`], { env })
    return null
  }
  const head = line.split(/\s+/u)[0]
  if (head === undefined || !/^[a-f0-9]{40,64}$/u.test(head)) {
    throw new GenerationError('remote-unavailable', 'memory remote returned an invalid branch head')
  }
  const fetched = await git(
    ['fetch', '--quiet', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`],
    { env },
  )
  if (fetched.code !== 0) {
    throw new GenerationError(
      'remote-unavailable',
      `cannot fetch the memory branch: ${fetched.stderr}`,
    )
  }
  return head
}

function gitBlobEnv(repoDir: string, workTree: string, indexFile: string): NodeJS.ProcessEnv {
  return {
    GIT_DIR: repoDir,
    GIT_WORK_TREE: workTree,
    GIT_INDEX_FILE: indexFile,
    GIT_AUTHOR_NAME: 'Hindsight Export',
    GIT_AUTHOR_EMAIL: 'hindsight-export@localhost',
    GIT_COMMITTER_NAME: 'Hindsight Export',
    GIT_COMMITTER_EMAIL: 'hindsight-export@localhost',
  }
}

function writeFilesToDirectory(files: ReadonlyMap<string, Uint8Array>, directory: string): void {
  rmSync(directory, { recursive: true, force: true })
  mkdirSync(directory, { recursive: true })
  for (const [path, bytes] of files) {
    if (path.includes('..') || path.startsWith('/') || path.startsWith('\\')) {
      throw new GenerationError('invalid-generation', `generation path is unsafe: ${path}`)
    }
    const target = join(directory, ...path.split('/'))
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, bytes)
  }
}

async function commitGenerationTree(
  repoDir: string,
  files: ReadonlyMap<string, Uint8Array>,
  parentCommit: string | null,
  message: string,
): Promise<string> {
  const tempDir = mkdtempSync(join(tmpdir(), 'dsh-hindsight-generation-'))
  const workTree = join(tempDir, 'tree')
  const indexFile = join(tempDir, 'index')
  try {
    writeFilesToDirectory(files, workTree)
    const env = gitBlobEnv(repoDir, workTree, indexFile)
    const added = await git(['add', '--all', '--force', '.'], { cwd: workTree, env })
    if (added.code !== 0) {
      throw new GenerationError(
        'invalid-generation',
        `cannot stage generation tree: ${added.stderr}`,
      )
    }
    const tree = await gitText(['write-tree'], { env })
    const args = ['commit-tree', tree]
    if (parentCommit !== null) args.push('-p', parentCommit)
    args.push('-m', message)
    const committed = await git(args, { env })
    if (committed.code !== 0) {
      throw new GenerationError(
        'invalid-generation',
        `cannot create generation commit: ${committed.stderr}`,
      )
    }
    const commit = committed.stdout.toString('utf8').trim()
    if (!/^[a-f0-9]{40,64}$/u.test(commit)) {
      throw new GenerationError('invalid-generation', 'generation commit has no valid object id')
    }
    return commit
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
}

async function updateLocalRefs(repoDir: string, branch: string, commit: string): Promise<void> {
  const env = { GIT_DIR: repoDir }
  for (const ref of [`refs/heads/${branch}`, `refs/remotes/origin/${branch}`]) {
    const updated = await git(['update-ref', ref, commit], { env })
    if (updated.code !== 0) {
      throw new GenerationError(
        'invalid-generation',
        `cannot update local ref ${ref}: ${updated.stderr}`,
      )
    }
  }
}

async function pushNonForce(
  repoDir: string,
  branch: string,
  expectedHead: string | null,
  commit: string,
  extraEnv: NodeJS.ProcessEnv = {},
  assertWriter?: () => void,
): Promise<{ pushed: boolean; rejected: boolean; reason?: string }> {
  const env = { GIT_DIR: repoDir, ...extraEnv }
  // Explicit expected-head check; the non-force push below is the final race guard.
  const listed = await git(['ls-remote', '--heads', 'origin', `refs/heads/${branch}`], { env })
  if (listed.code !== 0) {
    return { pushed: false, rejected: false, reason: listed.stderr || 'remote unavailable' }
  }
  const current =
    listed.stdout
      .toString('utf8')
      .split(/\r?\n/u)
      .find((line) => line.trim() !== '')
      ?.split(/\s+/u)[0] ?? null
  if (current !== expectedHead) {
    return { pushed: false, rejected: true, reason: 'remote branch head moved before push' }
  }
  if (expectedHead !== null && commit === expectedHead) {
    return { pushed: true, rejected: false }
  }
  try {
    assertWriter?.()
  } catch (error) {
    return {
      pushed: false,
      rejected: false,
      reason: error instanceof Error ? error.message : 'writer ownership changed',
    }
  }
  const pushed = await git(['push', '--porcelain', 'origin', `${commit}:refs/heads/${branch}`], {
    env,
  })
  if (pushed.code === 0) return { pushed: true, rejected: false }
  const detail = `${pushed.stdout.toString('utf8')}\n${pushed.stderr}`
  const rejected = /non-fast-forward|fetch first|\[rejected\]|stale info|failed to push/iu.test(
    detail,
  )
  return {
    pushed: false,
    rejected,
    reason: detail.trim().split(/\r?\n/u).at(-1) ?? 'push failed',
  }
}

/** Read every file of a generation commit directly from Git objects. */
export async function readGenerationAtCommit(
  repoDir: string,
  commit: string,
): Promise<{ files: Map<string, Uint8Array>; manifest: GenerationManifest }> {
  const env = { GIT_DIR: repoDir }
  const listed = await git(['ls-tree', '-r', '-z', commit], { env })
  if (listed.code !== 0) {
    throw new GenerationError('invalid-remote-generation', `cannot inspect generation ${commit}`, {
      cause: listed.stderr,
    })
  }
  const files = new Map<string, Uint8Array>()
  for (const entry of listed.stdout.toString('utf8').split('\0')) {
    if (entry.trim() === '') continue
    const tab = entry.indexOf('\t')
    if (tab < 0) continue
    const [mode, type, objectId] = entry.slice(0, tab).split(' ')
    const path = entry.slice(tab + 1)
    if (mode === '120000' || type !== 'blob' || objectId === undefined) {
      throw new GenerationError(
        'invalid-remote-generation',
        `generation contains unsupported entry ${path}`,
      )
    }
    const blob = await git(['cat-file', 'blob', objectId], { env })
    if (blob.code !== 0) {
      throw new GenerationError('invalid-remote-generation', `cannot read generation file ${path}`)
    }
    files.set(path, new Uint8Array(blob.stdout))
  }
  const manifestBytes = files.get(GENERATION_MANIFEST_FILE)
  if (manifestBytes === undefined) {
    throw new GenerationError(
      'invalid-remote-generation',
      'remote generation has no generation.json',
    )
  }
  let manifest: unknown
  try {
    manifest = decodeJson(manifestBytes)
  } catch {
    throw new GenerationError('invalid-remote-generation', 'remote generation.json is invalid')
  }
  if (!isGenerationManifest(manifest)) {
    throw new GenerationError('invalid-remote-generation', 'remote generation manifest is invalid')
  }
  validateGenerationForPublication(files)
  return { files, manifest }
}

/** List generation commits on a local ref/branch newest first. */
export async function listGenerationCommits(repoDir: string, ref: string): Promise<string[]> {
  const env = { GIT_DIR: repoDir }
  const result = await git(['log', '--format=%H', ref], { env })
  if (result.code !== 0) return []
  return result.stdout
    .toString('utf8')
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== '')
}

function readFilesFromDirectory(directory: string, prefix = ''): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>()
  for (const entry of readdirSync(join(directory, prefix), { withFileTypes: true })) {
    const relativePath = prefix === '' ? entry.name : `${prefix}/${entry.name}`
    if (entry.isDirectory()) {
      for (const [path, bytes] of readFilesFromDirectory(directory, relativePath))
        files.set(path, bytes)
    } else if (entry.isFile()) {
      files.set(
        relativePath,
        new Uint8Array(readFileSync(join(directory, ...relativePath.split('/')))),
      )
    }
  }
  return files
}

function reparentGeneration(
  build: { files: ReadonlyMap<string, Uint8Array>; manifest: GenerationManifest },
  remote: GenerationManifest,
  createdAt: string,
): { files: Map<string, Uint8Array>; manifest: GenerationManifest } {
  const previous = build.manifest.snapshot
  const generationId = `snap-${sha256(
    `${previous.writer.nodeId}:${previous.writer.generation}:${previous.logicalClock}:${previous.contentHash}:${remote.snapshot.generationId}`,
  ).slice(0, 24)}`
  const snapshot: SnapshotMetadata = {
    ...previous,
    generationId,
    parentId: remote.snapshot.generationId,
    ancestorIds: [
      remote.snapshot.generationId,
      ...remote.snapshot.ancestorIds.filter((id) => id !== remote.snapshot.generationId),
    ],
    createdAt,
  }
  const manifest: GenerationManifest = { ...build.manifest, snapshot }
  const files = new Map(build.files)
  files.set(GENERATION_MANIFEST_FILE, encodeJson(manifest))
  return { files, manifest }
}

export interface GenerationPublisherOptions {
  readonly repoDir: string
  readonly stateDir: string
  readonly remote: string
  readonly branch: string
  readonly retryDir?: string
  readonly quarantineDir?: string
  readonly retainedDir?: string
  readonly now?: () => Date
  readonly maxConflictRetries?: number
  readonly readSentinels?: () => Promise<readonly string[]>
  readonly assertWriter?: () => void
  readonly gitEnv?: NodeJS.ProcessEnv
}

export interface PublishGenerationResult {
  readonly status: 'published' | 'unchanged' | 'remote-winner' | 'deferred'
  readonly commit?: string
  readonly generationId?: string
  readonly manifest?: GenerationManifest
  readonly comparison?: SnapshotComparison
  readonly queuePath?: string
  readonly quarantinePath?: string
  readonly retainedPath?: string
  readonly reason?: string
  readonly attempts: number
}

export interface PendingGeneration {
  readonly files: ReadonlyMap<string, Uint8Array>
  readonly manifest: GenerationManifest
  readonly queuePath: string
}

/** Writer-side immutable publication with retry queue, quarantine and full-snapshot descendants. */
export class GenerationPublisher {
  private readonly options: GenerationPublisherOptions
  private readonly retryDir: string
  private readonly quarantineDir: string
  private readonly retainedDir: string
  private readonly now: () => Date
  private readonly maxConflictRetries: number

  constructor(options: GenerationPublisherOptions) {
    this.options = options
    this.retryDir = options.retryDir ?? join(options.stateDir, 'publish-retry')
    this.quarantineDir = options.quarantineDir ?? join(options.stateDir, 'quarantine')
    this.retainedDir = options.retainedDir ?? join(options.stateDir, 'retained')
    this.now = options.now ?? (() => new Date())
    this.maxConflictRetries = Math.max(1, options.maxConflictRetries ?? 4)
  }

  private async sentinels(): Promise<readonly string[]> {
    return this.options.readSentinels === undefined ? [] : await this.options.readSentinels()
  }

  /** Stage a validated full generation in the independent retry queue. */
  async stage(generation: GenerationBuild, sentinels?: readonly string[]): Promise<string> {
    validateGenerationForPublication(generation.files, {
      sentinels: sentinels ?? (await this.sentinels()),
    })
    const queuePath = join(this.retryDir, generation.snapshot.generationId)
    writeFilesToDirectory(generation.files, queuePath)
    return queuePath
  }

  /** Publish a freshly built generation, staging it first so outages never lose it. */
  async publish(generation: GenerationBuild): Promise<PublishGenerationResult> {
    const sentinels = await this.sentinels()
    validateGenerationForPublication(generation.files, { sentinels })
    const queuePath = await this.stage(generation, sentinels)
    return await this.publishStaged(
      {
        files: generation.files,
        manifest: generation.manifest,
      },
      queuePath,
      sentinels,
    )
  }

  /** Publish an already staged generation; retry is independent of a new export cycle. */
  async publishStaged(
    staged: { files: ReadonlyMap<string, Uint8Array>; manifest: GenerationManifest },
    queuePath: string,
    sentinels: readonly string[],
  ): Promise<PublishGenerationResult> {
    validateGenerationForPublication(staged.files, { sentinels })
    let build = staged
    let attempts = 0
    let lastReason = 'remote publication did not complete'
    while (attempts < this.maxConflictRetries) {
      attempts += 1
      try {
        this.options.assertWriter?.()
      } catch (error) {
        return {
          status: 'deferred',
          reason: error instanceof Error ? error.message : 'writer ownership changed',
          queuePath,
          attempts,
        }
      }
      let remoteHead: string | null
      try {
        remoteHead = await fetchRemoteHead(
          this.options.repoDir,
          this.options.remote,
          this.options.branch,
          this.options.gitEnv,
        )
      } catch (error) {
        const reason = error instanceof Error ? error.message : 'remote unavailable'
        return { status: 'deferred', reason, queuePath, attempts }
      }
      let remote: { files: Map<string, Uint8Array>; manifest: GenerationManifest } | undefined
      if (remoteHead !== null) {
        try {
          remote = await readGenerationAtCommit(this.options.repoDir, remoteHead)
        } catch (error) {
          return {
            status: 'deferred',
            reason: error instanceof Error ? error.message : 'remote generation is invalid',
            queuePath,
            attempts,
          }
        }
      }
      if (remote !== undefined) {
        const localSnapshot = build.manifest.snapshot
        const comparison = compareSnapshotFreshness(localSnapshot, remote.manifest.snapshot)
        if (
          comparison.winner === 'equal' &&
          localSnapshot.contentHash === remote.manifest.snapshot.contentHash
        ) {
          await updateLocalRefs(this.options.repoDir, this.options.branch, remoteHead as string)
          rmSync(queuePath, { recursive: true, force: true })
          return {
            status: 'unchanged',
            commit: remoteHead as string,
            generationId: remote.manifest.snapshot.generationId,
            manifest: remote.manifest,
            comparison,
            attempts,
          }
        }
        if (comparison.winner === 'right' || comparison.winner === 'equal') {
          const retained = retainLosingSnapshot(
            this.quarantineDir,
            { winner: remote.manifest.snapshot, loser: localSnapshot, comparison },
            packArchive(staged.files),
            { retainedAt: this.now().toISOString(), archiveFileName: 'generation.zip' },
          )
          rmSync(queuePath, { recursive: true, force: true })
          return {
            status: 'remote-winner',
            commit: remoteHead as string,
            generationId: remote.manifest.snapshot.generationId,
            manifest: remote.manifest,
            comparison,
            quarantinePath: retained.directory,
            queuePath,
            attempts,
          }
        }
        build = reparentGeneration(build, remote.manifest, this.now().toISOString())
      }
      const commit = await commitGenerationTree(
        this.options.repoDir,
        build.files,
        remoteHead,
        `hindsight generation ${build.manifest.snapshot.generationId}`,
      )
      let pushed: { pushed: boolean; rejected: boolean; reason?: string }
      try {
        pushed = await pushNonForce(
          this.options.repoDir,
          this.options.branch,
          remoteHead,
          commit,
          this.options.gitEnv,
          this.options.assertWriter,
        )
      } catch (error) {
        pushed = {
          pushed: false,
          rejected: false,
          reason: error instanceof Error ? error.message : 'push failed',
        }
      }
      if (pushed.pushed) {
        await updateLocalRefs(this.options.repoDir, this.options.branch, commit)
        const retainedPath = join(this.retainedDir, build.manifest.snapshot.generationId)
        writeFilesToDirectory(build.files, retainedPath)
        rmSync(queuePath, { recursive: true, force: true })
        return {
          status: 'published',
          commit,
          generationId: build.manifest.snapshot.generationId,
          manifest: build.manifest,
          ...(remote === undefined
            ? {}
            : {
                comparison: compareSnapshotFreshness(
                  build.manifest.snapshot,
                  remote.manifest.snapshot,
                ),
              }),
          queuePath,
          retainedPath,
          attempts,
        }
      }
      lastReason = pushed.reason ?? 'push failed'
      if (!pushed.rejected) {
        return { status: 'deferred', reason: lastReason, queuePath, attempts }
      }
      // Re-fetch and re-compare rather than force or rebase; the next loop may reparent.
    }
    return {
      status: 'deferred',
      reason: `remote head kept moving: ${lastReason}`,
      queuePath,
      attempts,
    }
  }

  /** Retry every staged generation without running a new export. */
  async retryPending(): Promise<PublishGenerationResult[]> {
    if (!existsSync(this.retryDir)) return []
    const sentinels = await this.sentinels()
    const results: PublishGenerationResult[] = []
    for (const name of readdirSync(this.retryDir).sort()) {
      const queuePath = join(this.retryDir, name)
      const files = readFilesFromDirectory(queuePath)
      const manifestBytes = files.get(GENERATION_MANIFEST_FILE)
      if (manifestBytes === undefined) {
        results.push({
          status: 'deferred',
          reason: 'queued generation is incomplete',
          queuePath,
          attempts: 0,
        })
        continue
      }
      let manifest: GenerationManifest
      try {
        const parsed = decodeJson(manifestBytes)
        if (!isGenerationManifest(parsed)) throw new Error('invalid manifest')
        manifest = parsed
      } catch {
        results.push({
          status: 'deferred',
          reason: 'queued generation manifest is invalid',
          queuePath,
          attempts: 0,
        })
        continue
      }
      try {
        results.push(await this.publishStaged({ files, manifest }, queuePath, sentinels))
      } catch (error) {
        results.push({
          status: 'deferred',
          reason: error instanceof Error ? error.message : 'publish guard failed',
          queuePath,
          attempts: 0,
        })
      }
    }
    return results
  }

  /** List retained local generation directories (newest first). */
  listRetained(): string[] {
    if (!existsSync(this.retainedDir)) return []
    return readdirSync(this.retainedDir).sort().reverse()
  }

  /** Read every locally staged/unpublished generation in the independent retry queue. */
  async listPendingGenerations(): Promise<PendingGeneration[]> {
    if (!existsSync(this.retryDir)) return []
    const result: PendingGeneration[] = []
    for (const name of readdirSync(this.retryDir).sort()) {
      const queuePath = join(this.retryDir, name)
      const files = readFilesFromDirectory(queuePath)
      const manifestBytes = files.get(GENERATION_MANIFEST_FILE)
      if (manifestBytes === undefined) continue
      try {
        const parsed = decodeJson(manifestBytes)
        if (isGenerationManifest(parsed)) {
          result.push({ files, manifest: parsed, queuePath })
        }
      } catch {
        // An incomplete queued directory is not a generation candidate.
      }
    }
    return result
  }
}

export interface FollowerMirrorOptions {
  readonly repoDir: string
  readonly remote: string
  readonly branch: string
  readonly gitEnv?: NodeJS.ProcessEnv
}

/** Read-only follower mirror: fetch updates only, never publishes or pushes. */
export class FollowerMirror {
  private readonly options: FollowerMirrorOptions
  private commitValue: string | null = null

  constructor(options: FollowerMirrorOptions) {
    this.options = options
  }

  get commit(): string | null {
    return this.commitValue
  }

  async sync(): Promise<{
    updated: boolean
    commit: string | null
    manifest?: GenerationManifest
  }> {
    const head = await fetchRemoteHead(
      this.options.repoDir,
      this.options.remote,
      this.options.branch,
      this.options.gitEnv,
    )
    const previous = this.commitValue
    this.commitValue = head
    if (head === null) return { updated: previous !== null, commit: null }
    const env = { GIT_DIR: this.options.repoDir }
    const updatedRef = await git(
      ['update-ref', `refs/remotes/origin/${this.options.branch}`, head],
      { env },
    )
    if (updatedRef.code !== 0) {
      throw new GenerationError('remote-unavailable', 'cannot update the follower mirror ref')
    }
    const generation = await readGenerationAtCommit(this.options.repoDir, head)
    return {
      updated: previous !== head,
      commit: head,
      manifest: generation.manifest,
    }
  }

  async readCurrent(): Promise<
    | {
        commit: string
        files: Map<string, Uint8Array>
        manifest: GenerationManifest
      }
    | undefined
  > {
    if (this.commitValue === null) return undefined
    const generation = await readGenerationAtCommit(this.options.repoDir, this.commitValue)
    return { commit: this.commitValue, ...generation }
  }

  /** Resolve the closest fetched ancestor generation for document-only conflict merge. */
  async readCommonAncestorGeneration(
    ancestorIds: readonly string[],
  ): Promise<{ files: Map<string, Uint8Array>; manifest: GenerationManifest } | undefined> {
    if (ancestorIds.length === 0) return undefined
    const listed = await git(['log', '--all', '--format=%H'], {
      env: { GIT_DIR: this.options.repoDir },
    })
    if (listed.code !== 0) return undefined
    const wanted = new Set(ancestorIds)
    for (const commit of listed.stdout.toString('utf8').split(/\r?\n/u)) {
      const trimmed = commit.trim()
      if (trimmed === '') continue
      try {
        const generation = await readGenerationAtCommit(this.options.repoDir, trimmed)
        if (wanted.has(generation.manifest.snapshot.generationId)) return generation
      } catch {
        // Non-generation commits in the mirror are ignored.
      }
    }
    return undefined
  }
}
