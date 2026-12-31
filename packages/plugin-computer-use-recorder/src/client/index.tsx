/** Native Plugins-page settings and preview observer for the Computer Use recorder. */
import { type ReactNode, useEffect, useId, useRef, useState } from 'react'
import { apply as applyObserver } from './observer.js'
import {
  buildRecorderSettingsOps,
  draftFromValues,
  type RecorderSettingsDraft,
  type RecorderSettingsErrors,
  type RecorderSettingsField,
  type RecorderSettingsOp,
  sameRecorderSettingsDraft,
} from './settings.js'

export const inject = ['slots', 'locale']

export const NS = 'dsh-studio-computer-use-recorder-settings'

/** Both the setup bundle and a standalone plugin bundle declare this row id. */
export const ROW_CONFIG_KEYS = [
  '@dsh-studio/setup#dsh-studio-computer-use-recorder',
  '@dsh-studio/plugin-computer-use-recorder#dsh-studio-computer-use-recorder',
] as const

export const EN: Readonly<Record<string, string>> = {
  summary: 'Output size, file size, frame rate and duration for Computer Use recordings.',
  intro:
    'Recording settings for the Computer Use plugin. Saved values apply to new recordings without restarting DSH.',
  sizeMode: 'Output size',
  sizeModeNative: 'Window size (native)',
  sizeModeFixed: 'Specify resolution',
  sizeModeHint:
    'Native records the whole DSH window at its actual pixel size. Fixed resolution uses the width and height below.',
  resolution: 'Resolution',
  width: 'Width, px',
  widthHint: 'Fixed-resolution video width in pixels, even number from 240 to 1440. Default: 720.',
  height: 'Height, px',
  heightHint:
    'Fixed-resolution video height in pixels, even number from 240 to 1440. Default: 576.',
  weight: 'File size',
  weightHint: 'Maximum MP4 file size in megabytes, 0.1–20 MB. Default: 20 MB.',
  frameRate: 'Frame rate',
  frameRateHint: 'Video frame rate from 10 to 30 fps. Default: 24 fps.',
  duration: 'Max duration, sec',
  durationHint:
    'Optional maximum recording duration in seconds; leave empty for no limit (default).',
  save: 'Save',
  saving: 'Saving…',
  discard: 'Discard',
  saved: 'Saved. New recordings use these settings.',
  saveFailed: 'The Host refused the change. Check the values and that the profile is writable.',
  unavailable: 'The configuration form is not available. Reload the page and try again.',
  loading: 'Loading settings…',
  readOnly: 'The profile is read-only; these settings cannot be changed here.',
  note: 'Native size records the whole DSH window at its physical pixel size; fixed mode uses width × height. The H.264 encoder may raise CRF or downscale the result to fit the size limit; the lossless capture.mkv is removed after a successful save.',
  'error.width': 'Width must be an even integer from 240 to 1440 px.',
  'error.height': 'Height must be an even integer from 240 to 1440 px.',
  'error.weight': 'File size must be from 0.1 to 20 MB (for example 20 or 12.5).',
  'error.frameRate': 'Frame rate must be an integer from 10 to 30 fps.',
  'error.duration': 'Duration must be a positive integer number of seconds or empty.',
}

export const RU: Readonly<Record<string, string>> = {
  summary: 'Размер вывода, вес, фреймрейт и длительность записей Computer Use.',
  intro:
    'Настройки записи плагина Computer Use. Сохранённые значения применяются к новым записям без перезапуска DSH.',
  sizeMode: 'Размер видео',
  sizeModeNative: 'Размер окна (нативно)',
  sizeModeFixed: 'Указать разрешение',
  sizeModeHint:
    'Нативно записывает всё окно DSH в его реальных пикселях. Явное разрешение использует ширину и высоту ниже.',
  resolution: 'Разрешение',
  width: 'Ширина, px',
  widthHint: 'Ширина видео в фиксированном режиме, чётное число от 240 до 1440. По умолчанию: 720.',
  height: 'Высота, px',
  heightHint:
    'Высота видео в фиксированном режиме, чётное число от 240 до 1440. По умолчанию: 576.',
  weight: 'Вес файла',
  weightHint: 'Максимальный вес MP4 в мегабайтах, 0,1–20 МБ. По умолчанию: 20 МБ.',
  frameRate: 'Кадров в секунду',
  frameRateHint: 'Частота кадров видео от 10 до 30 fps. По умолчанию: 24 fps.',
  duration: 'Максимальная длительность, с',
  durationHint:
    'Необязательное ограничение длительности записи в секундах; пусто — без ограничения (по умолчанию).',
  save: 'Сохранить',
  saving: 'Сохранение…',
  discard: 'Сбросить',
  saved: 'Сохранено. Новые записи используют эти настройки.',
  saveFailed: 'Host отклонил изменение. Проверьте значения и доступность профиля для записи.',
  unavailable: 'Форма настроек недоступна. Обновите страницу и попробуйте снова.',
  loading: 'Загрузка настроек…',
  readOnly: 'Профиль доступен только для чтения; изменить настройки здесь нельзя.',
  note: 'Нативный режим записывает всё окно DSH в его физическом размере; фиксированный — ширину × высоту. H.264-энкодер может повысить CRF или уменьшить итоговый MP4, чтобы уложиться в лимит веса; lossless-мастер capture.mkv удаляется после успешного сохранения.',
  'error.width': 'Ширина должна быть чётным целым числом от 240 до 1440 px.',
  'error.height': 'Высота должна быть чётным целым числом от 240 до 1440 px.',
  'error.weight': 'Вес файла должен быть от 0,1 до 20 МБ (например 20 или 12,5).',
  'error.frameRate': 'Фреймрейт должен быть целым числом от 10 до 30 fps.',
  'error.duration': 'Длительность должна быть положительным целым числом секунд или пустой.',
}

const CSS = `
.dsh-recorder-settings { display: flex; flex-direction: column; gap: 18px; max-width: 720px; color: var(--dsw-alias-label-primary); font-size: 13px; }
.dsh-recorder-settings__intro { margin: 0; color: var(--dsw-alias-label-secondary); line-height: 1.5; }
.dsh-recorder-settings__field { display: flex; flex-direction: column; gap: 6px; }
.dsh-recorder-settings__label { color: var(--dsw-alias-label-primary); font-weight: 600; }
.dsh-recorder-settings__hint { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.45; }
.dsh-recorder-settings__input { box-sizing: border-box; width: 100%; min-height: 36px; padding: 7px 10px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font: inherit; outline: none; }
.dsh-recorder-settings__input:focus { border-color: var(--dsw-alias-brand-primary); box-shadow: 0 0 0 1px var(--dsw-alias-brand-primary); }
.dsh-recorder-settings__input[aria-invalid="true"] { border-color: var(--dsw-alias-state-error-primary); }
.dsh-recorder-settings__input:disabled { opacity: .6; cursor: not-allowed; }
.dsh-recorder-settings__error { margin: 0; color: var(--dsw-alias-state-error-primary); font-size: 12px; }
.dsh-recorder-settings__note { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; }
.dsh-recorder-settings__ok { margin: 0; color: var(--dsw-alias-state-success-primary); font-size: 12px; }
.dsh-recorder-settings__actions { display: flex; align-items: center; gap: 8px; padding-top: 2px; }
.dsh-recorder-settings__button { min-height: 32px; padding: 6px 14px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font: inherit; cursor: pointer; }
.dsh-recorder-settings__button:disabled { opacity: .5; cursor: not-allowed; }
.dsh-recorder-settings__button--primary { border-color: transparent; background: var(--dsw-alias-label-primary); color: var(--dsw-alias-bg-base); }
.dsh-recorder-settings__button:hover:not(:disabled) { filter: brightness(1.08); }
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
    ops: readonly RecorderSettingsOp[],
    expectedRevision?: number,
  ) => Promise<boolean>
}

export interface RecorderSettingsProps {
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
  readonly field: RecorderSettingsField
  readonly errors: RecorderSettingsErrors
  readonly t: Translate
}): ReactNode {
  if (errors[field] !== true) return null
  return (
    <p className="dsh-recorder-settings__error" role="alert">
      {t(`error.${field}`)}
    </p>
  )
}

/** Settings page registered in the Plugins bundle component's Configure page. */
export function RecorderSettingsPage(props: RecorderSettingsProps): ReactNode {
  const t = props.t ?? fallbackTranslate
  const form = props.form
  const state = form?.state
  const stableRevision = state?.revision
  const stableStatus = state?.status
  const [draft, setDraft] = useState<RecorderSettingsDraft>(() => draftFromValues(state?.value))
  const [errors, setErrors] = useState<RecorderSettingsErrors>({})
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
      <div className="dsh-recorder-settings">
        <style>{CSS}</style>
        <p className="dsh-recorder-settings__note" role="status">
          {t('unavailable')}
        </p>
      </div>
    )
  }
  if (stableStatus === 'loading') {
    return (
      <div className="dsh-recorder-settings">
        <style>{CSS}</style>
        <p className="dsh-recorder-settings__note" role="status">
          {t('loading')}
        </p>
      </div>
    )
  }
  if (stableStatus === 'unavailable') {
    return (
      <div className="dsh-recorder-settings">
        <style>{CSS}</style>
        <p className="dsh-recorder-settings__note" role="status">
          {t('unavailable')}
        </p>
      </div>
    )
  }

  const writable = state.writable !== false
  const initialDraft = draftFromValues(state.value)
  const dirty = !sameRecorderSettingsDraft(draft, initialDraft)
  const disabled = saving || !writable
  const updateDraft = (field: RecorderSettingsField, value: string): void => {
    setDraft((current) => ({ ...current, [field]: value }) as RecorderSettingsDraft)
    setErrors((current) => {
      if (field === 'sizeMode') return {}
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
    const built = buildRecorderSettingsOps(draft, initialDraft)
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

  const fieldId = (field: RecorderSettingsField): string => `${id}-${field}`
  const errorField = (field: RecorderSettingsField): boolean => errors[field] === true
  return (
    <div className="dsh-recorder-settings">
      <style>{CSS}</style>
      <p className="dsh-recorder-settings__intro">{t('intro')}</p>
      <div className="dsh-recorder-settings__field">
        <label className="dsh-recorder-settings__label" htmlFor={fieldId('sizeMode')}>
          {t('sizeMode')}
        </label>
        <select
          id={fieldId('sizeMode')}
          className="dsh-recorder-settings__input"
          value={draft.sizeMode}
          disabled={disabled}
          aria-describedby={`${fieldId('sizeMode')}-hint`}
          onChange={(event) => updateDraft('sizeMode', event.target.value)}
        >
          <option value="native">{t('sizeModeNative')}</option>
          <option value="fixed">{t('sizeModeFixed')}</option>
        </select>
        <p id={`${fieldId('sizeMode')}-hint`} className="dsh-recorder-settings__hint">
          {t('sizeModeHint')}
        </p>
      </div>
      <div className="dsh-recorder-settings__field">
        <label className="dsh-recorder-settings__label" htmlFor={fieldId('width')}>
          {t('width')}
        </label>
        <input
          id={fieldId('width')}
          className="dsh-recorder-settings__input"
          type="text"
          inputMode="numeric"
          spellCheck={false}
          value={draft.width}
          disabled={disabled || draft.sizeMode === 'native'}
          aria-invalid={errorField('width')}
          aria-describedby={`${fieldId('width')}-hint`}
          onChange={(event) => updateDraft('width', event.target.value)}
        />
        <p id={`${fieldId('width')}-hint`} className="dsh-recorder-settings__hint">
          {t('widthHint')}
        </p>
        {draft.sizeMode === 'fixed' ? <FieldError field="width" errors={errors} t={t} /> : null}
      </div>
      <div className="dsh-recorder-settings__field">
        <label className="dsh-recorder-settings__label" htmlFor={fieldId('height')}>
          {t('height')}
        </label>
        <input
          id={fieldId('height')}
          className="dsh-recorder-settings__input"
          type="text"
          inputMode="numeric"
          spellCheck={false}
          value={draft.height}
          disabled={disabled || draft.sizeMode === 'native'}
          aria-invalid={errorField('height')}
          aria-describedby={`${fieldId('height')}-hint`}
          onChange={(event) => updateDraft('height', event.target.value)}
        />
        <p id={`${fieldId('height')}-hint`} className="dsh-recorder-settings__hint">
          {t('heightHint')}
        </p>
        {draft.sizeMode === 'fixed' ? <FieldError field="height" errors={errors} t={t} /> : null}
      </div>
      <div className="dsh-recorder-settings__field">
        <label className="dsh-recorder-settings__label" htmlFor={fieldId('weight')}>
          {t('weight')}
        </label>
        <input
          id={fieldId('weight')}
          className="dsh-recorder-settings__input"
          type="text"
          inputMode="decimal"
          spellCheck={false}
          value={draft.weight}
          disabled={disabled}
          aria-invalid={errorField('weight')}
          aria-describedby={`${fieldId('weight')}-hint`}
          onChange={(event) => updateDraft('weight', event.target.value)}
        />
        <p id={`${fieldId('weight')}-hint`} className="dsh-recorder-settings__hint">
          {t('weightHint')}
        </p>
        <FieldError field="weight" errors={errors} t={t} />
      </div>
      <div className="dsh-recorder-settings__field">
        <label className="dsh-recorder-settings__label" htmlFor={fieldId('frameRate')}>
          {t('frameRate')}
        </label>
        <input
          id={fieldId('frameRate')}
          className="dsh-recorder-settings__input"
          type="text"
          inputMode="numeric"
          spellCheck={false}
          value={draft.frameRate}
          disabled={disabled}
          aria-invalid={errorField('frameRate')}
          aria-describedby={`${fieldId('frameRate')}-hint`}
          onChange={(event) => updateDraft('frameRate', event.target.value)}
        />
        <p id={`${fieldId('frameRate')}-hint`} className="dsh-recorder-settings__hint">
          {t('frameRateHint')}
        </p>
        <FieldError field="frameRate" errors={errors} t={t} />
      </div>
      <div className="dsh-recorder-settings__field">
        <label className="dsh-recorder-settings__label" htmlFor={fieldId('duration')}>
          {t('duration')}
        </label>
        <input
          id={fieldId('duration')}
          className="dsh-recorder-settings__input"
          type="text"
          inputMode="numeric"
          spellCheck={false}
          value={draft.duration}
          disabled={disabled}
          aria-invalid={errorField('duration')}
          aria-describedby={`${fieldId('duration')}-hint`}
          onChange={(event) => updateDraft('duration', event.target.value)}
        />
        <p id={`${fieldId('duration')}-hint`} className="dsh-recorder-settings__hint">
          {t('durationHint')}
        </p>
        <FieldError field="duration" errors={errors} t={t} />
      </div>
      <p className="dsh-recorder-settings__note">{t('note')}</p>
      {!writable ? (
        <p className="dsh-recorder-settings__note" role="status">
          {t('readOnly')}
        </p>
      ) : null}
      {saved ? (
        <p className="dsh-recorder-settings__ok" role="status">
          {t('saved')}
        </p>
      ) : null}
      {failed ? (
        <p className="dsh-recorder-settings__error" role="alert">
          {t('saveFailed')}
        </p>
      ) : null}
      <div className="dsh-recorder-settings__actions">
        <button
          type="button"
          className="dsh-recorder-settings__button dsh-recorder-settings__button--primary"
          disabled={disabled || !dirty}
          onClick={() => {
            void save()
          }}
        >
          {saving ? t('saving') : t('save')}
        </button>
        <button
          type="button"
          className="dsh-recorder-settings__button"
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
    component: (props: RecorderSettingsProps) => ReactNode,
  ): () => void
}

interface LocaleFace {
  register(namespace: string, locale: string, dictionary: Record<string, string>): () => void
}

interface ClientContext {
  get(name: string): unknown
  effect(callback: () => () => void): () => void
}

/** Register the preview observer and the in-plugin settings page. */
export function apply(ctx: ClientContext): void {
  applyObserver(ctx as never)
  const slots = ctx.get('slots') as SlotsFace | undefined
  const locale = ctx.get('locale') as LocaleFace | undefined
  if (slots === undefined || locale === undefined) return
  ctx.effect(() => locale.register(NS, 'en', EN as Record<string, string>))
  ctx.effect(() => locale.register(NS, 'ru', RU as Record<string, string>))
  ctx.effect(() =>
    slots.inject('plugins.row.config', () => {
      const disposers = ROW_CONFIG_KEYS.map((key) =>
        slots.register({ name: 'plugins.row.config', key, locale: NS }, (props) =>
          RecorderSettingsPage(props),
        ),
      )
      return () => {
        for (const dispose of disposers) dispose()
      }
    }),
  )
}
