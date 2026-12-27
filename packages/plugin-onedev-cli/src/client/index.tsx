/** Native Plugins-page settings for the OneDev CLI connection. */
import { type ReactNode, useEffect, useId, useRef, useState } from 'react'
import { ONEDEV_TOKEN_PATH } from '../host/shared.js'
import {
  buildTodSettingsOps,
  draftFromValues,
  sameTodSettingsDraft,
  type TodSettingsDraft,
  type TodSettingsErrors,
  type TodSettingsField,
  type TodSettingsOp,
} from './settings.js'

export const inject = ['slots', 'locale']

export const NS = 'dsh-studio-onedev-cli-settings'

/** Both the setup bundle and a standalone plugin bundle declare this row id. */
export const ROW_CONFIG_KEYS = [
  '@dsh-studio/setup#dsh-studio-onedev-cli',
  '@dsh-studio/plugin-onedev-cli#dsh-studio-onedev-cli',
] as const

export const EN: Readonly<Record<string, string>> = {
  summary: 'OneDev server URL, personal access token, and optional trust-certs file path.',
  intro:
    'Connection settings for OneDev CLI tools. Saved values apply to subsequent tod calls without restarting the plugin.',
  precedence:
    'Blank fields fall back to the tod config file at ~/.config/tod/config. Saved fields override it; ambient ONEDEV_* variables are still ignored.',
  server: 'OneDev server URL',
  serverHint:
    'An http:// or https:// origin, for example https://onedev.example.com. Leave blank to use the tod config file.',
  serverPlaceholder: 'https://onedev.example.com',
  token: 'Personal access token',
  tokenHint:
    'Write-only: leave blank to keep the current token, or enter a new one to replace it. It is stored in the DSH credentials store.',
  tokenPlaceholder: 'Leave blank to keep the current token',
  tokenStatusLoading: 'Checking the DSH credentials store…',
  tokenStored: 'A token is stored in the DSH credentials store.',
  tokenMissing: 'No token is stored in the DSH credentials store yet.',
  tokenStatusUnavailable: 'Token storage status is unavailable.',
  trustCerts: 'Trust certificates file',
  trustCertsHint:
    'Optional path on the Host to a PEM file for a private CA or self-signed server certificate. Leave blank to use the tod config file.',
  trustCertsPlaceholder: 'Optional PEM certificate file path',
  save: 'Save',
  saving: 'Saving…',
  discard: 'Discard',
  saved: 'Saved. Subsequent OneDev CLI calls use the new settings.',
  saveFailed:
    'The Host refused the change or the settings changed elsewhere. Review the values and try again.',
  tokenSaveFailed:
    'The server settings were saved if changed, but the DSH credentials store did not save the token. Try Save again.',
  unavailable: 'The configuration form is not available. Reload the page and try again.',
  loading: 'Loading settings…',
  readOnly: 'The profile is read-only; these settings cannot be changed here.',
  note: 'Saving applies the new settings to later OneDev CLI calls. The token is stored in the DSH credentials store; server URL and trust-certs path stay in profile settings. An invalid saved token must be replaced here; terminal configuration updates only the fallback file.',
  'error.serverUrl': 'Enter an http(s) origin without credentials, a path, query, or fragment.',
  'error.accessToken': 'A token cannot contain spaces, line breaks, or control characters.',
  'error.trustCertsFile': 'The trust-certs path cannot contain line breaks or NUL characters.',
}

export const RU: Readonly<Record<string, string>> = {
  summary:
    'URL сервера OneDev, персональный токен доступа и необязательный путь к trust-certs файлу.',
  intro:
    'Настройки подключения для инструментов OneDev CLI. Сохранённые значения применяются к следующим вызовам tod без перезапуска плагина.',
  precedence:
    'Пустые поля используют fallback из файла ~/.config/tod/config. Сохранённые поля перекрывают его; переменные ONEDEV_* из окружения по-прежнему игнорируются.',
  server: 'URL сервера OneDev',
  serverHint:
    'Origin с http:// или https://, например https://onedev.example.com. Оставьте пустым, чтобы использовать файл конфигурации tod.',
  serverPlaceholder: 'https://onedev.example.com',
  token: 'Персональный токен доступа',
  tokenHint:
    'Только для записи: оставьте пустым, чтобы сохранить текущий токен, или введите новый, чтобы заменить его. Хранится в хранилище учётных данных DSH.',
  tokenPlaceholder: 'Оставьте пустым, чтобы сохранить текущий токен',
  tokenStatusLoading: 'Проверка хранилища учётных данных DSH…',
  tokenStored: 'Токен сохранён в хранилище учётных данных DSH.',
  tokenMissing: 'В хранилище учётных данных DSH токена пока нет.',
  tokenStatusUnavailable: 'Статус хранилища токена недоступен.',
  trustCerts: 'Файл доверенных сертификатов',
  trustCertsHint:
    'Необязательный путь на Host к PEM-файлу для приватного CA или самоподписанного сертификата сервера. Оставьте пустым, чтобы использовать файл конфигурации tod.',
  trustCertsPlaceholder: 'Необязательный путь к PEM-файлу',
  save: 'Сохранить',
  saving: 'Сохранение…',
  discard: 'Сбросить',
  saved: 'Сохранено. Следующие вызовы OneDev CLI используют новые настройки.',
  saveFailed:
    'Host отклонил изменение или настройки изменились в другом месте. Проверьте значения и попробуйте снова.',
  tokenSaveFailed:
    'Настройки сервера сохранены (если менялись), но хранилище учётных данных DSH не сохранило токен. Нажмите «Сохранить» ещё раз.',
  unavailable: 'Форма настроек недоступна. Обновите страницу и попробуйте снова.',
  loading: 'Загрузка настроек…',
  readOnly: 'Профиль доступен только для чтения; изменить настройки здесь нельзя.',
  note: 'Сохранение применяет настройки к последующим вызовам OneDev CLI. Токен хранится в хранилище учётных данных DSH; URL сервера и путь trust-certs остаются в настройках профиля. Неверный сохранённый токен нужно заменить здесь; настройка в терминале обновляет только fallback-файл.',
  'error.serverUrl': 'Укажите origin http(s) без учётных данных, пути, query и fragment.',
  'error.accessToken': 'Токен не может содержать пробелы, переносы строк или управляющие символы.',
  'error.trustCertsFile': 'Путь к trust-certs не может содержать переносы строк или NUL-символы.',
}

const CSS = `
.dsh-onedev-settings { display: flex; flex-direction: column; gap: 18px; max-width: 720px; color: var(--dsw-alias-label-primary); font-size: 13px; }
.dsh-onedev-settings__intro { margin: 0; color: var(--dsw-alias-label-secondary); line-height: 1.5; }
.dsh-onedev-settings__field { display: flex; flex-direction: column; gap: 6px; }
.dsh-onedev-settings__label { color: var(--dsw-alias-label-primary); font-weight: 600; }
.dsh-onedev-settings__hint { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.45; }
.dsh-onedev-settings__input { box-sizing: border-box; width: 100%; min-height: 36px; padding: 7px 10px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font: inherit; outline: none; }
.dsh-onedev-settings__input:focus { border-color: var(--dsw-alias-brand-primary); box-shadow: 0 0 0 1px var(--dsw-alias-brand-primary); }
.dsh-onedev-settings__input[aria-invalid="true"] { border-color: var(--dsw-alias-state-error-primary); }
.dsh-onedev-settings__input:disabled { opacity: .6; cursor: not-allowed; }
.dsh-onedev-settings__error { margin: 0; color: var(--dsw-alias-state-error-primary); font-size: 12px; }
.dsh-onedev-settings__note { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; }
.dsh-onedev-settings__ok { margin: 0; color: var(--dsw-alias-state-success-primary); font-size: 12px; }
.dsh-onedev-settings__actions { display: flex; align-items: center; gap: 8px; padding-top: 2px; }
.dsh-onedev-settings__button { min-height: 32px; padding: 6px 14px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font: inherit; cursor: pointer; }
.dsh-onedev-settings__button:disabled { opacity: .5; cursor: not-allowed; }
.dsh-onedev-settings__button--primary { border-color: transparent; background: var(--dsw-alias-label-primary); color: var(--dsw-alias-bg-base); }
.dsh-onedev-settings__button:hover:not(:disabled) { filter: brightness(1.08); }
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
  readonly mutate?: (ops: readonly TodSettingsOp[], expectedRevision?: number) => Promise<boolean>
}

export interface TodSettingsProps {
  readonly view?: 'summary' | 'page'
  readonly form?: ConfigPageForm
  readonly t?: Translate
}

interface SettingsFormState {
  readonly draft: TodSettingsDraft
  readonly base: TodSettingsDraft
  readonly revision?: number
}

type TokenStatus = 'loading' | 'configured' | 'missing' | 'unavailable'

const fallbackTranslate: Translate = (key) => EN[key] ?? key

function FieldError({
  field,
  errors,
  t,
}: {
  readonly field: TodSettingsField
  readonly errors: TodSettingsErrors
  readonly t: Translate
}): ReactNode {
  if (errors[field] !== true) return null
  return (
    <p className="dsh-onedev-settings__error" role="alert">
      {t(`error.${field}`)}
    </p>
  )
}

/** Settings page registered in the Plugins bundle component's Configure page. */
export function TodSettingsPage(props: TodSettingsProps): ReactNode {
  const t = props.t ?? fallbackTranslate
  const form = props.form
  const state = form?.state
  const stableRevision = state?.revision
  const stableStatus = state?.status
  const [formState, setFormState] = useState<SettingsFormState>(() => {
    const initial = draftFromValues(state?.value)
    return {
      draft: initial,
      base: initial,
      ...(state?.revision === undefined ? {} : { revision: state.revision }),
    }
  })
  const [errors, setErrors] = useState<TodSettingsErrors>({})
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [failed, setFailed] = useState(false)
  const [tokenFailed, setTokenFailed] = useState(false)
  const [tokenStatus, setTokenStatus] = useState<TokenStatus>('loading')
  const id = useId()
  const latestRevision = useRef<number | undefined>(stableRevision)
  latestRevision.current = stableRevision

  useEffect(() => {
    setFormState((previous) => {
      if (stableRevision === previous.revision) return previous
      const nextBase = draftFromValues(state?.value)
      if (sameTodSettingsDraft(previous.draft, previous.base)) {
        return {
          draft: nextBase,
          base: nextBase,
          ...(stableRevision === undefined ? {} : { revision: stableRevision }),
        }
      }
      // Keep the dirty draft and its old revision so a save cannot overwrite
      // a newer value silently; Discard reloads the current projection.
      return { ...previous, base: nextBase }
    })
  }, [stableRevision, stableStatus])

  useEffect(() => {
    let active = true
    fetch(ONEDEV_TOKEN_PATH, {
      headers: { accept: 'application/json' },
      credentials: 'same-origin',
    })
      .then(async (response) => {
        if (!response.ok) throw new Error('token status unavailable')
        const body = (await response.json()) as { configured?: unknown; writable?: unknown }
        if (!active) return
        setTokenStatus(
          body.configured === true
            ? 'configured'
            : body.writable === false
              ? 'unavailable'
              : 'missing',
        )
      })
      .catch(() => {
        if (active) setTokenStatus('unavailable')
      })
    return () => {
      active = false
    }
  }, [])

  if (props.view === 'summary') return t('summary')
  if (form === undefined || state === undefined || form.mutate === undefined) {
    return (
      <div className="dsh-onedev-settings">
        <style>{CSS}</style>
        <p className="dsh-onedev-settings__note" role="status">
          {t('unavailable')}
        </p>
      </div>
    )
  }
  if (stableStatus === 'loading') {
    return (
      <div className="dsh-onedev-settings">
        <style>{CSS}</style>
        <p className="dsh-onedev-settings__note" role="status">
          {t('loading')}
        </p>
      </div>
    )
  }
  if (stableStatus === 'unavailable') {
    return (
      <div className="dsh-onedev-settings">
        <style>{CSS}</style>
        <p className="dsh-onedev-settings__note" role="status">
          {t('unavailable')}
        </p>
      </div>
    )
  }

  const writable = state.writable !== false
  const dirty = !sameTodSettingsDraft(formState.draft, formState.base)
  const built = buildTodSettingsOps(formState.draft, formState.base)
  const shownErrors: TodSettingsErrors = built.ok ? errors : built.errors
  const disabled = saving || !writable
  const updateDraft = (field: TodSettingsField, value: string): void => {
    setFormState((previous) => ({ ...previous, draft: { ...previous.draft, [field]: value } }))
    setErrors((current) => {
      if (current[field] === undefined) return current
      const next = { ...current }
      delete next[field]
      return next
    })
    setSaved(false)
    setFailed(false)
    setTokenFailed(false)
  }
  const discard = (): void => {
    const base = draftFromValues(state.value)
    setFormState({
      draft: base,
      base,
      ...(stableRevision === undefined ? {} : { revision: stableRevision }),
    })
    setErrors({})
    setSaved(false)
    setFailed(false)
    setTokenFailed(false)
  }
  const save = async (): Promise<void> => {
    const tokenDraft = formState.draft.accessToken
    if (!built.ok || (built.ops.length === 0 && tokenDraft === '')) return
    setErrors({})
    setSaving(true)
    setSaved(false)
    setFailed(false)
    setTokenFailed(false)
    let tokenPhase = false
    try {
      if (built.ops.length > 0) {
        const accepted = await form.mutate?.(built.ops, formState.revision)
        if (accepted !== true) {
          setFailed(true)
          return
        }
        setFormState((previous) => {
          const base: TodSettingsDraft = { ...previous.draft, accessToken: '' }
          const revision = latestRevision.current ?? previous.revision
          return {
            ...previous,
            base,
            ...(revision === undefined ? {} : { revision }),
          }
        })
      }
      if (tokenDraft !== '') {
        tokenPhase = true
        const response = await fetch(ONEDEV_TOKEN_PATH, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ token: tokenDraft }),
        })
        if (!response.ok) {
          setFailed(true)
          setTokenFailed(true)
          return
        }
        setTokenStatus('configured')
        setFormState((previous) => {
          const committed: TodSettingsDraft = { ...previous.draft, accessToken: '' }
          const revision = latestRevision.current ?? previous.revision
          return {
            draft: committed,
            base: committed,
            ...(revision === undefined ? {} : { revision }),
          }
        })
      }
      setSaved(true)
    } catch {
      setFailed(true)
      setTokenFailed(tokenPhase)
    } finally {
      setSaving(false)
    }
  }

  const fieldId = (field: TodSettingsField): string => `${id}-${field}`
  const errorField = (field: TodSettingsField): boolean => shownErrors[field] === true
  return (
    <div className="dsh-onedev-settings">
      <style>{CSS}</style>
      <p className="dsh-onedev-settings__intro">{t('intro')}</p>
      <p className="dsh-onedev-settings__hint">{t('precedence')}</p>
      <div className="dsh-onedev-settings__field">
        <label className="dsh-onedev-settings__label" htmlFor={fieldId('serverUrl')}>
          {t('server')}
        </label>
        <input
          id={fieldId('serverUrl')}
          className="dsh-onedev-settings__input"
          type="url"
          autoComplete="off"
          spellCheck={false}
          value={formState.draft.serverUrl}
          placeholder={t('serverPlaceholder')}
          disabled={disabled}
          aria-invalid={errorField('serverUrl')}
          aria-describedby={`${fieldId('serverUrl')}-hint`}
          onChange={(event) => updateDraft('serverUrl', event.target.value)}
        />
        <p id={`${fieldId('serverUrl')}-hint`} className="dsh-onedev-settings__hint">
          {t('serverHint')}
        </p>
        <FieldError field="serverUrl" errors={shownErrors} t={t} />
      </div>
      <div className="dsh-onedev-settings__field">
        <label className="dsh-onedev-settings__label" htmlFor={fieldId('accessToken')}>
          {t('token')}
        </label>
        <input
          id={fieldId('accessToken')}
          className="dsh-onedev-settings__input"
          type="password"
          autoComplete="new-password"
          spellCheck={false}
          value={formState.draft.accessToken}
          placeholder={t('tokenPlaceholder')}
          disabled={disabled}
          aria-invalid={errorField('accessToken')}
          aria-describedby={`${fieldId('accessToken')}-hint`}
          onChange={(event) => updateDraft('accessToken', event.target.value)}
        />
        <p id={`${fieldId('accessToken')}-hint`} className="dsh-onedev-settings__hint">
          {t('tokenHint')}
        </p>
        <p className="dsh-onedev-settings__note" role="status">
          {tokenStatus === 'loading'
            ? t('tokenStatusLoading')
            : tokenStatus === 'configured'
              ? t('tokenStored')
              : tokenStatus === 'missing'
                ? t('tokenMissing')
                : t('tokenStatusUnavailable')}
        </p>
        <FieldError field="accessToken" errors={shownErrors} t={t} />
      </div>
      <div className="dsh-onedev-settings__field">
        <label className="dsh-onedev-settings__label" htmlFor={fieldId('trustCertsFile')}>
          {t('trustCerts')}
        </label>
        <input
          id={fieldId('trustCertsFile')}
          className="dsh-onedev-settings__input"
          type="text"
          autoComplete="off"
          spellCheck={false}
          value={formState.draft.trustCertsFile}
          placeholder={t('trustCertsPlaceholder')}
          disabled={disabled}
          aria-invalid={errorField('trustCertsFile')}
          aria-describedby={`${fieldId('trustCertsFile')}-hint`}
          onChange={(event) => updateDraft('trustCertsFile', event.target.value)}
        />
        <p id={`${fieldId('trustCertsFile')}-hint`} className="dsh-onedev-settings__hint">
          {t('trustCertsHint')}
        </p>
        <FieldError field="trustCertsFile" errors={shownErrors} t={t} />
      </div>
      <p className="dsh-onedev-settings__note">{t('note')}</p>
      {!writable ? (
        <p className="dsh-onedev-settings__note" role="status">
          {t('readOnly')}
        </p>
      ) : null}
      {saved ? (
        <p className="dsh-onedev-settings__ok" role="status">
          {t('saved')}
        </p>
      ) : null}
      {failed ? (
        <p className="dsh-onedev-settings__error" role="alert">
          {tokenFailed ? t('tokenSaveFailed') : t('saveFailed')}
        </p>
      ) : null}
      <div className="dsh-onedev-settings__actions">
        <button
          type="button"
          className="dsh-onedev-settings__button dsh-onedev-settings__button--primary"
          disabled={disabled || !dirty || !built.ok}
          onClick={() => {
            void save()
          }}
        >
          {saving ? t('saving') : t('save')}
        </button>
        <button
          type="button"
          className="dsh-onedev-settings__button"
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
    component: (props: TodSettingsProps) => ReactNode,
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
          TodSettingsPage(props),
        ),
      )
      return () => {
        for (const dispose of disposers) dispose()
      }
    }),
  )
}
