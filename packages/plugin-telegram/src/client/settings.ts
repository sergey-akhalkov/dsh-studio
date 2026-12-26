/** Pure draft and mutation builder for the native Telegram settings page. */

export type TelegramSettingsField = 'token' | 'ownerId' | 'chatId' | 'instanceId'

export interface TelegramSettingsDraft {
  readonly token: string
  readonly ownerId: string
  readonly chatId: string
  readonly instanceId: string
}

export type TelegramSettingsOp =
  | { readonly op: 'set'; readonly path: readonly string[]; readonly value: string | number }
  | { readonly op: 'unset'; readonly path: readonly string[] }

export type TelegramSettingsErrors = Partial<Record<TelegramSettingsField, true>>

export type TelegramSettingsBuild =
  | { readonly ok: true; readonly ops: readonly TelegramSettingsOp[] }
  | { readonly ok: false; readonly errors: TelegramSettingsErrors }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Accepted profile values → editable strings; the secret token is always write-only. */
export function draftFromValues(value: unknown): TelegramSettingsDraft {
  const record = isRecord(value) ? value : {}
  return {
    token: '',
    ownerId:
      typeof record.ownerId === 'number' && Number.isSafeInteger(record.ownerId)
        ? String(record.ownerId)
        : '',
    chatId:
      typeof record.chatId === 'number' && Number.isSafeInteger(record.chatId)
        ? String(record.chatId)
        : '',
    instanceId: typeof record.instanceId === 'string' ? record.instanceId : '',
  }
}

/** Validate only the fields the page edits; the Host validates the full config. */
export function validateTelegramSettings(draft: TelegramSettingsDraft): TelegramSettingsErrors {
  const errors: TelegramSettingsErrors = {}
  const token = draft.token.trim()
  if (token !== '' && /\s/.test(token)) errors.token = true

  const owner = draft.ownerId.trim()
  const ownerNumber = Number(owner)
  if (!/^[1-9]\d*$/.test(owner) || !Number.isSafeInteger(ownerNumber) || ownerNumber <= 0) {
    errors.ownerId = true
  }

  const chat = draft.chatId.trim()
  const chatNumber = Number(chat)
  if (!/^-?\d+$/.test(chat) || !Number.isSafeInteger(chatNumber) || chatNumber === 0) {
    errors.chatId = true
  }

  const instance = draft.instanceId.trim()
  if (instance !== '' && !/^[A-Za-z0-9._-]{1,64}$/.test(instance)) {
    errors.instanceId = true
  }
  return errors
}

export function buildTelegramSettingsOps(draft: TelegramSettingsDraft): TelegramSettingsBuild {
  const errors = validateTelegramSettings(draft)
  if (Object.keys(errors).length > 0) return { ok: false, errors }
  const ops: TelegramSettingsOp[] = []
  const token = draft.token.trim()
  if (token !== '') ops.push({ op: 'set', path: ['token'], value: token })
  ops.push({ op: 'set', path: ['ownerId'], value: Number(draft.ownerId.trim()) })
  ops.push({ op: 'set', path: ['chatId'], value: Number(draft.chatId.trim()) })
  const instance = draft.instanceId.trim()
  if (instance === '') ops.push({ op: 'unset', path: ['instanceId'] })
  else ops.push({ op: 'set', path: ['instanceId'], value: instance })
  return { ok: true, ops }
}

export function sameTelegramSettingsDraft(
  left: TelegramSettingsDraft,
  right: TelegramSettingsDraft,
): boolean {
  return (
    left.token === right.token &&
    left.ownerId === right.ownerId &&
    left.chatId === right.chatId &&
    left.instanceId === right.instanceId
  )
}
