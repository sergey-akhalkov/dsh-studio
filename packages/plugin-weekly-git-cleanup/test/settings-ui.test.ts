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
  buildWorktreeSettingsOps,
  draftFromValues,
  parseForceWorktreeDays,
  sameWorktreeSettingsDraft,
} from '../src/client/settings.ts'

describe('Git cleanup native settings page', () => {
  it('builds the forceWorktreeDays mutation and validates its bounds', () => {
    expect(draftFromValues({ forceWorktreeDays: 14 })).toEqual({ forceWorktreeDays: '14' })
    expect(draftFromValues({})).toEqual({ forceWorktreeDays: '28' })
    expect(buildWorktreeSettingsOps({ forceWorktreeDays: ' 45 ' })).toEqual({
      ok: true,
      ops: [{ op: 'set', path: ['forceWorktreeDays'], value: 45 }],
    })
    for (const invalid of ['0', '366', '1.5', '-1', 'abc', '']) {
      expect(parseForceWorktreeDays({ forceWorktreeDays: invalid })).toBeUndefined()
      expect(buildWorktreeSettingsOps({ forceWorktreeDays: invalid })).toEqual({ ok: false })
    }
    expect(
      sameWorktreeSettingsDraft({ forceWorktreeDays: '28' }, { forceWorktreeDays: '28' }),
    ).toBe(true)
    expect(
      sameWorktreeSettingsDraft({ forceWorktreeDays: '28' }, { forceWorktreeDays: '45' }),
    ).toBe(false)
  })

  it('registers Configure pages for both the setup and standalone Git cleanup rows', () => {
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
    expect(EN.summary).toContain('Force-delete')
  })
})
