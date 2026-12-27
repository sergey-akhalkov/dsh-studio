import { describe, expect, it } from 'vitest'
import { apply, inject, name } from '../lib/index.js'

describe('recorder Host entry', () => {
  it('registers one lifecycle tool, the lazy skill and the authenticated report route', () => {
    const tools: unknown[] = []
    const providers: unknown[] = []
    const routes: unknown[] = []
    const disposers: Array<() => void> = []
    const ctx = {
      logger: { warn: () => undefined },
      effect(callback: () => (() => void) | void) {
        const dispose = callback()
        if (typeof dispose === 'function') disposers.push(dispose)
        return () => undefined
      },
      tools: {
        register(tool: unknown) {
          tools.push(tool)
          return () => undefined
        },
      },
      skills: {
        registerProvider(provider: unknown) {
          providers.push(provider)
          return () => undefined
        },
      },
      get(service: string) {
        if (service === 'webServer') {
          return {
            getOrigin: () => 'http://127.0.0.1',
            register(route: unknown) {
              routes.push(route)
              return () => undefined
            },
          }
        }
        return undefined
      },
      on() {
        return () => undefined
      },
    }
    apply(ctx as never, {})
    expect(name).toBe('@dsh-studio/plugin-computer-use-recorder')
    expect(inject).toEqual(['tools', 'skills'])
    expect(tools).toHaveLength(1)
    expect((tools[0] as { name: string }).name).toBe('computer_recording')
    expect(providers).toHaveLength(1)
    expect(routes).toHaveLength(1)
    expect((routes[0] as { path: string }).path).toBe(
      '/plugins/dsh-studio-computer-use-recorder/report',
    )
    expect((routes[0] as { auth: string }).auth).toBe('required')
  })

  it('remains loadable without webServer (headless host)', () => {
    const tools: unknown[] = []
    const providers: unknown[] = []
    apply(
      {
        logger: { warn: () => undefined },
        effect(callback: () => (() => void) | void) {
          callback()
          return () => undefined
        },
        tools: {
          register(tool: unknown) {
            tools.push(tool)
            return () => undefined
          },
        },
        skills: {
          registerProvider(provider: unknown) {
            providers.push(provider)
            return () => undefined
          },
        },
        get() {
          return undefined
        },
        on() {
          return () => undefined
        },
      } as never,
      {},
    )
    expect(tools).toHaveLength(1)
    expect(providers).toHaveLength(1)
  })

  it('registers the report route when webServer mounts after the recorder', () => {
    const routes: unknown[] = []
    let deferred: ((serviceCtx: unknown) => void) | undefined
    const webServer = {
      getOrigin: () => 'http://127.0.0.1',
      register(route: unknown) {
        routes.push(route)
        return () => undefined
      },
    }
    const base = {
      logger: { warn: () => undefined },
      effect(callback: () => (() => void) | void) {
        callback()
        return () => undefined
      },
      tools: {
        register() {
          return () => undefined
        },
      },
      skills: {
        registerProvider() {
          return () => undefined
        },
      },
      get() {
        return undefined
      },
      inject(services: string[], callback: (serviceCtx: unknown) => void) {
        expect(services).toEqual(['webServer'])
        deferred = callback
        return () => undefined
      },
      on() {
        return () => undefined
      },
    }
    apply(base as never, {})
    expect(routes).toHaveLength(0)
    deferred?.({
      effect: base.effect,
      get(service: string) {
        return service === 'webServer' ? webServer : undefined
      },
    })
    expect(routes).toHaveLength(1)
    expect((routes[0] as { auth: string }).auth).toBe('required')
  })
})
