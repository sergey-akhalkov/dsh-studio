import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const hooks = vi.hoisted(() => ({
  effects: [] as Array<() => undefined | (() => void)>,
}))

vi.mock('react', () => ({
  useEffect(fn: () => undefined | (() => void)) {
    hooks.effects.push(fn)
  },
  useRef(initial: unknown) {
    return { current: initial }
  },
  useSyncExternalStore(_subscribe: unknown, getSnapshot: () => unknown) {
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

import { HindsightSettingsView } from '../src/client/index.tsx'
import type { HindsightUiState } from '../src/client/store.ts'
import { VALID_SETTINGS } from './settings-harness.js'

interface Element {
  readonly type: unknown
  readonly props: Record<string, unknown>
}

function isElement(value: unknown): value is Element {
  return (
    typeof value === 'object' &&
    value !== null &&
    'type' in value &&
    typeof (value as { props?: unknown }).props === 'object'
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

interface FakeFocusable {
  readonly label: string
  readonly disabled?: boolean
  readonly hidden?: boolean
  readonly attributes?: Record<string, string>
  focus(options?: { preventScroll?: boolean }): void
  getAttribute(name: string): string | null
  readonly focusCalls: Array<{ preventScroll?: boolean }>
}

interface FakeDocument {
  activeElement: unknown
  readonly body: object
  readonly documentElement: object
}

let activeDocument: FakeDocument | undefined

function active(): FakeDocument {
  if (activeDocument === undefined) throw new Error('test document is not mounted')
  return activeDocument
}

function at<T>(items: readonly T[], index: number): T {
  const item = items[index]
  if (item === undefined) throw new Error(`missing item ${index}`)
  return item
}

function fakeFocusable(
  label: string,
  options: {
    disabled?: boolean
    hidden?: boolean
    attributes?: Record<string, string>
  } = {},
): FakeFocusable {
  const focusCalls: Array<{ preventScroll?: boolean }> = []
  return {
    label,
    ...(options.disabled === undefined ? {} : { disabled: options.disabled }),
    ...(options.hidden === undefined ? {} : { hidden: options.hidden }),
    ...(options.attributes === undefined ? {} : { attributes: options.attributes }),
    focusCalls,
    focus(opts) {
      focusCalls.push(opts ?? {})
      if (activeDocument !== undefined) activeDocument.activeElement = this
    },
    getAttribute(name) {
      return options.attributes?.[name] ?? null
    },
  }
}

function fakeDialog(focusables: FakeFocusable[] = []): FakeFocusable & {
  querySelectorAll(): FakeFocusable[]
  isConnected: boolean
} {
  const base = fakeFocusable('dialog')
  return Object.assign(base, {
    querySelectorAll: () => focusables,
    isConnected: true,
  })
}

function stateWith(modal: { credential?: boolean; owner?: boolean }): HindsightUiState {
  const status: NonNullable<HindsightUiState['status']> = {
    state: 'ready' as const,
    ready: true,
    readOnly: false,
    policy: 'cluster' as const,
    settings: VALID_SETTINGS as unknown as NonNullable<HindsightUiState['status']>['settings'],
    settingsRevision: 1,
    settingsInitialized: true,
    credentials: {
      llm: { configured: true, writable: true, source: 'local' as const },
      git: { configured: true, writable: true, source: 'local' as const },
    },
  }
  return {
    status,
    statusLoading: false,
    credentials: status.credentials,
    credentialsLoading: false,
    wizardOpen: false,
    wizardMode: 'setup',
    step: 'repository',
    savedDraft: { repository: '', branch: '', scheduleMinutes: 5 },
    draft: { repository: '', branch: '', scheduleMinutes: 5 },
    draftErrors: {},
    wizardBusy: false,
    credentialDialogOpen: modal.credential === true,
    credentialValue: '',
    credentialBusy: false,
    ...(modal.owner === true
      ? {
          owner: {
            requestId: 'request-1',
            url: 'https://example.test/owner',
            expiresAt: 1,
            label: 'Owner laptop',
            action: 'hindsight.settings.update',
            targetNode: 'pc-1',
            operation: 'settings.save' as const,
            state: 'waiting' as const,
          },
        }
      : {}),
  }
}

function renderDialogs(state: HindsightUiState, actions: Record<string, unknown> = {}) {
  hooks.effects.length = 0
  const tree = expand(HindsightSettingsView({ state, actions }))
  const dialogs = findAll(tree, (element) => element.props.role === 'dialog')
  return { tree, dialogs }
}

function mountDialogs(
  dialogs: Element[],
  focusablesPerDialog: FakeFocusable[][],
): { elements: FakeFocusable[]; cleanups: Array<(() => void) | undefined> } {
  const elements = dialogs.map((_, index) => fakeDialog(focusablesPerDialog[index] ?? []))
  for (const [index, dialog] of dialogs.entries()) {
    const ref = dialog.props.ref as { current: unknown }
    ref.current = elements[index]
  }
  const cleanups = dialogs.map((_, index) => {
    const cleanup = hooks.effects[index]?.()
    return typeof cleanup === 'function' ? cleanup : undefined
  })
  return { elements, cleanups }
}

beforeEach(() => {
  activeDocument = {
    activeElement: null,
    body: {},
    documentElement: {},
  }
  ;(globalThis as { document?: unknown }).document = activeDocument
})

afterEach(() => {
  delete (globalThis as { document?: unknown }).document
  activeDocument = undefined
  hooks.effects.length = 0
  vi.restoreAllMocks()
})

describe('Hindsight settings modal accessibility behavior', () => {
  it('makes background and covered dialogs inert while the active dialog is open', () => {
    const credentialOnly = renderDialogs(stateWith({ credential: true }))
    const main = findAll(
      credentialOnly.tree,
      (element) => element.props.className === 'hs-settings-main',
    )[0]
    const layer = findAll(
      credentialOnly.tree,
      (element) => element.props.className === 'hs-dialog-layer',
    )[0]
    expect(main?.props.inert).toBe(true)
    expect(main?.props['aria-hidden']).toBe(true)
    expect(layer?.props.inert).toBeUndefined()

    const stacked = renderDialogs(stateWith({ credential: true, owner: true }))
    const mainStacked = findAll(
      stacked.tree,
      (element) => element.props.className === 'hs-settings-main',
    )[0]
    const layers = findAll(stacked.tree, (element) => element.props.className === 'hs-dialog-layer')
    expect(mainStacked?.props.inert).toBe(true)
    expect(layers).toHaveLength(2)
    expect(layers[0]?.props.inert).toBe(true)
    expect(layers[0]?.props['aria-hidden']).toBe(true)
    expect(layers[1]?.props.inert).toBeUndefined()
    expect(layers[1]?.props['aria-hidden']).toBeUndefined()
  })

  it('focuses the dialog on entry, traps Tab and Shift+Tab over enabled controls, and restores opener focus', () => {
    const opener = fakeFocusable('open credentials')
    active().activeElement = opener
    const first = fakeFocusable('Close')
    const disabled = fakeFocusable('disabled', { disabled: true })
    const hidden = fakeFocusable('hidden', { hidden: true })
    const last = fakeFocusable('Git Save')
    const { tree, dialogs } = renderDialogs(stateWith({ credential: true }), {
      closeCredentials: vi.fn(),
    })
    expect(dialogs).toHaveLength(1)
    const dialogElement = at(dialogs, 0)
    expect(dialogElement.props.tabIndex).toBe(-1)
    const { elements, cleanups } = mountDialogs(dialogs, [[first, disabled, hidden, last]])
    const dialog = at(elements, 0)
    expect(active().activeElement).toBe(dialog)

    const keyDown = dialogElement.props.onKeyDown as (event: {
      key: string
      shiftKey?: boolean
      preventDefault(): void
    }) => void
    const preventDefault = vi.fn()
    keyDown({ key: 'Tab', preventDefault })
    expect(preventDefault).toHaveBeenCalledTimes(1)
    expect(active().activeElement).toBe(first)

    keyDown({ key: 'Tab', shiftKey: true, preventDefault })
    expect(active().activeElement).toBe(last)

    keyDown({ key: 'Tab', preventDefault })
    expect(active().activeElement).toBe(first)

    // Tab in the middle of the list is left to native focus traversal.
    preventDefault.mockClear()
    keyDown({ key: 'Tab', preventDefault })
    expect(preventDefault).not.toHaveBeenCalled()

    expect(
      findAll(
        tree,
        (element) => element.props.className === 'hs-dialog-layer' && element.props.inert === true,
      ),
    ).toHaveLength(0)
    cleanups[0]?.()
    expect(active().activeElement).toBe(opener)
  })

  it('routes Escape only when the dialog allows it and restores focus across stacked dialogs', () => {
    const opener = fakeFocusable('open credentials')
    active().activeElement = opener
    const closeCredentials = vi.fn()
    const cancelOwnerApproval = vi.fn()
    const { dialogs } = renderDialogs(stateWith({ credential: true, owner: true }), {
      closeCredentials,
      cancelOwnerApproval,
    })
    expect(dialogs).toHaveLength(2)
    const credentials = at(dialogs, 0)
    const owner = at(dialogs, 1)
    const { elements, cleanups } = mountDialogs(dialogs, [[], []])
    const credentialDialog = at(elements, 0)
    const ownerDialog = at(elements, 1)
    expect(active().activeElement).toBe(ownerDialog)

    const credentialKeyDown = credentials.props.onKeyDown as (event: {
      key: string
      preventDefault(): void
    }) => void
    const ownerKeyDown = owner.props.onKeyDown as (event: {
      key: string
      preventDefault(): void
    }) => void
    credentialKeyDown({ key: 'Escape', preventDefault: vi.fn() })
    expect(closeCredentials).toHaveBeenCalledTimes(1)
    ownerKeyDown({ key: 'Escape', preventDefault: vi.fn() })
    expect(cancelOwnerApproval).toHaveBeenCalledTimes(1)

    cleanups[1]?.()
    expect(active().activeElement).toBe(credentialDialog)
    cleanups[0]?.()
    expect(active().activeElement).toBe(opener)
  })
})
