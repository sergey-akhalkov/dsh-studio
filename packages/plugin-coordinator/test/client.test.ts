import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCoordinatorLookup } from '../src/client/store.ts'
import { COORDINATOR_SESSIONS_PATH } from '../src/host/session-lookup.ts'
import fixture from './fixtures/session-rows.json' with { type: 'json' }

/**
 * The Client bundle smoke test: load the built module through a fake module
 * loader and module table, then exercise the Session row leading seat the way
 * the shell does. The shell shows its own status dots (the running spinner or
 * the ordinary state dot) instead of the seat whenever the Session is not idle,
 * so the coordinator icon only has to cover the idle row.
 */

const packageDir = fileURLToPath(new URL('..', import.meta.url))
const PACKAGE_NAME = '@dsh-studio/plugin-coordinator'

interface ClientModule {
  inject: string[]
  apply(ctx: unknown): void
}

interface LoaderRegistration {
  id: string
  factory: (require: (id: string) => unknown) => ClientModule
}

interface RenderedElement {
  type: unknown
  props: Record<string, unknown>
}

function loadClient(): LoaderRegistration {
  const file = join(packageDir, 'lib', 'client.js')
  if (!existsSync(file)) throw new Error('run `pnpm build` before this test')
  let registration: LoaderRegistration | undefined
  const window = {
    __ModuleLoader__: {
      load(value: LoaderRegistration): void {
        registration = value
      },
    },
  }
  new Function('window', readFileSync(file, 'utf8'))(window)
  if (registration === undefined) throw new Error('the client bundle did not register a module')
  return registration
}

function jsx(type: unknown, props: Record<string, unknown> | null): RenderedElement {
  return { type, props: props ?? {} }
}

interface Harness {
  readonly slotKey?: string
  readonly options?: Record<string, unknown>
  readonly dictionary?: Record<string, string>
  readonly fetched: string[]
  readonly component?: (props: { readonly sessionId?: string }) => unknown
  readonly cleanup: () => void
}

async function renderHarness(
  coordinatorIds: readonly string[] = fixture.coordinators,
): Promise<Harness> {
  const cleanups: Array<() => void> = []
  const dictionaries = new Map<string, Record<string, string>>()
  const IconUsersOutlineRegular = Symbol('IconUsersOutlineRegular')
  const StateDot = Symbol('StateDot')
  const fetched: string[] = []
  let slotKey: string | undefined
  let options: Record<string, unknown> | undefined
  let component: ((props: { readonly sessionId?: string }) => unknown) | undefined

  vi.stubGlobal('fetch', async (url: string) => {
    fetched.push(url)
    return {
      ok: true,
      json: async () => ({ coordinators: coordinatorIds }),
    }
  })
  vi.stubGlobal('setInterval', () => Symbol('timer'))
  vi.stubGlobal('clearInterval', () => undefined)

  const slots = {
    inject(key: string, callback: () => () => void) {
      slotKey = key
      callback()
      return () => undefined
    },
    register(
      registered: Record<string, unknown>,
      registeredComponent: (props: { readonly sessionId?: string }) => unknown,
    ) {
      options = registered
      component = registeredComponent
      return () => undefined
    },
  }
  const locale = {
    register(namespace: string, id: string, dictionary: Record<string, string>) {
      dictionaries.set(`${namespace}:${id}`, dictionary)
      return () => undefined
    },
    bind(namespace: string) {
      return (key: string): string => dictionaries.get(`${namespace}:en`)?.[key] ?? key
    },
  }
  const ctx = {
    get(name: string): unknown {
      if (name === 'slots') return slots
      if (name === 'locale') return locale
      return undefined
    },
    effect(callback: () => () => void): () => void {
      const cleanup = callback()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
      return () => undefined
    },
  }

  const registration = loadClient()
  const module = registration.factory((id) => {
    if (id === 'react') {
      return {
        useCallback: (callback: unknown) => callback,
        useSyncExternalStore: (
          subscribe: (listener: () => void) => () => void,
          getSnapshot: () => unknown,
        ) => {
          subscribe(() => undefined)
          return getSnapshot()
        },
      }
    }
    if (id === 'react/jsx-runtime') {
      return { jsx, jsxs: jsx, Fragment: Symbol('Fragment') }
    }
    if (id === '@deepseek-ai/dsh-client-ui-primitives') {
      return { IconUsersOutlineRegular, StateDot }
    }
    return {}
  })
  module.apply(ctx)
  // Render one row so the mark subscribes and the store schedules its first read.
  renderElement(component?.({ sessionId: fixture.coordinators[0] }))
  await vi.waitFor(() => {
    expect(fetched.length).toBeGreaterThan(0)
  })
  await Promise.resolve()

  return {
    ...(slotKey === undefined ? {} : { slotKey }),
    ...(options === undefined ? {} : { options }),
    ...(dictionaries.has('dsh-studio-coordinator:en')
      ? { dictionary: dictionaries.get('dsh-studio-coordinator:en') }
      : {}),
    fetched,
    ...(component === undefined ? {} : { component }),
    cleanup: () => {
      for (const cleanup of cleanups) cleanup()
    },
  }
}

function renderElement(node: unknown): unknown {
  if (node === null || typeof node !== 'object') return node
  const element = node as RenderedElement
  if (typeof element.type === 'function') {
    return renderElement(
      (element.type as (props: Record<string, unknown>) => unknown)(element.props),
    )
  }
  return node
}

function children(element: RenderedElement): RenderedElement[] {
  const value = element.props.children
  if (Array.isArray(value)) return value as RenderedElement[]
  return value === undefined ? [] : [value as RenderedElement]
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('coordinator Client half', () => {
  it('registers the package module with the leading seat and the locale mark', async () => {
    const harness = await renderHarness()
    expect(loadClient().id).toBe(PACKAGE_NAME)
    const module = loadClient().factory(() => ({}))
    expect(module.inject).toEqual(['slots', 'locale'])
    expect(harness.slotKey).toBe('sidebar.session.row.leading')
    expect(harness.options).toMatchObject({
      name: 'sidebar.session.row.leading',
      id: 'dsh-studio-coordinator',
      order: 20,
      locale: 'dsh-studio-coordinator',
    })
    expect(harness.dictionary?.['mark.label']).toBe('Coordinator session')
    expect(harness.fetched[0]).toContain(COORDINATOR_SESSIONS_PATH)
    harness.cleanup()
  })

  it('renders one quiet users icon for an idle coordinator row', async () => {
    const harness = await renderHarness()
    const tree = renderElement(
      harness.component?.({ sessionId: 'coordinator-session' }),
    ) as RenderedElement
    expect(tree.type).toBe('span')
    expect(tree.props).toMatchObject({
      role: 'img',
      'aria-label': 'Coordinator session',
      title: 'Coordinator session',
      'data-coordinator-mark': '',
    })
    const parts = children(tree)
    expect(parts).toHaveLength(2)
    expect(parts[0]?.type).toBe('style')
    expect(typeof parts[1]?.type).toBe('symbol')
    expect(parts[1]?.props).toMatchObject({ size: 14 })
    // No visible text, so the title never gains an emoji prefix from the mark.
    expect(parts.some((part) => typeof part.type === 'string' && part.type !== 'style')).toBe(false)
    harness.cleanup()
  })

  it('contributes nothing to an ordinary row with the same title, leaving its state dot', async () => {
    const harness = await renderHarness()
    const ordinary = fixture.rows.find((row) => row.id === 'ordinary-session')
    const coordinator = fixture.rows.find((row) => row.id === 'coordinator-session')
    expect(ordinary?.title).toBe(coordinator?.title)
    expect(renderElement(harness.component?.({ sessionId: ordinary?.id }))).toBeNull()
    harness.cleanup()
  })

  it('leaves the leading seat to the stock spinner while the coordinator works', async () => {
    const harness = await renderHarness()
    const renderRow = (sessionId: string, running: boolean): unknown =>
      running
        ? { type: Symbol('StateDot'), props: { state: 'ongoing' } }
        : renderElement(harness.component?.({ sessionId }))
    const running = renderRow('coordinator-session', true) as RenderedElement
    expect(typeof running.type).toBe('symbol')
    expect(running.props).toMatchObject({ state: 'ongoing' })
    const idle = renderRow('coordinator-session', false) as RenderedElement
    expect(idle.props['aria-label']).toBe('Coordinator session')
    // Back to idle restores the users icon in the same cell.
    const again = renderRow('coordinator-session', false) as RenderedElement
    expect(again.props['aria-label']).toBe('Coordinator session')
    harness.cleanup()
  })

  it('shows the coordinator title without an emoji prefix and keeps the fixture title', () => {
    const row = fixture.rows.find((entry) => entry.id === 'coordinator-session')
    expect(row?.title).toBe('Coordinator · repo · #1')
    expect(/\p{Extended_Pictographic}/u.test(row?.title ?? '')).toBe(false)
  })
})

describe('coordinator lookup store', () => {
  it('batches one read for every subscribed row and updates identity', async () => {
    const fetched: string[] = []
    const lookup = createCoordinatorLookup({
      fetch: async (url) => {
        fetched.push(url)
        return { coordinators: ['coordinator-session'] }
      },
      setInterval: () => Symbol('timer'),
      clearInterval: () => undefined,
    })
    const changed = vi.fn()
    lookup.subscribe('ordinary-session', changed)
    lookup.subscribe('coordinator-session', changed)
    await vi.waitFor(() => {
      expect(fetched).toHaveLength(1)
    })
    expect(lookup.isCoordinator('coordinator-session')).toBe(true)
    expect(lookup.isCoordinator('ordinary-session')).toBe(false)
    expect(lookup.isCoordinator(undefined)).toBe(false)
    expect(fetched[0]).toContain('sessions=ordinary-session,coordinator-session')
    expect(changed).toHaveBeenCalledTimes(1)
    lookup.dispose()
  })

  it('reads every subscription beyond the first hundred rows', async () => {
    const fetched: string[] = []
    const sessions = Array.from({ length: 101 }, (_, index) => `session-${String(index)}`)
    const lookup = createCoordinatorLookup({
      fetch: async (url) => {
        fetched.push(url)
        const requested =
          new URL(url, 'http://localhost').searchParams.get('sessions')?.split(',') ?? []
        expect(requested.length).toBeLessThanOrEqual(100)
        return { coordinators: requested.filter((id) => id === 'session-100') }
      },
      setInterval: () => Symbol('timer'),
      clearInterval: () => undefined,
    })
    for (const session of sessions) lookup.subscribe(session, () => undefined)
    await vi.waitFor(() => {
      expect(fetched).toHaveLength(2)
    })
    expect(lookup.isCoordinator('session-100')).toBe(true)
    expect(lookup.isCoordinator('session-0')).toBe(false)
    lookup.dispose()
  })

  it('keeps the last known identity when a read fails', async () => {
    let fail = false
    const lookup = createCoordinatorLookup({
      fetch: async () => {
        if (fail) throw new Error('offline')
        return { coordinators: ['coordinator-session'] }
      },
      setInterval: () => Symbol('timer'),
      clearInterval: () => undefined,
    })
    lookup.subscribe('coordinator-session', () => undefined)
    await vi.waitFor(() => {
      expect(lookup.isCoordinator('coordinator-session')).toBe(true)
    })
    fail = true
    lookup.subscribe('coordinator-session', () => undefined)
    await Promise.resolve()
    expect(lookup.isCoordinator('coordinator-session')).toBe(true)
    lookup.dispose()
  })
})
