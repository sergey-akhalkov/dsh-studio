/** Host-side Hindsight settings, credential, initialization and recovery workflow. */
import { createHash, randomBytes } from 'node:crypto'
import type { WebhookRehydrationDiagnostic } from './activation.js'
import type { BootstrapResult } from './bootstrap.js'
import type {
  HindsightClusterSettings,
  HindsightClusterSnapshot,
  HindsightWebhookReference,
} from './cluster-settings.js'
import {
  type HindsightHealthState,
  type HindsightWebhookStatus,
  webhookStatusFromSnapshot,
} from './diagnostics.js'
import {
  DEFAULT_HINDSIGHT_SETTINGS,
  HINDSIGHT_SETTINGS_NAMESPACE,
  HindsightSettingsError,
  type HindsightSettingsStore,
  type HindsightSettingsV1,
  type HindsightSettingsView,
  isValidHindsightBranch,
  parseHindsightRemoteUrl,
  SettingsConflictError,
  validateHindsightSettings,
} from './settings-schema.js'

export type HindsightPageState =
  | 'loading'
  | 'standalone'
  | 'first-run'
  | 'ready'
  | 'outage'
  | 'restore-blocked'
  | 'unavailable'

export const HINDSIGHT_FULL_BACKUP_CONTENTS = Object.freeze([
  'Documents, chunks and facts',
  'Entities, links and observations',
  'Pages, directives and mental models',
  'Bank configuration',
  'Audit and LLM history',
  'Attachments and their bytes',
  'Non-sensitive webhook definitions; delivery configuration stays in the protected local sidecar',
])

export const HINDSIGHT_FAILOVER_NOTE =
  'With two voters, a connected surviving voter can take over memory writing after the configured quorum-absence timeout. Memory ownership is expected to move back only after reconciliation.'

export interface HindsightAuthority {
  readonly standalone: boolean
  isOwner(): boolean | Promise<boolean>
}

export interface HindsightCredentialView {
  readonly configured: boolean
  readonly writable: boolean
  readonly source?: string
  readonly cause?: string
}

export interface HindsightCredentialStorePort {
  status(kind: 'llm' | 'git'): Promise<HindsightCredentialView> | HindsightCredentialView
  write(kind: 'llm' | 'git', value: string): Promise<void>
}

export interface HindsightOwnerApprovalRequest {
  readonly action: string
  readonly targetNode: string
  readonly payloadHash?: string
  readonly revision?: number
  readonly nonce?: string
  readonly credentialKind?: string
  readonly credentialMode?: 'set' | 'replace'
  readonly context: { readonly title: string; readonly detail?: string }
}

export interface HindsightOwnerApprovalHandle {
  readonly requestId: string
  readonly url: string
  readonly expiresAt: number
  readonly label: string
  readonly action: string
  readonly targetNode: string
}

export interface HindsightOwnerApprovalStatus {
  readonly requestId: string
  readonly action: string
  readonly targetNode: string
  readonly state: 'pending' | 'approved' | 'denied' | 'cancelled' | 'expired' | 'failed'
  readonly expiresAt: number
  readonly label: string
  readonly consumed: boolean
  readonly error?: { readonly code: string; readonly message: string }
}

export interface HindsightOwnerApprovalPort {
  beginApproval(input: HindsightOwnerApprovalRequest): HindsightOwnerApprovalHandle
  getApproval(requestId: string): HindsightOwnerApprovalStatus
  cancelApproval(requestId: string): HindsightOwnerApprovalStatus
  browserUnavailable?(requestId: string, message?: string): HindsightOwnerApprovalStatus
  authorize<T>(
    requestId: string,
    expectedInput: HindsightOwnerApprovalRequest,
    operation: (proof: unknown) => T | Promise<T>,
  ): Promise<T>
}

export interface HindsightStatusSourceSnapshot {
  readonly state?: HindsightPageState
  readonly ready?: boolean
  readonly health?: HindsightHealthState
  readonly runtimeVersion?: string
  readonly apiVersion?: string
  readonly writer?: {
    readonly nodeId: string
    readonly generation: number
    readonly ownershipMode: 'normal' | 'emergency' | 'none'
  }
  readonly lastCompleteRemoteGeneration?: {
    readonly commit?: string
    readonly generationId?: string
    readonly completedAt?: string | number
    readonly ageMs?: number
  }
  readonly mirror?: {
    readonly commit?: string | null
    readonly inSync: boolean
    readonly lastSyncedAt?: string | number
  }
  readonly unpushedCount?: number
  readonly queuedGenerationIds?: readonly string[]
  readonly backupDelayed?: boolean
  readonly stateReason?: string
  readonly webhooks?: {
    readonly total?: number
    readonly ready?: number
    readonly disabled?: number
    readonly missingReferences?: readonly string[]
    readonly mismatchedReferences?: readonly string[]
    readonly reattached?: readonly string[]
    readonly redactedCount?: number
  }
}

export interface HindsightRecoveryResult {
  readonly ok: boolean
  readonly code?: string
  readonly message?: string
  readonly queued?: boolean
  readonly remoteDurable?: boolean
}

export interface HindsightStatusSource {
  status(): Promise<HindsightStatusSourceSnapshot> | HindsightStatusSourceSnapshot
  verifyRepository?(input: {
    readonly url: string
    readonly branch: string
  }): Promise<{ readonly ok: boolean; readonly reason?: string }>
  backupLocal?(): Promise<HindsightRecoveryResult>
  checkRemote?(): Promise<HindsightRecoveryResult>
  retryRestore?(): Promise<HindsightRecoveryResult>
}

export interface HindsightHostStatus {
  readonly state: HindsightPageState
  readonly ready: boolean
  readonly readOnly: boolean
  readonly readOnlyReason?: string
  readonly policy: 'standalone' | 'cluster'
  readonly health: HindsightHealthState
  readonly runtimeVersion?: string
  readonly apiVersion?: string
  readonly writer?: HindsightStatusSourceSnapshot['writer']
  readonly lastCompleteRemoteGeneration?: HindsightStatusSourceSnapshot['lastCompleteRemoteGeneration'] & {
    readonly ageMs?: number
  }
  readonly mirror?: {
    readonly commit?: string | null
    readonly inSync: boolean
    readonly lastSyncedAt?: string | number
  }
  readonly unpushedCount: number
  readonly queuedGenerationIds: readonly string[]
  readonly backupDelayed: boolean
  readonly stateReason?: string
  readonly fullBackupContents: readonly string[]
  readonly failoverNote: string
  readonly settings: HindsightSettingsV1
  readonly settingsRevision: number
  readonly settingsInitialized: boolean
  readonly credentials: {
    readonly llm: HindsightCredentialView
    readonly git: HindsightCredentialView
  }
  readonly webhooks: HindsightWebhookStatus
  readonly requiredMissing: readonly string[]
}

export interface HindsightOwnerSummary {
  readonly operation: 'settings.save' | 'initialize' | 'credential.write'
  readonly targetNode: string
  readonly revision: number
  readonly repository?: string | null
  readonly branch?: string | null
  readonly scheduleMinutes?: number
  readonly credentialKind?: 'llm' | 'git'
  readonly credentialMode?: 'set' | 'replace'
  readonly note: string
}

export interface HindsightOwnerHandleResponse extends HindsightOwnerApprovalHandle {
  readonly operation: HindsightOwnerSummary['operation']
  readonly summary: HindsightOwnerSummary
}

export interface HindsightOwnerStatusResponse extends HindsightOwnerApprovalStatus {
  readonly operation?: HindsightOwnerSummary['operation']
  readonly summary?: HindsightOwnerSummary
}

export interface HindsightWorkflowOptions {
  readonly authority: HindsightAuthority
  readonly targetNodeId: string
  readonly clusterId: string
  readonly settingsStore: HindsightSettingsStore
  readonly clusterSettings?: HindsightClusterSettings
  readonly credentials: HindsightCredentialStorePort
  readonly ownerApprovals?: HindsightOwnerApprovalPort
  readonly statusSource?: HindsightStatusSource
  readonly initializeMemory?: (input: {
    readonly settings: HindsightSettingsV1
    readonly expectedRevision: number
    readonly proof: unknown
  }) => Promise<BootstrapResult>
  readonly webhookRefs?: () =>
    | Promise<readonly HindsightWebhookReference[]>
    | readonly HindsightWebhookReference[]
  readonly now?: () => number
  readonly log?: (line: string) => void
  readonly onSettingsChanged?: (view: HindsightSettingsView) => void | Promise<void>
}

export class HindsightWorkflowError extends Error {
  readonly code: string
  readonly status: number
  readonly details?: Readonly<Record<string, unknown>>

  constructor(
    code: string,
    message: string,
    status = 400,
    details?: Readonly<Record<string, unknown>>,
  ) {
    super(message)
    this.name = 'HindsightWorkflowError'
    this.code = code
    this.status = status
    if (details !== undefined) this.details = details
  }
}

interface PendingOperation {
  readonly requestId: string
  readonly operation: 'settings.save' | 'initialize' | 'credential.write'
  readonly ownerInput: HindsightOwnerApprovalRequest
  readonly summary: HindsightOwnerSummary
  readonly settings?: HindsightSettingsV1
  readonly expectedRevision?: number
  readonly credentialKind?: 'llm' | 'git'
  readonly credentialMode?: 'set' | 'replace'
  readonly revision?: number
}

function stableValue(value: unknown): unknown {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return value
  }
  if (Array.isArray(value)) return value.map(stableValue)
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    return Object.fromEntries(
      Object.entries(record)
        .filter(([, item]) => item !== undefined)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, stableValue(item)]),
    )
  }
  throw new HindsightWorkflowError('invalid-request', 'owner payload is not JSON-serializable', 400)
}

/** Canonical owner payload hash matching the replicated settings proof binding. */
export function hindsightSettingsProofHash(
  clusterId: string,
  settings: HindsightSettingsV1,
  expectedRevision: number,
  targetNode: string,
): string {
  return canonicalHash({
    clusterId,
    kind: 'hindsight.settings.update',
    actorNodeId: targetNode,
    namespace: HINDSIGHT_SETTINGS_NAMESPACE,
    schemaVersion: 1,
    value: settings,
    expectedRevision,
  })
}

export function canonicalHash(payload: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(stableValue(payload)))
    .digest('hex')
}

function errorCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code
    if (typeof code === 'string') return code
  }
  return undefined
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Hindsight operation failed'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasSecretInputKeys(value: Record<string, unknown>): boolean {
  return Object.keys(value).some((key) =>
    /^(value|secret|token|password|apiKey|api_key|credential)$/iu.test(key),
  )
}

function mapBrokerError(error: unknown): HindsightWorkflowError {
  if (error instanceof HindsightWorkflowError) return error
  const code = errorCode(error) ?? 'owner-approval-failed'
  const message = errorMessage(error)
  switch (code) {
    case 'owner-proof-required':
      return new HindsightWorkflowError(
        code,
        'No enrolled owner device is available on the target PC. Enroll an owner device in Remote agents settings, then try again.',
        409,
      )
    case 'owner-verification-unavailable':
      return new HindsightWorkflowError(
        code,
        'Owner verification is unavailable. Retry when the Remote agents owner-verification service is running.',
        503,
      )
    case 'missing-browser':
      return new HindsightWorkflowError(
        code,
        'The system browser could not be opened. Open the verification link manually or retry.',
        503,
      )
    case 'owner-denied':
      return new HindsightWorkflowError(
        code,
        'The owner denied this operation; nothing was changed.',
        403,
      )
    case 'owner-approval-cancelled':
      return new HindsightWorkflowError(
        code,
        'The owner cancelled this operation; nothing was changed.',
        409,
      )
    case 'owner-approval-expired':
      return new HindsightWorkflowError(
        code,
        'The owner confirmation expired; start a new confirmation to try again.',
        410,
      )
    case 'owner-approval-pending':
      return new HindsightWorkflowError(code, 'Owner confirmation is still pending.', 409)
    case 'proof-replayed':
      return new HindsightWorkflowError(
        code,
        'This owner proof was already consumed; start a new confirmation.',
        409,
      )
    case 'not-configured':
      return new HindsightWorkflowError(code, 'Hindsight cluster settings are not configured.', 409)
    default:
      return new HindsightWorkflowError(code, message, 400)
  }
}

/**
 * Host workflow for Hindsight status, validated mutations, owner-confirmation
 * handoff and recovery actions. Client pages never receive credential values.
 */
export class HindsightSettingsWorkflow {
  private readonly options: HindsightWorkflowOptions
  private readonly pending = new Map<string, PendingOperation>()
  private readonly busy = new Set<string>()
  private readonly consuming = new Map<string, Promise<unknown>>()

  constructor(options: HindsightWorkflowOptions) {
    this.options = options
  }

  private get standalone(): boolean {
    return this.options.authority.standalone
  }

  get standaloneMode(): boolean {
    return this.standalone
  }

  private async isOwner(): Promise<boolean> {
    if (this.standalone) return true
    try {
      return (await this.options.authority.isOwner()) === true
    } catch {
      return false
    }
  }

  private async assertMutableCluster(): Promise<void> {
    if (this.standalone) return
    if (!(await this.isOwner())) {
      throw new HindsightWorkflowError(
        'forbidden',
        'Only the cluster owner can change cluster memory. Ask the owner to make this change.',
        403,
      )
    }
  }

  private ownerApprovals(): HindsightOwnerApprovalPort {
    if (this.options.ownerApprovals === undefined) {
      throw new HindsightWorkflowError(
        'owner-approval-unavailable',
        'Owner confirmation is unavailable; retry when Remote agents is running.',
        503,
      )
    }
    return this.options.ownerApprovals
  }

  private safeCredentialStatus(status: HindsightCredentialView): HindsightCredentialView {
    return {
      configured: status.configured === true,
      writable: status.writable === true,
      ...(status.source === undefined ? {} : { source: status.source }),
      ...(status.cause === undefined ? {} : { cause: status.cause }),
    }
  }

  private async credentialStatusFromStore(kind: 'llm' | 'git'): Promise<HindsightCredentialView> {
    try {
      return this.safeCredentialStatus(await this.options.credentials.status(kind))
    } catch {
      return {
        configured: false,
        writable: false,
        cause: 'The credential store could not be read.',
      }
    }
  }

  async getCredentialStatus(input?: {
    readonly url?: unknown
    readonly branch?: unknown
  }): Promise<{
    llm: HindsightCredentialView
    git: HindsightCredentialView
  }> {
    let remoteOverride: { readonly url: string; readonly branch: string } | undefined
    if (input?.url !== undefined || input?.branch !== undefined) {
      if (typeof input.url !== 'string' || typeof input.branch !== 'string') {
        throw new HindsightWorkflowError(
          'invalid-request',
          'Repository URL and branch are required together.',
          400,
        )
      }
      const parsed = parseHindsightRemoteUrl(input.url)
      if (!parsed.ok || !isValidHindsightBranch(input.branch)) {
        throw new HindsightWorkflowError(
          'invalid-request',
          'Repository URL or branch is invalid.',
          400,
        )
      }
      remoteOverride = { url: parsed.value, branch: input.branch }
    }
    let snapshot: HindsightClusterSnapshot | undefined
    if (!this.standalone && this.options.clusterSettings !== undefined) {
      try {
        snapshot = await this.options.clusterSettings.evaluate({
          sync: false,
          ...(remoteOverride === undefined ? {} : { remoteOverride }),
        })
      } catch {
        snapshot = undefined
      }
    }
    const llmStore = await this.credentialStatusFromStore('llm')
    const gitStore = await this.credentialStatusFromStore('git')
    if (snapshot !== undefined) {
      const mapCredential = (
        status: HindsightClusterSnapshot['credentials']['llm'],
        fallback: HindsightCredentialView,
      ): HindsightCredentialView => ({
        configured: status.configured === true,
        writable: fallback.writable,
        source: status.configured ? status.source : (fallback.source ?? 'none'),
        ...(status.configured || fallback.cause === undefined
          ? status.state !== 'ready'
            ? { cause: `Required credential is ${status.state}.` }
            : {}
          : { cause: fallback.cause }),
      })
      return {
        llm: mapCredential(snapshot.credentials.llm, llmStore),
        git: mapCredential(snapshot.credentials.git, gitStore),
      }
    }
    return { llm: llmStore, git: gitStore }
  }

  private async clusterReadiness(): Promise<{
    snapshot?: HindsightClusterSnapshot
    webhookDiagnostics?: readonly WebhookRehydrationDiagnostic[]
  }> {
    if (this.standalone || this.options.clusterSettings === undefined) return {}
    try {
      const refs = this.options.webhookRefs === undefined ? [] : await this.options.webhookRefs()
      const snapshot = await this.options.clusterSettings.evaluate({
        sync: false,
        webhookRefs: refs,
      })
      return { snapshot }
    } catch {
      return {}
    }
  }

  /** Host-verified status only; Ready is never inferred before verification. */
  async getStatus(): Promise<HindsightHostStatus> {
    const settingsView = this.options.settingsStore.get()
    const owner = await this.isOwner()
    const readOnly = !this.standalone && !owner
    const readOnlyReason = readOnly
      ? 'Only the owner can change cluster memory settings. You can review status and credentials.'
      : undefined
    let source: HindsightStatusSourceSnapshot = {}
    try {
      source = (await this.options.statusSource?.status()) ?? {}
    } catch {
      source = { state: 'unavailable', ready: false, stateReason: 'Host status could not be read.' }
    }
    const { snapshot } = await this.clusterReadiness()
    const requiredMissing = snapshot?.required.missing ?? []
    let state: HindsightPageState
    let ready = false
    let stateReason = source.stateReason
    if (!this.standalone && (source.state === 'first-run' || !settingsView.initialized)) {
      state = 'first-run'
      ready = false
      stateReason = undefined
    } else if (source.state === 'restore-blocked') {
      state = 'restore-blocked'
      ready = false
    } else if (source.state === 'outage' || source.backupDelayed === true) {
      state = 'outage'
      ready = false
    } else if (!this.standalone && snapshot !== undefined && !snapshot.required.coreReady) {
      state = 'unavailable'
      ready = false
      stateReason =
        stateReason ??
        `Hindsight is not ready: ${requiredMissing.length > 0 ? requiredMissing.join(', ') : 'Host verification has not passed'}.`
    } else if (this.standalone) {
      if (source.state === 'standalone' || source.state === 'ready') {
        state = 'standalone'
        ready = source.ready === true
      } else if (source.state === 'loading') {
        state = 'loading'
      } else {
        state = 'unavailable'
        ready = false
      }
    } else if (source.state === 'ready' && source.ready === true) {
      state = 'ready'
      ready = true
    } else if (source.state === 'loading') {
      state = 'loading'
    } else {
      state = 'unavailable'
      ready = false
    }
    const credentials = await this.getCredentialStatus()
    let webhooks: HindsightWebhookStatus
    if (snapshot !== undefined) {
      const webhookInput = webhookStatusFromSnapshot(snapshot)
      webhooks = {
        total: webhookInput.total ?? 0,
        ready: webhookInput.ready ?? 0,
        disabled: webhookInput.disabled ?? 0,
        missingReferences: webhookInput.missingReferences ?? [],
        mismatchedReferences: webhookInput.mismatchedReferences ?? [],
        reattached: webhookInput.reattached ?? [],
        redactedCount: webhookInput.redactedCount ?? 0,
      }
    } else {
      const input = source.webhooks
      webhooks = {
        total: input?.total ?? 0,
        ready: input?.ready ?? 0,
        disabled: input?.disabled ?? 0,
        missingReferences: input?.missingReferences ?? [],
        mismatchedReferences: input?.mismatchedReferences ?? [],
        reattached: input?.reattached ?? [],
        redactedCount: input?.redactedCount ?? 0,
      }
    }
    const last = source.lastCompleteRemoteGeneration
    return {
      state,
      ready,
      readOnly,
      ...(readOnlyReason === undefined ? {} : { readOnlyReason }),
      policy: this.standalone ? 'standalone' : 'cluster',
      health: source.health ?? (ready ? 'healthy' : 'unavailable'),
      ...(source.runtimeVersion === undefined ? {} : { runtimeVersion: source.runtimeVersion }),
      ...(source.apiVersion === undefined ? {} : { apiVersion: source.apiVersion }),
      ...(source.writer === undefined ? {} : { writer: { ...source.writer } }),
      ...(last === undefined
        ? {}
        : {
            lastCompleteRemoteGeneration: {
              ...(last.commit === undefined ? {} : { commit: last.commit }),
              ...(last.generationId === undefined ? {} : { generationId: last.generationId }),
              ...(last.completedAt === undefined ? {} : { completedAt: last.completedAt }),
              ...(last.ageMs === undefined ? {} : { ageMs: last.ageMs }),
            },
          }),
      ...(source.mirror === undefined
        ? {}
        : {
            mirror: {
              ...(source.mirror.commit === undefined ? {} : { commit: source.mirror.commit }),
              inSync: source.mirror.inSync === true,
              ...(source.mirror.lastSyncedAt === undefined
                ? {}
                : { lastSyncedAt: source.mirror.lastSyncedAt }),
            },
          }),
      unpushedCount: source.unpushedCount ?? 0,
      queuedGenerationIds: [...(source.queuedGenerationIds ?? [])],
      backupDelayed: state === 'outage' || source.backupDelayed === true,
      ...(stateReason === undefined ? {} : { stateReason }),
      fullBackupContents: HINDSIGHT_FULL_BACKUP_CONTENTS,
      failoverNote: HINDSIGHT_FAILOVER_NOTE,
      settings: settingsView.settings,
      settingsRevision: settingsView.revision,
      settingsInitialized: settingsView.initialized,
      credentials,
      webhooks,
      requiredMissing,
    }
  }

  /** Host-side repository validation and verification; URL values are never echoed. */
  async verifyRepository(input: {
    readonly url: unknown
    readonly branch: unknown
  }): Promise<{ readonly ok: boolean; readonly reason?: string }> {
    const parsed = parseHindsightRemoteUrl(input.url)
    if (!parsed.ok) {
      throw new HindsightWorkflowError(
        'invalid-request',
        `Repository URL is invalid: ${parsed.reason}`,
        400,
        {
          field: 'remote.url',
        },
      )
    }
    if (!isValidHindsightBranch(input.branch)) {
      throw new HindsightWorkflowError(
        'invalid-request',
        'Repository branch is not a valid Git branch name.',
        400,
        { field: 'remote.branch' },
      )
    }
    const verifier = this.options.statusSource?.verifyRepository
    if (verifier === undefined) return { ok: true }
    try {
      const result = await verifier.call(this.options.statusSource, {
        url: parsed.value,
        branch: input.branch,
      })
      return {
        ok: result.ok === true,
        ...(result.reason === undefined ? {} : { reason: result.reason }),
      }
    } catch {
      return { ok: false, reason: 'Repository verification failed.' }
    }
  }

  private validateSettingsOrThrow(input: unknown): HindsightSettingsV1 {
    const validated = validateHindsightSettings(input)
    if (!validated.ok) {
      throw new HindsightWorkflowError(
        'invalid-request',
        `${validated.field}: ${validated.reason}`,
        400,
        {
          field: validated.field,
        },
      )
    }
    return validated.settings
  }

  private async currentSettingsView(): Promise<ReturnType<HindsightSettingsStore['get']>> {
    return this.options.settingsStore.get()
  }

  /** Save standalone local settings without cluster owner ceremony. */
  async saveStandaloneSettings(input: {
    readonly settings: unknown
    readonly expectedRevision?: number
  }): Promise<{
    readonly settings: HindsightSettingsV1
    readonly revision: number
    readonly initialized: boolean
  }> {
    if (!this.standalone) {
      throw new HindsightWorkflowError(
        'owner-approval-required',
        'Changing cluster memory settings requires owner confirmation.',
        409,
      )
    }
    const settings = this.validateSettingsOrThrow(input.settings)
    const current = await this.currentSettingsView()
    if (input.expectedRevision !== undefined && input.expectedRevision !== current.revision) {
      throw new HindsightWorkflowError(
        'conflict',
        'Settings changed since they were loaded; review the latest values.',
        409,
        {
          latest: current.settings,
          revision: current.revision,
        },
      )
    }
    try {
      const result = this.options.settingsStore.saveStandalone(settings)
      return {
        settings: result.settings,
        revision: result.revision,
        initialized: result.initialized,
      }
    } catch (error) {
      if (error instanceof HindsightSettingsError) {
        throw new HindsightWorkflowError(
          error.code,
          error.message,
          error.code === 'conflict' ? 409 : 400,
        )
      }
      throw new HindsightWorkflowError('save-failed', 'Settings could not be saved.', 503)
    }
  }

  /** Write a credential directly for standalone local use without cluster ceremony. */
  async writeStandaloneCredential(
    kind: unknown,
    value: unknown,
  ): Promise<{
    readonly kind: 'llm' | 'git'
    readonly status: HindsightCredentialView
  }> {
    if (!this.standalone) {
      throw new HindsightWorkflowError(
        'owner-approval-required',
        'Changing cluster credentials requires owner confirmation.',
        409,
      )
    }
    if (kind !== 'llm' && kind !== 'git') {
      throw new HindsightWorkflowError(
        'invalid-request',
        'Credential kind must be llm or git.',
        400,
      )
    }
    if (typeof value !== 'string' || value.trim() === '') {
      throw new HindsightWorkflowError(
        'invalid-request',
        'Enter a non-empty credential value.',
        400,
        {
          field: 'value',
        },
      )
    }
    try {
      await this.options.credentials.write(kind, value)
    } catch {
      throw new HindsightWorkflowError(
        'credential-store-failed',
        'The credential store could not save the value. Try again with a new request.',
        503,
      )
    }
    return { kind, status: await this.credentialStatusFromStore(kind) }
  }

  private buildSummary(input: {
    operation: PendingOperation['operation']
    targetNode: string
    revision: number
    settings?: HindsightSettingsV1
    credentialKind?: 'llm' | 'git'
    credentialMode?: 'set' | 'replace'
  }): HindsightOwnerSummary {
    if (input.operation === 'credential.write') {
      return {
        operation: 'credential.write',
        targetNode: input.targetNode,
        revision: input.revision,
        credentialKind: input.credentialKind,
        credentialMode: input.credentialMode,
        note: 'The credential value stays in the masked input and is submitted only after approval.',
      }
    }
    const settings = input.settings ?? DEFAULT_HINDSIGHT_SETTINGS
    return {
      operation: input.operation,
      targetNode: input.targetNode,
      revision: input.revision,
      repository: settings.remote.url,
      branch: settings.remote.branch,
      scheduleMinutes: settings.backup.scheduleMinutes,
      note:
        input.operation === 'initialize'
          ? 'Memory stays closed and unchanged until owner approval and verified first-generation publication.'
          : 'Memory stays available; the new settings take effect only after owner approval and verification.',
    }
  }

  /** Begin an owner-confirmation ceremony after Host-side draft validation. */
  async beginOwnerApproval(input: unknown): Promise<HindsightOwnerHandleResponse> {
    if (this.standalone) {
      throw new HindsightWorkflowError(
        'owner-approval-not-required',
        'Standalone memory changes are local and do not use the cluster owner ceremony.',
        400,
      )
    }
    await this.assertMutableCluster()
    if (!isRecord(input)) {
      throw new HindsightWorkflowError('invalid-request', 'Owner approval request is invalid.', 400)
    }
    const operation = input.operation
    if (
      operation !== 'settings.save' &&
      operation !== 'initialize' &&
      operation !== 'credential.write'
    ) {
      throw new HindsightWorkflowError(
        'invalid-request',
        'Owner approval operation is not allowlisted.',
        400,
      )
    }
    const current = await this.currentSettingsView()
    let ownerInput: HindsightOwnerApprovalRequest
    let summary: HindsightOwnerSummary
    let descriptor: Omit<PendingOperation, 'requestId'>
    const targetNode = this.options.targetNodeId
    const nonce = randomBytes(18).toString('base64url')
    if (operation === 'credential.write') {
      if (hasSecretInputKeys(input)) {
        throw new HindsightWorkflowError(
          'invalid-request',
          'Credential values must never be included in an owner approval request.',
          400,
        )
      }
      const allowedKeys = new Set(['operation', 'credentialKind', 'credentialMode', 'revision'])
      if (Object.keys(input).some((key) => !allowedKeys.has(key))) {
        throw new HindsightWorkflowError(
          'invalid-request',
          'Credential approval request contains an unknown field.',
          400,
        )
      }
      const credentialKind = input.credentialKind
      const credentialMode = input.credentialMode
      if (credentialKind !== 'llm' && credentialKind !== 'git') {
        throw new HindsightWorkflowError(
          'invalid-request',
          'Credential kind must be llm or git.',
          400,
        )
      }
      if (credentialMode !== 'set' && credentialMode !== 'replace') {
        throw new HindsightWorkflowError(
          'invalid-request',
          'Credential mode must be set or replace.',
          400,
        )
      }
      const revision = input.revision === undefined ? current.revision : input.revision
      if (!Number.isInteger(revision) || (revision as number) < 0) {
        throw new HindsightWorkflowError('invalid-request', 'Settings revision is invalid.', 400)
      }
      if (revision !== current.revision) {
        throw new HindsightWorkflowError(
          'conflict',
          'Settings changed since they were loaded.',
          409,
          {
            latest: current.settings,
            revision: current.revision,
          },
        )
      }
      ownerInput = {
        action: 'hindsight.credential.write',
        targetNode,
        credentialKind,
        credentialMode,
        revision: revision as number,
        nonce,
        context: {
          title:
            credentialMode === 'replace'
              ? `Replace ${credentialKind === 'llm' ? 'DeepSeek API key' : 'Git access token'}`
              : `Save ${credentialKind === 'llm' ? 'DeepSeek API key' : 'Git access token'}`,
          detail: `Target ${targetNode}; value is submitted only after approval.`,
        },
      }
      summary = this.buildSummary({
        operation,
        targetNode,
        revision: revision as number,
        credentialKind,
        credentialMode,
      })
      descriptor = {
        operation,
        ownerInput,
        summary,
        credentialKind,
        credentialMode,
        revision: revision as number,
      }
    } else {
      const allowedKeys = new Set(['operation', 'settings', 'expectedRevision'])
      if (Object.keys(input).some((key) => !allowedKeys.has(key))) {
        throw new HindsightWorkflowError(
          'invalid-request',
          'Owner approval request contains an unknown field.',
          400,
        )
      }
      const settings = this.validateSettingsOrThrow(input.settings)
      const expectedRevision = input.expectedRevision
      if (!Number.isInteger(expectedRevision) || (expectedRevision as number) < 0) {
        throw new HindsightWorkflowError(
          'invalid-request',
          'Expected settings revision is invalid.',
          400,
        )
      }
      if (expectedRevision !== current.revision) {
        throw new HindsightWorkflowError(
          'conflict',
          'Settings changed since they were loaded; review the latest values.',
          409,
          {
            latest: current.settings,
            revision: current.revision,
          },
        )
      }
      if (operation === 'settings.save') {
        if (settings.remote.url !== null && !isValidHindsightBranch(settings.remote.branch)) {
          throw new HindsightWorkflowError('invalid-request', 'Repository branch is invalid.', 400)
        }
        ownerInput = {
          action: 'hindsight.settings.update',
          targetNode,
          payloadHash: hindsightSettingsProofHash(
            this.options.clusterId,
            settings,
            expectedRevision as number,
            targetNode,
          ),
          revision: expectedRevision as number,
          nonce,
          context: {
            title: 'Save Hindsight memory settings',
            detail: `Target ${targetNode}; revision ${expectedRevision}; repository ${settings.remote.url ?? 'not set'}${settings.remote.branch === null ? '' : `@${settings.remote.branch}`}; every ${settings.backup.scheduleMinutes} minutes.`,
          },
        }
      } else {
        ownerInput = {
          action: 'hindsight.initialize',
          targetNode,
          payloadHash: canonicalHash({
            kind: 'hindsight.initialize',
            clusterId: this.options.clusterId,
            targetNode,
            namespace: HINDSIGHT_SETTINGS_NAMESPACE,
            schemaVersion: 1,
            settings,
            expectedRevision,
          }),
          revision: expectedRevision as number,
          nonce,
          context: {
            title: 'Initialize Hindsight cluster memory',
            detail: `Target ${targetNode}; revision ${expectedRevision}; repository ${settings.remote.url ?? 'not set'}${settings.remote.branch === null ? '' : `@${settings.remote.branch}`}; every ${settings.backup.scheduleMinutes} minutes.`,
          },
        }
      }
      summary = this.buildSummary({
        operation,
        targetNode,
        revision: expectedRevision as number,
        settings,
      })
      descriptor = {
        operation,
        ownerInput,
        summary,
        settings,
        expectedRevision: expectedRevision as number,
      }
    }
    let handle: HindsightOwnerApprovalHandle
    try {
      handle = this.ownerApprovals().beginApproval(ownerInput)
    } catch (error) {
      throw mapBrokerError(error)
    }
    const requestId = handle.requestId
    this.pending.set(requestId, { ...descriptor, requestId })
    this.options.log?.(`hindsight owner approval began: ${operation} for ${targetNode}`)
    return {
      requestId,
      url: handle.url,
      expiresAt: handle.expiresAt,
      label: handle.label,
      action: handle.action,
      targetNode: handle.targetNode,
      operation,
      summary,
    }
  }

  private safeOwnerStatus(
    status: HindsightOwnerApprovalStatus,
    requestId: string,
  ): HindsightOwnerStatusResponse {
    const pending = this.pending.get(requestId)
    return {
      requestId: status.requestId,
      action: status.action,
      targetNode: status.targetNode,
      state: status.state,
      expiresAt: status.expiresAt,
      label: status.label,
      consumed: status.consumed === true,
      ...(status.error === undefined
        ? {}
        : { error: { code: status.error.code, message: status.error.message } }),
      ...(pending === undefined ? {} : { operation: pending.operation, summary: pending.summary }),
    }
  }

  async getOwnerStatus(requestId: unknown): Promise<HindsightOwnerStatusResponse> {
    if (typeof requestId !== 'string' || requestId.trim() === '') {
      throw new HindsightWorkflowError('invalid-request', 'Owner request id is required.', 400)
    }
    let status: HindsightOwnerApprovalStatus
    try {
      status = this.ownerApprovals().getApproval(requestId)
    } catch (error) {
      throw mapBrokerError(error)
    }
    return this.safeOwnerStatus(status, requestId)
  }

  async cancelOwner(requestId: unknown): Promise<HindsightOwnerStatusResponse> {
    if (typeof requestId !== 'string' || requestId.trim() === '') {
      throw new HindsightWorkflowError('invalid-request', 'Owner request id is required.', 400)
    }
    let status: HindsightOwnerApprovalStatus
    try {
      status = this.ownerApprovals().cancelApproval(requestId)
    } catch (error) {
      throw mapBrokerError(error)
    }
    this.pending.delete(requestId)
    return this.safeOwnerStatus(status, requestId)
  }

  async browserUnavailableOwner(
    requestId: unknown,
    message?: string,
  ): Promise<HindsightOwnerStatusResponse> {
    if (typeof requestId !== 'string' || requestId.trim() === '') {
      throw new HindsightWorkflowError('invalid-request', 'Owner request id is required.', 400)
    }
    const broker = this.ownerApprovals()
    if (broker.browserUnavailable === undefined) {
      throw new HindsightWorkflowError(
        'owner-browser-unavailable',
        'The system browser is unavailable.',
        503,
      )
    }
    let status: HindsightOwnerApprovalStatus
    try {
      status = broker.browserUnavailable(
        requestId,
        typeof message === 'string' && message.trim() !== ''
          ? message
          : 'system browser is not available',
      )
    } catch (error) {
      throw mapBrokerError(error)
    }
    this.pending.delete(requestId)
    return this.safeOwnerStatus(status, requestId)
  }

  /** Consume the single-use owner proof together with the bound operation. */
  async consumeOwnerApproval(
    requestId: unknown,
    options: {
      readonly value?: unknown
      readonly expectedOperation?: 'settings.save' | 'initialize' | 'credential.write'
      readonly expectedCredentialKind?: 'llm' | 'git'
    } = {},
  ): Promise<Record<string, unknown>> {
    if (typeof requestId !== 'string' || requestId.trim() === '') {
      throw new HindsightWorkflowError('invalid-request', 'Owner request id is required.', 400)
    }
    const descriptor = this.pending.get(requestId)
    if (descriptor === undefined) {
      throw new HindsightWorkflowError(
        'not-found',
        'Owner approval request was not found or already completed.',
        404,
      )
    }
    if (
      options.expectedOperation !== undefined &&
      descriptor.operation !== options.expectedOperation
    ) {
      throw new HindsightWorkflowError(
        'operation-mismatch',
        'Owner approval request is for a different operation.',
        409,
      )
    }
    if (
      options.expectedCredentialKind !== undefined &&
      descriptor.credentialKind !== options.expectedCredentialKind
    ) {
      throw new HindsightWorkflowError(
        'operation-mismatch',
        'Owner approval request is for a different credential kind.',
        409,
      )
    }
    if (this.consuming.has(requestId) || this.busy.has(`owner:${requestId}`)) {
      throw new HindsightWorkflowError('busy', 'This operation is already being applied.', 409)
    }
    let credentialValue: string | undefined
    if (descriptor.operation === 'credential.write') {
      if (typeof options.value !== 'string' || options.value.trim() === '') {
        throw new HindsightWorkflowError(
          'invalid-request',
          'Enter a non-empty credential value.',
          400,
          {
            field: 'value',
          },
        )
      }
      credentialValue = options.value
    }
    await this.assertMutableCluster()
    if (this.consuming.has(requestId) || this.busy.has(`owner:${requestId}`)) {
      throw new HindsightWorkflowError('busy', 'This operation is already being applied.', 409)
    }
    const broker = this.ownerApprovals()
    const task = (async (): Promise<Record<string, unknown>> => {
      try {
        const result = await broker.authorize(
          requestId,
          descriptor.ownerInput,
          async (proof: unknown) => {
            if (descriptor.operation === 'settings.save') {
              if (descriptor.settings === undefined || descriptor.expectedRevision === undefined) {
                throw new HindsightWorkflowError(
                  'invalid-state',
                  'Pending settings operation is incomplete.',
                  500,
                )
              }
              let view: ReturnType<HindsightSettingsStore['get']>
              try {
                view = await this.options.settingsStore.saveCluster({
                  settings: descriptor.settings,
                  expectedRevision: descriptor.expectedRevision,
                  proof,
                })
              } catch (error) {
                if (error instanceof SettingsConflictError) {
                  throw new HindsightWorkflowError('conflict', error.message, 409, {
                    latest: error.latest.settings,
                    revision: error.latest.revision,
                  })
                }
                if (error instanceof HindsightSettingsError) {
                  throw new HindsightWorkflowError(error.code, error.message, 409)
                }
                throw error
              }
              await this.options.onSettingsChanged?.(view)
              return {
                operation: descriptor.operation,
                status: 'saved',
                settings: view.settings,
                revision: view.revision,
              }
            }
            if (descriptor.operation === 'initialize') {
              if (this.options.initializeMemory === undefined) {
                throw new HindsightWorkflowError(
                  'initialization-unavailable',
                  'Explicit Hindsight initialization is not available on this PC.',
                  503,
                )
              }
              if (descriptor.settings === undefined || descriptor.expectedRevision === undefined) {
                throw new HindsightWorkflowError(
                  'invalid-state',
                  'Pending initialization is incomplete.',
                  500,
                )
              }
              // Persist the selected non-secret configuration through the same
              // authorized transition before restoring or publishing memory.
              let savedView: HindsightSettingsView
              try {
                savedView = await this.options.settingsStore.saveCluster({
                  settings: descriptor.settings,
                  expectedRevision: descriptor.expectedRevision,
                  proof,
                })
              } catch (error) {
                if (error instanceof SettingsConflictError) {
                  throw new HindsightWorkflowError('conflict', error.message, 409, {
                    latest: error.latest.settings,
                    revision: error.latest.revision,
                  })
                }
                if (error instanceof HindsightSettingsError) {
                  throw new HindsightWorkflowError(error.code, error.message, 409)
                }
                throw error
              }
              await this.options.onSettingsChanged?.(savedView)
              let result: BootstrapResult
              try {
                result = await this.options.initializeMemory({
                  settings: descriptor.settings,
                  expectedRevision: descriptor.expectedRevision,
                  proof,
                })
              } catch {
                throw new HindsightWorkflowError(
                  'initialization-failed',
                  'Initialization failed; no empty database was opened. Review the settings and retry.',
                  503,
                )
              }
              if (result.status !== 'ready') {
                throw new HindsightWorkflowError(
                  result.code ?? 'initialization-failed',
                  result.reason ?? 'Initialization failed; no empty database was opened.',
                  503,
                )
              }
              return {
                operation: descriptor.operation,
                status: 'ready',
                created: result.created === true,
                restored: result.restored === true,
                ...(result.generationId === undefined ? {} : { generationId: result.generationId }),
                settings: savedView.settings,
                revision: savedView.revision,
              }
            }
            if (
              descriptor.operation === 'credential.write' &&
              descriptor.credentialKind !== undefined
            ) {
              try {
                await this.options.credentials.write(
                  descriptor.credentialKind,
                  credentialValue as string,
                )
              } catch {
                throw new HindsightWorkflowError(
                  'credential-store-failed',
                  'The credential store could not save the value; the approval was consumed and a new confirmation is required.',
                  503,
                )
              }
              return {
                operation: descriptor.operation,
                status: 'saved',
                credentialKind: descriptor.credentialKind,
                credentialMode: descriptor.credentialMode,
              }
            }
            throw new HindsightWorkflowError(
              'invalid-state',
              'Pending owner operation is invalid.',
              500,
            )
          },
        )
        this.pending.delete(requestId)
        if (descriptor.operation === 'initialize') {
          await this.options.onSettingsChanged?.(this.options.settingsStore.get())
        }
        return result as Record<string, unknown>
      } catch (error) {
        const mapped = mapBrokerError(error)
        if (mapped.code !== 'owner-approval-pending' && mapped.code !== 'busy') {
          this.pending.delete(requestId)
        }
        throw mapped
      } finally {
        this.consuming.delete(requestId)
        this.busy.delete(`owner:${requestId}`)
      }
    })()
    this.busy.add(`owner:${requestId}`)
    this.consuming.set(requestId, task)
    return await task
  }

  async runRecovery(
    action: 'backup-local' | 'check-remote' | 'retry-restore',
  ): Promise<HindsightRecoveryResult> {
    if (this.busy.has(action)) {
      throw new HindsightWorkflowError('busy', 'This recovery action is already running.', 409)
    }
    await this.assertMutableCluster()
    if (this.busy.has(action)) {
      throw new HindsightWorkflowError('busy', 'This recovery action is already running.', 409)
    }
    const source = this.options.statusSource
    const method =
      action === 'backup-local'
        ? source?.backupLocal
        : action === 'check-remote'
          ? source?.checkRemote
          : source?.retryRestore
    if (method === undefined) {
      throw new HindsightWorkflowError('unavailable', 'This recovery action is not available.', 503)
    }
    this.busy.add(action)
    try {
      const result = await method.call(source)
      return {
        ok: result.ok === true,
        ...(result.code === undefined ? {} : { code: result.code }),
        ...(result.message === undefined ? {} : { message: result.message }),
        ...(result.queued === undefined ? {} : { queued: result.queued }),
        ...(result.remoteDurable === undefined ? {} : { remoteDurable: result.remoteDurable }),
      }
    } catch {
      throw new HindsightWorkflowError(
        'action-failed',
        action === 'retry-restore'
          ? 'Restore retry failed; memory remains blocked and no empty database was opened.'
          : 'The recovery action failed; memory status remains Host-verified.',
        503,
      )
    } finally {
      this.busy.delete(action)
    }
  }
}
