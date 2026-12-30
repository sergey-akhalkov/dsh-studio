/** Pure Client-side Hindsight settings draft, validation and view helpers. */
import {
  DEFAULT_HINDSIGHT_SETTINGS,
  type HindsightSettingsV1,
  isHindsightScheduleMinutes,
  isValidHindsightBranch,
  parseHindsightRemoteUrl,
  validateHindsightSettings,
} from '../host/settings-rules.js'

export type HindsightPageState =
  | 'loading'
  | 'standalone'
  | 'first-run'
  | 'ready'
  | 'outage'
  | 'restore-blocked'
  | 'unavailable'

export interface CredentialStatusView {
  readonly configured: boolean
  readonly writable: boolean
  readonly source?: string
  readonly cause?: string
}

export interface CredentialStatuses {
  readonly llm: CredentialStatusView
  readonly git: CredentialStatusView
}

export interface HindsightHostStatusView {
  readonly state: HindsightPageState
  readonly ready: boolean
  readonly readOnly: boolean
  readonly readOnlyReason?: string
  readonly policy: 'standalone' | 'cluster'
  readonly health?: string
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
  readonly fullBackupContents?: readonly string[]
  readonly failoverNote?: string
  readonly settings: HindsightSettingsV1
  readonly settingsRevision: number
  readonly settingsInitialized: boolean
  readonly credentials: CredentialStatuses
  readonly webhooks?: {
    readonly total?: number
    readonly ready?: number
    readonly disabled?: number
    readonly missingReferences?: readonly string[]
    readonly mismatchedReferences?: readonly string[]
    readonly reattached?: readonly string[]
    readonly redactedCount?: number
  }
  readonly requiredMissing?: readonly string[]
}

export interface SettingsDraft {
  readonly repository: string
  readonly branch: string
  readonly scheduleMinutes: number
}

export interface DraftErrors {
  readonly repository?: string
  readonly branch?: string
  readonly schedule?: string
}

export interface OwnerSummaryView {
  readonly operation: 'settings.save' | 'initialize' | 'credential.write'
  readonly targetNode: string
  readonly revision: number
  readonly repository?: string | null
  readonly branch?: string | null
  readonly scheduleMinutes?: number
  readonly credentialKind?: 'llm' | 'git'
  readonly credentialMode?: 'set' | 'replace'
  readonly note?: string
}

export interface OwnerHandleView {
  readonly requestId: string
  readonly url: string
  readonly expiresAt: number
  readonly label: string
  readonly action: string
  readonly targetNode: string
  readonly operation?: OwnerSummaryView['operation']
  readonly summary?: OwnerSummaryView
}

export interface OwnerStatusView {
  readonly requestId: string
  readonly action?: string
  readonly targetNode?: string
  readonly state: 'pending' | 'approved' | 'denied' | 'cancelled' | 'expired' | 'failed'
  readonly expiresAt?: number
  readonly label?: string
  readonly consumed?: boolean
  readonly error?: { readonly code: string; readonly message: string }
  readonly operation?: OwnerSummaryView['operation']
  readonly summary?: OwnerSummaryView
}

export interface OperationError {
  readonly code: string
  readonly message: string
  readonly details?: Readonly<Record<string, unknown>>
}

export interface OwnerDialogState {
  readonly requestId: string
  readonly url: string
  readonly expiresAt: number
  readonly label: string
  readonly action: string
  readonly targetNode: string
  readonly operation: OwnerSummaryView['operation']
  readonly summary?: OwnerSummaryView
  readonly state:
    | 'waiting'
    | 'approved'
    | 'applying'
    | 'denied'
    | 'cancelled'
    | 'expired'
    | 'failed'
  readonly error?: OperationError
}

export interface Notice {
  readonly kind: 'ok' | 'error' | 'info'
  readonly text: string
}

export function settingsDraftFromSaved(settings: HindsightSettingsV1): SettingsDraft {
  return {
    repository: settings.remote.url ?? '',
    branch: settings.remote.branch ?? '',
    scheduleMinutes: settings.backup.scheduleMinutes,
  }
}

export function validateSettingsDraft(draft: SettingsDraft): DraftErrors {
  const errors: {
    repository?: string
    branch?: string
    schedule?: string
  } = {}
  if (draft.repository.trim() === '') {
    errors.repository = 'Repository URL is required.'
  } else if (!parseHindsightRemoteUrl(draft.repository).ok) {
    errors.repository =
      'Repository URL must be a valid https://, ssh://git@ or git@host:path remote without credentials, query or fragment.'
  }
  if (!isValidHindsightBranch(draft.branch)) {
    errors.branch = 'Branch name is invalid.'
  }
  if (!isHindsightScheduleMinutes(draft.scheduleMinutes)) {
    errors.schedule = 'Schedule must be 5, 15 or 60 minutes.'
  }
  return errors
}

export function settingsFromDraft(
  draft: SettingsDraft,
  base: HindsightSettingsV1 = DEFAULT_HINDSIGHT_SETTINGS,
): HindsightSettingsV1 {
  const parsed = parseHindsightRemoteUrl(draft.repository)
  return {
    ...base,
    schemaVersion: 1,
    remote: {
      url: parsed.ok ? parsed.value : null,
      branch: isValidHindsightBranch(draft.branch) ? draft.branch : null,
    },
    backup: {
      scheduleMinutes: isHindsightScheduleMinutes(draft.scheduleMinutes)
        ? draft.scheduleMinutes
        : base.backup.scheduleMinutes,
    },
  }
}

export function validateDraftAsSettings(
  draft: SettingsDraft,
  base: HindsightSettingsV1 = DEFAULT_HINDSIGHT_SETTINGS,
): { readonly ok: boolean; readonly errors: DraftErrors; readonly settings?: HindsightSettingsV1 } {
  const errors = validateSettingsDraft(draft)
  if (Object.keys(errors).length > 0) return { ok: false, errors }
  const candidate = settingsFromDraft(draft, base)
  const validated = validateHindsightSettings(candidate)
  if (!validated.ok) {
    return { ok: false, errors: { repository: validated.reason } }
  }
  return { ok: true, errors: {}, settings: validated.settings }
}

export function credentialsComplete(credentials: CredentialStatuses | undefined): boolean {
  return (
    credentials !== undefined &&
    credentials.llm.configured === true &&
    credentials.git.configured === true
  )
}

export function credentialLabel(kind: 'llm' | 'git'): string {
  return kind === 'llm' ? 'DeepSeek API key' : 'Git access'
}

export function sameSettingsDraft(left: SettingsDraft, right: SettingsDraft): boolean {
  return (
    left.repository === right.repository &&
    left.branch === right.branch &&
    left.scheduleMinutes === right.scheduleMinutes
  )
}

export function isHindsightApiError(value: unknown): value is {
  readonly code: string
  readonly message: string
  readonly details?: Record<string, unknown>
} {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { code?: unknown }).code === 'string' &&
    typeof (value as { message?: unknown }).message === 'string'
  )
}
