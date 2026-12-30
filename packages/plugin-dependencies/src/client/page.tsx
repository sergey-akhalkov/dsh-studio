/** Native Plugins-page settings for Dependencies repository maintenance. */
import { type ReactNode, useEffect, useId, useRef, useState } from 'react'
import {
  buildSettingsOps,
  clearSelection,
  confirmStandaloneOps,
  draftFromValues,
  effectiveSelection,
  FREQUENCIES,
  formatLocalDateTime,
  readSettings,
  repositoryCountForm,
  type SettingsDraft,
  type SettingsOp,
  sameSettings,
  toggleRepository,
} from './settings.ts'
import {
  type DependenciesEscalation,
  type DependenciesPlacement,
  type DependenciesRepository,
  type DependenciesStatusPayload,
  fetchStatus,
} from './status.ts'

export const EN: Readonly<Record<string, string>> = {
  title: 'Dependencies',
  lead: 'Weekly checks of the selected repositories: prepares dependency updates with code adaptation, and suggests replacing bespoke implementations with maintained libraries.',
  summary:
    'Choose local repositories and how often Dependencies prepares update PRs and replacement ideas.',
  loading: 'Loading settings…',
  unavailable: 'The configuration form is not available. Reload the page and try again.',
  readOnly: 'The profile is read-only; these settings cannot be changed here.',
  statusLoading: 'Loading repository and placement status…',
  statusError: 'Could not load the Dependencies status.',
  retry: 'Retry',
  repositories: 'Repositories',
  clearAll: 'Clear all',
  'repos.empty': 'No local repositories were found in the current Host.',
  'repos.noGitGroup': 'No Git',
  'repo.git': 'Git',
  'repo.selected': 'selected',
  'repo.notSelected': 'not selected',
  'repo.notGit': 'Not a Git repository — not included',
  'repositoryCount.one': '{count} repository',
  'repositoryCount.few': '{count} repositories',
  'repositoryCount.many': '{count} repositories',
  frequency: 'Frequency',
  frequencyHint:
    'Settings are configured separately on each PC. Every PC that can become leader has its own local copy of the task; after a trigger only the active leader receives the reminder.',
  'frequency.weekly': 'Weekly',
  'frequency.biweekly': 'Every two weeks',
  'frequency.monthly': 'Monthly',
  'error.frequency': 'The stored frequency is not valid. Choose a value and save.',
  note: 'Sessions run in the selected local Workspaces. Dependencies prepares update PRs with code adaptation itself; existing Renovate or Dependabot are reused if already configured.',
  save: 'Save',
  saving: 'Saving…',
  cancel: 'Cancel',
  saved: 'Saved.',
  saveFailed: 'The Host refused the change. Check the values and try again.',
  confirmFailed: 'The Host refused the standalone confirmation. Try again.',
  nextRun: 'Next run: {time} (local PC time)',
  'placement.clusterTitle': 'Cluster',
  'placement.clusterText':
    'The task is marked “leader only”. The Remote agents service filters its reminder on follower PCs.',
  'placement.standaloneTitle': 'Standalone mode',
  'placement.standaloneText':
    'The task runs locally on this PC. Settings and the task are stored separately on each PC.',
  'placement.removedTitle': 'Cluster setup removed',
  'placement.removedText':
    'This PC was previously configured for a cluster, but the cluster setup has been removed. Dependencies tasks stay paused. Confirm standalone mode to run them locally again.',
  'placement.confirm': 'Confirm standalone mode',
  'placement.confirming': 'Confirming…',
  'placement.unknownTitle': 'Placement status is unknown',
  'placement.unknownText':
    'The cluster state could not be read. Dependencies tasks are paused until the state is readable.',
  'placement.unavailableTitle': 'Remote agents service unavailable',
  'placement.unavailableText':
    'The cluster is configured but leader-only protection is unavailable. Dependencies tasks stay paused and no local fallback is created.',
  'placement.blockedTitle': 'Dependencies tasks are blocked',
  'placement.blockedText': 'Dependencies cannot schedule tasks in the current placement state.',
  'placement.reason': 'Reason: {reason}',
  'placement.reason.providerUnavailable':
    'The automation placement service is unavailable while a cluster is configured.',
  'placement.reason.removed':
    'The cluster setup was removed; confirm standalone mode for this removal.',
  'placement.reason.unknown': 'The cluster setup status is unknown.',
  'escalations.title': 'Escalations',
  'escalations.status.pending': 'Pending publication',
  'escalations.status.blocked': 'Publication blocked',
  'escalations.status.published': 'Published',
  'escalations.status.dismissed': 'Dismissed',
  'escalations.occurrence': 'Missed occurrence: {time}',
  'escalations.key': 'Incident: {key}',
}

export const RU: Readonly<Record<string, string>> = {
  title: 'Dependencies',
  lead: 'Еженедельно проверяет выбранные репозитории: готовит обновления и адаптирует код, а также предлагает заменить самописные решения готовыми библиотеками.',
  summary:
    'Выберите локальные репозитории и частоту, с которой Dependencies готовит PR с обновлениями и идеи замен.',
  loading: 'Загрузка настроек…',
  unavailable: 'Форма настроек недоступна. Обновите страницу и попробуйте снова.',
  readOnly: 'Профиль доступен только для чтения; изменить настройки здесь нельзя.',
  statusLoading: 'Загрузка состояния репозиториев и размещения…',
  statusError: 'Не удалось загрузить состояние Dependencies.',
  retry: 'Повторить',
  repositories: 'Репозитории',
  clearAll: 'Снять все',
  'repos.empty': 'Локальные репозитории в текущем Host не найдены.',
  'repos.noGitGroup': 'Без Git',
  'repo.git': 'Git',
  'repo.selected': 'выбран',
  'repo.notSelected': 'не выбран',
  'repo.notGit': 'Не Git-репозиторий — не участвует',
  'repositoryCount.one': '{count} репозиторий',
  'repositoryCount.few': '{count} репозитория',
  'repositoryCount.many': '{count} репозиториев',
  frequency: 'Частота',
  frequencyHint:
    'Настройка выполняется отдельно на каждом ПК. На каждом ПК, который может стать лидером, создаётся своя локальная копия задачи; после срабатывания напоминание получает только действующий лидер.',
  'frequency.weekly': 'Раз в неделю',
  'frequency.biweekly': 'Раз в две недели',
  'frequency.monthly': 'Раз в месяц',
  'error.frequency': 'Сохранённая частота некорректна. Выберите значение и сохраните.',
  note: 'Сессии запускаются в выбранных локальных Workspace. Dependencies сам готовит PR с обновлениями и адаптацией кода; существующие Renovate или Dependabot используются, если уже настроены.',
  save: 'Сохранить',
  saving: 'Сохранение…',
  cancel: 'Отмена',
  saved: 'Сохранено.',
  saveFailed: 'Host отклонил изменение. Проверьте значения и попробуйте снова.',
  confirmFailed: 'Host отклонил подтверждение автономного режима. Попробуйте снова.',
  nextRun: 'Следующий запуск: {time} (локальное время ПК)',
  'placement.clusterTitle': 'Кластер',
  'placement.clusterText':
    'Задача помечена «только на лидере». Сервис Remote agents отфильтрует её напоминание на ведомых ПК.',
  'placement.standaloneTitle': 'Автономный режим',
  'placement.standaloneText':
    'Задача выполняется локально на этом ПК. Настройки и задача хранятся отдельно на каждом ПК.',
  'placement.removedTitle': 'Настройка кластера удалена',
  'placement.removedText':
    'На этом ПК ранее был настроен кластер, но его настройка удалена. Задачи Dependencies приостановлены. Подтвердите автономный режим, чтобы снова запускать их локально.',
  'placement.confirm': 'Подтвердить автономный режим',
  'placement.confirming': 'Подтверждение…',
  'placement.unknownTitle': 'Статус размещения неизвестен',
  'placement.unknownText':
    'Не удалось прочитать состояние кластера. Задачи Dependencies приостановлены до восстановления данных.',
  'placement.unavailableTitle': 'Сервис Remote agents недоступен',
  'placement.unavailableText':
    'Кластер настроен, но защита «только на лидере» недоступна. Задачи Dependencies остаются приостановленными, локальный резерв не создаётся.',
  'placement.blockedTitle': 'Задачи Dependencies заблокированы',
  'placement.blockedText':
    'Dependencies не может запланировать задачи в текущем состоянии размещения.',
  'placement.reason': 'Причина: {reason}',
  'placement.reason.providerUnavailable':
    'Сервис automation placement недоступен при настроенном кластере.',
  'placement.reason.removed':
    'Настройка кластера удалена; подтвердите автономный режим для этого удаления.',
  'placement.reason.unknown': 'Статус настройки кластера неизвестен.',
  'escalations.title': 'Эскалации',
  'escalations.status.pending': 'Ожидает публикации',
  'escalations.status.blocked': 'Публикация заблокирована',
  'escalations.status.published': 'Опубликовано',
  'escalations.status.dismissed': 'Отклонено',
  'escalations.occurrence': 'Пропущенный запуск: {time}',
  'escalations.key': 'Инцидент: {key}',
}

const CSS = `
.dsh-deps-settings { display: flex; flex-direction: column; gap: 18px; max-width: 700px; color: var(--dsw-alias-label-primary); font-size: 13px; }
.dsh-deps-settings__banner { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 9px 12px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 9px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.45; }
.dsh-deps-settings__banner strong { color: var(--dsw-alias-label-primary); font-weight: 600; }
.dsh-deps-settings__banner--warn { border-color: var(--dsw-alias-state-warn-primary); color: var(--dsw-alias-state-warn-label); }
.dsh-deps-settings__banner--warn strong { color: inherit; }
.dsh-deps-settings__banner--error { border-color: var(--dsw-alias-state-error-primary); color: var(--dsw-alias-state-error-primary); }
.dsh-deps-settings__banner--error strong { color: inherit; }
.dsh-deps-settings__bannermeta { flex: 1 0 100%; color: inherit; }
.dsh-deps-settings__card { overflow: hidden; border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; background: var(--dsw-alias-bg-layer-1); }
.dsh-deps-settings__cardhead { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 14px; border-bottom: 1px solid var(--dsw-alias-border-l1); }
.dsh-deps-settings__cardtitle { margin: 0; font-size: 13px; font-weight: 600; }
.dsh-deps-settings__linkbutton { padding: 0; border: 0; background: none; color: var(--dsw-alias-link); font: inherit; cursor: pointer; }
.dsh-deps-settings__linkbutton:disabled { opacity: .5; cursor: not-allowed; }
.dsh-deps-settings__grouphead { padding: 10px 14px 4px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-tertiary); font-size: 11px; letter-spacing: .02em; }
.dsh-deps-settings__repo { display: flex; align-items: flex-start; gap: 11px; padding: 11px 14px; border-bottom: 1px solid var(--dsw-alias-border-l2); cursor: pointer; }
.dsh-deps-settings__repo:last-child { border-bottom: 0; }
.dsh-deps-settings__repo[data-disabled="true"] { opacity: .55; cursor: not-allowed; }
.dsh-deps-settings__checkbox { width: 15px; height: 15px; margin: 2px 0 0; flex: none; accent-color: var(--dsw-alias-brand-primary); }
.dsh-deps-settings__repotext { display: flex; flex-direction: column; min-width: 0; }
.dsh-deps-settings__reponame { font-weight: 600; margin-bottom: 3px; }
.dsh-deps-settings__repometa { color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 1.45; word-break: break-word; }
.dsh-deps-settings__empty { margin: 0; padding: 12px 14px; color: var(--dsw-alias-label-secondary); font-size: 12px; }
.dsh-deps-settings__schedule { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 20px; padding: 14px; }
.dsh-deps-settings__scheduletext { min-width: 0; flex: 1 1 280px; }
.dsh-deps-settings__label { display: block; margin-bottom: 4px; font-weight: 600; }
.dsh-deps-settings__hint { margin: 0; color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 1.45; }
.dsh-deps-settings__select { min-width: 180px; max-width: 100%; min-height: 34px; padding: 0 9px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font: inherit; }
.dsh-deps-settings__select:disabled { opacity: .6; cursor: not-allowed; }
.dsh-deps-settings__scheduleerror { padding: 0 14px 12px; }
.dsh-deps-settings__note { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; }
.dsh-deps-settings__error { margin: 0; color: var(--dsw-alias-state-error-primary); font-size: 12px; }
.dsh-deps-settings__ok { margin: 0; color: var(--dsw-alias-state-success-primary); font-size: 12px; }
.dsh-deps-settings__actions { display: flex; flex-wrap: wrap; align-items: center; gap: 9px; padding-top: 4px; }
.dsh-deps-settings__button { min-height: 34px; padding: 0 14px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font: inherit; cursor: pointer; }
.dsh-deps-settings__button:disabled { opacity: .5; cursor: not-allowed; }
.dsh-deps-settings__button--primary { border-color: transparent; background: var(--dsw-alias-label-primary); color: var(--dsw-alias-bg-base); font-weight: 600; }
.dsh-deps-settings__button--ghost { border-color: transparent; background: transparent; color: var(--dsw-alias-label-secondary); }
.dsh-deps-settings__button:hover:not(:disabled) { filter: brightness(1.08); }
.dsh-deps-settings__next { margin-left: 4px; color: var(--dsw-alias-label-tertiary); font-size: 12px; }
.dsh-deps-settings__escalations { margin: 0; padding: 0; list-style: none; }
.dsh-deps-settings__escalation { padding: 11px 14px; border-bottom: 1px solid var(--dsw-alias-border-l2); }
.dsh-deps-settings__escalation:last-child { border-bottom: 0; }
.dsh-deps-settings__escalationhead { display: flex; justify-content: space-between; gap: 12px; align-items: baseline; }
.dsh-deps-settings__escalationrepo { font-weight: 600; }
.dsh-deps-settings__badge { color: var(--dsw-alias-label-tertiary); font-size: 11px; }
.dsh-deps-settings__escalationcause { margin: 4px 0 0; color: var(--dsw-alias-label-secondary); line-height: 1.45; }
.dsh-deps-settings__escalationmeta { margin: 3px 0 0; color: var(--dsw-alias-label-tertiary); font-size: 12px; word-break: break-word; }
.dsh-deps-settings__link { display: inline-block; margin-top: 5px; color: var(--dsw-alias-link); font-size: 12px; word-break: break-all; }
.dsh-deps-settings__button:focus-visible, .dsh-deps-settings__linkbutton:focus-visible, .dsh-deps-settings__link:focus-visible, .dsh-deps-settings__select:focus-visible, .dsh-deps-settings__checkbox:focus-visible { outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); outline-offset: 1px; }
`

export type Translate = (key: string, params?: Readonly<Record<string, unknown>>) => string

interface FormSnapshot {
  readonly status?: 'loading' | 'ready' | 'unavailable'
  readonly value?: unknown
  readonly revision?: number
  readonly writable?: boolean
}

interface ConfigPageForm {
  readonly state?: FormSnapshot
  readonly mutate?: (ops: readonly SettingsOp[], expectedRevision?: number) => Promise<boolean>
}

export interface DependenciesSettingsProps {
  readonly view?: 'summary' | 'page'
  readonly form?: ConfigPageForm
  readonly t?: Translate
}

type StatusState =
  | { readonly phase: 'loading' }
  | { readonly phase: 'ready'; readonly data: DependenciesStatusPayload }
  | { readonly phase: 'error'; readonly message: string }

type PlacementView = 'cluster' | 'standalone' | 'removed' | 'unknown' | 'unavailable' | 'blocked'

const fallbackTranslate: Translate = (key) => EN[key] ?? key

function placementView(placement: DependenciesPlacement): PlacementView {
  if (placement.status === 'unknown') return 'unknown'
  if (placement.status === 'configured') {
    if (!placement.providerAvailable) return 'unavailable'
    if (placement.mode === 'blocked') return 'blocked'
    return 'cluster'
  }
  if (placement.previouslyConfigured && placement.confirmationRequired) return 'removed'
  if (placement.mode === 'blocked') return 'blocked'
  return 'standalone'
}

const KNOWN_PLACEMENT_REASONS: Readonly<Record<string, string>> = {
  'automation placement service is unavailable while a cluster is configured':
    'placement.reason.providerUnavailable',
  'cluster setup was removed; confirm standalone mode for this removal': 'placement.reason.removed',
  'cluster setup status is unknown': 'placement.reason.unknown',
}

function PlacementBanner(props: {
  readonly placement: DependenciesPlacement
  readonly t: Translate
  readonly disabled: boolean
  readonly confirming: boolean
  readonly onConfirm: () => void
}): ReactNode {
  const { placement, t } = props
  const view = placementView(placement)
  const placementReasonKey =
    placement.reason === null ? undefined : KNOWN_PLACEMENT_REASONS[placement.reason]
  const reason =
    placement.reason !== null && placement.reason.trim() !== '' ? (
      <span className="dsh-deps-settings__bannermeta">
        {t('placement.reason', {
          reason: placementReasonKey === undefined ? placement.reason : t(placementReasonKey),
        })}
      </span>
    ) : null
  if (view === 'cluster' || view === 'standalone') {
    const title = view === 'cluster' ? 'placement.clusterTitle' : 'placement.standaloneTitle'
    const text = view === 'cluster' ? 'placement.clusterText' : 'placement.standaloneText'
    return (
      <div className="dsh-deps-settings__banner" role="status">
        <strong>{t(title)}</strong>
        <span>{t(text)}</span>
      </div>
    )
  }
  if (view === 'removed') {
    return (
      <div className="dsh-deps-settings__banner dsh-deps-settings__banner--warn" role="status">
        <strong>{t('placement.removedTitle')}</strong>
        <span>{t('placement.removedText')}</span>
        {reason}
        <button
          type="button"
          className="dsh-deps-settings__button"
          disabled={props.disabled || placement.confirmationId === null}
          onClick={props.onConfirm}
        >
          {props.confirming ? t('placement.confirming') : t('placement.confirm')}
        </button>
      </div>
    )
  }
  const title =
    view === 'unknown'
      ? 'placement.unknownTitle'
      : view === 'unavailable'
        ? 'placement.unavailableTitle'
        : 'placement.blockedTitle'
  const text =
    view === 'unknown'
      ? 'placement.unknownText'
      : view === 'unavailable'
        ? 'placement.unavailableText'
        : 'placement.blockedText'
  return (
    <div className="dsh-deps-settings__banner dsh-deps-settings__banner--error" role="alert">
      <strong>{t(title)}</strong>
      <span>{t(text)}</span>
      {reason}
    </div>
  )
}

function EscalationsCard(props: {
  readonly titleId: string
  readonly escalations: readonly DependenciesEscalation[]
  readonly t: Translate
}): ReactNode {
  const visible = props.escalations.filter((escalation) => escalation.status !== 'dismissed')
  if (visible.length === 0) return null
  return (
    <section className="dsh-deps-settings__card" aria-labelledby={props.titleId}>
      <div className="dsh-deps-settings__cardhead">
        <h2 id={props.titleId} className="dsh-deps-settings__cardtitle">
          {props.t('escalations.title')}
        </h2>
      </div>
      <ul className="dsh-deps-settings__escalations">
        {visible.map((escalation) => (
          <li
            key={escalation.key}
            className="dsh-deps-settings__escalation"
            data-status={escalation.status}
          >
            <div className="dsh-deps-settings__escalationhead">
              <span className="dsh-deps-settings__escalationrepo">{escalation.repository}</span>
              <span className="dsh-deps-settings__badge">
                {props.t(`escalations.status.${escalation.status}`)}
              </span>
            </div>
            <p className="dsh-deps-settings__escalationcause">{escalation.cause}</p>
            <p className="dsh-deps-settings__escalationmeta">
              {props.t('escalations.occurrence', {
                time: formatLocalDateTime(escalation.occurrenceAt) ?? escalation.occurrenceAt,
              })}
            </p>
            <p className="dsh-deps-settings__escalationmeta">
              {props.t('escalations.key', { key: escalation.key })}
            </p>
            {escalation.url !== null && escalation.url !== '' ? (
              <a
                className="dsh-deps-settings__link"
                href={escalation.url}
                target="_blank"
                rel="noreferrer"
              >
                {escalation.url}
              </a>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  )
}

/** Settings page registered in the Dependencies bundle component's Configure page. */
export function DependenciesSettingsPage(props: DependenciesSettingsProps): ReactNode {
  const t = props.t ?? fallbackTranslate
  const form = props.form
  const state = form?.state
  const stableRevision = state?.revision
  const stableStatus = state?.status
  const [draft, setDraft] = useState<SettingsDraft>(() => draftFromValues(state?.value))
  const [statusState, setStatusState] = useState<StatusState>({ phase: 'loading' })
  const [reloadToken, setReloadToken] = useState(0)
  const [saving, setSaving] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [saved, setSaved] = useState(false)
  const [failed, setFailed] = useState(false)
  const [confirmFailed, setConfirmFailed] = useState(false)
  const lastRevision = useRef<number | undefined | symbol>(Symbol('initial'))
  const id = useId()

  useEffect(() => {
    if (lastRevision.current === stableRevision) return
    lastRevision.current = stableRevision
    setDraft((current) => {
      if (statusState.phase === 'ready') {
        const repositories = statusState.data.repositories
        if (!sameSettings(current, state?.value, repositories)) return current
      }
      return draftFromValues(state?.value)
    })
    setFailed(false)
    setConfirmFailed(false)
  }, [stableRevision, stableStatus])

  useEffect(() => {
    if (props.view === 'summary') return
    let cancelled = false
    setStatusState((current) => (current.phase === 'ready' ? current : { phase: 'loading' }))
    void fetchStatus().then(
      (data) => {
        if (!cancelled) setStatusState({ phase: 'ready', data })
      },
      (error: unknown) => {
        if (!cancelled) {
          setStatusState({
            phase: 'error',
            message: error instanceof Error ? error.message : String(error),
          })
        }
      },
    )
    return () => {
      cancelled = true
    }
  }, [reloadToken, props.view])

  if (props.view === 'summary') return t('summary')
  if (form === undefined || state === undefined || form.mutate === undefined) {
    return (
      <div className="dsh-deps-settings">
        <style>{CSS}</style>
        <p className="dsh-deps-settings__note" role="status">
          {t('unavailable')}
        </p>
      </div>
    )
  }
  if (stableStatus === 'loading') {
    return (
      <div className="dsh-deps-settings">
        <style>{CSS}</style>
        <p className="dsh-deps-settings__note" role="status">
          {t('loading')}
        </p>
      </div>
    )
  }
  if (stableStatus === 'unavailable') {
    return (
      <div className="dsh-deps-settings">
        <style>{CSS}</style>
        <p className="dsh-deps-settings__note" role="status">
          {t('unavailable')}
        </p>
      </div>
    )
  }
  if (statusState.phase === 'loading') {
    return (
      <div className="dsh-deps-settings">
        <style>{CSS}</style>
        <p className="dsh-deps-settings__note" role="status">
          {t('statusLoading')}
        </p>
      </div>
    )
  }
  if (statusState.phase === 'error') {
    return (
      <div className="dsh-deps-settings">
        <style>{CSS}</style>
        <div className="dsh-deps-settings__banner dsh-deps-settings__banner--error" role="alert">
          <strong>{t('statusError')}</strong>
          <span>{statusState.message}</span>
        </div>
        <div className="dsh-deps-settings__actions">
          <button
            type="button"
            className="dsh-deps-settings__button"
            onClick={() => {
              setReloadToken((token) => token + 1)
            }}
          >
            {t('retry')}
          </button>
        </div>
      </div>
    )
  }

  const repositories = statusState.data.repositories
  const settings = readSettings(state.value)
  const selected = effectiveSelection(draft, repositories, settings.repositories)
  const selectedSet = new Set(selected)
  const writable = state.writable !== false
  const disabled = saving || confirming || !writable
  const dirty = !sameSettings(draft, state.value, repositories)
  const invalidFrequency = settings.invalidFrequency && draft.frequency === settings.frequency
  const nextRun = formatLocalDateTime(statusState.data.nextRunAt)
  const freqId = `${id}-frequency`
  const frequencyErrorId = `${freqId}-error`
  const frequencyHintId = `${freqId}-hint`
  const repositoriesTitleId = `${id}-repositories-title`
  const escalationsTitleId = `${id}-escalations-title`

  const gitRepositories = repositories.filter((repository) => repository.isGit)
  const nonGitRepositories = repositories.filter((repository) => !repository.isGit)
  const groups: Array<{
    readonly workspaceId: string
    readonly title: string
    readonly repositories: DependenciesRepository[]
  }> = []
  for (const repository of gitRepositories) {
    const key = repository.workspaceId !== '' ? repository.workspaceId : repository.title
    const group = groups.find((entry) => entry.workspaceId === key)
    if (group === undefined) {
      groups.push({
        workspaceId: key,
        title: repository.title,
        repositories: [repository],
      })
    } else {
      group.repositories.push(repository)
    }
  }

  const mutate = form.mutate
  const save = async (): Promise<void> => {
    const ops = buildSettingsOps(draft, state.value, repositories)
    if (ops.length === 0) return
    setSaving(true)
    setSaved(false)
    setFailed(false)
    setConfirmFailed(false)
    try {
      const accepted = await mutate(ops, state.revision)
      if (accepted === true) {
        setSaved(true)
        setReloadToken((token) => token + 1)
      } else {
        setFailed(true)
      }
    } catch {
      setFailed(true)
    } finally {
      setSaving(false)
    }
  }

  const confirmStandalone = async (): Promise<void> => {
    const confirmationId = statusState.data.placement.confirmationId
    if (confirmationId === null) return
    setConfirming(true)
    setSaved(false)
    setFailed(false)
    setConfirmFailed(false)
    try {
      const accepted = await mutate(confirmStandaloneOps(confirmationId), state.revision)
      if (accepted === true) {
        setReloadToken((token) => token + 1)
      } else {
        setConfirmFailed(true)
      }
    } catch {
      setConfirmFailed(true)
    } finally {
      setConfirming(false)
    }
  }

  const cancel = (): void => {
    setDraft(draftFromValues(state.value))
    setSaved(false)
    setFailed(false)
    setConfirmFailed(false)
  }

  const onDraftChange = (): void => {
    setSaved(false)
    setFailed(false)
    setConfirmFailed(false)
  }

  const renderRepository = (repository: DependenciesRepository, rowIndex: number): ReactNode => {
    const rowId = `${id}-repo-${rowIndex}`
    const gitSelected = repository.isGit && selectedSet.has(repository.id)
    const meta = repository.isGit
      ? `${repository.path} · ${t('repo.git')} · ${gitSelected ? t('repo.selected') : t('repo.notSelected')}`
      : t('repo.notGit')
    return (
      <label
        key={repository.id}
        className="dsh-deps-settings__repo"
        data-disabled={repository.isGit ? undefined : 'true'}
        data-repo-id={repository.id}
      >
        <input
          type="checkbox"
          className="dsh-deps-settings__checkbox"
          data-repo-id={repository.id}
          checked={gitSelected}
          disabled={disabled || !repository.isGit}
          aria-describedby={`${rowId}-meta`}
          onChange={(event) => {
            if (!repository.isGit) return
            setDraft((current) =>
              toggleRepository(
                current,
                state.value,
                repositories,
                repository.id,
                event.target.checked,
              ),
            )
            onDraftChange()
          }}
        />
        <span className="dsh-deps-settings__repotext">
          <span className="dsh-deps-settings__reponame">{repository.title}</span>
          <span id={`${rowId}-meta`} className="dsh-deps-settings__repometa">
            {meta}
          </span>
        </span>
      </label>
    )
  }

  return (
    <div className="dsh-deps-settings">
      <style>{CSS}</style>
      <PlacementBanner
        placement={statusState.data.placement}
        t={t}
        disabled={disabled}
        confirming={confirming}
        onConfirm={() => {
          void confirmStandalone()
        }}
      />

      <section className="dsh-deps-settings__card" aria-labelledby={repositoriesTitleId}>
        <div className="dsh-deps-settings__cardhead">
          <h2 id={repositoriesTitleId} className="dsh-deps-settings__cardtitle">
            {t('repositories')}
          </h2>
          <button
            type="button"
            className="dsh-deps-settings__linkbutton"
            disabled={disabled || selected.length === 0}
            onClick={() => {
              setDraft((current) => clearSelection(current))
              onDraftChange()
            }}
          >
            {t('clearAll')}
          </button>
        </div>
        {repositories.length === 0 ? (
          <p className="dsh-deps-settings__empty" role="status">
            {t('repos.empty')}
          </p>
        ) : null}
        {groups.map((group) => (
          <div
            key={group.workspaceId}
            className="dsh-deps-settings__group"
            data-workspace-id={group.workspaceId}
          >
            <div className="dsh-deps-settings__grouphead">
              {`${group.title} · ${t(
                `repositoryCount.${repositoryCountForm(group.repositories.length)}`,
                {
                  count: group.repositories.length,
                },
              )}`}
            </div>
            {group.repositories.map((repository) =>
              renderRepository(repository, repositories.indexOf(repository)),
            )}
          </div>
        ))}
        {nonGitRepositories.length > 0 ? (
          <div className="dsh-deps-settings__group" data-workspace-id="__no-git">
            <div className="dsh-deps-settings__grouphead">{t('repos.noGitGroup')}</div>
            {nonGitRepositories.map((repository) =>
              renderRepository(repository, repositories.indexOf(repository)),
            )}
          </div>
        ) : null}
      </section>

      <section className="dsh-deps-settings__card" aria-labelledby={`${freqId}-label`}>
        <div className="dsh-deps-settings__schedule">
          <div className="dsh-deps-settings__scheduletext">
            <label id={`${freqId}-label`} className="dsh-deps-settings__label" htmlFor={freqId}>
              {t('frequency')}
            </label>
            <p id={frequencyHintId} className="dsh-deps-settings__hint">
              {t('frequencyHint')}
            </p>
          </div>
          <select
            id={freqId}
            className="dsh-deps-settings__select"
            value={draft.frequency}
            disabled={disabled}
            aria-invalid={invalidFrequency}
            aria-describedby={
              invalidFrequency ? `${frequencyHintId} ${frequencyErrorId}` : frequencyHintId
            }
            onChange={(event) => {
              const next = event.target.value
              if (next !== 'weekly' && next !== 'biweekly' && next !== 'monthly') return
              setDraft((current) => ({ ...current, frequency: next }))
              onDraftChange()
            }}
          >
            {FREQUENCIES.map((frequency) => (
              <option key={frequency} value={frequency}>
                {t(`frequency.${frequency}`)}
              </option>
            ))}
          </select>
        </div>
        {invalidFrequency ? (
          <p
            id={frequencyErrorId}
            className="dsh-deps-settings__error dsh-deps-settings__scheduleerror"
            role="alert"
          >
            {t('error.frequency')}
          </p>
        ) : null}
      </section>

      <p className="dsh-deps-settings__note">{t('note')}</p>

      <EscalationsCard
        titleId={escalationsTitleId}
        escalations={statusState.data.escalations}
        t={t}
      />

      {!writable ? (
        <p className="dsh-deps-settings__note" role="status">
          {t('readOnly')}
        </p>
      ) : null}
      {saved ? (
        <p className="dsh-deps-settings__ok" role="status">
          {t('saved')}
        </p>
      ) : null}
      {failed ? (
        <p className="dsh-deps-settings__error" role="alert">
          {t('saveFailed')}
        </p>
      ) : null}
      {confirmFailed ? (
        <p className="dsh-deps-settings__error" role="alert">
          {t('confirmFailed')}
        </p>
      ) : null}

      <div className="dsh-deps-settings__actions">
        <button
          type="button"
          className="dsh-deps-settings__button dsh-deps-settings__button--primary"
          disabled={disabled || !dirty}
          onClick={() => {
            void save()
          }}
        >
          {saving ? t('saving') : t('save')}
        </button>
        <button
          type="button"
          className="dsh-deps-settings__button dsh-deps-settings__button--ghost"
          disabled={disabled || !dirty}
          onClick={cancel}
        >
          {t('cancel')}
        </button>
        {nextRun !== null ? (
          <span className="dsh-deps-settings__next">{t('nextRun', { time: nextRun })}</span>
        ) : null}
      </div>
    </div>
  )
}
