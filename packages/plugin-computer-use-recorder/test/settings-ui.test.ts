import { beforeEach, describe, expect, it, vi } from 'vitest'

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
vi.mock('../src/client/observer.ts', () => ({ apply: vi.fn() }))

import {
  apply,
  EN,
  NS,
  RecorderSettingsPage,
  type RecorderSettingsProps,
  ROW_CONFIG_KEYS,
  RU,
} from '../src/client/index.tsx'
import { apply as applyObserver } from '../src/client/observer.ts'
import {
  buildRecorderSettingsOps,
  draftFromValues,
  type RecorderSettingsOp,
  sameRecorderSettingsDraft,
  validateRecorderSettings,
} from '../src/client/settings.ts'

interface Element {
  readonly type: unknown
  readonly props: Record<string, unknown>
}

type Mutate = (ops: readonly RecorderSettingsOp[], expectedRevision?: number) => Promise<boolean>
type ReadyState = NonNullable<NonNullable<RecorderSettingsProps['form']>['state']>

beforeEach(() => {
  runtime.slots.length = 0
  runtime.refs.length = 0
  runtime.effects.length = 0
  runtime.pendingEffects.length = 0
  runtime.index = 0
  runtime.dirty = false
  runtime.effectsRan = false
  vi.mocked(applyObserver).mockClear()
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

function renderPage(props: RecorderSettingsProps): unknown {
  let tree: unknown
  for (let pass = 0; pass < 10; pass++) {
    runtime.index = 0
    runtime.pendingEffects.length = 0
    runtime.dirty = false
    tree = RecorderSettingsPage(props)
    runEffects()
    if (!runtime.dirty) {
      if (!runtime.effectsRan) return tree
      runtime.effectsRan = false
    }
  }
  throw new Error('settings page render did not settle')
}

function page(props: RecorderSettingsProps): {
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
          (element.type === 'input' || element.type === 'select') &&
          String(element.props.id ?? '').endsWith(`-${field}`),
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
          value: {},
          revision: 1,
          writable: true,
          ...state,
        },
        mutate,
      },
    } satisfies RecorderSettingsProps,
  }
}

async function settled(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve))
}

async function assertFullPage(
  labels: Readonly<Record<string, string>>,
  translate: (key: string) => string,
): Promise<void> {
  const { mutate, props } = readyProps({
    value: {
      outputSizeMode: 'fixed',
      outputWidth: 720,
      outputHeight: 576,
      maxOutputBytes: 20_000_000,
      frameRate: 24,
    },
  })
  const localized = { ...props, t: translate }
  let view = page(localized)
  for (const key of [
    'intro',
    'sizeMode',
    'sizeModeNative',
    'sizeModeFixed',
    'sizeModeHint',
    'width',
    'height',
    'widthHint',
    'heightHint',
    'weightHint',
    'frameRateHint',
    'durationHint',
    'note',
  ]) {
    expect(view.text()).toContain(labels[key] ?? key)
  }
  expect(view.text()).not.toContain('GIF')
  change(view.input('width'), '239')
  change(view.input('height'), '1001')
  change(view.input('weight'), '0.01')
  change(view.input('frameRate'), '31')
  change(view.input('duration'), '0')
  view = page(localized)
  ;(view.button(labels.save ?? 'save').props.onClick as () => void)()
  await settled()
  expect(mutate).not.toHaveBeenCalled()
  const after = page(localized)
  for (const field of ['width', 'height', 'weight', 'frameRate', 'duration']) {
    expect(after.input(field).props['aria-invalid']).toBe(true)
    expect(after.text()).toContain(labels[`error.${field}`] ?? `error.${field}`)
  }
}

describe('recorder settings model', () => {
  it('derives native defaults and changed-only mode/numeric operations', () => {
    expect(draftFromValues(undefined)).toEqual({
      sizeMode: 'native',
      width: '720',
      height: '576',
      weight: '20',
      frameRate: '24',
      duration: '',
    })
    const initial = draftFromValues({
      outputSizeMode: 'fixed',
      outputWidth: 1024,
      outputHeight: 768,
      maxOutputBytes: 12_500_000,
      frameRate: 20,
      maxDurationSeconds: 45,
    })
    expect(initial).toEqual({
      sizeMode: 'fixed',
      width: '1024',
      height: '768',
      weight: '12.5',
      frameRate: '20',
      duration: '45',
    })
    expect(
      buildRecorderSettingsOps(
        {
          sizeMode: 'fixed',
          width: '1440',
          height: '1080',
          weight: '15',
          frameRate: '10',
          duration: '60',
        },
        initial,
      ),
    ).toEqual({
      ok: true,
      ops: [
        { op: 'set', path: ['outputWidth'], value: 1440 },
        { op: 'set', path: ['outputHeight'], value: 1080 },
        { op: 'set', path: ['maxOutputBytes'], value: 15_000_000 },
        { op: 'set', path: ['frameRate'], value: 10 },
        { op: 'set', path: ['maxDurationSeconds'], value: 60 },
      ],
    })
    expect(buildRecorderSettingsOps({ ...initial, duration: '' }, initial)).toEqual({
      ok: true,
      ops: [{ op: 'unset', path: ['maxDurationSeconds'] }],
    })
    expect(
      buildRecorderSettingsOps(
        { ...initial, sizeMode: 'native', width: '240', height: '240' },
        initial,
      ),
    ).toEqual({ ok: true, ops: [{ op: 'set', path: ['outputSizeMode'], value: 'native' }] })
    expect(buildRecorderSettingsOps(initial, initial)).toEqual({ ok: true, ops: [] })
    expect(sameRecorderSettingsDraft(initial, { ...initial, weight: '12.50' })).toBe(false)
    expect(sameRecorderSettingsDraft(initial, { ...initial, duration: '60' })).toBe(false)
    expect(sameRecorderSettingsDraft(initial, { ...initial, sizeMode: 'native' })).toBe(false)
  })

  it('validates fixed resolution edges, weight, frame rate and optional duration', () => {
    expect(
      validateRecorderSettings({
        sizeMode: 'fixed',
        width: '240',
        height: '240',
        weight: '0.1',
        frameRate: '30',
        duration: '',
      }),
    ).toEqual({})
    expect(
      validateRecorderSettings({
        sizeMode: 'fixed',
        width: '1440',
        height: '576',
        weight: '20',
        frameRate: '10',
        duration: '3600',
      }),
    ).toEqual({})
    expect(
      validateRecorderSettings({
        sizeMode: 'fixed',
        width: '239',
        height: '1001',
        weight: '0.05',
        frameRate: '31',
        duration: '0',
      }),
    ).toEqual({ width: true, height: true, weight: true, frameRate: true, duration: true })
    expect(
      validateRecorderSettings({
        sizeMode: 'fixed',
        width: '720',
        height: '576',
        weight: '20',
        frameRate: '24',
        duration: '1.5',
      }),
    ).toEqual({ duration: true })
    expect(
      validateRecorderSettings({
        sizeMode: 'native',
        width: '1',
        height: '1',
        weight: '20',
        frameRate: '24',
        duration: '',
      }),
    ).toEqual({})
    expect(
      buildRecorderSettingsOps({
        sizeMode: 'fixed',
        width: '721.5',
        height: '576',
        weight: '20',
        frameRate: '24',
        duration: '',
      }),
    ).toMatchObject({ ok: false })
  })
})

describe('recorder native settings page', () => {
  it('registers the observer, translations and both plugin row configuration keys', () => {
    const registeredSlots: Array<{ name: string; key: string; locale?: string }> = []
    const locales: Array<{ namespace: string; locale: string }> = []
    const disposers: Array<() => void> = []
    const ctx = {
      get(name: string) {
        if (name === 'slots') {
          return {
            inject(_key: string, callback: () => () => void) {
              disposers.push(callback())
              return () => undefined
            },
            register(options: { name: string; key: string; locale?: string }) {
              registeredSlots.push(options)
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
        const dispose = callback()
        if (typeof dispose === 'function') disposers.push(dispose)
        return () => undefined
      },
    }
    apply(ctx)
    expect(applyObserver).toHaveBeenCalledTimes(1)
    expect(locales).toEqual([
      { namespace: NS, locale: 'en' },
      { namespace: NS, locale: 'ru' },
    ])
    expect(registeredSlots.map((entry) => entry.key)).toEqual([...ROW_CONFIG_KEYS])
    expect(
      registeredSlots.every(
        (entry) =>
          entry.name === 'plugins.row.config' &&
          entry.key.includes('dsh-studio-computer-use-recorder'),
      ),
    ).toBe(true)
    expect(EN.summary).toContain('Output size')
    expect(EN.sizeModeNative).toContain('native')
    expect(RU.width).toBe('Ширина, px')
    expect(EN.weightHint).toContain('MP4')
    expect(EN.frameRateHint).toContain('Video')
    expect(EN.note).toContain('capture.mkv')
    expect(EN.note).not.toContain('GIF')
    expect(RU.sizeMode).toContain('видео')
    expect(RU.weightHint).toContain('MP4')
    expect(RU.note).toContain('capture.mkv')
    expect(RU.note).not.toContain('GIF')
    for (const dispose of disposers) dispose()
  })

  it('renders native defaults and saves switched fixed resolution and other changed fields', async () => {
    const { mutate, props } = readyProps()
    let view = page(props)
    expect(view.input('sizeMode').props.value).toBe('native')
    expect(view.input('width').props.disabled).toBe(true)
    expect(view.input('height').props.disabled).toBe(true)
    expect(view.input('width').props.value).toBe('720')
    expect(view.input('height').props.value).toBe('576')
    expect(view.input('weight').props.value).toBe('20')
    expect(view.input('frameRate').props.value).toBe('24')
    expect(view.input('duration').props.value).toBe('')
    expect(view.button('Save').props.disabled).toBe(true)
    change(view.input('sizeMode'), 'fixed')
    view = page(props)
    expect(view.input('width').props.disabled).toBe(false)
    expect(view.input('height').props.disabled).toBe(false)
    change(view.input('width'), '1024')
    change(view.input('height'), '768')
    change(view.input('weight'), '12,5')
    change(view.input('frameRate'), '25')
    change(view.input('duration'), '45')
    view = page(props)
    expect(view.button('Save').props.disabled).toBe(false)
    ;(view.button('Save').props.onClick as () => void)()
    await settled()
    expect(mutate).toHaveBeenCalledWith(
      [
        { op: 'set', path: ['outputSizeMode'], value: 'fixed' },
        { op: 'set', path: ['outputWidth'], value: 1024 },
        { op: 'set', path: ['outputHeight'], value: 768 },
        { op: 'set', path: ['maxOutputBytes'], value: 12_500_000 },
        { op: 'set', path: ['frameRate'], value: 25 },
        { op: 'set', path: ['maxDurationSeconds'], value: 45 },
      ],
      1,
    )
    expect(page(props).text()).toContain(EN.saved)
  })

  it('shows validation errors and never mutates for invalid values', async () => {
    const { mutate, props } = readyProps({
      value: {
        outputSizeMode: 'fixed',
        outputWidth: 720,
        outputHeight: 576,
        maxOutputBytes: 20_000_000,
        frameRate: 24,
      },
    })
    change(page(props).input('width'), '2000')
    change(page(props).input('height'), '1001')
    change(page(props).input('weight'), '0.01')
    change(page(props).input('frameRate'), '31')
    change(page(props).input('duration'), '0')
    const initialView = page(props)
    ;(initialView.button('Save').props.onClick as () => void)()
    await settled()
    expect(mutate).not.toHaveBeenCalled()
    const after = page(props)
    expect(after.input('width').props['aria-invalid']).toBe(true)
    expect(after.input('height').props['aria-invalid']).toBe(true)
    expect(after.input('weight').props['aria-invalid']).toBe(true)
    expect(after.input('frameRate').props['aria-invalid']).toBe(true)
    expect(after.input('duration').props['aria-invalid']).toBe(true)
    expect(after.text()).toContain(EN['error.width'])
    expect(after.text()).toContain(EN['error.height'])
    expect(after.text()).toContain(EN['error.weight'])
    expect(after.text()).toContain(EN['error.frameRate'])
    expect(after.text()).toContain(EN['error.duration'])
  })

  it('renders the full English settings page with hints, note and validation errors', async () => {
    await assertFullPage(EN, (key) => EN[key] ?? key)
  })

  it('renders the full Russian settings page with hints, note and validation errors', async () => {
    await assertFullPage(RU, (key) => RU[key] ?? key)
  })

  it('disables editing in a read-only profile and renders a localized summary', () => {
    const readOnly = readyProps({ writable: false })
    const view = page(readOnly.props)
    expect(view.input('sizeMode').props.disabled).toBe(true)
    expect(view.input('width').props.disabled).toBe(true)
    expect(view.input('duration').props.disabled).toBe(true)
    expect(view.button('Save').props.disabled).toBe(true)
    expect(view.text()).toContain(EN.readOnly)
    expect(RecorderSettingsPage({ view: 'summary', t: (key) => RU[key] ?? key })).toBe(RU.summary)
  })
})
