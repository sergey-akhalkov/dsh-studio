/** Owner consent approval card and active spawn-access chip for root-session tools. */
import type { ReactNode } from 'react'
import { useEffect, useId, useRef, useState } from 'react'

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
  'details.close': 'Close',
  'details.expand': 'Details',
  'details.collapse': 'Collapse',
  'details.used': 'Used',
  'details.sessions': 'Spawned sessions',
  'details.sessionUntitled': 'New session',
  'details.openSession': 'Open session',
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
  'details.close': 'Закрыть',
  'details.expand': 'Подробнее',
  'details.collapse': 'Свернуть',
  'details.used': 'Использовано',
  'details.sessions': 'Заспавненные сессии',
  'details.sessionUntitled': 'Новая сессия',
  'details.openSession': 'Открыть сессию',
  'details.nodeLocal': 'Этот компьютер',
  'status.pollError': 'Не удалось проверить статус доступа.',
  'status.revokeError': 'Не удалось отозвать доступ.',
  'status.retry': 'Повторить',
}

export const inject = ['slots', 'locale', 'remote', 'sessions', 'uiSession']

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
  readonly get?: (name: string) => unknown
  readonly inject?: (
    services: readonly string[],
    callback: (scope: ClientContext) => void,
  ) => unknown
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

type OwnerConsentAnswer = {
  readonly answers: readonly { readonly id: string; readonly selected: readonly string[] }[]
}

type OwnerConsentNext = () => Promise<unknown>

interface OwnerConsentRequest {
  readonly questions?: readonly QuestionItemLike[]
  readonly signal?: AbortSignal
}

interface OwnerConsentRemote {
  $on(
    event: 'user-questions/request',
    listener: (this: unknown, request: OwnerConsentRequest, next: OwnerConsentNext) => unknown,
  ): () => void
}

interface OwnerConsentSessions {
  scopeOf(owner: unknown): string | undefined
}

interface OwnerConsentUiSession {
  registerPendingInteraction(
    precedence: (pending: OwnerConsentPending) => number,
  ): (pending: OwnerConsentPending, delegate: () => Promise<void>) => () => void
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

const OWNER_CONSENT_DELEGATED = Symbol('owner consent delegated')
let nextOwnerConsentKey = 0

interface OwnerConsentSnapshot {
  readonly state: 'open'
  readonly waitState: 'counting'
  readonly channel: 'waterfall' | 'none'
  readonly closed: boolean
}

interface OwnerConsentPending {
  readonly kind: 'question'
  readonly key: string
  readonly sessionId: string
  readonly questions: readonly QuestionItemLike[]
  readonly dismissal: 'cancel'
  snapshot(): OwnerConsentSnapshot
  getSnapshot(): OwnerConsentSnapshot
  subscribe(listener: () => void): () => void
  liveKeys(): readonly string[]
  answer(answer: OwnerConsentAnswer): Promise<void>
  dismiss(): Promise<void>
}

function questionError(code: 'ASK_ABORTED' | 'ASK_CANCELLED'): Error {
  return Object.assign(new Error(code), { name: 'UserQuestionError', code })
}

function deferred<T>(): {
  readonly promise: Promise<T>
  readonly resolve: (value: T | PromiseLike<T>) => void
  readonly reject: (reason?: unknown) => void
} {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve
    reject = onReject
  })
  return { promise, resolve, reject }
}

function createOwnerConsentPending(
  sessionId: string,
  questions: readonly QuestionItemLike[],
  signal: AbortSignal | undefined,
): {
  readonly pending: OwnerConsentPending
  readonly result: Promise<OwnerConsentAnswer>
  delegate(): void
  isDelegation(error: unknown): boolean
} {
  const key = `question:owner-consent:${sessionId}:${++nextOwnerConsentKey}`
  const completion = deferred<OwnerConsentAnswer>()
  const listeners = new Set<() => void>()
  let settled = false
  let snapshot: OwnerConsentSnapshot = {
    state: 'open',
    waitState: 'counting',
    channel: 'waterfall',
    closed: false,
  }

  function notify(): void {
    for (const listener of [...listeners]) listener()
  }

  function finish(settle: () => void): void {
    if (settled) throw new Error(`pending owner consent ${key} is already settled`)
    settled = true
    signal?.removeEventListener('abort', abort)
    snapshot = { ...snapshot, channel: 'none' }
    notify()
    settle()
  }

  function abort(): void {
    if (settled) return
    finish(() => completion.reject(questionError('ASK_ABORTED')))
  }

  function settle(action: () => void): Promise<void> {
    try {
      finish(action)
      return Promise.resolve()
    } catch (error) {
      return Promise.reject(error)
    }
  }

  const pending: OwnerConsentPending = {
    kind: 'question',
    key,
    sessionId,
    questions,
    dismissal: 'cancel',
    snapshot: () => snapshot,
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    liveKeys: () => [key],
    answer: (answer) => settle(() => completion.resolve(answer)),
    dismiss: () => settle(() => completion.reject(questionError('ASK_CANCELLED'))),
  }

  signal?.addEventListener('abort', abort, { once: true })
  if (signal?.aborted === true) abort()

  return {
    pending,
    result: completion.promise,
    delegate() {
      if (!settled) finish(() => completion.reject(OWNER_CONSENT_DELEGATED))
    },
    isDelegation: (error) => error === OWNER_CONSENT_DELEGATED,
  }
}

function isOwnerConsentRequest(
  request: OwnerConsentRequest,
): request is OwnerConsentRequest & { readonly questions: readonly [QuestionItemLike] } {
  if (!Array.isArray(request.questions) || request.questions.length !== 1) return false
  const item = request.questions[0]
  return item !== undefined && item.id === QUESTION_ID && item.intent?.kind === 'approval'
}

async function answerOwnerConsent(
  sessions: OwnerConsentSessions,
  owner: unknown,
  request: OwnerConsentRequest,
  next: OwnerConsentNext,
  publish: (pending: OwnerConsentPending, delegate: () => Promise<void>) => () => void,
): Promise<unknown> {
  const sessionId = sessions.scopeOf(owner)
  if (sessionId === undefined || !isOwnerConsentRequest(request)) return await next()
  const pending = createOwnerConsentPending(sessionId, request.questions, request.signal)
  const completed = deferred<void>()
  const remove = publish(pending.pending, async () => {
    pending.delegate()
    await completed.promise
  })
  try {
    try {
      return await pending.result
    } catch (error) {
      if (pending.isDelegation(error)) return await next()
      throw error
    }
  } finally {
    remove()
    completed.resolve(undefined)
  }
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
  readonly spawnedSessions: readonly OwnerAccessSpawnedSession[]
}

export interface OwnerAccessSpawnedSession {
  readonly sessionId: string
  readonly nodeId: string
  readonly workspaceId: string
  readonly createdAt: number
}

export interface OwnerAccessSessionEntry {
  readonly sessionId: string
  readonly label: string
  readonly local: boolean
  readonly nodeLabel?: string
  readonly open?: () => void
}

export function ownerAccessSessionEntries(
  sessions: readonly OwnerAccessSpawnedSession[],
  options: {
    readonly openSession?: (sessionId: string) => void
    readonly resolveTitle?: (sessionId: string) => string | undefined
    readonly nodeLabel?: (nodeId: string) => string
    readonly t?: Translate
  } = {},
): readonly OwnerAccessSessionEntry[] {
  const translate = options.t ?? fallbackTranslate
  return sessions.map((session) => {
    const title = options.resolveTitle?.(session.sessionId)?.trim()
    const label =
      title !== undefined && title !== ''
        ? title
        : `${translate('details.sessionUntitled')} · ${session.sessionId.slice(-4)}`
    if (session.nodeId !== 'local') {
      return {
        sessionId: session.sessionId,
        label,
        local: false,
        nodeLabel: options.nodeLabel?.(session.nodeId) ?? session.nodeId,
      }
    }
    return {
      sessionId: session.sessionId,
      label,
      local: true,
      ...(options.openSession === undefined
        ? {}
        : { open: () => options.openSession?.(session.sessionId) }),
    }
  })
}

export function shouldAutoExpandOwnerAccess(
  previousError: 'poll' | 'revoke' | null,
  previousRevoking: boolean,
  error: 'poll' | 'revoke' | null,
  revoking: boolean,
): boolean {
  return (revoking && !previousRevoking) || (error !== null && error !== previousError)
}

export function shouldCloseOwnerAccessOnEscape(
  key: string,
  open: boolean,
  revoking: boolean,
): boolean {
  return key === 'Escape' && open && !revoking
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
  const rawSessions = value.spawnedSessions === undefined ? [] : value.spawnedSessions
  if (!Array.isArray(rawSessions)) return null
  const spawnedSessions: OwnerAccessSpawnedSession[] = []
  for (const raw of rawSessions) {
    if (
      !isRecord(raw) ||
      typeof raw.sessionId !== 'string' ||
      typeof raw.nodeId !== 'string' ||
      typeof raw.workspaceId !== 'string' ||
      typeof raw.createdAt !== 'number'
    ) {
      return null
    }
    spawnedSessions.push({
      sessionId: raw.sessionId,
      nodeId: raw.nodeId,
      workspaceId: raw.workspaceId,
      createdAt: raw.createdAt,
    })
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
    spawnedSessions,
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
  const isHidden =
    options.isHidden ??
    (() =>
      typeof document !== 'undefined' &&
      (document.visibilityState === 'hidden' || document.hidden === true))
  const subscribeVisibility =
    options.subscribeVisibility ??
    ((listener: () => void) => {
      if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') {
        return () => undefined
      }
      document.addEventListener('visibilitychange', listener)
      return () => document.removeEventListener('visibilitychange', listener)
    })
  let active = false
  let timer: ReturnType<typeof setInterval> | undefined
  let unsubscribe: (() => void) | undefined
  let grant: OwnerAccessGrantView | null = null
  let receivedAt = 0
  let remainingAtReceive = 0
  let pollError = false
  let revokeError = false
  let revoking = false
  let requestSeq = 0
  let lastPollAt = 0
  let inFlight: Promise<void> | undefined

  const buildState = (): OwnerAccessUiState => {
    let remainingMs = 0
    if (grant !== null) {
      remainingMs = Math.max(0, remainingAtReceive - Math.max(0, now() - receivedAt))
      if (remainingMs <= 0) {
        grant = null
        pollError = false
        revokeError = false
      }
    }
    return {
      grant: grant === null ? null : { ...grant },
      remainingMs,
      error: revokeError ? 'revoke' : pollError ? 'poll' : null,
      revoking,
    }
  }

  const emit = (): void => {
    options.onChange?.(buildState())
  }

  const refresh = async (): Promise<void> => {
    if (!active) return
    if (inFlight !== undefined) return await inFlight
    requestSeq += 1
    const seq = requestSeq
    lastPollAt = now()
    const run = (async () => {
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
        pollError = false
        if (body.grant === null || body.grant === undefined) {
          grant = null
          revokeError = false
        } else {
          const parsed = parseOwnerAccessGrant(body.grant)
          if (parsed === null) throw new Error('owner access response is invalid')
          grant = parsed
          receivedAt = now()
          remainingAtReceive = parsed.remainingMs
        }
        emit()
      } catch {
        if (!active || seq !== requestSeq) return
        pollError = true
        emit()
      }
    })()
    inFlight = run
    try {
      await run
    } finally {
      if (inFlight === run) inFlight = undefined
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
        inFlight = undefined
        grant = null
        pollError = false
        revokeError = false
        emit()
      } else {
        revokeError = false
        emit()
        await refresh()
      }
    } catch {
      if (!active) return
      revoking = false
      revokeError = true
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
      if (!isHidden()) void refresh()
    },
    refresh,
    revoke,
    async retry() {
      if (revokeError) return await revoke()
      return await refresh()
    },
    dispose() {
      if (!active) return
      active = false
      requestSeq += 1
      inFlight = undefined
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
  isolation: isolate;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  flex: none;
  width: calc(
    100% -
    var(--dsh-composer-side-clearance) -
    var(--dsh-composer-side-clearance) -
    var(--dsh-composer-dock-inset) -
    var(--dsh-composer-dock-inset) -
    var(--dsh-composer-dock-inset) -
    var(--dsh-composer-dock-inset)
  );
  max-width: calc(var(--dsh-composer-card-max-width) - 4 * var(--dsh-composer-dock-inset));
  margin: 0 auto;
  border: 0;
  --dsw-elevation-stroke-color: var(--dsw-alias-border-l1);
  border-radius: var(--dsw-radius-md, 10px);
  box-shadow: var(--dsw-elevation-panel);
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  line-height: 20px;
}
.dsh-owner-access-dock::before {
  position: absolute;
  z-index: -1;
  inset: 0;
  border-radius: inherit;
  background: var(--dsw-specific-menu);
  backdrop-filter: var(--dsw-menu-backdrop-filter);
  content: '';
  pointer-events: none;
}
.dsh-owner-access-head {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 36px;
  min-width: 0;
  padding: 4px 5px 4px 12px;
}
.dsh-owner-access-dot {
  width: 7px;
  height: 7px;
  flex: none;
  border-radius: 50%;
  background: var(--dsw-alias-state-success-primary, #3fb950);
  box-shadow: 0 0 0 2px rgba(63, 185, 80, 0.14);
}
.dsh-owner-access-dock[data-stale="true"] .dsh-owner-access-dot {
  background: var(--dsw-alias-state-warn-label, #d29922);
  box-shadow: 0 0 0 2px rgba(210, 153, 34, 0.14);
}
.dsh-owner-access-title {
  flex: none;
  font-size: 13px;
  line-height: 24px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}
.dsh-owner-access-meta {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12.5px;
  line-height: 20px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.dsh-owner-access-sep {
  color: var(--dsw-alias-label-tertiary);
}
.dsh-owner-access-spacer {
  flex: 1;
  min-width: 0;
}
.dsh-owner-access-toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
  height: 28px;
  min-height: 28px;
  padding: 0 8px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
}
.dsh-owner-access-toggle:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.dsh-owner-access-toggle:disabled {
  opacity: 0.55;
  cursor: default;
}
.dsh-owner-access-chevron {
  width: 13px;
  height: 13px;
  flex: none;
  transition: transform 140ms ease;
}
.dsh-owner-access-toggle[aria-expanded="true"] .dsh-owner-access-chevron {
  transform: rotate(180deg);
}
.dsh-owner-access-alert {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  padding: 0 12px 8px;
  color: var(--dsw-alias-state-warn-label, #d29922);
  font-size: 12px;
  line-height: 18px;
}
.dsh-owner-access-alert.is-danger {
  color: var(--dsw-alias-state-error-primary, #f08f8f);
}
.dsh-owner-access-link {
  border: 0;
  padding: 0;
  background: none;
  color: var(--dsw-alias-state-business-primary, var(--dsw-alias-link));
  cursor: pointer;
  font: inherit;
  text-decoration: underline;
  text-underline-offset: 2px;
}
.dsh-owner-access-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px 12px 10px;
  border-top: 1px solid var(--dsw-alias-border-l2);
}
.dsh-owner-access-details {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 4px 18px;
  margin: 0;
}
.dsh-owner-access-row {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
  margin: 0;
  font-size: 12px;
  line-height: 18px;
}
.dsh-owner-access-label {
  flex: none;
  width: 96px;
  color: var(--dsw-alias-label-tertiary);
}
.dsh-owner-access-value {
  min-width: 0;
  color: var(--dsw-alias-label-secondary);
  overflow-wrap: anywhere;
}
.dsh-owner-access-sessions {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding-top: 8px;
  border-top: 1px solid var(--dsw-alias-border-l2);
}
.dsh-owner-access-sessions-label {
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 18px;
}
.dsh-owner-access-session-link {
  align-self: flex-start;
  border: 0;
  border-radius: 6px;
  margin-left: -6px;
  padding: 2px 6px;
  background: none;
  color: var(--dsw-alias-state-business-primary, var(--dsw-alias-link));
  cursor: pointer;
  font: inherit;
  font-size: 12px;
  line-height: 20px;
  text-align: left;
  text-decoration: underline;
  text-underline-offset: 2px;
}
.dsh-owner-access-session-link:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}
.dsh-owner-access-session-remote {
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 20px;
}
.dsh-owner-access-note {
  margin: 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 18px;
}
.dsh-owner-access-foot {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  min-width: 0;
}
.dsh-owner-access-revoke {
  height: 28px;
  min-height: 28px;
  padding: 0 10px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 8px;
  background: transparent;
  color: var(--dsw-alias-state-error-primary, #f08f8f);
  cursor: pointer;
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
}
.dsh-owner-access-revoke:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
}
.dsh-owner-access-revoke:disabled {
  opacity: 0.6;
  cursor: default;
}
.dsh-owner-access-toggle:focus-visible,
.dsh-owner-access-revoke:focus-visible,
.dsh-owner-access-session-link:focus-visible,
.dsh-owner-access-link:focus-visible {
  outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
}
@media (max-width: 720px) {
  .dsh-owner-access-details {
    grid-template-columns: 1fr;
  }
}
@media (max-width: 560px) {
  .dsh-owner-access-head {
    flex-wrap: wrap;
    row-gap: 4px;
  }
  .dsh-owner-access-head .dsh-owner-access-spacer {
    display: none;
  }
  .dsh-owner-access-head .dsh-owner-access-toggle {
    margin-left: auto;
  }
}
`

export function OwnerAccessDock({
  sessionId,
  t,
  openSession,
  resolveSessionTitle,
}: {
  readonly sessionId?: string
  readonly t?: Translate
  readonly openSession?: (sessionId: string) => void
  readonly resolveSessionTitle?: (sessionId: string) => string | undefined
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
  const toggleRef = useRef<HTMLButtonElement | null>(null)
  const previousRef = useRef<
    | {
        readonly sessionId: string
        readonly error: 'poll' | 'revoke' | null
        readonly revoking: boolean
      }
    | undefined
  >(undefined)
  const bodyId = useId()
  const state = sessionId !== undefined && view.sessionId === sessionId ? view.state : EMPTY_STATE
  const hasGrant = state.grant !== null
  useEffect(() => {
    if (sessionId === undefined) return
    setOpen(false)
    previousRef.current = undefined
    setView({ sessionId, state: EMPTY_STATE })
    const poller = createOwnerAccessPoller({
      sessionId,
      onChange: (next) => {
        if (next.grant === null) setOpen(false)
        setView({ sessionId, state: next })
      },
    })
    pollerRef.current = poller
    poller.start()
    return () => {
      poller.dispose()
      if (pollerRef.current === poller) pollerRef.current = null
    }
  }, [sessionId])
  useEffect(() => {
    if (sessionId === undefined) {
      previousRef.current = undefined
      return
    }
    const previous = previousRef.current
    if (previous === undefined || previous.sessionId !== sessionId) {
      previousRef.current = { sessionId, error: state.error, revoking: state.revoking }
      return
    }
    if (
      hasGrant &&
      shouldAutoExpandOwnerAccess(previous.error, previous.revoking, state.error, state.revoking)
    ) {
      setOpen(true)
    }
    previousRef.current = { sessionId, error: state.error, revoking: state.revoking }
  }, [sessionId, state.error, state.revoking, hasGrant])
  useEffect(() => {
    if (!open || state.revoking || !hasGrant || typeof document === 'undefined') return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!shouldCloseOwnerAccessOnEscape(event.key, open, state.revoking)) return
      event.stopPropagation()
      setOpen(false)
      toggleRef.current?.focus()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [open, state.revoking, hasGrant])
  if (sessionId === undefined) return null
  const { grant, remainingMs, error, revoking } = state
  if (grant === null) return null
  const nodeLabel = (nodeId: string): string =>
    nodeId === 'local'
      ? translate('details.nodeLocal')
      : grant.allowedNodeIds.length === 1 &&
          grant.allowedNodeIds[0] === nodeId &&
          grant.nodeLabel !== undefined
        ? grant.nodeLabel
        : nodeId
  const targetNodeLabel =
    grant.allowedNodeIds.length === 1 && grant.allowedNodeIds[0] === 'local'
      ? translate('details.nodeLocal')
      : (grant.nodeLabel ?? grant.allowedNodeIds.join(', '))
  const workspaceLabel = grant.workspaceTitle ?? grant.allowedWorkspaceIds.join(', ')
  const remainingText = formatRemaining(remainingMs)
  const stale = error !== null
  const expanded = open || revoking
  const sessionEntries = expanded
    ? ownerAccessSessionEntries(grant.spawnedSessions, {
        ...(openSession === undefined ? {} : { openSession }),
        ...(resolveSessionTitle === undefined ? {} : { resolveTitle: resolveSessionTitle }),
        nodeLabel,
        t: translate,
      })
    : []
  const retry = (): void => {
    void pollerRef.current?.retry()
  }
  return (
    <div className="dsh-owner-access-dock" data-stale={stale ? 'true' : 'false'}>
      <style>{CSS}</style>
      <div className="dsh-owner-access-head">
        <span className="dsh-owner-access-dot" aria-hidden="true" />
        <span className="dsh-owner-access-title">{translate('chip.title')}</span>
        <span className="dsh-owner-access-meta">
          <span>{remainingText}</span>
          <span className="dsh-owner-access-sep" aria-hidden="true">
            ·
          </span>
          <span>
            {translate('chip.usage')} {grant.totalSpawns}/{grant.maxTotalSpawns}
          </span>
        </span>
        <span className="dsh-owner-access-spacer" />
        <button
          ref={toggleRef}
          type="button"
          className="dsh-owner-access-toggle"
          aria-expanded={expanded}
          aria-controls={bodyId}
          disabled={revoking}
          onClick={() => setOpen((value) => !value)}
        >
          {translate(expanded ? 'details.collapse' : 'details.expand')}
          <svg
            className="dsh-owner-access-chevron"
            viewBox="0 0 20 20"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="m6.4 8.2 3.6 3.6 3.6-3.6" />
          </svg>
        </button>
      </div>
      {error !== null && (
        <div
          className={`dsh-owner-access-alert${error === 'revoke' ? ' is-danger' : ''}`}
          role="alert"
        >
          <span>{translate(error === 'revoke' ? 'status.revokeError' : 'status.pollError')}</span>
          <button type="button" className="dsh-owner-access-link" onClick={retry}>
            {translate('status.retry')}
          </button>
        </div>
      )}
      {expanded && (
        <div id={bodyId} className="dsh-owner-access-body">
          <dl className="dsh-owner-access-details">
            <div className="dsh-owner-access-row">
              <dt className="dsh-owner-access-label">{translate('details.target')}</dt>
              <dd className="dsh-owner-access-value">
                {workspaceLabel} · {targetNodeLabel}
              </dd>
            </div>
            <div className="dsh-owner-access-row">
              <dt className="dsh-owner-access-label">{translate('details.expires')}</dt>
              <dd className="dsh-owner-access-value">{remainingText}</dd>
            </div>
            <div className="dsh-owner-access-row">
              <dt className="dsh-owner-access-label">{translate('details.used')}</dt>
              <dd className="dsh-owner-access-value">
                {grant.totalSpawns} / {grant.maxTotalSpawns}
              </dd>
            </div>
            <div className="dsh-owner-access-row">
              <dt className="dsh-owner-access-label">{translate('details.limits')}</dt>
              <dd className="dsh-owner-access-value">
                {translate('details.limitTotal')} · {translate('details.limitActive')} ·{' '}
                {translate('details.limitDuration')}
              </dd>
            </div>
          </dl>
          {sessionEntries.length > 0 && (
            <div className="dsh-owner-access-sessions">
              <span className="dsh-owner-access-sessions-label">
                {translate('details.sessions')}
              </span>
              {sessionEntries.map((entry) =>
                entry.open === undefined ? (
                  <span key={entry.sessionId} className="dsh-owner-access-session-remote">
                    {entry.nodeLabel === undefined
                      ? entry.label
                      : `${entry.label} · ${entry.nodeLabel}`}
                  </span>
                ) : (
                  <button
                    key={entry.sessionId}
                    type="button"
                    className="dsh-owner-access-session-link"
                    title={translate('details.openSession')}
                    onClick={entry.open}
                  >
                    {entry.label}
                  </button>
                ),
              )}
            </div>
          )}
          <p className="dsh-owner-access-note">{translate('details.descendants')}</p>
          <div className="dsh-owner-access-foot">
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
        </div>
      )}
    </div>
  )
}

export function apply(ctx: ClientContext): void {
  ctx.effect?.(() => ctx.locale.register(NS, { en: EN, ru: RU }), 'session tools: dictionaries')
  const registerOwnerConsent = (scope: ClientContext): void => {
    const remote = scope.get?.('remote') as OwnerConsentRemote | undefined
    const sessions = scope.get?.('sessions') as OwnerConsentSessions | undefined
    const uiSession = scope.get?.('uiSession') as OwnerConsentUiSession | undefined
    // DSH's built-in question listener can disappear after client hot reloads; keep owner consent reachable.
    if (
      typeof remote?.$on === 'function' &&
      typeof sessions?.scopeOf === 'function' &&
      typeof uiSession?.registerPendingInteraction === 'function'
    ) {
      const publish = uiSession.registerPendingInteraction(() => 1)
      remote.$on('user-questions/request', function (request, next) {
        return answerOwnerConsent(sessions, this, request, next, publish)
      })
    }
  }
  if (typeof ctx.inject === 'function')
    ctx.inject(['remote', 'sessions', 'uiSession'], registerOwnerConsent)
  else registerOwnerConsent(ctx)
  const resolveWorkspaceNavigation = ():
    | { openSession: (sessionId: string) => void }
    | undefined => {
    const workspace = typeof ctx.get === 'function' ? ctx.get('uiWorkspace') : undefined
    if (typeof workspace !== 'object' || workspace === null) return undefined
    const open = (workspace as { openSession?: unknown }).openSession
    if (typeof open !== 'function') return undefined
    const callOpen = open as (this: unknown, sessionId: string) => void
    return {
      openSession: (targetSessionId: string) => {
        callOpen.call(workspace, targetSessionId)
      },
    }
  }
  const resolveSessionTitle = (targetSessionId: string): string | undefined => {
    const sessions = typeof ctx.get === 'function' ? ctx.get('sessions') : undefined
    const list = (
      sessions as
        | {
            readonly list?: {
              getSnapshot?: () => { readonly byId?: Record<string, { readonly title?: unknown }> }
            }
          }
        | undefined
    )?.list
    const title = list?.getSnapshot?.()?.byId?.[targetSessionId]?.title
    return typeof title === 'string' && title.trim() !== '' ? title : undefined
  }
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
        inject: (sessionId: string) => {
          const navigation = resolveWorkspaceNavigation()
          return {
            sessionId,
            ...(navigation === undefined ? {} : { openSession: navigation.openSession }),
            resolveSessionTitle,
          }
        },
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
