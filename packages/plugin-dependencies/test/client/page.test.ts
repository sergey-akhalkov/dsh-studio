import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WireRow, WireSnapshot } from '../../src/client/wire.ts'

type Element = { type: unknown; props: Record<string, unknown> }

const runtime = vi.hoisted(() => {
  const state: {
    values: unknown[]
    refs: Array<{ current: unknown }>
    cursor: number
    effects: Array<() => void>
    focus: (() => void) | undefined
    rerender: () => void
  } = { values: [], refs: [], cursor: 0, effects: [], focus: undefined, rerender: () => {} }
  return state
})

vi.mock('react', () => ({
  useState(initial: unknown) {
    const index = runtime.cursor
    runtime.cursor += 1
    if (runtime.values.length <= index) {
      runtime.values[index] = typeof initial === 'function' ? (initial as () => unknown)() : initial
    }
    const set = (next: unknown): void => {
      runtime.values[index] =
        typeof next === 'function'
          ? (next as (value: unknown) => unknown)(runtime.values[index])
          : next
      runtime.rerender()
    }
    return [runtime.values[index], set]
  },
  useRef(initial: unknown) {
    const index = runtime.cursor
    runtime.cursor += 1
    if (runtime.refs.length <= index) runtime.refs[index] = { current: initial }
    return runtime.refs[index]
  },
  useEffect(callback: () => void) {
    runtime.effects.push(callback)
  },
  useSyncExternalStore: (_subscribe: unknown, getSnapshot: () => unknown) => getSnapshot(),
}))

const jsxRuntime = vi.hoisted(() => ({
  element(type: unknown, props: unknown): Element {
    const record = (props ?? {}) as Record<string, unknown>
    const ref = record.ref
    if (typeof ref === 'object' && ref !== null && 'current' in ref) {
      ;(ref as { current: unknown }).current = {
        focus: () => {
          runtime.focus?.()
        },
      }
    }
    return { type, props: record }
  },
}))

vi.mock('react/jsx-runtime', () => ({
  jsx: jsxRuntime.element,
  jsxs: jsxRuntime.element,
  Fragment: Symbol('Fragment'),
}))
vi.mock('react/jsx-dev-runtime', () => ({
  jsxDEV: jsxRuntime.element,
  Fragment: Symbol('Fragment'),
}))

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  Button: 'Button',
  Checkbox: 'Checkbox',
  Pill: 'Pill',
}))

import type { ComposerHandoff, HandoffAvailability } from '../../src/client/handoff.ts'
import {
  DependenciesView,
  type DependenciesViewProps,
  PAGE_CSS,
  type Translate,
} from '../../src/client/page.tsx'
import { exploreLabel } from '../../src/client/plan.ts'
import type { StoreState } from '../../src/client/store.ts'

const t: Translate = (key, params) => {
  if (params === undefined) return key
  return `${key}:${Object.entries(params)
    .map(([name, value]) => `${name}=${String(value)}`)
    .join(',')}`
}

function wire(overrides: Partial<WireRow> & Pick<WireRow, 'id' | 'shape' | 'state'>): WireRow {
  return {
    name: overrides.id,
    usedBy: overrides.id,
    sourceLabel: `scope/${overrides.id}`,
    group: 'bundled',
    current: '1.0.0',
    target: '1.1.0',
    latest: '1.1.0',
    latestPrerelease: false,
    detail: 'detail for the row',
    releaseAvailable: true,
    releaseUrl: 'https://example.test/release',
    presence: null,
    range: null,
    owner: { document: 'docs/example.md' },
    update: {
      class: 'edit',
      command: 'Edit docs/example.md to {target}',
      followUp: ['Run the check.'],
    },
    risk: 'one risk',
    ...overrides,
  } as WireRow
}

function data(rows: readonly WireRow[], overrides: Partial<WireSnapshot> = {}): WireSnapshot {
  return {
    checkedAt: '2026-11-28T00:00:00.000Z',
    lastAttemptAt: '2026-11-28T00:00:00.000Z',
    lastAttemptFailed: false,
    degraded: false,
    rows,
    previous: null,
    ...overrides,
  }
}

function ready(rows: readonly WireRow[], overrides: Partial<WireSnapshot> = {}): StoreState {
  return { phase: 'ready', data: data(rows, overrides), error: null, checking: false }
}

const TOKEN = { sessionId: 's1' }

function fakeHandoff(overrides: Partial<ComposerHandoff> = {}): ComposerHandoff & {
  write: ReturnType<typeof vi.fn>
  begin: ReturnType<typeof vi.fn>
  cancel: ReturnType<typeof vi.fn>
} {
  const write = vi.fn(() => ({ ok: true as const, appended: false }))
  const begin = vi.fn(() => ({ ok: true as const, existingDraft: '', token: TOKEN }))
  const cancel = vi.fn()
  return {
    availability: () => ({ available: true, reason: '' }),
    begin,
    write,
    cancel,
    ...overrides,
  } as ComposerHandoff & {
    write: ReturnType<typeof vi.fn>
    begin: ReturnType<typeof vi.fn>
    cancel: ReturnType<typeof vi.fn>
  }
}

interface Render {
  readonly tree: Element
  readonly handoff: ReturnType<typeof fakeHandoff>
  readonly rerender: () => void
  readonly setAvailability: (availability: HandoffAvailability) => void
  readonly setSnapshot: (snapshot: StoreState) => void
}

function renderView(
  snapshot: StoreState,
  options: {
    availability?: HandoffAvailability
    handoff?: ReturnType<typeof fakeHandoff>
    onCheck?: () => void
  } = {},
): Render {
  const handoff = options.handoff ?? fakeHandoff()
  let availability = options.availability ?? { available: true, reason: '' }
  let current = snapshot
  let tree = { type: 'empty', props: {} } as Element
  runtime.values = []
  runtime.refs = []
  runtime.cursor = 0
  runtime.effects = []
  runtime.focus = undefined
  const props = (): DependenciesViewProps => ({
    t,
    snapshot: current,
    availability,
    handoff,
    onCheck: options.onCheck ?? (() => {}),
  })
  runtime.rerender = () => {
    runtime.cursor = 0
    runtime.effects = []
    tree = DependenciesView(props()) as Element
    const effects = runtime.effects
    runtime.effects = []
    for (const effect of effects) effect()
  }
  runtime.rerender()
  const render: Render = {
    get tree() {
      return tree
    },
    handoff,
    rerender: () => {
      runtime.rerender()
    },
    setAvailability: (next) => {
      availability = next
      runtime.rerender()
    },
    setSnapshot: (next) => {
      current = next
      runtime.rerender()
    },
  }
  return render
}

function isElement(value: unknown): value is Element {
  return typeof value === 'object' && value !== null && 'type' in value && 'props' in value
}

function must<T>(value: T | undefined, label: string): T {
  if (value === undefined) throw new Error(`${label} not found`)
  return value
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

function findAll(tree: Element, predicate: (element: Element) => boolean): Element[] {
  const found: Element[] = []
  walk(tree, (element) => {
    if (predicate(element)) found.push(element)
  })
  return found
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

function button(tree: Element, label: string): Element {
  const found = findAll(
    tree,
    (element) => element.type === 'Button' && textOf(element).includes(label),
  )[0]
  if (found === undefined) throw new Error(`button ${label} not found`)
  return found
}

function click(tree: Element, label: string): void {
  const found = button(tree, label)
  ;(found.props.onClick as () => void)()
}

function primary(tree: Element): Element {
  return must(
    findAll(
      tree,
      (element) => element.type === 'Button' && element.props.className === 'dsh-deps-primary',
    )[0],
    'primary',
  )
}

function checkbox(tree: Element, name: string): Element {
  const found = findAll(
    tree,
    (element) => element.type === 'Checkbox' && element.props.label === `row.select:name=${name}`,
  )[0]
  if (found === undefined) throw new Error(`checkbox ${name} not found`)
  return found
}

function headerCheckbox(tree: Element): Element {
  return must(
    findAll(
      tree,
      (element) => element.type === 'Checkbox' && element.props.label === 'table.selectAll',
    )[0],
    'header checkbox',
  )
}

function groupHead(tree: Element, label: string): Element {
  return must(
    findAll(tree, (element) => element.type === 'th' && textOf(element).includes(label))[0],
    `group ${label}`,
  )
}

function disclosure(tree: Element, id: string): Element {
  return must(
    findAll(
      tree,
      (element) => element.type === 'button' && element.props['aria-controls'] === id,
    )[0],
    `disclosure ${id}`,
  )
}

function controlOrder(tree: Element): string[] {
  const order: string[] = []
  walk(tree, (element) => {
    if (element.type === 'Checkbox') order.push(`check:${String(element.props.label)}`)
    else if (element.type === 'Button') order.push(`button:${textOf(element)}`)
    else if (element.type === 'button')
      order.push(
        `disclosure:${String(element.props['aria-controls'] ?? textOf(element).charAt(0))}`,
      )
    else if (element.type === 'a' && typeof element.props.href === 'string') {
      order.push(`link:${String(element.props.href)}`)
    }
  })
  return order
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('page states', () => {
  it('renders the loading state with its next action', () => {
    const render = renderView({ phase: 'loading', data: null, error: null, checking: true })
    const text = textOf(render.tree)
    expect(text).toContain('state.loading')
    expect(text).toContain('state.loadingNext')
    expect(text).toContain('reason.checking')
    expect(text).toContain('action.checking')
  })

  it('renders the unreachable-check state with a retry action', () => {
    const render = renderView({
      phase: 'error',
      data: null,
      error: 'network down',
      checking: false,
    })
    expect(textOf(render.tree)).toContain('state.error')
    expect(textOf(render.tree)).toContain('network down')
    expect(button(render.tree, 'action.retry')).toBeDefined()
  })

  it('renders the empty state with its next action', () => {
    const render = renderView(ready([]))
    expect(textOf(render.tree)).toContain('state.empty')
    expect(textOf(render.tree)).toContain('state.emptyNext')
  })

  it('renders the degraded state with a retry and keeps the local rows', () => {
    const failed = wire({ id: 'sdk', shape: 'release', state: 'could-not-check', target: null })
    const uv = wire({
      id: 'uv',
      shape: 'presence',
      state: 'installed',
      group: 'runtime',
      current: null,
      target: null,
      presence: { state: 'installed', path: 'home\\.local\\bin\\uv.exe' },
    })
    const render = renderView(ready([failed, uv], { degraded: true }))
    const text = textOf(render.tree)
    expect(text).toContain('state.degraded')
    expect(text).toContain('state.couldNotCheck')
    expect(text).toContain('state.installed')
    expect(text).toContain('env.presencePath:path=home\\.local\\bin\\uv.exe')
    expect(button(render.tree, 'action.retry')).toBeDefined()
    expect(text).not.toContain('state.partial')
  })

  it('shows the previous successful check and the failed-attempt banner', () => {
    const release = wire({ id: 'a', shape: 'release', state: 'current', target: null })
    const render = renderView(
      ready([release], {
        lastAttemptFailed: true,
        previous: { checkedAt: '2026-11-27T00:00:00.000Z', rows: [release] },
      }),
    )
    expect(textOf(render.tree)).toContain('state.attemptFailed')
    expect(textOf(render.tree)).toContain('meta.previous')
  })

  it('states a partial check with its row count', () => {
    const okay = wire({ id: 'a', shape: 'release', state: 'current', name: 'A', target: null })
    const failed = wire({ id: 'b', shape: 'release', state: 'could-not-check', name: 'B' })
    const other = wire({ id: 'c', shape: 'release', state: 'could-not-check', name: 'C' })
    expect(textOf(renderView(ready([okay, failed, other])).tree)).toContain('state.partial:count=2')
    expect(textOf(renderView(ready([okay, failed])).tree)).toContain('state.partialOne')
  })

  it('shows the recheck banner over the previous snapshot and no-check header before the first', () => {
    const release = wire({ id: 'a', shape: 'release', state: 'update', name: 'A' })
    const rechecking = renderView({ ...ready([release]), checking: true })
    expect(textOf(rechecking.tree)).toContain('state.rechecking')
    expect(textOf(rechecking.tree)).toContain('meta.checked')

    const before = renderView({
      phase: 'ready',
      data: data([], { checkedAt: null }),
      error: null,
      checking: false,
    })
    expect(textOf(before.tree)).toContain('meta.noCheck')
    expect(primary(before.tree).props.disabled).toBe(true)
  })
})

describe('table anatomy', () => {
  it('renders name plus package, used by, current, latest, and the status word', () => {
    const release = wire({
      id: 'mcp-client',
      name: 'MCP client SDK',
      usedBy: 'MCP lazy',
      sourceLabel: '@modelcontextprotocol/client',
      shape: 'release',
      state: 'update',
      current: '2.2.0',
      target: '2.3.0',
      latest: '3.0.0',
    })
    const render = renderView(ready([release]))
    const text = textOf(render.tree)
    expect(text).toContain('table.name')
    expect(text).toContain('table.usedBy')
    expect(text).toContain('table.current')
    expect(text).toContain('table.latest')
    expect(text).not.toContain('table.status')
    const pkg = must(
      findAll(render.tree, (element) => element.props.className === 'dsh-deps-pkg')[0],
      'package',
    )
    expect(pkg.type).toBe('code')
    expect(pkg.props.title).toBe('@modelcontextprotocol/client')
    expect(textOf(render.tree)).toContain('@modelcontextprotocol/client')
    expect(text).toContain('MCP lazy')
    expect(text).toContain('2.2.0')
    expect(text).toContain('3.0.0')
    expect(text).toContain('state.update')
    expect(
      textOf(
        must(
          findAll(render.tree, (element) => element.props.className === 'dsh-deps-sr')[0],
          'row state',
        ),
      ),
    ).toContain('state.update')
    expect(
      must(
        findAll(
          render.tree,
          (element) => element.type === 'tr' && element.props['data-id'] === 'mcp-client',
        )[0],
        'row',
      ).props['data-state'],
    ).toBe('update')
    expect(
      findAll(render.tree, (element) => element.props.className === 'dsh-deps-dot'),
    ).toHaveLength(1)
    expect(
      must(
        findAll(
          render.tree,
          (element) =>
            element.type === 'button' &&
            element.props['aria-controls'] === 'dsh-deps-expand-mcp-client',
        )[0],
        'row disclosure',
      ).props.title,
    ).toBe('@modelcontextprotocol/client')
  })

  it('marks a prerelease fallback with Pre and explains it in the row detail', () => {
    const preview = wire({
      id: 'preview',
      shape: 'release',
      state: 'update',
      latest: '2.0.0-rc.1',
      latestPrerelease: true,
    })
    const render = renderView(ready([preview]))
    const marker = must(
      findAll(render.tree, (element) => element.props.className === 'dsh-deps-pre')[0],
      'Pre marker',
    )
    expect(textOf(marker)).toBe('row.pre')
    expect(textOf(render.tree)).toContain('2.0.0-rc.1')
    ;(disclosure(render.tree, 'dsh-deps-expand-preview').props.onClick as () => void)()
    const note = must(
      findAll(render.tree, (element) => element.props.className === 'dsh-deps-detailnote')[0],
      'prerelease explanation',
    )
    expect(textOf(note)).toBe('row.preTitle')
  })

  it('groups versioned rows by decision in the fixed order with counts', () => {
    const rows = [
      wire({ id: 'update', shape: 'release', state: 'update', name: 'Update' }),
      wire({ id: 'current', shape: 'release', state: 'current', name: 'Current', target: null }),
      wire({ id: 'decision', shape: 'release', state: 'decision', name: 'Decision', target: null }),
      wire({ id: 'unknown', shape: 'release', state: 'could-not-check', name: 'Unknown' }),
    ]
    const { tree } = renderView(ready(rows))
    expect(textOf(groupHead(tree, 'group.updatesReady'))).toContain('1')
    expect(textOf(groupHead(tree, 'group.upToDate'))).toContain('1')
    expect(textOf(groupHead(tree, 'group.needsAttention'))).toContain('1')
    expect(textOf(groupHead(tree, 'group.couldNotCheck'))).toContain('1')
    const groups = findAll(tree, (element) => element.props['data-group'] !== undefined)
    expect(groups.map((element) => element.props['data-group'])).toEqual([
      'updates',
      'current',
      'attention',
      'unchecked',
    ])
    const onlyUpdate = renderView(ready([rows[0] as WireRow]))
    expect(textOf(onlyUpdate.tree)).not.toContain('group.upToDate')
  })

  it('selects every available update by default and announces the count', () => {
    const rows = [
      wire({ id: 'a', shape: 'release', state: 'update', name: 'A' }),
      wire({
        id: 'b',
        shape: 'commit',
        state: 'update',
        name: 'B',
        current: 'a'.repeat(40),
        target: 'b'.repeat(40),
      }),
      wire({ id: 'c', shape: 'release', state: 'current', name: 'C', target: null }),
    ]
    const { tree } = renderView(ready(rows))
    expect(textOf(tree)).toContain('footer.selected:selected=2,total=2')
    expect(textOf(tree)).toContain(exploreLabel(2))
    expect(checkbox(tree, 'A').props.checked).toBe(true)
    expect(headerCheckbox(tree).props.checked).toBe(true)
    expect(() => checkbox(tree, 'C')).toThrow()
  })

  it('shows the mixed header state for a partial selection', () => {
    const rows = [
      wire({ id: 'a', shape: 'release', state: 'update', name: 'A' }),
      wire({ id: 'b', shape: 'release', state: 'update', name: 'B' }),
    ]
    const render = renderView(ready(rows))
    const check = checkbox(render.tree, 'A')
    ;(check.props.onChange as (next: boolean) => void)(false)
    const selectAll = must(
      findAll(render.tree, (element) => element.props.className === 'dsh-deps-selectall')[0],
      'select all',
    )
    expect(selectAll.props['data-mixed']).toBe(true)
    expect(headerCheckbox(render.tree).props.checked).toBe(false)
    ;(headerCheckbox(render.tree).props.onChange as (next: boolean) => void)(true)
    expect(textOf(render.tree)).toContain('footer.selected:selected=2,total=2')
  })

  it('clears the header indeterminate flag at zero selection and restores it on a partial one', () => {
    const rows = [
      wire({ id: 'a', shape: 'release', state: 'update', name: 'A' }),
      wire({ id: 'b', shape: 'release', state: 'update', name: 'B' }),
    ]
    const render = renderView(ready(rows))
    const input = { indeterminate: true }
    const setInput = (): { indeterminate: boolean } => {
      const selectAll = must(
        findAll(render.tree, (element) => element.props.className === 'dsh-deps-selectall')[0],
        'select all',
      )
      ;(selectAll.props.ref as (node: unknown) => void)({ querySelector: () => input })
      return input
    }
    expect(setInput().indeterminate).toBe(false)
    ;(checkbox(render.tree, 'A').props.onChange as (next: boolean) => void)(false)
    expect(setInput().indeterminate).toBe(true)
    ;(checkbox(render.tree, 'B').props.onChange as (next: boolean) => void)(false)
    expect(setInput().indeterminate).toBe(false)
    ;(headerCheckbox(render.tree).props.onChange as (next: boolean) => void)(true)
    expect(setInput().indeterminate).toBe(false)
  })

  it('states why a decision row cannot be selected', () => {
    const decision = wire({
      id: 'd',
      shape: 'release',
      state: 'decision',
      name: 'Decision',
      target: null,
      latest: '2.0.0',
    })
    const render = renderView(ready([decision]))
    const tree = render.tree
    expect(findAll(tree, (element) => element.type === 'Checkbox')).toHaveLength(1)
    expect(textOf(tree)).not.toContain('reason.decision')
    ;(disclosure(render.tree, 'dsh-deps-expand-d').props.onClick as () => void)()
    const detailReason = must(
      findAll(render.tree, (element) => element.props.className === 'dsh-deps-detailreason')[0],
      'detail reason',
    )
    expect(textOf(detailReason)).toBe('reason.decision')
  })

  it('expands a row to its detail and keeps the exact refresh command', () => {
    const pnpm = wire({
      id: 'pnpm',
      name: 'pnpm',
      usedBy: 'Workspace',
      sourceLabel: 'pnpm',
      shape: 'release',
      state: 'update',
      current: '11.28.5',
      target: '11.28.6',
      update: {
        class: 'machine',
        command: 'npm install --global pnpm@{target}',
        followUp: ['Set the inventory pin, then run the check.'],
      },
    })
    const render = renderView(ready([pnpm]))
    const toggle = disclosure(render.tree, 'dsh-deps-expand-pnpm')
    expect(toggle.props['aria-expanded']).toBe(false)
    ;(toggle.props.onClick as () => void)()
    const expanded = disclosure(render.tree, 'dsh-deps-expand-pnpm')
    expect(expanded.props['aria-expanded']).toBe(true)
    const text = textOf(render.tree)
    expect(text).toContain('detail.result')
    expect(text).toContain('detail.usedBy')
    expect(text).toContain('detail.owner')
    expect(text).toContain('docs/example.md')
    expect(text).toContain('detail.package')
    expect(text).toContain('npm install --global pnpm@11.28.6')
    expect(text).toContain('detail.followUp')
    expect(text).toContain('Set the inventory pin, then run the check.')
    expect(text).toContain('detail.release')
    expect(text).toContain('detail.risk')
  })

  it('shows a reason instead of an incomplete refresh command', () => {
    const current = wire({
      id: 'pnpm',
      shape: 'release',
      state: 'current',
      name: 'pnpm',
      target: null,
      update: { class: 'machine', command: 'npm install --global pnpm@{target}', followUp: [] },
    })
    const render = renderView(ready([current]))
    ;(disclosure(render.tree, 'dsh-deps-expand-pnpm').props.onClick as () => void)()
    const text = textOf(render.tree)
    expect(text).toContain('detail.refreshUnavailable')
    expect(text).not.toContain('pnpm@')
  })
})

describe('Environment', () => {
  const range = wire({
    id: 'node',
    name: 'Node.js',
    usedBy: 'App',
    sourceLabel: 'nodejs.org',
    group: 'engine',
    shape: 'range',
    state: 'current',
    current: '24.18.0',
    target: null,
    latest: '25.0.0',
    range: '>=24.18.0 <25',
  })
  const presence = wire({
    id: 'uv',
    name: 'uv',
    usedBy: 'Hindsight',
    sourceLabel: 'astral-sh/uv',
    group: 'runtime',
    shape: 'presence',
    state: 'installed',
    current: null,
    target: null,
    latest: null,
    presence: { state: 'installed', path: 'home\\.local\\bin\\uv.exe' },
  })
  const missing = wire({
    id: 'ffmpeg',
    name: 'ffmpeg',
    usedBy: 'huashu-design',
    sourceLabel: 'FFmpeg/FFmpeg',
    group: 'runtime',
    shape: 'presence',
    state: 'not-installed',
    current: null,
    target: null,
    latest: null,
    presence: { state: 'not-installed' },
  })

  it('lists range and presence rows separately with no checkbox in the table', () => {
    const { tree } = renderView(ready([range, presence, missing]))
    const text = textOf(tree)
    expect(text).toContain('env.title')
    expect(text).toContain('env.note:count=1')
    expect(text).toContain('env.running:version=24.18.0')
    expect(text).toContain('env.window:range=>=24.18.0 <25')
    expect(text).toContain('env.presencePath:path=home\\.local\\bin\\uv.exe')
    expect(text).toContain('env.presenceAbsent')
    expect(text).toContain('state.installed')
    expect(text).toContain('state.notInstalled')
    expect(findAll(tree, (element) => element.type === 'Checkbox')).toHaveLength(0)
    expect(findAll(tree, (element) => element.type === 'tr')).toHaveLength(0)
  })

  it('keeps the Environment out of the selection and the announced count', () => {
    const { tree } = renderView(ready([range, presence]))
    expect(textOf(tree)).toContain('footer.selected:selected=0,total=0')
    expect(primary(tree).props.disabled).toBe(true)
    expect(textOf(tree)).toContain('reason.noSelection')
  })

  it('expands an Environment item to its detail without an update action', () => {
    const render = renderView(ready([presence]))
    const toggle = disclosure(render.tree, 'dsh-deps-env-detail-uv')
    expect(toggle.props['aria-expanded']).toBe(false)
    ;(toggle.props.onClick as () => void)()
    const text = textOf(render.tree)
    expect(text).toContain('detail.package')
    expect(text).toContain('astral-sh/uv')
    expect(text).toContain('detail.presence')
    expect(text).not.toContain('row.assess')
    expect(findAll(render.tree, (element) => element.type === 'Checkbox')).toHaveLength(0)
  })

  it('states an indeterminate presence as could not check, never as absent', () => {
    const unknown = wire({
      id: 'uv',
      shape: 'presence',
      state: 'could-not-check',
      current: null,
      target: null,
      presence: { state: 'could-not-check' },
    })
    const { tree } = renderView(ready([unknown]))
    expect(textOf(tree)).toContain('env.presenceUnknown')
    expect(textOf(tree)).not.toContain('env.presenceAbsent')
  })

  it('shows the managed OpenSpec runtime version and source without update selection', () => {
    const runtime = wire({
      id: 'openspec-runtime',
      name: 'OpenSpec',
      usedBy: 'OpenSpec',
      sourceLabel: 'Fission-AI/OpenSpec',
      group: 'runtime',
      shape: 'presence',
      state: 'installed',
      current: null,
      target: null,
      latest: null,
      presence: {
        state: 'installed',
        path: 'cache/openspec.exe',
        version: '2.4.2',
        source: 'managed',
        detail: 'OpenSpec 2.4.2 is available (plugin-managed private runtime).',
      },
    })
    const render = renderView(ready([runtime]))
    const text = textOf(render.tree)
    expect(text).toContain('env.runtime:version=2.4.2,source=env.runtimeManaged')
    expect(text).not.toContain('env.runtimeWarning')
    expect(findAll(render.tree, (element) => element.type === 'Checkbox')).toHaveLength(0)
    ;(disclosure(render.tree, 'dsh-deps-env-detail-openspec-runtime').props.onClick as () => void)()
    expect(textOf(render.tree)).toContain('plugin-managed private runtime')
  })

  it('marks an external override warning without offering an update action', () => {
    const runtime = wire({
      id: 'openspec-runtime',
      name: 'OpenSpec',
      shape: 'presence',
      state: 'installed',
      current: null,
      target: null,
      latest: null,
      presence: {
        state: 'installed',
        version: '2.4.3',
        source: 'external',
        detail:
          'OpenSpec 2.4.3 is available (external executable override). Update warning: refresh failed.',
      },
    })
    const { tree } = renderView(ready([runtime]))
    const text = textOf(tree)
    expect(text).toContain('env.runtime:version=2.4.3,source=env.runtimeExternal')
    expect(text).toContain('env.runtimeWarning')
    expect(findAll(tree, (element) => element.type === 'Checkbox')).toHaveLength(0)
  })

  it('renders a needs-attention runtime with its version and window and no checkbox', () => {
    const outside = wire({
      id: 'node',
      name: 'Node.js',
      usedBy: 'App',
      sourceLabel: 'nodejs.org',
      group: 'engine',
      shape: 'range',
      state: 'needs-attention',
      current: '25.0.0',
      target: null,
      latest: '25.1.0',
      range: '>=24.18.0 <25',
    })
    const { tree } = renderView(ready([outside]))
    const text = textOf(tree)
    expect(text).toContain('state.needsAttention')
    expect(text).toContain('env.running:version=25.0.0')
    expect(text).toContain('env.window:range=>=24.18.0 <25')
    expect(findAll(tree, (element) => element.type === 'Checkbox')).toHaveLength(0)
    expect(findAll(tree, (element) => element.type === 'tr')).toHaveLength(0)
  })

  it('explains a prerelease fallback in an Environment item detail', () => {
    const prerelease = wire({
      id: 'node',
      name: 'Node.js',
      usedBy: 'App',
      group: 'engine',
      shape: 'range',
      state: 'current',
      current: '24.18.0',
      target: null,
      latest: '25.0.0-rc.1',
      latestPrerelease: true,
      range: '>=24.18.0 <25',
    })
    const render = renderView(ready([prerelease]))
    ;(disclosure(render.tree, 'dsh-deps-env-detail-node').props.onClick as () => void)()
    const note = must(
      findAll(render.tree, (element) => element.props.className === 'dsh-deps-detailnote')[0],
      'prerelease explanation',
    )
    expect(textOf(note)).toBe('row.preTitle')
  })
})

describe('prompt preview and direct handoff', () => {
  it('previews the exact prompt without a live session and keeps Copy reachable', () => {
    const release = wire({
      id: 'a',
      name: 'A',
      usedBy: 'Hindsight',
      shape: 'release',
      state: 'update',
    })
    const render = renderView(ready([release]), {
      availability: { available: false, reason: 'Open a session first.' },
    })
    expect(
      findAll(render.tree, (element) => element.props.className === 'dsh-deps-prompttext'),
    ).toHaveLength(0)
    click(render.tree, 'prompt.preview')
    const pre = must(
      findAll(render.tree, (element) => element.props.className === 'dsh-deps-prompttext')[0],
      'prompt text',
    )
    expect(textOf(pre)).toContain('/openspec-explore Review these dependency updates')
    expect(textOf(pre)).toContain('- A 1.0.0 -> 1.1.0 — used by Hindsight')
    expect(button(render.tree, 'prompt.copy')).toBeDefined()
    expect(primary(render.tree).props.disabled).toBe(true)
    expect(textOf(render.tree)).toContain('Open a session first.')
  })

  it('appends the prompt through begin and write, with no confirmation modal', () => {
    const rows = [
      wire({ id: 'a', name: 'A', usedBy: 'Hindsight', shape: 'release', state: 'update' }),
      wire({ id: 'b', name: 'B', usedBy: 'Workflows', shape: 'release', state: 'update' }),
    ]
    const handoff = fakeHandoff()
    const render = renderView(ready(rows), { handoff })
    click(render.tree, exploreLabel(2))
    expect(handoff.begin).toHaveBeenCalledTimes(1)
    expect(handoff.write).toHaveBeenCalledTimes(1)
    expect(handoff.write).toHaveBeenCalledWith(expect.stringContaining('/openspec-explore'), TOKEN)
    expect(findAll(render.tree, (element) => element.props.role === 'dialog')).toHaveLength(0)
    expect(textOf(render.tree)).toContain('handoff.added:count=2')
    expect(textOf(render.tree)).toContain('state.update')
  })

  it('writes once even with an occupied composer and never submits', () => {
    const release = wire({ id: 'a', shape: 'release', state: 'update', name: 'A' })
    const handoff = fakeHandoff({
      begin: vi.fn(() => ({ ok: true as const, existingDraft: 'unsent text', token: TOKEN })),
    })
    const render = renderView(ready([release]), { handoff })
    click(render.tree, exploreLabel(1))
    expect(handoff.write).toHaveBeenCalledTimes(1)
    expect(handoff.write).toHaveBeenCalledWith(expect.stringContaining('- A 1.0.0 -> 1.1.0'), TOKEN)
  })

  it('reports a write failure and keeps every row state', () => {
    const release = wire({ id: 'a', shape: 'release', state: 'update', name: 'A' })
    const handoff = fakeHandoff()
    handoff.write.mockReturnValue({ ok: false, reason: 'the session closed' })
    const render = renderView(ready([release]), { handoff })
    click(render.tree, exploreLabel(1))
    expect(textOf(render.tree)).not.toContain('handoff.added')
    expect(textOf(render.tree)).toContain('the session closed')
    expect(textOf(render.tree)).toContain('state.update')
  })

  it('releases a failed handoff attempt so a reopened session can retry', () => {
    const release = wire({ id: 'a', shape: 'release', state: 'update', name: 'A' })
    const handoff = fakeHandoff()
    handoff.write.mockReturnValueOnce({ ok: false, reason: 'blocked' })
    const render = renderView(ready([release]), { handoff })
    click(render.tree, exploreLabel(1))
    expect(handoff.cancel).toHaveBeenCalledWith(TOKEN)
    render.setAvailability({ available: false, reason: 'The session closed.' })
    render.setAvailability({ available: true, reason: '' })
    click(render.tree, exploreLabel(1))
    expect(handoff.begin).toHaveBeenCalledTimes(2)
    expect(handoff.write).toHaveBeenCalledTimes(2)
    expect(textOf(render.tree)).toContain('handoff.added')
  })

  it('disables the primary action for a zero selection with the reason', () => {
    const current = wire({ id: 'a', shape: 'release', state: 'current', name: 'A', target: null })
    const render = renderView(ready([current]))
    expect(primary(render.tree).props.disabled).toBe(true)
    expect(textOf(render.tree)).toContain('reason.noSelection')
    expect(button(render.tree, 'prompt.preview')).toBeDefined()
  })

  it('moves focus to Copy when the prompt preview opens', () => {
    const release = wire({ id: 'a', shape: 'release', state: 'update', name: 'A' })
    const render = renderView(ready([release]))
    runtime.focus = vi.fn()
    expect(runtime.focus).not.toHaveBeenCalled()
    click(render.tree, 'prompt.preview')
    expect(runtime.focus).toHaveBeenCalledTimes(1)
  })

  it('copies the prompt, or selects it with a stated next action when the clipboard is missing', async () => {
    const release = wire({ id: 'a', shape: 'release', state: 'update', name: 'A' })
    const writeText = vi.fn(async () => {})
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    const copied = renderView(ready([release]))
    click(copied.tree, 'prompt.preview')
    click(copied.tree, 'prompt.copy')
    await vi.waitFor(() => {
      expect(writeText).toHaveBeenCalledTimes(1)
      expect(textOf(copied.tree)).toContain('notice.copied')
    })

    vi.stubGlobal('navigator', undefined)
    const range = { selectNodeContents: vi.fn() }
    const selection = { removeAllRanges: vi.fn(), addRange: vi.fn() }
    vi.stubGlobal('document', { createRange: () => range })
    vi.stubGlobal('getSelection', () => selection)
    const unavailable = renderView(ready([release]))
    runtime.focus = vi.fn()
    click(unavailable.tree, 'prompt.preview')
    const pre = must(
      findAll(unavailable.tree, (element) => element.props.className === 'dsh-deps-prompttext')[0],
      'prompt text',
    )
    const node = (pre.props.ref as { current: unknown }).current
    click(unavailable.tree, 'prompt.copy')
    expect(range.selectNodeContents).toHaveBeenCalledWith(node)
    expect(selection.addRange).toHaveBeenCalledWith(range)
    expect(runtime.focus).toHaveBeenCalled()
    expect(textOf(unavailable.tree)).toContain('notice.copyUnavailable')
  })

  it('writes the assessment draft directly and updates nothing', () => {
    const decision = wire({
      id: 'd',
      shape: 'release',
      state: 'decision',
      name: 'Decision',
      target: null,
      latest: '2.0.0',
    })
    const handoff = fakeHandoff()
    const render = renderView(ready([decision]), { handoff })
    ;(disclosure(render.tree, 'dsh-deps-expand-d').props.onClick as () => void)()
    const assess = must(
      findAll(
        render.tree,
        (element) => element.type === 'Button' && textOf(element).includes('row.assess'),
      )[0],
      'assess',
    )
    ;(assess.props.onClick as (event: { currentTarget: unknown }) => void)({
      currentTarget: { focus: () => {} },
    })
    expect(handoff.write).toHaveBeenCalledTimes(1)
    expect(handoff.write).toHaveBeenCalledWith(
      expect.stringContaining('Assess the newer release 2.0.0'),
      TOKEN,
    )
    expect(findAll(render.tree, (element) => element.props.role === 'dialog')).toHaveLength(0)
    expect(textOf(render.tree)).toContain('notice.assessWritten')
    expect(textOf(render.tree)).toContain('state.decision')
  })

  it('disables the assessment action when no session is live', () => {
    const decision = wire({
      id: 'd',
      shape: 'release',
      state: 'decision',
      name: 'Decision',
      target: null,
      latest: '2.0.0',
    })
    const render = renderView(ready([decision]), {
      availability: { available: false, reason: 'Open a session first.' },
    })
    ;(disclosure(render.tree, 'dsh-deps-expand-d').props.onClick as () => void)()
    const assess = must(
      findAll(
        render.tree,
        (element) => element.type === 'Button' && textOf(element).includes('row.assess'),
      )[0],
      'assess',
    )
    expect(assess.props.disabled).toBe(true)
    expect(textOf(render.tree)).toContain('Open a session first.')
  })
})

describe('accessibility and responsive contract', () => {
  it('reaches the check, the header select-all, the rows, the Environment, and the footer in order', () => {
    const release = wire({ id: 'a', shape: 'release', state: 'update', name: 'A' })
    const uv = wire({
      id: 'uv',
      shape: 'presence',
      state: 'installed',
      name: 'uv',
      usedBy: 'Hindsight',
      current: null,
      target: null,
    })
    const { tree } = renderView(ready([release, uv]))
    const order = controlOrder(tree)
    expect(order[0]).toBe('button:action.check')
    expect(order).toContain('check:table.selectAll')
    expect(order).toContain('check:row.select:name=A')
    expect(order).toContain('disclosure:dsh-deps-expand-a')
    expect(order).toContain('disclosure:dsh-deps-env-detail-uv')
    expect(order).toContain('button:prompt.preview')
    expect(order.at(-1)).toBe(`button:${exploreLabel(1)}`)
  })

  it('states every status through role=status and the disclosure through aria-expanded', () => {
    const release = wire({ id: 'a', shape: 'release', state: 'update', name: 'A' })
    const { tree } = renderView(ready([release]))
    const statuses = findAll(tree, (element) => element.props.role === 'status')
    expect(statuses.length).toBeGreaterThanOrEqual(2)
    expect(disclosure(tree, 'dsh-deps-expand-a').props['aria-expanded']).toBe(false)
  })

  it('keeps the container query, narrow row layout, sticky footer, and token-only colours', () => {
    expect(PAGE_CSS).toContain('@container (width <= 560px)')
    expect(PAGE_CSS).toContain('.dsh-deps-rowmeta')
    expect(PAGE_CSS).toContain('grid-row: 2')
    expect(PAGE_CSS).toContain('position: sticky')
    expect(PAGE_CSS).toContain('.dsh-deps-cell-check label > span')
    expect(PAGE_CSS).toContain('.dsh-deps-row[data-state="update"] .dsh-deps-current')
    expect(PAGE_CSS).not.toContain('dsh-deps-cell-status')
    expect(PAGE_CSS).not.toMatch(/#[0-9a-f]{3,6}/iu)

    const release = wire({ id: 'a', shape: 'release', state: 'update', name: 'A' })
    const { tree } = renderView(ready([release]))
    expect(findAll(tree, (element) => element.props.className === 'dsh-deps-rowmeta')).toHaveLength(
      1,
    )
  })
})
