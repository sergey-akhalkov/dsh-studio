import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const runtime = vi.hoisted(() => ({
  slots: [] as Array<{ value?: unknown }>,
  refs: [] as Array<{ current?: unknown }>,
  effects: [] as Array<{ deps?: readonly unknown[]; cleanup?: () => void }>,
  pendingEffects: [] as Array<{ index: number; effect: () => void; deps?: readonly unknown[] }>,
  index: 0,
  dirty: false,
  effectsRan: false,
}))

vi.mock('react', () => ({
  useState(initial: unknown) {
    const index = runtime.index++
    runtime.slots[index] ??= {
      value: typeof initial === 'function' ? (initial as () => unknown)() : initial,
    }
    const slot = runtime.slots[index]
    return [
      slot?.value,
      (next: unknown) => {
        if (slot === undefined) return
        const value =
          typeof next === 'function' ? (next as (current: unknown) => unknown)(slot.value) : next
        if (!Object.is(value, slot.value)) {
          slot.value = value
          runtime.dirty = true
        }
      },
    ]
  },
  useEffect(effect: () => void, deps?: readonly unknown[]) {
    const index = runtime.index++
    runtime.pendingEffects.push({ index, effect, deps })
  },
  useId() {
    runtime.index++
    return 'test'
  },
  useRef(initial: unknown) {
    const index = runtime.index++
    runtime.refs[index] ??= { current: initial }
    return runtime.refs[index]
  },
}))
vi.mock('react/jsx-runtime', () => ({
  jsx: (type: unknown, props: unknown) => ({ type, props }),
  jsxs: (type: unknown, props: unknown) => ({ type, props }),
  Fragment: Symbol('Fragment'),
}))
vi.mock('react/jsx-dev-runtime', () => ({
  jsxDEV: (type: unknown, props: unknown) => ({ type, props }),
  Fragment: Symbol('Fragment'),
}))

import {
  apply,
  EN,
  NS,
  ROW_CONFIG_KEYS,
  RU,
  TodSettingsPage,
  type TodSettingsProps,
} from '../src/client/index.tsx'
import {
  buildTodSettingsOps,
  draftFromValues,
  sameTodSettingsDraft,
  type TodSettingsOp,
  validateTodSettings,
  validServerOrigin,
} from '../src/client/settings.ts'
import { ONEDEV_TOKEN_PATH } from '../src/host/shared.ts'

interface Element {
  readonly type: unknown
  readonly props: Record<string, unknown>
}

const packageDir = fileURLToPath(new URL('..', import.meta.url))

type Mutate = (ops: readonly TodSettingsOp[], expectedRevision?: number) => Promise<boolean>
type ReadyState = NonNullable<NonNullable<TodSettingsProps['form']>['state']>
let fetchMock: ReturnType<typeof vi.fn>

function jsonResponse(value: unknown, ok = true, status = 200) {
  return { ok, status, json: async () => value }
}

function copy(key: string): string {
  const value = EN[key]
  if (value === undefined) throw new Error(`missing English settings text: ${key}`)
  return value
}

beforeEach(() => {
  runtime.slots.length = 0
  runtime.refs.length = 0
  runtime.effects.length = 0
  runtime.pendingEffects.length = 0
  runtime.index = 0
  runtime.dirty = false
  runtime.effectsRan = false
  fetchMock = vi.fn((_input: unknown, init?: { readonly method?: string }) => {
    if ((init?.method ?? 'GET') === 'GET') return new Promise(() => undefined)
    return Promise.resolve(jsonResponse({ ok: true, configured: true }))
  })
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function isElement(value: unknown): value is Element {
  return (
    typeof value === 'object' &&
    value !== null &&
    'type' in value &&
    'props' in value &&
    typeof (value as Element).props === 'object'
  )
}

function expand(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(expand)
  if (!isElement(node)) return node
  if (typeof node.type === 'function') {
    return expand((node.type as (props: unknown) => unknown)(node.props))
  }
  return { ...node, props: { ...node.props, children: expand(node.props.children) } }
}

function findAll(node: unknown, predicate: (element: Element) => boolean): Element[] {
  if (Array.isArray(node)) return node.flatMap((child) => findAll(child, predicate))
  if (!isElement(node)) return []
  const matches = predicate(node) ? [node] : []
  return [...matches, ...findAll(node.props.children, predicate)]
}

function textOf(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (!isElement(node)) return ''
  return textOf(node.props.children)
}

function runEffects(): void {
  for (const pending of runtime.pendingEffects.splice(0)) {
    const previous = runtime.effects[pending.index]
    const changed =
      previous === undefined ||
      pending.deps === undefined ||
      previous.deps === undefined ||
      pending.deps.length !== previous.deps.length ||
      pending.deps.some((dependency, index) => !Object.is(dependency, previous.deps?.[index]))
    if (!changed) continue
    previous?.cleanup?.()
    const cleanup = pending.effect()
    runtime.effects[pending.index] = {
      deps: pending.deps,
      ...(typeof cleanup === 'function' ? { cleanup } : {}),
    }
    runtime.effectsRan = true
  }
}

function renderPage(props: TodSettingsProps): unknown {
  let tree: unknown
  for (let pass = 0; pass < 10; pass++) {
    runtime.index = 0
    runtime.pendingEffects.length = 0
    runtime.dirty = false
    tree = TodSettingsPage(props)
    runEffects()
    if (!runtime.dirty) {
      if (!runtime.effectsRan) return tree
      runtime.effectsRan = false
    }
  }
  throw new Error('settings page render did not settle')
}

function page(props: TodSettingsProps): {
  readonly tree: unknown
  readonly button: (label: string) => Element
  readonly input: (field: string) => Element
  readonly text: () => string
} {
  const tree = expand(renderPage(props))
  return {
    tree,
    button(label: string) {
      const button = findAll(
        tree,
        (element) => element.type === 'button' && textOf(element) === label,
      )[0]
      if (button === undefined) throw new Error(`button not found: ${label}`)
      return button
    },
    input(field: string) {
      const input = findAll(
        tree,
        (element) =>
          element.type === 'input' && String(element.props.id ?? '').endsWith(`-${field}`),
      )[0]
      if (input === undefined) throw new Error(`input not found: ${field}`)
      return input
    },
    text() {
      return textOf(tree)
    },
  }
}

function change(input: Element, value: string): void {
  ;(input.props.onChange as (event: { target: { value: string } }) => void)({
    target: { value },
  })
}

function readyProps<M extends Mutate>(
  state: Partial<ReadyState> = {},
  mutate: M = vi.fn<Mutate>(async () => true) as unknown as M,
) {
  return {
    mutate,
    props: {
      view: 'page',
      form: {
        state: {
          status: 'ready',
          value: {
            serverUrl: 'https://onedev.example.com',
            trustCertsFile: '/certs/ca.pem',
          },
          revision: 1,
          writable: true,
          ...state,
        },
        mutate,
      },
    } satisfies TodSettingsProps,
  }
}

async function settled(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve))
}

describe('OneDev native settings page', () => {
  it('validates inputs and builds only changed authentication operations', () => {
    expect(
      draftFromValues({
        serverUrl: 'https://onedev.example.com',
        accessToken: 'masked-secret',
        trustCertsFile: '/certs/ca.pem',
      }),
    ).toEqual({
      serverUrl: 'https://onedev.example.com',
      accessToken: '',
      trustCertsFile: '/certs/ca.pem',
    })
    expect(validServerOrigin('https://onedev.example.com/')).toBe(true)
    expect(validServerOrigin('ftp://onedev.example.com')).toBe(false)
    expect(validServerOrigin('https://user:pass@onedev.example.com')).toBe(false)
    expect(validServerOrigin('https://onedev.example.com/path')).toBe(false)
    expect(
      validateTodSettings({ serverUrl: 'bad', accessToken: 'bad token', trustCertsFile: 'a\nb' }),
    ).toEqual({
      serverUrl: true,
      accessToken: true,
      trustCertsFile: true,
    })

    const initial = {
      serverUrl: 'https://old.example.com',
      accessToken: '',
      trustCertsFile: '/certs/ca.pem',
    }
    expect(
      buildTodSettingsOps(
        {
          serverUrl: ' https://new.example.com ',
          accessToken: '',
          trustCertsFile: '/certs/ca.pem',
        },
        initial,
      ),
    ).toEqual({
      ok: true,
      ops: [{ op: 'set', path: ['serverUrl'], value: 'https://new.example.com' }],
    })
    expect(
      buildTodSettingsOps(
        { serverUrl: '', accessToken: ' exact token ', trustCertsFile: '' },
        initial,
      ),
    ).toEqual({
      ok: false,
      errors: { accessToken: true },
    })
    expect(
      buildTodSettingsOps(
        { serverUrl: '', accessToken: 'exact-token\nwith-break', trustCertsFile: '' },
        initial,
      ),
    ).toEqual({
      ok: false,
      errors: { accessToken: true },
    })
    expect(
      buildTodSettingsOps(
        { serverUrl: '', accessToken: 'exact-token', trustCertsFile: '' },
        initial,
      ),
    ).toEqual({
      ok: true,
      ops: [
        { op: 'unset', path: ['serverUrl'] },
        { op: 'unset', path: ['trustCertsFile'] },
      ],
    })
    expect(
      buildTodSettingsOps(
        {
          serverUrl: 'https://old.example.com',
          accessToken: 'exact-token',
          trustCertsFile: '/certs/ca.pem',
        },
        initial,
      ),
    ).toEqual({ ok: true, ops: [] })
    expect(
      buildTodSettingsOps(
        {
          serverUrl: 'https://old.example.com',
          accessToken: '',
          trustCertsFile: '/certs/ca.pem',
        },
        initial,
      ),
    ).toEqual({ ok: true, ops: [] })
    expect(sameTodSettingsDraft(initial, draftFromValues(initial))).toBe(true)
  })

  it('registers both locale dictionaries and Configure pages for setup and standalone rows', () => {
    const registrations: Array<{
      readonly name: string
      readonly key: string
      readonly locale?: string
    }> = []
    const locales: Array<{ namespace: string; locale: string }> = []
    const ctx = {
      get(name: string) {
        if (name === 'slots') {
          return {
            inject(_key: string, callback: () => () => void) {
              callback()
              return () => undefined
            },
            register(
              options: { readonly name: string; readonly key: string; readonly locale?: string },
              _component: unknown,
            ) {
              registrations.push(options)
              return () => undefined
            },
          }
        }
        if (name === 'locale') {
          return {
            register(namespace: string, locale: string) {
              locales.push({ namespace, locale })
              return () => undefined
            },
          }
        }
        return undefined
      },
      effect(callback: () => () => void) {
        callback()
        return () => undefined
      },
    }
    apply(ctx)
    expect(locales).toEqual([
      { namespace: NS, locale: 'en' },
      { namespace: NS, locale: 'ru' },
    ])
    expect(registrations.map((entry) => entry.key)).toEqual([...ROW_CONFIG_KEYS])
    expect(
      registrations.every(
        (entry) =>
          entry.name === 'plugins.row.config' && entry.key.includes('dsh-studio-onedev-cli'),
      ),
    ).toBe(true)
    expect(EN.summary).toContain('OneDev server URL')
    expect(RU.summary).toContain('URL сервера OneDev')
    expect(EN.tokenHint).toContain('Write-only')
    expect(RU.note).toContain('fallback')
  })

  it('renders loading, unavailable, summary, and read-only states without mutations', () => {
    const { props } = readyProps()
    expect(renderPage({ ...props, view: 'summary' })).toBe(copy('summary'))

    const loading = page({
      ...props,
      form: { ...props.form, state: { ...props.form?.state, status: 'loading' } },
    })
    expect(loading.text()).toContain(copy('loading'))
    expect(findAll(loading.tree, (element) => element.type === 'input')).toHaveLength(0)

    const unavailable = page({
      ...props,
      form: { ...props.form, state: { ...props.form?.state, status: 'unavailable' } },
    })
    expect(unavailable.text()).toContain(copy('unavailable'))

    expect(page({ view: 'page' }).text()).toContain(copy('unavailable'))
    expect(page({ view: 'page', form: { state: props.form?.state } }).text()).toContain(
      copy('unavailable'),
    )

    const readOnly = page({
      ...props,
      form: { ...props.form, state: { ...props.form?.state, writable: false } },
    })
    expect(readOnly.text()).toContain(copy('readOnly'))
    for (const field of ['serverUrl', 'accessToken', 'trustCertsFile']) {
      expect(readOnly.input(field).props.disabled).toBe(true)
    }
    expect(readOnly.button(copy('save')).props.disabled).toBe(true)
    expect(readOnly.button(copy('discard')).props.disabled).toBe(true)
  })

  it('shows field errors, saves only valid changes, and clears the token after success', async () => {
    let resolveSave: ((accepted: boolean) => void) | undefined
    const mutate = vi.fn<Mutate>(
      () =>
        new Promise<boolean>((resolve) => {
          resolveSave = resolve
        }),
    )
    const { props } = readyProps({}, mutate)
    let view = page(props)
    expect(view.input('serverUrl').props.value).toBe('https://onedev.example.com')
    expect(view.input('accessToken').props.value).toBe('')
    expect(view.input('accessToken').props.type).toBe('password')
    expect(view.button(copy('save')).props.disabled).toBe(true)
    expect(view.button(copy('discard')).props.disabled).toBe(true)

    change(view.input('serverUrl'), 'not-a-url')
    view = page(props)
    expect(view.text()).toContain(copy('error.serverUrl'))
    expect(view.button(copy('save')).props.disabled).toBe(true)
    change(view.input('serverUrl'), 'https://new.example.com')
    change(view.input('accessToken'), 'secret token with spaces')
    view = page(props)
    expect(view.text()).toContain(copy('error.accessToken'))
    expect(
      findAll(view.tree, (element) => element.props.role === 'alert').map(textOf),
    ).not.toContain('secret token with spaces')
    expect(view.button(copy('save')).props.disabled).toBe(true)

    change(view.input('accessToken'), 'exact-secret-token')
    view = page(props)
    expect(view.button(copy('save')).props.disabled).toBe(false)
    ;(view.button(copy('save')).props.onClick as () => void)()
    view = page(props)
    expect(mutate).toHaveBeenCalledTimes(1)
    expect(mutate.mock.calls[0]?.[0]).toEqual([
      { op: 'set', path: ['serverUrl'], value: 'https://new.example.com' },
    ])
    expect(mutate.mock.calls[0]?.[1]).toBe(1)
    expect(view.button(copy('saving')).props.disabled).toBe(true)
    expect(view.input('accessToken').props.disabled).toBe(true)

    resolveSave?.(true)
    await settled()
    view = page(props)
    expect(view.text()).toContain(copy('saved'))
    expect(view.input('serverUrl').props.value).toBe('https://new.example.com')
    expect(view.input('accessToken').props.value).toBe('')
    expect(view.text()).toContain(copy('tokenStored'))
    expect(view.button(copy('save')).props.disabled).toBe(true)
    expect(view.button(copy('discard')).props.disabled).toBe(true)
    const tokenCall = fetchMock.mock.calls.find(
      (call) =>
        call[0] === ONEDEV_TOKEN_PATH &&
        (call[1] as { readonly method?: string } | undefined)?.method === 'POST',
    )
    expect(tokenCall?.[0]).toBe(ONEDEV_TOKEN_PATH)
    expect(
      JSON.parse(String((tokenCall?.[1] as { readonly body?: string } | undefined)?.body)),
    ).toEqual({
      token: 'exact-secret-token',
    })
  })

  it('reports failed saves without clearing the draft or claiming success', async () => {
    const mutate = vi.fn<Mutate>(async () => false)
    const { props } = readyProps({}, mutate)
    let view = page(props)
    change(view.input('serverUrl'), 'https://new.example.com')
    change(view.input('accessToken'), 'replacement-token')
    view = page(props)
    ;(view.button(copy('save')).props.onClick as () => void)()
    await settled()
    view = page(props)
    expect(view.text()).toContain(copy('saveFailed'))
    expect(view.text()).not.toContain(copy('saved'))
    expect(view.input('accessToken').props.value).toBe('replacement-token')
    expect(
      fetchMock.mock.calls.some(
        (call) => (call[1] as { readonly method?: string } | undefined)?.method === 'POST',
      ),
    ).toBe(false)

    mutate.mockRejectedValueOnce(new Error('network'))
    view = page(props)
    ;(view.button(copy('save')).props.onClick as () => void)()
    await settled()
    view = page(props)
    expect(view.text()).toContain(copy('saveFailed'))
    expect(view.text()).not.toContain('network')
  })

  it('saves a token through the DSH credentials route without a form mutation', async () => {
    fetchMock.mockImplementation((_input: unknown, init?: { readonly method?: string }) => {
      if ((init?.method ?? 'GET') === 'GET') {
        return Promise.resolve(jsonResponse({ configured: false }))
      }
      return Promise.resolve(jsonResponse({ ok: true, configured: true }))
    })
    const { props, mutate } = readyProps()
    let view = page(props)
    await settled()
    view = page(props)
    expect(view.text()).toContain(copy('tokenMissing'))

    change(view.input('accessToken'), 'new-token')
    view = page(props)
    ;(view.button(copy('save')).props.onClick as () => void)()
    await settled()
    view = page(props)
    expect(mutate).not.toHaveBeenCalled()
    expect(view.text()).toContain(copy('saved'))
    expect(view.text()).toContain(copy('tokenStored'))
    expect(view.input('accessToken').props.value).toBe('')
    const tokenCall = fetchMock.mock.calls.find(
      (call) => (call[1] as { readonly method?: string } | undefined)?.method === 'POST',
    )
    expect(tokenCall?.[0]).toBe(ONEDEV_TOKEN_PATH)
    expect(
      JSON.parse(String((tokenCall?.[1] as { readonly body?: string } | undefined)?.body)),
    ).toEqual({
      token: 'new-token',
    })
  })

  it('keeps the token draft and retries only the token after a credentials failure', async () => {
    const mutate = vi.fn<Mutate>(async () => true)
    fetchMock.mockImplementation((_input: unknown, init?: { readonly method?: string }) => {
      if ((init?.method ?? 'GET') === 'GET') return new Promise(() => undefined)
      return Promise.resolve(jsonResponse({ error: 'store failed' }, false, 503))
    })
    const { props } = readyProps({}, mutate)
    let view = page(props)
    change(view.input('serverUrl'), 'https://new.example.com')
    change(view.input('accessToken'), 'replacement-token')
    view = page(props)
    ;(view.button(copy('save')).props.onClick as () => void)()
    await settled()
    view = page(props)
    expect(mutate).toHaveBeenCalledTimes(1)
    expect(view.text()).toContain(copy('tokenSaveFailed'))
    expect(view.text()).not.toContain(copy('saved'))
    expect(view.input('accessToken').props.value).toBe('replacement-token')

    ;(view.button(copy('save')).props.onClick as () => void)()
    await settled()
    view = page(props)
    expect(mutate).toHaveBeenCalledTimes(1)
    expect(
      fetchMock.mock.calls.filter(
        (call) => (call[1] as { readonly method?: string } | undefined)?.method === 'POST',
      ),
    ).toHaveLength(2)
    expect(view.text()).toContain(copy('tokenSaveFailed'))
  })

  it('discards drafts back to the current projection without mutating', () => {
    const { props, mutate } = readyProps()
    let view = page(props)
    change(view.input('serverUrl'), 'https://draft.example.com')
    change(view.input('accessToken'), 'draft-token')
    change(view.input('trustCertsFile'), '')
    view = page(props)
    expect(view.button(copy('discard')).props.disabled).toBe(false)
    ;(view.button(copy('discard')).props.onClick as () => void)()
    view = page(props)
    expect(mutate).not.toHaveBeenCalled()
    expect(view.input('serverUrl').props.value).toBe('https://onedev.example.com')
    expect(view.input('accessToken').props.value).toBe('')
    expect(view.input('trustCertsFile').props.value).toBe('/certs/ca.pem')
    expect(view.text()).not.toContain(copy('saved'))
    expect(view.button(copy('save')).props.disabled).toBe(true)
  })

  it('applies clean external revisions and preserves dirty drafts with a stale revision', async () => {
    const mutate = vi.fn<Mutate>(async () => true)
    const { props } = readyProps({}, mutate)
    let view = page(props)
    const cleanExternal: TodSettingsProps = {
      view: 'page',
      form: {
        state: {
          status: 'ready',
          value: {
            serverUrl: 'https://external.example.com',
            trustCertsFile: '/external/ca.pem',
          },
          revision: 2,
          writable: true,
        },
        mutate,
      },
    }
    view = page(cleanExternal)
    expect(view.input('serverUrl').props.value).toBe('https://external.example.com')
    expect(view.input('trustCertsFile').props.value).toBe('/external/ca.pem')
    expect(view.button(copy('save')).props.disabled).toBe(true)

    change(view.input('serverUrl'), 'https://mine.example.com')
    change(view.input('accessToken'), 'my-token')
    const dirtyExternal: TodSettingsProps = {
      view: 'page',
      form: {
        ...cleanExternal.form,
        state: {
          ...cleanExternal.form?.state,
          value: {
            serverUrl: 'https://newer.example.com',
            trustCertsFile: '/newer/ca.pem',
          },
          revision: 3,
        },
      },
    }
    view = page(dirtyExternal)
    expect(view.input('serverUrl').props.value).toBe('https://mine.example.com')
    expect(view.input('accessToken').props.value).toBe('my-token')
    mutate.mockResolvedValueOnce(false)
    ;(view.button(copy('save')).props.onClick as () => void)()
    await settled()
    view = page(dirtyExternal)
    expect(mutate).toHaveBeenLastCalledWith(
      [
        { op: 'set', path: ['serverUrl'], value: 'https://mine.example.com' },
        { op: 'set', path: ['trustCertsFile'], value: '/external/ca.pem' },
      ],
      2,
    )
    expect(view.text()).toContain(copy('saveFailed'))
    expect(view.input('accessToken').props.value).toBe('my-token')

    ;(view.button(copy('discard')).props.onClick as () => void)()
    view = page(dirtyExternal)
    expect(view.input('serverUrl').props.value).toBe('https://newer.example.com')
    expect(view.input('trustCertsFile').props.value).toBe('/newer/ca.pem')
    expect(view.input('accessToken').props.value).toBe('')
    expect(mutate).toHaveBeenCalledTimes(1)
  })

  it('continues saving with the revision advanced while a mutation was pending', async () => {
    const pending: Array<(accepted: boolean) => void> = []
    const mutate = vi.fn<Mutate>(
      () =>
        new Promise<boolean>((resolve) => {
          pending.push(resolve)
        }),
    )
    const { props } = readyProps({}, mutate)
    let view = page(props)
    change(view.input('serverUrl'), 'https://first.example.com')
    view = page(props)
    ;(view.button(copy('save')).props.onClick as () => void)()
    expect(mutate).toHaveBeenCalledTimes(1)
    expect(mutate.mock.calls[0]?.[1]).toBe(1)

    // The native form can advance its revision before the mutation resolves.
    const advanced: TodSettingsProps = {
      view: 'page',
      form: {
        ...props.form,
        state: {
          ...props.form?.state,
          value: {
            serverUrl: 'https://first.example.com',
            trustCertsFile: '/certs/ca.pem',
          },
          revision: 2,
        },
      },
    }
    view = page(advanced)
    pending[0]?.(true)
    await settled()
    view = page(advanced)
    expect(view.text()).toContain(copy('saved'))
    expect(view.input('accessToken').props.value).toBe('')

    change(view.input('serverUrl'), 'https://second.example.com')
    view = page(advanced)
    ;(view.button(copy('save')).props.onClick as () => void)()
    expect(mutate).toHaveBeenCalledTimes(2)
    expect(mutate.mock.calls[1]?.[1]).toBe(2)
    pending[1]?.(true)
    await settled()
    view = page(advanced)
    expect(view.text()).toContain(copy('saved'))
  })

  it('loads the built Client bundle through the DSH module loader', () => {
    const file = join(packageDir, 'lib', 'client.js')
    if (!existsSync(file)) throw new Error('run `pnpm build` before this test')
    let registration:
      | {
          readonly id: string
          readonly factory: (require: (id: string) => unknown) => {
            readonly inject: string[]
            readonly apply: (ctx: unknown) => void
          }
        }
      | undefined
    const window = {
      __ModuleLoader__: {
        load(value: typeof registration) {
          registration = value
        },
      },
    }
    new Function('window', readFileSync(file, 'utf8'))(window)
    expect(registration?.id).toBe('@dsh-studio/plugin-onedev-cli')
    const module = registration?.factory((id) => {
      if (id === 'react')
        return {
          useState: () => [undefined, () => undefined],
          useEffect: () => undefined,
          useId: () => 'test',
        }
      if (id === 'react/jsx-runtime')
        return {
          jsx: (type: unknown, props: unknown) => ({ type, props }),
          jsxs: (type: unknown, props: unknown) => ({ type, props }),
          Fragment: Symbol('Fragment'),
        }
      throw new Error(`unexpected require: ${id}`)
    })
    expect(module?.inject).toEqual(['slots', 'locale'])
    const registrations: Array<{ name: string; key: string; locale?: string }> = []
    const locales: string[] = []
    module?.apply({
      get(name: string) {
        if (name === 'slots')
          return {
            inject(_key: string, callback: () => () => void) {
              callback()
              return () => undefined
            },
            register(options: { name: string; key: string; locale?: string }) {
              registrations.push(options)
              return () => undefined
            },
          }
        if (name === 'locale')
          return {
            register(_namespace: string, locale: string) {
              locales.push(locale)
              return () => undefined
            },
          }
        return undefined
      },
      effect(callback: () => () => void) {
        callback()
        return () => undefined
      },
    })
    expect(locales).toEqual(['en', 'ru'])
    expect(registrations.map((entry) => entry.key)).toEqual([...ROW_CONFIG_KEYS])
    expect(registrations.every((entry) => entry.name === 'plugins.row.config')).toBe(true)
  })
})
