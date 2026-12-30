/** Same-origin HTTP client for Hindsight Host routes. Never persists credential values. */

import type { HindsightSettingsV1 } from '../host/settings-rules.js'
import type {
  CredentialStatuses,
  HindsightHostStatusView,
  OwnerHandleView,
  OwnerStatusView,
  SettingsDraft,
} from './settings-model.js'

export const CLIENT_API_BASE = '/plugins/dsh-studio-hindsight'
export const CLIENT_ROUTES = Object.freeze({
  status: `${CLIENT_API_BASE}/status`,
  credentials: `${CLIENT_API_BASE}/credentials`,
  settings: `${CLIENT_API_BASE}/settings`,
  initialize: `${CLIENT_API_BASE}/initialize`,
  verifyRepository: `${CLIENT_API_BASE}/repository/verify`,
  backupLocal: `${CLIENT_API_BASE}/backup/now`,
  checkRemote: `${CLIENT_API_BASE}/check-remote`,
  retryRestore: `${CLIENT_API_BASE}/restore/retry`,
  ownerBegin: `${CLIENT_API_BASE}/owner/begin`,
  ownerStatus: `${CLIENT_API_BASE}/owner/status`,
  ownerCancel: `${CLIENT_API_BASE}/owner/cancel`,
  ownerConsume: `${CLIENT_API_BASE}/owner/consume`,
  ownerBrowserUnavailable: `${CLIENT_API_BASE}/owner/browser-unavailable`,
})

export class HindsightApiError extends Error {
  readonly code: string
  readonly status: number
  readonly details?: Readonly<Record<string, unknown>>

  constructor(
    code: string,
    message: string,
    status: number,
    details?: Readonly<Record<string, unknown>>,
  ) {
    super(message)
    this.name = 'HindsightApiError'
    this.code = code
    this.status = status
    if (details !== undefined) this.details = details
  }
}

export interface RecoveryResultView {
  readonly ok: boolean
  readonly code?: string
  readonly message?: string
  readonly queued?: boolean
  readonly remoteDurable?: boolean
}

export interface OwnerBeginInput {
  readonly operation: 'settings.save' | 'initialize' | 'credential.write'
  readonly settings?: HindsightSettingsV1
  readonly expectedRevision?: number
  readonly credentialKind?: 'llm' | 'git'
  readonly credentialMode?: 'set' | 'replace'
  readonly revision?: number
}

export interface HindsightHostApi {
  getStatus(): Promise<HindsightHostStatusView>
  getCredentials(input?: { url: string; branch: string }): Promise<CredentialStatuses>
  verifyRepository(input: {
    url: string
    branch: string
  }): Promise<{ ok: boolean; reason?: string }>
  saveStandaloneSettings(input: {
    settings: HindsightSettingsV1
    expectedRevision?: number
  }): Promise<{ settings: HindsightSettingsV1; revision: number; initialized: boolean }>
  writeStandaloneCredential(
    kind: 'llm' | 'git',
    value: string,
  ): Promise<{
    kind: 'llm' | 'git'
    status?: CredentialStatuses['llm']
  }>
  beginOwner(input: OwnerBeginInput): Promise<OwnerHandleView>
  getOwnerStatus(requestId: string): Promise<OwnerStatusView>
  cancelOwner(requestId: string): Promise<OwnerStatusView>
  browserUnavailable(requestId: string, message?: string): Promise<OwnerStatusView>
  consumeOwner(
    requestId: string,
    options?: {
      value?: string
      operation?: 'settings.save' | 'initialize' | 'credential.write'
      kind?: 'llm' | 'git'
    },
  ): Promise<Record<string, unknown>>
  saveSettingsWithOwner(requestId: string): Promise<Record<string, unknown>>
  initializeWithOwner(requestId: string): Promise<Record<string, unknown>>
  writeCredentialWithOwner(input: {
    requestId: string
    kind: 'llm' | 'git'
    value: string
  }): Promise<Record<string, unknown>>
  recovery(action: 'backup-local' | 'check-remote' | 'retry-restore'): Promise<RecoveryResultView>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function createHindsightHostApi(fetchImpl: typeof fetch = fetch): HindsightHostApi {
  const request = async (url: string, init?: RequestInit): Promise<Record<string, unknown>> => {
    let response: Response
    try {
      response = await fetchImpl(url, {
        credentials: 'same-origin',
        ...init,
        headers: {
          accept: 'application/json',
          ...(init?.body === undefined ? {} : { 'content-type': 'application/json' }),
          ...(init?.headers ?? {}),
        },
      })
    } catch {
      throw new HindsightApiError(
        'host-unreachable',
        'The Hindsight Host is unreachable. Check that the plugin is enabled and retry.',
        0,
      )
    }
    let parsed: unknown
    try {
      parsed = (await response.json()) as unknown
    } catch {
      parsed = undefined
    }
    if (!response.ok || (isRecord(parsed) && parsed.ok === false)) {
      const error = isRecord(parsed) && isRecord(parsed.error) ? parsed.error : undefined
      throw new HindsightApiError(
        typeof error?.code === 'string' ? error.code : 'host-error',
        typeof error?.message === 'string'
          ? error.message
          : `Hindsight Host answered HTTP ${response.status}.`,
        response.status,
        isRecord(error?.details) ? (error.details as Record<string, unknown>) : undefined,
      )
    }
    if (!isRecord(parsed)) {
      throw new HindsightApiError(
        'host-error',
        'Hindsight Host returned an invalid response.',
        response.status,
      )
    }
    return parsed
  }
  const bodyJson = (body: unknown): RequestInit => ({
    method: 'POST',
    body: JSON.stringify(body),
  })
  return {
    async getStatus() {
      return (await request(CLIENT_ROUTES.status)) as unknown as HindsightHostStatusView
    },
    async getCredentials(input) {
      const query =
        input === undefined
          ? ''
          : `?${new URLSearchParams({ url: input.url, branch: input.branch }).toString()}`
      return (await request(
        `${CLIENT_ROUTES.credentials}${query}`,
      )) as unknown as CredentialStatuses
    },
    async verifyRepository(input) {
      return (await request(CLIENT_ROUTES.verifyRepository, bodyJson(input))) as unknown as {
        ok: boolean
        reason?: string
      }
    },
    async saveStandaloneSettings(input) {
      return (await request(CLIENT_ROUTES.settings, bodyJson(input))) as unknown as {
        settings: HindsightSettingsV1
        revision: number
        initialized: boolean
      }
    },
    async writeStandaloneCredential(kind, value) {
      return (await request(CLIENT_ROUTES.credentials, bodyJson({ kind, value }))) as unknown as {
        kind: 'llm' | 'git'
        status?: CredentialStatuses['llm']
      }
    },
    async beginOwner(input) {
      return (await request(
        CLIENT_ROUTES.ownerBegin,
        bodyJson(input),
      )) as unknown as OwnerHandleView
    },
    async getOwnerStatus(requestId) {
      return (await request(
        `${CLIENT_ROUTES.ownerStatus}?requestId=${encodeURIComponent(requestId)}`,
      )) as unknown as OwnerStatusView
    },
    async cancelOwner(requestId) {
      return (await request(
        CLIENT_ROUTES.ownerCancel,
        bodyJson({ requestId }),
      )) as unknown as OwnerStatusView
    },
    async browserUnavailable(requestId, message) {
      return (await request(
        CLIENT_ROUTES.ownerBrowserUnavailable,
        bodyJson({ requestId, ...(message === undefined ? {} : { message }) }),
      )) as unknown as OwnerStatusView
    },
    async consumeOwner(requestId, options = {}) {
      return await request(
        CLIENT_ROUTES.ownerConsume,
        bodyJson({
          requestId,
          ...(options.value === undefined ? {} : { value: options.value }),
          ...(options.operation === undefined ? {} : { operation: options.operation }),
        }),
      )
    },
    async saveSettingsWithOwner(requestId) {
      return await request(CLIENT_ROUTES.settings, bodyJson({ requestId }))
    },
    async initializeWithOwner(requestId) {
      return await request(CLIENT_ROUTES.initialize, bodyJson({ requestId }))
    },
    async writeCredentialWithOwner(input) {
      return await request(
        CLIENT_ROUTES.credentials,
        bodyJson({ requestId: input.requestId, kind: input.kind, value: input.value }),
      )
    },
    async recovery(action) {
      const path =
        action === 'backup-local'
          ? CLIENT_ROUTES.backupLocal
          : action === 'check-remote'
            ? CLIENT_ROUTES.checkRemote
            : CLIENT_ROUTES.retryRestore
      const response = await request(path, bodyJson({}))
      const result = response.result
      return (isRecord(result)
        ? result
        : { ok: response.ok === true }) as unknown as RecoveryResultView
    },
  }
}

export function draftToOwnerSettings(
  draft: SettingsDraft,
  settings: HindsightSettingsV1,
): HindsightSettingsV1 {
  return {
    ...settings,
    remote: { url: draft.repository, branch: draft.branch },
    backup: { scheduleMinutes: draft.scheduleMinutes as 5 | 15 | 60 },
  }
}
