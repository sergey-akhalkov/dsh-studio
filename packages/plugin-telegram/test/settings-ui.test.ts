import { describe, expect, it, vi } from 'vitest'

vi.mock('react', () => ({
  useState(initial: unknown) {
    return [typeof initial === 'function' ? (initial as () => unknown)() : initial, () => undefined]
  },
  useEffect() {
    return undefined
  },
  useRef(initial: unknown) {
    return { current: initial }
  },
  useId() {
    return 'test'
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

import { apply, EN, ROW_CONFIG_KEYS } from '../src/client/index.tsx'
import {
  buildTelegramSettingsOps,
  draftFromValues,
  validateTelegramSettings,
} from '../src/client/settings.ts'
import { Config, unwrapConfig } from '../src/host/config.ts'
import { apply as applyHost } from '../src/host/index.ts'

describe('Telegram native settings page', () => {
  it('builds native settings mutations and validates numeric ids', () => {
    expect(draftFromValues({ ownerId: 42, chatId: -100, instanceId: 'desk' })).toEqual({
      token: '',
      ownerId: '42',
      chatId: '-100',
      instanceId: 'desk',
    })
    expect(
      buildTelegramSettingsOps({
        token: '123:secret',
        ownerId: '42',
        chatId: '-100',
        instanceId: 'desk',
      }),
    ).toEqual({
      ok: true,
      ops: [
        { op: 'set', path: ['token'], value: '123:secret' },
        { op: 'set', path: ['ownerId'], value: 42 },
        { op: 'set', path: ['chatId'], value: -100 },
        { op: 'set', path: ['instanceId'], value: 'desk' },
      ],
    })
    expect(
      buildTelegramSettingsOps({ token: '', ownerId: '42', chatId: '-100', instanceId: '' }),
    ).toEqual({
      ok: true,
      ops: [
        { op: 'set', path: ['ownerId'], value: 42 },
        { op: 'set', path: ['chatId'], value: -100 },
        { op: 'unset', path: ['instanceId'] },
      ],
    })
    expect(
      validateTelegramSettings({
        token: 'bad token',
        ownerId: '0',
        chatId: '0',
        instanceId: 'bad id',
      }),
    ).toEqual({ token: true, ownerId: true, chatId: true, instanceId: true })
  })

  it('registers Configure pages for both the setup and standalone Telegram rows', () => {
    const registrations: {
      readonly name: string
      readonly key: string
      readonly locale?: string
    }[] = []
    const locales: string[] = []
    const ctx = {
      get(name: string) {
        if (name === 'slots') {
          return {
            inject(_key: string, callback: () => () => void) {
              callback()
              return () => undefined
            },
            register(
              options: { readonly name: string; readonly key: string; readonly locale?: string },
              _component: unknown,
            ) {
              registrations.push(options)
              return () => undefined
            },
          }
        }
        if (name === 'locale') {
          return {
            register(_namespace: string, locale: string) {
              locales.push(locale)
              return () => undefined
            },
          }
        }
        return undefined
      },
      effect(callback: () => () => void) {
        callback()
        return () => undefined
      },
    }
    apply(ctx)
    expect(locales).toEqual(['en', 'ru'])
    expect(registrations.map((entry) => entry.key)).toEqual([...ROW_CONFIG_KEYS])
    expect(registrations.every((entry) => entry.name === 'plugins.row.config')).toBe(true)
    expect(EN.summary).toContain('Bot token')
  })

  it('exports a Cordis schema with write-only token and editable Telegram fields', () => {
    const schema = Config as unknown as {
      readonly type?: string
      readonly dict?: Record<
        string,
        { readonly meta?: { readonly role?: string; readonly volatile?: boolean } }
      >
    }
    expect(schema.type).toBe('object')
    expect(Object.keys(schema.dict ?? {})).toEqual(
      expect.arrayContaining(['token', 'ownerId', 'chatId', 'instanceId', 'mesh']),
    )
    expect(schema.dict?.token?.meta?.role).toBe('secret')
    for (const field of ['token', 'ownerId', 'chatId', 'instanceId'] as const) {
      expect(schema.dict?.[field]?.meta?.volatile).toBe(true)
    }
    expect(schema.dict?.mesh?.meta?.volatile).not.toBe(true)
  })

  it('unwraps volatile config references while accepting plain config objects', () => {
    const read = <T>(value: T) => ({ get: () => value })
    expect(
      unwrapConfig({
        enabled: true,
        token: read('123:secret') as unknown as string,
        ownerId: read(42) as unknown as number,
        chatId: read(-100) as unknown as number,
        instanceId: read('desk') as unknown as string,
      }),
    ).toEqual({
      enabled: true,
      token: '123:secret',
      ownerId: 42,
      chatId: -100,
      instanceId: 'desk',
    })
    expect(unwrapConfig({ token: 'plain', ownerId: 7 })).toEqual({
      token: 'plain',
      ownerId: 7,
    })
  })

  it('restarts the runtime with saved values when volatile fields update', async () => {
    const listeners = new Map<string, () => void>()
    const updates: unknown[] = []
    let token = '123:old'
    let ownerId = 42
    const ctx = {
      logger: () => ({ info: () => undefined, warn: () => undefined }),
      get: () => undefined,
      on: (name: string, listener: () => void) => {
        listeners.set(name, listener)
      },
      plugin: (
        plugin: { readonly apply?: (scope: unknown, config?: unknown) => void },
        config?: unknown,
      ) => {
        plugin.apply?.(ctx, config)
        return Object.assign(Promise.resolve(), {
          update: (next: unknown) => {
            updates.push(next)
            return Promise.resolve()
          },
        })
      },
    }
    const read = <T>(get: () => T) => ({ get })
    applyHost(ctx as never, {
      token: read(() => token) as unknown as string,
      ownerId: read(() => ownerId) as unknown as number,
    })
    expect(updates).toEqual([])
    token = '123:new'
    ownerId = 43
    listeners.get('loader/volatile-update')?.()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(updates).toEqual([{ token: '123:new', ownerId: 43 }])
  })
})
