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
import { Config } from '../src/host/config.ts'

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
      readonly dict?: Record<string, { readonly meta?: { readonly role?: string } }>
    }
    expect(schema.type).toBe('object')
    expect(Object.keys(schema.dict ?? {})).toEqual(
      expect.arrayContaining(['token', 'ownerId', 'chatId', 'instanceId', 'mesh']),
    )
    expect(schema.dict?.token?.meta?.role).toBe('secret')
  })
})
