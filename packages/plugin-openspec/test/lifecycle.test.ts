import { afterEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  instances: [] as FakeRuntime[],
  options: [] as Array<Record<string, unknown>>,
}))

interface FakeRuntime {
  readonly options: Record<string, unknown>
  readonly selection: {
    executable: string
    version: string
    source: string
    generation: number
  }
  startCalls: number
  refreshCalls: number
  disposeCalls: number
  statusCalls: number
  updateIntervalHours: number
  start(): Promise<void>
  refresh(): Promise<unknown>
  status(): unknown
  onChange(listener: () => void): () => void
  selectionNow(): unknown
  dispose(): void
}

vi.mock('../src/host/runtime.ts', () => {
  class OpenSpecRuntimeError extends Error {
    readonly phase = 'unavailable'
  }
  class OpenSpecRuntimeManager implements FakeRuntime {
    readonly options: Record<string, unknown>
    readonly selection = {
      executable: '/opt/openspec/openspec',
      version: '2.4.2',
      source: 'managed',
      generation: 1,
    }
    startCalls = 0
    refreshCalls = 0
    disposeCalls = 0
    statusCalls = 0
    updateIntervalHours = 6
    constructor(options: Record<string, unknown>) {
      this.options = options
      this.updateIntervalHours =
        typeof options.updateIntervalHours === 'number' ? options.updateIntervalHours : 6
      state.instances.push(this)
      state.options.push(options)
    }
    start() {
      this.startCalls += 1
      return Promise.resolve()
    }
    refresh() {
      this.refreshCalls += 1
      return Promise.resolve(this.selection)
    }
    status() {
      this.statusCalls += 1
      return {
        phase: 'ready',
        selection: this.selection,
        autoInstall: this.options.autoInstall ?? true,
        updateIntervalHours: this.updateIntervalHours,
        exposure: 'active',
      }
    }
    onChange(_listener: () => void) {
      return () => {}
    }
    selectionNow() {
      return this.selection
    }
    dispose() {
      this.disposeCalls += 1
    }
  }
  return { OpenSpecRuntimeError, OpenSpecRuntimeManager }
})

import { apply } from '../src/host/index.ts'

afterEach(() => {
  state.instances.length = 0
  state.options.length = 0
  vi.restoreAllMocks()
})

function fakeContext(): {
  ctx: Record<string, unknown>
  cleanups: Array<() => void>
  provided: Map<string, unknown>
  events: string[]
  disposed: string[]
  listeners: Map<string, number>
} {
  const cleanups: Array<() => void> = []
  const provided = new Map<string, unknown>()
  const events: string[] = []
  const disposed: string[] = []
  const listeners = new Map<string, number>()
  const ctx = {
    effect(callback: () => () => void) {
      const cleanup = callback()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
      return cleanup
    },
    provide(name: string, service: unknown) {
      provided.set(name, service)
    },
    get() {
      return undefined
    },
    on(event: string) {
      events.push(event)
      listeners.set(event, (listeners.get(event) ?? 0) + 1)
      return () => {
        disposed.push(event)
        listeners.set(event, (listeners.get(event) ?? 0) - 1)
      }
    },
    logger: { warn() {} },
  }
  return { ctx, cleanups, provided, events, disposed, listeners }
}

describe('Host lifecycle integration', () => {
  it('starts recovery without blocking mount, owns one unreferenced timer, and disposes the runtime', () => {
    const timers: Array<{
      readonly callback: () => void
      readonly ms: number | undefined
      readonly timer: { unref: ReturnType<typeof vi.fn> }
    }> = []
    const interval = vi.spyOn(globalThis, 'setInterval').mockImplementation(((
      callback: () => void,
      ms?: number,
    ): ReturnType<typeof setInterval> => {
      const timer = { unref: vi.fn() }
      timers.push({ callback, ms, timer })
      return timer as unknown as ReturnType<typeof setInterval>
    }) as unknown as typeof setInterval)
    const clear = vi.spyOn(globalThis, 'clearInterval').mockImplementation(() => {})
    const { ctx, cleanups, provided, events, disposed, listeners } = fakeContext()

    const mounted = apply(ctx as never, { autoInstall: false, updateIntervalHours: 3 })

    expect(mounted).toBeUndefined()
    expect(state.options[0]).toMatchObject({ autoInstall: false, updateIntervalHours: 3 })
    expect(typeof state.options[0]?.log).toBe('function')
    const runtime = state.instances[0]
    expect(runtime?.startCalls).toBe(1)
    expect(timers).toHaveLength(1)
    expect(timers[0]?.ms).toBe(3 * 60 * 60 * 1000)
    expect(timers[0]?.timer.unref).toHaveBeenCalledTimes(1)
    expect(interval).toHaveBeenCalledTimes(1)
    expect(events).toEqual(
      expect.arrayContaining([
        'agent/pre-step',
        'agent/created',
        'agent/disposed',
        'subagent/start',
        'subagent/end',
        'tools/pre-execute',
        'tools/result',
        'llm/stream',
        'agent/turn-stopping',
      ]),
    )

    const service = provided.get('openspecRuntime') as { status(): unknown } | undefined
    expect(service?.status()).toMatchObject({
      phase: 'ready',
      selection: { executable: '/opt/openspec/openspec', version: '2.4.2', generation: 1 },
    })
    timers[0]?.callback()
    expect(runtime?.refreshCalls).toBe(1)

    for (const cleanup of cleanups) cleanup()
    expect(clear).toHaveBeenCalledWith(timers[0]?.timer)
    expect(runtime?.disposeCalls).toBe(1)
    expect(new Set(disposed)).toEqual(new Set(events))
    for (const count of listeners.values()) expect(count).toBe(0)
  })
})
