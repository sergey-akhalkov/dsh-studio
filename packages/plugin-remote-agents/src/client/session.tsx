import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import {
  ApiError,
  beginOwnerAssertion,
  decideInteraction,
  failOwnerRequest,
  fetchRelations,
  fetchSession,
  promptSession,
  stopSession,
  waitForOwnerRequest,
} from './api.js'
import { openOwnerPage } from './browser.js'
import { captureFocusRestorer } from './focus.js'
import {
  createRefreshGate,
  decisionRequestId,
  isComposerReadOnly,
  openLocalSession,
  shouldClearDraftAfterSend,
  stopControlVisible,
} from './interaction.js'
import type { Translate } from './locale.js'
import {
  moveSectionAmong,
  readSectionOrder,
  visibleSectionIds,
  writeSectionOrder,
} from './sections.js'
import { resultMatchesTarget, targetFromSession } from './selection.js'
import {
  canApplyOlderPage,
  clearRemoteReturn,
  clearSessionOffline,
  createLatestRequestGuard,
  draftKey,
  drafts,
  isSessionOffline,
  markSessionOffline,
  mergeHistory,
  nextHistoryState,
  popRemoteReturn,
  preferredOwnerCredential,
  prependHistory,
  promptCommandId,
  pushRemoteReturn,
  remoteAddressKey,
  remoteReturnStack,
  remoteSelection,
  sessionCache,
  settlePromptCommand,
  settleStopCommand,
  shouldClearOlderLoading,
  stopCommandId,
} from './state.js'
import type {
  BridgeInteraction,
  CatalogSession,
  HistoryEvent,
  HostState,
  LayoutService,
  RemoteTarget,
  SessionOpenResult,
  UiWorkspaceLike,
} from './types.js'

export interface SessionPanelProps {
  readonly host: {
    readonly state: {
      getSnapshot(): HostState
      subscribe(listener: () => void): () => void
    }
  }
  readonly services: {
    readonly layout?: LayoutService
    readonly uiWorkspace?: UiWorkspaceLike
  }
  readonly t: Translate
}

const scrollPositions = new Map<string, number>()

function parseQuestions(interaction: BridgeInteraction): readonly Record<string, unknown>[] {
  return (interaction.questions ?? []).filter(
    (item): item is Record<string, unknown> =>
      typeof item === 'object' && item !== null && !Array.isArray(item),
  )
}

function eventText(data: unknown): string | undefined {
  if (typeof data === 'string') return data
  if (typeof data !== 'object' || data === null) return undefined
  const record = data as Record<string, unknown>
  if (typeof record.text === 'string' && record.text.trim() !== '') return record.text
  if (typeof record.message === 'string' && record.message.trim() !== '') return record.message
  if (Array.isArray(record.content)) {
    const parts = record.content
      .map((part) => {
        if (typeof part === 'string') return part
        if (typeof part === 'object' && part !== null && 'text' in part) {
          const text = (part as { text?: unknown }).text
          return typeof text === 'string' ? text : ''
        }
        return ''
      })
      .filter((part) => part !== '')
    if (parts.length > 0) return parts.join('\n')
  }
  if (typeof record.content === 'string') return record.content
  return undefined
}

function summarize(data: unknown): string {
  if (data === undefined) return ''
  try {
    const text = JSON.stringify(data)
    if (text === undefined) return ''
    return text.length > 1200 ? `${text.slice(0, 1200)}…` : text
  } catch {
    return String(data)
  }
}

function EventRow({
  event,
  t,
}: {
  readonly event: HistoryEvent
  readonly t: Translate
}): ReactNode {
  const type = event.type
  const text = eventText(event.data)
  if ((type === 'user/message' || type.startsWith('user/')) && text !== undefined) {
    return (
      <div className="ra-msg user" data-ra-event={type}>
        <div className="ra-msg-role">{t('You')}</div>
        {text}
      </div>
    )
  }
  if ((type === 'assistant/message' || type.startsWith('assistant/')) && text !== undefined) {
    return (
      <div className="ra-msg assistant" data-ra-event={type}>
        <div className="ra-msg-role">{t('Assistant')}</div>
        {text}
      </div>
    )
  }
  const summary = summarize(event.data)
  return (
    <details className="ra-event" data-ra-event={type}>
      <summary>
        {type}
        {typeof event.time === 'number' ? ` · ${new Date(event.time).toLocaleTimeString()}` : ''}
      </summary>
      {summary === '' ? null : <pre>{summary}</pre>}
    </details>
  )
}

function questionTitle(question: Record<string, unknown>, t: Translate): string {
  return typeof question.question === 'string'
    ? question.question
    : typeof question.header === 'string'
      ? question.header
      : t('Question')
}

function QuestionCard(props: {
  readonly interaction: BridgeInteraction
  readonly disabled: boolean
  readonly onSubmit: (value: { readonly answers: readonly Record<string, unknown>[] }) => void
  readonly t: Translate
}): ReactNode {
  const questions = parseQuestions(props.interaction)
  const [selected, setSelected] = useState<Record<string, string[]>>({})
  const [custom, setCustom] = useState<Record<string, string>>({})
  const answer = (): void => {
    props.onSubmit({
      answers: questions.map((question) => {
        const id = typeof question.id === 'string' ? question.id : 'question'
        const chosen = selected[id] ?? []
        const other = custom[id]?.trim()
        return {
          id,
          selected: chosen,
          ...(other === undefined || other === '' ? {} : { custom: other }),
        }
      }),
    })
  }
  return (
    <div className="ra-card q">
      <div className="ra-card-title">{props.t('Question')}</div>
      {questions.length === 0 ? (
        <div className="ra-card-desc">
          {props.t('The session asked a question without structured details.')}
        </div>
      ) : (
        questions.map((question, index) => {
          const id = typeof question.id === 'string' ? question.id : `question-${String(index)}`
          const options = Array.isArray(question.options)
            ? question.options.filter(
                (option): option is Record<string, unknown> =>
                  typeof option === 'object' && option !== null,
              )
            : []
          const multi = question.multiSelect === true
          return (
            <div key={id} className="ra-card-desc">
              <div>
                <strong>{questionTitle(question, props.t)}</strong>
              </div>
              {typeof question.detail === 'string' ? (
                <div className="ra-card-note">{question.detail}</div>
              ) : null}
              <div className="ra-card-actions" style={{ marginTop: 6 }}>
                {options.map((option) => {
                  const label = typeof option.label === 'string' ? option.label : String(option)
                  const active = (selected[id] ?? []).includes(label)
                  return (
                    <button
                      key={label}
                      type="button"
                      className={`ra-btn${active ? ' ra-primary' : ''}`}
                      disabled={props.disabled}
                      aria-pressed={active}
                      title={
                        typeof option.description === 'string' ? option.description : undefined
                      }
                      onClick={() =>
                        setSelected((previous) => {
                          const current = previous[id] ?? []
                          return {
                            ...previous,
                            [id]: multi
                              ? active
                                ? current.filter((item) => item !== label)
                                : [...current, label]
                              : [label],
                          }
                        })
                      }
                    >
                      {label}
                    </button>
                  )
                })}
              </div>
              {options.length === 0 ? (
                <input
                  type="text"
                  aria-label={props.t('Answer to {question}', {
                    question: questionTitle(question, props.t),
                  })}
                  placeholder={props.t('Your answer')}
                  disabled={props.disabled}
                  value={custom[id] ?? ''}
                  onChange={(event) =>
                    setCustom((previous) => ({ ...previous, [id]: event.target.value }))
                  }
                  style={{ marginTop: 6, width: '100%', boxSizing: 'border-box' }}
                />
              ) : null}
            </div>
          )
        })
      )}
      <div className="ra-card-actions">
        <button
          type="button"
          className="ra-btn ra-primary"
          disabled={props.disabled}
          onClick={answer}
        >
          {props.t('Submit answer')}
        </button>
      </div>
      <div className="ra-card-note">
        {props.t('Remote answers may require owner verification on this PC.')}
      </div>
    </div>
  )
}

function SessionView(props: {
  readonly target: RemoteTarget
  readonly hostState: HostState
  readonly services: SessionPanelProps['services']
  readonly t: Translate
}): ReactNode {
  const { target, hostState, services, t } = props
  const key = draftKey(target.nodeId, target.sessionId, target)
  const cached = sessionCache.get(key)
  const [result, setResult] = useState<SessionOpenResult | null>(cached?.result ?? null)
  const [history, setHistory] = useState<readonly HistoryEvent[]>(cached?.history ?? [])
  const [offline, setOffline] = useState(() => isSessionOffline(key))
  const [initialized, setInitialized] = useState(false)
  const [hasOlder, setHasOlder] = useState(() => cached?.result.hasOlder === true)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [relationsStale, setRelationsStale] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const draft = useSyncExternalStore(
    (listener) => drafts.subscribe(key, listener),
    () => drafts.get(key) ?? '',
  )
  const [relations, setRelations] = useState<{
    readonly kind: 'lead' | 'helper' | 'none'
    readonly rows: readonly CatalogSession[]
  }>({ kind: 'none', rows: [] })
  const [verification, setVerification] = useState<{
    readonly interactionId: string
    readonly requestId: string
    readonly url: string
    readonly label: string
  } | null>(null)
  const [verificationError, setVerificationError] = useState<string | null>(null)
  const [sectionOrder, setSectionOrder] = useState(readSectionOrder)
  const resultRef = useRef(result)
  const historyRef = useRef(history)
  const draftRef = useRef(draft)
  const offlineRef = useRef(isSessionOffline(key))
  const requestGuardRef = useRef(createLatestRequestGuard())
  const olderGuardRef = useRef(createLatestRequestGuard())
  const mountedRef = useRef(true)
  const refreshGateRef = useRef(createRefreshGate())
  const threadRef = useRef<HTMLDivElement | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const returnStack = useSyncExternalStore(
    remoteReturnStack.subscribe,
    remoteReturnStack.getSnapshot,
  )
  resultRef.current = result
  historyRef.current = history
  draftRef.current = draft

  const applyResult = useCallback(
    (next: SessionOpenResult, append: boolean): void => {
      const historyState = nextHistoryState(resultRef.current, next, append)
      setResult(historyState.result)
      setHasOlder(historyState.hasOlder)
      if (next.reset) {
        olderGuardRef.current.invalidate()
        setLoadingOlder(false)
      }
      setHistory((previous) => {
        return mergeHistory(previous, next, append)
      })
      setOffline(false)
      offlineRef.current = false
      clearSessionOffline(key)
      setInitialized(true)
      setError(null)
      const mergedHistory = mergeHistory(historyRef.current, next, append)
      resultRef.current = historyState.result
      historyRef.current = mergedHistory
      sessionCache.set(key, { result: historyState.result, history: mergedHistory })
    },
    [key],
  )

  const refresh = useCallback(
    async (force = false): Promise<void> => {
      if (!refreshGateRef.current.tryBegin(offlineRef.current, force)) return
      const requestSeq = requestGuardRef.current.begin()
      try {
        const current = resultRef.current
        const next = await fetchSession(
          target.nodeId,
          target.sessionId,
          current === null ? undefined : current.cursor,
          target,
        )
        if (!requestGuardRef.current.isCurrent(requestSeq)) return
        if (!resultMatchesTarget(target, next)) {
          throw new ApiError(
            'address-mismatch',
            t('session address no longer matches the selected PC, profile or instance'),
          )
        }
        applyResult(next, current !== null)
      } catch (cause) {
        if (!requestGuardRef.current.isCurrent(requestSeq)) return
        const code = cause instanceof ApiError ? cause.code : 'network'
        const message = cause instanceof Error ? cause.message : t('read failed')
        setOffline(true)
        offlineRef.current = true
        markSessionOffline(key)
        setInitialized(true)
        setError(`${target.nodeId}: ${message}`)
        if (code === 'session-not-found') setResult(null)
      } finally {
        refreshGateRef.current.finish()
      }
    },
    [applyResult, target.nodeId, target.sessionId],
  )

  useEffect(() => {
    mountedRef.current = true
    draftRef.current = drafts.get(key) ?? ''
    void refresh()
    const timer = setInterval(() => {
      if (!offlineRef.current) void refresh()
    }, 2600)
    return () => {
      mountedRef.current = false
      requestGuardRef.current.invalidate()
      olderGuardRef.current.invalidate()
      clearInterval(timer)
    }
  }, [key, refresh])

  useEffect(() => {
    let disposed = false
    const load = async (): Promise<void> => {
      try {
        const next = await fetchRelations(target.sessionId, {
          nodeId: target.nodeId,
          ...(target.profileId === undefined ? {} : { profileId: target.profileId }),
          ...(target.instanceId === undefined ? {} : { instanceId: target.instanceId }),
        })
        if (!disposed) {
          setRelations({
            kind: next.kind,
            rows: next.rows as readonly CatalogSession[],
          })
          setRelationsStale(false)
        }
      } catch {
        if (!disposed) setRelationsStale(true)
        // Relation rows stay at the last known state while a PC is offline.
      }
    }
    void load()
    const timer = setInterval(() => void load(), 6000)
    return () => {
      disposed = true
      clearInterval(timer)
    }
  }, [target.instanceId, target.nodeId, target.profileId, target.sessionId])

  useEffect(() => {
    const node = threadRef.current
    if (node === null) return
    const saved = scrollPositions.get(key)
    if (saved !== undefined) node.scrollTop = saved
    const onScroll = (): void => {
      scrollPositions.set(key, node.scrollTop)
    }
    node.addEventListener('scroll', onScroll)
    return () => node.removeEventListener('scroll', onScroll)
  }, [key])

  const loadOlder = async (): Promise<void> => {
    if (loadingOlder || offline || !initialized) return
    const firstSeq = historyRef.current[0]?.seq
    if (firstSeq === undefined) return
    setLoadingOlder(true)
    const request = olderGuardRef.current.begin()
    const baselineFirstSeq = firstSeq
    const thread = threadRef.current
    const previousHeight = thread?.scrollHeight ?? 0
    const previousTop = thread?.scrollTop ?? 0
    try {
      const page = await fetchSession(target.nodeId, target.sessionId, undefined, target, firstSeq)
      if (
        !canApplyOlderPage(
          mountedRef.current,
          olderGuardRef.current.isCurrent(request),
          baselineFirstSeq,
          historyRef.current[0]?.seq,
        )
      ) {
        return
      }
      if (!resultMatchesTarget(target, page)) {
        throw new ApiError(
          'address-mismatch',
          t('session address no longer matches the selected PC, profile or instance'),
        )
      }
      const merged = prependHistory(historyRef.current, page.history)
      historyRef.current = merged
      setHistory(merged)
      const nextHasOlder = page.hasOlder === true || page.truncated
      setHasOlder(nextHasOlder)
      const base = resultRef.current
      if (base !== null) {
        const updated = nextHasOlder
          ? { ...base, hasOlder: true }
          : (() => {
              const { hasOlder: _hasOlder, ...rest } = base
              return rest
            })()
        resultRef.current = updated
        setResult(updated)
        sessionCache.set(key, { result: updated, history: merged })
      }
      if (thread !== null && typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => {
          const current = threadRef.current
          if (current !== null) {
            current.scrollTop = previousTop + (current.scrollHeight - previousHeight)
          }
        })
      }
    } catch (cause) {
      if (mountedRef.current && olderGuardRef.current.isCurrent(request)) {
        setNotice(`${target.nodeId}: ${cause instanceof Error ? cause.message : t('read failed')}`)
      }
    } finally {
      if (shouldClearOlderLoading(mountedRef.current, olderGuardRef.current.isCurrent(request))) {
        setLoadingOlder(false)
      }
    }
  }

  useEffect(() => {
    panelRef.current?.focus()
  }, [key])

  const localNodeId = hostState.localNodeId
  const session = result?.session ?? null
  const capability = result?.capabilities
  const readOnly = isComposerReadOnly(offline, capability?.prompt) || !initialized
  const title = result?.title ?? target.title ?? target.sessionId
  const role =
    session?.role ?? target.role ?? (relations.kind === 'none' ? undefined : relations.kind)
  const pending = (result?.pendingInteractions ?? []).filter((item) => item.status === 'pending')
  const relationVisible = relations.kind !== 'none' && relations.rows.length > 0
  const visibleSections = visibleSectionIds(sectionOrder, {
    waiting: pending.length > 0,
    relation: relationVisible,
  })
  const sectionOrderStyle = (id: (typeof visibleSections)[number]): { order: number } => ({
    order: visibleSections.indexOf(id),
  })
  const moveRelation = (direction: -1 | 1): void => {
    const next = moveSectionAmong(sectionOrder, 'relation', direction, visibleSections)
    if (next.join('|') === sectionOrder.join('|')) return
    setSectionOrder(next)
    writeSectionOrder(next)
  }

  const openRelated = (row: CatalogSession): void => {
    if (row.nodeId === localNodeId) {
      remoteSelection.set(null)
      clearRemoteReturn()
      services.layout?.selectPanel(null)
      openLocalSession(services, row.sessionId)
      return
    }
    pushRemoteReturn(target)
    remoteSelection.set(
      targetFromSession(row, {
        ...(result?.clusterId === undefined ? {} : { clusterId: result.clusterId }),
        ...(result?.profileId === undefined ? {} : { profileId: result.profileId }),
        ...(result?.instanceId === undefined ? {} : { instanceId: result.instanceId }),
      }),
    )
    services.layout?.selectPanel('remote-agents-session')
  }

  const send = async (): Promise<void> => {
    const text = draftRef.current
    if (readOnly || busy || text.trim() === '') return
    setBusy(true)
    setNotice(null)
    const requestId = promptCommandId(key, text)
    try {
      const outcome = await promptSession(target.nodeId, target.sessionId, text, requestId, target)
      settlePromptCommand(key, requestId, outcome.outcome)
      if (outcome.outcome === 'accepted') {
        if (shouldClearDraftAfterSend(drafts.get(key), text)) {
          drafts.delete(key)
          draftRef.current = ''
        }
        await refresh()
      } else {
        const detail = outcome.message === undefined ? '' : `: ${outcome.message}`
        setNotice(
          outcome.outcome === 'refused'
            ? t('Send refused{detail}', { detail })
            : outcome.outcome === 'unknown'
              ? t('Send outcome unknown; retry reuses this request id{detail}', { detail })
              : t('Send {outcome}{detail}', { outcome: outcome.outcome, detail }),
        )
      }
    } catch (cause) {
      setNotice(
        t('Send outcome unknown; retry reuses this request id: {message}', {
          message: cause instanceof Error ? cause.message : t('send failed'),
        }),
      )
    } finally {
      setBusy(false)
    }
  }

  const stop = async (): Promise<void> => {
    if (busy || offline || !initialized) return
    setBusy(true)
    setNotice(null)
    const requestId = stopCommandId(key)
    try {
      const outcome = await stopSession(target.nodeId, target.sessionId, requestId, target)
      settleStopCommand(key, requestId, outcome.outcome)
      setNotice(
        outcome.outcome === 'accepted'
          ? t('Stop accepted.')
          : outcome.outcome === 'refused'
            ? t('Stop refused{detail}', {
                detail: outcome.message === undefined ? '' : `: ${outcome.message}`,
              })
            : t('Stop outcome unknown; retry reuses this request id{detail}', {
                detail: outcome.message === undefined ? '' : `: ${outcome.message}`,
              }),
      )
      await refresh()
    } catch (cause) {
      setNotice(
        t('Stop outcome unknown; retry reuses this request id: {message}', {
          message: cause instanceof Error ? cause.message : t('stop failed'),
        }),
      )
    } finally {
      setBusy(false)
    }
  }

  const decide = async (interaction: BridgeInteraction, value: unknown): Promise<void> => {
    if (offline || busy || !initialized) return
    const restoreFocus = captureFocusRestorer()
    setBusy(true)
    setNotice(null)
    setVerificationError(null)
    try {
      const requestId = decisionRequestId(interaction.id, value)
      if (localNodeId !== undefined && target.nodeId === localNodeId) {
        await decideInteraction('local', interaction.id, value, undefined, requestId)
        await refresh()
        return
      }
      const owners = hostState.admin?.owners ?? []
      if (owners.length === 0) {
        throw new Error(
          t('No enrolled owner device on this PC; enroll one in Remote agents settings.'),
        )
      }
      const preferred = preferredOwnerCredential.getSnapshot()
      const owner = owners.find((item) => item.credentialId === preferred) ?? owners[0]
      if (owner === undefined) throw new Error(t('No enrolled owner device on this PC'))
      const handle = await beginOwnerAssertion({
        credentialId: owner.credentialId,
        interaction,
        interactionId: interaction.id,
        node: target.nodeId,
        value,
      })
      setVerification({
        interactionId: interaction.id,
        requestId: handle.requestId,
        url: handle.url,
        label: owner.label ?? owner.credentialId.slice(0, 8),
      })
      try {
        openOwnerPage(handle.url, t)
      } catch (browserError) {
        await failOwnerRequest(
          handle.requestId,
          'missing-browser',
          browserError instanceof Error
            ? browserError.message
            : t('system browser is not available'),
        ).catch(() => undefined)
        throw new ApiError(
          'missing-browser',
          t('the system browser could not open the owner verification page'),
        )
      }
      const view = await waitForOwnerRequest(handle.requestId)
      if (view.proof === undefined) throw new Error(t('owner verification returned no proof'))
      await decideInteraction(target.nodeId, interaction.id, value, view.proof, requestId)
      setVerification(null)
      await refresh()
    } catch (cause) {
      const message =
        cause instanceof ApiError
          ? `${cause.code}: ${cause.message}`
          : cause instanceof Error
            ? cause.message
            : t('decision failed')
      setVerificationError(message)
      setVerification(null)
      setNotice(message)
    } finally {
      setBusy(false)
      restoreFocus()
    }
  }

  return (
    <section
      ref={panelRef}
      className="ra-remote-panel"
      tabIndex={-1}
      aria-label={t('Remote session')}
      data-ra-node={target.nodeId}
      data-ra-session={target.sessionId}
    >
      <div className="ra-remote-main">
        <div className="ra-remote-head">
          <button
            type="button"
            className="ra-icon-btn"
            title={
              returnStack.length > 0 ? t('Return to previous session') : t('Return to conversation')
            }
            aria-label={
              returnStack.length > 0 ? t('Return to previous session') : t('Return to conversation')
            }
            onClick={() => {
              const previous = popRemoteReturn()
              if (previous !== null) {
                remoteSelection.set(previous)
                services.layout?.selectPanel('remote-agents-session')
                return
              }
              clearRemoteReturn()
              services.layout?.selectPanel(null)
            }}
          >
            ←
          </button>
          <span className="ra-remote-head-title">{title}</span>
          <span className="ra-remote-head-meta">
            <span className={`ra-dot ${offline ? 'offline' : 'online'}`} />
            <span>{target.nodeId}</span>
            {role === undefined ? null : <span className="ra-badge">{t(role)}</span>}
          </span>
          {stopControlVisible({
            initialized,
            running: session?.running === true,
            offline,
            canStop: capability?.stop,
          }) ? (
            <button type="button" className="ra-btn" disabled={busy} onClick={() => void stop()}>
              {t('Stop')}
            </button>
          ) : null}
        </div>
        {offline ? (
          <div className="ra-banner" role="status">
            {t(
              '{node} is offline — showing the last loaded history as read-only. Sending and decisions are disabled. Drafts are preserved and not auto-sent. Select Retry to reconnect.',
              { node: target.nodeId },
            )}
            <button
              type="button"
              className="ra-btn"
              style={{ marginLeft: 8 }}
              onClick={() => {
                offlineRef.current = false
                void refresh(true)
              }}
            >
              {t('Retry')}
            </button>
          </div>
        ) : null}
        {error === null ? null : (
          <div className="ra-banner error" role="alert">
            {error}
          </div>
        )}
        {notice === null ? null : (
          <div className="ra-banner error" role="status">
            {notice}
          </div>
        )}
        {verification === null ? null : (
          <div className="ra-banner" role="status">
            {t('Waiting for owner verification ({label}) in the system browser.', {
              label: verification.label,
            })}{' '}
            <a href={verification.url} target="_blank" rel="noreferrer">
              {t('Open owner verification page')}
            </a>
            {t('. The decision applies only after the waiting PC confirms it.')}
          </div>
        )}
        <div className="ra-remote-body">
          <div className="ra-thread-wrap">
            <div
              className="ra-thread"
              ref={threadRef}
              role="log"
              aria-label={t('Remote session history')}
            >
              {hasOlder ? (
                <div className="ra-thread-more">
                  <button
                    type="button"
                    className="ra-btn"
                    disabled={loadingOlder || offline || !initialized}
                    onClick={() => void loadOlder()}
                  >
                    {loadingOlder ? t('Loading earlier history…') : t('Load earlier history')}
                  </button>
                </div>
              ) : null}
              {history.length === 0 ? (
                <div className="ra-empty">
                  {result === null ? t('Loading history…') : t('No events in this session yet.')}
                </div>
              ) : (
                history.map((event) => <EventRow key={event.seq} event={event} t={t} />)
              )}
            </div>
            {verificationError === null ? null : (
              <div className="ra-banner error" role="alert">
                {t('Owner verification: {error}', { error: verificationError })}
              </div>
            )}
            <div className="ra-composer">
              <textarea
                className="ra-textarea"
                aria-label={t('Message the remote session')}
                placeholder={
                  readOnly
                    ? offline
                      ? t('Offline — history is read-only')
                      : t('This session cannot accept messages')
                    : t('Message the remote session')
                }
                value={draft}
                disabled={readOnly || busy}
                onChange={(event) => {
                  const next = event.target.value
                  draftRef.current = next
                  drafts.set(key, next)
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                    event.preventDefault()
                    void send()
                  }
                }}
              />
              <button
                type="button"
                className="ra-btn ra-primary"
                disabled={readOnly || busy || draft.trim() === ''}
                onClick={() => void send()}
              >
                {t('Send')}
              </button>
            </div>
          </div>
          <aside className="ra-panel-side" aria-label={t('Session panel')}>
            <div className="ra-panel-section" style={sectionOrderStyle('environment')}>
              <div className="ra-panel-head">
                <span>{t('Environment')}</span>
              </div>
              <div className="ra-panel-value">
                {t('PC: {node}', { node: target.nodeId })}
                <br />
                {t('Workspace: {title}', {
                  title: result?.workspace?.title ?? t('unassigned'),
                })}
                {result?.workspace?.path === undefined ? null : (
                  <>
                    <br />
                    {result.workspace.path}
                  </>
                )}
              </div>
            </div>
            <div className="ra-panel-section" style={sectionOrderStyle('subagents')}>
              <div className="ra-panel-head">
                <span>{t('Subagents')}</span>
                <span className="ra-panel-count">{result?.subagents.length ?? 0}</span>
              </div>
              {(result?.subagents ?? []).length === 0 ? (
                <div className="ra-empty">{t('No subagents')}</div>
              ) : (
                (result?.subagents ?? []).map((row) => (
                  <button
                    key={row.sessionId}
                    type="button"
                    className="ra-panel-row"
                    onClick={() => openRelated(row)}
                  >
                    <span className="ra-panel-row-title">{row.title}</span>
                    <span className="ra-panel-row-sub">
                      {offline
                        ? t('Last known')
                        : row.running
                          ? t('Running')
                          : row.attention
                            ? t('Needs you')
                            : t('Done')}
                    </span>
                  </button>
                ))
              )}
            </div>
            {pending.length === 0 ? null : (
              <div className="ra-panel-section" style={sectionOrderStyle('waiting')}>
                <div className="ra-panel-head">
                  <span>{t('Waiting for you')}</span>
                  <span className="ra-panel-count">{pending.length}</span>
                </div>
                {pending.map((interaction) =>
                  interaction.kind === 'approval' ? (
                    <div key={interaction.id} className="ra-card">
                      <div className="ra-card-title">
                        {t('Approval needed: {tool}', {
                          tool: interaction.toolName ?? t('tool'),
                        })}
                      </div>
                      {interaction.reason === undefined ? null : (
                        <div className="ra-card-desc">{interaction.reason}</div>
                      )}
                      <div className="ra-card-actions">
                        <button
                          type="button"
                          className="ra-btn ra-primary"
                          disabled={busy || offline || verification !== null || !initialized}
                          onClick={() => void decide(interaction, 'allowed-once')}
                        >
                          {t('Allow')}
                        </button>
                        <button
                          type="button"
                          className="ra-btn ra-danger"
                          disabled={busy || offline || verification !== null || !initialized}
                          onClick={() => void decide(interaction, 'rejected')}
                        >
                          {t('Deny')}
                        </button>
                      </div>
                      <div className="ra-card-note">
                        {localNodeId === target.nodeId
                          ? t('Decided as the local owner UI on this PC.')
                          : t('Opens this PC\u2019s loopback owner page for user verification.')}
                      </div>
                    </div>
                  ) : (
                    <QuestionCard
                      key={interaction.id}
                      interaction={interaction}
                      disabled={busy || offline || verification !== null || !initialized}
                      onSubmit={(value) => void decide(interaction, value)}
                      t={t}
                    />
                  ),
                )}
              </div>
            )}
            {relationVisible ? (
              <div className="ra-panel-section" style={sectionOrderStyle('relation')}>
                <div className="ra-panel-head">
                  <button
                    type="button"
                    className="ra-icon-btn"
                    title={t('Move section up')}
                    aria-label={t('Move section up')}
                    disabled={visibleSections[0] === 'relation'}
                    onClick={() => moveRelation(-1)}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    className="ra-icon-btn"
                    title={t('Move section down')}
                    aria-label={t('Move section down')}
                    disabled={visibleSections[visibleSections.length - 1] === 'relation'}
                    onClick={() => moveRelation(1)}
                  >
                    ↓
                  </button>
                  <span>
                    {relations.kind === 'lead' ? t('Remote subordinary agents') : t('Lead agent')}
                  </span>
                  <span className="ra-panel-count">{relations.rows.length}</span>
                </div>
                {relations.rows.length === 0 ? (
                  <div className="ra-empty">{t('None')}</div>
                ) : (
                  relations.rows.map((row) => (
                    <button
                      key={remoteAddressKey(row)}
                      type="button"
                      className="ra-panel-row"
                      onClick={() => openRelated(row)}
                    >
                      <span className="ra-panel-row-title">{row.title}</span>
                      <span className="ra-panel-row-sub">
                        {row.nodeId} ·{' '}
                        {offline || relationsStale
                          ? t('Last known')
                          : row.attention
                            ? t('Needs approval')
                            : row.running
                              ? t('Running')
                              : t('Done')}
                        {row.taskId === undefined ? '' : ` · ${row.taskId}`}
                        {row.updatedAt === undefined
                          ? ''
                          : ` · ${new Date(row.updatedAt).toLocaleTimeString()}`}
                      </span>
                    </button>
                  ))
                )}
              </div>
            ) : null}
          </aside>
        </div>
      </div>
    </section>
  )
}

export function RemoteSessionPanel(props: SessionPanelProps): ReactNode {
  const selection = useSyncExternalStore(remoteSelection.subscribe, remoteSelection.getSnapshot)
  const hostState = useSyncExternalStore(props.host.state.subscribe, props.host.state.getSnapshot)
  if (selection === null) {
    return (
      <div className="ra-remote-panel">
        <div className="ra-empty">{props.t('Select a remote session in Workspaces.')}</div>
      </div>
    )
  }
  return (
    <SessionView
      key={remoteAddressKey(selection)}
      target={selection}
      hostState={hostState}
      services={props.services}
      t={props.t}
    />
  )
}
