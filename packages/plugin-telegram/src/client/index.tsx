/** Native Plugins-page settings for the Telegram bridge and LAN mesh. */
import { type ReactNode, useEffect, useId, useRef, useState } from 'react'
import {
  buildTelegramSettingsOps,
  draftFromValues,
  sameTelegramSettingsDraft,
  type TelegramSettingsDraft,
  type TelegramSettingsErrors,
  type TelegramSettingsField,
  type TelegramSettingsOp,
} from './settings.js'

export const inject = ['slots', 'locale']

export const NS = 'dsh-studio-telegram-settings'

/** Both the setup bundle and a standalone plugin bundle declare this row id. */
export const ROW_CONFIG_KEYS = [
  '@dsh-studio/setup#dsh-studio-telegram',
  '@dsh-studio/plugin-telegram#dsh-studio-telegram',
] as const

export const EN: Readonly<Record<string, string>> = {
  summary:
    'Bot token, owner ID, chat ID, and optional instance ID for the Telegram bridge and LAN mesh.',
  intro:
    'These are the Telegram settings for automatic LAN mesh. Leave the token empty on a PC that should only be discovered and added from another Hub.',
  addPcHint:
    'To add another PC, enable this plugin there without a bot token. The configured Hub will offer that PC in the Telegram chat for approval.',
  token: 'Bot token',
  tokenHint:
    'From @BotFather. The token is write-only here: leave it blank to keep the existing token, or enter a new one to replace it.',
  tokenPlaceholder: 'Leave blank to keep the current token',
  owner: 'Owner ID',
  ownerHint: 'Numeric Telegram user id of the only human member of the private group.',
  chat: 'Chat ID',
  chatHint: 'Numeric id of the private forum group (negative for a supergroup).',
  instance: 'Instance ID',
  instanceHint:
    'Optional node name: letters, digits, ".", "_" or "-". Leave blank to use the computer name.',
  instancePlaceholder: 'Defaults to the computer name',
  save: 'Save',
  saving: 'Saving…',
  discard: 'Discard',
  saved: 'Saved. The Telegram plugin restarted with the new settings.',
  saveFailed: 'The Host refused the change. Check the values and that the profile is writable.',
  unavailable: 'The configuration form is not available. Reload the page and try again.',
  loading: 'Loading settings…',
  readOnly: 'The profile is read-only; these settings cannot be changed here.',
  restartNote: 'Saving restarts the Telegram plugin so the new configuration takes effect.',
  'error.token': 'A bot token cannot contain spaces or line breaks.',
  'error.ownerId': 'Owner ID must be a positive integer.',
  'error.chatId': 'Chat ID must be a non-zero integer (negative for a supergroup).',
  'error.instanceId': 'Instance ID must be 1–64 letters, digits, ".", "_" or "-".',
}

export const RU: Readonly<Record<string, string>> = {
  summary: 'Токен бота, Owner ID, Chat ID и необязательный Instance ID для Telegram и LAN mesh.',
  intro:
    'Это настройки Telegram для автоматического LAN mesh. Оставьте токен пустым на ПК, который должен только найтись в LAN и быть добавленным с другого Hub.',
  addPcHint:
    'Чтобы добавить другой ПК, включите там плагин без токена. Настроенный Hub предложит этот ПК в Telegram-чате для подтверждения.',
  token: 'Токен бота',
  tokenHint:
    'Из @BotFather. Токен доступен только для записи: оставьте поле пустым, чтобы сохранить текущий токен, или введите новый, чтобы заменить его.',
  tokenPlaceholder: 'Оставьте пустым, чтобы сохранить текущий токен',
  owner: 'Owner ID',
  ownerHint: 'Числовой Telegram ID владельца — единственного человека в приватной группе.',
  chat: 'Chat ID',
  chatHint: 'Числовой ID приватной forum-группы (отрицательный для супергруппы).',
  instance: 'Instance ID',
  instanceHint:
    'Необязательное имя узла: буквы, цифры, ".", "_" или "-". Пусто — используется имя компьютера.',
  instancePlaceholder: 'По умолчанию имя компьютера',
  save: 'Сохранить',
  saving: 'Сохранение…',
  discard: 'Сбросить',
  saved: 'Сохранено. Telegram-плагин перезапущен с новыми настройками.',
  saveFailed: 'Host отклонил изменение. Проверьте значения и доступность профиля для записи.',
  unavailable: 'Форма настроек недоступна. Обновите страницу и попробуйте снова.',
  loading: 'Загрузка настроек…',
  readOnly: 'Профиль доступен только для чтения; изменить настройки здесь нельзя.',
  restartNote: 'После сохранения Telegram-плагин перезапустится, чтобы применить настройки.',
  'error.token': 'Токен бота не может содержать пробелы или переносы строк.',
  'error.ownerId': 'Owner ID должен быть положительным целым числом.',
  'error.chatId': 'Chat ID должен быть ненулевым целым числом (отрицательным для супергруппы).',
  'error.instanceId': 'Instance ID — от 1 до 64 букв, цифр, ".", "_" или "-".',
}

const CSS = `
.dsh-telegram-settings { display: flex; flex-direction: column; gap: 18px; max-width: 720px; color: var(--dsw-alias-label-primary); font-size: 13px; }
.dsh-telegram-settings__intro { margin: 0; color: var(--dsw-alias-label-secondary); line-height: 1.5; }
.dsh-telegram-settings__field { display: flex; flex-direction: column; gap: 6px; }
.dsh-telegram-settings__label { color: var(--dsw-alias-label-primary); font-weight: 600; }
.dsh-telegram-settings__hint { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.45; }
.dsh-telegram-settings__input { box-sizing: border-box; width: 100%; min-height: 36px; padding: 7px 10px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font: inherit; outline: none; }
.dsh-telegram-settings__input:focus { border-color: var(--dsw-alias-brand-primary); box-shadow: 0 0 0 1px var(--dsw-alias-brand-primary); }
.dsh-telegram-settings__input[aria-invalid="true"] { border-color: var(--dsw-alias-state-error-primary); }
.dsh-telegram-settings__input:disabled { opacity: .6; cursor: not-allowed; }
.dsh-telegram-settings__error { margin: 0; color: var(--dsw-alias-state-error-primary); font-size: 12px; }
.dsh-telegram-settings__note { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; }
.dsh-telegram-settings__ok { margin: 0; color: var(--dsw-alias-state-success-primary); font-size: 12px; }
.dsh-telegram-settings__actions { display: flex; align-items: center; gap: 8px; padding-top: 2px; }
.dsh-telegram-settings__button { min-height: 32px; padding: 6px 14px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font: inherit; cursor: pointer; }
.dsh-telegram-settings__button:disabled { opacity: .5; cursor: not-allowed; }
.dsh-telegram-settings__button--primary { border-color: transparent; background: var(--dsw-alias-label-primary); color: var(--dsw-alias-bg-base); }
.dsh-telegram-settings__button:hover:not(:disabled) { filter: brightness(1.08); }
`

type Translate = (key: string, params?: Readonly<Record<string, unknown>>) => string

interface FormSnapshot {
  readonly status?: 'loading' | 'ready' | 'unavailable'
  readonly value?: unknown
  readonly revision?: number
  readonly writable?: boolean
}

interface ConfigPageForm {
  readonly state?: FormSnapshot
  readonly mutate?: (
    ops: readonly TelegramSettingsOp[],
    expectedRevision?: number,
  ) => Promise<boolean>
}

export interface TelegramSettingsProps {
  readonly view?: 'summary' | 'page'
  readonly form?: ConfigPageForm
  readonly t?: Translate
}

const fallbackTranslate: Translate = (key) => EN[key] ?? key

function FieldError({
  field,
  errors,
  t,
}: {
  readonly field: TelegramSettingsField
  readonly errors: TelegramSettingsErrors
  readonly t: Translate
}): ReactNode {
  if (errors[field] !== true) return null
  return (
    <p className="dsh-telegram-settings__error" role="alert">
      {t(`error.${field}`)}
    </p>
  )
}

/** Settings page registered in the Plugins bundle component's Configure page. */
export function TelegramSettingsPage(props: TelegramSettingsProps): ReactNode {
  const t = props.t ?? fallbackTranslate
  const form = props.form
  const state = form?.state
  const stableRevision = state?.revision
  const stableStatus = state?.status
  const [draft, setDraft] = useState<TelegramSettingsDraft>(() => draftFromValues(state?.value))
  const [errors, setErrors] = useState<TelegramSettingsErrors>({})
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [failed, setFailed] = useState(false)
  const lastRevision = useRef<number | undefined | symbol>(Symbol('initial'))
  const id = useId()

  useEffect(() => {
    if (lastRevision.current === stableRevision) return
    lastRevision.current = stableRevision
    setDraft(draftFromValues(state?.value))
    setErrors({})
  }, [stableRevision, stableStatus])

  if (props.view === 'summary') return t('summary')
  if (form === undefined || state === undefined || form.mutate === undefined) {
    return (
      <div className="dsh-telegram-settings">
        <style>{CSS}</style>
        <p className="dsh-telegram-settings__note" role="status">
          {t('unavailable')}
        </p>
      </div>
    )
  }
  if (stableStatus === 'loading') {
    return (
      <div className="dsh-telegram-settings">
        <style>{CSS}</style>
        <p className="dsh-telegram-settings__note" role="status">
          {t('loading')}
        </p>
      </div>
    )
  }
  if (stableStatus === 'unavailable') {
    return (
      <div className="dsh-telegram-settings">
        <style>{CSS}</style>
        <p className="dsh-telegram-settings__note" role="status">
          {t('unavailable')}
        </p>
      </div>
    )
  }

  const writable = state.writable !== false
  const initialDraft = draftFromValues(state.value)
  const dirty = !sameTelegramSettingsDraft(draft, initialDraft)
  const disabled = saving || !writable
  const updateDraft = (field: TelegramSettingsField, value: string): void => {
    setDraft((current) => ({ ...current, [field]: value }))
    setErrors((current) => {
      if (current[field] === undefined) return current
      const next = { ...current }
      delete next[field]
      return next
    })
    setSaved(false)
    setFailed(false)
  }
  const discard = (): void => {
    setDraft(initialDraft)
    setErrors({})
    setSaved(false)
    setFailed(false)
  }
  const save = async (): Promise<void> => {
    const built = buildTelegramSettingsOps(draft)
    if (!built.ok) {
      setErrors(built.errors)
      setSaved(false)
      setFailed(false)
      return
    }
    setErrors({})
    setSaving(true)
    setSaved(false)
    setFailed(false)
    try {
      const accepted = await form.mutate?.(built.ops, state.revision)
      if (accepted === true) setSaved(true)
      else setFailed(true)
    } catch {
      setFailed(true)
    } finally {
      setSaving(false)
    }
  }

  const fieldId = (field: TelegramSettingsField): string => `${id}-${field}`
  const errorField = (field: TelegramSettingsField): boolean => errors[field] === true
  return (
    <div className="dsh-telegram-settings">
      <style>{CSS}</style>
      <p className="dsh-telegram-settings__intro">{t('intro')}</p>
      <p className="dsh-telegram-settings__hint">{t('addPcHint')}</p>
      <div className="dsh-telegram-settings__field">
        <label className="dsh-telegram-settings__label" htmlFor={fieldId('token')}>
          {t('token')}
        </label>
        <input
          id={fieldId('token')}
          className="dsh-telegram-settings__input"
          type="password"
          autoComplete="new-password"
          spellCheck={false}
          value={draft.token}
          placeholder={t('tokenPlaceholder')}
          disabled={disabled}
          aria-invalid={errorField('token')}
          aria-describedby={`${fieldId('token')}-hint`}
          onChange={(event) => updateDraft('token', event.target.value)}
        />
        <p id={`${fieldId('token')}-hint`} className="dsh-telegram-settings__hint">
          {t('tokenHint')}
        </p>
        <FieldError field="token" errors={errors} t={t} />
      </div>
      <div className="dsh-telegram-settings__field">
        <label className="dsh-telegram-settings__label" htmlFor={fieldId('ownerId')}>
          {t('owner')}
        </label>
        <input
          id={fieldId('ownerId')}
          className="dsh-telegram-settings__input"
          type="text"
          inputMode="numeric"
          spellCheck={false}
          value={draft.ownerId}
          disabled={disabled}
          aria-invalid={errorField('ownerId')}
          aria-describedby={`${fieldId('ownerId')}-hint`}
          onChange={(event) => updateDraft('ownerId', event.target.value)}
        />
        <p id={`${fieldId('ownerId')}-hint`} className="dsh-telegram-settings__hint">
          {t('ownerHint')}
        </p>
        <FieldError field="ownerId" errors={errors} t={t} />
      </div>
      <div className="dsh-telegram-settings__field">
        <label className="dsh-telegram-settings__label" htmlFor={fieldId('chatId')}>
          {t('chat')}
        </label>
        <input
          id={fieldId('chatId')}
          className="dsh-telegram-settings__input"
          type="text"
          inputMode="numeric"
          spellCheck={false}
          value={draft.chatId}
          disabled={disabled}
          aria-invalid={errorField('chatId')}
          aria-describedby={`${fieldId('chatId')}-hint`}
          onChange={(event) => updateDraft('chatId', event.target.value)}
        />
        <p id={`${fieldId('chatId')}-hint`} className="dsh-telegram-settings__hint">
          {t('chatHint')}
        </p>
        <FieldError field="chatId" errors={errors} t={t} />
      </div>
      <div className="dsh-telegram-settings__field">
        <label className="dsh-telegram-settings__label" htmlFor={fieldId('instanceId')}>
          {t('instance')}
        </label>
        <input
          id={fieldId('instanceId')}
          className="dsh-telegram-settings__input"
          type="text"
          autoComplete="off"
          spellCheck={false}
          maxLength={64}
          value={draft.instanceId}
          placeholder={t('instancePlaceholder')}
          disabled={disabled}
          aria-invalid={errorField('instanceId')}
          aria-describedby={`${fieldId('instanceId')}-hint`}
          onChange={(event) => updateDraft('instanceId', event.target.value)}
        />
        <p id={`${fieldId('instanceId')}-hint`} className="dsh-telegram-settings__hint">
          {t('instanceHint')}
        </p>
        <FieldError field="instanceId" errors={errors} t={t} />
      </div>
      <p className="dsh-telegram-settings__note">{t('restartNote')}</p>
      {!writable ? (
        <p className="dsh-telegram-settings__note" role="status">
          {t('readOnly')}
        </p>
      ) : null}
      {saved ? (
        <p className="dsh-telegram-settings__ok" role="status">
          {t('saved')}
        </p>
      ) : null}
      {failed ? (
        <p className="dsh-telegram-settings__error" role="alert">
          {t('saveFailed')}
        </p>
      ) : null}
      <div className="dsh-telegram-settings__actions">
        <button
          type="button"
          className="dsh-telegram-settings__button dsh-telegram-settings__button--primary"
          disabled={disabled || !dirty}
          onClick={() => {
            void save()
          }}
        >
          {saving ? t('saving') : t('save')}
        </button>
        <button
          type="button"
          className="dsh-telegram-settings__button"
          disabled={disabled || !dirty}
          onClick={discard}
        >
          {t('discard')}
        </button>
      </div>
    </div>
  )
}

interface SlotsFace {
  inject(key: string, callback: () => () => void): () => void
  register(
    options: { readonly name: string; readonly key: string; readonly locale?: string },
    component: (props: TelegramSettingsProps) => ReactNode,
  ): () => void
}

interface LocaleFace {
  register(namespace: string, locale: string, dictionary: Record<string, string>): () => void
}

interface ClientContext {
  get(name: string): unknown
  effect(callback: () => () => void): () => void
}

/** Register the page for the setup bundle row and the standalone plugin bundle row. */
export function apply(ctx: ClientContext): void {
  const slots = ctx.get('slots') as SlotsFace | undefined
  const locale = ctx.get('locale') as LocaleFace | undefined
  if (slots === undefined || locale === undefined) return
  ctx.effect(() => locale.register(NS, 'en', EN as Record<string, string>))
  ctx.effect(() => locale.register(NS, 'ru', RU as Record<string, string>))
  ctx.effect(() =>
    slots.inject('plugins.row.config', () => {
      const disposers = ROW_CONFIG_KEYS.map((key) =>
        slots.register({ name: 'plugins.row.config', key, locale: NS }, (props) =>
          TelegramSettingsPage(props),
        ),
      )
      return () => {
        for (const dispose of disposers) dispose()
      }
    }),
  )
}
