/** Pure draft, validation, and mutation builder for the native OneDev CLI settings page. */

export type TodSettingsField = 'serverUrl' | 'accessToken' | 'trustCertsFile'

export interface TodSettingsDraft {
  readonly serverUrl: string
  readonly accessToken: string
  readonly trustCertsFile: string
}

export type TodSettingsOp =
  | { readonly op: 'set'; readonly path: readonly string[]; readonly value: string }
  | { readonly op: 'unset'; readonly path: readonly string[] }

export type TodSettingsErrors = Partial<Record<TodSettingsField, true>>

export type TodSettingsBuild =
  | { readonly ok: true; readonly ops: readonly TodSettingsOp[] }
  | { readonly ok: false; readonly errors: TodSettingsErrors }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Accepted profile values → editable strings; the secret token is always write-only. */
export function draftFromValues(value: unknown): TodSettingsDraft {
  const record = isRecord(value) ? value : {}
  return {
    serverUrl: typeof record.serverUrl === 'string' ? record.serverUrl : '',
    accessToken: '',
    trustCertsFile: typeof record.trustCertsFile === 'string' ? record.trustCertsFile : '',
  }
}

/** Whether a string is an http(s) origin without credentials, path, query, or fragment. */
export function validServerOrigin(value: string): boolean {
  try {
    const url = new URL(value)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
    if (url.username !== '' || url.password !== '') return false
    return (url.pathname === '' || url.pathname === '/') && url.search === '' && url.hash === ''
  } catch {
    return false
  }
}

/** Validate only the fields the page edits; the Host validates the full config. */
export function validateTodSettings(draft: TodSettingsDraft): TodSettingsErrors {
  const errors: TodSettingsErrors = {}
  const serverUrl = draft.serverUrl.trim()
  if (serverUrl !== '' && !validServerOrigin(serverUrl)) errors.serverUrl = true
  if (draft.accessToken !== '' && /[\s\0]/u.test(draft.accessToken)) errors.accessToken = true
  const trustCertsFile = draft.trustCertsFile.trim()
  if (trustCertsFile !== '' && /[\0\r\n]/u.test(trustCertsFile)) errors.trustCertsFile = true
  return errors
}

/**
 * Build set/unset operations for the changed authentication fields. A blank
 * token draft leaves the saved token untouched; blank URL/path fields unset
 * their override. Other row configuration is never named.
 */
export function buildTodSettingsOps(
  draft: TodSettingsDraft,
  initial: TodSettingsDraft = draftFromValues({}),
): TodSettingsBuild {
  const errors = validateTodSettings(draft)
  if (Object.keys(errors).length > 0) return { ok: false, errors }
  const ops: TodSettingsOp[] = []
  const serverUrl = draft.serverUrl.trim()
  if (serverUrl !== initial.serverUrl.trim()) {
    if (serverUrl === '') ops.push({ op: 'unset', path: ['serverUrl'] })
    else ops.push({ op: 'set', path: ['serverUrl'], value: serverUrl })
  }
  if (draft.accessToken !== '') {
    ops.push({ op: 'set', path: ['accessToken'], value: draft.accessToken })
  }
  const trustCertsFile = draft.trustCertsFile.trim()
  if (trustCertsFile !== initial.trustCertsFile.trim()) {
    if (trustCertsFile === '') ops.push({ op: 'unset', path: ['trustCertsFile'] })
    else ops.push({ op: 'set', path: ['trustCertsFile'], value: trustCertsFile })
  }
  return { ok: true, ops }
}

export function sameTodSettingsDraft(left: TodSettingsDraft, right: TodSettingsDraft): boolean {
  return (
    left.serverUrl.trim() === right.serverUrl.trim() &&
    left.accessToken === right.accessToken &&
    left.trustCertsFile.trim() === right.trustCertsFile.trim()
  )
}
