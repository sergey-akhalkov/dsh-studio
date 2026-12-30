import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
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

import { apply, EN, inject, NS, ROW_CONFIG_KEYS, RU } from '../../src/client/index.tsx'

const packageDir = fileURLToPath(new URL('../..', import.meta.url))

function fakeContext() {
  const requested: string[] = []
  const injections: string[] = []
  const registrations: Array<{
    readonly name: string
    readonly key: string
    readonly locale?: string
  }> = []
  const locales: Array<{ readonly namespace: string; readonly locale: string }> = []
  const ctx = {
    get(name: string) {
      requested.push(name)
      if (name === 'slots') {
        return {
          inject(key: string, callback: () => () => void) {
            injections.push(key)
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
          register(namespace: string, locale: string) {
            locales.push({ namespace, locale })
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
  return { ctx, requested, injections, registrations, locales }
}

describe('Dependencies settings registration', () => {
  it('registers only locale dictionaries and both plugins.row.config keys', () => {
    const fake = fakeContext()
    apply(fake.ctx)
    expect(inject).toEqual(['slots', 'locale'])
    expect(fake.requested).toEqual(['slots', 'locale'])
    expect(fake.locales).toEqual([
      { namespace: NS, locale: 'en' },
      { namespace: NS, locale: 'ru' },
    ])
    expect(fake.injections).toEqual(['plugins.row.config'])
    expect(fake.registrations.map((entry) => entry.key)).toEqual([...ROW_CONFIG_KEYS])
    expect(ROW_CONFIG_KEYS).toEqual([
      '@dsh-studio/setup#dsh-studio-dependencies',
      '@dsh-studio/plugin-dependencies#dsh-studio-dependencies',
    ])
    expect(
      fake.registrations.every(
        (entry) => entry.name === 'plugins.row.config' && entry.locale === NS,
      ),
    ).toBe(true)
    expect(
      fake.registrations.some((entry) =>
        [
          'sidebarRightTabs',
          'sidebar.right.pane.tab',
          'settings.section',
          'settings.section.icon',
        ].includes(entry.key),
      ),
    ).toBe(false)
    expect(fake.requested).not.toContain('sidebarRightTabs')
    expect(fake.requested).not.toContain('sidebarRight')
    expect(fake.requested).not.toContain('shortcuts')
    expect(fake.requested).not.toContain('commands')
    expect(fake.requested).not.toContain('conversation')
  })

  it('does nothing when slots or locale are missing', () => {
    const requested: string[] = []
    const ctx = {
      get(name: string) {
        requested.push(name)
        return undefined
      },
      effect() {
        return () => undefined
      },
    }
    expect(() => apply(ctx)).not.toThrow()
    expect(requested).toEqual(['slots', 'locale'])
  })

  it('keeps matching en and ru keys for the new settings, placement, and escalation copy', () => {
    expect(Object.keys(EN).sort()).toEqual(Object.keys(RU).sort())
    for (const key of [
      'title',
      'lead',
      'repositories',
      'clearAll',
      'frequency',
      'frequency.weekly',
      'frequency.biweekly',
      'frequency.monthly',
      'save',
      'cancel',
      'saved',
      'saveFailed',
      'nextRun',
      'placement.clusterTitle',
      'placement.clusterText',
      'placement.standaloneTitle',
      'placement.removedTitle',
      'placement.removedText',
      'placement.confirm',
      'placement.unknownTitle',
      'placement.unavailableTitle',
      'placement.reason',
      'escalations.title',
      'escalations.status.pending',
      'escalations.status.blocked',
      'escalations.status.published',
      'escalations.status.dismissed',
      'loading',
      'unavailable',
      'readOnly',
      'statusLoading',
      'statusError',
    ]) {
      expect(EN[key], `EN ${key}`).toBeTruthy()
      expect(RU[key], `RU ${key}`).toBeTruthy()
    }
    for (const oldKey of [
      'guide.title',
      'purpose',
      'prompt.preview',
      'handoff.added',
      'table.name',
      'env.title',
      'row.pre',
      'state.update',
      'meta.checked',
    ]) {
      expect(EN[oldKey], `old EN key ${oldKey}`).toBeUndefined()
      expect(RU[oldKey], `old RU key ${oldKey}`).toBeUndefined()
    }
    expect(RU.frequencyHint).toContain('отдельно на каждом ПК')
    expect(RU.note).toContain('Renovate')
    expect(RU.nextRun).toContain('локальное время ПК')
  })

  it('updates the plugin locale metadata and removes obsolete client modules', () => {
    const en = JSON.parse(readFileSync(join(packageDir, 'locale', 'en.json'), 'utf8')) as {
      meta: { title: string; description: string }
    }
    const ru = JSON.parse(readFileSync(join(packageDir, 'locale', 'ru.json'), 'utf8')) as {
      meta: { title: string; description: string }
    }
    for (const locale of [en, ru]) {
      expect(locale.meta.title).toBe('Dependencies')
      expect(locale.meta.description.length).toBeGreaterThan(40)
      expect(locale.meta.description.length).toBeLessThanOrEqual(180)
      for (const oldTerm of [
        /dashboard/i,
        /inventory/i,
        /right-sidebar/i,
        /openspec-explore/i,
        /handoff/i,
      ]) {
        expect(locale.meta.description).not.toMatch(oldTerm)
      }
    }
    expect(en.meta.description).toContain('local repositories')
    expect(en.meta.description).toContain('dependency-update PRs')
    expect(ru.meta.description).toContain('локальные репозитории')
    expect(ru.meta.description).toContain('обновления')

    const clientFiles = readdirSync(join(packageDir, 'src', 'client')).sort()
    expect(clientFiles).toEqual(['index.tsx', 'page.tsx', 'settings.ts', 'status.ts'])
    const clientTests = readdirSync(join(packageDir, 'test', 'client')).sort()
    expect(clientTests).toEqual([
      'page.test.ts',
      'registration.test.ts',
      'settings.test.ts',
      'status.test.ts',
    ])
  })

  it('leaves no old dashboard, list route, sidebar, or Explore handoff identifiers in owned files', () => {
    const forbidden = [
      'sidebarRightTabs',
      'sidebar.right.pane.tab',
      'api/plugins/dsh-studio-dependencies/list',
      '/openspec-explore',
      'PANEL_COMMAND_ID',
      'DEPENDENCIES_ID',
      'DEPENDENCIES_KIND',
      'dependencies.yml',
      'dashboard',
      'handoff',
    ]
    const roots = [
      join(packageDir, 'src', 'client'),
      join(packageDir, 'locale'),
      join(packageDir, 'assets'),
    ]
    for (const root of roots) {
      for (const name of readdirSync(root)) {
        const text = readFileSync(join(root, name), 'utf8')
        for (const token of forbidden) {
          expect(text.toLowerCase(), `${name} contains ${token}`).not.toContain(token.toLowerCase())
        }
      }
    }
  })
})
