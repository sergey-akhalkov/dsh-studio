/** Observable client store for the Hindsight memory settings journey. */
import { HindsightApiError, type HindsightHostApi } from './api.js'
import { type BrowserOpenResult, openHindsightOwnerPage } from './browser.js'
import {
  type CredentialStatuses,
  credentialsComplete,
  type DraftErrors,
  type HindsightHostStatusView,
  isHindsightApiError,
  type Notice,
  type OperationError,
  type OwnerDialogState,
  type OwnerHandleView,
  type OwnerStatusView,
  type OwnerSummaryView,
  type SettingsDraft,
  settingsDraftFromSaved,
  settingsFromDraft,
  validateDraftAsSettings,
  validateSettingsDraft,
} from './settings-model.js'

export type WizardStep = 'repository' | 'credentials' | 'summary'
export type WizardMode = 'setup' | 'edit'

export interface HindsightUiState {
  readonly status?: HindsightHostStatusView
  readonly statusLoading: boolean
  readonly statusError?: OperationError
  readonly credentials?: CredentialStatuses
  readonly credentialsLoading: boolean
  readonly credentialsError?: OperationError
  readonly notice?: Notice
  readonly wizardOpen: boolean
  readonly wizardMode: WizardMode
  readonly step: WizardStep
  readonly savedDraft: SettingsDraft
  readonly draft: SettingsDraft
  readonly draftErrors: DraftErrors
  readonly wizardBusy: boolean
  readonly wizardError?: OperationError
  readonly credentialDialogOpen: boolean
  readonly credentialEditKind?: 'llm' | 'git'
  readonly credentialEditMode?: 'set' | 'replace'
  readonly credentialValue: string
  readonly credentialError?: OperationError
  readonly credentialBusy: boolean
  readonly owner?: OwnerDialogState
  readonly recoveryBusy?: 'backup-local' | 'check-remote' | 'retry-restore'
}

export interface HindsightSettingsStoreOptions {
  readonly pollIntervalMs?: number
  readonly openPage?: (url: string) => BrowserOpenResult
  readonly schedule?: (callback: () => void, ms: number) => ReturnType<typeof setTimeout>
  readonly cancelSchedule?: (timer: ReturnType<typeof setTimeout>) => void
  readonly now?: () => number
}

const EMPTY_DRAFT: SettingsDraft = { repository: '', branch: '', scheduleMinutes: 5 }

function errorView(error: unknown, secretValue?: string): OperationError {
  let code = 'operation-failed'
  let message = 'The operation failed. Try again.'
  let details: Readonly<Record<string, unknown>> | undefined
  if (error instanceof HindsightApiError || isHindsightApiError(error)) {
    code = error.code
    message = error.message
    details = error.details
  } else if (error instanceof Error) {
    message = error.message
  }
  if (secretValue !== undefined && secretValue !== '' && message.includes(secretValue)) {
    message = 'The operation failed. Check the cause and try again.'
  }
  return { code, message, ...(details === undefined ? {} : { details }) }
}

function summaryFromHandle(handle: OwnerHandleView): OwnerSummaryView | undefined {
  if (handle.summary !== undefined) return handle.summary
  return undefined
}

export class HindsightSettingsStore {
  private readonly api: HindsightHostApi
  private readonly options: HindsightSettingsStoreOptions
  private state: HindsightUiState = {
    statusLoading: true,
    credentialsLoading: false,
    wizardOpen: false,
    wizardMode: 'setup',
    step: 'repository',
    savedDraft: EMPTY_DRAFT,
    draft: EMPTY_DRAFT,
    draftErrors: {},
    wizardBusy: false,
    credentialDialogOpen: false,
    credentialValue: '',
    credentialBusy: false,
  }
  private readonly listeners = new Set<() => void>()
  private started = false
  private pollTimer: ReturnType<typeof setTimeout> | undefined
  private ownerApplying = false
  private readonly pollIntervalMs: number
  private readonly schedule: (callback: () => void, ms: number) => ReturnType<typeof setTimeout>
  private readonly cancelSchedule: (timer: ReturnType<typeof setTimeout>) => void

  constructor(api: HindsightHostApi, options: HindsightSettingsStoreOptions = {}) {
    this.api = api
    this.options = options
    this.pollIntervalMs = options.pollIntervalMs ?? 900
    this.schedule = options.schedule ?? ((callback, ms) => setTimeout(callback, ms))
    this.cancelSchedule = options.cancelSchedule ?? ((timer) => clearTimeout(timer))
  }

  readonly getSnapshot = (): HindsightUiState => this.state

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private set(patch: Partial<HindsightUiState>): void {
    this.state = { ...this.state, ...patch }
    for (const listener of [...this.listeners]) listener()
  }

  private setNotice(kind: Notice['kind'], text: string): void {
    this.set({ notice: { kind, text } })
  }

  start(): void {
    if (this.started) return
    this.started = true
    void this.refresh()
  }

  stop(): void {
    this.started = false
    this.stopOwnerPolling()
  }

  async refresh(): Promise<void> {
    await Promise.all([this.refreshStatus(), this.refreshCredentials()])
  }

  async refreshStatus(): Promise<HindsightHostStatusView | undefined> {
    if (this.state.status === undefined) this.set({ statusLoading: true, statusError: undefined })
    try {
      const status = await this.api.getStatus()
      const savedDraft = settingsDraftFromSaved(status.settings)
      const patch: Partial<HindsightUiState> = {
        status,
        statusLoading: false,
        statusError: undefined,
        ...(this.state.wizardOpen && this.state.step !== 'repository'
          ? {}
          : { credentials: status.credentials }),
        savedDraft,
        ...(!this.state.wizardOpen ? { draft: savedDraft, draftErrors: {} } : {}),
      }
      this.set(patch)
      return status
    } catch (error) {
      this.set({
        statusLoading: false,
        statusError: errorView(error),
      })
      return undefined
    }
  }

  async refreshCredentials(): Promise<void> {
    this.set({ credentialsLoading: true, credentialsError: undefined })
    try {
      const credentials = await this.api.getCredentials(
        this.state.wizardOpen && this.state.step !== 'repository'
          ? { url: this.state.draft.repository, branch: this.state.draft.branch }
          : undefined,
      )
      this.set({ credentials, credentialsLoading: false })
    } catch (error) {
      this.set({
        credentialsLoading: false,
        credentialsError: errorView(error),
      })
    }
  }

  openWizard(mode: WizardMode = 'setup'): void {
    const status = this.state.status
    if (status === undefined) return
    if (status.readOnly) return
    const savedDraft = settingsDraftFromSaved(status.settings)
    this.set({
      wizardOpen: true,
      wizardMode: mode,
      step: 'repository',
      savedDraft,
      draft: savedDraft,
      draftErrors: {},
      wizardError: undefined,
      wizardBusy: false,
      notice: undefined,
    })
    void this.refreshCredentials()
  }

  closeWizard(): void {
    const owner = this.state.owner
    if (owner !== undefined) void this.cancelOwnerApproval()
    this.set({
      wizardOpen: false,
      draft: this.state.savedDraft,
      draftErrors: {},
      wizardError: undefined,
      wizardBusy: false,
    })
  }

  editDraft(field: 'repository' | 'branch' | 'scheduleMinutes', value: string | number): void {
    const draft: SettingsDraft =
      field === 'repository'
        ? { ...this.state.draft, repository: String(value) }
        : field === 'branch'
          ? { ...this.state.draft, branch: String(value) }
          : { ...this.state.draft, scheduleMinutes: Number(value) }
    const errors: { repository?: string; branch?: string; schedule?: string } = {
      ...this.state.draftErrors,
    }
    if (field === 'repository') delete errors.repository
    if (field === 'branch') delete errors.branch
    if (field === 'scheduleMinutes') delete errors.schedule
    this.set({ draft, draftErrors: errors, wizardError: undefined })
  }

  async nextWizardStep(): Promise<boolean> {
    if (this.state.wizardBusy) return false
    if (this.state.step === 'repository') {
      const errors = validateSettingsDraft(this.state.draft)
      if (Object.keys(errors).length > 0) {
        this.set({ draftErrors: errors, step: 'repository' })
        return false
      }
      this.set({ wizardBusy: true, wizardError: undefined })
      try {
        const verification = await this.api.verifyRepository({
          url: this.state.draft.repository,
          branch: this.state.draft.branch,
        })
        if (!verification.ok) {
          this.set({
            wizardBusy: false,
            step: 'repository',
            draftErrors: {
              repository:
                verification.reason ??
                'The repository is not reachable yet. Check the remote and try again.',
            },
          })
          return false
        }
      } catch (error) {
        const view = errorView(error)
        if (view.code === 'invalid-request') {
          this.set({
            wizardBusy: false,
            step: 'repository',
            draftErrors: {
              repository:
                this.state.draft.repository.trim() === ''
                  ? 'Repository URL is required.'
                  : 'Repository URL must be a valid https://, ssh://git@ or git@host:path remote without credentials, query or fragment.',
            },
          })
        } else {
          this.set({
            wizardBusy: false,
            step: 'repository',
            draftErrors: {
              repository: 'The repository is not reachable yet. Check the remote and try again.',
            },
          })
        }
        return false
      }
      this.set({ wizardBusy: false, step: 'credentials', draftErrors: {} })
      await this.refreshCredentials()
      return true
    }
    if (this.state.step === 'credentials') {
      const credentials = this.effectiveCredentials()
      if (!credentialsComplete(credentials)) {
        this.set({
          wizardError: {
            code: 'credentials-required',
            message: 'Continue is disabled until both credentials are configured.',
          },
        })
        return false
      }
      this.set({ step: 'summary', wizardError: undefined })
      return true
    }
    return false
  }

  backWizardStep(): void {
    if (this.state.wizardBusy) return
    if (this.state.step === 'summary') this.set({ step: 'credentials', wizardError: undefined })
    else if (this.state.step === 'credentials')
      this.set({ step: 'repository', wizardError: undefined })
  }

  async saveLocalOrBegin(): Promise<void> {
    if (this.state.wizardBusy || this.isOwnerActive()) return
    const status = this.state.status
    if (status === undefined) return
    const validation = validateDraftAsSettings(this.state.draft, status.settings)
    if (!validation.ok) {
      this.set({
        draftErrors: validation.errors,
        step: 'repository',
        wizardError: {
          code: 'invalid-request',
          message:
            validation.errors.repository ??
            validation.errors.branch ??
            validation.errors.schedule ??
            'Review the repository values.',
        },
      })
      return
    }
    const credentials = this.effectiveCredentials()
    if (!credentialsComplete(credentials)) {
      this.set({
        step: 'credentials',
        wizardError: {
          code: 'credentials-required',
          message: 'Continue is disabled until both credentials are configured.',
        },
      })
      return
    }
    const settings = validation.settings ?? settingsFromDraft(this.state.draft, status.settings)
    if (status.policy === 'standalone') {
      this.set({ wizardBusy: true, wizardError: undefined })
      try {
        const saved = await this.api.saveStandaloneSettings({
          settings,
          expectedRevision: status.settingsRevision,
        })
        this.set({
          wizardBusy: false,
          wizardOpen: false,
          savedDraft: settingsDraftFromSaved(saved.settings),
          draft: settingsDraftFromSaved(saved.settings),
          draftErrors: {},
        })
        this.setNotice('ok', 'Settings saved.')
        await this.refreshStatus()
      } catch (error) {
        this.set({
          wizardBusy: false,
          wizardError: {
            ...errorView(error),
            message: 'Settings could not be saved. Your draft was kept.',
          },
        })
        if (isHindsightApiError(error) && error.code === 'conflict') {
          void this.refreshStatus()
        }
      }
      return
    }
    const operation = this.state.wizardMode === 'setup' ? 'initialize' : 'settings.save'
    this.set({ wizardBusy: true, wizardError: undefined })
    try {
      const handle = await this.api.beginOwner({
        operation,
        settings,
        expectedRevision: status.settingsRevision,
      })
      this.set({ wizardBusy: false })
      await this.activateOwner(handle, operation)
    } catch (error) {
      this.set({
        wizardBusy: false,
        wizardError: errorView(error),
      })
    }
  }

  private effectiveCredentials(): CredentialStatuses | undefined {
    return this.state.credentials ?? this.state.status?.credentials
  }

  openCredentialDialog(): void {
    this.set({
      credentialDialogOpen: true,
      credentialEditKind: undefined,
      credentialEditMode: undefined,
      credentialValue: '',
      credentialError: undefined,
      credentialBusy: false,
    })
    void this.refreshCredentials()
  }

  async closeCredentialDialog(): Promise<void> {
    const owner = this.state.owner
    if (owner !== undefined && owner.operation === 'credential.write') {
      if (this.isOwnerActive()) await this.cancelOwnerApproval()
      else this.setOwnerDismissed()
    }
    this.set({
      credentialDialogOpen: false,
      credentialEditKind: undefined,
      credentialEditMode: undefined,
      credentialValue: '',
      credentialError: undefined,
      credentialBusy: false,
    })
  }

  beginCredentialEdit(kind: 'llm' | 'git'): void {
    if (this.state.status?.readOnly === true) return
    const credentials = this.effectiveCredentials()
    const mode = credentials?.[kind]?.configured === true ? 'replace' : 'set'
    this.set({
      credentialEditKind: kind,
      credentialEditMode: mode,
      credentialValue: '',
      credentialError: undefined,
    })
  }

  cancelCredentialEdit(): void {
    this.set({
      credentialEditKind: undefined,
      credentialEditMode: undefined,
      credentialValue: '',
      credentialError: undefined,
    })
  }

  setCredentialValue(value: string): void {
    this.set({
      credentialValue: value,
      ...(this.state.credentialError?.code === 'invalid-request'
        ? { credentialError: undefined }
        : {}),
    })
  }

  async submitCredential(): Promise<void> {
    if (this.state.credentialBusy || this.isOwnerActive()) return
    const kind = this.state.credentialEditKind
    if (kind === undefined) return
    const value = this.state.credentialValue
    if (value.trim() === '') {
      this.set({
        credentialError: { code: 'invalid-request', message: 'Credential value is required.' },
      })
      return
    }
    const status = this.state.status
    if (status === undefined) return
    if (status.readOnly) return
    if (status.policy === 'standalone') {
      this.set({ credentialBusy: true, credentialError: undefined })
      try {
        await this.api.writeStandaloneCredential(kind, value)
        this.set({
          credentialBusy: false,
          credentialEditKind: undefined,
          credentialEditMode: undefined,
          credentialValue: '',
          credentialError: undefined,
        })
        this.setNotice('ok', 'The credential was saved.')
        await this.refreshCredentials()
        await this.refreshStatus()
      } catch (error) {
        this.set({
          credentialBusy: false,
          credentialError: {
            ...errorView(error, value),
            message:
              'The credential store could not save the value. Request a new confirmation and try again.',
          },
        })
      }
      return
    }
    const mode = this.state.credentialEditMode ?? 'set'
    this.set({ credentialBusy: true, credentialError: undefined })
    try {
      const handle = await this.api.beginOwner({
        operation: 'credential.write',
        credentialKind: kind,
        credentialMode: mode,
        revision: status.settingsRevision,
      })
      this.set({ credentialBusy: false })
      await this.activateOwner(handle, 'credential.write')
    } catch (error) {
      this.set({
        credentialBusy: false,
        credentialError: errorView(error, value),
      })
    }
  }

  private isOwnerActive(): boolean {
    return (
      this.state.owner !== undefined &&
      this.state.owner.state !== 'denied' &&
      this.state.owner.state !== 'cancelled' &&
      this.state.owner.state !== 'expired' &&
      this.state.owner.state !== 'failed'
    )
  }

  private async activateOwner(
    handle: OwnerHandleView,
    operation: OwnerDialogState['operation'],
  ): Promise<void> {
    const owner: OwnerDialogState = {
      requestId: handle.requestId,
      url: handle.url,
      expiresAt: handle.expiresAt,
      label: handle.label,
      action: handle.action,
      targetNode: handle.targetNode,
      operation,
      ...(summaryFromHandle(handle) === undefined ? {} : { summary: summaryFromHandle(handle) }),
      state: 'waiting',
    }
    this.ownerApplying = false
    this.set({ owner })
    this.startOwnerPolling()
    const opened = (this.options.openPage ?? ((url) => openHindsightOwnerPage(url)))(handle.url)
    if (!opened.opened) {
      try {
        const status = await this.api.browserUnavailable(
          handle.requestId,
          opened.reason ?? 'system browser is not available',
        )
        this.handleOwnerTerminal(status, 'failed')
      } catch (error) {
        this.setOwnerFailure(errorView(error, this.state.credentialValue))
      }
    }
  }

  private startOwnerPolling(): void {
    if (this.pollIntervalMs <= 0) return
    this.stopOwnerPolling()
    this.pollTimer = this.schedule(() => {
      this.pollTimer = undefined
      void this.refreshOwner().then(() => {
        if (this.isOwnerActive() && this.started) this.startOwnerPolling()
      })
    }, this.pollIntervalMs)
  }

  private stopOwnerPolling(): void {
    if (this.pollTimer !== undefined) {
      this.cancelSchedule(this.pollTimer)
      this.pollTimer = undefined
    }
  }

  async refreshOwner(): Promise<void> {
    const owner = this.state.owner
    if (owner === undefined) return
    if (owner.state === 'applying') return
    try {
      const status = await this.api.getOwnerStatus(owner.requestId)
      if (status.state === 'pending') {
        this.set({ owner: { ...owner, state: 'waiting' } })
        return
      }
      if (status.state === 'approved') {
        await this.applyApprovedOwner(owner, status)
        return
      }
      this.handleOwnerTerminal(status, status.state)
    } catch (error) {
      this.setOwnerFailure(errorView(error, this.state.credentialValue))
    }
  }

  private handleOwnerTerminal(status: OwnerStatusView, state: OwnerDialogState['state']): void {
    const owner = this.state.owner
    if (owner === undefined) return
    const error = status.error
    const message =
      state === 'denied'
        ? 'Owner denied this request. Nothing was changed.'
        : state === 'cancelled'
          ? 'Owner confirmation was cancelled. Nothing was changed.'
          : state === 'expired'
            ? 'Owner confirmation expired. Start a new confirmation to try again.'
            : (error?.message ?? 'Owner operation failed. Nothing was changed.')
    const view: OperationError = {
      code:
        error?.code ??
        (state === 'denied'
          ? 'owner-denied'
          : state === 'cancelled'
            ? 'owner-approval-cancelled'
            : state === 'expired'
              ? 'owner-approval-expired'
              : 'owner-verification-failed'),
      message,
    }
    const credentialOperation = owner.operation === 'credential.write'
    const clearSecret =
      credentialOperation && (state === 'denied' || state === 'cancelled' || state === 'expired')
    this.stopOwnerPolling()
    this.set({
      owner: { ...owner, state, error: view },
      wizardBusy: false,
      credentialBusy: false,
      ...(credentialOperation
        ? {
            credentialError: view,
            ...(clearSecret ? { credentialValue: '' } : {}),
          }
        : { wizardError: view }),
    })
    if (!credentialOperation) {
      this.setNotice('error', message)
    }
  }

  private setOwnerFailure(error: OperationError): void {
    const owner = this.state.owner
    this.stopOwnerPolling()
    if (owner === undefined) return
    const credentialOperation = owner.operation === 'credential.write'
    this.set({
      owner: { ...owner, state: 'failed', error },
      wizardBusy: false,
      credentialBusy: false,
      ...(credentialOperation ? { credentialError: error } : { wizardError: error }),
      notice: { kind: 'error', text: error.message },
    })
  }

  private async applyApprovedOwner(
    owner: OwnerDialogState,
    status: OwnerStatusView,
  ): Promise<void> {
    if (this.ownerApplying) return
    this.ownerApplying = true
    this.stopOwnerPolling()
    this.set({ owner: { ...owner, state: 'applying' } })
    try {
      if (owner.operation === 'credential.write') {
        const kind = owner.summary?.credentialKind ?? this.state.credentialEditKind
        const value = this.state.credentialValue
        if (kind === undefined || value.trim() === '') {
          this.setOwnerFailure({
            code: 'invalid-request',
            message: 'Credential value is required.',
          })
          this.ownerApplying = false
          return
        }
        try {
          await this.api.writeCredentialWithOwner({
            requestId: owner.requestId,
            kind,
            value,
          })
          this.set({
            owner: undefined,
            credentialValue: '',
            credentialError: undefined,
            credentialEditKind: undefined,
            credentialEditMode: undefined,
            credentialBusy: false,
          })
          this.setNotice('ok', 'The credential was saved.')
          await this.refreshCredentials()
          await this.refreshStatus()
        } catch (error) {
          const view = errorView(error, value)
          const message =
            view.code === 'credential-store-failed'
              ? 'The credential store could not save the value. Request a new confirmation and try again.'
              : view.message
          this.set({
            owner: { ...owner, state: 'failed', error: { ...view, message } },
            credentialError: { ...view, message },
            credentialBusy: false,
          })
          this.setNotice('error', message)
        }
        this.ownerApplying = false
        return
      }
      if (owner.operation === 'initialize') {
        try {
          await this.api.initializeWithOwner(owner.requestId)
          this.set({
            owner: undefined,
            wizardOpen: false,
            wizardBusy: false,
            wizardError: undefined,
          })
          this.setNotice('ok', 'Memory initialized and verified.')
          await this.refreshStatus()
        } catch (error) {
          const view = errorView(error)
          this.set({
            owner: { ...owner, state: 'failed', error: view },
            wizardBusy: false,
            wizardError: {
              ...view,
              message:
                'Memory was not initialized. Your draft was kept; review the cause and request a new confirmation.',
            },
          })
          this.setNotice(
            'error',
            'Memory was not initialized. Your draft was kept; review the cause and request a new confirmation.',
          )
          void this.refreshStatus()
        }
        this.ownerApplying = false
        return
      }
      try {
        const result = await this.api.saveSettingsWithOwner(owner.requestId)
        const savedSettings = result.settings as HindsightHostStatusView['settings'] | undefined
        const revision = typeof result.revision === 'number' ? result.revision : undefined
        if (savedSettings !== undefined) {
          const nextDraft = settingsDraftFromSaved(savedSettings)
          this.set({
            owner: undefined,
            wizardOpen: false,
            wizardBusy: false,
            wizardError: undefined,
            savedDraft: nextDraft,
            draft: nextDraft,
            status:
              this.state.status === undefined
                ? undefined
                : {
                    ...this.state.status,
                    settings: savedSettings,
                    settingsRevision: revision ?? this.state.status.settingsRevision,
                  },
          })
        } else {
          this.set({
            owner: undefined,
            wizardOpen: false,
            wizardBusy: false,
            wizardError: undefined,
          })
        }
        this.setNotice('ok', 'Settings saved.')
        await this.refreshStatus()
      } catch (error) {
        const view = errorView(error)
        const message = 'Settings could not be saved. Your draft was kept.'
        this.set({
          owner: {
            ...owner,
            state: 'failed',
            error: { ...view, message: `${view.message} ${message}` },
          },
          wizardBusy: false,
          wizardError: { ...view, message },
        })
        this.setNotice('error', message)
        if (view.code === 'conflict') void this.refreshStatus()
      }
    } finally {
      this.ownerApplying = false
      void status
    }
  }

  async cancelOwnerApproval(): Promise<void> {
    const owner = this.state.owner
    if (
      owner === undefined ||
      owner.state === 'applying' ||
      owner.state === 'failed' ||
      owner.state === 'denied' ||
      owner.state === 'cancelled' ||
      owner.state === 'expired'
    ) {
      return
    }
    try {
      await this.api.cancelOwner(owner.requestId)
      const credential = owner.operation === 'credential.write'
      this.set({
        owner: undefined,
        wizardBusy: false,
        credentialBusy: false,
        ...(credential
          ? { credentialValue: '', credentialEditKind: undefined, credentialEditMode: undefined }
          : {}),
      })
      this.stopOwnerPolling()
      this.setNotice('info', 'Owner confirmation was cancelled. Nothing was changed.')
    } catch (error) {
      this.setOwnerFailure(errorView(error, this.state.credentialValue))
    }
  }

  async retryOwner(): Promise<void> {
    const owner = this.state.owner
    if (owner === undefined) return
    if (owner.operation === 'credential.write') {
      await this.submitCredential()
      return
    }
    await this.saveLocalOrBegin()
  }

  setOwnerDismissed(): void {
    const owner = this.state.owner
    if (owner === undefined || owner.state === 'applying') return
    this.stopOwnerPolling()
    this.set({ owner: undefined })
  }

  async runRecovery(action: 'backup-local' | 'check-remote' | 'retry-restore'): Promise<void> {
    if (this.state.recoveryBusy !== undefined) return
    if (this.state.status?.readOnly === true) return
    this.set({ recoveryBusy: action })
    try {
      const result = await this.api.recovery(action)
      if (!result.ok) {
        this.setNotice('error', result.message ?? 'The recovery action failed.')
      } else if (action === 'backup-local' && result.queued === true) {
        this.setNotice('info', 'Local backup queued. It will publish when the remote is available.')
      } else if (action === 'backup-local') {
        this.setNotice('ok', 'Back up now completed.')
      } else if (action === 'check-remote') {
        this.setNotice('ok', 'Remote check completed.')
      } else {
        this.setNotice('ok', 'Restore retry completed.')
      }
    } catch (error) {
      this.setNotice('error', errorView(error).message)
    } finally {
      this.set({ recoveryBusy: undefined })
      await this.refreshStatus()
    }
  }
}

export function createHindsightSettingsStore(
  api: HindsightHostApi,
  options: HindsightSettingsStoreOptions = {},
): HindsightSettingsStore {
  return new HindsightSettingsStore(api, options)
}
