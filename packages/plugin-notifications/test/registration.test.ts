import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'

const packageDir = fileURLToPath(new URL('..', import.meta.url))

interface Registration {
  readonly id: string
  readonly factory: (require: (id: string) => unknown) => {
    readonly inject?: string[]
    readonly apply?: (ctx: unknown) => void
  }
}

interface SlotCall {
  readonly name: string
  readonly options: Record<string, unknown>
  readonly component: unknown
}

function loadClient(): Registration {
  const file = join(packageDir, 'lib', 'client.js')
  if (!existsSync(file)) throw new Error('run `pnpm build` before this test')
  const code = readFileSync(file, 'utf8')
  let registration: Registration | undefined
  const window = {
    __ModuleLoader__: {
      load(value: Registration): void {
        registration = value
      },
    },
  }
  new Function('window', code)(window)
  if (registration === undefined) throw new Error('the client bundle did not register a module')
  return registration
}

function modules(): (id: string) => unknown {
  const jsx = (type: unknown, props: unknown) => ({ type, props: props ?? {} })
  return (id) => {
    if (id === 'react/jsx-runtime' || id === 'react/jsx-dev-runtime') {
      return { jsx, jsxs: jsx, jsxDEV: jsx, Fragment: Symbol('Fragment') }
    }
    if (id === 'react') return {}
    return {}
  }
}

function fakeContext(inject: readonly string[]): {
  ctx: unknown
  slots: SlotCall[]
  injected: string[]
  events: string[]
  locale: { namespace?: string; dictionary?: Record<string, string> }
  dispose: () => void
} {
  const slotsCalls: SlotCall[] = []
  const injected: string[] = []
  const events: string[] = []
  const locale: { namespace?: string; dictionary?: Record<string, string> } = {}
  const disposers: Array<() => void> = []
  const rows = { s1: { displayTitle: 'Session 1', running: true } }
  const ctx = {
    get(name: string): unknown {
      if (name === 'slots') {
        return {
          inject(key: string, callback: () => () => void) {
            injected.push(key)
            events.push(`inject:${key}`)
            const dispose = callback()
            return () => dispose()
          },
          register(options: Record<string, unknown>, component: unknown) {
            slotsCalls.push({ name: String(options.name), options, component })
            return () => {}
          },
        }
      }
      if (name === 'locale') {
        return {
          register(namespace: string, _locale: string, dictionary: Record<string, string>) {
            locale.namespace = namespace
            locale.dictionary = dictionary
            return () => {}
          },
          bind() {
            return (key: string, params?: Record<string, string | number>) => {
              const template = locale.dictionary?.[key] ?? key
              if (params === undefined) return template
              return Object.entries(params).reduce(
                (text, [param, value]) => text.replaceAll(`{${param}}`, String(value)),
                template,
              )
            }
          },
        }
      }
      if (name === 'sessions') {
        return {
          list: {
            getSnapshot: () => ({ ids: Object.keys(rows), byId: rows }),
            subscribe: () => {
              events.push('subscribe:sessions')
              return () => {}
            },
          },
        }
      }
      if (name === 'uiSession') {
        return {
          get sessionStatus() {
            if (!inject.includes('uiSession.sessionStatus')) {
              throw new Error('cannot get property "uiSession.sessionStatus" without inject')
            }
            return {
              getSnapshot: () => new Map(),
              subscribe: () => {
                events.push('subscribe:status')
                return () => {}
              },
            }
          },
        }
      }
      if (name === 'layout') {
        return {
          panelInfo: {
            getSnapshot: () => ({ activePanelId: null }),
            subscribe: () => {
              events.push('subscribe:panel')
              return () => {}
            },
          },
        }
      }
      if (name === 'uiWorkspace') return { openSession: () => {} }
      return undefined
    },
    effect(callback: () => () => void) {
      disposers.push(callback())
      return () => {}
    },
  }
  return {
    ctx,
    slots: slotsCalls,
    injected,
    events,
    locale,
    dispose: () => {
      for (const dispose of disposers.splice(0)) dispose()
    },
  }
}

describe('client bundle registration', () => {
  it('registers the package module with the plugin services', () => {
    const registration = loadClient()
    const module = registration.factory(modules())
    expect(registration.id).toBe('@dsh-studio/plugin-notifications')
    expect(module.inject).toEqual([
      'slots',
      'locale',
      'sessions',
      'layout',
      'uiSession.sessionStatus',
    ])
  })

  it('orders the session status client package before the plugin', () => {
    const manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8')) as {
      dsh?: { client?: { inject?: string[] } }
    }
    expect(manifest.dsh?.client?.inject).toEqual([
      '@deepseek-ai/dsh-client-ui-layout',
      '@deepseek-ai/dsh-client-ui-session-status',
      '@deepseek-ai/dsh-client-ui-settings-general',
    ])
  })

  it('starts the runtime and registers only the settings row under the row id', () => {
    const registration = loadClient()
    const module = registration.factory(modules())
    const fake = fakeContext(module.inject ?? [])
    module.apply?.(fake.ctx)
    expect(fake.locale.namespace).toBe('dsh-studio-notifications')
    expect(fake.locale.dictionary?.['os.untitled']).toBe('Session')
    expect(fake.locale.dictionary?.['os.approval']).toBeDefined()
    expect(
      Object.keys(fake.locale.dictionary ?? {}).filter((key) => key.startsWith('notice.')),
    ).toEqual([])
    expect(fake.injected).toEqual(['settings.general.item'])
    expect(fake.slots.filter((slot) => slot.name === 'shell.overlay')).toHaveLength(0)
    expect(fake.slots).toHaveLength(1)
    const settings = fake.slots[0]
    expect(settings?.name).toBe('settings.general.item')
    expect(settings?.options.id).toBe('dsh-studio-notifications')
    const settingsInjected = (settings?.options.inject as () => Record<string, unknown>)?.()
    expect(settingsInjected?.hooks).toBeDefined()
    expect(typeof settingsInjected?.setPreference).toBe('function')
    expect(typeof settingsInjected?.requestPermission).toBe('function')
    fake.dispose()
  })

  it('subscribes to the session sources before Settings opens', () => {
    const registration = loadClient()
    const module = registration.factory(modules())
    const fake = fakeContext(module.inject ?? [])
    module.apply?.(fake.ctx)
    const status = fake.events.indexOf('subscribe:status')
    const sessions = fake.events.indexOf('subscribe:sessions')
    const opened = fake.events.indexOf('inject:settings.general.item')
    expect(status).toBeGreaterThanOrEqual(0)
    expect(sessions).toBeGreaterThanOrEqual(0)
    expect(opened).toBeGreaterThanOrEqual(0)
    expect(status).toBeLessThan(opened)
    expect(sessions).toBeLessThan(opened)
    fake.dispose()
  })

  it('passes the strict Cordis service gate when reading uiSession.sessionStatus', () => {
    const registration = loadClient()
    const module = registration.factory(modules())
    const fake = fakeContext(module.inject ?? [])
    module.apply?.(fake.ctx)
    expect(fake.events).toContain('subscribe:status')
    fake.dispose()
  })

  it('fails open when its client services are unavailable', () => {
    const registration = loadClient()
    const module = registration.factory(modules())
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(() => module.apply?.({ get: () => undefined })).not.toThrow()
    error.mockRestore()
  })
})
