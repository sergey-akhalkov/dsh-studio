import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const active = vi.hoisted(() => ({ hooks: undefined as unknown }))
const { element } = vi.hoisted(() => ({
  element: (type: unknown, props: unknown) => ({ type, props: props ?? {} }),
}))
vi.mock('react', () => ({
  Fragment: Symbol('react.fragment'),
  useState: (initial: unknown) => (active.hooks as HooksFace).useState(initial),
  useEffect: (callback: () => void | (() => void), deps?: readonly unknown[]) =>
    (active.hooks as HooksFace).useEffect(callback, deps),
  useRef: (initial: unknown) => (active.hooks as HooksFace).useRef(initial),
  useMemo: (factory: () => unknown, deps: readonly unknown[]) =>
    (active.hooks as HooksFace).useMemo(factory, deps),
}))
vi.mock('react/jsx-runtime', () => ({ jsx: element, jsxs: element, Fragment: Symbol('Fragment') }))
vi.mock('react/jsx-dev-runtime', () => ({
  jsxDEV: element,
  Fragment: Symbol('Fragment'),
}))

interface HooksFace {
  useState<T>(initial: T): [T, (next: T | ((previous: T) => T)) => void]
  useEffect(callback: () => void | (() => void), deps?: readonly unknown[]): void
  useRef<T>(initial: T): { current: T }
  useMemo<T>(factory: () => T, deps: readonly unknown[]): T
}

interface Mounted<P> {
  render(props?: P): void
  destroy(): void
  readonly tree: unknown
}

function mount<P>(component: (props: P) => unknown, initialProps: P): Mounted<P> {
  const states: unknown[] = []
  const refs: Array<{ current: unknown }> = []
  const memos: Array<{ deps: readonly unknown[]; value: unknown }> = []
  const effects: Array<
    { deps?: readonly unknown[]; cleanup?: () => void; run: () => void | (() => void) } | undefined
  > = []
  let pending: Array<{ deps?: readonly unknown[]; run: () => void | (() => void) }> = []
  let cursor = 0
  let props = initialProps
  let tree: unknown
  let calls: string[] = []
  let hookSignature: string | undefined
  const same = (a: readonly unknown[], b: readonly unknown[]): boolean =>
    a.length === b.length && a.every((value, index) => Object.is(value, b[index]))
  const hooks: HooksFace = {
    useState<T>(initial: T): [T, (next: T | ((previous: T) => T)) => void] {
      calls.push('state')
      const index = cursor++
      if (!(index in states)) states[index] = initial
      return [
        states[index] as T,
        (next) => {
          states[index] =
            typeof next === 'function' ? (next as (previous: T) => T)(states[index] as T) : next
        },
      ]
    },
    useEffect(callback, deps) {
      calls.push('effect')
      pending.push({ ...(deps === undefined ? {} : { deps }), run: callback })
    },
    useRef<T>(initial: T): { current: T } {
      calls.push('ref')
      const index = cursor++
      if (!(index in refs)) refs[index] = { current: initial }
      return refs[index] as { current: T }
    },
    useMemo<T>(factory: () => T, deps: readonly unknown[]): T {
      calls.push('memo')
      const index = cursor++
      const previous = memos[index]
      if (previous === undefined || !same(previous.deps, deps)) {
        memos[index] = { deps, value: factory() }
      }
      return memos[index]?.value as T
    },
  }
  const render = (next?: P): void => {
    if (next !== undefined) props = next
    cursor = 0
    pending = []
    calls = []
    active.hooks = hooks
    tree = component(props)
    const signature = calls.join('>')
    if (hookSignature === undefined) hookSignature = signature
    else if (hookSignature !== signature) {
      throw new Error(`Hook order changed between renders: ${hookSignature} -> ${signature}`)
    }
    for (let index = 0; index < pending.length; index += 1) {
      const nextEffect = pending[index]
      if (nextEffect === undefined) continue
      const previous = effects[index]
      const changed =
        nextEffect.deps === undefined ||
        previous === undefined ||
        previous.deps === undefined ||
        !same(previous.deps, nextEffect.deps)
      if (!changed) continue
      previous?.cleanup?.()
      const cleanup = nextEffect.run()
      effects[index] = {
        ...nextEffect,
        ...(typeof cleanup === 'function' ? { cleanup } : {}),
      }
    }
    for (let index = pending.length; index < effects.length; index += 1) {
      effects[index]?.cleanup?.()
      effects[index] = undefined
    }
  }
  return {
    render,
    destroy() {
      for (const effect of effects) effect?.cleanup?.()
    },
    get tree() {
      return tree
    },
  }
}

function nodes(tree: unknown): Array<{ type: unknown; props: Record<string, unknown> }> {
  const out: Array<{ type: unknown; props: Record<string, unknown> }> = []
  const walk = (node: unknown): void => {
    if (node === null || typeof node !== 'object') return
    if (Array.isArray(node)) {
      for (const child of node) walk(child)
      return
    }
    const value = node as { type?: unknown; props?: unknown }
    if (value.type === undefined || value.props === null || typeof value.props !== 'object') return
    const props = value.props as Record<string, unknown>
    out.push({ type: value.type, props })
    walk(props.children)
  }
  walk(tree)
  return out
}

function textOf(tree: unknown): string {
  if (typeof tree === 'string') return tree
  if (typeof tree === 'number') return String(tree)
  if (tree === null || typeof tree !== 'object') return ''
  if (Array.isArray(tree)) return tree.map(textOf).join('')
  const props = (tree as { props?: unknown }).props
  if (props === null || typeof props !== 'object') return ''
  return textOf((props as Record<string, unknown>).children)
}

function button(tree: unknown, label: string) {
  return nodes(tree).find((node) => node.type === 'button' && textOf(node) === label)
}

function click(node: { props: Record<string, unknown> } | undefined): void {
  if (node === undefined) throw new Error('button missing')
  const onClick = node.props.onClick
  if (typeof onClick !== 'function') throw new Error('button onClick missing')
  ;(onClick as () => void)()
}

const t = (key: string): string => key

function jsonResponse(body: unknown): Response {
  return {
    ok: true,
    status: 200,
    json: async () => body,
  } as unknown as Response
}

function snapshot(overrides: Record<string, unknown> = {}): Response {
  return jsonResponse({
    session: {
      specFlow: true,
      mode: 'explore',
      archived: false,
      ...overrides,
    },
    workspace: 'w',
    version: 1,
  })
}

const PASS_REVIEW = {
  canonical: { state: 'pass', reason: 'current independent review PASS' },
  effective: 'pass',
  callableReviewer: { reviewer: 'codex', tool: 'subagent_codex', fallback: false },
  sessionAvailable: true,
  hostAvailable: true,
}

const PENDING_REVIEW = {
  canonical: { state: 'pending', reason: 'review pending' },
  effective: 'pending',
  callableReviewer: { reviewer: 'codex', tool: 'subagent_codex', fallback: false },
  sessionAvailable: true,
  hostAvailable: true,
}

const CHANGE_ROW = {
  name: 'add-auth',
  status: 'in-progress',
  completedTasks: 0,
  totalTasks: 12,
  presence: { proposal: true, design: true, tasks: true, specs: 1 },
  review: PENDING_REVIEW,
}

const MERGED_SHA = 'abcdef0123456789abcdef0123456789abcdef01'

function milestoneSnapshot(
  options: {
    plan?: 'open' | 'merged'
    impl?: 'open' | 'merged'
    planMerge?: 'current' | 'mismatch' | 'unverified'
    release?: boolean
    sync?: boolean
    completed?: number
    total?: number
    review?: unknown
    integration?: string
    archived?: boolean
    archivedChange?: string
    delivery?: unknown
    change?: boolean
    mode?: 'explore' | 'plan'
  } = {},
): Response {
  const {
    plan = 'open',
    impl,
    planMerge = 'current',
    release = false,
    sync,
    completed = 0,
    total = 12,
    review = PASS_REVIEW,
    integration,
    archived = false,
    archivedChange,
    delivery: deliveryOverride,
    change: includeChange,
    mode = 'plan',
  } = options
  const record: Record<string, unknown> = { schema: 1 }
  if (plan !== undefined) {
    record.planPr =
      plan === 'merged'
        ? { url: 'https://github.com/o/r/pull/1', state: 'merged', mergeCommit: MERGED_SHA }
        : { url: 'https://github.com/o/r/pull/1', state: 'open' }
  }
  if (impl !== undefined) {
    record.implementationPr =
      impl === 'merged'
        ? {
            url: 'https://github.com/o/r/pull/2',
            state: 'merged',
            mergeCommit: 'abcdef0123456789abcdef0123456789abcdef02',
          }
        : { url: 'https://github.com/o/r/pull/2', state: 'open' }
  }
  if (release) record.release = { state: 'released', version: 'v1.0.0' }
  if (sync !== undefined) record.sync = sync
  const delivery = deliveryOverride ?? {
    mode: 'record',
    record,
    ...(plan === 'merged' ? { planMerge } : {}),
  }
  const session: Record<string, unknown> = {
    specFlow: true,
    mode,
    archived,
    delivery,
  }
  const includeChangeView = archived ? includeChange === true : includeChange !== false
  if (archived) session.archivedChange = archivedChange ?? '2026-12-30-add-auth'
  if (includeChangeView) {
    session.change = {
      name: 'add-auth',
      status: completed >= total ? 'complete' : 'in-progress',
      completedTasks: completed,
      totalTasks: total,
      presence: { proposal: true, design: true, tasks: true, specs: 1 },
      review,
      delivery,
    }
  }
  if (integration !== undefined) session.integration = { state: integration }
  return snapshot(session)
}

const temporary: string[] = []
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true })
})

async function importClient() {
  const client = await import('../src/client/index.tsx')
  const panel = await import('../src/client/panel.ts')
  return { client, panel }
}

async function renderMilestone(body: Response, translate: (key: string) => string = t) {
  vi.useFakeTimers()
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => body),
  )
  const { client } = await importClient()
  const view = mount(client.OpenSpecLifeLine, { sessionId: 's1', t: translate } as never)
  view.render()
  await vi.advanceTimersByTimeAsync(0)
  view.render()
  return view
}

function lifeMarksOf(tree: unknown): string[] {
  return nodes(tree)
    .filter((node) => typeof node.props['data-state'] === 'string')
    .map((node) => node.props['data-state'] as string)
}

describe('OpenSpec life line component', () => {
  it('matches the Timeline composer dock width and elevated surface', async () => {
    const { client } = await importClient()
    const css = client.PANEL_CSS
    const rule = (/\.dsh-openspec-lifeline \{([^}]*)\}/.exec(css)?.[1] ?? '').replace(/\s+/g, ' ')
    expect(rule).toContain(
      'width: calc(100% - 2 * var(--dsh-composer-side-clearance) - 4 * var(--dsh-composer-dock-inset))',
    )
    expect(rule).toContain(
      'max-width: calc(var(--dsh-composer-card-max-width) - 4 * var(--dsh-composer-dock-inset))',
    )
    expect(rule).toContain('margin: 0 auto')
    expect(rule).toContain('position: relative')
    expect(rule).toContain('isolation: isolate')
    expect(rule).toContain('border: 0')
    expect(rule).toContain('--dsw-elevation-stroke-color: var(--dsw-alias-border-l1)')
    expect(rule).toContain('border-radius: var(--dsw-radius-md)')
    expect(rule).toContain('box-shadow: var(--dsw-elevation-panel)')
    expect(rule).toContain('font-size: 13px')
    expect(rule).toContain('line-height: 20px')
    expect(rule).not.toContain('var(--dsw-alias-bg-layer-1)')
    expect(rule).not.toContain('border: 1px solid')
    const brand = (/\.dsh-openspec-lifeline-brand \{([^}]*)\}/.exec(css)?.[1] ?? '').replace(
      /\s+/g,
      ' ',
    )
    expect(brand).toContain('font-weight: 500')
    const surface = (/\.dsh-openspec-lifeline::before \{([^}]*)\}/.exec(css)?.[1] ?? '').replace(
      /\s+/g,
      ' ',
    )
    expect(surface).toContain('position: absolute')
    expect(surface).toContain('z-index: -1')
    expect(surface).toContain('inset: 0')
    expect(surface).toContain('border-radius: inherit')
    expect(surface).toContain('background: var(--dsw-specific-menu)')
    expect(surface).toContain('backdrop-filter: var(--dsw-menu-backdrop-filter)')
    expect(surface).toContain("content: ''")
    expect(surface).toContain('pointer-events: none')
  })

  it('stays hidden in ordinary sessions and shows Explore before a change exists', async () => {
    vi.useFakeTimers()
    const { client } = await importClient()
    let body = snapshot({ specFlow: false })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => body),
    )
    const view = mount(client.OpenSpecLifeLine, {
      sessionId: 's1',
      t,
    } as never)
    view.render()
    await vi.advanceTimersByTimeAsync(0)
    view.render()
    expect(view.tree).toBeNull()

    body = snapshot({ mode: 'explore' })
    view.render()
    await vi.advanceTimersByTimeAsync(2500)
    view.render()
    const text = textOf(view.tree)
    for (const phase of [
      'explore',
      'propose',
      'review',
      'apply',
      'verify',
      'complete',
      'archive',
    ]) {
      expect(text).toContain(`life.phase.${phase}`)
    }
    expect(text).toContain('life.exploreStatus')
    const states = nodes(view.tree)
      .filter((node) => typeof node.props['data-state'] === 'string')
      .map((node) => node.props['data-state'])
    expect(states).toEqual(['active', 'future', 'future', 'future', 'future', 'future', 'future'])
    const style = nodes(view.tree).find((node) => node.type === 'style')
    expect(style?.props.children).toContain('.dsh-openspec-lifeline')
    view.destroy()
  })

  it('marks Explore done and Propose active when Propose starts directly', async () => {
    vi.useFakeTimers()
    const { client } = await importClient()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => snapshot({ mode: 'plan' })),
    )
    const view = mount(client.OpenSpecLifeLine, { sessionId: 's1', t } as never)
    view.render()
    await vi.advanceTimersByTimeAsync(0)
    view.render()
    expect(textOf(view.tree)).toContain('life.proposeStatus')
    const states = nodes(view.tree)
      .filter((node) => typeof node.props['data-state'] === 'string')
      .map((node) => node.props['data-state'])
    expect(states).toEqual(['done', 'active', 'future', 'future', 'future', 'future', 'future'])
    view.destroy()
  })

  it('renders review states and contextual cancel, findings, draft and retry actions', async () => {
    vi.useFakeTimers()
    const { client, panel } = await importClient()
    const calls: Array<{ url: string; method: string; body?: string }> = []
    const drafts: string[] = []
    const opened: string[] = []
    let current = snapshot({
      change: {
        ...CHANGE_ROW,
        review: { ...PENDING_REVIEW, overlay: 'reviewing', effective: 'reviewing' },
      },
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({
          url: String(url),
          method: init?.method ?? 'GET',
          ...(typeof init?.body === 'string' ? { body: init.body } : {}),
        })
        if (init?.method === 'POST') return jsonResponse({ ok: true, overlay: 'reviewing' })
        return current
      }),
    )
    const handoff = {
      draft: (_sessionId: string, text: string) => drafts.push(text),
      open: (address: string) => opened.push(address),
    }
    const view = mount(client.OpenSpecLifeLine, {
      sessionId: 's1',
      t,
      handoff,
    } as never)
    view.render()
    await vi.advanceTimersByTimeAsync(0)
    view.render()
    expect(textOf(view.tree)).toContain('life.reviewingStatus')
    click(button(view.tree, 'review.cancel'))
    await vi.advanceTimersByTimeAsync(0)
    expect(
      calls.some((call) => call.method === 'POST' && call.body?.includes('cancel-review')),
    ).toBe(true)

    current = snapshot({
      change: {
        ...CHANGE_ROW,
        review: {
          ...PENDING_REVIEW,
          canonical: { state: 'findings', reason: 'findings', findings: 'Missing rollback' },
          effective: 'findings',
        },
      },
    })
    view.render()
    await vi.advanceTimersByTimeAsync(2500)
    view.render()
    expect(textOf(view.tree)).toContain('life.findingsStatus')
    click(button(view.tree, 'review.repair'))
    expect(drafts[0]).toBe(panel.repairDraft('repair-findings', 'add-auth'))
    click(button(view.tree, 'life.viewFindings'))
    expect(opened[0]).toBe(panel.changeAddress('add-auth'))

    current = snapshot({
      change: {
        ...CHANGE_ROW,
        review: { ...PENDING_REVIEW, overlay: 'unavailable', effective: 'unavailable' },
      },
    })
    view.render()
    await vi.advanceTimersByTimeAsync(2500)
    view.render()
    expect(textOf(view.tree)).toContain('life.unavailableStatus')
    click(button(view.tree, 'review.draft'))
    await vi.advanceTimersByTimeAsync(0)
    expect(
      calls.some((call) => call.method === 'POST' && call.body?.includes('discuss-draft')),
    ).toBe(true)
    click(button(view.tree, 'review.retry'))
    await vi.advanceTimersByTimeAsync(0)
    expect(
      calls.some((call) => call.method === 'POST' && call.body?.includes('retry-review')),
    ).toBe(true)

    current = snapshot({
      change: {
        ...CHANGE_ROW,
        review: { ...PENDING_REVIEW, overlay: 'cancelled', effective: 'cancelled' },
      },
    })
    view.render()
    await vi.advanceTimersByTimeAsync(2500)
    view.render()
    expect(textOf(view.tree)).toContain('life.cancelledStatus')
    expect(button(view.tree, 'life.restart')).toBeDefined()
    view.destroy()
  })

  it('shows Apply progress after PASS and opens plan or tasks', async () => {
    vi.useFakeTimers()
    const { client, panel } = await importClient()
    const opened: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        snapshot({
          change: {
            ...CHANGE_ROW,
            completedTasks: 4,
            totalTasks: 12,
            review: PASS_REVIEW,
          },
        }),
      ),
    )
    const view = mount(client.OpenSpecLifeLine, {
      sessionId: 's1',
      t,
      handoff: { draft: () => {}, open: (address: string) => opened.push(address) },
    } as never)
    view.render()
    await vi.advanceTimersByTimeAsync(0)
    view.render()
    const text = textOf(view.tree)
    expect(text).toContain('life.applyingStatus')
    expect(text).toContain('4 / 12')
    expect(button(view.tree, 'life.openPlan')).toBeDefined()
    expect(button(view.tree, 'life.openTasks')).toBeDefined()
    click(button(view.tree, 'life.openPlan'))
    click(button(view.tree, 'life.openTasks'))
    expect(opened).toEqual([
      panel.changeAddress('add-auth'),
      panel.changeAddress('add-auth', 'tasks'),
    ])
    view.destroy()
  })

  it('shows readiness after PASS before any task is done and progress once implementation starts', async () => {
    vi.useFakeTimers()
    const { client, panel } = await importClient()
    const opened: string[] = []
    let current = snapshot({
      change: { ...CHANGE_ROW, completedTasks: 0, totalTasks: 12, review: PASS_REVIEW },
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => current),
    )
    const view = mount(client.OpenSpecLifeLine, {
      sessionId: 's1',
      t,
      handoff: { draft: () => {}, open: (address: string) => opened.push(address) },
    } as never)
    view.render()
    await vi.advanceTimersByTimeAsync(0)
    view.render()
    expect(textOf(view.tree)).toContain('life.readyStatus')
    expect(textOf(view.tree)).not.toContain('life.applyingStatus')
    expect(
      nodes(view.tree)
        .filter((node) => typeof node.props['data-state'] === 'string')
        .map((node) => node.props['data-state']),
    ).toEqual(['done', 'done', 'done', 'active', 'future', 'future', 'future'])
    expect(button(view.tree, 'life.openTasks')).toBeUndefined()
    click(button(view.tree, 'life.openPlan'))
    expect(opened).toEqual([panel.changeAddress('add-auth')])

    current = snapshot({
      change: { ...CHANGE_ROW, completedTasks: 1, totalTasks: 12, review: PASS_REVIEW },
    })
    await vi.advanceTimersByTimeAsync(2500)
    view.render()
    expect(textOf(view.tree)).toContain('life.applyingStatus')
    expect(textOf(view.tree)).toContain('1 / 12')
    expect(textOf(view.tree)).not.toContain('life.readyStatus')
    view.destroy()
  })

  it('starts the review workflow from retry when the composer is free', async () => {
    vi.useFakeTimers()
    const { client } = await importClient()
    const current = snapshot({
      change: {
        ...CHANGE_ROW,
        review: { ...PENDING_REVIEW, overlay: 'unavailable', effective: 'unavailable' },
      },
    })
    const calls: Array<{ url: string; method: string; body?: string }> = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({
          url: String(url),
          method: init?.method ?? 'GET',
          ...(typeof init?.body === 'string' ? { body: init.body } : {}),
        })
        if (init?.method === 'POST') return jsonResponse({ ok: true, overlay: 'reviewing' })
        return current
      }),
    )
    const composer = {
      draft: '',
      draftRev: 1,
      phase: 'plain',
      attachmentIds: [] as unknown[],
      occurrences: [] as unknown[],
    }
    const writes: string[] = []
    const submits: string[] = []
    const facade = {
      setDraft(text: string) {
        composer.draft = text
        composer.draftRev += 1
        writes.push(text)
      },
      state: { getSnapshot: () => ({ ...composer }) },
      actions: {
        setDraft(text: string) {
          facade.setDraft(text)
        },
        submit() {
          submits.push(composer.draft)
        },
        captureInsertion: () => ({ draftRev: composer.draftRev }),
      },
    }
    const handoff = client.createHandoff(
      { scope: (id: string) => (id === 's1' ? { remote: {} } : undefined) },
      { input: { for: () => facade } },
      { openResource: () => {} },
    )
    const view = mount(client.OpenSpecLifeLine, { sessionId: 's1', t, handoff } as never)
    view.render()
    await vi.advanceTimersByTimeAsync(0)
    view.render()
    click(button(view.tree, 'review.retry'))
    await vi.advanceTimersByTimeAsync(0)
    expect(
      calls.some((call) => call.method === 'POST' && call.body?.includes('retry-review')),
    ).toBe(true)
    expect(writes).toHaveLength(1)
    expect(writes[0]).toContain('add-auth')
    expect(writes[0]).toContain('independent spec review')
    expect(submits).toEqual([writes[0]])
    view.destroy()
  })

  it('keeps a draft typed while the retry request is pending and fills the review prompt without submitting', async () => {
    vi.useFakeTimers()
    const { client } = await importClient()
    const current = snapshot({
      change: {
        ...CHANGE_ROW,
        review: { ...PENDING_REVIEW, overlay: 'unavailable', effective: 'unavailable' },
      },
    })
    let resolvePost: ((response: Response) => void) | undefined
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init?: RequestInit) => {
        if (init?.method === 'POST') {
          return new Promise<Response>((resolve) => {
            resolvePost = resolve
          })
        }
        return Promise.resolve(current)
      }),
    )
    const composer = {
      draft: '',
      draftRev: 1,
      phase: 'plain',
      attachmentIds: [] as unknown[],
      occurrences: [] as unknown[],
    }
    const writes: string[] = []
    const submits: string[] = []
    const facade = {
      setDraft(text: string) {
        composer.draft = text
        composer.draftRev += 1
        writes.push(text)
      },
      state: { getSnapshot: () => ({ ...composer }) },
      actions: {
        setDraft(text: string) {
          facade.setDraft(text)
        },
        submit() {
          submits.push(composer.draft)
        },
        captureInsertion: () => ({ draftRev: composer.draftRev }),
      },
    }
    const handoff = client.createHandoff(
      { scope: (id: string) => (id === 's1' ? { remote: {} } : undefined) },
      { input: { for: () => facade } },
      { openResource: () => {} },
    )
    const view = mount(client.OpenSpecLifeLine, { sessionId: 's1', t, handoff } as never)
    view.render()
    await vi.advanceTimersByTimeAsync(0)
    view.render()
    click(button(view.tree, 'review.retry'))
    await vi.advanceTimersByTimeAsync(0)
    expect(resolvePost).toBeDefined()
    composer.draft = 'my own notes'
    composer.draftRev += 1
    resolvePost?.(jsonResponse({ ok: true, overlay: 'reviewing' }))
    await vi.advanceTimersByTimeAsync(0)
    expect(submits).toEqual([])
    expect(writes).toHaveLength(1)
    expect(writes[0]).toContain('my own notes')
    expect(writes[0]).toContain('independent spec review')
    expect(writes[0]).not.toBe('my own notes')
    view.destroy()
  })

  it('drops the previous session snapshot as soon as the session changes', async () => {
    vi.useFakeTimers()
    const { client } = await importClient()
    const responses: Array<{ session: string; resolve: (value: Response) => void }> = []
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (url: string) =>
          new Promise<Response>((resolve) => {
            responses.push({
              session: String(url).includes('session=two') ? 'two' : 'one',
              resolve,
            })
          }),
      ),
    )
    const view = mount(client.OpenSpecLifeLine, { sessionId: 'one', t } as never)
    view.render()
    responses
      .find((entry) => entry.session === 'one')
      ?.resolve(
        snapshot({
          change: { ...CHANGE_ROW, completedTasks: 4, totalTasks: 12, review: PASS_REVIEW },
        }),
      )
    await vi.advanceTimersByTimeAsync(0)
    view.render()
    expect(textOf(view.tree)).toContain('life.applyingStatus')

    view.render({ sessionId: 'two', t } as never)
    expect(view.tree).toBeNull()
    responses.find((entry) => entry.session === 'two')?.resolve(snapshot({ mode: 'explore' }))
    await vi.advanceTimersByTimeAsync(0)
    view.render()
    expect(textOf(view.tree)).toContain('life.exploreStatus')
    expect(textOf(view.tree)).not.toContain('life.applyingStatus')
    view.destroy()
  })

  it('does not start a review or fetch after an unmounted retry POST resolves', async () => {
    vi.useFakeTimers()
    const { client } = await importClient()
    const current = snapshot({
      change: {
        ...CHANGE_ROW,
        review: { ...PENDING_REVIEW, overlay: 'unavailable', effective: 'unavailable' },
      },
    })
    let resolvePost: ((response: Response) => void) | undefined
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        return new Promise<Response>((resolve) => {
          resolvePost = resolve
        })
      }
      return Promise.resolve(current)
    })
    vi.stubGlobal('fetch', fetchMock)
    const startReview = vi.fn()
    const view = mount(client.OpenSpecLifeLine, {
      sessionId: 's1',
      t,
      handoff: { draft: () => {}, open: () => {}, startReview },
    } as never)
    view.render()
    await vi.advanceTimersByTimeAsync(0)
    view.render()
    click(button(view.tree, 'review.retry'))
    await vi.advanceTimersByTimeAsync(0)
    expect(resolvePost).toBeDefined()
    const callsAfterClick = fetchMock.mock.calls.length
    view.destroy()
    resolvePost?.(jsonResponse({ ok: true, overlay: 'reviewing' }))
    await vi.advanceTimersByTimeAsync(0)
    expect(startReview).not.toHaveBeenCalled()
    expect(fetchMock.mock.calls.length).toBe(callsAfterClick)
  })

  it('does not let a retry started in a replaced session update it when the POST returns', async () => {
    vi.useFakeTimers()
    const { client } = await importClient()
    const unavailable = snapshot({
      change: {
        ...CHANGE_ROW,
        review: { ...PENDING_REVIEW, overlay: 'unavailable', effective: 'unavailable' },
      },
    })
    let resolvePost: ((response: Response) => void) | undefined
    let aGets = 0
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        return new Promise<Response>((resolve) => {
          resolvePost = resolve
        })
      }
      if (String(url).includes('session=B')) return Promise.resolve(snapshot({ mode: 'explore' }))
      aGets += 1
      return Promise.resolve(unavailable)
    })
    vi.stubGlobal('fetch', fetchMock)
    const startReview = vi.fn()
    const handoff = { draft: () => {}, open: () => {}, startReview }
    const view = mount(client.OpenSpecLifeLine, { sessionId: 'A', t, handoff } as never)
    view.render()
    await vi.advanceTimersByTimeAsync(0)
    view.render()
    click(button(view.tree, 'review.retry'))
    await vi.advanceTimersByTimeAsync(0)
    expect(resolvePost).toBeDefined()

    view.render({ sessionId: 'B', t, handoff } as never)
    view.render()
    await vi.advanceTimersByTimeAsync(0)
    view.render()
    expect(textOf(view.tree)).toContain('life.exploreStatus')
    view.render({ sessionId: 'A', t, handoff } as never)
    view.render()
    await vi.advanceTimersByTimeAsync(0)
    view.render()
    expect(textOf(view.tree)).toContain('life.unavailableStatus')
    expect(aGets).toBe(2)
    const callsBeforePost = fetchMock.mock.calls.length
    resolvePost?.(jsonResponse({ ok: true, overlay: 'reviewing' }))
    await vi.advanceTimersByTimeAsync(0)
    view.render()
    expect(startReview).not.toHaveBeenCalled()
    expect(fetchMock.mock.calls.length).toBe(callsBeforePost)
    expect(aGets).toBe(2)
    expect(textOf(view.tree)).toContain('life.unavailableStatus')
    view.destroy()
  })

  it('notifies panel views when canonical review state changes between polls', async () => {
    vi.useFakeTimers()
    const { client, panel } = await importClient()
    let current = snapshot({
      change: { ...CHANGE_ROW, completedTasks: 4, totalTasks: 12, review: PENDING_REVIEW },
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => current),
    )
    const notices: unknown[] = []
    const dispose = panel.onBindingNotice((notice) => notices.push(notice))
    const view = mount(client.OpenSpecLifeLine, { sessionId: 's1', t } as never)
    view.render()
    await vi.advanceTimersByTimeAsync(0)
    view.render()
    const invalidated = (): unknown[] =>
      notices.filter((notice) => (notice as { kind?: string }).kind === 'invalidated')
    expect(invalidated()).toEqual([])

    current = snapshot({
      change: { ...CHANGE_ROW, completedTasks: 4, totalTasks: 12, review: PASS_REVIEW },
    })
    await vi.advanceTimersByTimeAsync(2500)
    view.render()
    expect(invalidated()).toEqual([{ kind: 'invalidated', sessionId: 's1', workspace: 'w' }])
    dispose()
    view.destroy()
  })

  it('discards an older poll response that arrives after a cancel refresh', async () => {
    vi.useFakeTimers()
    const { client } = await importClient()
    const gets: Array<(response: Response) => void> = []
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init?: RequestInit) => {
        if (init?.method === 'POST') {
          return Promise.resolve(jsonResponse({ ok: true, overlay: 'cancelled' }))
        }
        return new Promise<Response>((resolve) => gets.push(resolve))
      }),
    )
    const view = mount(client.OpenSpecLifeLine, { sessionId: 's1', t } as never)
    view.render()
    await vi.advanceTimersByTimeAsync(0)
    expect(gets).toHaveLength(1)
    gets[0]?.(
      snapshot({
        change: {
          ...CHANGE_ROW,
          review: { ...PENDING_REVIEW, overlay: 'reviewing', effective: 'reviewing' },
        },
      }),
    )
    await vi.advanceTimersByTimeAsync(0)
    view.render()
    expect(textOf(view.tree)).toContain('life.reviewingStatus')

    await vi.advanceTimersByTimeAsync(2500)
    expect(gets).toHaveLength(2)
    click(button(view.tree, 'review.cancel'))
    await vi.advanceTimersByTimeAsync(0)
    expect(gets).toHaveLength(3)
    gets[2]?.(
      snapshot({
        change: {
          ...CHANGE_ROW,
          review: { ...PENDING_REVIEW, overlay: 'cancelled', effective: 'cancelled' },
        },
      }),
    )
    await vi.advanceTimersByTimeAsync(0)
    view.render()
    expect(textOf(view.tree)).toContain('life.cancelledStatus')

    gets[1]?.(
      snapshot({
        change: {
          ...CHANGE_ROW,
          review: { ...PENDING_REVIEW, overlay: 'reviewing', effective: 'reviewing' },
        },
      }),
    )
    await vi.advanceTimersByTimeAsync(0)
    view.render()
    expect(textOf(view.tree)).toContain('life.cancelledStatus')
    expect(textOf(view.tree)).not.toContain('life.reviewingStatus')
    view.destroy()
  })

  it('keeps Verify active until tasks and integration PASS are complete, then Complete and Archive', async () => {
    vi.useFakeTimers()
    const { client, panel } = await importClient()
    const opened: string[] = []
    let current = snapshot({
      change: {
        ...CHANGE_ROW,
        completedTasks: 12,
        totalTasks: 12,
        review: PASS_REVIEW,
      },
      integration: { state: 'pending', reason: 'integration review missing' },
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => current),
    )
    const view = mount(client.OpenSpecLifeLine, {
      sessionId: 's1',
      t,
      handoff: { draft: () => {}, open: (address: string) => opened.push(address) },
    } as never)
    view.render()
    await vi.advanceTimersByTimeAsync(0)
    view.render()
    expect(textOf(view.tree)).toContain('life.verifyingStatus')
    let states = nodes(view.tree)
      .filter((node) => typeof node.props['data-state'] === 'string')
      .map((node) => node.props['data-state'])
    expect(states).toEqual(['done', 'done', 'done', 'done', 'active', 'future', 'future'])

    current = snapshot({
      change: {
        ...CHANGE_ROW,
        completedTasks: 12,
        totalTasks: 12,
        review: PASS_REVIEW,
      },
      integration: { state: 'pass', reason: 'current independent review PASS' },
    })
    view.render()
    await vi.advanceTimersByTimeAsync(2500)
    view.render()
    expect(textOf(view.tree)).toContain('life.completeStatus')
    states = nodes(view.tree)
      .filter((node) => typeof node.props['data-state'] === 'string')
      .map((node) => node.props['data-state'])
    expect(states).toEqual(['done', 'done', 'done', 'done', 'done', 'active', 'future'])

    current = snapshot({ archived: true, archivedChange: '2026-01-01-add-auth' })
    view.render()
    await vi.advanceTimersByTimeAsync(2500)
    view.render()
    expect(textOf(view.tree)).toContain('life.archivedStatus')
    states = nodes(view.tree)
      .filter((node) => typeof node.props['data-state'] === 'string')
      .map((node) => node.props['data-state'])
    expect(states).toEqual(['done', 'done', 'done', 'done', 'done', 'done', 'done'])
    click(button(view.tree, 'life.openPlan'))
    expect(opened).toEqual([panel.archivedChangeAddress('2026-01-01-add-auth')])
    view.destroy()
  })

  it('returns to Verify when checked code changes while checkboxes stay checked', async () => {
    vi.useFakeTimers()
    const { client } = await importClient()
    vi.useFakeTimers()
    let phase = 0
    const done = snapshot({
      change: {
        ...CHANGE_ROW,
        completedTasks: 12,
        totalTasks: 12,
        review: PASS_REVIEW,
      },
      integration: { state: 'pass', reason: 'current' },
    })
    const stale = snapshot({
      change: {
        ...CHANGE_ROW,
        completedTasks: 12,
        totalTasks: 12,
        review: PASS_REVIEW,
      },
      integration: { state: 'stale', reason: 'implementation inputs changed' },
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        phase += 1
        return phase <= 1 ? done : stale
      }),
    )
    const view = mount(client.OpenSpecLifeLine, { sessionId: 's1', t } as never)
    view.render()
    await vi.advanceTimersByTimeAsync(0)
    view.render()
    expect(textOf(view.tree)).toContain('life.completeStatus')
    await vi.advanceTimersByTimeAsync(2500)
    view.render()
    expect(textOf(view.tree)).toContain('life.verifyingStatus')
    expect(textOf(view.tree)).not.toContain('life.completeStatus')
    view.destroy()
  })

  it('keeps session overlays and their actions visible when the plan becomes incomplete', async () => {
    vi.useFakeTimers()
    const { client } = await importClient()
    const withOverlay = (overlay: string): Response =>
      snapshot({
        change: {
          ...CHANGE_ROW,
          review: {
            canonical: { state: 'incomplete', reason: 'required artifact missing' },
            overlay,
            effective: overlay,
          },
        },
      })
    let current = withOverlay('reviewing')
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => current),
    )
    const view = mount(client.OpenSpecLifeLine, { sessionId: 's1', t } as never)
    view.render()
    await vi.advanceTimersByTimeAsync(0)
    view.render()
    expect(textOf(view.tree)).toContain('life.reviewingStatus')
    expect(button(view.tree, 'review.cancel')).toBeDefined()

    current = withOverlay('unavailable')
    await vi.advanceTimersByTimeAsync(2500)
    view.render()
    expect(textOf(view.tree)).toContain('life.unavailableStatus')
    expect(button(view.tree, 'review.draft')).toBeDefined()
    expect(button(view.tree, 'review.retry')).toBeDefined()

    current = withOverlay('draft')
    await vi.advanceTimersByTimeAsync(2500)
    view.render()
    expect(textOf(view.tree)).toContain('life.draftStatus')
    expect(button(view.tree, 'review.retry')).toBeDefined()

    current = withOverlay('cancelled')
    await vi.advanceTimersByTimeAsync(2500)
    view.render()
    expect(textOf(view.tree)).toContain('life.cancelledStatus')
    expect(button(view.tree, 'life.restart')).toBeDefined()
    expect(textOf(view.tree)).not.toContain('life.proposeStatus')
    view.destroy()
  })

  it('isolates two sessions and releases polling on unmount', async () => {
    vi.useFakeTimers()
    const { client } = await importClient()
    vi.useFakeTimers()
    const seen: string[] = []
    const fetchMock = vi.fn(async (url: string) => {
      const text = String(url)
      seen.push(text)
      if (text.includes('session=one')) return snapshot({ mode: 'explore' })
      return snapshot({
        change: {
          ...CHANGE_ROW,
          completedTasks: 4,
          totalTasks: 12,
          review: PASS_REVIEW,
        },
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    const one = mount(client.OpenSpecLifeLine, { sessionId: 'one', t } as never)
    const two = mount(client.OpenSpecLifeLine, { sessionId: 'two', t } as never)
    one.render()
    two.render()
    await vi.advanceTimersByTimeAsync(0)
    one.render()
    two.render()
    expect(textOf(one.tree)).toContain('life.exploreStatus')
    expect(textOf(one.tree)).not.toContain('life.applyingStatus')
    expect(textOf(two.tree)).toContain('life.applyingStatus')
    expect(textOf(two.tree)).not.toContain('life.exploreStatus')
    expect(seen.some((url) => url.includes('session=one'))).toBe(true)
    expect(seen.some((url) => url.includes('session=two'))).toBe(true)
    one.destroy()
    two.destroy()
    const count = fetchMock.mock.calls.length
    await vi.advanceTimersByTimeAsync(10000)
    expect(fetchMock.mock.calls.length).toBe(count)
  })

  it('marks the seven official milestones from the delivery record chain', async () => {
    let view = await renderMilestone(milestoneSnapshot({ plan: 'open' }))
    expect(lifeMarksOf(view.tree)).toEqual([
      'done',
      'done',
      'active',
      'future',
      'future',
      'future',
      'future',
    ])
    let text = textOf(view.tree)
    expect(text).toContain('life.reviewStatus')
    expect(text).toContain('life.badge.awaitingPlanMerge')
    expect(button(view.tree, 'life.openPlan')).toBeDefined()
    view.destroy()

    view = await renderMilestone(milestoneSnapshot({ plan: 'merged' }))
    expect(lifeMarksOf(view.tree)).toEqual([
      'done',
      'done',
      'done',
      'active',
      'future',
      'future',
      'future',
    ])
    text = textOf(view.tree)
    expect(text).toContain('life.readyStatus')
    expect(text).toContain('life.badge.ready')
    view.destroy()

    view = await renderMilestone(milestoneSnapshot({ plan: 'merged', completed: 4 }))
    expect(lifeMarksOf(view.tree)).toEqual([
      'done',
      'done',
      'done',
      'active',
      'future',
      'future',
      'future',
    ])
    text = textOf(view.tree)
    expect(text).toContain('life.applyingStatus')
    expect(text).toContain('4 / 12')
    view.destroy()

    view = await renderMilestone(
      milestoneSnapshot({ plan: 'merged', impl: 'open', completed: 4, integration: 'pass' }),
    )
    expect(lifeMarksOf(view.tree)).toEqual([
      'done',
      'done',
      'done',
      'done',
      'active',
      'future',
      'future',
    ])
    text = textOf(view.tree)
    expect(text).toContain('life.verifyStatus')
    expect(text).toContain('life.badge.awaitingImplementationMerge')
    expect(button(view.tree, 'life.openTasks')).toBeDefined()
    view.destroy()

    view = await renderMilestone(
      milestoneSnapshot({ plan: 'merged', impl: 'merged', completed: 4, integration: 'pass' }),
    )
    expect(lifeMarksOf(view.tree)).toEqual([
      'done',
      'done',
      'done',
      'done',
      'done',
      'active',
      'future',
    ])
    text = textOf(view.tree)
    expect(text).toContain('life.completeTasksStatus')
    expect(text).toContain('4 / 12')
    view.destroy()

    view = await renderMilestone(
      milestoneSnapshot({ plan: 'merged', impl: 'merged', completed: 12, integration: 'pass' }),
    )
    expect(lifeMarksOf(view.tree)).toEqual([
      'done',
      'done',
      'done',
      'done',
      'done',
      'done',
      'active',
    ])
    text = textOf(view.tree)
    expect(text).toContain('life.archivePendingStatus')
    expect(text).toContain('life.badge.archivePending')
    view.destroy()
  })

  it('separates archive, sync, release pending and Done-Done outcomes', async () => {
    let view = await renderMilestone(
      milestoneSnapshot({
        plan: 'merged',
        impl: 'merged',
        completed: 12,
        archived: true,
        change: true,
      }),
    )
    expect(lifeMarksOf(view.tree)).toEqual(['done', 'done', 'done', 'done', 'done', 'done', 'warn'])
    let text = textOf(view.tree)
    expect(text).toContain('life.syncPendingStatus')
    expect(text).toContain('life.badge.syncPending')
    expect(text).not.toContain('life.doneDone')
    view.destroy()

    view = await renderMilestone(
      milestoneSnapshot({
        plan: 'merged',
        impl: 'merged',
        completed: 12,
        archived: true,
        change: true,
        sync: true,
      }),
    )
    expect(lifeMarksOf(view.tree)).toEqual(['done', 'done', 'done', 'done', 'done', 'done', 'done'])
    text = textOf(view.tree)
    expect(text).toContain('life.releasePendingStatus')
    expect(text).toContain('life.releasePending')
    expect(text).not.toContain('life.doneDone')
    view.destroy()

    view = await renderMilestone(
      milestoneSnapshot({
        plan: 'merged',
        impl: 'merged',
        completed: 12,
        archived: true,
        change: true,
        sync: true,
        release: true,
      }),
    )
    text = textOf(view.tree)
    expect(text).toContain('life.doneDoneStatus')
    expect(text).toContain('life.doneDone')
    view.destroy()

    view = await renderMilestone(
      milestoneSnapshot({
        plan: 'merged',
        impl: 'merged',
        completed: 12,
        archived: true,
        change: true,
        sync: true,
        release: true,
        integration: 'stale',
      }),
    )
    expect(lifeMarksOf(view.tree)).toEqual(['done', 'done', 'done', 'done', 'done', 'done', 'done'])
    text = textOf(view.tree)
    expect(text).toContain('life.doneDoneStatus')
    expect(text).toContain('life.integrationStaleMergedStatus')
    view.destroy()
  })

  it('shows neutral Done-Done copy for a historical two-PR archived record', async () => {
    const copy = (key: string): string =>
      key === 'life.doneDoneStatus'
        ? 'Done-Done: implementation is merged, release is confirmed, specs synced and the change archived.'
        : key
    const historicalRecord = {
      schema: 1,
      planPr: {
        url: 'https://github.com/o/r/pull/1',
        state: 'merged',
        mergeCommit: MERGED_SHA,
      },
      implementationPr: {
        url: 'https://github.com/o/r/pull/2',
        state: 'merged',
        mergeCommit: 'abcdef0123456789abcdef0123456789abcdef02',
      },
      release: { state: 'released', version: 'v1.0.0' },
      sync: true,
    }
    const view = await renderMilestone(
      milestoneSnapshot({
        completed: 12,
        total: 12,
        archived: true,
        change: true,
        delivery: { mode: 'record', record: historicalRecord, planMerge: 'current' },
      }),
      copy,
    )
    const text = textOf(view.tree)
    expect(lifeMarksOf(view.tree)).toEqual(['done', 'done', 'done', 'done', 'done', 'done', 'done'])
    expect(text).toContain('life.doneDone')
    expect(text).toContain(
      'Done-Done: implementation is merged, release is confirmed, specs synced and the change archived.',
    )
    expect(text).not.toMatch(/\b(?:two|three|2|3)\s+PRs?\b/iu)
    expect(text).not.toContain('third PR')
    expect(text).not.toContain('both PRs')
    expect(historicalRecord).not.toHaveProperty('archivePr')
    view.destroy()
  })

  it('names the archive command and third PR as the remaining step', async () => {
    const copy = (key: string): string =>
      key === 'life.archivePendingStatus'
        ? 'Ready to finish: run /openspec-archive-change <name>; the third PR syncs specs, closes evidenced tasks and archives the change.'
        : key
    const view = await renderMilestone(
      milestoneSnapshot({
        plan: 'merged',
        impl: 'merged',
        completed: 12,
        integration: 'pass',
      }),
      copy,
    )
    const text = textOf(view.tree)
    expect(text).toContain(
      'Ready to finish: run /openspec-archive-change <name>; the third PR syncs specs, closes evidenced tasks and archives the change.',
    )
    expect(text).toContain('/openspec-archive-change <name>')
    expect(text).toContain('third PR')
    expect(text).not.toContain('Archive is available')
    expect(text).not.toContain('panel Archive')
    view.destroy()
  })

  it('uses archived task and review facts for milestones, warnings and invalid records', async () => {
    let view = await renderMilestone(
      milestoneSnapshot({
        plan: 'merged',
        impl: 'merged',
        completed: 1,
        total: 2,
        archived: true,
        change: true,
        sync: true,
        release: true,
      }),
    )
    expect(lifeMarksOf(view.tree)).toEqual([
      'done',
      'done',
      'done',
      'done',
      'done',
      'active',
      'future',
    ])
    let text = textOf(view.tree)
    expect(text).toContain('life.completeTasksStatus')
    expect(text).toContain('1 / 2')
    expect(text).not.toContain('life.doneDone')
    view.destroy()

    const findingsReview = {
      ...PASS_REVIEW,
      canonical: {
        state: 'findings',
        reason: 'blocking review findings remain',
        findings: 'Missing rollback path',
      },
      effective: 'findings',
    }
    view = await renderMilestone(
      milestoneSnapshot({
        plan: 'merged',
        impl: 'merged',
        completed: 2,
        total: 2,
        archived: true,
        change: true,
        sync: true,
        release: true,
        review: findingsReview,
        integration: 'stale',
      }),
    )
    expect(lifeMarksOf(view.tree)).toEqual(['done', 'done', 'done', 'done', 'done', 'done', 'done'])
    text = textOf(view.tree)
    expect(text).toContain('life.doneDoneStatus')
    expect(text).toContain('life.doneDone')
    expect(text).toContain('life.findingsStatus')
    expect(text).toContain('life.integrationStaleMergedStatus')
    view.destroy()

    const invalidError =
      'openspec/changes/archive/2026-12-30-add-auth/reviews/delivery.json: schema must be 1'
    view = await renderMilestone(
      milestoneSnapshot({
        completed: 2,
        total: 2,
        archived: true,
        change: true,
        integration: 'stale',
        delivery: { mode: 'invalid', error: invalidError },
      }),
    )
    expect(lifeMarksOf(view.tree)).toEqual([
      'done',
      'warn',
      'future',
      'future',
      'future',
      'future',
      'future',
    ])
    text = textOf(view.tree)
    expect(text).toContain('life.recordInvalidStatus')
    expect(text).toContain(invalidError)
    expect(text).toContain('life.integrationStaleMergedStatus')
    expect(text).toContain('2 / 2')
    expect(text).not.toContain('life.doneDone')
    view.destroy()
  })

  it('keeps confirmed PR milestones done when later spec or integration evidence warns', async () => {
    const staleReview = {
      ...PASS_REVIEW,
      canonical: { state: 'stale', reason: 'plan changed after PASS' },
      effective: 'stale',
    }
    let view = await renderMilestone(milestoneSnapshot({ plan: 'open', review: staleReview }))
    expect(lifeMarksOf(view.tree)).toEqual([
      'done',
      'done',
      'warn',
      'future',
      'future',
      'future',
      'future',
    ])
    let text = textOf(view.tree)
    expect(text).toContain('life.staleStatus')
    expect(text).toContain('review.stale')
    expect(button(view.tree, 'review.retry')).toBeDefined()
    view.destroy()

    const findingsReview = {
      ...PASS_REVIEW,
      canonical: {
        state: 'findings',
        reason: 'blocking review findings remain',
        findings: 'Missing rollback path',
      },
      effective: 'findings',
    }
    view = await renderMilestone(milestoneSnapshot({ plan: 'open', review: findingsReview }))
    expect(lifeMarksOf(view.tree)).toEqual([
      'done',
      'done',
      'bad',
      'future',
      'future',
      'future',
      'future',
    ])
    text = textOf(view.tree)
    expect(text).toContain('life.findingsStatus')
    expect(text).toContain('review.findingsState')
    expect(button(view.tree, 'life.viewFindings')).toBeDefined()
    expect(button(view.tree, 'review.repair')).toBeDefined()
    view.destroy()

    view = await renderMilestone(milestoneSnapshot({ plan: 'merged', review: staleReview }))
    expect(lifeMarksOf(view.tree)).toEqual([
      'done',
      'done',
      'done',
      'warn',
      'future',
      'future',
      'future',
    ])
    text = textOf(view.tree)
    expect(text).toContain('life.applyReviewNeededStatus')
    expect(text).toContain('life.staleStatus')
    expect(text).toContain('review.stale')
    expect(button(view.tree, 'review.retry')).toBeDefined()
    expect(button(view.tree, 'life.openPlan')).toBeUndefined()
    view.destroy()

    view = await renderMilestone(
      milestoneSnapshot({ plan: 'merged', planMerge: 'mismatch', completed: 4 }),
    )
    expect(lifeMarksOf(view.tree)).toEqual([
      'done',
      'done',
      'done',
      'warn',
      'future',
      'future',
      'future',
    ])
    text = textOf(view.tree)
    expect(text).toContain('life.applyPlanChangedStatus')
    expect(text).toContain('life.badge.planChanged')
    view.destroy()

    view = await renderMilestone(
      milestoneSnapshot({
        plan: 'merged',
        impl: 'open',
        completed: 4,
        integration: 'stale',
      }),
    )
    expect(lifeMarksOf(view.tree)).toEqual([
      'done',
      'done',
      'done',
      'done',
      'warn',
      'future',
      'future',
    ])
    text = textOf(view.tree)
    expect(text).toContain('life.verifyStatus')
    expect(text).toContain('life.integrationStaleStatus')
    expect(text).toContain('life.badge.integrationStale')
    view.destroy()

    view = await renderMilestone(
      milestoneSnapshot({
        plan: 'merged',
        impl: 'merged',
        completed: 4,
        integration: 'stale',
      }),
    )
    expect(lifeMarksOf(view.tree)).toEqual([
      'done',
      'done',
      'done',
      'done',
      'done',
      'active',
      'future',
    ])
    text = textOf(view.tree)
    expect(text).toContain('life.completeTasksStatus')
    expect(text).toContain('life.integrationStaleMergedStatus')
    view.destroy()

    const unavailableReview = {
      ...PENDING_REVIEW,
      overlay: 'unavailable',
      effective: 'unavailable',
    }
    view = await renderMilestone(milestoneSnapshot({ plan: 'open', review: unavailableReview }))
    expect(lifeMarksOf(view.tree)).toEqual([
      'done',
      'done',
      'warn',
      'future',
      'future',
      'future',
      'future',
    ])
    text = textOf(view.tree)
    expect(text).toContain('life.unavailableStatus')
    expect(button(view.tree, 'review.draft')).toBeDefined()
    expect(button(view.tree, 'life.openPlan')).toBeUndefined()
    view.destroy()

    const draftWithPass = { ...PASS_REVIEW, overlay: 'draft', effective: 'draft' }
    view = await renderMilestone(milestoneSnapshot({ plan: 'open', review: draftWithPass }))
    expect(lifeMarksOf(view.tree)).toEqual([
      'done',
      'done',
      'active',
      'future',
      'future',
      'future',
      'future',
    ])
    expect(button(view.tree, 'review.draft')).toBeUndefined()
    expect(textOf(view.tree)).toContain('life.reviewStatus')
    view.destroy()
  })

  it('uses post-merge wording for integration warnings after the implementation PR merges', async () => {
    for (const [integration, key] of [
      ['stale', 'life.integrationStaleMergedStatus'],
      ['findings', 'life.integrationFindingsMergedStatus'],
      ['pending', 'life.integrationPendingMergedStatus'],
    ] as const) {
      const view = await renderMilestone(
        milestoneSnapshot({ plan: 'merged', impl: 'merged', completed: 12, integration }),
      )
      expect(textOf(view.tree)).toContain(key)
      view.destroy()
    }
    const openView = await renderMilestone(
      milestoneSnapshot({ plan: 'merged', impl: 'open', integration: 'findings' }),
    )
    expect(textOf(openView.tree)).toContain('life.integrationFindingsStatus')
    openView.destroy()
  })

  it('uses archived-context integration warnings while keeping invalid records dominant', async () => {
    for (const [integration, key] of [
      ['stale', 'life.integrationStaleMergedStatus'],
      ['findings', 'life.integrationFindingsMergedStatus'],
      ['pending', 'life.integrationPendingMergedStatus'],
    ] as const) {
      const view = await renderMilestone(
        milestoneSnapshot({
          completed: 2,
          total: 2,
          archived: true,
          change: true,
          integration,
          delivery: {
            mode: 'invalid',
            error: 'openspec/changes/add-auth/reviews/delivery.json: broken',
          },
        }),
      )
      const marks = lifeMarksOf(view.tree)
      const text = textOf(view.tree)
      expect(text).toContain(key)
      expect(text).toContain('life.recordInvalidStatus')
      expect(text).toContain('life.recordInvalidHint')
      expect(text).toContain('life.recordArchivedHint')
      expect(text).not.toContain('life.doneDone')
      expect(marks[0]).toBe('done')
      expect(marks.slice(2)).toEqual(['future', 'future', 'future', 'future', 'future'])
      view.destroy()
    }
  })

  it('shows invalid-record diagnostics and legacy fallback without false Done-Done', async () => {
    const invalidError = 'openspec/changes/add-auth/reviews/delivery.json: schema must be 1'
    let view = await renderMilestone(
      milestoneSnapshot({
        completed: 12,
        total: 12,
        integration: 'stale',
        delivery: { mode: 'invalid', error: invalidError },
      }),
    )
    expect(lifeMarksOf(view.tree)).toEqual([
      'done',
      'warn',
      'future',
      'future',
      'future',
      'future',
      'future',
    ])
    let text = textOf(view.tree)
    expect(text).toContain('life.recordInvalidStatus')
    expect(text).toContain(invalidError)
    expect(text).toContain('life.integrationStaleStatus')
    expect(text).toContain('life.recordInvalidHint')
    expect(text).not.toContain('life.recordArchivedHint')
    expect(text).toContain('12 / 12')
    expect(text).toContain('life.badge.invalidRecord')
    expect(text).not.toContain('life.doneDone')
    view.destroy()

    view = await renderMilestone(
      milestoneSnapshot({
        delivery: { mode: 'legacy' },
        completed: 12,
        total: 12,
        review: PASS_REVIEW,
      }),
    )
    expect(lifeMarksOf(view.tree)).toEqual([
      'done',
      'done',
      'done',
      'done',
      'active',
      'future',
      'future',
    ])
    text = textOf(view.tree)
    expect(text).toContain('life.verifyingStatus')
    expect(text).not.toContain('life.doneDone')
    expect(text).not.toContain('life.recordInvalidStatus')
    view.destroy()
  })

  it('registers through the existing conversation.input.dock slot for the session', async () => {
    const { client, panel } = await importClient()
    const injections: string[] = []
    const registrations: Array<{
      readonly name: string
      readonly id: string
      readonly order?: number
      readonly locale?: string
      readonly component: (props: Record<string, unknown>) => unknown
    }> = []
    const services: Record<string, unknown> = {
      sidebarRightTabs: { register: () => () => {} },
      sidebarRight: { openResource: () => {} },
      resources: {},
      locale: { register: () => () => {}, bind: () => t },
      slots: {
        inject: (key: string, callback: () => () => void) => {
          injections.push(key)
          return callback()
        },
        register: (
          options: { name: string; id: string; order?: number; locale?: string },
          component: never,
        ) => {
          registrations.push({
            name: options.name,
            id: options.id,
            ...(options.order === undefined ? {} : { order: options.order }),
            ...(options.locale === undefined ? {} : { locale: options.locale }),
            component: component as never,
          })
          return () => {}
        },
      },
    }
    const ctx = {
      get: (name: string) => services[name],
      effect: (callback: () => () => void) => callback(),
      inject: (_deps: readonly string[], callback: (scope: unknown) => void) => {
        callback(ctx)
        return () => {}
      },
    }
    client.apply(ctx as never)
    expect(injections).toContain('conversation.input.dock')
    const dock = registrations.find((entry) => entry.name === 'conversation.input.dock')
    expect(dock?.id).toBe(panel.OPENSPEC_ID)
    expect(dock?.order).toBe(5)
    // Todo=0, OpenSpec=5, Goal=10, Timeline=20 in the shared dock list.
    expect(dock?.order).toBeLessThan(10)
    const rendered = dock?.component({ sessionId: 's1', t }) as {
      type: unknown
      props: Record<string, unknown>
    }
    expect(rendered.type).toBe(client.OpenSpecLifeLine)
    expect(rendered.props.sessionId).toBe('s1')
  })
})

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim()
}

function integrationWorkspace(): { root: string; changeDir: string; commit: string } {
  const root = mkdtempSync(join(tmpdir(), 'dsh-openspec-integration-'))
  temporary.push(root)
  git(root, 'init', '-q')
  git(root, 'config', 'user.email', 'test@example.invalid')
  git(root, 'config', 'user.name', 'Test')
  const changeDir = join(root, 'openspec', 'changes', 'change-a')
  mkdirSync(join(changeDir, 'reviews'), { recursive: true })
  writeFileSync(join(changeDir, 'proposal.md'), '# Proposal\n')
  writeFileSync(join(changeDir, 'tasks.md'), '- [x] 1.1 One\n')
  writeFileSync(join(root, 'src.ts'), 'export const value = 1\n')
  git(root, 'add', '.')
  git(root, 'commit', '-q', '-m', 'implementation')
  const commit = git(root, 'rev-parse', 'HEAD')
  return { root, changeDir, commit }
}

function writeIntegration(
  _root: string,
  changeDir: string,
  commit: string,
  verdict: 'PASS' | 'FINDINGS' = 'PASS',
): void {
  writeFileSync(
    join(changeDir, 'reviews', 'integration-review.md'),
    [
      '# Integration Review',
      '',
      '- **Reviewer**: Codex',
      '- **Session**: integration-session',
      `- **Reviewed Commit**: ${commit}`,
      `- **Verdict**: ${verdict}`,
      ...(verdict === 'FINDINGS' ? ['- **Findings**: blocking'] : []),
      '',
    ].join('\n'),
  )
}

describe('OpenSpec integration admission', () => {
  it('accepts current committed PASS, ignores reviews and checkbox-only task changes, and stales on code edits', async () => {
    const { readIntegrationAdmission } = await import('../src/host/review-admission.ts')
    const { root, changeDir, commit } = integrationWorkspace()
    writeIntegration(root, changeDir, commit)
    git(root, 'add', '.')
    git(root, 'commit', '-q', '-m', 'integration review')
    await expect(readIntegrationAdmission(root, 'change-a')).resolves.toMatchObject({
      state: 'pass',
    })

    writeFileSync(join(changeDir, 'tasks.md'), '- [ ] 1.1 One\n')
    await expect(readIntegrationAdmission(root, 'change-a')).resolves.toMatchObject({
      state: 'pass',
    })
    writeFileSync(
      join(changeDir, 'reviews', 'integration-review.md'),
      `${String(await import('node:fs').then((fs) => fs.readFileSync(join(changeDir, 'reviews', 'integration-review.md'), 'utf8')))}\nDelivery note.\n`,
    )
    await expect(readIntegrationAdmission(root, 'change-a')).resolves.toMatchObject({
      state: 'pending',
    })
    git(root, 'add', '.')
    git(root, 'commit', '-q', '-m', 'review evidence')
    await expect(readIntegrationAdmission(root, 'change-a')).resolves.toMatchObject({
      state: 'pass',
    })
    mkdirSync(join(changeDir, 'delivery-evidence'), { recursive: true })
    writeFileSync(join(changeDir, 'delivery-evidence', 'capture.txt'), 'evidence\n')
    await expect(readIntegrationAdmission(root, 'change-a')).resolves.toMatchObject({
      state: 'pass',
    })
    git(root, 'add', '.')
    git(root, 'commit', '-q', '-m', 'delivery evidence')
    await expect(readIntegrationAdmission(root, 'change-a')).resolves.toMatchObject({
      state: 'pass',
    })
    writeFileSync(join(root, 'new-code.ts'), 'export const added = 1\n')
    await expect(readIntegrationAdmission(root, 'change-a')).resolves.toMatchObject({
      state: 'stale',
    })
    rmSync(join(root, 'new-code.ts'))
    await expect(readIntegrationAdmission(root, 'change-a')).resolves.toMatchObject({
      state: 'pass',
    })
    writeFileSync(join(root, 'src.ts'), 'export const value = 2\n')
    await expect(readIntegrationAdmission(root, 'change-a')).resolves.toMatchObject({
      state: 'stale',
    })
  })

  it('keeps missing, malformed, findings and unresolved records out of PASS', async () => {
    const { readIntegrationAdmission } = await import('../src/host/review-admission.ts')
    const { root, changeDir, commit } = integrationWorkspace()
    await expect(readIntegrationAdmission(root, 'change-a')).resolves.toMatchObject({
      state: 'pending',
    })
    writeIntegration(root, changeDir, commit, 'FINDINGS')
    git(root, 'add', '.')
    git(root, 'commit', '-q', '-m', 'findings')
    await expect(readIntegrationAdmission(root, 'change-a')).resolves.toMatchObject({
      state: 'findings',
    })
    writeFileSync(join(changeDir, 'reviews', 'integration-review.md'), 'malformed\n')
    git(root, 'add', '.')
    git(root, 'commit', '-q', '-m', 'malformed')
    await expect(readIntegrationAdmission(root, 'change-a')).resolves.toMatchObject({
      state: 'pending',
    })
    writeIntegration(root, changeDir, '0000000000000000000000000000000000000000')
    git(root, 'add', '.')
    git(root, 'commit', '-q', '-m', 'unknown commit')
    await expect(readIntegrationAdmission(root, 'change-a')).resolves.toMatchObject({
      state: 'pending',
    })
  })
})
