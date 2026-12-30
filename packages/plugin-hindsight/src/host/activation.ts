/** Activation reconciliation, durable inert history and protected webhook rehydration. */
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  type InertOperationRecord,
  OPERATION_HISTORY_ARTIFACT_FILE,
  type OperationHistoryArtifact,
  parseOperationHistoryArtifact,
} from './backup-sanitizer.js'
import {
  type ConflictMergeResult,
  type HindsightDocumentMergeApi,
  reconcileConflictMerge,
} from './conflict-merge.js'
import {
  type FollowerMirror,
  GENERATION_MANIFEST_FILE,
  GenerationError,
  type GenerationManifest,
  type GenerationPublisher,
  type PendingGeneration,
  type PublishGenerationResult,
  validateGenerationForPublication,
} from './export-generations.js'
import { packArchive } from './export-zip.js'
import {
  compareSnapshotFreshness,
  retainLosingSnapshot,
  type SnapshotComparison,
} from './snapshot-version.js'
import {
  deliverySensitiveValues,
  normalizeHttpConfig,
  type ProtectedWebhookDelivery,
  type WebhookDeliveryPayload,
  type WebhookDeliverySidecar,
  type WebhookHttpConfig,
} from './webhook-delivery-sidecar.js'

export const OPERATION_HISTORY_STORE_FILE = 'operation-history-store.json'

/** Durable plugin-owned inert operation history. Never exposed to Hindsight's queue. */
export class OperationHistoryStore {
  private readonly path: string

  constructor(stateDirOrPath: string) {
    this.path = stateDirOrPath.endsWith('.json')
      ? stateDirOrPath
      : join(stateDirOrPath, OPERATION_HISTORY_STORE_FILE)
  }

  load(): OperationHistoryArtifact {
    if (!existsSync(this.path)) return { schemaVersion: 1, entries: [] }
    let bytes: Uint8Array
    try {
      bytes = new Uint8Array(readFileSync(this.path))
    } catch (error) {
      throw new Error(
        `durable operation history is unreadable: ${error instanceof Error ? error.message : 'read error'}`,
      )
    }
    return parseOperationHistoryArtifact(bytes)
  }

  list(): readonly InertOperationRecord[] {
    return this.load().entries
  }

  /**
   * Atomically replace the durable store from a verified generation artifact.
   * A failure leaves the previous complete store untouched.
   */
  replaceFromArtifact(
    artifact: OperationHistoryArtifact,
    expectedChecksum?: string,
  ): OperationHistoryArtifact {
    const bytes = new TextEncoder().encode(JSON.stringify(artifact, null, 2))
    if (expectedChecksum !== undefined) {
      const actual = createHash('sha256').update(bytes).digest('hex')
      const compact = new TextEncoder().encode(JSON.stringify(artifact))
      const actualCompact = createHash('sha256').update(compact).digest('hex')
      if (expectedChecksum !== actual && expectedChecksum !== actualCompact) {
        throw new Error('operation-history artifact checksum does not match')
      }
    }
    try {
      parseOperationHistoryArtifact(bytes)
    } catch (error) {
      throw new Error(
        `operation-history artifact is invalid: ${error instanceof Error ? error.message : 'invalid data'}`,
      )
    }
    mkdirSync(dirname(this.path), { recursive: true })
    const temporary = `${this.path}.${randomUUID()}.tmp`
    try {
      writeFileSync(temporary, bytes)
      renameSync(temporary, this.path)
    } catch (error) {
      try {
        rmSync(temporary, { force: true })
      } catch {
        // Best-effort cleanup leaves the previous complete store authoritative.
      }
      throw new Error(
        `durable operation history could not be written atomically: ${error instanceof Error ? error.message : 'write error'}`,
      )
    } finally {
      try {
        rmSync(temporary, { force: true })
      } catch {
        // Best-effort temporary cleanup after a successful rename.
      }
    }
    return this.load()
  }
}

export interface HindsightWebhookInput {
  readonly url: string
  readonly secret: string | null
  readonly eventTypes: readonly string[]
  readonly enabled: boolean
  readonly httpConfig: WebhookHttpConfig
}

export interface HindsightWebhookApi {
  createWebhook(bankId: string, input: HindsightWebhookInput): Promise<{ id: string }>
  updateWebhook(
    bankId: string,
    webhookId: string,
    input: HindsightWebhookInput,
  ): Promise<{ id: string }>
}

/** HTTP adapter for the pinned Hindsight webhook API (secrets stay out of URLs/logs). */
export function createHttpHindsightWebhookApi(
  apiUrl: string,
  fetchImpl: typeof fetch = fetch,
): HindsightWebhookApi {
  const base = apiUrl.replace(/\/+$/u, '')
  const body = (input: HindsightWebhookInput): string =>
    JSON.stringify({
      url: input.url,
      secret: input.secret,
      event_types: [...input.eventTypes],
      enabled: input.enabled,
      http_config: input.httpConfig,
    })
  const request = async (path: string, init: RequestInit): Promise<{ id: string }> => {
    const response = await fetchImpl(`${base}${path}`, {
      ...init,
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    })
    if (!response.ok) {
      throw new Error(`Hindsight webhook API answered HTTP ${response.status}`)
    }
    const parsed = (await response.json()) as { id?: unknown }
    if (typeof parsed.id !== 'string' || parsed.id === '') {
      throw new Error('Hindsight webhook API returned no webhook id')
    }
    return { id: parsed.id }
  }
  return {
    createWebhook(bankId, input) {
      return request(`/v1/default/banks/${encodeURIComponent(bankId)}/webhooks`, {
        method: 'POST',
        body: body(input),
      })
    },
    updateWebhook(bankId, webhookId, input) {
      return request(
        `/v1/default/banks/${encodeURIComponent(bankId)}/webhooks/${encodeURIComponent(webhookId)}`,
        { method: 'PATCH', body: body(input) },
      )
    },
  }
}

export interface WebhookBinding {
  readonly apiWebhookId: string
  readonly deliveryRef: string
  readonly updatedAt: string
}

export class WebhookBindingStore {
  private readonly path: string

  constructor(stateDir: string) {
    this.path = join(stateDir, 'webhook-bindings.json')
  }

  load(): Record<string, WebhookBinding> {
    if (!existsSync(this.path)) return {}
    try {
      const parsed = JSON.parse(readFileSync(this.path, 'utf8')) as unknown
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {}
      const result: Record<string, WebhookBinding> = {}
      for (const [key, value] of Object.entries(parsed)) {
        if (
          typeof value === 'object' &&
          value !== null &&
          typeof (value as { apiWebhookId?: unknown }).apiWebhookId === 'string' &&
          typeof (value as { deliveryRef?: unknown }).deliveryRef === 'string'
        ) {
          result[key] = value as WebhookBinding
        }
      }
      return result
    } catch {
      return {}
    }
  }

  save(bindings: Record<string, WebhookBinding>): void {
    mkdirSync(dirname(this.path), { recursive: true })
    const temporary = `${this.path}.${randomUUID()}.tmp`
    writeFileSync(temporary, JSON.stringify(bindings, null, 2), 'utf8')
    renameSync(temporary, this.path)
  }
}

export interface ExpectedBankComposition {
  readonly bankId: string
  readonly documents: number
  readonly facts: number
  readonly observations: number
  readonly mentalModels: number
  readonly knowledgePages: number
  readonly directives: number
  readonly attachments: number
  readonly finishedOperations: number
  readonly includesHistory: boolean
  readonly configuration: Readonly<Record<string, unknown>>
  readonly profile?: Readonly<Record<string, unknown>>
  readonly history: {
    readonly auditLogCount: number
    readonly llmRequestCount: number
    readonly auditLogIds: readonly string[]
    readonly llmRequestIds: readonly string[]
  }
}

export interface ExpectedComposition {
  readonly banks: readonly ExpectedBankComposition[]
  readonly inertOperations: number
}

export interface CompositionVerification {
  readonly ok: boolean
  readonly errors?: readonly string[]
}

export interface ActivationRequiredReadiness {
  readonly llm: boolean
  readonly git: boolean
  readonly repository: boolean
  readonly runtime: boolean
  readonly detail?: string
}

export interface ActivationRuntime {
  /** Start Hindsight in closed maintenance mode on a fresh per-activation instance. */
  startClosed(input: { readonly instanceId: string }): Promise<void>
  /** Import one sanitized bank archive through Hindsight's restore API. */
  importBank(input: { readonly bankId: string; readonly archive: Uint8Array }): Promise<void>
  /** Remove temporary restore-only banks after every target bank was imported. */
  finishRestore?(): Promise<void>
  /** Verify composition and counts before the gateway opens. */
  verifyComposition(expected: ExpectedComposition): Promise<CompositionVerification>
  /** Open the loopback gateway only after admission. */
  openGateway(): Promise<void>
  /** Enable export/push only after readiness. */
  enableExportPush(): Promise<void>
  /** Close an unopened/failed instance; never opens memory. */
  close?(): Promise<void>
}

export interface WebhookRehydrationDiagnostic {
  readonly bankId: string
  readonly webhookId: string
  readonly deliveryRef: string
  readonly status: 'attached' | 'updated' | 'missing-reference' | 'mismatched-reference' | 'failed'
  readonly apiWebhookId?: string
  readonly reason?: string
}

export type ActivationBlockCode =
  | 'ownership-lost'
  | 'remote-unavailable'
  | 'snapshot-missing'
  | 'snapshot-invalid'
  | 'history-artifact-failed'
  | 'runtime-unavailable'
  | 'restore-failed'
  | 'verification-failed'
  | 'required-unmet'
  | 'gateway-failed'
  | 'publish-enable-failed'
  | 'sidecar-unavailable'

export interface ActivationResult {
  readonly status: 'ready' | 'blocked'
  readonly code?: ActivationBlockCode
  readonly reason?: string
  readonly instanceId?: string
  readonly source?: 'remote' | 'local'
  readonly generationId?: string
  readonly manifest?: GenerationManifest
  readonly comparison?: SnapshotComparison
  readonly quarantinedLocalGenerations: readonly string[]
  readonly historyEntries: number
  readonly webhooks: readonly WebhookRehydrationDiagnostic[]
  readonly postPublish?: PublishGenerationResult
  readonly mergeOutcomes?: readonly ConflictMergeResult[]
}

export interface HindsightActivationOptions {
  readonly clusterId: string
  readonly nodeId: string
  readonly writerGeneration: number
  readonly stateDir: string
  readonly mirror: FollowerMirror
  readonly runtime: ActivationRuntime
  readonly sidecar: WebhookDeliverySidecar
  readonly webhookApi?: HindsightWebhookApi
  readonly ownership?: () => void
  readonly requiredReadiness?: () =>
    | Promise<ActivationRequiredReadiness>
    | ActivationRequiredReadiness
  readonly publisher?: GenerationPublisher
  readonly localCandidates?: () => Promise<readonly PendingGeneration[]>
  readonly historyStore?: OperationHistoryStore
  readonly quarantineDir?: string
  readonly now?: () => Date
  readonly log?: (line: string) => void
  readonly mergeApi?: HindsightDocumentMergeApi
  readonly resolveCommonAncestor?: (
    loser: {
      readonly files: ReadonlyMap<string, Uint8Array>
      readonly manifest: GenerationManifest
    },
    winner: {
      readonly files: ReadonlyMap<string, Uint8Array>
      readonly manifest: GenerationManifest
    },
  ) => Promise<
    | { readonly files: ReadonlyMap<string, Uint8Array>; readonly manifest: GenerationManifest }
    | undefined
  >
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function numberField(record: Record<string, unknown>, key: string): number {
  const value = record[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function expectedComposition(
  files: ReadonlyMap<string, Uint8Array>,
  manifest: GenerationManifest,
  inertOperations: number,
): ExpectedComposition {
  const banks: ExpectedBankComposition[] = []
  for (const bank of manifest.banks) {
    const manifestBytes = files.get(`banks/${bank.folder}/manifest.json`)
    if (manifestBytes === undefined) {
      throw new Error(`generation is missing the bank manifest for ${bank.bankId}`)
    }
    const parsed = JSON.parse(new TextDecoder().decode(manifestBytes)) as unknown
    if (!isRecord(parsed)) throw new Error(`bank manifest for ${bank.bankId} is not an object`)
    const opsBytes = files.get(`banks/${bank.folder}/data/async_operations.json`)
    let finishedOperations = 0
    if (opsBytes !== undefined) {
      const ops = JSON.parse(new TextDecoder().decode(opsBytes)) as unknown
      if (Array.isArray(ops)) finishedOperations = ops.length
    }
    const historyRows = (path: string): unknown[] => {
      const bytes = files.get(`banks/${bank.folder}/${path}`)
      if (bytes === undefined) return []
      const parsedHistory = JSON.parse(new TextDecoder().decode(bytes)) as unknown
      if (Array.isArray(parsedHistory)) return parsedHistory
      if (isRecord(parsedHistory)) {
        for (const key of ['items', 'entries', 'rows', 'audit_log', 'llm_requests']) {
          const value = parsedHistory[key]
          if (Array.isArray(value)) return value
        }
      }
      return []
    }
    const historyIds = (rows: readonly unknown[]): string[] =>
      rows
        .map((row) => (isRecord(row) && typeof row.id === 'string' ? row.id : undefined))
        .filter((id): id is string => id !== undefined)
    const auditRows = historyRows('history/audit_log.json')
    const llmRows = historyRows('history/llm_requests.json')
    const banksBytes = files.get(`banks/${bank.folder}/banks.json`)
    const configuration: Record<string, unknown> = {}
    const profile: Record<string, unknown> = {}
    if (banksBytes !== undefined) {
      const parsedBanks = JSON.parse(new TextDecoder().decode(banksBytes)) as unknown
      const bankRows = Array.isArray(parsedBanks)
        ? parsedBanks
        : isRecord(parsedBanks) && Array.isArray(parsedBanks.banks)
          ? parsedBanks.banks
          : []
      const matching =
        bankRows.find((row) => isRecord(row) && row.bank_id === bank.bankId) ??
        bankRows.find((row) => isRecord(row))
      if (isRecord(matching)) {
        if (isRecord(matching.config)) {
          Object.assign(configuration, matching.config)
        } else if (typeof matching.config === 'string') {
          try {
            const parsedConfig = JSON.parse(matching.config) as unknown
            if (isRecord(parsedConfig)) Object.assign(configuration, parsedConfig)
          } catch {
            // A malformed config column is not verifiable as a configuration override.
          }
        }
        if (typeof matching.name === 'string') profile.name = matching.name
        if (isRecord(matching.disposition)) {
          profile.disposition = matching.disposition
        } else if (typeof matching.disposition === 'string') {
          try {
            const parsedDisposition = JSON.parse(matching.disposition) as unknown
            if (isRecord(parsedDisposition)) profile.disposition = parsedDisposition
          } catch {
            // A malformed disposition column is not verifiable as profile fields.
          }
        }
        if (typeof configuration.reflect_mission === 'string') {
          profile.mission = configuration.reflect_mission
        } else if (typeof matching.mission === 'string' && matching.mission !== '') {
          profile.mission = matching.mission
        }
      }
    }
    banks.push({
      bankId: bank.bankId,
      documents: numberField(parsed, 'document_count'),
      facts: numberField(parsed, 'fact_count'),
      observations: numberField(parsed, 'observation_count'),
      mentalModels: numberField(parsed, 'mental_model_count'),
      knowledgePages: numberField(parsed, 'knowledge_page_count'),
      directives: numberField(parsed, 'directive_count'),
      attachments: numberField(parsed, 'attachment_count'),
      finishedOperations,
      includesHistory: parsed.includes_history === true || typeof parsed.scope === 'object',
      configuration,
      ...(Object.keys(profile).length === 0 ? {} : { profile }),
      history: {
        auditLogCount: auditRows.length,
        llmRequestCount: llmRows.length,
        auditLogIds: historyIds(auditRows),
        llmRequestIds: historyIds(llmRows),
      },
    })
  }
  return { banks, inertOperations }
}

/**
 * Reconciles remote/local generations before restoring into a fresh closed
 * instance, loads inert history atomically, verifies composition, rehydrates
 * webhooks only from matching protected references, then opens the gateway.
 */
export class HindsightActivationService {
  private readonly options: HindsightActivationOptions
  private readonly historyStore: OperationHistoryStore
  private readonly bindings: WebhookBindingStore
  private readonly quarantineDir: string
  private readonly now: () => Date
  private activeManifest: GenerationManifest | undefined

  constructor(options: HindsightActivationOptions) {
    this.options = options
    this.historyStore = options.historyStore ?? new OperationHistoryStore(options.stateDir)
    this.bindings = new WebhookBindingStore(options.stateDir)
    this.quarantineDir = options.quarantineDir ?? join(options.stateDir, 'activation-quarantine')
    this.now = options.now ?? (() => new Date())
  }

  private checkOwnership(): boolean {
    try {
      this.options.ownership?.()
      return true
    } catch {
      return false
    }
  }

  private blocked(
    code: ActivationBlockCode,
    reason: string,
    partial: Partial<ActivationResult> = {},
  ): ActivationResult {
    return {
      status: 'blocked',
      code,
      reason,
      quarantinedLocalGenerations: partial.quarantinedLocalGenerations ?? [],
      historyEntries: partial.historyEntries ?? 0,
      webhooks: partial.webhooks ?? [],
      ...partial,
    }
  }

  async activate(): Promise<ActivationResult> {
    if (!this.checkOwnership()) {
      return this.blocked('ownership-lost', 'this node is not the active memory writer')
    }
    let sidecarPayload: WebhookDeliveryPayload
    try {
      sidecarPayload = await this.options.sidecar.readPayload()
    } catch (error) {
      return this.blocked(
        'sidecar-unavailable',
        error instanceof Error ? error.message : 'protected webhook sidecar is unavailable',
      )
    }
    const sentinels = sidecarPayload.redactionRegistry

    let fetched: Awaited<ReturnType<FollowerMirror['sync']>>
    try {
      // Ownership can change while fetching; the caller's sync failure never opens memory.
      fetched = await this.options.mirror.sync()
    } catch (error) {
      if (error instanceof GenerationError) {
        const code =
          error.code === 'missing-history-artifact' ||
          error.code === 'history-checksum-mismatch' ||
          error.code === 'invalid-history-artifact'
            ? 'history-artifact-failed'
            : 'snapshot-invalid'
        return this.blocked(code, error.message)
      }
      return this.blocked(
        'remote-unavailable',
        error instanceof Error ? error.message : 'memory remote is unavailable',
      )
    }
    let remote: Awaited<ReturnType<FollowerMirror['readCurrent']>>
    try {
      remote = fetched.commit === null ? undefined : await this.options.mirror.readCurrent()
    } catch (error) {
      if (error instanceof GenerationError) {
        const code =
          error.code === 'missing-history-artifact' ||
          error.code === 'history-checksum-mismatch' ||
          error.code === 'invalid-history-artifact'
            ? 'history-artifact-failed'
            : 'snapshot-invalid'
        return this.blocked(code, error.message)
      }
      return this.blocked(
        'remote-unavailable',
        error instanceof Error ? error.message : 'remote generation could not be read',
      )
    }
    if (remote === undefined) {
      return this.blocked(
        'snapshot-missing',
        'no published memory generation exists; explicit owner-authorized initialization is required',
      )
    }
    try {
      validateGenerationForPublication(remote.files, { sentinels })
    } catch (error) {
      return this.blocked(
        'snapshot-invalid',
        error instanceof Error ? error.message : 'remote generation failed validation',
      )
    }

    let localCandidates: PendingGeneration[] = []
    try {
      localCandidates = this.options.localCandidates
        ? [...(await this.options.localCandidates())]
        : this.options.publisher
          ? await this.options.publisher.listPendingGenerations()
          : []
      for (const candidate of localCandidates) {
        validateGenerationForPublication(candidate.files, { sentinels })
      }
    } catch (error) {
      return this.blocked(
        'snapshot-invalid',
        error instanceof Error ? error.message : 'local unpublished generation failed validation',
      )
    }

    const quarantined: string[] = []
    const losers: Array<{
      files: ReadonlyMap<string, Uint8Array>
      manifest: GenerationManifest
    }> = []
    let active: {
      files: ReadonlyMap<string, Uint8Array>
      manifest: GenerationManifest
      source: 'remote' | 'local'
      queuePath?: string
    } = { files: remote.files, manifest: remote.manifest, source: 'remote' }
    for (const candidate of localCandidates) {
      const comparison = compareSnapshotFreshness(
        candidate.manifest.snapshot,
        active.manifest.snapshot,
      )
      if (comparison.winner === 'right' || comparison.winner === 'equal') {
        const retained = retainLosingSnapshot(
          this.quarantineDir,
          {
            winner: active.manifest.snapshot,
            loser: candidate.manifest.snapshot,
            comparison,
          },
          packArchive(candidate.files),
          { retainedAt: this.now().toISOString(), archiveFileName: 'generation.zip' },
        )
        quarantined.push(retained.directory)
        losers.push({ files: candidate.files, manifest: candidate.manifest })
      } else {
        losers.push({ files: active.files, manifest: active.manifest })
        if (active.source === 'local' && active.queuePath !== undefined) {
          const previousComparison = compareSnapshotFreshness(
            active.manifest.snapshot,
            candidate.manifest.snapshot,
          )
          if (previousComparison.winner === 'right') {
            const retained = retainLosingSnapshot(
              this.quarantineDir,
              {
                winner: candidate.manifest.snapshot,
                loser: active.manifest.snapshot,
                comparison: previousComparison,
              },
              packArchive(active.files),
              { retainedAt: this.now().toISOString(), archiveFileName: 'generation.zip' },
            )
            quarantined.push(retained.directory)
          }
        }
        active = {
          files: candidate.files,
          manifest: candidate.manifest,
          source: 'local',
          queuePath: candidate.queuePath,
        }
      }
    }
    const divergence =
      active.source === 'local'
        ? compareSnapshotFreshness(active.manifest.snapshot, remote.manifest.snapshot)
        : undefined
    const cleanup = async (): Promise<void> => {
      try {
        await this.options.runtime.close?.()
      } catch {
        // Closing a failed instance is best effort; it never opens memory.
      }
    }

    const instanceId = randomUUID()
    // Every activation opens a fresh Hindsight database; persisted API webhook
    // ids from a previous database cannot be updated or reused.
    this.bindings.save({})
    try {
      await this.options.runtime.startClosed({ instanceId })
    } catch (error) {
      await cleanup()
      return this.blocked(
        'runtime-unavailable',
        error instanceof Error ? error.message : 'Hindsight closed instance could not start',
        { quarantinedLocalGenerations: quarantined, source: active.source },
      )
    }

    let artifact: OperationHistoryArtifact
    try {
      const historyBytes = active.files.get(OPERATION_HISTORY_ARTIFACT_FILE)
      if (historyBytes === undefined) throw new Error('operation-history.json is missing')
      artifact = parseOperationHistoryArtifact(historyBytes)
      const expectedChecksum = active.manifest.operationHistory.checksum
      this.historyStore.replaceFromArtifact(artifact, expectedChecksum)
    } catch (error) {
      await cleanup()
      return this.blocked(
        'history-artifact-failed',
        error instanceof Error ? error.message : 'inert operation history could not be loaded',
        { quarantinedLocalGenerations: quarantined, source: active.source, instanceId },
      )
    }

    try {
      for (const bank of active.manifest.banks) {
        const prefix = `banks/${bank.folder}/`
        const entries = new Map<string, Uint8Array>()
        for (const [path, bytes] of active.files) {
          if (path.startsWith(prefix)) entries.set(path.slice(prefix.length), bytes)
        }
        if (entries.size === 0) {
          throw new Error(`generation has no archive files for bank ${bank.bankId}`)
        }
        await this.options.runtime.importBank({
          bankId: bank.bankId,
          archive: packArchive(entries),
        })
      }
      await this.options.runtime.finishRestore?.()
    } catch (error) {
      await cleanup()
      return this.blocked(
        'restore-failed',
        error instanceof Error ? error.message : 'sanitized Hindsight archive restore failed',
        { quarantinedLocalGenerations: quarantined, source: active.source, instanceId },
      )
    }

    const expected = expectedComposition(active.files, active.manifest, artifact.entries.length)
    let verification: CompositionVerification
    try {
      verification = await this.options.runtime.verifyComposition(expected)
    } catch (error) {
      verification = {
        ok: false,
        errors: [error instanceof Error ? error.message : 'composition verification failed'],
      }
    }
    if (!verification.ok) {
      await cleanup()
      return this.blocked(
        'verification-failed',
        verification.errors?.join('; ') ?? 'restored composition did not match the generation',
        { quarantinedLocalGenerations: quarantined, source: active.source, instanceId },
      )
    }

    const readiness = this.options.requiredReadiness
      ? await this.options.requiredReadiness()
      : { llm: true, git: true, repository: true, runtime: true }
    if (!readiness.llm || !readiness.git || !readiness.repository || !readiness.runtime) {
      await cleanup()
      const missing = [
        !readiness.llm ? 'LLM credential' : undefined,
        !readiness.git ? 'Git credential' : undefined,
        !readiness.repository ? 'verified repository' : undefined,
        !readiness.runtime ? 'runtime' : undefined,
      ].filter((entry): entry is string => entry !== undefined)
      return this.blocked(
        'required-unmet',
        `required readiness is missing: ${missing.join(', ')}${readiness.detail === undefined ? '' : ` (${readiness.detail})`}`,
        { quarantinedLocalGenerations: quarantined, source: active.source, instanceId },
      )
    }

    this.activeManifest = active.manifest
    const webhooks = await this.rehydrateWithPayload(active.manifest, sidecarPayload)
    if (!this.checkOwnership()) {
      await cleanup()
      return this.blocked(
        'ownership-lost',
        'memory writer ownership changed before the gateway opened',
        {
          quarantinedLocalGenerations: quarantined,
          source: active.source,
          instanceId,
          historyEntries: artifact.entries.length,
          webhooks,
        },
      )
    }
    try {
      await this.options.runtime.openGateway()
    } catch (error) {
      await cleanup()
      return this.blocked(
        'gateway-failed',
        error instanceof Error ? error.message : 'loopback gateway could not open',
        {
          quarantinedLocalGenerations: quarantined,
          source: active.source,
          instanceId,
          historyEntries: artifact.entries.length,
          webhooks,
        },
      )
    }
    try {
      await this.options.runtime.enableExportPush()
    } catch (error) {
      await cleanup()
      return this.blocked(
        'publish-enable-failed',
        error instanceof Error ? error.message : 'export and push could not be enabled',
        {
          quarantinedLocalGenerations: quarantined,
          source: active.source,
          instanceId,
          historyEntries: artifact.entries.length,
          webhooks,
        },
      )
    }

    let postPublish: PublishGenerationResult | undefined
    if (
      active.source === 'local' &&
      this.options.publisher !== undefined &&
      active.queuePath !== undefined
    ) {
      try {
        postPublish = await this.options.publisher.publishStaged(
          { files: active.files, manifest: active.manifest },
          active.queuePath,
          sentinels,
        )
      } catch (error) {
        postPublish = {
          status: 'deferred',
          reason: error instanceof Error ? error.message : 'divergent publication failed',
          attempts: 0,
        }
      }
    }
    const mergeOutcomes =
      this.options.mergeApi === undefined ? [] : await this.mergeLosingDocuments(active, losers)
    this.options.log?.(
      `activated ${active.source} generation ${active.manifest.snapshot.generationId} with ${artifact.entries.length} inert operation(s)`,
    )
    return {
      status: 'ready',
      instanceId,
      source: active.source,
      generationId: active.manifest.snapshot.generationId,
      manifest: active.manifest,
      ...(active.source === 'local' && divergence !== undefined ? { comparison: divergence } : {}),
      quarantinedLocalGenerations: quarantined,
      historyEntries: artifact.entries.length,
      webhooks,
      ...(postPublish === undefined ? {} : { postPublish }),
      ...(mergeOutcomes.length === 0 ? {} : { mergeOutcomes }),
    }
  }

  private async mergeLosingDocuments(
    active: {
      readonly files: ReadonlyMap<string, Uint8Array>
      readonly manifest: GenerationManifest
    },
    losers: ReadonlyArray<{
      readonly files: ReadonlyMap<string, Uint8Array>
      readonly manifest: GenerationManifest
    }>,
  ): Promise<ConflictMergeResult[]> {
    const mergeApi = this.options.mergeApi
    if (mergeApi === undefined) return []
    const results: ConflictMergeResult[] = []
    const bankEntries = (
      files: ReadonlyMap<string, Uint8Array>,
      folder: string,
    ): Map<string, Uint8Array> => {
      const prefix = `banks/${folder}/`
      const entries = new Map<string, Uint8Array>()
      for (const [path, bytes] of files) {
        if (path.startsWith(prefix)) entries.set(path.slice(prefix.length), bytes)
      }
      return entries
    }
    for (const winnerBank of active.manifest.banks) {
      const winnerEntries = bankEntries(active.files, winnerBank.folder)
      for (const loser of losers) {
        const loserBank = loser.manifest.banks.find((bank) => bank.bankId === winnerBank.bankId)
        if (loserBank === undefined) continue
        try {
          let ancestor:
            | {
                readonly files: ReadonlyMap<string, Uint8Array>
                readonly manifest: GenerationManifest
              }
            | undefined
          if (this.options.resolveCommonAncestor !== undefined) {
            ancestor = await this.options.resolveCommonAncestor(loser, active)
          } else {
            const mirror = this.options.mirror as unknown as {
              readCommonAncestorGeneration?: (ids: readonly string[]) => Promise<
                | {
                    readonly files: ReadonlyMap<string, Uint8Array>
                    readonly manifest: GenerationManifest
                  }
                | undefined
              >
            }
            if (typeof mirror.readCommonAncestorGeneration === 'function') {
              const winnerAncestors = new Set(active.manifest.snapshot.ancestorIds)
              const common = loser.manifest.snapshot.ancestorIds.filter((id) =>
                winnerAncestors.has(id),
              )
              if (
                loser.manifest.snapshot.ancestorIds.includes(active.manifest.snapshot.generationId)
              ) {
                common.unshift(active.manifest.snapshot.generationId)
              }
              ancestor = await mirror.readCommonAncestorGeneration(common)
            }
          }
          if (ancestor === undefined) continue
          const ancestorBank = ancestor.manifest.banks.find(
            (bank) => bank.bankId === winnerBank.bankId,
          )
          if (ancestorBank === undefined) continue
          const outcome = await reconcileConflictMerge({
            bankId: winnerBank.bankId,
            loser: bankEntries(loser.files, loserBank.folder),
            winner: winnerEntries,
            commonAncestor: bankEntries(ancestor.files, ancestorBank.folder),
            api: mergeApi,
            ...(this.options.log === undefined ? {} : { log: this.options.log }),
          })
          results.push(outcome)
        } catch (error) {
          this.options.log?.(
            `automatic conflict merge failed for bank ${winnerBank.bankId}: ${error instanceof Error ? error.message : 'unknown error'}`,
          )
        }
      }
    }
    return results
  }

  /** Re-run webhook attachment after a sidecar delivery arrives or an owner re-enters config. */
  async rehydrateWebhooks(): Promise<readonly WebhookRehydrationDiagnostic[]> {
    if (this.activeManifest === undefined) return []
    const payload = await this.options.sidecar.readPayload()
    return await this.rehydrateWithPayload(this.activeManifest, payload)
  }

  private async rehydrateWithPayload(
    manifest: GenerationManifest,
    payload: WebhookDeliveryPayload,
  ): Promise<WebhookRehydrationDiagnostic[]> {
    const bindings = this.bindings.load()
    const diagnostics: WebhookRehydrationDiagnostic[] = []
    let changed = false
    for (const bank of manifest.banks) {
      for (const webhook of bank.webhooks) {
        const entry = payload.deliveries[webhook.deliveryRef]
        if (entry === undefined) {
          diagnostics.push({
            bankId: bank.bankId,
            webhookId: webhook.id,
            deliveryRef: webhook.deliveryRef,
            status: 'missing-reference',
            reason: 'protected delivery configuration is not available for this reference',
          })
          continue
        }
        if (
          entry.clusterId !== this.options.clusterId ||
          entry.bankId !== bank.bankId ||
          entry.webhookId !== webhook.id
        ) {
          diagnostics.push({
            bankId: bank.bankId,
            webhookId: webhook.id,
            deliveryRef: webhook.deliveryRef,
            status: 'mismatched-reference',
            reason: 'protected delivery reference does not match this cluster, bank and webhook',
          })
          continue
        }
        if (this.options.webhookApi === undefined) {
          diagnostics.push({
            bankId: bank.bankId,
            webhookId: webhook.id,
            deliveryRef: webhook.deliveryRef,
            status: 'failed',
            reason: 'Hindsight webhook API is unavailable',
          })
          continue
        }
        const input: HindsightWebhookInput = {
          url: entry.url,
          secret: entry.secret,
          eventTypes: [...webhook.eventTypes],
          enabled: webhook.enabled,
          httpConfig: entry.httpConfig,
        }
        const key = `${bank.bankId}::${webhook.id}`
        const existing = bindings[key]
        try {
          if (existing !== undefined) {
            const updated = await this.options.webhookApi.updateWebhook(
              bank.bankId,
              existing.apiWebhookId,
              input,
            )
            if (
              existing.deliveryRef !== webhook.deliveryRef ||
              existing.apiWebhookId !== updated.id
            ) {
              bindings[key] = {
                apiWebhookId: updated.id,
                deliveryRef: webhook.deliveryRef,
                updatedAt: this.now().toISOString(),
              }
              changed = true
            }
            diagnostics.push({
              bankId: bank.bankId,
              webhookId: webhook.id,
              deliveryRef: webhook.deliveryRef,
              status: 'updated',
              apiWebhookId: updated.id,
            })
          } else {
            const created = await this.options.webhookApi.createWebhook(bank.bankId, input)
            bindings[key] = {
              apiWebhookId: created.id,
              deliveryRef: webhook.deliveryRef,
              updatedAt: this.now().toISOString(),
            }
            changed = true
            diagnostics.push({
              bankId: bank.bankId,
              webhookId: webhook.id,
              deliveryRef: webhook.deliveryRef,
              status: 'attached',
              apiWebhookId: created.id,
            })
          }
        } catch (error) {
          diagnostics.push({
            bankId: bank.bankId,
            webhookId: webhook.id,
            deliveryRef: webhook.deliveryRef,
            status: 'failed',
            reason: error instanceof Error ? error.message : 'webhook attachment failed',
          })
        }
      }
    }
    if (changed) this.bindings.save(bindings)
    return diagnostics
  }

  /**
   * Owner re-entry updates only the protected delivery sidecar for the saved
   * manifest reference, then attaches the webhook without rewriting memory.
   */
  async ownerReenterWebhook(input: {
    readonly bankId: string
    readonly webhookId: string
    readonly url: string
    readonly secret?: string | null
    readonly httpConfig?: unknown
  }): Promise<readonly WebhookRehydrationDiagnostic[]> {
    const manifest = this.activeManifest
    if (manifest === undefined) {
      throw new Error('no active memory generation is available for webhook re-entry')
    }
    const bank = manifest.banks.find((entry) => entry.bankId === input.bankId)
    const webhook = bank?.webhooks.find((entry) => entry.id === input.webhookId)
    if (webhook === undefined) {
      throw new Error('saved manifest webhook was not found')
    }
    if (typeof input.url !== 'string' || input.url.trim() === '') {
      throw new Error('webhook URL is required')
    }
    const httpConfig = normalizeHttpConfig(input.httpConfig)
    const secret = typeof input.secret === 'string' ? input.secret : null
    const values = deliverySensitiveValues(input.url, secret, httpConfig)
    await this.options.sidecar.update((current) => {
      const entry: ProtectedWebhookDelivery = {
        deliveryRef: webhook.deliveryRef,
        clusterId: this.options.clusterId,
        bankId: input.bankId,
        webhookId: input.webhookId,
        url: input.url,
        secret,
        httpConfig,
      }
      return {
        version: 1,
        deliveries: { ...current.deliveries, [webhook.deliveryRef]: entry },
        redactionRegistry: [...new Set([...current.redactionRegistry, ...values])].sort(),
      }
    })
    return await this.rehydrateWebhooks()
  }
}

/** Minimal runtime-only checks used by tests and Host wrappers to verify expected counts. */
export function describeExpectedComposition(
  files: ReadonlyMap<string, Uint8Array>,
  manifest: GenerationManifest,
  inertOperations: number,
): ExpectedComposition {
  return expectedComposition(files, manifest, inertOperations)
}

export function isReadyActivation(result: ActivationResult): boolean {
  return result.status === 'ready'
}

export function requireGenerationManifestFromFiles(
  files: ReadonlyMap<string, Uint8Array>,
): GenerationManifest {
  const bytes = files.get(GENERATION_MANIFEST_FILE)
  if (bytes === undefined) throw new Error('generation.json is missing')
  const parsed = JSON.parse(new TextDecoder().decode(bytes)) as unknown
  if (
    !isRecord(parsed) ||
    parsed.schemaVersion !== 1 ||
    !isRecord(parsed.snapshot) ||
    typeof parsed.snapshot.generationId !== 'string' ||
    !Array.isArray(parsed.banks) ||
    !isRecord(parsed.operationHistory)
  ) {
    throw new Error('generation.json is invalid')
  }
  return parsed as unknown as GenerationManifest
}
