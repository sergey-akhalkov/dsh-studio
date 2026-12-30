/** Owner consent approval card and active spawn-access chip for root-session tools. */
import type { ReactNode } from 'react'
import { useEffect, useRef, useState } from 'react'

const NS = 'dsh-studio-session-tools'
const QUESTION_ID = 'root-session-spawn-consent'
const OWNER_ACCESS_API = '/api/plugins/dsh-studio-session-tools/owner-access'
const OWNER_ACCESS_REVOKE_API = `${OWNER_ACCESS_API}/revoke`

type Translate = (key: string) => string
type LocalizedText = { readonly en: string; readonly [locale: string]: string }

const EN: Record<string, string> = {
  'warning.label': 'Risks',
  'warning.title': 'Starting new sessions',
  'warning.detail':
    'Approving lets this session start up to 3 new sessions in the selected workspace on the selected PC within 10 minutes, with at most 2 active at once. New sessions inherit no spawn access and cannot ask for it. You can revoke access at any time; existing sessions keep running.',
  'chip.title': 'Spawn access',
  'chip.remaining': 'Remaining',
  'chip.usage': 'Launches',
  'details.target': 'Target',
  'details.expires': 'Expires in',
  'details.limits': 'Limits',
  'details.limitTotal': 'Up to 3 launches',
  'details.limitActive': 'Up to 2 active sessions',
  'details.limitDuration': '10 minutes',
  'details.descendants': 'New sessions get no spawn access and cannot delegate.',
  'details.revoke': 'Revoke access',
  'details.revoking': 'Revoking…',
  'details.nodeLocal': 'This PC',
  'status.pollError': 'Access status is unavailable.',
  'status.revokeError': 'Could not revoke access.',
  'status.retry': 'Retry',
}

const RU: Record<string, string> = {
  'warning.label': 'Риски',
  'warning.title': 'Запуск новых сессий',
  'warning.detail':
    'Разрешая доступ, вы позволяете этой сессии запускать до 3 новых сессий в выбранной рабочей области на выбранном ПК в течение 10 минут, не более 2 активных одновременно. Новые сессии не получают доступ к запуску и не могут его запрашивать. Доступ можно отозвать в любой момент; уже запущенные сессии продолжат работу.',
  'chip.title': 'Доступ к запуску',
  'chip.remaining': 'Осталось',
  'chip.usage': 'Запуски',
  'details.target': 'Цель',
  'details.expires': 'Истекает через',
  'details.limits': 'Лимиты',
  'details.limitTotal': 'До 3 запусков',
  'details.limitActive': 'До 2 активных сессий',
  'details.limitDuration': '10 минут',
  'details.descendants':
    'Новые сессии не получают доступ к запуску и не могут передавать его дальше.',
  'details.revoke': 'Отозвать доступ',
  'details.revoking': 'Отзыв…',
  'details.nodeLocal': 'Этот компьютер',
  'status.pollError': 'Не удалось проверить статус доступа.',
  'status.revokeError': 'Не удалось отозвать доступ.',
  'status.retry': 'Повторить',
}

export const inject = ['slots', 'locale']

interface ClientSlotOptions {
  readonly name: string
  readonly id?: string
  readonly priority?: number
  readonly order?: number
  readonly locale?: string
  readonly inject?: (sessionId: string) => Record<string, unknown>
  readonly select?: (input: {
    readonly pendingInteraction: unknown
    readonly sessionId?: string
  }) => unknown
}

interface ClientContext {
  readonly effect?: (callback: () => () => void, label?: string) => unknown
  readonly locale: {
    register(
      namespace: string,
      localeOrLocales: string | Record<string, Record<string, string>>,
      dictionary?: Record<string, string>,
    ): () => void
    resolveText(text: LocalizedText): string
    bind?(namespace: string): Translate
  }
  readonly slots: {
    inject(name: string, callback: () => () => void): () => void
    register(options: ClientSlotOptions, component: (props: never) => ReactNode): () => void
  }
}

interface QuestionOptionLike {
  readonly label: string
  readonly description?: string
}

interface QuestionIntentLike {
  readonly kind: string
  readonly approve: string
  readonly reject: string
  readonly remember?: unknown
  readonly subject?: unknown
  readonly display?: {
    readonly question?: LocalizedText
    readonly detail?: LocalizedText
    readonly approve?: LocalizedText
  }
}

interface QuestionItemLike {
  readonly id: string
  readonly question: string
  readonly detail?: string
  readonly options?: readonly QuestionOptionLike[]
  readonly multiSelect?: boolean
  readonly intent?: QuestionIntentLike
}

interface QuestionPendingLike {
  readonly kind?: string
  readonly key?: string
  readonly questions?: readonly QuestionItemLike[]
  snapshot?(): { readonly channel: string; readonly closed: boolean }
  answer?(answer: {
    readonly answers: readonly { readonly id: string; readonly selected: readonly string[] }[]
  }): Promise<void>
}

export interface MatchedOwnerConsent {
  readonly pending: QuestionPendingLike
  readonly item: QuestionItemLike
  readonly intent: QuestionIntentLike
}

export function selectOwnerConsent(pendingInteraction: unknown): MatchedOwnerConsent | null {
  if (typeof pendingInteraction !== 'object' || pendingInteraction === null) return null
  const pending = pendingInteraction as QuestionPendingLike
  if (
    pending.kind !== 'question' ||
    !Array.isArray(pending.questions) ||
    pending.questions.length !== 1
  ) {
    return null
  }
  const item = pending.questions[0]
  if (item === undefined || item.id !== QUESTION_ID || item.intent?.kind !== 'approval') return null
  return { pending, item, intent: item.intent }
}

function fallbackTranslate(key: string): string {
  return EN[key] ?? key
}

function answerQuestion(
  pending: QuestionPendingLike,
  item: QuestionItemLike,
  label: string,
): Promise<void> {
  if (typeof pending.answer !== 'function') {
    return Promise.reject(new Error('owner consent question is not answerable'))
  }
  return pending.answer({ answers: [{ id: item.id, selected: [label] }] })
}

export function ownerConsentCardProps(input: {
  readonly matched: MatchedOwnerConsent
  readonly resolveText?: (text: LocalizedText) => string
  readonly t?: Translate
}): Record<string, unknown> {
  const { matched, resolveText } = input
  const t = input.t ?? fallbackTranslate
  const { pending, item, intent } = matched
  const display = intent.display
  const title =
    display?.question === undefined
      ? item.question
      : (resolveText?.(display.question) ?? display.question.en)
  const description =
    item.detail === undefined
      ? undefined
      : display?.detail === undefined
        ? item.detail
        : (resolveText?.(display.detail) ?? display.detail.en)
  const allowLabel =
    display?.approve === undefined
      ? intent.approve
      : (resolveText?.(display.approve) ?? display.approve.en)
  return {
    requestKey: pending.key,
    warning: {
      label: t('warning.label'),
      title: t('warning.title'),
      detail: t('warning.detail'),
    },
    title,
    ...(description === undefined ? {} : { description }),
    allowLabel,
    canAnswer: () => {
      const snapshot = pending.snapshot?.()
      return snapshot !== undefined && snapshot.channel !== 'none' && !snapshot.closed
    },
    onAllow: () => answerQuestion(pending, item, intent.approve),
    onReject: () => answerQuestion(pending, item, intent.reject),
  }
}

export function OwnerConsentApproval({
  matched,
  resolveText,
  renderFactorySlot,
  t,
}: {
  readonly matched: MatchedOwnerConsent
  readonly resolveText?: (text: LocalizedText) => string
  readonly renderFactorySlot?: (name: string, props: Record<string, unknown>) => ReactNode
  readonly t?: Translate
}): ReactNode {
  if (typeof renderFactorySlot !== 'function') return null
  return renderFactorySlot(
    'conversation.approval.card',
    ownerConsentCardProps({
      matched,
      ...(resolveText === undefined ? {} : { resolveText }),
      ...(t === undefined ? {} : { t }),
    }),
  )
}

export interface OwnerAccessGrantView {
  readonly sessionId: string
  readonly expiresAt: number
  readonly remainingMs: number
  readonly totalSpawns: number
  readonly reservedSpawns: number
  readonly maxTotalSpawns: number
  readonly maxActiveChildren: number
  readonly allowedNodeIds: readonly string[]
  readonly allowedWorkspaceIds: readonly string[]
  readonly remainingDepth: number
  readonly nodeLabel?: string
  readonly workspaceTitle?: string
}

export interface OwnerAccessUiState {
  readonly grant: OwnerAccessGrantView | null
  readonly remainingMs: number
  readonly error: 'poll' | 'revoke' | null
  readonly revoking: boolean
}

export type OwnerAccessFetcher = (
  input: string,
  init: {
    readonly method: string
    readonly credentials: 'same-origin'
    readonly headers: Record<string, string>
    readonly body?: string
  },
) => Promise<{
  readonly ok: boolean
  readonly status: number
  json(): Promise<unknown>
}>

export interface OwnerAccessPollerOptions {
  readonly sessionId: string
  readonly fetcher?: OwnerAccessFetcher
  readonly onChange?: (state: OwnerAccessUiState) => void
  readonly intervalMs?: number
  readonly tickMs?: number
  readonly now?: () => number
  readonly isHidden?: () => boolean
  readonly subscribeVisibility?: (listener: () => void) => () => void
}

export interface OwnerAccessPoller {
  start(): void
  refresh(): Promise<void>
  revoke(): Promise<void>
  retry(): Promise<void>
  dispose(): void
  snapshot(): OwnerAccessUiState
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string')
}

function parseOwnerAccessGrant(value: unknown): OwnerAccessGrantView | null {
  if (!isRecord(value)) return null
  if (
    typeof value.sessionId !== 'string' ||
    typeof value.expiresAt !== 'number' ||
    typeof value.remainingMs !== 'number' ||
    typeof value.totalSpawns !== 'number' ||
    typeof value.reservedSpawns !== 'number' ||
    typeof value.maxTotalSpawns !== 'number' ||
    typeof value.maxActiveChildren !== 'number' ||
    typeof value.remainingDepth !== 'number' ||
    !isStringArray(value.allowedNodeIds) ||
    !isStringArray(value.allowedWorkspaceIds)
  ) {
    return null
  }
  return {
    sessionId: value.sessionId,
    expiresAt: value.expiresAt,
    remainingMs: Math.max(0, value.remainingMs),
    totalSpawns: value.totalSpawns,
    reservedSpawns: value.reservedSpawns,
    maxTotalSpawns: value.maxTotalSpawns,
    maxActiveChildren: value.maxActiveChildren,
    allowedNodeIds: [...value.allowedNodeIds],
    allowedWorkspaceIds: [...value.allowedWorkspaceIds],
    remainingDepth: value.remainingDepth,
    ...(typeof value.nodeLabel === 'string' ? { nodeLabel: value.nodeLabel } : {}),
    ...(typeof value.workspaceTitle === 'string' ? { workspaceTitle: value.workspaceTitle } : {}),
  }
}

export function ownerAccessUrl(sessionId: string): string {
  return `${OWNER_ACCESS_API}?sessionId=${encodeURIComponent(sessionId)}`
}

export function ownerAccessRevokeUrl(): string {
  return OWNER_ACCESS_REVOKE_API
}

export function formatRemaining(remainingMs: number): string {
  const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1000))
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

const EMPTY_STATE: OwnerAccessUiState = {
  grant: null,
  remainingMs: 0,
  error: null,
  revoking: false,
}

export function createOwnerAccessPoller(options: OwnerAccessPollerOptions): OwnerAccessPoller {
  const fetcher: OwnerAccessFetcher =
    options.fetcher ??
    ((input, init) => {
      const globalFetch = globalThis.fetch
      if (typeof globalFetch !== 'function') {
        return Promise.reject(new Error('fetch is unavailable'))
      }
      return globalFetch(input, init) as ReturnType<OwnerAccessFetcher>
    })
  const now = options.now ?? Date.now
  const intervalMs = options.intervalMs ?? 2_000
  const tickMs = options.tickMs ?? 1_000
  const isHidden = options.isHidden ?? (() => false)
  const subscribeVisibility =
    options.subscribeVisibility ??
    ((listener: () => void) => {
      if (typeof document === 'undefined') return () => undefined
      document.addEventListener('visibilitychange', listener)
      return () => document.removeEventListener('visibilitychange', listener)
    })
  let active = false
  let timer: ReturnType<typeof setInterval> | undefined
  let unsubscribe: (() => void) | undefined
  let grant: OwnerAccessGrantView | null = null
  let receivedAt = 0
  let remainingAtReceive = 0
  let error: OwnerAccessUiState['error'] = null
  let revoking = false
  let requestSeq = 0
  let lastPollAt = 0

  const buildState = (): OwnerAccessUiState => {
    let remainingMs = 0
    if (grant !== null) {
      remainingMs = Math.max(0, remainingAtReceive - Math.max(0, now() - receivedAt))
      if (remainingMs <= 0) {
        grant = null
        error = null
      }
    }
    return {
      grant: grant === null ? null : { ...grant },
      remainingMs,
      error,
      revoking,
    }
  }

  const emit = (): void => {
    options.onChange?.(buildState())
  }

  const refresh = async (): Promise<void> => {
    if (!active) return
    requestSeq += 1
    const seq = requestSeq
    lastPollAt = now()
    try {
      const response = await fetcher(ownerAccessUrl(options.sessionId), {
        method: 'GET',
        credentials: 'same-origin',
        headers: { accept: 'application/json' },
      })
      const body = await response.json().catch(() => undefined)
      if (!active || seq !== requestSeq) return
      if (!response.ok || !isRecord(body) || body.ok !== true) {
        throw new Error('owner access request failed')
      }
      if (body.grant === null || body.grant === undefined) {
        grant = null
        error = null
      } else {
        const parsed = parseOwnerAccessGrant(body.grant)
        if (parsed === null) throw new Error('owner access response is invalid')
        grant = parsed
        receivedAt = now()
        remainingAtReceive = parsed.remainingMs
        error = null
      }
      emit()
    } catch {
      if (!active || seq !== requestSeq) return
      error = 'poll'
      emit()
    }
  }

  const revoke = async (): Promise<void> => {
    if (!active || grant === null || revoking) return
    revoking = true
    emit()
    try {
      const response = await fetcher(ownerAccessRevokeUrl(), {
        method: 'POST',
        credentials: 'same-origin',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: options.sessionId }),
      })
      const body = await response.json().catch(() => undefined)
      if (!active) return
      if (!response.ok || !isRecord(body) || body.ok !== true) {
        throw new Error('owner access revoke failed')
      }
      revoking = false
      if (body.revoked === true) {
        requestSeq += 1
        grant = null
        error = null
        emit()
      } else {
        error = null
        emit()
        await refresh()
      }
    } catch {
      if (!active) return
      revoking = false
      error = 'revoke'
      emit()
    }
  }

  const tick = (): void => {
    if (!active || isHidden()) return
    emit()
    if (now() - lastPollAt >= intervalMs) void refresh()
  }

  const visibilityListener = (): void => {
    if (!active || isHidden()) return
    void refresh()
  }

  return {
    start() {
      if (active) return
      active = true
      lastPollAt = now()
      unsubscribe = subscribeVisibility(visibilityListener)
      timer = setInterval(tick, tickMs)
      void refresh()
    },
    refresh,
    revoke,
    async retry() {
      if (error === 'revoke') return await revoke()
      return await refresh()
    },
    dispose() {
      if (!active) return
      active = false
      requestSeq += 1
      if (timer !== undefined) {
        clearInterval(timer)
        timer = undefined
      }
      unsubscribe?.()
      unsubscribe = undefined
    },
    snapshot: buildState,
  }
}

const CSS = `
.dsh-owner-access-dock {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary);
}
.dsh-owner-access-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 10px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  cursor: pointer;
  font: inherit;
}
.dsh-owner-access-chip:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}
.dsh-owner-access-chip:focus-visible,
.dsh-owner-access-popover button:focus-visible {
  outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
}
.dsh-owner-access-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--dsw-alias-state-success-primary, #3fb950);
  flex: none;
}
.dsh-owner-access-chip[data-stale="true"] .dsh-owner-access-dot {
  background: var(--dsw-alias-state-warn-label, #d29922);
}
.dsh-owner-access-sep {
  color: var(--dsw-alias-label-tertiary);
}
.dsh-owner-access-popover {
  position: absolute;
  right: 0;
  bottom: calc(100% + 8px);
  z-index: 30;
  width: 280px;
  padding: 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md, 10px);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  box-shadow: var(--dsw-shadow-popover, 0 8px 24px rgba(0, 0, 0, 0.28));
  font-size: 12px;
  line-height: 18px;
}
.dsh-owner-access-popover-title {
  font-weight: 600;
  font-size: 13px;
  margin-bottom: 8px;
}
.dsh-owner-access-row {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  margin: 4px 0;
}
.dsh-owner-access-label {
  color: var(--dsw-alias-label-secondary);
}
.dsh-owner-access-note {
  margin: 8px 0;
  color: var(--dsw-alias-label-secondary);
}
.dsh-owner-access-error {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--dsw-alias-state-warn-label, #d29922);
}
.dsh-owner-access-link {
  border: 0;
  padding: 0;
  background: none;
  color: var(--dsw-alias-state-business-primary);
  cursor: pointer;
  font: inherit;
  text-decoration: underline;
}
.dsh-owner-access-revoke {
  width: 100%;
  margin-top: 8px;
  height: 30px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-sm, 6px);
  background: var(--dsw-alias-bg-module-platform, transparent);
  color: var(--dsw-alias-state-warn-label, #d29922);
  cursor: pointer;
  font: inherit;
}
.dsh-owner-access-revoke:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
}
.dsh-owner-access-revoke:disabled {
  opacity: 0.6;
  cursor: default;
}
`

export function OwnerAccessDock({
  sessionId,
  t,
}: {
  readonly sessionId?: string
  readonly t?: Translate
}): ReactNode {
  const translate = t ?? fallbackTranslate
  const [view, setView] = useState<{
    readonly sessionId: string
    readonly state: OwnerAccessUiState
  }>({
    sessionId: sessionId ?? '',
    state: EMPTY_STATE,
  })
  const [open, setOpen] = useState(false)
  const pollerRef = useRef<OwnerAccessPoller | null>(null)
  useEffect(() => {
    if (sessionId === undefined) return
    setOpen(false)
    setView({ sessionId, state: EMPTY_STATE })
    const poller = createOwnerAccessPoller({
      sessionId,
      onChange: (state) => setView({ sessionId, state }),
    })
    pollerRef.current = poller
    poller.start()
    return () => {
      poller.dispose()
      if (pollerRef.current === poller) pollerRef.current = null
    }
  }, [sessionId])
  if (sessionId === undefined) return null
  const state = view.sessionId === sessionId ? view.state : EMPTY_STATE
  const { grant, remainingMs, error, revoking } = state
  if (grant === null) return null
  const nodeLabel =
    grant.allowedNodeIds.length === 1 && grant.allowedNodeIds[0] === 'local'
      ? translate('details.nodeLocal')
      : (grant.nodeLabel ?? grant.allowedNodeIds.join(', '))
  const workspaceLabel = grant.workspaceTitle ?? grant.allowedWorkspaceIds.join(', ')
  const remainingText = formatRemaining(remainingMs)
  const stale = error !== null
  const retry = (): void => {
    void pollerRef.current?.retry()
  }
  return (
    <div className="dsh-owner-access-dock">
      <style>{CSS}</style>
      <button
        type="button"
        className="dsh-owner-access-chip"
        data-stale={stale ? 'true' : 'false'}
        aria-label={`${translate('chip.title')}: ${remainingText}`}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="dsh-owner-access-dot" aria-hidden="true" />
        <span>{remainingText}</span>
        <span className="dsh-owner-access-sep" aria-hidden="true">
          ·
        </span>
        <span>
          {translate('chip.usage')} {grant.totalSpawns}/{grant.maxTotalSpawns}
        </span>
      </button>
      {error !== null && (
        <span className="dsh-owner-access-error" role="alert">
          <span>{translate(error === 'revoke' ? 'status.revokeError' : 'status.pollError')}</span>
          <button type="button" className="dsh-owner-access-link" onClick={retry}>
            {translate('status.retry')}
          </button>
        </span>
      )}
      {open && (
        <div
          className="dsh-owner-access-popover"
          role="dialog"
          aria-label={translate('chip.title')}
        >
          <div className="dsh-owner-access-popover-title">{translate('chip.title')}</div>
          <div className="dsh-owner-access-row">
            <span className="dsh-owner-access-label">{translate('details.target')}</span>
            <span>
              {workspaceLabel} · {nodeLabel}
            </span>
          </div>
          <div className="dsh-owner-access-row">
            <span className="dsh-owner-access-label">{translate('details.expires')}</span>
            <span>{remainingText}</span>
          </div>
          <div className="dsh-owner-access-row">
            <span className="dsh-owner-access-label">{translate('details.limits')}</span>
            <span>
              {translate('details.limitTotal')} · {translate('details.limitActive')} ·{' '}
              {translate('details.limitDuration')}
            </span>
          </div>
          <p className="dsh-owner-access-note">{translate('details.descendants')}</p>
          <button
            type="button"
            className="dsh-owner-access-revoke"
            disabled={revoking}
            onClick={() => {
              void pollerRef.current?.revoke()
            }}
          >
            {revoking ? translate('details.revoking') : translate('details.revoke')}
          </button>
        </div>
      )}
    </div>
  )
}

export function apply(ctx: ClientContext): void {
  ctx.effect?.(() => ctx.locale.register(NS, { en: EN, ru: RU }), 'session tools: dictionaries')
  const registerComposer = (): (() => void) =>
    ctx.slots.register(
      {
        name: 'conversation.composer',
        priority: -1,
        locale: NS,
        select: ({ pendingInteraction }: { readonly pendingInteraction: unknown }) =>
          selectOwnerConsent(pendingInteraction),
        inject: () => ({
          resolveText: (text: LocalizedText) => ctx.locale.resolveText(text),
        }),
      } as never,
      OwnerConsentApproval as never,
    )
  const registerDock = (): (() => void) =>
    ctx.slots.register(
      {
        name: 'conversation.input.dock',
        id: 'dsh-studio-session-tools-owner-access',
        order: 40,
        locale: NS,
        inject: (sessionId: string) => ({ sessionId }),
      } as never,
      OwnerAccessDock as never,
    )
  if (typeof ctx.slots.inject === 'function') {
    ctx.slots.inject('conversation.composer', registerComposer)
    ctx.slots.inject('conversation.input.dock', registerDock)
  } else {
    registerComposer()
    registerDock()
  }
}
