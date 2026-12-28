/** Native Plugins-page settings for the weekly Git cleanup task. */
import { type ReactNode, useEffect, useId, useRef, useState } from 'react'
import {
  buildWorktreeSettingsOps,
  draftFromValues,
  MAX_FORCE_WORKTREE_DAYS,
  MIN_FORCE_WORKTREE_DAYS,
  sameWorktreeSettingsDraft,
  type WorktreeSettingsDraft,
  type WorktreeSettingsOp,
} from './settings.js'

export const inject = ['slots', 'locale']

export const NS = 'dsh-studio-weekly-git-cleanup-settings'

/** Both the setup bundle and a standalone plugin bundle declare this row id. */
export const ROW_CONFIG_KEYS = [
  '@dsh-studio/setup#dsh-studio-weekly-git-cleanup',
  '@dsh-studio/plugin-weekly-git-cleanup#dsh-studio-weekly-git-cleanup',
] as const

export const EN: Readonly<Record<string, string>> = {
  summary: 'Force-delete old linked worktrees after a configurable number of idle days.',
  intro:
    'Stale ordinary linked worktrees older than this threshold are force-removed by the weekly Git cleanup task, including dirty or ignored files and unmerged checkouts. Their branches are handled separately and unmerged branches stay for your review.',
  days: 'Force-delete worktrees after (days)',
  daysHint: `Whole days from ${MIN_FORCE_WORKTREE_DAYS} to ${MAX_FORCE_WORKTREE_DAYS}. Default 28 days (4 weeks).`,
  save: 'Save',
  saving: 'Saving…',
  discard: 'Discard',
  saved: 'Saved. The weekly task prompt now uses this threshold.',
  saveFailed: 'The Host refused the change. Check the value and try again.',
  unavailable: 'The configuration form is not available. Reload the page and try again.',
  loading: 'Loading settings…',
  readOnly: 'The profile is read-only; this setting cannot be changed here.',
  note: 'Protected checkouts (primary, locked, active, nested, `.agents/worktrees/`) remain protected.',
  errorDays: `Enter a whole number from ${MIN_FORCE_WORKTREE_DAYS} to ${MAX_FORCE_WORKTREE_DAYS}.`,
}

export const RU: Readonly<Record<string, string>> = {
  summary:
    'Принудительно удалять старые linked worktrees после настраиваемого числа дней без активности.',
  intro:
    'Обычные linked worktrees старше этого порога еженедельная задача принудительно удаляет, включая грязные или ignored-файлы и незамерженные checkout. Ветки обрабатываются отдельно, незамерженные ветки остаются вам на решение.',
  days: 'Принудительно удалять worktrees старше (дней)',
  daysHint: `Целое число дней от ${MIN_FORCE_WORKTREE_DAYS} до ${MAX_FORCE_WORKTREE_DAYS}. По умолчанию 28 дней (4 недели).`,
  save: 'Сохранить',
  saving: 'Сохранение…',
  discard: 'Сбросить',
  saved: 'Сохранено. Промпт еженедельной задачи теперь использует этот порог.',
  saveFailed: 'Host отклонил изменение. Проверьте значение и попробуйте снова.',
  unavailable: 'Форма настроек недоступна. Обновите страницу и попробуйте снова.',
  loading: 'Загрузка настроек…',
  readOnly: 'Профиль доступен только для чтения; изменить настройку здесь нельзя.',
  note: 'Защищённые checkout (основной, locked, активный, вложенный, `.agents/worktrees/`) остаются защищёнными.',
  errorDays: `Введите целое число от ${MIN_FORCE_WORKTREE_DAYS} до ${MAX_FORCE_WORKTREE_DAYS}.`,
}

const CSS = `
.dsh-weekly-git-cleanup-settings { display: flex; flex-direction: column; gap: 18px; max-width: 720px; color: var(--dsw-alias-label-primary); font-size: 13px; }
.dsh-weekly-git-cleanup-settings__intro { margin: 0; color: var(--dsw-alias-label-secondary); line-height: 1.5; }
.dsh-weekly-git-cleanup-settings__field { display: flex; flex-direction: column; gap: 6px; }
.dsh-weekly-git-cleanup-settings__label { color: var(--dsw-alias-label-primary); font-weight: 600; }
.dsh-weekly-git-cleanup-settings__hint { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.45; }
.dsh-weekly-git-cleanup-settings__input { box-sizing: border-box; width: 100%; min-height: 36px; padding: 7px 10px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font: inherit; outline: none; }
.dsh-weekly-git-cleanup-settings__input:focus { border-color: var(--dsw-alias-brand-primary); box-shadow: 0 0 0 1px var(--dsw-alias-brand-primary); }
.dsh-weekly-git-cleanup-settings__input[aria-invalid="true"] { border-color: var(--dsw-alias-state-error-primary); }
.dsh-weekly-git-cleanup-settings__input:disabled { opacity: .6; cursor: not-allowed; }
.dsh-weekly-git-cleanup-settings__error { margin: 0; color: var(--dsw-alias-state-error-primary); font-size: 12px; }
.dsh-weekly-git-cleanup-settings__note { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; }
.dsh-weekly-git-cleanup-settings__ok { margin: 0; color: var(--dsw-alias-state-success-primary); font-size: 12px; }
.dsh-weekly-git-cleanup-settings__actions { display: flex; align-items: center; gap: 8px; padding-top: 2px; }
.dsh-weekly-git-cleanup-settings__button { min-height: 32px; padding: 6px 14px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font: inherit; cursor: pointer; }
.dsh-weekly-git-cleanup-settings__button:disabled { opacity: .5; cursor: not-allowed; }
.dsh-weekly-git-cleanup-settings__button--primary { border-color: transparent; background: var(--dsw-alias-label-primary); color: var(--dsw-alias-bg-base); }
.dsh-weekly-git-cleanup-settings__button:hover:not(:disabled) { filter: brightness(1.08); }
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
    ops: readonly WorktreeSettingsOp[],
    expectedRevision?: number,
  ) => Promise<boolean>
}

export interface WorktreeSettingsProps {
  readonly view?: 'summary' | 'page'
  readonly form?: ConfigPageForm
  readonly t?: Translate
}

const fallbackTranslate: Translate = (key) => EN[key] ?? key

/** Settings page registered in the Git cleanup bundle component's Configure page. */
export function WorktreeSettingsPage(props: WorktreeSettingsProps): ReactNode {
  const t = props.t ?? fallbackTranslate
  const form = props.form
  const state = form?.state
  const stableRevision = state?.revision
  const stableStatus = state?.status
  const [draft, setDraft] = useState<WorktreeSettingsDraft>(() => draftFromValues(state?.value))
  const [invalid, setInvalid] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [failed, setFailed] = useState(false)
  const lastRevision = useRef<number | undefined | symbol>(Symbol('initial'))
  const id = useId()

  useEffect(() => {
    if (lastRevision.current === stableRevision) return
    lastRevision.current = stableRevision
    setDraft(draftFromValues(state?.value))
    setInvalid(false)
  }, [stableRevision, stableStatus])

  if (props.view === 'summary') return t('summary')
  if (form === undefined || state === undefined || form.mutate === undefined) {
    return (
      <div className="dsh-weekly-git-cleanup-settings">
        <style>{CSS}</style>
        <p className="dsh-weekly-git-cleanup-settings__note" role="status">
          {t('unavailable')}
        </p>
      </div>
    )
  }
  if (stableStatus === 'loading') {
    return (
      <div className="dsh-weekly-git-cleanup-settings">
        <style>{CSS}</style>
        <p className="dsh-weekly-git-cleanup-settings__note" role="status">
          {t('loading')}
        </p>
      </div>
    )
  }
  if (stableStatus === 'unavailable') {
    return (
      <div className="dsh-weekly-git-cleanup-settings">
        <style>{CSS}</style>
        <p className="dsh-weekly-git-cleanup-settings__note" role="status">
          {t('unavailable')}
        </p>
      </div>
    )
  }

  const writable = state.writable !== false
  const initialDraft = draftFromValues(state.value)
  const dirty = !sameWorktreeSettingsDraft(draft, initialDraft)
  const disabled = saving || !writable
  const inputId = `${id}-forceWorktreeDays`

  const save = async (): Promise<void> => {
    const built = buildWorktreeSettingsOps(draft)
    if (!built.ok) {
      setInvalid(true)
      setSaved(false)
      setFailed(false)
      return
    }
    setInvalid(false)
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

  return (
    <div className="dsh-weekly-git-cleanup-settings">
      <style>{CSS}</style>
      <p className="dsh-weekly-git-cleanup-settings__intro">{t('intro')}</p>
      <div className="dsh-weekly-git-cleanup-settings__field">
        <label className="dsh-weekly-git-cleanup-settings__label" htmlFor={inputId}>
          {t('days')}
        </label>
        <input
          id={inputId}
          className="dsh-weekly-git-cleanup-settings__input"
          type="text"
          inputMode="numeric"
          spellCheck={false}
          value={draft.forceWorktreeDays}
          disabled={disabled}
          aria-invalid={invalid}
          aria-describedby={`${inputId}-hint`}
          onChange={(event) => {
            setDraft({ forceWorktreeDays: event.target.value })
            setInvalid(false)
            setSaved(false)
            setFailed(false)
          }}
        />
        <p id={`${inputId}-hint`} className="dsh-weekly-git-cleanup-settings__hint">
          {t('daysHint')}
        </p>
        {invalid ? (
          <p className="dsh-weekly-git-cleanup-settings__error" role="alert">
            {t('errorDays')}
          </p>
        ) : null}
      </div>
      <p className="dsh-weekly-git-cleanup-settings__note">{t('note')}</p>
      {!writable ? (
        <p className="dsh-weekly-git-cleanup-settings__note" role="status">
          {t('readOnly')}
        </p>
      ) : null}
      {saved ? (
        <p className="dsh-weekly-git-cleanup-settings__ok" role="status">
          {t('saved')}
        </p>
      ) : null}
      {failed ? (
        <p className="dsh-weekly-git-cleanup-settings__error" role="alert">
          {t('saveFailed')}
        </p>
      ) : null}
      <div className="dsh-weekly-git-cleanup-settings__actions">
        <button
          type="button"
          className="dsh-weekly-git-cleanup-settings__button dsh-weekly-git-cleanup-settings__button--primary"
          disabled={disabled || !dirty}
          onClick={() => {
            void save()
          }}
        >
          {saving ? t('saving') : t('save')}
        </button>
        <button
          type="button"
          className="dsh-weekly-git-cleanup-settings__button"
          disabled={disabled || !dirty}
          onClick={() => {
            setDraft(initialDraft)
            setInvalid(false)
            setSaved(false)
            setFailed(false)
          }}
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
    component: (props: WorktreeSettingsProps) => ReactNode,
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
          WorktreeSettingsPage(props),
        ),
      )
      return () => {
        for (const dispose of disposers) dispose()
      }
    }),
  )
}
