import { afterEach, describe, expect, it, vi } from 'vitest'
import { EN, type Translate } from '../src/client/i18n.ts'
import type { Notifier } from '../src/client/notifier.ts'
import type { StorageLike } from '../src/client/preferences.ts'
import type { DocumentLike, Runtime, RuntimeOptions, WindowLike } from '../src/client/runtime.ts'
import { createRuntime } from '../src/client/runtime.ts'
import type { Sound } from '../src/client/sound.ts'

const T0 = 1_700_000_000_000

const t: Translate = (key, params) => {
  const template = EN[key] ?? key
  if (params === undefined) return template
  return Object.entries(params).reduce(
    (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
    template,
  )
}

class FakeNotification {
  static permission = 'granted'
  static readonly instances: FakeNotification[] = []
  static requestPermission = async (): Promise<string> => {
    if (FakeNotification.permission === 'default') FakeNotification.permission = 'granted'
    return FakeNotification.permission
  }
  onclick: (() => void) | null = null
  onerror: (() => void) | null = null
  closed = false
  constructor(
    readonly title: string,
    readonly options: Record<string, unknown>,
  ) {
    FakeNotification.instances.push(this)
  }
  close(): void {
    this.closed = true
  }
}

/** A granted surface whose adapter reports every post as failed. */
function failingNotifier(): Notifier {
  return {
    supported: true,
    permission: () => 'granted',
    request: async () => 'granted',
    waiting: () => false,
    finished: () => false,
    dismiss: () => undefined,
  }
}

function capturingNotifier(): {
  readonly notifier: Notifier
  readonly posts: Array<{ readonly tag: string; readonly onError: (() => void) | undefined }>
} {
  const posts: Array<{ readonly tag: string; readonly onError: (() => void) | undefined }> = []
  return {
    notifier: {
      supported: true,
      permission: () => 'granted',
      request: async () => 'granted',
      waiting: () => false,
      finished: (_title, _count, tag, _activate, onError) => {
        posts.push({ tag, onError })
        return true
      },
      dismiss: () => undefined,
    },
    posts,
  }
}

interface RowState {
  readonly displayTitle?: string
  readonly title?: string
  readonly running?: boolean
  readonly parentId?: string
  readonly origin?: string
  readonly retainedBy?: { readonly mainView?: number }
}

interface StatusEntry {
  readonly running?: boolean
  readonly pendingInteraction?: { readonly key: string; readonly kind?: string }
}

interface HarnessOptions {
  readonly withStatus?: boolean
  readonly withLayout?: boolean
  readonly withNotification?: boolean
  readonly withWorkspace?: boolean
  readonly openFails?: boolean
  readonly postingFails?: boolean
  readonly notifier?: Notifier
  readonly rows?: ReadonlyArray<readonly [string, RowState]>
  readonly status?: ReadonlyArray<readonly [string, StatusEntry]>
  readonly focused?: boolean
  readonly hidden?: boolean
  readonly panel?: string | null
  readonly permission?: string
  readonly audioUnlocked?: boolean
  readonly storage?: StorageLike | null
  readonly title?: string
}

function memoryStorage(): StorageLike & { readonly values: Record<string, string> } {
  const values: Record<string, string> = {}
  return {
    values,
    getItem: (key) => values[key] ?? null,
    setItem: (key, value) => {
      values[key] = value
    },
  }
}

function harness(options: HarnessOptions = {}) {
  vi.useFakeTimers()
  vi.setSystemTime(T0)
  FakeNotification.permission = options.permission ?? 'granted'
  FakeNotification.instances.length = 0
  const focused = { value: options.focused ?? false }
  const visibility = { value: options.hidden === true ? 'hidden' : 'visible' }
  const panel = { value: options.panel ?? null }
  const unlocked = { value: options.audioUnlocked ?? false }
  const opened: string[] = []
  const focusCalls: number[] = []
  const unlockCalls: number[] = []
  const rows = new Map<string, RowState>(options.rows ?? [])
  const status = new Map<string, StatusEntry>(options.status ?? [])
  const statusRead = { fail: false }
  const listeners = {
    status: new Set<() => void>(),
    list: new Set<() => void>(),
    panel: new Set<() => void>(),
  }
  const emit = (kind: keyof typeof listeners): void => {
    for (const listener of listeners[kind]) listener()
  }
  const list = {
    getSnapshot: () => ({ ids: [...rows.keys()], byId: Object.fromEntries(rows) }),
    subscribe: (listener: () => void) => {
      listeners.list.add(listener)
      return () => listeners.list.delete(listener)
    },
  }
  const sessionStatus = {
    getSnapshot: () => {
      if (statusRead.fail) throw new Error('status read failed')
      return status
    },
    subscribe: (listener: () => void) => {
      listeners.status.add(listener)
      return () => listeners.status.delete(listener)
    },
  }
  const panelInfo = {
    getSnapshot: () => ({ activePanelId: panel.value }),
    subscribe: (listener: () => void) => {
      listeners.panel.add(listener)
      return () => listeners.panel.delete(listener)
    },
  }
  const ctx = {
    get(name: string): unknown {
      if (name === 'sessions') return { list }
      if (name === 'uiSession') {
        return options.withStatus === false ? undefined : { sessionStatus }
      }
      if (name === 'layout') {
        return options.withLayout === false ? undefined : { panelInfo }
      }
      if (name === 'uiWorkspace') {
        if (options.withWorkspace === false) return undefined
        return {
          openSession: (sessionId: string) => {
            if (options.openFails === true) throw new Error('session gone')
            opened.push(sessionId)
          },
        }
      }
      return undefined
    },
  }
  const documentListeners = new Map<string, Set<() => void>>()
  const windowListeners = new Map<string, Set<() => void>>()
  const listen = (
    store: Map<string, Set<() => void>>,
    type: string,
    listener: () => void,
  ): void => {
    const set = store.get(type) ?? new Set()
    set.add(listener)
    store.set(type, set)
  }
  const unlisten = (
    store: Map<string, Set<() => void>>,
    type: string,
    listener: () => void,
  ): void => {
    store.get(type)?.delete(listener)
  }
  const doc: DocumentLike = {
    title: options.title ?? 'Session — DeepSeek Product',
    hasFocus: () => focused.value,
    get visibilityState() {
      return visibility.value
    },
    addEventListener: (type, listener) => listen(documentListeners, type, listener),
    removeEventListener: (type, listener) => unlisten(documentListeners, type, listener),
  }
  const page = options.storage === undefined ? memoryStorage() : undefined
  const win: WindowLike = {
    ...(options.withNotification === false ? {} : { Notification: FakeNotification }),
    ...(page === undefined ? {} : { localStorage: page }),
    addEventListener: (type, listener) => listen(windowListeners, type, listener),
    removeEventListener: (type, listener) => unlisten(windowListeners, type, listener),
    focus: () => {
      focusCalls.push(1)
    },
  }
  const sound: Sound = {
    available: true,
    unlocked: () => unlocked.value,
    unlock: () => {
      unlockCalls.push(1)
      unlocked.value = true
    },
    play: vi.fn(),
  }
  const runtimeOptions: RuntimeOptions = {
    translate: t,
    document: doc,
    window: win,
    sound,
    ...(options.notifier === undefined ? {} : { notifier: options.notifier }),
    ...(options.postingFails === true ? { notifier: failingNotifier() } : {}),
    ...(options.storage === undefined ? {} : { storage: options.storage }),
  }
  const runtime: Runtime = createRuntime(ctx, runtimeOptions)
  const stop = runtime.start()
  const fire = (store: Map<string, Set<() => void>>, type: string): void => {
    for (const listener of store.get(type) ?? []) listener()
  }
  return {
    runtime,
    doc,
    win,
    opened,
    focusCalls,
    unlockCalls,
    sound,
    stop,
    setRow(id: string, patch: RowState): void {
      rows.set(id, { ...(rows.get(id) ?? {}), ...patch })
      emit('list')
    },
    removeRow(id: string): void {
      rows.delete(id)
      emit('list')
    },
    setStatus(id: string, entry: StatusEntry | undefined): void {
      if (entry === undefined) status.delete(id)
      else status.set(id, entry)
      emit('status')
    },
    setStatusFails(fails: boolean): void {
      statusRead.fail = fails
      emit('status')
    },
    retitle(title: string): void {
      doc.title = title
    },
    setFocused(value: boolean): void {
      focused.value = value
      fire(windowListeners, value ? 'focus' : 'blur')
    },
    setPanel(value: string | null): void {
      panel.value = value
      emit('panel')
    },
    setVisibility(state: 'hidden' | 'visible'): void {
      visibility.value = state
      fire(documentListeners, 'visibilitychange')
    },
    fireDocument(type: string): void {
      fire(documentListeners, type)
    },
    advance(ms: number): void {
      vi.advanceTimersByTime(ms)
    },
  }
}

function questions(kind = 'question'): StatusEntry {
  return { running: true, pendingInteraction: { key: 'a', kind } }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('runtime source and finished delivery', () => {
  it('delivers one finished signal from the sessions.list fallback and no waiting signal', () => {
    const h = harness({
      withStatus: false,
      rows: [['s1', { running: true, displayTitle: 'Session 1' }]],
    })
    h.setRow('s1', { running: false })
    h.advance(7000)
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
    expect(FakeNotification.instances).toHaveLength(1)
    expect(FakeNotification.instances[0]?.title).toBe('Session 1')
    expect(FakeNotification.instances[0]?.options.body).toBe('Turn finished')
  })

  it('closes the OS notification when the waiting interaction is answered elsewhere', () => {
    const h = harness({
      withStatus: true,
      rows: [['s1', { running: true, displayTitle: 'Session 1' }]],
      status: [['s1', questions('approval')]],
      audioUnlocked: false,
    })
    expect(FakeNotification.instances).toHaveLength(1)
    h.setStatus('s1', { running: true })
    expect(FakeNotification.instances[0]?.closed).toBe(true)
    expect(h.doc.title).toBe('Session — DeepSeek Product')
  })

  it('keeps a pending interaction and its trace when the session status read fails', () => {
    const h = harness({
      withStatus: true,
      rows: [['s1', { running: true, displayTitle: 'Session 1' }]],
      status: [['s1', questions('question')]],
      audioUnlocked: false,
    })
    expect(FakeNotification.instances).toHaveLength(1)
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
    h.setStatusFails(true)
    expect(FakeNotification.instances).toHaveLength(1)
    expect(FakeNotification.instances[0]?.closed).toBe(false)
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
    h.setStatusFails(false)
    h.setStatus('s1', questions('question'))
    expect(FakeNotification.instances).toHaveLength(1)
    expect(FakeNotification.instances[0]?.closed).toBe(false)
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
  })

  it('posts the session title and fixed event text to the OS when the owner is away', () => {
    const h = harness({
      withStatus: true,
      rows: [['s1', { running: true, displayTitle: 'Fix the parser' }]],
      status: [['s1', questions('approval')]],
      audioUnlocked: false,
    })
    expect(FakeNotification.instances).toHaveLength(1)
    expect(FakeNotification.instances[0]?.title).toBe('Fix the parser')
    expect(FakeNotification.instances[0]?.options.body).toBe('Approval needed')
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
  })

  it('posts one waiting notification per kind with its fixed body', () => {
    for (const [kind, body] of [
      ['approval', 'Approval needed'],
      ['question', 'A question needs your answer'],
      ['plan-review', 'A plan needs your review'],
    ] as const) {
      const h = harness({
        withStatus: true,
        rows: [['s1', { running: true, displayTitle: 'Fix the parser' }]],
        status: [['s1', questions(kind)]],
        audioUnlocked: false,
      })
      expect(FakeNotification.instances).toHaveLength(1)
      expect(FakeNotification.instances[0]?.title).toBe('Fix the parser')
      expect(FakeNotification.instances[0]?.options.body).toBe(body)
      expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
    }
  })

  it('uses the localized Session fallback for an untitled session', () => {
    const h = harness({ rows: [['s1', { running: true }]] })
    h.setRow('s1', { running: false })
    h.advance(7000)
    expect(FakeNotification.instances[0]?.title).toBe('Session')
  })

  it('keeps the pending state and the title when the owner dismisses the system notification', () => {
    const h = harness({
      withStatus: true,
      rows: [['s1', { running: true, displayTitle: 'Session 1' }]],
      status: [['s1', questions()]],
      audioUnlocked: false,
    })
    expect(FakeNotification.instances).toHaveLength(1)
    FakeNotification.instances[0]?.close()
    h.runtime.run()
    expect(FakeNotification.instances).toHaveLength(1)
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
    h.setStatus('s1', { running: true })
    expect(h.doc.title).toBe('Session — DeepSeek Product')
  })
})

describe('runtime viewing rule', () => {
  it('stays silent for a new question in the conversation being watched', () => {
    const h = harness({
      withStatus: true,
      rows: [['s1', { running: true, displayTitle: 'Session 1', retainedBy: { mainView: 1 } }]],
      status: [['s1', questions()]],
      focused: true,
      panel: null,
      audioUnlocked: true,
    })
    h.runtime.run()
    expect(FakeNotification.instances).toHaveLength(0)
    expect(vi.mocked(h.sound.play).mock.calls).toHaveLength(0)
    expect(h.doc.title).toBe('Session — DeepSeek Product')
  })

  it('posts a question for another chat while the window shows chat B', () => {
    const h = harness({
      withStatus: true,
      rows: [
        ['s1', { running: true, displayTitle: 'Fix the parser' }],
        ['s2', { running: true, displayTitle: 'Session 2', retainedBy: { mainView: 1 } }],
      ],
      status: [['s1', questions()]],
      focused: true,
      panel: null,
      audioUnlocked: false,
    })
    expect(FakeNotification.instances).toHaveLength(1)
    expect(FakeNotification.instances[0]?.title).toBe('Fix the parser')
    expect(h.opened).toEqual([])
  })

  it('posts a question for the session Settings covers', () => {
    const h = harness({
      withStatus: true,
      rows: [['s1', { running: true, displayTitle: 'Session 1', retainedBy: { mainView: 1 } }]],
      status: [['s1', questions()]],
      focused: true,
      panel: 'settings',
      audioUnlocked: false,
    })
    expect(FakeNotification.instances).toHaveLength(1)
    expect(FakeNotification.instances[0]?.title).toBe('Session 1')
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
  })

  it('posts an eligible finish while Settings covers the session', () => {
    const h = harness({
      rows: [['s1', { running: true, displayTitle: 'Session 1', retainedBy: { mainView: 1 } }]],
      focused: true,
      panel: 'settings',
    })
    h.setRow('s1', { running: false })
    h.advance(7000)
    expect(FakeNotification.instances).toHaveLength(1)
    expect(FakeNotification.instances[0]?.title).toBe('Session 1')
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
  })

  it('treats an absent panel source as the conversation', () => {
    const h = harness({
      withStatus: true,
      withLayout: false,
      rows: [['s1', { running: true, displayTitle: 'Session 1', retainedBy: { mainView: 1 } }]],
      status: [['s1', questions()]],
      focused: true,
      audioUnlocked: true,
    })
    expect(FakeNotification.instances).toHaveLength(0)
    expect(vi.mocked(h.sound.play).mock.calls).toHaveLength(0)
    expect(h.doc.title).toBe('Session — DeepSeek Product')
  })

  it('posts when the window is hidden even if it still reports focus', () => {
    const h = harness({
      rows: [['s1', { running: true, displayTitle: 'Session 1', retainedBy: { mainView: 1 } }]],
      focused: true,
      hidden: true,
      panel: null,
      audioUnlocked: false,
    })
    h.setRow('s1', { running: false })
    h.advance(7000)
    expect(FakeNotification.instances).toHaveLength(1)
    expect(FakeNotification.instances[0]?.title).toBe('Session 1')
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
  })

  it('posts a new question when only the visible document becomes hidden', () => {
    const h = harness({
      withStatus: true,
      rows: [['s1', { running: true, displayTitle: 'Session 1', retainedBy: { mainView: 1 } }]],
      focused: true,
      panel: null,
      audioUnlocked: false,
    })
    h.setVisibility('hidden')
    h.setStatus('s1', {
      running: true,
      pendingInteraction: { key: 'b', kind: 'question' },
    })
    expect(FakeNotification.instances).toHaveLength(1)
    expect(FakeNotification.instances[0]?.title).toBe('Session 1')
    expect(FakeNotification.instances[0]?.options.body).toBe('A question needs your answer')
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
  })

  it('posts a finished turn when only the visible document becomes hidden', () => {
    const h = harness({
      rows: [['s1', { running: true, displayTitle: 'Session 1', retainedBy: { mainView: 1 } }]],
      focused: true,
      panel: null,
      audioUnlocked: false,
    })
    h.setVisibility('hidden')
    h.setRow('s1', { running: false })
    h.advance(7000)
    expect(FakeNotification.instances).toHaveLength(1)
    expect(FakeNotification.instances[0]?.title).toBe('Session 1')
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
  })

  it('posts a finished turn when only focus differs from the watched case', () => {
    const h = harness({
      rows: [['s1', { running: true, displayTitle: 'Session 1', retainedBy: { mainView: 1 } }]],
      focused: false,
      panel: null,
      audioUnlocked: false,
    })
    h.setRow('s1', { running: false })
    h.advance(7000)
    expect(FakeNotification.instances).toHaveLength(1)
    expect(FakeNotification.instances[0]?.title).toBe('Session 1')
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
  })

  it('posts a question when only focus differs from the watched case', () => {
    const h = harness({
      withStatus: true,
      rows: [['s1', { running: true, displayTitle: 'Session 1', retainedBy: { mainView: 1 } }]],
      status: [['s1', questions()]],
      focused: false,
      panel: null,
      audioUnlocked: false,
    })
    expect(FakeNotification.instances).toHaveLength(1)
    expect(FakeNotification.instances[0]?.title).toBe('Session 1')
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
  })

  it('stays silent when a turn finishes in the focused conversation', () => {
    const h = harness({
      rows: [['s1', { running: true, displayTitle: 'Session 1', retainedBy: { mainView: 1 } }]],
      focused: true,
      panel: null,
      audioUnlocked: true,
    })
    h.setRow('s1', { running: false })
    h.advance(7000)
    expect(FakeNotification.instances).toHaveLength(0)
    expect(vi.mocked(h.sound.play).mock.calls).toHaveLength(0)
    expect(h.doc.title).toBe('Session — DeepSeek Product')
  })
})

describe('runtime delivery and sound', () => {
  it('posts a short finished turn on another chat without a sound', () => {
    const h = harness({
      rows: [
        ['s1', { running: false, displayTitle: 'Session 1' }],
        ['s2', { running: true, displayTitle: 'Session 2', retainedBy: { mainView: 1 } }],
      ],
      focused: true,
      panel: null,
      audioUnlocked: true,
    })
    h.setRow('s1', { running: true })
    h.setRow('s1', { running: false })
    h.advance(7000)
    expect(FakeNotification.instances).toHaveLength(1)
    expect(vi.mocked(h.sound.play).mock.calls).toHaveLength(0)
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
  })

  it('plays one sound when a granted adapter reports a failed post', () => {
    const h = harness({
      postingFails: true,
      rows: [['s1', { running: false, displayTitle: 'Session 1' }]],
      audioUnlocked: true,
    })
    h.setRow('s1', { running: true })
    h.setRow('s1', { running: false })
    h.advance(7000)
    expect(FakeNotification.instances).toHaveLength(0)
    expect(vi.mocked(h.sound.play).mock.calls).toHaveLength(1)
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
  })

  it('plays the sound when permission is denied and the audio is unlocked', () => {
    const h = harness({
      permission: 'denied',
      rows: [['s1', { running: false, displayTitle: 'Session 1' }]],
      audioUnlocked: true,
    })
    h.setRow('s1', { running: true })
    h.setRow('s1', { running: false })
    h.advance(7000)
    expect(FakeNotification.instances).toHaveLength(0)
    expect(vi.mocked(h.sound.play).mock.calls).toHaveLength(1)
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
  })

  it('plays the sound while permission is unset and the audio is unlocked', () => {
    const h = harness({
      permission: 'default',
      rows: [['s1', { running: false, displayTitle: 'Session 1' }]],
      audioUnlocked: true,
    })
    h.setRow('s1', { running: true })
    h.setRow('s1', { running: false })
    h.advance(7000)
    expect(FakeNotification.instances).toHaveLength(0)
    expect(vi.mocked(h.sound.play).mock.calls).toHaveLength(1)
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
  })

  it('plays the sound when the system switch is off', () => {
    const h = harness({
      rows: [['s1', { running: false, displayTitle: 'Session 1' }]],
      audioUnlocked: true,
    })
    h.runtime.setPreference('system', false)
    h.setRow('s1', { running: true })
    h.setRow('s1', { running: false })
    h.advance(7000)
    expect(FakeNotification.instances).toHaveLength(0)
    expect(vi.mocked(h.sound.play).mock.calls).toHaveLength(1)
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
  })

  it('shares the sound rate limit with a waiting sound 4999 ms earlier', () => {
    const h = harness({
      withStatus: true,
      postingFails: true,
      rows: [
        ['s1', { running: true, displayTitle: 'A' }],
        ['s2', { running: true, displayTitle: 'B' }],
      ],
      audioUnlocked: true,
    })
    h.setRow('s2', { running: false })
    h.advance(2000)
    h.advance(1)
    h.setStatus('s1', questions('approval'))
    expect(vi.mocked(h.sound.play).mock.calls).toHaveLength(1)
    h.advance(4999)
    expect(vi.mocked(h.sound.play).mock.calls).toHaveLength(1)
  })

  it('plays the finished sound 5000 ms after a waiting sound', () => {
    const h = harness({
      withStatus: true,
      postingFails: true,
      rows: [
        ['s1', { running: true, displayTitle: 'A' }],
        ['s2', { running: true, displayTitle: 'B' }],
      ],
      audioUnlocked: true,
    })
    h.setRow('s2', { running: false })
    h.advance(2000)
    h.setStatus('s1', questions('approval'))
    expect(vi.mocked(h.sound.play).mock.calls).toHaveLength(1)
    h.advance(5000)
    expect(vi.mocked(h.sound.play).mock.calls).toHaveLength(2)
  })

  it('plays one fallback sound when a successful toast post fails asynchronously', () => {
    const h = harness({
      rows: [['s1', { running: false, displayTitle: 'Session 1' }]],
      audioUnlocked: true,
    })
    h.setRow('s1', { running: true })
    h.setRow('s1', { running: false })
    h.advance(7000)
    expect(FakeNotification.instances).toHaveLength(1)
    expect(vi.mocked(h.sound.play).mock.calls).toHaveLength(0)
    const onError = FakeNotification.instances[0]?.onerror
    onError?.()
    expect(vi.mocked(h.sound.play).mock.calls).toHaveLength(1)
    onError?.()
    FakeNotification.instances[0]?.onerror?.()
    expect(vi.mocked(h.sound.play).mock.calls).toHaveLength(1)
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
  })

  it('does not play an older fallback sound after the same session finishes again', () => {
    const capture = capturingNotifier()
    const h = harness({
      notifier: capture.notifier,
      rows: [['s1', { running: false, displayTitle: 'Session 1' }]],
      audioUnlocked: true,
    })
    h.setRow('s1', { running: true })
    h.setRow('s1', { running: false })
    h.advance(7000)
    expect(capture.posts).toHaveLength(1)
    h.setFocused(true)
    h.setRow('s1', { retainedBy: { mainView: 1 } })
    expect(h.doc.title).toBe('Session — DeepSeek Product')
    h.setFocused(false)
    h.setRow('s1', { retainedBy: {} })
    h.setRow('s1', { running: true })
    h.setRow('s1', { running: false })
    h.advance(7000)
    expect(capture.posts).toHaveLength(2)
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
    capture.posts[0]?.onError?.()
    expect(vi.mocked(h.sound.play).mock.calls).toHaveLength(0)
    capture.posts[1]?.onError?.()
    expect(vi.mocked(h.sound.play).mock.calls).toHaveLength(1)
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
  })

  it('does not add a fallback sound on an asynchronous error for a long turn', () => {
    const h = harness({
      rows: [['s1', { running: true, displayTitle: 'Session 1' }]],
      audioUnlocked: true,
    })
    h.setRow('s1', { running: false })
    h.advance(7000)
    expect(FakeNotification.instances).toHaveLength(1)
    expect(vi.mocked(h.sound.play).mock.calls).toHaveLength(1)
    h.advance(5000)
    FakeNotification.instances[0]?.onerror?.()
    expect(vi.mocked(h.sound.play).mock.calls).toHaveLength(1)
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
  })

  it('does not play a fallback sound on an asynchronous error after the master switch is off', () => {
    const h = harness({
      rows: [['s1', { running: false, displayTitle: 'Session 1' }]],
      audioUnlocked: true,
    })
    h.setRow('s1', { running: true })
    h.setRow('s1', { running: false })
    h.advance(7000)
    expect(FakeNotification.instances).toHaveLength(1)
    const onError = FakeNotification.instances[0]?.onerror
    h.runtime.setPreference('enabled', false)
    onError?.()
    expect(vi.mocked(h.sound.play).mock.calls).toHaveLength(0)
    expect(h.doc.title).toBe('Session — DeepSeek Product')
  })

  it('does not play a fallback sound on an asynchronous error after the finished session is viewed', () => {
    const h = harness({
      rows: [['s1', { running: false, displayTitle: 'Session 1' }]],
      audioUnlocked: true,
    })
    h.setRow('s1', { running: true })
    h.setRow('s1', { running: false })
    h.advance(7000)
    expect(FakeNotification.instances).toHaveLength(1)
    const onError = FakeNotification.instances[0]?.onerror
    h.setFocused(true)
    h.setRow('s1', { retainedBy: { mainView: 1 } })
    expect(h.doc.title).toBe('Session — DeepSeek Product')
    onError?.()
    expect(vi.mocked(h.sound.play).mock.calls).toHaveLength(0)
    expect(h.doc.title).toBe('Session — DeepSeek Product')
  })

  it('does not play a fallback sound on an asynchronous summary error after every finished session is viewed', () => {
    const h = harness({
      rows: [
        ['a', { running: false, displayTitle: 'A' }],
        ['b', { running: false, displayTitle: 'B' }],
      ],
      audioUnlocked: true,
    })
    h.setRow('a', { running: true })
    h.setRow('b', { running: true })
    h.setRow('a', { running: false })
    h.setRow('b', { running: false })
    h.advance(7000)
    expect(FakeNotification.instances).toHaveLength(1)
    expect(FakeNotification.instances[0]?.title).toBe('2 sessions finished')
    const onError = FakeNotification.instances[0]?.onerror
    h.setFocused(true)
    h.setRow('a', { retainedBy: { mainView: 1 } })
    h.setRow('a', { retainedBy: {} })
    h.setRow('b', { retainedBy: { mainView: 1 } })
    expect(h.doc.title).toBe('Session — DeepSeek Product')
    onError?.()
    expect(vi.mocked(h.sound.play).mock.calls).toHaveLength(0)
    expect(h.doc.title).toBe('Session — DeepSeek Product')
  })

  it('plays one fallback sound on an asynchronous summary error while any finished session is unseen', () => {
    const h = harness({
      rows: [
        ['a', { running: false, displayTitle: 'A' }],
        ['b', { running: false, displayTitle: 'B' }],
      ],
      audioUnlocked: true,
    })
    h.setRow('a', { running: true })
    h.setRow('b', { running: true })
    h.setRow('a', { running: false })
    h.setRow('b', { running: false })
    h.advance(7000)
    expect(FakeNotification.instances).toHaveLength(1)
    const onError = FakeNotification.instances[0]?.onerror
    h.setFocused(true)
    h.setRow('a', { retainedBy: { mainView: 1 } })
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
    onError?.()
    expect(vi.mocked(h.sound.play).mock.calls).toHaveLength(1)
    onError?.()
    expect(vi.mocked(h.sound.play).mock.calls).toHaveLength(1)
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
  })

  it('does not play a fallback sound on an asynchronous error inside the rate limit', () => {
    const h = harness({
      withStatus: true,
      rows: [
        ['s1', { running: true, displayTitle: 'A' }],
        ['s2', { running: true, displayTitle: 'B' }],
      ],
      audioUnlocked: true,
    })
    h.setRow('s2', { running: false })
    h.advance(2000)
    h.advance(1)
    h.setStatus('s1', questions('approval'))
    expect(vi.mocked(h.sound.play).mock.calls).toHaveLength(1)
    h.advance(4999)
    expect(FakeNotification.instances).toHaveLength(2)
    FakeNotification.instances.at(-1)?.onerror?.()
    expect(vi.mocked(h.sound.play).mock.calls).toHaveLength(1)
    expect(h.doc.title).toBe('(2) Session — DeepSeek Product')
  })

  it('does not play a fallback sound when audio is locked or the sound switch is off', () => {
    const locked = harness({
      rows: [['s1', { running: false, displayTitle: 'Session 1' }]],
      audioUnlocked: false,
    })
    locked.setRow('s1', { running: true })
    locked.setRow('s1', { running: false })
    locked.advance(7000)
    expect(FakeNotification.instances).toHaveLength(1)
    FakeNotification.instances[0]?.onerror?.()
    expect(vi.mocked(locked.sound.play).mock.calls).toHaveLength(0)

    const muted = harness({
      rows: [['s1', { running: false, displayTitle: 'Session 1' }]],
      audioUnlocked: true,
    })
    muted.runtime.setPreference('sound', false)
    muted.setRow('s1', { running: true })
    muted.setRow('s1', { running: false })
    muted.advance(7000)
    expect(FakeNotification.instances).toHaveLength(1)
    FakeNotification.instances[0]?.onerror?.()
    expect(vi.mocked(muted.sound.play).mock.calls).toHaveLength(0)
    expect(muted.doc.title).toBe('(1) Session — DeepSeek Product')
  })

  it('carries the signal on the title alone when the Notification interface is absent', () => {
    const h = harness({
      withNotification: false,
      rows: [['s1', { running: false, displayTitle: 'Session 1' }]],
      audioUnlocked: false,
    })
    h.setRow('s1', { running: true })
    h.setRow('s1', { running: false })
    h.advance(7000)
    expect(FakeNotification.instances).toHaveLength(0)
    expect(vi.mocked(h.sound.play).mock.calls).toHaveLength(0)
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
  })

  it('plays the sound on a surface without the Notification interface', () => {
    const h = harness({
      withNotification: false,
      rows: [['s1', { running: false, displayTitle: 'Session 1' }]],
      audioUnlocked: true,
    })
    h.setRow('s1', { running: true })
    h.setRow('s1', { running: false })
    h.advance(7000)
    expect(FakeNotification.instances).toHaveLength(0)
    expect(vi.mocked(h.sound.play).mock.calls).toHaveLength(1)
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
  })

  it('carries the signal on the title alone when permission is unset and audio is locked', () => {
    const h = harness({
      permission: 'default',
      rows: [['s1', { running: false, displayTitle: 'Session 1' }]],
      audioUnlocked: false,
    })
    h.setRow('s1', { running: true })
    h.setRow('s1', { running: false })
    h.advance(7000)
    expect(FakeNotification.instances).toHaveLength(0)
    expect(vi.mocked(h.sound.play).mock.calls).toHaveLength(0)
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
  })

  it('keeps session ids and interaction keys out of notification options and tags', () => {
    const sessionId = 'session-secret-4f8c'
    const key = 'interaction-secret-9a2e'
    const h = harness({
      withStatus: true,
      rows: [[sessionId, { running: true, displayTitle: 'Fix the parser' }]],
      status: [[sessionId, { running: true, pendingInteraction: { key, kind: 'question' } }]],
      audioUnlocked: false,
    })
    expect(FakeNotification.instances).toHaveLength(1)
    const waiting = FakeNotification.instances[0]
    expect(waiting?.options.tag).toEqual(expect.any(String))
    const waitingOptions = JSON.stringify(waiting?.options)
    expect(waitingOptions).not.toContain(sessionId)
    expect(waitingOptions).not.toContain(key)
    h.setStatus(sessionId, undefined)
    h.setRow(sessionId, { running: false })
    h.advance(7000)
    expect(FakeNotification.instances).toHaveLength(2)
    const finished = FakeNotification.instances[1]
    expect(finished?.title).toBe('Fix the parser')
    expect(finished?.options.tag).toEqual(expect.any(String))
    const finishedOptions = JSON.stringify(finished?.options)
    expect(finishedOptions).not.toContain(sessionId)
    expect(finishedOptions).not.toContain(key)
    expect(finished?.options.tag).not.toBe(waiting?.options.tag)
    expect(waiting?.closed).toBe(true)
  })

  it('closes the previous single-session finish toast on a new finish', () => {
    const h = harness({
      rows: [['s1', { running: false, displayTitle: 'Session 1' }]],
      audioUnlocked: false,
    })
    h.setRow('s1', { running: true })
    h.setRow('s1', { running: false })
    h.advance(7000)
    expect(FakeNotification.instances).toHaveLength(1)
    h.setRow('s1', { running: true })
    h.setRow('s1', { running: false })
    h.advance(7000)
    expect(FakeNotification.instances).toHaveLength(2)
    expect(FakeNotification.instances[0]?.closed).toBe(true)
    expect(FakeNotification.instances[1]?.closed).toBe(false)
    expect(FakeNotification.instances[1]?.title).toBe('Session 1')
  })

  it('does not post a second OS notification for the same waiting signal', () => {
    const h = harness({
      withStatus: true,
      rows: [['s1', { running: true, displayTitle: 'Session 1' }]],
      status: [['s1', questions('approval')]],
      audioUnlocked: false,
    })
    h.runtime.run()
    h.runtime.run()
    expect(FakeNotification.instances).toHaveLength(1)
  })

  it('stays silent for a projected child session', () => {
    const h = harness({
      withStatus: true,
      rows: [
        [
          'child',
          {
            running: true,
            displayTitle: 'Child',
            parentId: 'parent',
            origin: 'subagent',
          },
        ],
      ],
      status: [['child', questions()]],
      audioUnlocked: true,
    })
    expect(FakeNotification.instances).toHaveLength(0)
    expect(vi.mocked(h.sound.play).mock.calls).toHaveLength(0)
    expect(h.doc.title).toBe('Session — DeepSeek Product')
  })
})

describe('runtime delivery-time recheck', () => {
  it('drops a session viewed before the burst fires', () => {
    const h = harness({
      rows: [['s1', { running: true, displayTitle: 'Session 1' }]],
      audioUnlocked: true,
    })
    h.setRow('s1', { running: false })
    h.advance(2000)
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
    h.setFocused(true)
    h.setRow('s1', { retainedBy: { mainView: 1 } })
    expect(h.doc.title).toBe('Session — DeepSeek Product')
    h.advance(5000)
    expect(FakeNotification.instances).toHaveLength(0)
    expect(vi.mocked(h.sound.play).mock.calls).toHaveLength(0)
  })

  it('keeps a session opened and left again out of the burst', () => {
    const h = harness({
      rows: [
        ['a', { running: true, displayTitle: 'A' }],
        ['b', { running: true, displayTitle: 'B' }],
        ['c', { running: true, displayTitle: 'C' }],
      ],
      focused: true,
      panel: null,
      audioUnlocked: false,
    })
    h.setRow('a', { running: false })
    h.setRow('b', { running: false })
    h.advance(2000)
    h.setRow('a', { retainedBy: { mainView: 1 } })
    h.setRow('a', { retainedBy: {} })
    h.setRow('c', { retainedBy: { mainView: 1 } })
    h.advance(5000)
    expect(FakeNotification.instances).toHaveLength(1)
    expect(FakeNotification.instances[0]?.title).toBe('B')
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
  })

  it('delivers nothing when the master switch is disabled before the burst fires', () => {
    const h = harness({
      rows: [['s1', { running: true, displayTitle: 'Session 1' }]],
      audioUnlocked: true,
    })
    h.setRow('s1', { running: false })
    h.advance(2000)
    h.runtime.setPreference('enabled', false)
    h.advance(5000)
    expect(FakeNotification.instances).toHaveLength(0)
    expect(vi.mocked(h.sound.play).mock.calls).toHaveLength(0)
    expect(h.doc.title).toBe('Session — DeepSeek Product')
  })

  it('suppresses every channel while the master switch is off', () => {
    const h = harness({
      rows: [['s1', { running: true, displayTitle: 'Session 1' }]],
      withStatus: true,
      status: [['s1', questions('approval')]],
      audioUnlocked: true,
    })
    h.runtime.setPreference('enabled', false)
    const sent = FakeNotification.instances.length
    h.setRow('s1', { running: false })
    h.advance(7000)
    expect(FakeNotification.instances).toHaveLength(sent)
    expect(vi.mocked(h.sound.play).mock.calls).toHaveLength(1)
    expect(h.doc.title).toBe('Session — DeepSeek Product')
  })
})

describe('runtime trace lifetimes', () => {
  it('replaces the waiting notification and counts the session once', () => {
    const h = harness({
      withStatus: true,
      rows: [
        ['s1', { running: true, displayTitle: 'Session 1' }],
        ['s2', { running: true, displayTitle: 'Session 2', retainedBy: { mainView: 1 } }],
      ],
      status: [['s1', questions('approval')]],
      focused: true,
      panel: null,
      audioUnlocked: false,
    })
    h.setStatus('s1', {
      running: true,
      pendingInteraction: { key: 'b', kind: 'question' },
    })
    expect(FakeNotification.instances).toHaveLength(2)
    expect(FakeNotification.instances[0]?.closed).toBe(true)
    expect(FakeNotification.instances[1]?.closed).toBe(false)
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
    h.setStatus('s1', { running: true })
    expect(FakeNotification.instances[1]?.closed).toBe(true)
    expect(h.doc.title).toBe('Session — DeepSeek Product')
  })

  it('keeps a waiting trace after viewing and clears it when answered', () => {
    const h = harness({
      withStatus: true,
      rows: [
        ['s1', { running: true, displayTitle: 'Session 1' }],
        ['s2', { running: true, displayTitle: 'Session 2', retainedBy: { mainView: 1 } }],
      ],
      status: [['s1', questions('approval')]],
      focused: true,
      panel: null,
      audioUnlocked: false,
    })
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
    h.setRow('s1', { retainedBy: { mainView: 1 } })
    h.setRow('s2', { retainedBy: {} })
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
    h.setStatus('s1', { running: true })
    expect(h.doc.title).toBe('Session — DeepSeek Product')
  })

  it('clears the finished trace when its session is viewed', () => {
    const h = harness({ rows: [['s1', { running: true, displayTitle: 'Session 1' }]] })
    h.setRow('s1', { running: false })
    h.advance(7000)
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
    expect(FakeNotification.instances).toHaveLength(1)
    h.setFocused(true)
    h.setRow('s1', { retainedBy: { mainView: 1 } })
    expect(h.doc.title).toBe('Session — DeepSeek Product')
  })

  it('keeps the title when a finished OS notification expires', () => {
    const h = harness({ rows: [['s1', { running: true, displayTitle: 'Session 1' }]] })
    h.setRow('s1', { running: false })
    h.advance(7000)
    FakeNotification.instances[0]?.close()
    h.runtime.run()
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
  })

  it('reapplies the trace after a host rewrite and keeps the latest title on view', () => {
    const h = harness({
      rows: [['s1', { running: true, displayTitle: 'Session 1' }]],
      audioUnlocked: false,
    })
    h.setRow('s1', { running: false })
    h.advance(7000)
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
    h.retitle('Settings — DeepSeek Product')
    h.runtime.run()
    expect(h.doc.title).toBe('(1) Settings — DeepSeek Product')
    h.setFocused(true)
    h.setRow('s1', { retainedBy: { mainView: 1 } })
    expect(h.doc.title).toBe('Settings — DeepSeek Product')
  })
})

describe('runtime title, storage, and permission', () => {
  it('delivers with a blocked preference store and keeps changes in memory', () => {
    const throwing: StorageLike = {
      getItem: () => {
        throw new Error('SecurityError')
      },
      setItem: () => {
        throw new Error('SecurityError')
      },
    }
    const h = harness({
      storage: throwing,
      rows: [['s1', { running: true, displayTitle: 'Session 1' }]],
      audioUnlocked: false,
    })
    h.setRow('s1', { running: false })
    h.advance(7000)
    expect(FakeNotification.instances).toHaveLength(1)
    h.runtime.setPreference('sound', false)
    expect(h.runtime.preferences.getSnapshot().sound).toBe(false)
  })

  it('requests permission from the control and reads the new state', async () => {
    const h = harness({
      permission: 'default',
      rows: [['s1', { running: true, displayTitle: 'Session 1' }]],
    })
    expect(h.runtime.permission.getSnapshot()).toBe('default')
    h.runtime.requestPermission()
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(h.runtime.permission.getSnapshot()).toBe('granted')
  })

  it('reads a permission granted externally before an immediate waiting event', () => {
    const h = harness({
      withStatus: true,
      permission: 'default',
      rows: [['s1', { running: true, displayTitle: 'Session 1' }]],
      audioUnlocked: false,
    })
    expect(h.runtime.permission.getSnapshot()).toBe('default')
    FakeNotification.permission = 'granted'
    h.setStatus('s1', questions('approval'))
    expect(FakeNotification.instances).toHaveLength(1)
    expect(FakeNotification.instances[0]?.title).toBe('Session 1')
  })

  it('reads a permission granted externally before a queued burst posts', () => {
    const h = harness({
      permission: 'default',
      rows: [['s1', { running: false, displayTitle: 'Session 1' }]],
      audioUnlocked: false,
    })
    h.setRow('s1', { running: true })
    h.setRow('s1', { running: false })
    h.advance(2000)
    expect(FakeNotification.instances).toHaveLength(0)
    FakeNotification.permission = 'granted'
    h.advance(5000)
    expect(FakeNotification.instances).toHaveLength(1)
    expect(FakeNotification.instances[0]?.title).toBe('Session 1')
  })

  it('unlocks the sound on the first document gesture', () => {
    const h = harness({
      rows: [['s1', { running: true, displayTitle: 'Session 1' }]],
    })
    expect(h.unlockCalls).toHaveLength(0)
    h.fireDocument('pointerdown')
    expect(h.unlockCalls).toHaveLength(1)
  })
})

describe('runtime activation', () => {
  it('opens the waiting session from its system notification', () => {
    const h = harness({
      withStatus: true,
      rows: [['s1', { running: true, displayTitle: 'Session 1' }]],
      status: [['s1', questions('approval')]],
      audioUnlocked: false,
    })
    FakeNotification.instances[0]?.onclick?.()
    expect(h.opened).toEqual(['s1'])
    expect(h.focusCalls).toHaveLength(1)
  })

  it('opens the finished session from its notification and clears the trace only once viewed', () => {
    const h = harness({
      rows: [['s1', { running: true, displayTitle: 'Session 1' }]],
      audioUnlocked: false,
    })
    h.setRow('s1', { running: false })
    h.advance(7000)
    expect(FakeNotification.instances).toHaveLength(1)
    expect(FakeNotification.instances[0]?.title).toBe('Session 1')
    FakeNotification.instances[0]?.onclick?.()
    expect(h.opened).toEqual(['s1'])
    expect(h.focusCalls).toHaveLength(1)
    // Activation selects the session; only a confirmed visible, focused
    // conversation view clears the finished trace.
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
    h.setFocused(true)
    h.setRow('s1', { retainedBy: { mainView: 1 } })
    expect(h.doc.title).toBe('Session — DeepSeek Product')
  })

  it('keeps the question trace when a hidden window activates its notification', () => {
    const h = harness({
      withStatus: true,
      rows: [['s1', { running: true, displayTitle: 'Session 1' }]],
      status: [['s1', questions('question')]],
      focused: true,
      hidden: true,
      audioUnlocked: false,
    })
    expect(FakeNotification.instances).toHaveLength(1)
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
    FakeNotification.instances[0]?.onclick?.()
    expect(h.opened).toEqual(['s1'])
    expect(h.focusCalls).toHaveLength(1)
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
    h.setVisibility('visible')
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
    h.setStatus('s1', { running: true })
    expect(h.doc.title).toBe('Session — DeepSeek Product')
  })

  it('keeps the finished trace when a hidden window activates its notification', () => {
    const h = harness({
      rows: [['s1', { running: false, displayTitle: 'Session 1' }]],
      focused: true,
      hidden: true,
      audioUnlocked: false,
    })
    h.setRow('s1', { running: true })
    h.setRow('s1', { running: false })
    h.advance(7000)
    expect(FakeNotification.instances).toHaveLength(1)
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
    FakeNotification.instances[0]?.onclick?.()
    expect(h.opened).toEqual(['s1'])
    expect(h.focusCalls).toHaveLength(1)
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
    h.setRow('s1', { retainedBy: { mainView: 1 } })
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
    h.setVisibility('visible')
    expect(h.doc.title).toBe('Session — DeepSeek Product')
  })

  it('keeps the finished trace when no session-opening service exists', () => {
    const h = harness({
      withWorkspace: false,
      rows: [['s1', { running: true, displayTitle: 'Session 1' }]],
      audioUnlocked: false,
    })
    h.setRow('s1', { running: false })
    h.advance(7000)
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
    FakeNotification.instances[0]?.onclick?.()
    expect(h.opened).toEqual([])
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
    expect(h.focusCalls).toHaveLength(1)
  })

  it('keeps the finished trace when the session-opening service fails', () => {
    const h = harness({
      openFails: true,
      rows: [['s1', { running: true, displayTitle: 'Session 1' }]],
      audioUnlocked: false,
    })
    h.setRow('s1', { running: false })
    h.advance(7000)
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
    FakeNotification.instances[0]?.onclick?.()
    expect(h.opened).toEqual([])
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
    expect(h.focusCalls).toHaveLength(1)
  })

  it('fronts only the window from a summary notification', () => {
    const h = harness({
      rows: [
        ['a', { running: true, displayTitle: 'A' }],
        ['b', { running: true, displayTitle: 'B' }],
      ],
      audioUnlocked: false,
    })
    h.setRow('a', { running: false })
    h.setRow('b', { running: false })
    h.advance(7000)
    expect(FakeNotification.instances).toHaveLength(1)
    expect(FakeNotification.instances[0]?.title).toBe('2 sessions finished')
    FakeNotification.instances[0]?.onclick?.()
    expect(h.opened).toEqual([])
    expect(h.focusCalls).toHaveLength(1)
  })
})
