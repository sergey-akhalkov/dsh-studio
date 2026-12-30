import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'

const packageDir = fileURLToPath(new URL('../..', import.meta.url))

interface LoaderRegistration {
  readonly id: string
  readonly factory: (require: (id: string) => unknown) => ClientModule
}

interface SlotRegistration {
  readonly options: {
    readonly name: string
    readonly id?: string
    readonly priority?: number
    readonly order?: number
    readonly locale?: string
    readonly select?: (input: { readonly pendingInteraction: unknown }) => unknown
    readonly inject?: (sessionId: string) => Record<string, unknown>
  }
  readonly component: unknown
}

interface ClientModule {
  readonly inject?: readonly string[]
  readonly apply?: (ctx: unknown) => void
  readonly selectOwnerConsent?: (pending: unknown) => unknown
  readonly ownerConsentCardProps?: (input: Record<string, unknown>) => Record<string, unknown>
  readonly OwnerConsentApproval?: (props: Record<string, unknown>) => unknown
  readonly createOwnerAccessPoller?: (options: Record<string, unknown>) => Poller
  readonly ownerAccessUrl?: (sessionId: string) => string
  readonly formatRemaining?: (ms: number) => string
}

interface PollerState {
  readonly grant: { readonly sessionId: string; readonly remainingMs: number } | null
  readonly remainingMs: number
  readonly error: 'poll' | 'revoke' | null
  readonly revoking: boolean
}

interface Poller {
  start(): void
  refresh(): Promise<void>
  revoke(): Promise<void>
  retry(): Promise<void>
  dispose(): void
  snapshot(): PollerState
}

interface FetchCall {
  readonly input: string
  readonly init: {
    readonly method: string
    readonly credentials: string
    readonly headers: Record<string, string>
    readonly body?: string
  }
}

interface FakeResponse {
  readonly ok: boolean
  readonly status: number
  json(): Promise<unknown>
}

function response(body: unknown, status = 200): FakeResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  }
}

function grantView(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    sessionId: 'session-a',
    expiresAt: 1_600_000,
    remainingMs: 65_000,
    totalSpawns: 1,
    reservedSpawns: 0,
    maxTotalSpawns: 3,
    maxActiveChildren: 2,
    allowedNodeIds: ['local'],
    allowedWorkspaceIds: ['ws1'],
    remainingDepth: 0,
    workspaceTitle: 'Work',
    ...overrides,
  }
}

function loadClient(): LoaderRegistration {
  const file = join(packageDir, 'lib', 'client.js')
  if (!existsSync(file)) throw new Error('run `pnpm build` before this test')
  const code = readFileSync(file, 'utf8')
  let registration: LoaderRegistration | undefined
  const window = {
    __ModuleLoader__: {
      load(value: LoaderRegistration): void {
        registration = value
      },
    },
  }
  new Function('window', code)(window)
  if (registration === undefined) throw new Error('the client bundle did not register a module')
  return registration
}

function applyClient(): {
  readonly module: ClientModule
  readonly slots: SlotRegistration[]
  readonly dictionaries: Record<string, Record<string, string>>
  readonly injected: string[]
} {
  const registration = loadClient()
  const module = registration.factory(() => ({}))
  const slots: SlotRegistration[] = []
  const dictionaries: Record<string, Record<string, string>> = {}
  const injected: string[] = []
  const ctx = {
    effect(callback: () => () => void) {
      callback()
      return () => {}
    },
    locale: {
      register(
        _namespace: string,
        localeOrLocales: string | Record<string, Record<string, string>>,
      ) {
        if (typeof localeOrLocales === 'string') return () => {}
        for (const [locale, dictionary] of Object.entries(localeOrLocales)) {
          dictionaries[locale] = dictionary
        }
        return () => {}
      },
      resolveText(text: { readonly en: string; readonly [locale: string]: string }) {
        return text.en
      },
    },
    slots: {
      inject(name: string, callback: () => () => void) {
        injected.push(name)
        callback()
        return () => {}
      },
      register(options: SlotRegistration['options'], component: unknown) {
        slots.push({ options, component })
        return () => {}
      },
    },
  }
  module.apply?.(ctx)
  return { module, slots, dictionaries, injected }
}

async function flush(): Promise<void> {
  for (let index = 0; index < 8; index += 1) await Promise.resolve()
}

afterEach(() => {
  vi.useRealTimers()
})

describe('owner consent Client registration', () => {
  it('registers the module, dictionaries, composer card, and input dock', () => {
    const registration = loadClient()
    expect(registration.id).toBe('@dsh-studio/plugin-session-tools')
    const { module, slots, dictionaries, injected } = applyClient()
    expect(module.inject).toEqual(['slots', 'locale'])
    expect(dictionaries.en?.['warning.title']).toBe('Starting new sessions')
    expect(dictionaries.ru?.['details.revoke']).toBe('Отозвать доступ')
    expect(dictionaries.en?.['status.pollError']).toBeTruthy()
    expect(dictionaries.ru?.['status.revokeError']).toBeTruthy()
    expect(injected).toEqual(['conversation.composer', 'conversation.input.dock'])
    const composer = slots.find((slot) => slot.options.name === 'conversation.composer')
    const dock = slots.find((slot) => slot.options.name === 'conversation.input.dock')
    expect(composer?.options).toMatchObject({
      name: 'conversation.composer',
      priority: -1,
      locale: 'dsh-studio-session-tools',
    })
    expect(typeof composer?.options.select).toBe('function')
    expect(dock?.options).toMatchObject({
      name: 'conversation.input.dock',
      id: 'dsh-studio-session-tools-owner-access',
      order: 40,
      locale: 'dsh-studio-session-tools',
    })
    expect(dock?.options.inject?.('session-a')).toEqual({ sessionId: 'session-a' })
  })

  it('matches only the single owner consent approval question', () => {
    const { module } = applyClient()
    const item = {
      id: 'root-session-spawn-consent',
      question: 'Allow?',
      detail: 'Scope',
      options: [{ label: 'Allow access' }, { label: 'Deny' }],
      intent: { kind: 'approval', approve: 'Allow access', reject: 'Deny' },
    }
    const pending = { kind: 'question', questions: [item], key: 'q1' }
    expect(module.selectOwnerConsent?.(pending)).toMatchObject({
      pending,
      item,
      intent: item.intent,
    })
    expect(module.selectOwnerConsent?.({ ...pending, kind: 'plan-review' })).toBeNull()
    expect(
      module.selectOwnerConsent?.({
        ...pending,
        questions: [{ ...item, id: 'other-question' }],
      }),
    ).toBeNull()
    expect(
      module.selectOwnerConsent?.({
        ...pending,
        questions: [{ ...item, intent: { kind: 'plan-review', approve: 'Allow access' } }],
      }),
    ).toBeNull()
    expect(module.selectOwnerConsent?.({ ...pending, questions: [item, item] })).toBeNull()
    expect(module.selectOwnerConsent?.(undefined)).toBeNull()
  })

  it('wires the shared approval card with localized copy and canonical answers', async () => {
    const { module, dictionaries } = applyClient()
    const answers: unknown[] = []
    const item = {
      id: 'root-session-spawn-consent',
      question: 'Allow this session to start new sessions in Work?',
      detail: 'English detail',
      options: [{ label: 'Allow access' }, { label: 'Deny' }],
      intent: {
        kind: 'approval',
        approve: 'Allow access',
        reject: 'Deny',
        display: {
          question: { en: 'English title', ru: 'Русский заголовок' },
          detail: { en: 'English detail', ru: 'Русские детали' },
          approve: { en: 'Allow access', ru: 'Разрешить доступ' },
        },
      },
    }
    const pending = {
      kind: 'question',
      key: 'question:q1',
      questions: [item],
      snapshot: () => ({ channel: 'waterfall', closed: false }),
      answer: async (answer: unknown) => {
        answers.push(answer)
      },
    }
    const matched = module.selectOwnerConsent?.(pending) as Record<string, unknown>
    const t = (key: string): string => dictionaries.en?.[key] ?? key
    const props = module.ownerConsentCardProps?.({
      matched,
      resolveText: (text: { readonly ru?: string }) => text.ru ?? '',
      t,
    }) as Record<string, unknown>
    expect(props).toMatchObject({
      requestKey: 'question:q1',
      warning: {
        label: 'Risks',
        title: 'Starting new sessions',
        detail: dictionaries.en?.['warning.detail'],
      },
      title: 'Русский заголовок',
      description: 'Русские детали',
      allowLabel: 'Разрешить доступ',
    })
    expect(props).not.toHaveProperty('remember')
    expect(props).not.toHaveProperty('rejectCountdown')
    expect((props.canAnswer as () => boolean)()).toBe(true)
    await (props.onAllow as () => Promise<void>)()
    await (props.onReject as () => Promise<void>)()
    expect(answers).toEqual([
      { answers: [{ id: 'root-session-spawn-consent', selected: ['Allow access'] }] },
      { answers: [{ id: 'root-session-spawn-consent', selected: ['Deny'] }] },
    ])
    const closedPending = {
      ...pending,
      snapshot: () => ({ channel: 'waterfall', closed: true }),
    }
    const closedProps = module.ownerConsentCardProps?.({
      matched: module.selectOwnerConsent?.(closedPending) as Record<string, unknown>,
      resolveText: (text: { readonly ru?: string }) => text.ru ?? '',
      t,
    }) as Record<string, unknown>
    expect((closedProps.canAnswer as () => boolean)()).toBe(false)
    const noneProps = module.ownerConsentCardProps?.({
      matched: module.selectOwnerConsent?.({
        ...pending,
        snapshot: () => ({ channel: 'none', closed: false }),
      }) as Record<string, unknown>,
      t,
    }) as Record<string, unknown>
    expect((noneProps.canAnswer as () => boolean)()).toBe(false)

    const rendered = module.OwnerConsentApproval?.({
      matched,
      resolveText: (text: { readonly ru?: string }) => text.ru ?? '',
      renderFactorySlot: (name: string, cardProps: Record<string, unknown>) => ({
        name,
        cardProps,
      }),
      t,
    }) as { readonly name: string; readonly cardProps: Record<string, unknown> }
    expect(rendered.name).toBe('conversation.approval.card')
    expect(rendered.cardProps).toMatchObject({
      title: 'Русский заголовок',
      allowLabel: 'Разрешить доступ',
    })
    expect(rendered.cardProps).not.toHaveProperty('remember')
  })

  it('uses the owner-access API path with an encoded session id', () => {
    const { module } = applyClient()
    expect(module.ownerAccessUrl?.('session-a')).toBe(
      '/api/plugins/dsh-studio-session-tools/owner-access?sessionId=session-a',
    )
    expect(module.ownerAccessUrl?.('a/b c')).toBe(
      '/api/plugins/dsh-studio-session-tools/owner-access?sessionId=a%2Fb%20c',
    )
    expect(module.formatRemaining?.(65_000)).toBe('01:05')
    expect(module.formatRemaining?.(0)).toBe('00:00')
  })
})

describe('owner access poller', () => {
  it('polls while visible, counts down from Host remainingMs, pauses when hidden, and cleans up', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000_000)
    const { module } = applyClient()
    const calls: FetchCall[] = []
    const fetcher = vi.fn(async (input: string, init: FetchCall['init']) => {
      calls.push({ input, init })
      return response({ ok: true, grant: grantView(), serverNow: 1_000_000 })
    })
    let hidden = false
    let visibilityListener: (() => void) | undefined
    const states: PollerState[] = []
    const poller = module.createOwnerAccessPoller?.({
      sessionId: 'session-a',
      fetcher,
      onChange: (state: PollerState) => states.push(state),
      isHidden: () => hidden,
      subscribeVisibility: (listener: () => void) => {
        visibilityListener = listener
        return () => {
          visibilityListener = undefined
        }
      },
    }) as Poller
    poller.start()
    await flush()
    expect(calls).toHaveLength(1)
    expect(calls[0]?.input).toBe(
      '/api/plugins/dsh-studio-session-tools/owner-access?sessionId=session-a',
    )
    expect(calls[0]?.init).toMatchObject({
      method: 'GET',
      credentials: 'same-origin',
      headers: { accept: 'application/json' },
    })
    expect(states.at(-1)).toMatchObject({
      grant: { sessionId: 'session-a' },
      remainingMs: 65_000,
      error: null,
      revoking: false,
    })

    await vi.advanceTimersByTimeAsync(1_000)
    expect(states.at(-1)?.remainingMs).toBe(64_000)
    await vi.advanceTimersByTimeAsync(1_000)
    await flush()
    expect(calls).toHaveLength(2)
    expect(states.at(-1)?.remainingMs).toBe(65_000)

    hidden = true
    await vi.advanceTimersByTimeAsync(5_000)
    await flush()
    expect(calls).toHaveLength(2)
    hidden = false
    visibilityListener?.()
    await flush()
    expect(calls).toHaveLength(3)

    poller.dispose()
    await vi.advanceTimersByTimeAsync(5_000)
    await flush()
    expect(calls).toHaveLength(3)
    expect(visibilityListener).toBeUndefined()
  })

  it('ignores a late response after disposal and starts the next session separately', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000_000)
    const { module } = applyClient()
    let resolveFirst!: (value: FakeResponse) => void
    const first = new Promise<FakeResponse>((resolve) => {
      resolveFirst = resolve
    })
    const oldCalls: FetchCall[] = []
    const oldPoller = module.createOwnerAccessPoller?.({
      sessionId: 'session-a',
      fetcher: (input: string, init: FetchCall['init']) => {
        oldCalls.push({ input, init })
        return first
      },
      onChange: () => {
        throw new Error('disposed poller must not publish')
      },
    }) as Poller
    oldPoller.start()
    await flush()
    expect(oldCalls).toHaveLength(1)
    oldPoller.dispose()

    const newStates: PollerState[] = []
    const newCalls: FetchCall[] = []
    const newPoller = module.createOwnerAccessPoller?.({
      sessionId: 'session-b',
      fetcher: async (input: string, init: FetchCall['init']) => {
        newCalls.push({ input, init })
        return response({ ok: true, grant: grantView({ sessionId: 'session-b' }) })
      },
      onChange: (state: PollerState) => newStates.push(state),
    }) as Poller
    newPoller.start()
    await flush()
    expect(newCalls[0]?.input).toContain('sessionId=session-b')
    expect(newStates.at(-1)?.grant?.sessionId).toBe('session-b')
    resolveFirst(response({ ok: true, grant: grantView({ sessionId: 'session-a' }) }))
    await flush()
    expect(newStates.at(-1)?.grant?.sessionId).toBe('session-b')
    newPoller.dispose()
  })

  it('coalesces polling so a slow successful response is not discarded', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000_000)
    const { module } = applyClient()
    let resolveFirst!: (value: FakeResponse) => void
    const first = new Promise<FakeResponse>((resolve) => {
      resolveFirst = resolve
    })
    const fetcher = vi.fn((_input: string, _init: FetchCall['init']) => {
      if (fetcher.mock.calls.length === 1) return first
      return Promise.resolve(response({ ok: true, grant: grantView({ remainingMs: 30_000 }) }))
    })
    const states: PollerState[] = []
    const poller = module.createOwnerAccessPoller?.({
      sessionId: 'session-a',
      fetcher,
      onChange: (state: PollerState) => states.push(state),
    }) as Poller
    poller.start()
    await flush()
    await vi.advanceTimersByTimeAsync(2_500)
    await flush()
    expect(fetcher).toHaveBeenCalledTimes(1)
    resolveFirst(response({ ok: true, grant: grantView({ remainingMs: 60_000 }) }))
    await flush()
    expect(states.at(-1)?.grant?.sessionId).toBe('session-a')
    expect(states.at(-1)?.remainingMs).toBeGreaterThan(0)
    await vi.advanceTimersByTimeAsync(2_000)
    await flush()
    expect(fetcher).toHaveBeenCalledTimes(2)
    poller.dispose()
  })

  it('keeps the last known chip with retry when polling fails', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000_000)
    const { module } = applyClient()
    let fail = false
    const fetcher = vi.fn(async () => {
      if (fail) throw new Error('offline')
      return response({ ok: true, grant: grantView() })
    })
    const states: PollerState[] = []
    const poller = module.createOwnerAccessPoller?.({
      sessionId: 'session-a',
      fetcher,
      onChange: (state: PollerState) => states.push(state),
    }) as Poller
    poller.start()
    await flush()
    expect(states.at(-1)?.grant).not.toBeNull()
    fail = true
    await vi.advanceTimersByTimeAsync(2_000)
    await flush()
    expect(states.at(-1)).toMatchObject({
      grant: { sessionId: 'session-a' },
      error: 'poll',
    })
    expect(states.at(-1)?.remainingMs).toBeGreaterThan(0)
    fail = false
    await poller.retry()
    await flush()
    expect(states.at(-1)?.error).toBeNull()
    expect(states.at(-1)?.grant?.sessionId).toBe('session-a')
    poller.dispose()
  })

  it('keeps the chip on revoke failure, retries revoke, and hides on confirmed revocation', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000_000)
    const { module } = applyClient()
    let revokeFails = true
    let pollFails = false
    const calls: FetchCall[] = []
    const fetcher = vi.fn(async (input: string, init: FetchCall['init']) => {
      calls.push({ input, init })
      if (input.endsWith('/revoke')) {
        if (revokeFails) throw new Error('offline')
        return response({ ok: true, revoked: true })
      }
      if (pollFails) throw new Error('offline')
      return response({ ok: true, grant: grantView() })
    })
    const states: PollerState[] = []
    const poller = module.createOwnerAccessPoller?.({
      sessionId: 'session-a',
      fetcher,
      onChange: (state: PollerState) => states.push(state),
    }) as Poller
    poller.start()
    await flush()
    await poller.revoke()
    await flush()
    expect(states.at(-1)).toMatchObject({
      grant: { sessionId: 'session-a' },
      error: 'revoke',
      revoking: false,
    })
    await vi.advanceTimersByTimeAsync(2_000)
    await flush()
    expect(states.at(-1)?.error).toBe('revoke')
    pollFails = true
    await vi.advanceTimersByTimeAsync(2_000)
    await flush()
    expect(states.at(-1)).toMatchObject({
      grant: { sessionId: 'session-a' },
      error: 'revoke',
    })
    pollFails = false
    const revokeCall = calls.find((call) => call.input.endsWith('/revoke'))
    expect(revokeCall?.input).toBe('/api/plugins/dsh-studio-session-tools/owner-access/revoke')
    expect(revokeCall?.init).toMatchObject({
      method: 'POST',
      credentials: 'same-origin',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: 'session-a' }),
    })
    revokeFails = false
    await poller.retry()
    await flush()
    expect(calls.at(-1)?.init.method).toBe('POST')
    expect(states.at(-1)).toMatchObject({ grant: null, error: null, remainingMs: 0 })
    poller.dispose()
  })

  it('uses document visibility by default, including hidden mounting', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000_000)
    const { module } = applyClient()
    const listeners = new Set<() => void>()
    const fakeDocument = {
      hidden: true,
      visibilityState: 'hidden',
      addEventListener(event: string, listener: () => void) {
        if (event === 'visibilitychange') listeners.add(listener)
      },
      removeEventListener(event: string, listener: () => void) {
        if (event === 'visibilitychange') listeners.delete(listener)
      },
    }
    vi.stubGlobal('document', fakeDocument)
    try {
      const fetcher = vi.fn(async () => response({ ok: true, grant: grantView() }))
      const poller = module.createOwnerAccessPoller?.({
        sessionId: 'session-a',
        fetcher,
      }) as Poller
      poller.start()
      await flush()
      expect(fetcher).not.toHaveBeenCalled()
      fakeDocument.hidden = false
      fakeDocument.visibilityState = 'visible'
      for (const listener of listeners) listener()
      await flush()
      expect(fetcher).toHaveBeenCalledTimes(1)
      expect(poller.snapshot().grant?.sessionId).toBe('session-a')
      fakeDocument.hidden = true
      fakeDocument.visibilityState = 'hidden'
      await vi.advanceTimersByTimeAsync(5_000)
      await flush()
      expect(fetcher).toHaveBeenCalledTimes(1)
      poller.dispose()
      expect(listeners.size).toBe(0)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('hides the chip when the Host reports an absent grant or local expiry elapses', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000_000)
    const { module } = applyClient()
    let active = true
    const started = Date.now()
    const fetcher = vi.fn(async () =>
      response({
        ok: true,
        grant: active
          ? grantView({ remainingMs: Math.max(0, 3_500 - (Date.now() - started)) })
          : null,
      }),
    )
    const states: PollerState[] = []
    const poller = module.createOwnerAccessPoller?.({
      sessionId: 'session-a',
      fetcher,
      onChange: (state: PollerState) => states.push(state),
    }) as Poller
    poller.start()
    await flush()
    expect(states.at(-1)?.grant).not.toBeNull()
    await vi.advanceTimersByTimeAsync(4_000)
    await flush()
    expect(states.at(-1)?.grant).toBeNull()
    active = false
    await poller.refresh()
    await flush()
    expect(states.at(-1)?.grant).toBeNull()
    poller.dispose()
  })
})
