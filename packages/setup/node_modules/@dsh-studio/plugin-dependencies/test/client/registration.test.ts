import { beforeEach, describe, expect, it, vi } from 'vitest'

const hooks = vi.hoisted(() => ({
  values: [] as unknown[],
  refs: [] as Array<{ current: unknown }>,
  cursor: 0,
  armed: false,
  subscriptions: new Set<unknown>(),
  render: (() => undefined) as () => void,
}))

vi.mock('react', () => ({
  useState(initial: unknown) {
    const index = hooks.cursor
    hooks.cursor += 1
    if (hooks.values.length <= index) {
      hooks.values[index] = typeof initial === 'function' ? (initial as () => unknown)() : initial
    }
    const set = (next: unknown): void => {
      hooks.values[index] =
        typeof next === 'function'
          ? (next as (value: unknown) => unknown)(hooks.values[index])
          : next
      hooks.render()
    }
    return [hooks.values[index], set]
  },
  useRef(initial: unknown) {
    const index = hooks.cursor
    hooks.cursor += 1
    if (hooks.refs.length <= index) hooks.refs[index] = { current: initial }
    return hooks.refs[index]
  },
  useEffect: () => undefined,
  useSyncExternalStore(subscribe: unknown, getSnapshot: () => unknown) {
    if (hooks.armed && !hooks.subscriptions.has(subscribe) && typeof subscribe === 'function') {
      hooks.subscriptions.add(subscribe)
      ;(subscribe as (listener: () => void) => () => void)(() => {
        hooks.render()
      })
    }
    return getSnapshot()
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
vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  Button: 'Button',
  Checkbox: 'Checkbox',
  Pill: 'Pill',
}))

import {
  activate,
  apply,
  EN,
  PANEL_COMMAND_ID,
  runningRuntimeVersion,
} from '../../src/client/index.tsx'
import type { Translate } from '../../src/client/page.tsx'
import type { WireRow } from '../../src/client/wire.ts'

beforeEach(() => {
  hooks.values = []
  hooks.refs = []
  hooks.cursor = 0
  hooks.armed = false
  hooks.subscriptions.clear()
  hooks.render = () => undefined
})

type Element = { type: unknown; props: Record<string, unknown> }

const row: WireRow = {
  id: 'a',
  name: 'A',
  usedBy: 'Hindsight',
  sourceLabel: 'scope/a',
  group: 'bundled',
  shape: 'release',
  state: 'update',
  current: '1.0.0',
  target: '1.1.0',
  latest: '1.1.0',
  latestPrerelease: false,
  detail: 'detail',
  releaseAvailable: true,
  releaseUrl: null,
  presence: null,
  range: null,
  owner: { document: 'docs/a.md' },
  update: { class: 'edit', command: 'Edit {target}', followUp: [] },
  risk: 'risk',
}

const payload = {
  checkedAt: '2026-11-28T00:00:00.000Z',
  lastAttemptAt: '2026-11-28T00:00:00.000Z',
  lastAttemptFailed: false,
  degraded: false,
  rows: [row],
}

interface Registration {
  readonly key: string
  readonly options: Record<string, unknown>
  readonly component: (props: { t?: Translate; sessionId: string }) => unknown
}

interface PanelCommand {
  readonly id: string
  resolve: () => { readonly status: string; readonly run?: () => void }
}

/** The fake root context; structurally the ClientContext the registration uses. */
interface FakeContext {
  get(name: string): unknown
  effect(callback: () => () => void): () => void
  inject(deps: readonly string[], callback: (ctx: FakeContext) => void): () => void
}

function fakeContext(
  options: {
    moduleRelease?: string | null
    rightbar?: boolean
    liveSession?: boolean
    deferred?: boolean
  } = {},
) {
  const registrations: Registration[] = []
  const injections: string[] = []
  const serviceInjections: string[][] = []
  const injectCallbacks: Array<(ctx: FakeContext) => void> = []
  const dictionaries: Array<{ namespace: string; dictionary: Record<string, string> }> = []
  const commands: PanelCommand[] = []
  const sessionListeners = new Set<() => void>()
  const openResource = vi.fn()
  let panelAvailable = options.rightbar !== false && options.deferred !== true
  let live = options.liveSession !== false

  const slots = {
    inject(key: string, callback: () => () => void) {
      injections.push(key)
      const dispose = callback()
      return () => {
        dispose()
      }
    },
    register(optionsValue: Record<string, unknown>, component: Registration['component']) {
      registrations.push({ key: String(optionsValue.name), options: optionsValue, component })
      return () => {}
    },
  }
  const tabs = {
    register(definition: Record<string, unknown>) {
      registrations.push({ key: 'sidebarRightTabs', options: definition, component: () => null })
      return () => {}
    },
  }
  const sidebarRight = { openResource }
  const shortcuts = {
    register(command: PanelCommand) {
      commands.push(command)
      return () => {}
    },
  }
  const locale = {
    register(namespace: string, _locale: string, dictionary: Record<string, string>) {
      dictionaries.push({ namespace, dictionary })
      return () => {}
    },
    bind(namespace: string): Translate {
      return (key, params) => {
        const template =
          dictionaries.find((entry) => entry.namespace === namespace)?.dictionary[key] ?? key
        if (params === undefined) return template
        return Object.entries(params).reduce(
          (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
          template,
        )
      }
    },
  }
  const actx = { id: 's1' }
  const sessions = {
    scope: () => actx,
    binding: () => ({ sessionId: 's1' }),
    list: {
      getSnapshot: () => (live ? { byId: { s1: { retainedBy: { mainView: 1 } } } } : { byId: {} }),
      subscribe(listener: () => void) {
        sessionListeners.add(listener)
        return () => {
          sessionListeners.delete(listener)
        }
      },
    },
  }
  const conversation = {
    input: { for: () => ({ state: { getSnapshot: () => ({ draft: '' }) } }) },
  }
  const uiSession = {
    adapter: {
      current: {
        getSnapshot: () => (live ? { key: 's1' } : {}),
        subscribe(listener: () => void) {
          sessionListeners.add(listener)
          return () => {
            sessionListeners.delete(listener)
          }
        },
      },
    },
  }
  const ctx: FakeContext = {
    get(name: string): unknown {
      if (name === 'sidebarRightTabs') return panelAvailable ? tabs : undefined
      if (name === 'slots') return panelAvailable ? slots : undefined
      if (name === 'locale') return panelAvailable ? locale : undefined
      if (name === 'sidebarRight') return panelAvailable ? sidebarRight : undefined
      if (name === 'shortcuts') return panelAvailable ? shortcuts : undefined
      if (name === 'sessions') return sessions
      if (name === 'conversation') return conversation
      if (name === 'uiSession') return uiSession
      if (name === 'modules') {
        return options.moduleRelease === null
          ? undefined
          : { manifest: { release: { version: options.moduleRelease ?? '0.2.2-rc.2' } } }
      }
      return undefined
    },
    effect(callback: () => () => void) {
      callback()
      return () => {}
    },
    inject(deps: readonly string[], callback: (ctx: FakeContext) => void) {
      serviceInjections.push([...deps])
      injectCallbacks.push(callback)
      return () => {}
    },
  }
  const providePanel = (): void => {
    panelAvailable = true
    for (const callback of injectCallbacks.splice(0)) callback(ctx)
  }
  const revokeSession = (): void => {
    live = false
    for (const listener of [...sessionListeners]) listener()
  }
  return {
    ctx,
    registrations,
    injections,
    serviceInjections,
    dictionaries,
    locale,
    commands,
    opened: openResource,
    providePanel,
    revokeSession,
  }
}

function tabRegistration(fake: ReturnType<typeof fakeContext>): Registration {
  const found = fake.registrations.find((entry) => entry.key === 'sidebarRightTabs')
  if (found === undefined) throw new Error('tab type not registered')
  return found
}

function bodyRegistration(fake: ReturnType<typeof fakeContext>): Registration {
  const found = fake.registrations.find((entry) => entry.key === 'sidebar.right.pane.tab')
  if (found === undefined) throw new Error('tab body not registered')
  return found
}

function isElement(value: unknown): value is Element {
  return typeof value === 'object' && value !== null && 'type' in value && 'props' in value
}

function walk(value: unknown, visit: (element: Element) => void): void {
  if (Array.isArray(value)) {
    for (const entry of value) walk(entry, visit)
    return
  }
  if (!isElement(value)) return
  if (typeof value.type === 'function') {
    walk((value.type as (props: Record<string, unknown>) => unknown)(value.props), visit)
    return
  }
  visit(value)
  const children = value.props.children
  if (Array.isArray(children)) {
    for (const child of children) walk(child, visit)
  } else if (children !== undefined) {
    walk(children, visit)
  }
}

function textOf(value: unknown): string {
  if (typeof value === 'string' || typeof value === 'number') return String(value)
  if (Array.isArray(value)) return value.map(textOf).join('')
  if (!isElement(value)) return ''
  if (typeof value.type === 'function') {
    return textOf((value.type as (props: Record<string, unknown>) => unknown)(value.props))
  }
  return textOf(value.props.children)
}

function findButton(tree: unknown, label: string): Element | undefined {
  let found: Element | undefined
  walk(tree, (element) => {
    if (found === undefined && element.type === 'Button' && textOf(element).includes(label)) {
      found = element
    }
  })
  return found
}

describe('right-sidebar registration', () => {
  it('registers the tab type with its guide, root address, and command', () => {
    const fake = fakeContext()
    activate(fake.ctx, { request: async () => payload })
    const tab = tabRegistration(fake)
    expect(tab.options.id).toBe('@dsh-studio/plugin-dependencies/panel')
    expect(tab.options.kind).toBe('dependencies')
    expect(tab.options.patterns).toEqual(['sidebar://dependencies'])
    expect(tab.options.priority).toBe('extension')
    expect((tab.options.canOpen as (address: string) => boolean)('sidebar://dependencies')).toBe(
      true,
    )
    expect((tab.options.canOpen as (address: string) => boolean)('sidebar://elsewhere')).toBe(false)
    expect((tab.options.title as () => string)()).toBe('Dependencies')
    const guide = tab.options.guide as Array<Record<string, unknown>>
    expect(guide).toHaveLength(1)
    const entry = guide[0]
    if (entry === undefined) throw new Error('guide entry missing')
    expect(entry.commandId).toBe(PANEL_COMMAND_ID)
    expect((entry.title as () => string)()).toBe('Dependencies')
    expect((entry.description as () => string)()).toContain('Environment')
  })

  it('registers the panel command that opens the tab address', () => {
    const fake = fakeContext()
    activate(fake.ctx, { request: async () => payload })
    expect(fake.commands).toHaveLength(1)
    const command = fake.commands[0]
    if (command === undefined) throw new Error('panel command missing')
    expect(command.id).toBe(PANEL_COMMAND_ID)
    const result = command.resolve()
    expect(result.status).toBe('handled')
    result.run?.()
    expect(fake.opened).toHaveBeenCalledWith('sidebar://dependencies')
  })

  it('registers the body under the same panel id and locale namespace', () => {
    const fake = fakeContext()
    activate(fake.ctx, { request: async () => payload })
    expect(fake.injections).toContain('sidebar.right.pane.tab')
    const body = bodyRegistration(fake)
    expect(body.options.name).toBe('sidebar.right.pane.tab')
    expect(body.options.key).toBe('@dsh-studio/plugin-dependencies/panel')
    expect(body.options.locale).toBe('dsh-studio-dependencies')
  })

  it('registers no Settings section or icon', () => {
    const fake = fakeContext()
    activate(fake.ctx, { request: async () => payload })
    expect(fake.registrations.some((entry) => entry.key === 'settings.section')).toBe(false)
    expect(fake.registrations.some((entry) => entry.key === 'settings.section.icon')).toBe(false)
    expect(fake.injections).not.toContain('settings.section')
    expect(fake.injections).not.toContain('settings.section.icon')
  })

  it('runs the check before the panel appears and registers when the services arrive', () => {
    const fake = fakeContext({ deferred: true })
    const request = vi.fn(async (_refresh: boolean) => payload)
    activate(fake.ctx, { request })
    expect(request).toHaveBeenCalledTimes(1)
    expect(fake.registrations).toHaveLength(0)
    expect(fake.serviceInjections).toEqual([
      ['sidebarRightTabs', 'slots', 'locale', 'sidebarRight', 'shortcuts'],
    ])
    fake.providePanel()
    expect(tabRegistration(fake)).toBeDefined()
    expect(bodyRegistration(fake)).toBeDefined()
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('ignores synced plugin config passed as the second apply argument', async () => {
    const fake = fakeContext()
    const syncedConfig = new Proxy(
      {},
      {
        get: () => ({
          get: () => undefined,
          subscribe: () => () => {},
        }),
      },
    )
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify(payload), { status: 200 }))
    try {
      Reflect.apply(apply, undefined, [fake.ctx, syncedConfig])
      await vi.waitFor(() => {
        expect(fetchMock).toHaveBeenCalledTimes(1)
      })
      expect(fetchMock.mock.calls[0]?.[0]).toBe(
        'api/plugins/dsh-studio-dependencies/list?dsh=0.2.2-rc.2',
      )
      const body = bodyRegistration(fake)
      await vi.waitFor(() => {
        const tree = body.component({
          sessionId: 's1',
          t: fake.locale.bind('dsh-studio-dependencies'),
        })
        expect(textOf(tree)).toContain('Update')
        expect(textOf(tree)).toContain('Hindsight')
      })
    } finally {
      fetchMock.mockRestore()
    }
  })

  it('keeps the locale keys for the table, Environment, prompt, and states, and drops the plan keys', () => {
    const fake = fakeContext()
    activate(fake.ctx, { request: async () => payload })
    const dictionary = fake.dictionaries.find(
      (entry) => entry.namespace === 'dsh-studio-dependencies',
    )?.dictionary
    expect(dictionary).toBeDefined()
    for (const key of [
      'title',
      'purpose',
      'guide.title',
      'table.name',
      'table.usedBy',
      'table.selectAll',
      'env.title',
      'env.note',
      'row.pre',
      'prompt.preview',
      'prompt.copy',
      'state.couldNotCheck',
    ]) {
      expect(dictionary?.[key], key).toBeDefined()
    }
    for (const key of Object.keys(dictionary ?? {})) {
      expect(key.startsWith('plan.'), key).toBe(false)
      expect(key.startsWith('confirm.'), key).toBe(false)
      expect(key.startsWith('action.selectAll'), key).toBe(false)
    }
    expect(EN['state.update']).toBe('Update')
  })

  it('reads the running DSH release from the boot graph', () => {
    expect(runningRuntimeVersion(fakeContext({ moduleRelease: '0.2.2-rc.5' }).ctx)).toBe(
      '0.2.2-rc.5',
    )
    expect(runningRuntimeVersion(fakeContext({ moduleRelease: null }).ctx)).toBeUndefined()
    expect(runningRuntimeVersion(fakeContext({ moduleRelease: 'latest' }).ctx)).toBeUndefined()
  })
})

describe('tab body', () => {
  it('renders the ready snapshot and its check action', async () => {
    const fake = fakeContext()
    const request = vi.fn(async (_refresh: boolean) => payload)
    activate(fake.ctx, { request })
    await vi.waitFor(() => {
      expect(request).toHaveBeenCalledTimes(1)
    })
    const body = bodyRegistration(fake)
    const tree = body.component({
      sessionId: 's1',
      t: fake.locale.bind('dsh-studio-dependencies'),
    })
    const text = textOf(tree)
    expect(text).toContain('Dependency')
    expect(text).toContain('Update')
    expect(text).toContain('Hindsight')
    expect(findButton(tree, 'Check now')).toBeDefined()
    const check = findButton(tree, 'Check now')
    if (check === undefined) throw new Error('check action missing')
    ;(check.props.onClick as () => void)()
    await vi.waitFor(() => {
      expect(request).toHaveBeenCalledTimes(2)
    })
    expect(request.mock.calls[1]?.[0]).toBe(true)
  })

  it('updates the mounted body from the store and the availability source', async () => {
    const fake = fakeContext()
    let settle: (value: unknown) => void = () => undefined
    const request = vi.fn(
      (_refresh: boolean) =>
        new Promise<unknown>((resolve) => {
          settle = resolve
        }),
    )
    activate(fake.ctx, { request })
    const body = bodyRegistration(fake)
    const props = {
      sessionId: 's1',
      t: fake.locale.bind('dsh-studio-dependencies'),
    }
    hooks.armed = true
    let tree: unknown = body.component(props)
    hooks.render = () => {
      hooks.cursor = 0
      tree = body.component(props)
    }
    expect(textOf(tree)).toContain('Checking the declared source')
    settle(payload)
    await vi.waitFor(() => {
      expect(textOf(tree)).toContain('Update')
      expect(textOf(tree)).toContain('Hindsight')
    })
    fake.revokeSession()
    await vi.waitFor(() => {
      expect(textOf(tree)).toContain('No live session is open')
    })
  })

  it('renders the no-session reason and keeps the prompt copyable', async () => {
    const fake = fakeContext({ liveSession: false })
    activate(fake.ctx, { request: async () => payload })
    // Let the shared check settle so the body reads a ready snapshot.
    await new Promise((resolve) => {
      setTimeout(resolve, 0)
    })
    const body = bodyRegistration(fake)
    const tree = body.component({
      sessionId: 's1',
      t: fake.locale.bind('dsh-studio-dependencies'),
    })
    const text = textOf(tree)
    expect(text).toContain('No live session is open')
    expect(findButton(tree, 'Preview prompt')).toBeDefined()
    const primary = findButton(tree, 'Explore 1 update')
    expect(primary?.props.disabled).toBe(true)
  })
})
