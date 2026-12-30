import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const runtime = vi.hoisted(() => ({
  slots: [] as Array<{ value?: unknown }>,
  refs: [] as Array<{ current?: unknown }>,
  effects: [] as Array<{ deps?: readonly unknown[]; cleanup?: () => void }>,
  pendingEffects: [] as Array<{
    index: number
    effect: () => (() => void) | undefined
    deps?: readonly unknown[]
  }>,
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
  useEffect(effect: () => (() => void) | undefined, deps?: readonly unknown[]) {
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
  DependenciesSettingsPage,
  type DependenciesSettingsProps,
  EN,
  RU,
  type Translate,
} from '../../src/client/page.tsx'
import { formatLocalDateTime, type SettingsOp } from '../../src/client/settings.ts'
import type {
  DependenciesEscalation,
  DependenciesPlacement,
  DependenciesRepository,
  DependenciesStatusPayload,
} from '../../src/client/status.ts'

const winPath = (drive: string, tail: string): string => drive + ':' + tail

interface Element {
  readonly type: unknown
  readonly props: Record<string, unknown>
}

type FormState = NonNullable<NonNullable<DependenciesSettingsProps['form']>['state']>
type Mutate = (ops: readonly SettingsOp[], expectedRevision?: number) => Promise<boolean>

const repositories: readonly DependenciesRepository[] = [
  {
    id: 'r1',
    workspaceId: 'ws1',
    title: 'dsh-setup',
    path: winPath('D', '\\sa-gh\\dsh-setup'),
    isGit: true,
    selected: true,
  },
  {
    id: 'r2',
    workspaceId: 'ws1',
    title: 'dsh-setup',
    path: winPath('D', '\\sa-gh\\dsh-setup-tools'),
    isGit: true,
    selected: true,
  },
  {
    id: 'r3',
    workspaceId: 'ws2',
    title: 'OneDev',
    path: winPath('D', '\\sa-gh\\saas-platform'),
    isGit: true,
    selected: true,
  },
  {
    id: 'r4',
    workspaceId: 'ws3',
    title: 'Notes',
    path: winPath('D', '\\notes'),
    isGit: false,
    selected: false,
  },
]

function payload(
  overrides: {
    placement?: Partial<DependenciesPlacement>
    frequency?: DependenciesStatusPayload['frequency']
    nextRunAt?: string | null
    repositories?: readonly DependenciesRepository[]
    escalations?: readonly DependenciesEscalation[]
  } = {},
): DependenciesStatusPayload {
  return {
    placement: {
      status: 'unconfigured',
      mode: 'standalone',
      previouslyConfigured: false,
      confirmationRequired: false,
      confirmationId: null,
      providerAvailable: true,
      reason: null,
      ...overrides.placement,
    },
    frequency: overrides.frequency ?? 'weekly',
    nextRunAt: overrides.nextRunAt ?? null,
    repositories: overrides.repositories ?? repositories,
    escalations: overrides.escalations ?? [],
  }
}

function response(value: unknown) {
  return { ok: true, status: 200, json: async () => value }
}

let fetchMock: ReturnType<typeof vi.fn>

function resetHooks(): void {
  runtime.slots.length = 0
  runtime.refs.length = 0
  runtime.effects.length = 0
  runtime.pendingEffects.length = 0
  runtime.index = 0
  runtime.dirty = false
  runtime.effectsRan = false
}

beforeEach(() => {
  resetHooks()
  fetchMock = vi.fn(async () => response(payload()))
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function copy(key: string): string {
  const value = RU[key]
  if (value === undefined) throw new Error(`missing RU copy: ${key}`)
  return value
}

function copyEn(key: string): string {
  const value = EN[key]
  if (value === undefined) throw new Error(`missing EN copy: ${key}`)
  return value
}

function translate(dictionary: Readonly<Record<string, string>>): Translate {
  return (key, params) => {
    const template = dictionary[key] ?? key
    if (params === undefined) return template
    return Object.entries(params).reduce(
      (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
      template,
    )
  }
}

function readyProps(options: { state?: Partial<FormState>; mutate?: Mutate; t?: Translate } = {}) {
  const mutate = options.mutate ?? (vi.fn(async () => true) as unknown as Mutate)
  const props: DependenciesSettingsProps = {
    view: 'page',
    t: options.t ?? translate(RU),
    form: {
      state: { status: 'ready', value: {}, revision: 3, writable: true, ...options.state },
      mutate,
    },
  }
  return { mutate, props }
}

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
  if (node.type === 'style') return ''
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

function renderPage(props: DependenciesSettingsProps): unknown {
  let tree: unknown
  for (let pass = 0; pass < 10; pass++) {
    runtime.index = 0
    runtime.pendingEffects.length = 0
    runtime.dirty = false
    tree = DependenciesSettingsPage(props)
    runEffects()
    if (!runtime.dirty) {
      if (!runtime.effectsRan) return tree
      runtime.effectsRan = false
    }
  }
  throw new Error('settings page render did not settle')
}

async function settled(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve))
}

async function rendered(props: DependenciesSettingsProps): Promise<{
  readonly tree: unknown
  readonly text: string
  readonly button: (label: string) => Element
  readonly checkbox: (repoId: string) => Element
  readonly select: () => Element
  readonly links: () => Element[]
  readonly styles: () => string
}> {
  renderPage(props)
  await settled()
  const tree = expand(renderPage(props))
  return {
    tree,
    text: textOf(tree),
    button(label: string) {
      const button = findAll(
        tree,
        (element) => element.type === 'button' && textOf(element) === label,
      )[0]
      if (button === undefined) throw new Error(`button not found: ${label}`)
      return button
    },
    checkbox(repoId: string) {
      const checkbox = findAll(
        tree,
        (element) =>
          element.type === 'input' &&
          element.props.type === 'checkbox' &&
          element.props['data-repo-id'] === repoId,
      )[0]
      if (checkbox === undefined) throw new Error(`checkbox not found: ${repoId}`)
      return checkbox
    },
    select() {
      const select = findAll(tree, (element) => element.type === 'select')[0]
      if (select === undefined) throw new Error('select not found')
      return select
    },
    links() {
      return findAll(tree, (element) => element.type === 'a')
    },
    styles() {
      return findAll(tree, (element) => element.type === 'style')
        .map((element) => textOf(element.props.children))
        .join('\n')
    },
  }
}

function click(button: Element): void {
  ;(button.props.onClick as () => void)()
}

function toggle(checkbox: Element, checked: boolean): void {
  ;(checkbox.props.onChange as (event: { target: { checked: boolean } }) => void)({
    target: { checked },
  })
}

function choose(select: Element, value: string): void {
  ;(select.props.onChange as (event: { target: { value: string } }) => void)({
    target: { value },
  })
}

function role(tree: unknown, name: string): Element[] {
  return findAll(tree, (element) => element.props.role === name)
}

function expectNoDuplicateHero(tree: unknown, text: string): void {
  expect(
    findAll(tree, (element) => element.type === 'h1' || element.type === 'header'),
  ).toHaveLength(0)
  const heroClasses = new Set([
    'dsh-deps-settings__hero',
    'dsh-deps-settings__icon',
    'dsh-deps-settings__title',
    'dsh-deps-settings__lead',
  ])
  expect(
    findAll(tree, (element) => heroClasses.has(String(element.props.className ?? ''))),
  ).toHaveLength(0)
  expect(text).not.toContain(copy('lead'))
}

describe('Dependencies settings page states', () => {
  it('renders summary, loading, unavailable, and read-only states', async () => {
    const t = translate(RU)
    resetHooks()
    expect(renderPage({ view: 'summary', t })).toBe(copy('summary'))

    const { props } = readyProps()
    resetHooks()
    expect(textOf(expand(renderPage({ view: 'page', t })))).toContain(copy('unavailable'))
    resetHooks()
    expect(
      textOf(
        expand(
          renderPage({
            view: 'page',
            t,
            form: {
              ...props.form,
              state: { ...props.form?.state, status: 'loading' },
            },
          }),
        ),
      ),
    ).toContain(copy('loading'))
    resetHooks()
    expect(
      textOf(
        expand(
          renderPage({
            ...props,
            form: { ...props.form, state: { ...props.form?.state, status: 'unavailable' } },
          }),
        ),
      ),
    ).toContain(copy('unavailable'))

    resetHooks()
    const readOnly = await rendered(
      readyProps({
        state: { writable: false, value: { repositories: ['r1'] } },
      }).props,
    )
    expect(readOnly.text).toContain(copy('readOnly'))
    for (const repoId of ['r1', 'r2', 'r3', 'r4']) {
      expect(readOnly.checkbox(repoId).props.disabled).toBe(true)
    }
    expect(readOnly.select().props.disabled).toBe(true)
    expect(readOnly.button(copy('save')).props.disabled).toBe(true)
    expect(readOnly.button(copy('cancel')).props.disabled).toBe(true)
    expect(readOnly.button(copy('clearAll')).props.disabled).toBe(true)
  })

  it('shows status loading, then an error with a working retry action', async () => {
    const { props } = readyProps()
    fetchMock.mockImplementationOnce(() => new Promise(() => undefined))
    resetHooks()
    const loading = expand(renderPage(props))
    expect(textOf(loading)).toContain(copy('statusLoading'))
    expectNoDuplicateHero(loading, textOf(loading))

    resetHooks()
    fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error('network down'))
      .mockImplementationOnce(async () => response(payload()))
    vi.stubGlobal('fetch', fetchMock)
    renderPage(props)
    await settled()
    const failed = expand(renderPage(props))
    expect(textOf(failed)).toContain(copy('statusError'))
    expect(textOf(failed)).toContain('network down')
    expectNoDuplicateHero(failed, textOf(failed))
    expect(role(failed, 'alert')).toHaveLength(1)
    const retry = findAll(
      failed,
      (element) => element.type === 'button' && textOf(element) === copy('retry'),
    )[0]
    if (retry === undefined) throw new Error('retry button missing')
    click(retry)
    renderPage(props)
    await settled()
    const ready = expand(renderPage(props))
    expect(textOf(ready)).not.toContain(copy('statusError'))
    expect(textOf(ready)).toContain(copy('repositories'))
    expectNoDuplicateHero(ready, textOf(ready))
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('syncs the stored frequency when form config becomes ready after status', async () => {
    const mutate = vi.fn<Mutate>(async () => true)
    const loadingProps: DependenciesSettingsProps = {
      view: 'page',
      t: translate(RU),
      form: {
        state: { status: 'loading', value: undefined, revision: undefined, writable: true },
        mutate,
      },
    }
    await rendered(loadingProps)
    const ready = await rendered({
      view: 'page',
      t: translate(RU),
      form: {
        state: {
          status: 'ready',
          value: { frequency: 'monthly', repositories: ['r1'] },
          revision: 12,
          writable: true,
        },
        mutate,
      },
    })
    expect(ready.select().props.value).toBe('monthly')
    expect(ready.button(copy('save')).props.disabled).toBe(true)
  })

  it('starts page mode with the placement banner and cards, without the plugin title or lead', async () => {
    const view = await rendered(readyProps().props)
    expectNoDuplicateHero(view.tree, view.text)
    expect(view.text).toContain(copy('repositories'))
    expect(view.text).toContain(copy('frequency'))
    expect(view.text).toContain(copy('note'))
    const root = view.tree as Element
    const children = root.props.children as unknown[]
    const first = children.find((child) => isElement(child) && child.type !== 'style')
    expect(isElement(first)).toBe(true)
    expect(String((first as Element).props.className)).toContain('dsh-deps-settings__banner')
    const styles = findAll(view.tree, (element) => element.type === 'style')
    expect(styles).toHaveLength(1)
    expect(textOf(styles[0]?.props.children)).not.toContain('dsh-deps-settings__hero')
  })
})

describe('Dependencies placement banners', () => {
  it('shows the cluster, standalone, unknown, unavailable, and blocked states with reasons', async () => {
    resetHooks()
    const cluster = await rendered(readyProps().props)
    expect(cluster.text).toContain(copy('placement.standaloneTitle'))

    async function withPlacement(placement: Partial<DependenciesPlacement>): Promise<string> {
      resetHooks()
      fetchMock.mockImplementation(async () => response(payload({ placement })))
      return (await rendered(readyProps().props)).text
    }

    expect(
      await withPlacement({
        status: 'configured',
        mode: 'cluster',
        providerAvailable: true,
      }),
    ).toContain(copy('placement.clusterTitle'))
    expect(
      await withPlacement({
        status: 'configured',
        mode: 'cluster',
        providerAvailable: true,
      }),
    ).toContain(copy('placement.clusterText'))

    resetHooks()
    fetchMock.mockImplementation(async () =>
      response(
        payload({
          placement: {
            status: 'unknown',
            mode: 'blocked',
            reason: 'corrupt setup state',
          },
        }),
      ),
    )
    const unknown = await rendered(readyProps().props)
    expect(unknown.text).toContain(copy('placement.unknownTitle'))
    expect(unknown.text).toContain(copy('placement.unknownText'))
    expect(unknown.text).toContain('Причина: corrupt setup state')
    expect(role(unknown.tree, 'alert').length).toBe(1)

    const unavailable = await withPlacement({
      status: 'configured',
      mode: 'cluster',
      providerAvailable: false,
      reason: 'service missing',
    })
    expect(unavailable).toContain(copy('placement.unavailableTitle'))
    expect(unavailable).toContain(copy('placement.unavailableText'))
    expect(unavailable).toContain('Причина: service missing')

    const blocked = await withPlacement({
      status: 'unconfigured',
      mode: 'blocked',
      reason: 'paused',
    })
    expect(blocked).toContain(copy('placement.blockedTitle'))
    expect(blocked).toContain('Причина: paused')

    const confirmed = await withPlacement({
      status: 'unconfigured',
      mode: 'standalone',
      previouslyConfigured: true,
      confirmationRequired: false,
    })
    expect(confirmed).toContain(copy('placement.standaloneTitle'))
    expect(confirmed).not.toContain(copy('placement.confirm'))
  })

  it('requests explicit standalone confirmation and writes the confirmationId', async () => {
    let resolveMutate: ((accepted: boolean) => void) | undefined
    const mutate = vi.fn<Mutate>(
      () =>
        new Promise<boolean>((resolve) => {
          resolveMutate = resolve
        }),
    )
    const removed = payload({
      placement: {
        status: 'unconfigured',
        mode: 'blocked',
        previouslyConfigured: true,
        confirmationRequired: true,
        confirmationId: 'removal-7',
        providerAvailable: false,
      },
    })
    const confirmed = payload({
      placement: {
        status: 'unconfigured',
        mode: 'standalone',
        previouslyConfigured: true,
        confirmationRequired: false,
        confirmationId: null,
      },
    })
    fetchMock = vi
      .fn()
      .mockImplementationOnce(async () => response(removed))
      .mockImplementationOnce(async () => response(confirmed))
    vi.stubGlobal('fetch', fetchMock)
    const { props } = readyProps({ state: { revision: 7 }, mutate })
    const view = await rendered(props)
    expect(view.text).toContain(copy('placement.removedTitle'))
    expect(view.text).toContain(copy('placement.removedText'))
    click(view.button(copy('placement.confirm')))
    expect(mutate).toHaveBeenCalledTimes(1)
    expect(mutate.mock.calls[0]?.[0]).toEqual([
      { op: 'set', path: ['standaloneConfirmedFor'], value: 'removal-7' },
    ])
    expect(mutate.mock.calls[0]?.[1]).toBe(7)
    const confirming = expand(renderPage(props))
    expect(textOf(confirming)).toContain(copy('placement.confirming'))
    resolveMutate?.(true)
    await settled()
    renderPage(props)
    await settled()
    const done = expand(renderPage(props))
    expect(textOf(done)).toContain(copy('placement.standaloneTitle'))
    expect(textOf(done)).not.toContain(copy('placement.removedTitle'))
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('reports a refused standalone confirmation', async () => {
    const mutate = vi.fn<Mutate>(async () => false)
    fetchMock.mockImplementation(async () =>
      response(
        payload({
          placement: {
            status: 'unconfigured',
            mode: 'blocked',
            previouslyConfigured: true,
            confirmationRequired: true,
            confirmationId: 'removal-8',
          },
        }),
      ),
    )
    const { props } = readyProps({ mutate })
    const view = await rendered(props)
    click(view.button(copy('placement.confirm')))
    await settled()
    const failed = expand(renderPage(props))
    expect(textOf(failed)).toContain(copy('confirmFailed'))
    expect(role(failed, 'alert')).toHaveLength(1)
  })
})

describe('Dependencies repository and frequency form', () => {
  it('renders Workspace groups, disabled non-Git rows, and no timing fields', async () => {
    const view = await rendered(readyProps().props)
    expect(view.text).toContain('dsh-setup · 2 репозитория')
    expect(view.text).toContain('OneDev · 1 репозиторий')
    expect(view.text).toContain(copy('repos.noGitGroup'))
    expect(view.text).toContain(winPath('D', '\\sa-gh\\dsh-setup · Git · выбран'))
    expect(view.text).toContain(copy('repo.notGit'))
    for (const id of ['r1', 'r2', 'r3']) {
      expect(view.checkbox(id).props.checked).toBe(true)
      expect(view.checkbox(id).props.disabled).toBe(false)
    }
    expect(view.checkbox('r4').props.checked).toBe(false)
    expect(view.checkbox('r4').props.disabled).toBe(true)

    const select = view.select()
    expect(select.props.value).toBe('weekly')
    expect(select.props['aria-invalid']).toBe(false)
    const options = findAll(select, (element) => element.type === 'option')
    expect(options.map((option) => option.props.value)).toEqual(['weekly', 'biweekly', 'monthly'])
    expect(options.map(textOf)).toEqual(['Раз в неделю', 'Раз в две недели', 'Раз в месяц'])
    expect(findAll(view.tree, (element) => element.type === 'input')).toHaveLength(4)
    expect(findAll(view.tree, (element) => element.type === 'select')).toHaveLength(1)
    expect(view.text).not.toMatch(
      /day of week|weekday|timezone|time zone|день недели|часовой пояс/i,
    )
    expect(view.button(copy('save')).props.disabled).toBe(true)
    expect(view.button(copy('cancel')).props.disabled).toBe(true)
    expect(view.button(copy('clearAll')).props.disabled).toBe(false)
  })

  it('selects, clears, and saves repositories and frequency with draft feedback', async () => {
    let resolveMutate: ((accepted: boolean) => void) | undefined
    const mutate = vi.fn<Mutate>(
      () =>
        new Promise<boolean>((resolve) => {
          resolveMutate = resolve
        }),
    )
    const { props } = readyProps({ state: { revision: 5 }, mutate })
    fetchMock = vi
      .fn()
      .mockImplementationOnce(async () => response(payload({ nextRunAt: null })))
      .mockImplementationOnce(async () =>
        response(payload({ nextRunAt: '2027-01-04T06:00:00.000Z' })),
      )
    vi.stubGlobal('fetch', fetchMock)
    let view = await rendered(props)
    toggle(view.checkbox('r1'), false)
    view = await rendered(props)
    expect(view.checkbox('r1').props.checked).toBe(false)
    expect(view.text).toContain(winPath('D', '\\sa-gh\\dsh-setup · Git · не выбран'))
    expect(view.button(copy('save')).props.disabled).toBe(false)
    expect(view.button(copy('cancel')).props.disabled).toBe(false)
    choose(view.select(), 'monthly')
    view = await rendered(props)
    expect(view.select().props.value).toBe('monthly')
    click(view.button(copy('save')))
    expect(mutate).toHaveBeenCalledTimes(1)
    expect(mutate.mock.calls[0]?.[0]).toEqual([
      { op: 'set', path: ['repositories'], value: ['r2', 'r3'] },
      { op: 'set', path: ['frequency'], value: 'monthly' },
    ])
    expect(mutate.mock.calls[0]?.[1]).toBe(5)
    const saving = expand(renderPage(props))
    expect(textOf(saving)).toContain(copy('saving'))
    expect(
      findAll(saving, (element) => element.type === 'input' && element.props.type === 'checkbox')[0]
        ?.props.disabled,
    ).toBe(true)
    resolveMutate?.(true)
    await settled()
    renderPage(props)
    await settled()
    view = await rendered(props)
    expect(view.text).toContain(copy('saved'))
    expect(view.text).toContain(
      copy('nextRun').replace('{time}', formatLocalDateTime('2027-01-04T06:00:00.000Z') ?? ''),
    )
    expect(view.text).toContain('(локальное время ПК)')
    expect(view.select().props.value).toBe('monthly')

    toggle(view.checkbox('r2'), false)
    toggle(view.checkbox('r3'), false)
    view = await rendered(props)
    expect(view.checkbox('r2').props.checked).toBe(false)
    expect(view.checkbox('r3').props.checked).toBe(false)
    expect(view.button(copy('clearAll')).props.disabled).toBe(true)
  })

  it('persists an explicit subset across new Workspaces and handles failed saves', async () => {
    const withNew: readonly DependenciesRepository[] = [
      ...repositories,
      {
        id: 'r5',
        workspaceId: 'ws4',
        title: 'New',
        path: winPath('D', '\\new'),
        isGit: true,
        selected: false,
      },
    ]
    fetchMock.mockImplementation(async () => response(payload({ repositories: withNew })))
    const mutate = vi.fn<Mutate>(async () => false)
    const value = { frequency: 'biweekly', repositories: ['r1'] }
    const { props } = readyProps({ mutate, state: { value, revision: 8 } })
    let view = await rendered(props)
    expect(view.checkbox('r1').props.checked).toBe(true)
    expect(view.checkbox('r2').props.checked).toBe(false)
    expect(view.checkbox('r3').props.checked).toBe(false)
    expect(view.checkbox('r5').props.checked).toBe(false)
    expect(view.select().props.value).toBe('biweekly')
    expect(view.button(copy('save')).props.disabled).toBe(true)

    choose(view.select(), 'monthly')
    view = await rendered(props)
    click(view.button(copy('save')))
    expect(mutate.mock.calls[0]?.[0]).toEqual([
      { op: 'set', path: ['frequency'], value: 'monthly' },
    ])
    await settled()
    view = await rendered(props)
    expect(view.text).toContain(copy('saveFailed'))
    expect(role(view.tree, 'alert')).toHaveLength(1)
    expect(view.select().props.value).toBe('monthly')

    mutate.mockResolvedValueOnce(true)
    toggle(view.checkbox('r5'), true)
    view = await rendered(props)
    expect(view.checkbox('r5').props.checked).toBe(true)
    click(view.button(copy('save')))
    expect(mutate.mock.calls[1]?.[0]).toEqual([
      { op: 'set', path: ['repositories'], value: ['r1', 'r5'] },
      { op: 'set', path: ['frequency'], value: 'monthly' },
    ])

    mutate.mockRejectedValueOnce(new Error('boom'))
    await settled()
    view = await rendered(props)
    toggle(view.checkbox('r1'), false)
    view = await rendered(props)
    click(view.button(copy('save')))
    await settled()
    view = await rendered(props)
    expect(view.text).toContain(copy('saveFailed'))
  })

  it('clears all Git selection explicitly', async () => {
    const mutate = vi.fn<Mutate>(async () => true)
    const { props } = readyProps({
      mutate,
      state: { value: { frequency: 'weekly', repositories: ['r1', 'r2'] } },
    })
    const view = await rendered(props)
    click(view.button(copy('clearAll')))
    const cleared = await rendered(props)
    expect(cleared.checkbox('r1').props.checked).toBe(false)
    expect(cleared.checkbox('r2').props.checked).toBe(false)
    expect(cleared.button(copy('clearAll')).props.disabled).toBe(true)
    expect(cleared.button(copy('save')).props.disabled).toBe(false)
    click(cleared.button(copy('save')))
    expect(mutate.mock.calls[0]?.[0]).toEqual([{ op: 'set', path: ['repositories'], value: [] }])
  })

  it('cancels draft edits back to the stored configuration', async () => {
    const { props } = readyProps()
    let view = await rendered(props)
    toggle(view.checkbox('r1'), false)
    choose(view.select(), 'weekly')
    view = await rendered(props)
    expect(view.button(copy('cancel')).props.disabled).toBe(false)
    click(view.button(copy('cancel')))
    view = await rendered(props)
    expect(view.checkbox('r1').props.checked).toBe(true)
    expect(view.button(copy('save')).props.disabled).toBe(true)
  })
})

describe('Dependencies escalations and accessibility', () => {
  it('lists pending, blocked, and published escalations with URLs and hides dismissed ones', async () => {
    const iso = '2026-12-28T06:00:00.000Z'
    const escalations: readonly DependenciesEscalation[] = [
      {
        key: 'r1:2026-12-28T06:00:00.000Z',
        occurrenceAt: iso,
        repository: 'dsh-setup',
        cause: 'no-active-leader observed locally',
        status: 'pending',
        url: null,
      },
      {
        key: 'r1:2026-12-21T06:00:00.000Z',
        occurrenceAt: '2026-12-21T06:00:00.000Z',
        repository: 'dsh-setup',
        cause: 'publication refused',
        status: 'blocked',
        url: null,
      },
      {
        key: 'r1:2026-12-14T06:00:00.000Z',
        occurrenceAt: '2026-12-14T06:00:00.000Z',
        repository: 'dsh-setup',
        cause: 'proven standalone miss',
        status: 'published',
        url: 'https://forge.example/dsh-studio/issues/7',
      },
      {
        key: 'r1:2026-12-07T06:00:00.000Z',
        occurrenceAt: '2026-12-07T06:00:00.000Z',
        repository: 'dsh-setup',
        cause: 'dismissed by owner',
        status: 'dismissed',
        url: null,
      },
    ]
    fetchMock.mockImplementation(async () => response(payload({ escalations })))
    const view = await rendered(readyProps().props)
    expect(view.text).toContain(copy('escalations.title'))
    expect(view.text).toContain('no-active-leader observed locally')
    expect(view.text).toContain(copy('escalations.status.pending'))
    expect(view.text).toContain(copy('escalations.status.blocked'))
    expect(view.text).toContain(copy('escalations.status.published'))
    expect(view.text).toContain(
      copy('escalations.occurrence').replace('{time}', formatLocalDateTime(iso) ?? ''),
    )
    expect(view.text).toContain('Инцидент: r1:2026-12-28T06:00:00.000Z')
    expect(view.text).not.toContain('dismissed by owner')
    const links = view.links()
    expect(links).toHaveLength(1)
    expect(links[0]?.props.href).toBe('https://forge.example/dsh-studio/issues/7')
    expect(textOf(links[0])).toBe('https://forge.example/dsh-studio/issues/7')

    resetHooks()
    fetchMock.mockImplementation(async () => response(payload({ escalations: [] })))
    const empty = await rendered(readyProps().props)
    expect(empty.text).not.toContain(copy('escalations.title'))
  })

  it('exposes invalid frequency state and accessible focus/he error styling', async () => {
    const { props } = readyProps({ state: { value: { frequency: 'hourly' } } })
    let view = await rendered(props)
    const select = view.select()
    expect(select.props['aria-invalid']).toBe(true)
    const describedBy = String(select.props['aria-describedby'])
    expect(describedBy).toContain('test-frequency-hint')
    expect(describedBy).toContain('test-frequency-error')
    expect(view.text).toContain(copy('error.frequency'))
    expect(role(view.tree, 'alert')).toHaveLength(1)
    expect(role(view.tree, 'alert')[0]?.props.id).toBe('test-frequency-error')
    choose(select, 'monthly')
    view = await rendered(props)
    expect(view.select().props['aria-invalid']).toBe(false)
    expect(String(view.select().props['aria-describedby'])).toBe('test-frequency-hint')
    expect(view.text).not.toContain(copy('error.frequency'))

    const css = view.styles()
    expect(css).toContain(':focus-visible')
    expect(css).toContain('--dsw-alias-')
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i)
    expect(css).not.toMatch(/rgba?\(/i)
    for (const label of ['r1', 'r2']) {
      const checkbox = view.checkbox(label)
      expect(String(checkbox.props['aria-describedby'])).toContain('-meta')
    }
    const meta = findAll(
      view.tree,
      (element) => element.props.className === 'dsh-deps-settings__repometa',
    )
    expect(meta.length).toBeGreaterThan(0)
    expect(meta.every((element) => typeof element.props.id === 'string')).toBe(true)
  })

  it('uses meaningful English copy for the same controls', async () => {
    fetchMock.mockImplementation(async () =>
      response(payload({ nextRunAt: '2027-01-04T06:00:00.000Z' })),
    )
    const view = await rendered(readyProps({ t: translate(EN) }).props)
    expect(view.text).toContain('Repositories')
    expect(view.text).toContain('Clear all')
    expect(view.text).toContain('Frequency')
    expect(view.text).toContain('Every two weeks')
    expect(view.text).toContain('Next run: ')
    expect(view.text).toContain('(local PC time)')
    expect(view.button(copyEn('save'))).toBeDefined()
    expect(view.button(copyEn('cancel'))).toBeDefined()
  })
})
