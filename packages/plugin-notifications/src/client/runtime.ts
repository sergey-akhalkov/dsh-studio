/**
 * The Client runtime: reads the session source (uiSession first, the catalog
 * list as the finished-signal fallback), feeds the attention engine, and lets
 * the emitted channel plan drive the system notification, the sound, and the
 * title trace. Every service read is optional and guarded, so a host without
 * one channel degrades instead of throwing.
 */

import {
  AttentionEngine,
  type AttentionEvent,
  type AttentionFacts,
  type SessionObservation,
} from './engine.ts'
import type { Translate } from './i18n.ts'
import { createNotifier, type Notifier } from './notifier.ts'
import { createPermissionSource, type PermissionSource } from './permission.ts'
import {
  acquireStorage,
  createPreferences,
  type PreferenceName,
  type PreferenceStore,
  type StorageLike,
} from './preferences.ts'
import { createSound, type Sound, type SoundScope } from './sound.ts'
import { createTitleTrace, type TitleDocumentLike, type TitleTrace } from './title.ts'

/** The minimal page document surface the runtime uses. */
export interface DocumentLike extends TitleDocumentLike {
  hasFocus?(): boolean
  visibilityState?: string
  addEventListener?(type: string, listener: () => void): void
  removeEventListener?(type: string, listener: () => void): void
}

/** The minimal page window surface the runtime uses. */
export interface WindowLike {
  readonly Notification?: unknown
  readonly AudioContext?: unknown
  readonly webkitAudioContext?: unknown
  readonly localStorage?: StorageLike
  addEventListener?(type: string, listener: () => void): void
  removeEventListener?(type: string, listener: () => void): void
  focus?(): void
}

interface SessionStatusEntry {
  readonly running?: boolean
  readonly pendingInteraction?: { readonly key: string; readonly kind?: string }
}

interface SessionStatusSource {
  getSnapshot(): ReadonlyMap<string, SessionStatusEntry>
  subscribe(listener: () => void): () => void
}

interface SessionRow {
  readonly displayTitle?: string
  readonly title?: string
  readonly running?: boolean
  readonly parentId?: string
  readonly origin?: string
  readonly retainedBy?: { readonly mainView?: number }
}

interface SessionListState {
  readonly ids?: readonly string[]
  readonly byId?: Readonly<Record<string, SessionRow>>
}

interface SessionListSource {
  getSnapshot(): SessionListState
  subscribe(listener: () => void): () => void
}

interface SessionsFace {
  readonly list?: SessionListSource
}

interface UiSessionFace {
  readonly sessionStatus?: SessionStatusSource
}

interface PanelInfoSource {
  getSnapshot(): { readonly activePanelId?: string | null }
  subscribe(listener: () => void): () => void
}

interface LayoutFace {
  readonly panelInfo?: PanelInfoSource
}

interface WorkspaceFace {
  openSession?(sessionId: string): void
}

/** What the bundle can override for a test or another host. */
export interface RuntimeOptions {
  readonly translate: Translate
  readonly now?: () => number
  readonly document?: DocumentLike
  readonly window?: WindowLike
  readonly storage?: StorageLike | null
  readonly sound?: Sound
  readonly notifier?: Notifier
  readonly title?: TitleTrace
  readonly preferences?: PreferenceStore
  readonly permission?: PermissionSource
}

/** The runtime the slot registration talks to. */
export interface Runtime {
  readonly preferences: PreferenceStore
  readonly permission: PermissionSource
  readonly title: TitleTrace
  readonly sound: Sound
  readonly notifier: Notifier
  start(): () => void
  run(): void
  open(sessionId: string): void
  focus(): void
  requestPermission(): void
  setPreference(name: PreferenceName, value: boolean): void
}

interface ClientContextLike {
  get(name: string): unknown
}

function service<T>(ctx: ClientContextLike, name: string): T | undefined {
  try {
    return (ctx.get(name) as T | undefined) ?? undefined
  } catch {
    return undefined
  }
}

function resolveDocument(options: RuntimeOptions): DocumentLike | undefined {
  if (options.document !== undefined) return options.document
  return typeof document === 'undefined' ? undefined : (document as unknown as DocumentLike)
}

function resolveWindow(options: RuntimeOptions): WindowLike | undefined {
  if (options.window !== undefined) return options.window
  return typeof window === 'undefined' ? undefined : (window as unknown as WindowLike)
}

/** Build the runtime over the Client root context. */
export function createRuntime(ctx: ClientContextLike, options: RuntimeOptions): Runtime {
  const t = options.translate
  const now = options.now ?? Date.now
  const doc = resolveDocument(options)
  const win = resolveWindow(options)
  const sessions = service<SessionsFace>(ctx, 'sessions')
  const uiSession = service<UiSessionFace>(ctx, 'uiSession')
  const layout = service<LayoutFace>(ctx, 'layout')

  const preferences =
    options.preferences ??
    createPreferences(
      options.storage === undefined ? acquireStorage(win) : (options.storage ?? undefined),
    )
  const permission = options.permission ?? createPermissionSource(win)
  const sound = options.sound ?? createSound(win as unknown as SoundScope)
  const notifier = options.notifier ?? createNotifier(win, t)
  const title = options.title ?? createTitleTrace(doc)
  const engine = new AttentionEngine(now)
  let tagCounter = 0
  const signalTags = new Map<string, string>()
  const tagFor = (signal: string): string => {
    const known = signalTags.get(signal)
    if (known !== undefined) return known
    tagCounter += 1
    const tag = `dsh-studio-notifications:${tagCounter}`
    signalTags.set(signal, tag)
    return tag
  }

  let timer: ReturnType<typeof setTimeout> | undefined
  let started = false
  let stopped = false
  let lastStatus: ReadonlyMap<string, SessionStatusEntry> | undefined

  const rows = (): SessionObservation[] | undefined => {
    let status: ReadonlyMap<string, SessionStatusEntry> | undefined
    let list: SessionListState | undefined
    try {
      const source = uiSession?.sessionStatus
      if (source !== undefined) {
        const snapshot = source.getSnapshot()
        lastStatus = new Map(snapshot)
        status = snapshot
      }
    } catch {
      // A failed status read keeps the last good snapshot until the next one.
      status = lastStatus
    }
    try {
      list = sessions?.list?.getSnapshot()
    } catch {
      list = undefined
    }
    if (status === undefined && list === undefined) return undefined
    const ids = new Set<string>([...(status?.keys() ?? []), ...(list?.ids ?? [])])
    const observations: SessionObservation[] = []
    for (const id of ids) {
      const row = list?.byId?.[id]
      const entry = status?.get(id)
      const running = typeof entry?.running === 'boolean' ? entry.running : row?.running === true
      observations.push({
        id,
        running,
        ...(entry?.pendingInteraction === undefined
          ? {}
          : { pendingInteraction: entry.pendingInteraction }),
        ...(row?.parentId === undefined ? {} : { parentId: row.parentId }),
        ...(row?.origin === undefined ? {} : { origin: row.origin }),
      })
    }
    return observations
  }

  const visibleSessionId = (): string | undefined => {
    let list: SessionListState | undefined
    try {
      list = sessions?.list?.getSnapshot()
    } catch {
      list = undefined
    }
    const byId = list?.byId ?? {}
    for (const [id, row] of Object.entries(byId)) {
      if ((row.retainedBy?.mainView ?? 0) > 0) return id
    }
    return undefined
  }

  const panelShowsConversation = (): boolean => {
    try {
      // The nullish panel is the conversation; a missing panel source cannot
      // prove another panel is covering it, so the conversation is the reading.
      return layout?.panelInfo?.getSnapshot().activePanelId == null
    } catch {
      return true
    }
  }

  const factsOf = (): AttentionFacts => {
    const prefs = preferences.getSnapshot()
    const current = permission.getSnapshot()
    const visible = visibleSessionId()
    return {
      enabled: prefs.enabled,
      sound: prefs.sound,
      system: prefs.system,
      notificationPermission: current,
      hasNotification: notifier.supported,
      audioUnlocked: sound.unlocked(),
      hasAudio: sound.available,
      // A hidden window counts as unfocused even when the platform still reports focus.
      focused: doc?.hasFocus?.() === true && doc?.visibilityState !== 'hidden',
      conversationPanel: panelShowsConversation(),
      ...(visible === undefined ? {} : { visibleSessionId: visible }),
    }
  }

  const titleOf = (sessionId: string): string => {
    try {
      const row = sessions?.list?.getSnapshot().byId?.[sessionId]
      return row?.displayTitle ?? row?.title ?? t('os.untitled')
    } catch {
      return t('os.untitled')
    }
  }

  const open = (sessionId: string): void => {
    // Activation selects the session; the engine clears its trace only once a
    // fresh snapshot confirms the focused, visible conversation view.
    const workspace = service<WorkspaceFace>(ctx, 'uiWorkspace')
    const openSession = workspace?.openSession
    if (openSession !== undefined) {
      try {
        openSession.call(workspace, sessionId)
      } catch {
        // The session may have gone away; the trace keeps its signal.
      }
    }
    try {
      win?.focus?.()
    } catch {
      // A hidden Desktop window is restored by the tray, not the page.
    }
    run()
  }

  const focus = (): void => {
    try {
      win?.focus?.()
    } catch {
      // A hidden Desktop window is the tray's business.
    }
  }

  const deliver = (event: AttentionEvent): void => {
    switch (event.kind) {
      case 'waiting': {
        if (event.channels.system) {
          notifier.waiting(
            titleOf(event.sessionId),
            event.interactionKind,
            tagFor(`waiting:${event.sessionId}:${event.key}`),
            () => open(event.sessionId),
          )
        }
        if (event.channels.sound) sound.play()
        return
      }
      case 'waiting-closed': {
        const signal = `waiting:${event.sessionId}:${event.key}`
        const tag = signalTags.get(signal)
        if (tag === undefined) return
        signalTags.delete(signal)
        notifier.dismiss(tag)
        return
      }
      case 'finished': {
        let played = false
        let fallbackTried = false
        const playFallback = (): void => {
          if (stopped || played || fallbackTried) return
          fallbackTried = true
          const live = factsOf()
          if (!live.enabled) return
          if (!engine.hasUnseenFinished(event.generations)) return
          const audio = live.sound && live.hasAudio && live.audioUnlocked
          if (engine.claimSound(audio)) {
            played = true
            sound.play()
          }
        }
        if (event.channels.sound) {
          played = true
          sound.play()
        }
        let posted = false
        if (event.channels.system) {
          if (event.sessionIds.length === 1) {
            const sessionId = event.sessionIds[0] ?? ''
            posted = notifier.finished(
              titleOf(sessionId),
              1,
              tagFor(`finished:${sessionId}`),
              () => open(sessionId),
              playFallback,
            )
          } else {
            posted = notifier.finished(
              undefined,
              event.sessionIds.length,
              tagFor('summary'),
              focus,
              playFallback,
            )
          }
        }
        // A short turn sounds only when the post did not carry it, so the
        // adapter's synchronous or asynchronous result decides that half;
        // the rate limit is shared and claimed at most once per event.
        if (!posted) playFallback()
        return
      }
    }
  }

  const schedule = (): void => {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
    const next = engine.nextDue()
    if (next === undefined) return
    timer = setTimeout(
      () => {
        timer = undefined
        run()
      },
      Math.max(0, next - now()),
    )
  }

  const run = (): void => {
    if (stopped) return
    const observations = rows()
    if (observations === undefined) return
    // Read the live permission before the delivery facts: it can change outside
    // the page (site settings) between runs.
    permission.refresh()
    const facts = factsOf()
    for (const event of engine.observe(observations, facts)) deliver(event)
    for (const event of engine.flush(facts)) deliver(event)
    title.update(engine.trace().count)
    schedule()
  }

  const start = (): (() => void) => {
    if (started) return () => undefined
    started = true
    stopped = false
    const disposers: Array<() => void> = []
    const listen = (
      target:
        | {
            addEventListener?(type: string, listener: () => void): void
            removeEventListener?(type: string, listener: () => void): void
          }
        | undefined,
      type: string,
      listener: () => void,
    ): void => {
      if (target?.addEventListener === undefined) return
      target.addEventListener(type, listener)
      if (target.removeEventListener !== undefined) {
        disposers.push(() => target.removeEventListener?.(type, listener))
      }
    }
    const status = uiSession?.sessionStatus
    if (status !== undefined) disposers.push(status.subscribe(run))
    if (sessions?.list !== undefined) disposers.push(sessions.list.subscribe(run))
    if (layout?.panelInfo !== undefined) disposers.push(layout.panelInfo.subscribe(run))
    disposers.push(preferences.subscribe(run))
    listen(doc, 'visibilitychange', run)
    listen(win, 'focus', run)
    listen(win, 'blur', run)
    const gesture = (): void => {
      sound.unlock()
      run()
    }
    listen(doc, 'pointerdown', gesture)
    listen(doc, 'keydown', gesture)
    run()
    return () => {
      stopped = true
      started = false
      if (timer !== undefined) clearTimeout(timer)
      for (const dispose of disposers.splice(0)) dispose()
      title.dispose()
    }
  }

  return {
    preferences,
    permission,
    title,
    sound,
    notifier,
    start,
    run,
    open,
    focus,
    requestPermission() {
      void permission.request().then(() => run())
    },
    setPreference(name, value) {
      preferences.set(name, value)
      run()
    },
  }
}
