/** DSH credentials-record storage and legacy profile-token migration for OneDev. */

import { isValidTodAccessToken, ONEDEV_TOKEN_KEY } from './shared.js'

/** The record shape this plugin stores under its own DSH credentials key. */
export interface TodCredentialRecord {
  readonly kind: 'api-key' | 'grant'
  readonly key?: string
  readonly env?: Readonly<Record<string, string>>
  readonly payload?: unknown
}

/** The structural subset of the DSH credentials service used by this plugin. */
export interface TodCredentialService {
  readRecord(key: string): Promise<TodCredentialRecord | undefined>
  describeRecord?(
    key: string,
  ): Promise<{ readonly configured: boolean; readonly writable: boolean }>
  modifyRecord(
    key: string,
    mutate: (current: TodCredentialRecord | undefined) => Promise<TodCredentialRecord | undefined>,
  ): Promise<TodCredentialRecord | undefined>
}

/** The structural subset of the Host config editor used for legacy cleanup. */
export interface TodConfigEditorLike {
  edit(
    entry: unknown,
    change: (
      current: Record<string, unknown>,
      inherited: Record<string, unknown>,
    ) => Record<string, unknown>,
  ): Promise<void>
}

/** Read an optional Host service without requiring it to be mounted. */
export function optionalHostService<T>(ctx: unknown, name: string): T | undefined {
  const get = (ctx as { get?: (service: string) => unknown } | undefined)?.get
  if (typeof get !== 'function') return undefined
  try {
    return get.call(ctx, name) as T | undefined
  } catch {
    return undefined
  }
}

export function todCredentialServiceOf(ctx: unknown): TodCredentialService | undefined {
  return optionalHostService<TodCredentialService>(ctx, 'credentials')
}

/** Extract a usable access token from our api-key record; other records are not tokens. */
export function tokenOfTodCredentialRecord(
  record: TodCredentialRecord | undefined,
): string | undefined {
  if (record?.kind !== 'api-key' || typeof record.key !== 'string') return undefined
  return isValidTodAccessToken(record.key) ? record.key : undefined
}

/** Read the stored OneDev token. Absent and unusable records are distinguished; errors propagate. */
export async function readStoredTodToken(
  service: TodCredentialService,
): Promise<string | undefined> {
  const record = await service.readRecord(ONEDEV_TOKEN_KEY)
  if (record === undefined) return undefined
  const token = tokenOfTodCredentialRecord(record)
  if (token === undefined) {
    throw new Error(
      'The DSH credentials record for OneDev is unusable; replace the token in Settings.',
    )
  }
  return token
}

/** Presence and writability for UI status; never returns the token. */
export async function describeStoredTodToken(
  service: TodCredentialService,
): Promise<{ readonly configured: boolean; readonly writable: boolean }> {
  const configured = (await readStoredTodToken(service)) !== undefined
  let writable = true
  if (service.describeRecord !== undefined) {
    writable = (await service.describeRecord(ONEDEV_TOKEN_KEY)).writable
  }
  return { configured, writable }
}

/** Store a validated token as the plugin's own DSH credentials record. */
export async function storeTodToken(service: TodCredentialService, token: string): Promise<void> {
  if (!isValidTodAccessToken(token)) {
    throw new Error(
      'OneDev access token must be non-empty without whitespace or control characters',
    )
  }
  const record = await service.modifyRecord(ONEDEV_TOKEN_KEY, async () => ({
    kind: 'api-key',
    key: token,
  }))
  if (tokenOfTodCredentialRecord(record) !== token) {
    throw new Error('The DSH credentials store did not retain the OneDev access token')
  }
}

export interface LegacyTodTokenMigrationOptions {
  readonly store?: TodCredentialService
  readonly editor?: TodConfigEditorLike
  readonly entry?: unknown
  readonly legacyToken?: string
  readonly log?: (message: string) => void
  readonly cancelled?: () => boolean
}

/**
 * Move a legacy profile-config token into DSH credentials, then remove only that
 * legacy field. A token already in the credentials store wins. Failure keeps the
 * legacy value usable; no token value is ever logged.
 */
export async function migrateLegacyTodToken(
  options: LegacyTodTokenMigrationOptions,
): Promise<boolean> {
  const { store, editor, entry, legacyToken, log, cancelled } = options
  if (legacyToken === undefined || !isValidTodAccessToken(legacyToken)) return false
  if (cancelled?.() === true) return false
  if (store === undefined) {
    log?.(
      'OneDev CLI: the DSH credentials service is unavailable; the legacy profile token was left unchanged.',
    )
    return false
  }
  try {
    const record = await store.modifyRecord(ONEDEV_TOKEN_KEY, async (current) => {
      if (current === undefined) return { kind: 'api-key', key: legacyToken }
      if (tokenOfTodCredentialRecord(current) === undefined) {
        throw new Error('The existing OneDev credentials record is unusable')
      }
      return undefined
    })
    if (tokenOfTodCredentialRecord(record) === undefined) {
      throw new Error('The OneDev credentials record was not established')
    }
  } catch {
    log?.(
      'OneDev CLI: the legacy token could not be moved to the DSH credentials store; profile settings were left unchanged.',
    )
    return false
  }
  if (cancelled?.() === true) return false
  if (editor === undefined || entry === undefined) {
    log?.(
      'OneDev CLI: the token is in the DSH credentials store, but the legacy profile setting could not be removed.',
    )
    return false
  }
  let removed = false
  try {
    await editor.edit(entry, (current) => {
      if (current.accessToken !== legacyToken) return current
      const next = { ...current }
      delete next.accessToken
      removed = true
      return next
    })
  } catch {
    log?.(
      'OneDev CLI: the token is in the DSH credentials store, but the legacy profile setting could not be removed.',
    )
    return false
  }
  return removed
}
